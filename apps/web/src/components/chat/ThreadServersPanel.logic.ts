import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { LocalTcpListener } from "@t3tools/contracts/localPorts";
import type { DiscoveredLocalServer } from "@t3tools/contracts/preview";
import { msg, mSource } from "gt-react";
import type { MessageResolver } from "../../i18n/messages";

export function displayProcessName(raw: string | null): string | null {
  return raw?.split(/[\\/]/).filter(Boolean).at(-1) ?? null;
}

export function toggleFavoritePort(favorites: readonly number[], port: number): number[] {
  const ports = new Set(favorites);
  if (!ports.delete(port)) ports.add(port);
  return [...ports].sort((a, b) => a - b);
}

interface PartitionInput {
  readonly currentThreadId: ThreadId;
  readonly discoveredServers: readonly DiscoveredLocalServer[];
  readonly tcpListeners: readonly LocalTcpListener[];
  readonly favoritePorts: readonly number[];
  readonly threadsById: ReadonlyMap<
    ThreadId,
    { readonly title: string; readonly projectId: ProjectId | null }
  >;
  readonly projectsById: ReadonlyMap<ProjectId, { readonly title: string }>;
}

function resolveStopTarget(server: DiscoveredLocalServer | null, tcp: LocalTcpListener | null) {
  if (tcp) {
    if (!tcp.stoppable || tcp.processName === null) return null;
    return {
      kind: "tcp",
      pid: tcp.pid,
      port: tcp.port,
      startedAt: tcp.startedAt,
      rawProcessName: tcp.processName,
      displayName: displayProcessName(tcp.processName) ?? "process",
      portCountForPid: tcp.portCountForPid,
    } as const;
  }
  if (server && server.pid !== null && (server.terminal || server.agent)) {
    return {
      kind: "discovered",
      pid: server.pid,
      port: server.port,
      displayName: displayProcessName(server.processName) ?? "server",
    } as const;
  }
  return null;
}

export type StopTarget = NonNullable<ReturnType<typeof resolveStopTarget>>;
export type StopStage = "confirm-term" | "confirm-kill";

export function formatStopConfirmMessage(
  target: StopTarget,
  stage: StopStage,
  resolve: MessageResolver = mSource,
) {
  const { displayName, pid } = target;
  if (stage === "confirm-kill") {
    return resolve(msg`${{ displayName }} (pid ${{ pid }}) did not exit. Force kill (SIGKILL)?`);
  }
  return target.kind === "tcp" && target.portCountForPid > 1
    ? resolve(
        msg`End ${{ displayName }} (pid ${{ pid }})? Sends SIGTERM and closes ${{ count: target.portCountForPid }} ports.`,
      )
    : resolve(msg`End ${{ displayName }} (pid ${{ pid }})? Sends SIGTERM.`);
}

export function formatFreedPortsMessage(
  ports: readonly number[],
  resolve: MessageResolver = mSource,
) {
  if (!ports.length) return resolve(msg("Process exited"));
  if (ports.length === 1) return resolve(msg`Port ${{ port: ports[0] }} is free`);
  const list = ports.map((port) => `:${port}`).join(", ");
  return resolve(msg`Closed ${{ count: ports.length }} ports (${{ list }})`);
}

function portRow(
  input: PartitionInput,
  server: DiscoveredLocalServer | null,
  tcp: LocalTcpListener | null,
) {
  const threadId = server?.terminal?.threadId ?? server?.agent?.threadId ?? tcp?.threadId ?? null;
  const thread = threadId === null ? undefined : input.threadsById.get(threadId);
  const projectId = thread?.projectId ?? tcp?.projectId ?? null;
  const checkoutRoot = tcp?.checkoutRoot ?? null;
  const projectLabel =
    (projectId && input.projectsById.get(projectId)?.title) ??
    (tcp?.projectId && input.projectsById.get(tcp.projectId)?.title) ??
    tcp?.projectName ??
    displayProcessName(checkoutRoot);
  const stopTarget = resolveStopTarget(server, tcp);
  const port = server?.port ?? tcp!.port;
  const pid = tcp?.pid ?? server?.pid ?? null;
  const url = server?.url ?? tcp?.url ?? null;
  return {
    // A replacement listener must never inherit a confirmation, even if its PID is reused.
    key: JSON.stringify([port, pid, stopTarget]),
    port,
    pid,
    host: server?.host ?? tcp!.host,
    url,
    protocol:
      tcp && tcp.protocol !== "tcp"
        ? tcp.protocol
        : url?.startsWith("https:")
          ? "https"
          : url !== null
            ? "http"
            : "tcp",
    bindAddress: tcp?.bindAddress ?? null,
    startedAt: tcp?.startedAt ?? null,
    processName: tcp ? tcp.processName : (server?.processName ?? null),
    cwd: tcp?.cwd ?? null,
    projectId,
    projectName: tcp?.projectName ?? null,
    projectLabel,
    checkoutRoot,
    threadId,
    threadTitle: thread?.title ?? null,
    terminal: server?.terminal ?? null,
    agent: server?.agent ?? null,
    discoveredServer: server,
    stoppable: stopTarget !== null,
    portCountForPid: tcp?.portCountForPid ?? 1,
    stopTarget,
    isFavorite: input.favoritePorts.includes(port),
  };
}

export type LocalPortRow = ReturnType<typeof portRow>;

export function partitionLocalPorts(input: PartitionInput) {
  const byPort = new Map<number, LocalTcpListener>();
  const byIdentity = new Map<string, LocalTcpListener>();
  for (const tcp of input.tcpListeners) {
    byPort.set(tcp.port, tcp);
    byIdentity.set(`${tcp.pid}:${tcp.port}`, tcp);
  }
  const rows = new Map<string, LocalPortRow>();
  for (const server of input.discoveredServers) {
    const tcp =
      server.pid === null
        ? byPort.get(server.port)
        : byIdentity.get(`${server.pid}:${server.port}`);
    const key = `${server.pid ?? tcp?.pid}:${server.port}`;
    if (!rows.has(key) || server.pid !== null) rows.set(key, portRow(input, server, tcp ?? null));
  }
  for (const [key, tcp] of byIdentity) {
    if (!rows.has(key)) rows.set(key, portRow(input, null, tcp));
  }

  const thisThread: LocalPortRow[] = [];
  const favorites: LocalPortRow[] = [];
  const otherThreads: LocalPortRow[] = [];
  const projectCheckouts: LocalPortRow[] = [];
  const otherProcesses: LocalPortRow[] = [];
  for (const row of [...rows.values()].sort(
    (a, b) => a.port - b.port || (a.pid ?? 0) - (b.pid ?? 0),
  )) {
    if (row.threadId === input.currentThreadId) thisThread.push(row);
    else if (row.isFavorite) favorites.push(row);
    else if (row.threadId !== null) otherThreads.push(row);
    else if (row.projectId !== null || row.checkoutRoot !== null) projectCheckouts.push(row);
    else otherProcesses.push(row);
  }
  return { thisThread, favorites, otherThreads, projectCheckouts, otherProcesses };
}
