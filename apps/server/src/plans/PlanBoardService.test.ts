import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { type OrchestrationProjectShell, ProjectId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";
import * as ProjectService from "../project/ProjectService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as PlanBoardService from "./PlanBoardService.ts";

function project(workspaceRoot: string, id = "project"): OrchestrationProjectShell {
  return {
    id: ProjectId.make(id),
    workspaceRoot,
    title: id,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

const harness = Effect.fn("PlanBoardTest.harness")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const temp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-plan-" });
  const root = path.join(temp, "repo");
  yield* fs.makeDirectory(root);
  const active = [project(root)];
  const listWorktreePaths = vi.fn<GitVcsDriver.GitVcsDriver["Service"]["listWorktreePaths"]>(() =>
    Effect.succeed([]),
  );
  const execute = vi.fn<GitVcsDriver.GitVcsDriver["Service"]["execute"]>(({ cwd }) =>
    Effect.succeed({
      exitCode: ChildProcessSpawner.ExitCode(cwd === "error" ? 1 : 0),
      stdout:
        cwd === "dirty"
          ? "# branch.head (detached)\n? changed\n"
          : cwd === "large-dirty"
            ? "# branch.oid abc\n# branch.head feature\n? changed-1\n? partial"
            : cwd === "large"
              ? "# branch.oid abc\n# branch.head main\n? partial"
              : "# branch.oid abc\n# branch.head main\n",
      stderr: "",
      stdoutTruncated: cwd === "large" || cwd === "large-dirty",
      stderrTruncated: false,
    }),
  );
  const projects: Partial<ProjectService.ProjectService["Service"]> = {
    listShells: () => Effect.succeed(active),
  };
  const git: Partial<GitVcsDriver.GitVcsDriver["Service"]> = { listWorktreePaths, execute };
  const lstat = vi.fn(fs.lstat);
  const context = yield* Layer.build(
    PlanBoardService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(
            ProjectService.ProjectService,
            projects as ProjectService.ProjectService["Service"],
          ),
          Layer.succeed(GitVcsDriver.GitVcsDriver, git as GitVcsDriver.GitVcsDriver["Service"]),
          Layer.succeed(FileSystem.FileSystem, { ...fs, lstat }),
        ),
      ),
    ),
  );
  const { getBoard } = Context.get(context, PlanBoardService.PlanBoardService);
  const read = (inferWorktrees = false) =>
    getBoard({ inferWorktrees }).pipe(Effect.map(({ entries }) => entries[0]));
  const write = Effect.fn("PlanBoardTest.write")(function* (name: string, text: string) {
    const file = path.join(root, name);
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, text);
  });
  return { fs, path, root, active, write, read, getBoard, listWorktreePaths, execute, lstat };
});

