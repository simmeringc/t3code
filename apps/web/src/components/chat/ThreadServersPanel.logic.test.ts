import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { LocalTcpListener } from "@t3tools/contracts/localPorts";
import type { DiscoveredLocalServer } from "@t3tools/contracts/preview";
import { expect, it } from "vite-plus/test";
import {
  displayProcessName,
  formatFreedPortsMessage,
  formatStopConfirmMessage,
  partitionLocalPorts,
  toggleFavoritePort,
} from "./ThreadServersPanel.logic";

const currentThreadId = ThreadId.make("current");
const other = ThreadId.make("other");
const projectId = ProjectId.make("project");
const defaults = {
  currentThreadId,
  threadsById: new Map([[other, { title: "API work", projectId }]]),
  projectsById: new Map([[projectId, { title: "Workspace" }]]),
  favoritePorts: [],
  discoveredServers: [],
  tcpListeners: [],
};

function listener(port: number, overrides: Partial<LocalTcpListener> = {}): LocalTcpListener {
  return {
    port,
    pid: 123,
    processName: "/opt/homebrew/bin/node",
    startedAt: "Tue Dec 15 12:30:00 2026",
    host: "localhost",
    bindAddress: "127.0.0.1",
    protocol: "tcp",
    url: null,
    threadId: null,
    projectId: null,
    projectName: null,
    checkoutRoot: null,
    cwd: null,
    stoppable: true,
    portCountForPid: 1,
    ...overrides,
  };
}

function web(port: number, overrides: Partial<DiscoveredLocalServer> = {}): DiscoveredLocalServer {
  return {
    host: "localhost",
    port,
    pid: 123,
    url: `http://localhost:${port}/`,
    terminal: null,
    processName: "node",
    ...overrides,
  };
}

it("partitions each listener once and keeps starred current-thread ports in order", () => {
  const groups = partitionLocalPorts({
    ...defaults,
    favoritePorts: [5432, 8080, 3001],
    discoveredServers: [
      web(3001, { agent: { threadId: currentThreadId } }),
      web(8080, { agent: { threadId: other } }),
      web(5173, { agent: { threadId: other } }),
      web(4000),
    ],
    tcpListeners: [
      listener(5432, { projectId }),
      listener(3000, { threadId: currentThreadId }),
      listener(6379, { checkoutRoot: "/src/deep/repo" }),
      listener(6000, { projectId, projectName: "folder" }),
      listener(3001),
    ],
  });
  expect(groups.thisThread.map((row) => row.port)).toEqual([3000, 3001]);
  expect(groups.favorites.map((row) => row.port)).toEqual([5432, 8080]);
  expect(groups.otherThreads).toMatchObject([
    { port: 5173, threadTitle: "API work", projectLabel: "Workspace" },
  ]);
  expect(groups.projectCheckouts.map((row) => row.projectLabel)).toEqual(["Workspace", "repo"]);
  expect(groups.otherProcesses).toMatchObject([{ port: 4000, stopTarget: null }]);
});

it.each([123, null])(
  "enriches a web listener with pid %s and preserves its URL, attribution and raw stop identity",
  (pid) => {
    const server = web(5173, {
      pid,
      terminal: { threadId: currentThreadId, terminalId: "term" },
      agent: { threadId: other },
    });
    const tcp = listener(5173, {
      cwd: "/src/app",
      threadId: other,
      projectName: "app",
      portCountForPid: 2,
    });
    const groups = partitionLocalPorts({
      ...defaults,
      discoveredServers: [server],
      tcpListeners: [tcp],
    });
    expect(Object.values(groups).flat()).toHaveLength(1);
    expect(groups.thisThread[0]).toMatchObject({
      url: server.url,
      terminal: server.terminal,
      agent: server.agent,
      discoveredServer: server,
      projectLabel: "app",
      cwd: tcp.cwd,
      processName: tcp.processName,
      stopTarget: {
        kind: "tcp",
        pid: 123,
        port: 5173,
        startedAt: tcp.startedAt,
        rawProcessName: tcp.processName,
        displayName: "node",
        portCountForPid: 2,
      },
    });
  },
);

it("keeps different PIDs on the same port distinct and resets confirmation on PID reuse", () => {
  const rows = (startedAt: string) =>
    partitionLocalPorts({
      ...defaults,
      discoveredServers: [web(3000, { pid: 456 })],
      tcpListeners: [listener(3000, { startedAt })],
    }).otherProcesses;
  expect(rows("first").map((row) => row.pid)).toEqual([123, 456]);
  expect(rows("first")[1]?.stopTarget).toBeNull();
  expect(rows("first")[0]?.key).not.toEqual(rows("second")[0]?.key);
});

it("never falls back to discovered Stop for a protected or unidentified TCP listener", () => {
  const server = web(8080, { agent: { threadId: currentThreadId } });
  for (const overrides of [{ stoppable: false }, { processName: null }]) {
    const groups = partitionLocalPorts({
      ...defaults,
      discoveredServers: [server],
      tcpListeners: [listener(8080, overrides)],
    });
    expect(groups.thisThread[0]?.stopTarget).toBeNull();
  }
  const { thisThread } = partitionLocalPorts({ ...defaults, discoveredServers: [server] });
  expect(thisThread[0]?.stopTarget).toEqual({
    kind: "discovered",
    pid: 123,
    port: 8080,
    displayName: "node",
  });
});

it("keeps HTTPS protocol from discovered server when TCP sniff falls back to tcp", () => {
  const server = web(5173, {
    url: "https://localhost:5173/",
    agent: { threadId: currentThreadId },
  });
  const tcp = listener(5173, { protocol: "tcp", url: null });
  const { thisThread } = partitionLocalPorts({
    ...defaults,
    discoveredServers: [server],
    tcpListeners: [tcp],
  });
  expect(thisThread[0]).toMatchObject({
    url: "https://localhost:5173/",
    protocol: "https",
  });
});

it("toggles pins without retaining duplicate or unsorted ports", () => {
  expect(toggleFavoritePort([8080, 80, 80], 443)).toEqual([80, 443, 8080]);
  expect(toggleFavoritePort([8080, 80, 80], 80)).toEqual([8080]);
});

it("formats confirmations, force escalation and freed ports", () => {
  expect(displayProcessName("/Applications/Postgres.app/bin/postgres")).toBe("postgres");
  expect(displayProcessName(null)).toBeNull();
  const target = partitionLocalPorts({ ...defaults, tcpListeners: [listener(5173)] })
    .otherProcesses[0]!.stopTarget!;
  expect(formatStopConfirmMessage(target, "confirm-term")).toBe(
    "End node (pid 123)? Sends SIGTERM.",
  );
  expect(
    formatStopConfirmMessage(
      { ...target, kind: "tcp", startedAt: "start", rawProcessName: "node", portCountForPid: 2 },
      "confirm-term",
    ),
  ).toBe("End node (pid 123)? Sends SIGTERM and closes 2 ports.");
  expect(formatStopConfirmMessage(target, "confirm-kill")).toBe(
    "node (pid 123) did not exit. Force kill (SIGKILL)?",
  );
  expect(formatFreedPortsMessage([5173])).toBe("Port 5173 is free");
  expect(formatFreedPortsMessage([5173, 5174])).toBe("Closed 2 ports (:5173, :5174)");
});
