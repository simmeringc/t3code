// oxlint-disable effecttsgo/node-builtin-import -- Effect FileSystem.open cannot combine O_NOFOLLOW and O_NONBLOCK.
import * as NodeFSP from "node:fs/promises";
import {
  PlanBoardError,
  type PlanBoardGetInput,
  type PlanBoardGetResult,
  type PlanDocumentSummary,
  type ProjectId,
  type ProjectPlanBoardEntry,
  type WorktreeLane,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";

import * as ProjectService from "../project/ProjectService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { parsePlanMarkdown } from "./planMarkdownParser.ts";

export class PlanBoardService extends Context.Service<
  PlanBoardService,
  {
    readonly getBoard: (
      input: PlanBoardGetInput,
    ) => Effect.Effect<PlanBoardGetResult, PlanBoardError>;
  }
>()("t3/plans/PlanBoardService") {}

const entrypoints = ["docs/custom/plans/README.md", "docs/plans/README.md", "PLAN.md"];
const malformed = Effect.fail("malformed" as const);
const fileFailure = (error: PlatformError.PlatformError) =>
  error.reason._tag === "PermissionDenied" ? ("inaccessible" as const) : ("malformed" as const);
const isAbsentEntryError = (error: PlatformError.PlatformError) => {
  if (error.reason._tag === "NotFound") return true;
  if (error.reason._tag !== "BadResource") return false;
  const cause = error.reason.cause;
  return typeof cause === "object" && cause !== null && "code" in cause && cause.code === "ENOTDIR";
};
const readFailure = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  (error.code === "EACCES" || error.code === "EPERM")
    ? ("inaccessible" as const)
    : ("malformed" as const);

type Parsed = ReturnType<typeof parsePlanMarkdown>;
interface Cached {
  readonly projectId: ProjectId;
  readonly version: string;
  readonly parsed: Parsed;
}

const readMarkdown = Effect.fn("PlanBoardService.readMarkdown")(function* (
  file: string,
  expected: Awaited<ReturnType<typeof statFile>>,
) {
  return yield* Effect.tryPromise({
    try: async () => {
      const { O_RDONLY, O_NONBLOCK, O_NOFOLLOW } = NodeFSP.constants;
      const handle = await NodeFSP.open(file, O_RDONLY | (O_NONBLOCK ?? 0) | (O_NOFOLLOW ?? 0));
      try {
        const current = await handle.stat({ bigint: true });
        if (
          !current.isFile() ||
          current.dev !== expected.dev ||
          current.ino !== expected.ino ||
          current.size !== expected.size ||
          current.mtimeNs !== expected.mtimeNs ||
          (await NodeFSP.realpath(file)) !== file
        )
          return null;
        const bytes = new Uint8Array(Number(current.size));
        let offset = 0;
        while (offset < bytes.length) {
          const { bytesRead } = await handle.read(bytes.subarray(offset));
          if (!bytesRead) return null;
          offset += bytesRead;
        }
        if (bytes.includes(0)) return null;
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } finally {
        await handle.close();
      }
    },
    catch: readFailure,
  });
});

const statFile = (file: string) => NodeFSP.stat(file, { bigint: true });

function gitStatus(
  result: GitVcsDriver.ExecuteGitResult | null,
): Pick<WorktreeLane, "branch" | "cleanliness"> {
  if (!result || result.exitCode !== 0 || result.stderrTruncated) {
    return { branch: null, cleanliness: "unknown" };
  }
  const rawLines = result.stdout.split(/\r?\n/);
  const lines =
    result.stdoutTruncated && !/\r?\n$/.test(result.stdout) ? rawLines.slice(0, -1) : rawLines;
  const branch = lines.find((line) => line.startsWith("# branch.head "))?.slice(14);
  const dirty = lines.some((line) => line.length > 0 && !line.startsWith("# "));
  return {
    branch: !branch || branch === "(detached)" ? null : branch,
    cleanliness: dirty ? "dirty" : result.stdoutTruncated ? "unknown" : "clean",
  };
}

const make = Effect.gen(function* () {
  const projects = yield* ProjectService.ProjectService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cache = new Map<string, Cached>();

  const worktrees = Effect.fn("PlanBoardService.worktrees")(function* (workspaceRoot: string) {
    const paths = yield* git.listWorktreePaths(workspaceRoot).pipe(Effect.orElseSucceed(() => []));
    return yield* Effect.forEach(
      paths.slice(0, 16),
      (checkoutPath, index) =>
        git
          .execute({
            operation: "PlanBoardService.status",
            cwd: checkoutPath,
            args: [
              "--no-optional-locks",
              "-c",
              "core.fsmonitor=false",
              "status",
              "--porcelain=v2",
              "--branch",
              "--untracked-files=normal",
            ],
            env: { GIT_OPTIONAL_LOCKS: "0" },
            timeoutMs: 1000,
            maxOutputBytes: 4096,
            appendTruncationMarker: true,
            stopAtOutputLimit: true,
            allowNonZeroExit: true,
          })
          .pipe(
            Effect.orElseSucceed(() => null),
            Effect.map((result) => ({ checkoutPath, isMain: index === 0, ...gitStatus(result) })),
          ),
      { concurrency: 3 },
    );
  });

  const resolve = Effect.fn("PlanBoardService.resolve")(function* (root: string, relative: string) {
    const candidate = path.join(root, relative);
    const info = yield* fs
      .lstat(candidate)
      .pipe(
        Effect.catch((e) =>
          isAbsentEntryError(e) ? Effect.succeed(null) : Effect.fail(fileFailure(e)),
        ),
      );
    if (!info) return null;
    const real = yield* fs.realPath(candidate).pipe(Effect.mapError(fileFailure));
    const local = path.relative(root, real);
    if (
      path.isAbsolute(local) ||
      local === ".." ||
      local.startsWith(".." + path.sep) ||
      local.split(path.sep).some((part) => /^(archive|templates)$/i.test(part))
    )
      return yield* malformed;
    return real;
  });

  const discover = Effect.fn("PlanBoardService.discover")(function* (
    projectId: ProjectId,
    root: string,
    budget: { bytes: number },
  ) {
    const documents: PlanDocumentSummary[] = [];
    const visited = new Set<string>();
    const load = Effect.fn("PlanBoardService.load")(function* (relative: string) {
      const file = yield* resolve(root, relative);
      if (file === null || visited.has(file)) return null;
      if (visited.size >= 32) return yield* new PlanBoardError({ reason: "budget" });
      visited.add(file);
      const stat = yield* Effect.tryPromise({ try: () => statFile(file), catch: readFailure });
      if (!stat.isFile() || stat.size > 262_144n || !/\.md$/i.test(file)) return yield* malformed;
      const key = `${projectId.length}:${projectId}${file}`;
      const version = `${stat.dev}:${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}`;
      const existing = cache.get(key);
      if (existing?.version === version && existing.parsed.summary.relativePath === relative) {
        cache.delete(key);
        cache.set(key, existing);
        return existing.parsed;
      }
      if (stat.size > budget.bytes) return yield* new PlanBoardError({ reason: "budget" });
      budget.bytes -= Number(stat.size);
      const markdown = yield* readMarkdown(file, stat);
      if (markdown === null) return yield* malformed;
      const parsed = parsePlanMarkdown(markdown, relative, Number(stat.mtimeNs) / 1e6);
      cache.delete(key);
      cache.set(key, { projectId, version, parsed });
      if (cache.size > 256) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      return parsed;
    });

    for (const relative of entrypoints) {
      const primary = yield* load(relative);
      if (!primary) continue;
      for (const [link, status] of primary.links) {
        if (documents.length >= 16 || visited.size >= 32) break;
        const linked = yield* load(link);
        if (linked)
          documents.push(status === "unknown" ? linked.summary : { ...linked.summary, status });
      }
      if (!documents.length) documents.push(primary.summary);
      return documents;
    }

    const directory = yield* resolve(root, ".context/plans");
    if (directory) {
      const names = yield* fs.readDirectory(directory).pipe(Effect.mapError(fileFailure));
      for (const name of names
        .filter((name) => /\.md$/i.test(name))
        .sort()
        .slice(0, 32)) {
        if (documents.length >= 16 || visited.size >= 32) break;
        const parsed = yield* load(`.context/plans/${name}`);
        if (parsed) documents.push(parsed.summary);
      }
    }
    return documents;
  });

  const getBoard = Effect.fn("PlanBoardService.getBoard")(
    function* (input: PlanBoardGetInput) {
      const active = yield* projects.listShells().pipe(
        Effect.tapError((cause) => Effect.logWarning("Could not list plan projects", cause._tag)),
        Effect.mapError(() => new PlanBoardError({ reason: "projects" })),
      );
      const byId = new Map(active.map((project) => [project.id, project]));
      for (const [key, value] of cache) if (!byId.has(value.projectId)) cache.delete(key);
      const ids = input.projectIds ?? active.slice(0, 20).map((project) => project.id);
      if (ids.length > 20) return yield* new PlanBoardError({ reason: "invalid_project" });
      const selected = [];
      for (const id of new Set(ids)) {
        const project = byId.get(id);
        if (!project) return yield* new PlanBoardError({ reason: "invalid_project" });
        selected.push(project);
      }
      const budget = { bytes: 2 * 1024 * 1024 };
      const entries = yield* Effect.forEach(
        selected,
        ({ id: projectId, workspaceRoot }) =>
          Effect.gen(function* (): Effect.fn.Return<ProjectPlanBoardEntry, PlanBoardError> {
            const base = {
              projectId,
              workspaceRoot,
              fetchedAt: DateTime.formatIso(yield* DateTime.now),
              documents: [],
              worktrees: [],
            };
            if (!path.isAbsolute(workspaceRoot)) return { ...base, state: "unsupported" };
            const root = yield* fs.realPath(workspaceRoot).pipe(Effect.orElseSucceed(() => null));
            if (!root) return { ...base, state: "inaccessible" };
            const info = yield* fs.stat(root).pipe(Effect.orElseSucceed(() => null));
            if (!info) return { ...base, state: "inaccessible" };
            if (info.type !== "Directory") return { ...base, state: "unsupported" };
            const result = yield* discover(projectId, root, budget).pipe(
              Effect.catchIf((e) => typeof e === "string", Effect.succeed),
            );
            if (typeof result === "string") return { ...base, state: result };
            const lanes = input.inferWorktrees ? yield* worktrees(workspaceRoot) : [];
            return {
              ...base,
              state: result.length ? "plan" : lanes.length ? "inferred" : "missing",
              documents: result,
              worktrees: lanes,
            };
          }),
        { concurrency: 3 },
      );
      return { entries };
    },
    Effect.timeoutOrElse({
      duration: 3000,
      orElse: () => Effect.fail(new PlanBoardError({ reason: "timeout" })),
    }),
  );

  return PlanBoardService.of({ getBoard });
});

export const layer = Layer.effect(PlanBoardService, make);
