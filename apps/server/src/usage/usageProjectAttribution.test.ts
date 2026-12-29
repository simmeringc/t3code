// oxlint-disable effecttsgo/node-builtin-import -- Tests create isolated provider SQLite indexes and Git and JSONL files in temporary directories.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";
import { expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import { EMPTY_TOTALS } from "@t3tools/provider-core/server/usage";
import { makeAttributionReader } from "./usageProjectAttribution.ts";

function entry(root: string, provider: UsageProviderKind, sessionId: string, cwd?: string) {
  return {
    root,
    filePath: NodePath.join(root, sessionId + ".jsonl"),
    record: {
      provider,
      sessionId,
      ...(cwd ? { cwd } : {}),
      model: "model",
      timestampMs: 123,
      dedupeKey: null,
      totals: EMPTY_TOTALS,
      speed: "standard" as const,
      reportedCostUsd: null,
    },
  };
}

it("inherits a parent workspace, decodes a file URI and keeps titles local to the provider", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "usage-index-"),
  );
  const root = temp.path;
  const repo = NodePath.join(root, "main repo");
  const conversations = NodePath.join(root, "conversations");
  await NodeFSP.mkdir(conversations);
  const agy = new NodeSqlite.DatabaseSync(NodePath.join(root, "conversation_summaries.db"));
  try {
    agy.exec(
      "CREATE TABLE conversation_summaries(conversation_id, title, workspace_uris, parent_conversation_id)",
    );
    const insert = agy.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)");
    insert.run("child", "Child title", "[]", "parent");
    insert.run("parent", "Parent title", JSON.stringify([NodeURL.pathToFileURL(repo).href]), null);
    insert.run("cycle", "Cycle", "[]", "cycle");
  } finally {
    agy.close();
  }
  const grok = new NodeSqlite.DatabaseSync(NodePath.join(root, "session_search.sqlite"));
  try {
    grok.exec("CREATE TABLE session_docs(session_id, cwd, title)");
    grok
      .prepare("INSERT INTO session_docs VALUES (?, ?, ?)")
      .run("child", NodePath.join(repo, "src"), "Other title");
  } finally {
    grok.close();
  }
  const child = entry(conversations, "antigravity", "child");
  const cycle = entry(conversations, "antigravity", "cycle");
  const other = entry(root, "grok", "child");
  const project = { id: ProjectId.make("main"), title: "Main", workspaceRoot: repo };
  const result = await makeAttributionReader()([child, cycle, other], [project], []);
  expect(result.projectFor(child)).toMatchObject({ projectId: project.id, workspaceRoot: repo });
  expect(result.projectFor(other)).toEqual(result.projectFor(child));
  expect(result.sessionFor(child).title).toBe("Child title");
  expect(result.sessionFor(other).title).toBe("Other title");
  expect(result.projectFor(cycle).unattributed).toBe(true);
});

