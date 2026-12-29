// oxlint-disable effecttsgo/node-builtin-import -- Provider indexes need read-only node:sqlite, file URL decoding and bounded positional reads of transcript and Git headers.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";
import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import type { AnalyticsScan } from "./UsageService.ts";

type Entry = AnalyticsScan["records"][number];
interface Project {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
}
interface UsageThread {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly worktreePath: string | null;
  readonly title: string;
  readonly provider: UsageProviderKind | undefined;
  readonly updatedAtMs: number;
  readonly createdAtMs: number;
  readonly working: boolean;
}
interface Metadata {
  cwd?: string | undefined;
  title?: string | undefined;
  parent?: string | undefined;
}

function cachedReader<A>(
  limit: number,
  read: (path: string) => Promise<A> | A,
  includeWal = false,
) {
  const cache = new Map<
    string,
    {
      mtimeMs: number;
      size: number;
      walMtimeMs: number | null;
      walSize: number | null;
      value: A;
    }
  >();
  return async (path: string) => {
    try {
      const stat = await NodeFSP.lstat(path);
      if (!stat.isFile()) return undefined;
      const wal = includeWal
        ? await NodeFSP.lstat(`${path}-wal`).catch(() => undefined)
        : undefined;
      const walMtimeMs = wal?.isFile() ? wal.mtimeMs : null;
      const walSize = wal?.isFile() ? wal.size : null;
      const previous = cache.get(path);
      if (
        previous &&
        previous.mtimeMs === stat.mtimeMs &&
        previous.size === stat.size &&
        previous.walMtimeMs === walMtimeMs &&
        previous.walSize === walSize
      ) {
        cache.delete(path);
        cache.set(path, previous);
        return previous.value;
      }
      const value = await read(path);
      cache.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, walMtimeMs, walSize, value });
      if (cache.size > limit) cache.delete(cache.keys().next().value!);
      return value;
    } catch {
      // A provider may be writing, replacing or locking its index. Retry failures on the next read.
      return undefined;
    }
  };
}

