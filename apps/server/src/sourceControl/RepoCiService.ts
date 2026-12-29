import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import {
  type CiGetRepoStatusInput,
  type CiGetRepoStatusResult,
  type CiGetRunJobsInput,
  type CiGetRunJobsResult,
  type CiListAllReposStatusInput,
  type CiListAllReposStatusResult,
  type CiRerunFailedJobsInput,
  type CiRerunFailedJobsResult,
  RepoCiError,
  type RepoCiRepositoryIdentity,
} from "@t3tools/contracts/repoCi";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import type { SourceControlCiReader } from "@t3tools/source-control-core/server/driver";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ProjectService from "../project/ProjectService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { SourceControlDrivers } from "./builtInDrivers.ts";

export class RepoCiService extends Context.Service<
  RepoCiService,
  {
    readonly getRepoStatus: (
      input: CiGetRepoStatusInput,
    ) => Effect.Effect<CiGetRepoStatusResult, RepoCiError>;
    readonly getRunJobs: (
      input: CiGetRunJobsInput,
    ) => Effect.Effect<CiGetRunJobsResult, RepoCiError>;
    readonly listAllReposStatus: (
      input: CiListAllReposStatusInput,
    ) => Effect.Effect<CiListAllReposStatusResult, RepoCiError>;
    readonly rerunFailedJobs: (
      input: CiRerunFailedJobsInput,
    ) => Effect.Effect<CiRerunFailedJobsResult, RepoCiError>;
  }
>()("t3/sourceControl/RepoCiService") {}

class RollupKey extends Data.Class<CiListAllReposStatusInput> {}
const invalid = () =>
  new RepoCiError({ message: "Select an active project and a checkout belonging to it." });
const unavailable = () =>
  new RepoCiError({ message: "GitHub CI is unavailable for this checkout." });
const canonical = (repo: RepoCiRepositoryIdentity) =>
  `${repo.host}/${repo.owner}/${repo.name}`.toLowerCase();
const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