it.layer(NodeServices.layer)("PlanBoardService", (it) => {
  it.effect("reads the repository index once per linked plan and uses its current badges", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      h.active[0] = project(h.path.resolve(import.meta.dirname, "../../../.."));
      const entry = yield* h.read();
      expect(entry?.state).toBe("plan");
      const documents = new Map(entry?.documents.map((doc) => [doc.relativePath, doc]));
      expect(documents.size).toBe(entry?.documents.length);
      expect(documents.get("docs/custom/plans/autopilot-plan-board-plan.md")?.progress).toEqual({
        done: null,
        total: 3,
      });
      expect(
        documents.get("docs/custom/plans/zen-privacy-and-ci-status-plan.md")?.progress,
      ).toEqual({ done: null, total: 5 });
      expect(h.listWorktreePaths).not.toHaveBeenCalled();
      expect(h.execute).not.toHaveBeenCalled();
    }),
  );

  it.effect("prioritizes the first index, deduplicates, and never follows a second hop", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.write("PLAN.md", "# Lower priority");
      yield* h.write("docs/plans/README.md", "# Second index");
      yield* h.write(
        "docs/custom/plans/README.md",
        "[plan](a/README.md) · `Implemented` [duplicate](./a/README.md) [excluded](archive/old.md)",
      );
      yield* h.write(
        "docs/custom/plans/a/README.md",
        "# Linked\n- **Status:** Approved\n[second](b.md)",
      );
      yield* h.write("docs/custom/plans/a/b.md", "# Unexpected");
      expect((yield* h.read())?.documents).toMatchObject([{ title: "Linked", status: "done" }]);
    }),
  );

  it.effect("rejects unknown and removed ids before discovery and evicts cached summaries", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      const id = ProjectId.make("project");
      const invalid = yield* h
        .getBoard({ inferWorktrees: true, projectIds: [id, ProjectId.make("other")] })
        .pipe(Effect.flip);
      expect(invalid.reason).toBe("invalid_project");
      expect(h.lstat).not.toHaveBeenCalled();
      yield* h.write("PLAN.md", "# A\n- [x] task");
      expect(
        (yield* h.getBoard({ inferWorktrees: false, projectIds: [id, id] })).entries,
      ).toHaveLength(1);
      const initial = (yield* h.read())?.documents[0];
      expect(initial?.progress).toEqual({ done: 1, total: 1 });
      expect((yield* h.read())?.documents[0]).toBe(initial);
      h.active.length = 0;
      expect(
        (yield* h.getBoard({ inferWorktrees: false, projectIds: [id] }).pipe(Effect.flip)).reason,
      ).toBe("invalid_project");
      h.active.push(project(h.root));
      expect((yield* h.read())?.documents[0]).not.toBe(initial);
      yield* h.write("PLAN.md", "# Updated");
      expect((yield* h.read())?.documents[0]?.title).toBe("Updated");
    }),
  );

  it.effect("distinguishes unsupported roots and permission failures from missing plans", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      h.listWorktreePaths.mockReturnValue(Effect.succeed([h.root]));
      h.lstat.mockReturnValueOnce(
        Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method: "lstat",
          }),
        ),
      );
      expect((yield* h.read(true))?.state).toBe("inaccessible");
      yield* h.write("file", "text");
      h.active[0] = project(h.path.join(h.root, "file"));
      expect((yield* h.read(true))?.state).toBe("unsupported");
      expect(h.listWorktreePaths).not.toHaveBeenCalled();
    }),
  );

  it.effect("rejects escaping primary and linked symlinks including sibling path prefixes", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.write("../repo-other/private.md", "# Outside");
      const outside = h.path.join(h.root + "-other", "private.md");
      yield* h.fs.symlink(outside, h.path.join(h.root, "PLAN.md"));
      expect((yield* h.read(true))?.state).toBe("malformed");
      yield* h.write("docs/plans/README.md", "[plan](escape.md)");
      yield* h.fs.symlink(outside, h.path.join(h.root, "docs/plans/escape.md"));
      expect((yield* h.read(true))?.state).toBe("malformed");
      expect(h.listWorktreePaths).not.toHaveBeenCalled();
    }),
  );

  it.effect("rejects a FIFO before opening it and never infers over malformed plans", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const code = yield* spawner.exitCode(
        ChildProcess.make("mkfifo", [h.path.join(h.root, "PLAN.md")]),
      );
      expect(code).toBe(0);
      expect((yield* h.read(true))?.state).toBe("malformed");
      expect(h.listWorktreePaths).not.toHaveBeenCalled();
    }),
  );

  it.effect("rejects oversized, NUL, invalid UTF-8 and non-file entrypoints", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      const file = h.path.join(h.root, "PLAN.md");
      yield* h.write("PLAN.md", "x".repeat(262_145));
      expect((yield* h.read())?.state).toBe("malformed");
      yield* h.write("PLAN.md", "a\0b");
      expect((yield* h.read())?.state).toBe("malformed");
      yield* h.fs.writeFile(file, new Uint8Array([255]));
      expect((yield* h.read())?.state).toBe("malformed");
      yield* h.fs.remove(file);
      yield* h.fs.makeDirectory(file);
      expect((yield* h.read())?.state).toBe("malformed");
    }),
  );

  it.effect("falls through to lower-precedence entrypoints when docs is a regular file", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.write("docs", "not a directory");
      yield* h.write("PLAN.md", "# Fallback Plan");
      expect(yield* h.read()).toMatchObject({
        state: "plan",
        documents: [{ relativePath: "PLAN.md", title: "Fallback Plan" }],
      });
    }),
  );

  it.effect(
    "sorts context documents, caps documents and limits the default project selection",
    () =>
      Effect.gen(function* () {
        const h = yield* harness();
        for (let i = 18; i > 0; i--) yield* h.write(`.context/plans/${i}.md`, "# " + i);
        yield* h.write(".context/plans/archive/old.md", "# Old");
        const docs = (yield* h.read())?.documents;
        expect(docs).toHaveLength(16);
        expect(docs?.slice(0, 3).map((doc) => doc.title)).toEqual(["1", "10", "11"]);
        for (let i = 0; i < 21; i++) h.active.push(project("unsupported", String(i)));
        expect((yield* h.getBoard({ inferWorktrees: false })).entries).toHaveLength(20);
        expect((yield* h.getBoard({ inferWorktrees: false, projectIds: [] })).entries).toEqual([]);
      }),
  );

  it.effect("shares the two MiB budget across projects including concurrently read files", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.write("PLAN.md", "x".repeat(262_144));
      for (let i = 1; i <= 8; i++) h.active.push(project(h.root, String(i)));
      const error = yield* h.getBoard({ inferWorktrees: false }).pipe(Effect.flip);
      expect(error.reason).toBe("budget");
    }),
  );

  it.effect(
    "gates git and maps branch, dirty, truncated and failing statuses with read-only options",
    () =>
      Effect.gen(function* () {
        const h = yield* harness();
        expect((yield* h.read())?.state).toBe("missing");
        expect(h.listWorktreePaths).not.toHaveBeenCalled();
        expect(h.execute).not.toHaveBeenCalled();
        expect((yield* h.read(true))?.state).toBe("missing");
        h.listWorktreePaths.mockReturnValue(
          Effect.succeed([
            h.root,
            "dirty",
            "large-dirty",
            "large",
            "error",
            ...Array<string>(20).fill("extra"),
          ]),
        );
        const inferred = yield* h.read(true);
        expect(inferred?.state).toBe("inferred");
        expect(inferred?.worktrees).toHaveLength(16);
        expect(inferred?.worktrees.slice(0, 5)).toMatchObject([
          { isMain: true, branch: "main", cleanliness: "clean" },
          { isMain: false, branch: null, cleanliness: "dirty" },
          { isMain: false, branch: "feature", cleanliness: "dirty" },
          { isMain: false, branch: "main", cleanliness: "unknown" },
          { cleanliness: "unknown" },
        ]);
        expect(h.execute).toHaveBeenCalledWith(
          expect.objectContaining({
            cwd: h.root,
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
          }),
        );
        yield* h.write("PLAN.md", "# Plan");
        expect(yield* h.read(true)).toMatchObject({
          state: "plan",
          worktrees: inferred?.worktrees,
        });
      }),
  );

  it.effect("interrupts a stalled git query at the call deadline", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      h.listWorktreePaths.mockReturnValue(Effect.never);
      const fiber = yield* h.read(true).pipe(Effect.flip, Effect.forkChild);
      yield* TestClock.adjust(3000);
      expect((yield* Fiber.join(fiber)).reason).toBe("timeout");
    }),
  );
});