it("recovers warm-cache headers and resolves thread, nested project and Git roots in order", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "usage-tree-"));
  const base = temp.path;
  const repo = NodePath.join(base, "repo");
  const worktree = NodePath.join(base, "tree");
  const gitDir = NodePath.join(repo, ".git", "worktrees", "tree");
  await NodeFSP.mkdir(gitDir, { recursive: true });
  await NodeFSP.mkdir(worktree);
  await NodeFSP.writeFile(
    NodePath.join(worktree, ".git"),
    "gitdir: " + NodePath.relative(worktree, gitDir),
  );
  await NodeFSP.writeFile(NodePath.join(gitDir, "commondir"), "../..");
  const claude = entry(base, "claude", "one");
  const codex = entry(base, "codex", "two");
  const child = entry(base, "claude", "three", NodePath.join(repo, "nested", "src"));
  await NodeFSP.writeFile(claude.filePath, JSON.stringify({ cwd: worktree }));
  await NodeFSP.writeFile(
    codex.filePath,
    JSON.stringify({
      type: "session_meta",
      payload: { cwd: worktree, instructions: "x".repeat(70000) },
    }),
  );
  const read = makeAttributionReader();
  const project = { id: ProjectId.make("root"), title: "Main", workspaceRoot: repo };
  const nested = {
    ...project,
    id: ProjectId.make("nested"),
    workspaceRoot: NodePath.join(repo, "nested"),
  };
  const rows = [claude, codex, child];
  const git = await read(rows, [project, nested], []);
  expect(git.projectFor(claude).projectId).toBe(project.id);
  expect(git.projectFor(codex)).toEqual(git.projectFor(claude));
  expect(git.projectFor(child).projectId).toBe(nested.id);
  const thread = {
    id: ThreadId.make("thread"),
    title: "Matching task",
    projectId: nested.id,
    worktreePath: worktree,
    working: true,
    provider: "codex" as const,
    createdAtMs: 0,
    updatedAtMs: 150,
  };
  const mapped = await read(rows, [project, nested], [thread]);
  expect(mapped.projectFor(codex).projectId).toBe(nested.id);
  expect(mapped.sessionFor(codex)).toEqual({
    title: thread.title,
    threadId: thread.id,
    working: true,
  });
  expect(mapped.sessionFor(claude).threadId).toBeNull();
  await NodeFSP.writeFile(
    claude.filePath,
    JSON.stringify({ cwd: NodePath.join(base, "different") }),
  );
  const changed = await read(rows, [], []);
  expect(changed.projectFor(claude).label).toBe("different");
  expect(changed.projectFor(codex).workspaceRoot).toBe(repo);
});

it("leaves missing and corrupt indexes unattributed without creating a database", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "usage-fallback-"),
  );
  const read = makeAttributionReader();
  for (const provider of ["antigravity", "grok"] as const) {
    const root = NodePath.join(temp.path, provider);
    await NodeFSP.mkdir(root);
    const item = entry(root, provider, "unknown");
    const missing = await read([item], [], []);
    expect(await NodeFSP.readdir(root)).toEqual([]);
    expect(missing.projectFor(item)).toMatchObject({
      projectKey: "__unattributed__",
      label: "Unattributed",
      unattributed: true,
    });
    const path = NodePath.join(
      root,
      provider === "grok" ? "bad.sqlite" : "conversation_summaries.db",
    );
    await NodeFSP.writeFile(path, "broken");
    expect((await read([item], [], [])).projectFor(item)).toEqual(missing.projectFor(item));
    expect(await NodeFSP.readFile(path, "utf8")).toBe("broken");
  }
});

it("refreshes cached SQLite attribution indexes when WAL appends new rows", async () => {
  await using temp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "usage-wal-"));
  const root = NodePath.join(temp.path, "antigravity");
  const workspace = NodePath.join(temp.path, "wal-project");
  await NodeFSP.mkdir(root, { recursive: true });
  await NodeFSP.mkdir(workspace, { recursive: true });
  const dbPath = NodePath.join(root, "conversation_summaries.db");
  const db = new NodeSqlite.DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;");
    db.exec(
      "CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, workspace_uris TEXT, parent_conversation_id TEXT)",
    );
    const insert = db.prepare(
      "INSERT INTO conversation_summaries (conversation_id, title, workspace_uris, parent_conversation_id) VALUES (?, ?, ?, ?)",
    );
    const uris = JSON.stringify([NodeURL.pathToFileURL(workspace).href]);
    insert.run("c1", "First", uris, "");

    const read = makeAttributionReader();
    const firstItem = entry(root, "antigravity", "c1");
    const secondItem = entry(root, "antigravity", "c2");
    const before = await read([firstItem, secondItem], [], []);
    expect(before.projectFor(firstItem).label).toBe("wal-project");
    expect(before.projectFor(secondItem).unattributed).toBe(true);

    insert.run("c2", "Second", uris, "");
    const after = await read([firstItem, secondItem], [], []);
    expect(after.projectFor(secondItem).label).toBe("wal-project");
    expect(after.sessionFor(secondItem).title).toBe("Second");
  } finally {
    db.close();
  }
});
