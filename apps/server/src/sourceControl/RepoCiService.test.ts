import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type { SourceControlCiReader } from "@t3tools/source-control-core/server/driver";
import { fakeSourceControlDriverInstance } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { vi } from "vite-plus/test";
import { ProjectService } from "../project/ProjectService.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { fromInstances, SourceControlDrivers } from "./builtInDrivers.ts";
import * as RepoCiService from "./RepoCiService.ts";

const stamp = "2026-01-01T00:00:00Z";
const projectId = ProjectId.make("root");
const target = { projectId, runId: 12, runAttempt: 2, headSha: "a".repeat(40) };
const harness = Effect.fn("RepoCiTest.harness")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const temp = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "repo-ci-" }));
  const active: OrchestrationProjectShell[] = [];
  const remotes = new Map<string, string>();
  const registered: string[] = [];
  const add = Effect.fn("RepoCiTest.add")(function* (id: string, name: string, tracked = true) {
    const workspaceRoot = path.join(temp, id);
    yield* fs.makeDirectory(workspaceRoot);
    remotes.set(workspaceRoot, name);
    if (tracked)
      active.push({
        id: ProjectId.make(id),
        workspaceRoot,
        title: id,
        defaultModelSelection: null,
        scripts: [],
        createdAt: stamp,
        updatedAt: stamp,
      });
    return workspaceRoot;
  });
  const root = yield* add("root", "active");
  let ghResolvedMissing = false;
  const execute = vi.fn<GitVcsDriver["Service"]["execute"]>(({ cwd, args }) => {
    expect(args[0]).toBe("--no-optional-locks");
    if (args[1] === "config" && ghResolvedMissing) {
      return Effect.succeed({
        stdout: "",
        stderr: "",
        exitCode: ChildProcessSpawner.ExitCode(1),
        stdoutTruncated: false,
        stderrTruncated: false,
      });
    }
    const stdout =
      args[1] === "remote"
        ? (remotes.get(cwd) ?? "")
        : args[1] === "config"
          ? "remote.origin.gh-resolved base"
          : "topic\n";
    return Effect.succeed({
      stdout,
      stderr: "",
      exitCode: ChildProcessSpawner.ExitCode(0),
      stdoutTruncated: false,
      stderrTruncated: false,
    });
  });
  let concurrent = 0;
  let peak = 0;
  const summary = vi.fn<SourceControlCiReader["getRepoSummary"]>(
    Effect.fnUntraced(function* (repository) {
      concurrent++;
      peak = Math.max(peak, concurrent);
      yield* Effect.yieldNow;
      concurrent--;
      return {
        repository,
        state: "ok" as const,
        defaultBranch: "main",
        latestRun: null,
        fetchedAt: stamp,
        errorMessage: null,
      };
    }),
  );
  const rerun = vi.fn<SourceControlCiReader["rerunFailedJobs"]>(() =>
    Effect.succeed({ outcome: "accepted", message: "accepted" }),
  );
  const ci: SourceControlCiReader = {
    resolveRepository: ({ remotes: name, resolved }) => {
      if (!ghResolvedMissing) expect(resolved).toBe("remote.origin.gh-resolved base");
      if (name === "non-github") return Effect.succeed(null);
      return Effect.succeed({
        name,
        owner: "org",
        host: "github.com",
        fullName: `org/${name}`,
        repositoryUrl: `https://github.com/org/${name}`,
      });
    },
    getRepoStatus: ({ repository, currentBranch }) =>
      Effect.succeed({
        repository,
        currentBranch,
        defaultBranch: "main",
        currentBranchRuns: [],
        defaultBranchRuns: [],
        state: "ok",
        deployments: [],
        fetchedAt: stamp,
        rateLimitResetAt: null,
        errorMessage: null,
      }),
    getRunJobs: () =>
      Effect.succeed({ jobs: [], totalCount: 0, truncated: false, fetchedAt: stamp }),
    getRepoSummary: summary,
    rerunFailedJobs: rerun,
  };
  const projects: Pick<ProjectService["Service"], "listShells"> = {
    listShells: () => Effect.succeed(active),
  };
  const git: Pick<GitVcsDriver["Service"], "execute" | "listWorktreePaths"> = {
    execute,
    listWorktreePaths: (cwd) => {
      expect(cwd).toBe(root);
      return Effect.succeed(registered);
    },
  };
  const context = yield* Layer.build(
    RepoCiService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(ProjectService, projects as ProjectService["Service"]),
          Layer.succeed(GitVcsDriver, git as GitVcsDriver["Service"]),
          Layer.succeed(
            SourceControlDrivers,
            fromInstances([{ ...fakeSourceControlDriverInstance("github"), ci }]),
          ),
        ),
      ),
    ),
  );
  const service = Context.get(context, RepoCiService.RepoCiService);
  return {
    service,
    fs,
    path,
    active,
    root,
    add,
    remotes,
    registered,
    execute,
    rerun,
    summary,
    peak: () => peak,
    setGhResolvedMissing: (value: boolean) => {
      ghResolvedMissing = value;
    },
  };
});