const make = Effect.gen(function* () {
  const projects = yield* ProjectService.ProjectService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const drivers = yield* SourceControlDrivers;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const reader = Effect.fn("RepoCiService.reader")(function* () {
    const driver = yield* drivers.get(SourceControlProviderKind.make("github"));
    if (!driver?.ci) return yield* unavailable();
    return driver.ci;
  });
  const active = Effect.fn("RepoCiService.active")(function* () {
    const shells = yield* projects.listShells().pipe(
      Effect.tapError((cause) => Effect.logWarning("Could not list CI projects", cause._tag)),
      Effect.mapError(() => new RepoCiError({ message: "Could not list active projects." })),
    );
    return new Map(shells.map((shell) => [shell.id, shell]));
  });
  const physical = (dir: string) => fs.realPath(dir).pipe(Effect.mapError(invalid));
  const checkout = Effect.fn("RepoCiService.checkout")(function* (
    project: OrchestrationProjectShell,
    worktreePath?: string,
  ) {
    const root = yield* physical(project.workspaceRoot);
    if (worktreePath === undefined) return root;
    if (!path.isAbsolute(worktreePath)) return yield* invalid();
    const cwd = yield* physical(worktreePath);
    const relative = path.relative(root, cwd);
    if (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
      return cwd;
    const registered = yield* git.listWorktreePaths(root).pipe(Effect.mapError(invalid));
    for (const entry of registered) {
      if ((yield* physical(entry).pipe(Effect.orElseSucceed(() => null))) === cwd) return cwd;
    }
    return yield* invalid();
  });

  const command = Effect.fn("RepoCiService.command")(function* (
    cwd: string,
    args: ReadonlyArray<string>,
    allowMissing = false,
  ) {
    const result = yield* git
      .execute({
        operation: "RepoCiService.inspect",
        cwd,
        args: ["--no-optional-locks", ...args],
        allowNonZeroExit: true,
        timeoutMs: 3000,
        maxOutputBytes: 64 * 1024,
      })
      .pipe(Effect.mapError(unavailable));
    if (
      result.stdoutTruncated ||
      (result.exitCode !== 0 && !(allowMissing && result.exitCode === 1))
    )
      return yield* unavailable();
    return result.stdout;
  });
  const resolve = Effect.fn("RepoCiService.resolve")(function* (
    ci: SourceControlCiReader,
    cwd: string,
  ) {
    const remotes = yield* command(cwd, ["remote", "-v"]).pipe(Effect.orElseSucceed(() => ""));
    if (!remotes.trim()) return null;
    const resolved = yield* command(
      cwd,
      ["config", "--get-regexp", "^remote\\..*\\.gh-resolved$"],
      true,
    );
    return yield* ci.resolveRepository({ remotes, resolved });
  });
  const target = Effect.fn("RepoCiService.target")(function* ({
    projectId,
    worktreePath,
  }: CiGetRepoStatusInput) {
    const ci = yield* reader();
    const project = (yield* active()).get(projectId);
    if (!project) return yield* invalid();
    const cwd = yield* checkout(project, worktreePath);
    const repository = yield* resolve(ci, cwd);
    return { ci, cwd, repository };
  });

  const getRepoStatus: RepoCiService["Service"]["getRepoStatus"] = Effect.fn(
    "RepoCiService.getRepoStatus",
  )(function* (input) {
    const { ci, cwd, repository } = yield* target(input);
    if (!repository)
      return {
        state: "not_github" as const,
        repository: null,
        currentBranch: null,
        defaultBranch: null,
        currentBranchRuns: [],
        defaultBranchRuns: [],
        deployments: [],
        rateLimitResetAt: null,
        errorMessage: null,
        fetchedAt: yield* now,
      };
    const branch = input.branch ?? (yield* command(cwd, ["branch", "--show-current"])).trim();
    return yield* ci.getRepoStatus({
      repository,
      currentBranch: branch || null,
      includeDeployments: input.includeDeployments === true,
      forceRefresh: input.forceRefresh === true,
    });
  });
  const getRunJobs: RepoCiService["Service"]["getRunJobs"] = Effect.fn("RepoCiService.getRunJobs")(
    function* (input) {
      const { ci, repository } = yield* target(input);
      if (!repository) return yield* unavailable();
      return yield* ci.getRunJobs(repository, input.runId);
    },
  );

  // Only rollups reuse checkout discovery. A write always goes through target and fresh Git reads.
  const rollupRepos = yield* Cache.makeWith(
    Effect.fnUntraced(function* (cwd: string) {
      return yield* resolve(yield* reader(), cwd);
    }),
    { capacity: 100, timeToLive: () => 60_000 },
  );
  const rollup = Effect.fn("RepoCiService.rollup")(function* ({
    excludeProjectId,
    forceRefresh,
  }: RollupKey) {
    const ci = yield* reader();
    const all = yield* active();
    const identify = (project: OrchestrationProjectShell) =>
      checkout(project).pipe(
        Effect.flatMap((cwd) =>
          forceRefresh
            ? Cache.invalidate(rollupRepos, cwd).pipe(Effect.andThen(Cache.get(rollupRepos, cwd)))
            : Cache.get(rollupRepos, cwd),
        ),
        Effect.orElseSucceed(() => null),
      );
    const excluded = excludeProjectId === undefined ? undefined : all.get(excludeProjectId);
    const excludedRepo = excluded ? yield* identify(excluded) : null;
    const seen = new Set(excludedRepo ? [canonical(excludedRepo)] : []);
    const candidates = [...all.values()].filter((project) => project.id !== excludeProjectId);
    const selected: Array<{
      project: OrchestrationProjectShell;
      repository: RepoCiRepositoryIdentity;
    }> = [];
    for (let i = 0; i < candidates.length && selected.length <= 15; i += 3) {
      const batch = candidates.slice(i, i + 3);
      const found = yield* Effect.forEach(batch, identify, { concurrency: 3 });
      for (const [index, repository] of found.entries()) {
        if (!repository || seen.has(canonical(repository))) continue;
        seen.add(canonical(repository));
        selected.push({ project: batch[index]!, repository });
      }
    }
    // The reader caches under the pinned credential, so changing accounts bypasses the interval.
    const repos = yield* Effect.forEach(
      selected.slice(0, 15),
      ({ project, repository }) =>
        ci.getRepoSummary(repository, forceRefresh ? 0 : 60_000).pipe(
          Effect.map((summary) => ({
            ...summary,
            projectId: project.id,
            projectTitle: project.title,
          })),
        ),
      { concurrency: 3 },
    );
    return { repos, capped: selected.length > 15, fetchedAt: yield* now };
  });
  const pending = yield* Cache.makeWith(rollup, { capacity: 32, timeToLive: () => 0 });
  const listAllReposStatus: RepoCiService["Service"]["listAllReposStatus"] = Effect.fn(
    "RepoCiService.listAllReposStatus",
  )(function* (input) {
    return yield* Cache.get(
      pending,
      new RollupKey({
        ...(input.excludeProjectId === undefined
          ? {}
          : { excludeProjectId: input.excludeProjectId }),
        forceRefresh: input.forceRefresh === true,
      }),
    );
  });
  const rerunFailedJobs: RepoCiService["Service"]["rerunFailedJobs"] = Effect.fn(
    "RepoCiService.rerunFailedJobs",
  )(function* (input) {
    const { ci, repository } = yield* target(input);
    if (!repository)
      return {
        outcome: "denied" as const,
        message: "This checkout has no trusted GitHub repository.",
      };
    return yield* ci.rerunFailedJobs(repository, input);
  });
  return RepoCiService.of({ getRepoStatus, getRunJobs, listAllReposStatus, rerunFailedJobs });
});

export const layer = Layer.effect(RepoCiService, make);