async function prefix(path: string, length: number) {
  const file = await NodeFSP.open(path, "r");
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await file.read(buffer, 0, length, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}

function stringValue(value: unknown) {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function workspace(value: unknown) {
  if (typeof value !== "string") return undefined;
  try {
    const uris: unknown = JSON.parse(value);
    if (Array.isArray(uris)) {
      for (const uri of uris) {
        if (typeof uri !== "string" || !uri.startsWith("file://")) continue;
        try {
          return NodeURL.fileURLToPath(uri);
        } catch {
          continue;
        }
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function readIndex(path: string) {
  const agy = NodePath.basename(path) === "conversation_summaries.db";
  const db = new NodeSqlite.DatabaseSync(path, { readOnly: true, allowExtension: false });
  try {
    const rows = db.prepare(
      agy
        ? "SELECT conversation_id, title, workspace_uris, parent_conversation_id FROM conversation_summaries"
        : "SELECT session_id, cwd, title FROM session_docs",
    );
    const sessions = new Map<string, Metadata>();
    for (const row of rows.iterate()) {
      const id = stringValue(agy ? row.conversation_id : row.session_id);
      if (!id) continue;
      sessions.set(id, {
        cwd: agy ? workspace(row.workspace_uris) : stringValue(row.cwd),
        title: stringValue(row.title),
        parent: stringValue(row.parent_conversation_id),
      });
    }
    for (const item of sessions.values()) {
      if (item.cwd || !item.parent) continue;
      const chain = new Set<Metadata>();
      let cursor: Metadata | undefined = item;
      while (cursor && !cursor.cwd && cursor.parent && !chain.has(cursor)) {
        chain.add(cursor);
        cursor = sessions.get(cursor.parent);
      }
      for (const child of chain) {
        child.cwd = cursor?.cwd;
        child.parent = undefined;
      }
    }
    return sessions;
  } finally {
    db.close();
  }
}

async function readHeader(path: string) {
  const header = await prefix(path, 65536);
  for (const line of header.split("\n")) {
    if (!line.includes('"cwd"')) continue;
    try {
      const event = JSON.parse(line) as { cwd?: unknown; payload?: { cwd?: unknown } };
      const cwd = stringValue(event.cwd) ?? stringValue(event.payload?.cwd);
      if (cwd) return cwd;
    } catch {
      // Codex session_meta can extend past the prefix with long base instructions.
      const match = /"cwd"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(line);
      if (match) return stringValue(JSON.parse(match[1]!));
    }
  }
  return undefined;
}

function ancestors(path: string) {
  const paths = [path];
  while (NodePath.dirname(path) !== path) {
    path = NodePath.dirname(path);
    paths.push(path);
  }
  return paths;
}

function projectInfo(root: string | null, project?: Project) {
  return {
    projectKey: project?.id ?? root ?? "__unattributed__",
    label: project?.title ?? (root ? NodePath.basename(root) || root : "Unattributed"),
    workspaceRoot: project?.workspaceRoot ?? root,
    projectId: project?.id ?? null,
    unattributed: root === null,
  };
}

async function forEachPath(paths: Iterable<string>, read: (path: string) => Promise<void>) {
  const queue = paths[Symbol.iterator]();
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let next = queue.next(); !next.done; next = queue.next()) await read(next.value);
    }),
  );
}

export function makeAttributionReader() {
  const index = cachedReader(64, readIndex, true);
  const header = cachedReader(4096, readHeader);
  const pointer = cachedReader(4096, async (file) => (await prefix(file, 4096)).trim());

  async function readSessions(provider: UsageProviderKind, root: string) {
    if (provider === "antigravity") {
      const name = "conversation_summaries.db";
      const local = await index(NodePath.join(root, name));
      return (
        local ??
        (NodePath.basename(root) === "conversations"
          ? index(NodePath.join(root, "..", name))
          : undefined)
      );
    }
    const names = await NodeFSP.readdir(root).catch(() => []);
    const sessions = new Map<string, Metadata>();
    for (const name of names.filter((name) => name.endsWith(".sqlite")).sort()) {
      const rows = await index(NodePath.join(root, name));
      if (rows) for (const [id, item] of rows) sessions.set(id, item);
    }
    return sessions;
  }

  async function canonicalRoot(cwd: string) {
    for (const dir of ancestors(cwd)) {
      const git = NodePath.join(dir, ".git");
      const ref = await pointer(git);
      if (!ref) {
        if ((await NodeFSP.lstat(git).catch(() => undefined))?.isDirectory()) break;
        continue;
      }
      if (!ref.startsWith("gitdir:")) break;
      const gitDir = NodePath.resolve(dir, ref.slice(7).trim());
      const common = await pointer(NodePath.join(gitDir, "commondir"));
      if (!common) break;
      const target = NodePath.resolve(gitDir, common);
      if (NodePath.basename(target) === ".git") return NodePath.dirname(target);
      break;
    }
    return cwd;
  }

  return async (
    entries: readonly Entry[],
    projects: readonly Project[],
    threads: readonly UsageThread[],
  ) => {
    const byId = new Map(projects.map((project) => [project.id, project]));
    const byRoot = new Map(
      projects.map((project) => [NodePath.resolve(project.workspaceRoot), project]),
    );
    const worktrees = new Map<string, Project>();
    const working = new Set<ProjectId>();
    const candidates = new Map<string, UsageThread[]>();
    for (const thread of threads) {
      const project = byId.get(thread.projectId);
      if (thread.worktreePath && project)
        worktrees.set(NodePath.resolve(thread.worktreePath), project);
      if (thread.working) working.add(thread.projectId);
      const key = thread.projectId + "\0" + thread.provider;
      const list = candidates.get(key) ?? [];
      list.push(thread);
      candidates.set(key, list);
    }
    const roots = new Map<string, Entry>();
    const source = (entry: Entry) => entry.record.provider + "\0" + entry.root;
    const files = new Set<string>();
    for (const entry of entries) {
      const { record, filePath } = entry;
      if (record.provider === "antigravity" || record.provider === "grok")
        roots.set(source(entry), entry);
      if (!record.cwd && (record.provider === "claude" || record.provider === "codex"))
        files.add(filePath);
    }
    const indexes = new Map<string, Map<string, Metadata>>();
    const headers = new Map<string, string>();
    await forEachPath(roots.keys(), async (key) => {
      const { record, root } = roots.get(key)!;
      const sessions = await readSessions(record.provider, root);
      if (sessions) indexes.set(key, sessions);
    });
    await forEachPath(files, async (file) => {
      const cwd = await header(file);
      if (cwd) headers.set(file, cwd);
    });

    const metadata = (entry: Entry) => indexes.get(source(entry))?.get(entry.record.sessionId);
    const cwdOf = (entry: Entry) =>
      entry.record.cwd ?? metadata(entry)?.cwd ?? headers.get(entry.filePath);
    const directories = new Set<string>();
    for (const entry of entries) {
      const cwd = cwdOf(entry);
      if (cwd && NodePath.isAbsolute(cwd)) directories.add(cwd);
    }
    const resolved = new Map<string, ReturnType<typeof projectInfo>>();
    const find = (paths: string[], map: Map<string, Project>) => {
      for (const path of paths) {
        const project = map.get(path);
        if (project) return project;
      }
      return undefined;
    };
    await forEachPath(directories, async (cwd) => {
      const normalized = NodePath.resolve(cwd);
      const paths = ancestors(normalized);
      const project = find(paths, worktrees) ?? find(paths, byRoot);
      const root = project ? normalized : await canonicalRoot(normalized);
      resolved.set(cwd, projectInfo(root, project ?? byRoot.get(root)));
    });

    const unknown = projectInfo(null);
    const projectFor = (entry: Entry) => resolved.get(cwdOf(entry) ?? "") ?? unknown;
    const sessionFor = (entry: Entry) => {
      const { record } = entry;
      const project = projectFor(entry);
      const cwd = cwdOf(entry);
      const paths = cwd ? ancestors(NodePath.resolve(cwd)) : [];
      const worktree = paths.find((path) => worktrees.has(path));
      let match: UsageThread | undefined;
      let distance = Infinity;
      for (const thread of candidates.get(project.projectId + "\0" + record.provider) ?? []) {
        const threadRoot = thread.worktreePath ? NodePath.resolve(thread.worktreePath) : undefined;
        if (worktree !== threadRoot) continue;
        if (record.timestampMs < thread.createdAtMs) continue;
        const delta = Math.abs(thread.updatedAtMs - record.timestampMs);
        if (delta <= 600_000 && delta < distance) {
          match = thread;
          distance = delta;
        }
      }
      return {
        title: metadata(entry)?.title ?? match?.title ?? record.sessionId.slice(0, 12),
        threadId: match?.id ?? null,
        working: match?.working ?? false,
      };
    };
    return { projectFor, sessionFor, working };
  };
}