it.effect(
  "checks physical ownership before using a requested path, including immediately before writing",
  () =>
    Effect.gen(function* () {
      const h = yield* harness();
      const outside = yield* h.add("root-other", "outside", false);
      const alias = h.path.join(h.root, "escape");
      yield* h.fs.symlink(outside, alias);
      for (const worktreePath of [alias, outside, "../root-other"]) {
        expect(
          (yield* h.service.getRunJobs({ ...target, worktreePath }).pipe(Effect.flip))._tag,
        ).toBe("RepoCiError");
      }
      expect(h.execute).not.toHaveBeenCalled();
      const nested = yield* h.add("root/nested", "child", false);
      expect(yield* h.service.getRepoStatus({ projectId, worktreePath: nested })).toMatchObject({
        currentBranch: "topic",
        repository: { name: "child" },
      });
      h.registered.push(outside);
      expect(yield* h.service.getRepoStatus({ projectId, worktreePath: alias })).toMatchObject({
        repository: { name: "outside" },
      });
      h.registered.pop();
      yield* h.service.rerunFailedJobs({ ...target, worktreePath: outside }).pipe(Effect.flip);
      h.remotes.set(h.root, "changed");
      expect((yield* h.service.rerunFailedJobs(target)).outcome).toBe("accepted");
      expect(h.rerun.mock.calls[0]?.[0].name).toBe("changed");
      h.active.length = 0;
      yield* h.service.rerunFailedJobs(target).pipe(Effect.flip);
      expect(h.rerun).toHaveBeenCalledTimes(1);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "excludes the active canonical repo, coalesces concurrent rollups and caps distinct summaries at 15",
  () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.add("alias", "ACTIVE");
      yield* h.add("first", "repo0");
      for (let i = 0; i < 16; i++) yield* h.add(`project${i}`, `repo${i}`);
      const read = () => h.service.listAllReposStatus({ excludeProjectId: projectId });
      const [a, b] = yield* Effect.all(
        [
          read(),
          h.service.listAllReposStatus({ excludeProjectId: projectId, forceRefresh: false }),
        ],
        { concurrency: 2 },
      );
      expect(a).toEqual(b);
      expect(a.capped).toBe(true);
      expect(a.repos.map(({ repository }) => repository.name)).toEqual(
        Array.from({ length: 15 }, (_, index) => `repo${index}`),
      );
      expect(h.peak()).toBe(3);
      expect(h.summary).toHaveBeenCalledTimes(15);
      expect(h.summary.mock.calls.every(([, age]) => age === 60_000)).toBe(true);
      const calls = h.execute.mock.calls.length;
      yield* read();
      expect(h.execute).toHaveBeenCalledTimes(calls);
      h.summary.mockClear();
      yield* h.service.listAllReposStatus({ excludeProjectId: projectId, forceRefresh: true });
      expect(h.execute).toHaveBeenCalledTimes(calls * 2);
      expect(h.summary.mock.calls.map(([, age]) => age)).toEqual(
        Array.from({ length: 15 }, () => 0),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("handles missing gh-resolved config (exit 1) and non-GitHub checkouts cleanly", () =>
  Effect.gen(function* () {
    const h = yield* harness();
    h.setGhResolvedMissing(true);
    expect(yield* h.service.getRepoStatus({ projectId })).toMatchObject({
      state: "ok",
      repository: { name: "active" },
    });
    const localId = ProjectId.make("local-only");
    yield* h.add("local-only", "non-github");
    expect(yield* h.service.getRepoStatus({ projectId: localId })).toMatchObject({
      state: "not_github",
      repository: null,
      currentBranchRuns: [],
      defaultBranchRuns: [],
      deployments: [],
    });
    expect(yield* h.service.rerunFailedJobs({ ...target, projectId: localId })).toMatchObject({
      outcome: "denied",
    });
    expect(h.rerun).not.toHaveBeenCalled();
  }).pipe(Effect.provide(NodeServices.layer)),
);
