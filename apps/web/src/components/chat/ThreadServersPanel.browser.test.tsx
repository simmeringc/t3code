import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { LocalTcpListener, LocalTcpPortsSnapshot } from "@t3tools/contracts/localPorts";
import type { DiscoveredLocalServer } from "@t3tools/contracts/preview";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  servers: [] as DiscoveredLocalServer[],
  openPreview: vi.fn(),
  stopTcp: vi.fn(),
  stopServer: vi.fn(),
  connected: true,
  visible: true,
}));
const shell = vi.hoisted(() => ({ openExternal: vi.fn(async (_url: string) => undefined) }));

vi.mock("~/env", () => ({ isElectron: true }));
vi.mock(import("../../state/portForwards"), async (importOriginal) => ({
  ...(await importOriginal()),
  canForwardPorts: () => true,
  useForwardLocality: () => "remote" as const,
  usePortForwards: () => [],
  forwardPort: (async (environmentId: string, remotePort: number) => ({
    environmentId,
    remotePort,
    localPort: 45000,
  })) as never,
}));
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
}));
vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironment: (() => ({
    connection: { phase: state.connected ? "connected" : "disconnected" },
    entry: { target: { _tag: "BearerConnectionTarget", connectionId: "saved:remote" } },
    serverConfig: { environment: { capabilities: { localServerStop: true } } },
  })) as never,
}));
vi.mock(import("../../localApi"), async (importOriginal) => ({
  ...(await importOriginal()),
  readLocalApi: (() => ({ shell })) as never,
}));

vi.mock(import("../../portDiscoveryState"), async (importOriginal) => ({
  ...(await importOriginal()),
  useDiscoveredPortsState: () => ({ servers: state.servers, configuredUrlProbing: false }),
}));
vi.mock(import("../../hooks/useDocumentVisible"), () => ({
  useDocumentVisible: () => state.visible,
}));
vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useQuietThreadShells: (() => [
    { environmentId: "env", id: "b", title: "API work", projectId: "app" },
  ]) as never,
  useProjects: (() => [{ environmentId: "env", id: "app", title: "Workspace" }]) as never,
  readThreadShell: () => null,
}));
vi.mock(import("../preview/openDiscoveredPort"), () => ({
  openDiscoveredPort: state.openPreview,
}));
vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: ((command: unknown) =>
    command === previewEnvironment.stopLocalTcpProcess ? state.stopTcp : state.stopServer) as never,
}));

import { act, render } from "../../../test/render";
import { getClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { appAtomRegistry, AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { previewEnvironment } from "../../state/preview";
import { toastManager } from "../ui/toast";
import { HiddenThreadContext } from "./backgroundThread";
import "~/index.css";
import { ThreadServersPanel } from "./ThreadServersPanel";

const otherKey = "t3code:live-ports:other-open:v1";
const listener: LocalTcpListener = {
  port: 5432,
  pid: 123,
  startedAt: "Tue Dec 15 12:30:00 2026",
  processName: "/Applications/Postgres.app/bin/postgres",
  protocol: "tcp",
  url: null,
  bindAddress: "127.0.0.1",
  host: "localhost",
  cwd: "/src/deep/db",
  projectId: null,
  projectName: "Database",
  checkoutRoot: "/src/deep",
  threadId: null,
  stoppable: true,
  portCountForPid: 2,
};

function web(port: number, threadId: string): DiscoveredLocalServer {
  return {
    host: "localhost",
    pid: port,
    port,
    url: `http://localhost:${port}`,
    terminal: null,
    agent: { threadId: ThreadId.make(threadId) },
    processName: "node",
  };
}

function mockTcp(listeners: LocalTcpListener[]) {
  const snapshot: LocalTcpPortsSnapshot = { supported: true, scannedAt: "now", listeners };
  const atom = Atom.make(AsyncResult.success(snapshot));
  return vi.spyOn(previewEnvironment, "localTcpPorts").mockReturnValue(atom);
}

function resetPreferences() {
  localStorage.removeItem(otherKey);
  updateClientSettings({
    livePortsShowOtherLocalPorts: true,
    livePortsTcpDiscoveryEnabled: false,
    livePortsFavoritePorts: [],
  });
}

function setup() {
  resetPreferences();
  state.servers = Array.from({ length: 10 }, (_, index) => web(3000 + index, "a"));
  state.connected = true;
  state.visible = true;
  state.openPreview.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.stopTcp.mockReset();
  state.stopServer.mockReset();
  const allowed = Atom.make(true);
  vi.spyOn(previewEnvironment.stopLocalServer, "permissionAtom").mockReturnValue(allowed);
  vi.spyOn(previewEnvironment.stopLocalTcpProcess, "permissionAtom").mockReturnValue(allowed);
  return {
    [Symbol.dispose]() {
      vi.restoreAllMocks();
      resetPreferences();
    },
  };
}

const panel = (threadId: string) => (
  <div className="w-[260px]">
    <ThreadServersPanel
      environmentId={EnvironmentId.make("env")}
      threadId={ThreadId.make(threadId)}
    />
  </div>
);

it("opens a remote server in the system browser through the forward a modified click starts", async () => {
  using _setup = setup();
  shell.openExternal.mockClear();
  await using _screen = await render(panel("a"));
  await page.getByText("localhost:3000", { exact: true }).click({ modifiers: ["ControlOrMeta"] });
  await vi.waitFor(() =>
    expect(shell.openExternal).toHaveBeenCalledWith("http://localhost:45000/"),
  );
});

it("pins another thread's server above the other threads, persists it, and jumps to that thread", async () => {
  using _setup = setup();
  state.servers = [web(3000, "a"), web(5173, "b"), web(4000, "c")];
  await using screen = await render(panel("a"));
  await expect.element(screen.getByText("This thread")).toBeVisible();
  const other = screen.getByRole("button", { name: /Other local ports/ });
  await expect.element(other).toHaveAttribute("aria-expanded", "false");
  await other.click();
  await expect.element(screen.getByText("Workspace · API work · node")).toBeVisible();
  const row5173 = screen.getByText("localhost:5173", { exact: true });
  await row5173.hover();
  const star5173 = screen.getByRole("button", { name: "Star localhost:5173" });
  await expect.element(star5173).toBeVisible();
  await row5173.hover();
  await star5173.click();
  await expect.element(screen.getByText("Pinned")).toBeVisible();
  expect(getClientSettings().livePortsFavoritePorts).toEqual([5173]);
  expect(localStorage.getItem(otherKey)).toBe("true");
  expect(
    screen
      .getByRole("listitem")
      .all()
      .map((item) => item.element().textContent),
  ).toEqual([
    expect.stringContaining("localhost:3000"),
    expect.stringContaining("localhost:5173"),
    expect.stringContaining("localhost:4000"),
  ]);
  await screen.getByText("localhost:5173", { exact: true }).hover();
  await screen.getByRole("button", { name: "Open thread API work" }).click();
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/env/b"));
});

it("keeps discovery available in an empty thread, opts into TCP, copies addresses and folds other processes", async () => {
  using _setup = setup();
  state.servers = [];
  const query = mockTcp([
    listener,
    {
      ...listener,
      projectName: null,
      checkoutRoot: null,
      pid: 456,
      port: 6379,
      processName: "redis",
      stoppable: false,
    },
  ]);
  using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await using screen = await render(panel("a"));
  await screen.getByRole("button", { name: /Other local ports/ }).click();
  const toggle = screen.getByRole("button", { name: "API & DB TCP" });
  await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
  expect(query).not.toHaveBeenCalled();
  await toggle.click();
  expect(getClientSettings().livePortsTcpDiscoveryEnabled).toBe(true);
  await expect.element(screen.getByText("Other checkouts")).toBeVisible();
  await expect.element(screen.getByText("TCP", { exact: true })).toBeVisible();
  await screen.getByText("localhost:5432", { exact: true }).click();
  expect(write).toHaveBeenCalledWith("localhost:5432");
  const processes = screen.getByRole("button", { name: "Other processes (1)" });
  await expect.element(processes).toHaveAttribute("aria-expanded", "false");
  await processes.click();
  await expect.element(screen.getByText("localhost:6379", { exact: true })).toBeVisible();
  expect(screen.getByRole("button", { name: "Stop localhost:6379" }).query()).toBeNull();
  await toggle.click();
  await expect.element(screen.getByText("Other checkouts")).not.toBeInTheDocument();
});

it("requires separate SIGTERM and SIGKILL confirmations with the exact TCP identity", async () => {
  using _setup = setup();
  state.servers = [];
  mockTcp([{ ...listener, threadId: ThreadId.make("a") }]);
  localStorage.setItem(otherKey, "true");
  updateClientSettings({ livePortsTcpDiscoveryEnabled: true });
  using toast = vi.spyOn(toastManager, "add");
  state.stopTcp
    .mockResolvedValueOnce(
      AsyncResult.success({ status: "still-alive", freedPorts: [], remainingPorts: [5432, 5433] }),
    )
    .mockResolvedValueOnce(
      AsyncResult.success({ status: "stopped", freedPorts: [5432, 5433], remainingPorts: [] }),
    );
  await using screen = await render(panel("a"));
  await screen.getByText("localhost:5432", { exact: true }).hover();
  await screen.getByRole("button", { name: "Stop localhost:5432" }).click();
  await expect
    .element(screen.getByText("End postgres (pid 123)? Sends SIGTERM and closes 2 ports."))
    .toBeVisible();
  expect(state.stopTcp).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Stop", exact: true }).click();
  await expect
    .element(screen.getByText("postgres (pid 123) did not exit. Force kill (SIGKILL)?"))
    .toBeVisible();
  const identity = {
    pid: 123,
    port: 5432,
    processName: listener.processName,
    startedAt: listener.startedAt,
  };
  expect(state.stopTcp).toHaveBeenCalledExactlyOnceWith({
    environmentId: "env",
    input: { ...identity, force: false },
  });
  await screen.getByRole("button", { name: "Force kill", exact: true }).click();
  expect(state.stopTcp).toHaveBeenNthCalledWith(2, {
    environmentId: "env",
    input: { ...identity, force: true },
  });
  expect(toast).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Closed 2 ports (:5432, :5433)" }),
  );
  expect(state.stopServer).not.toHaveBeenCalled();
});

it("does not subscribe to TCP for a closed section, hidden thread, background window or disconnected host", async () => {
  using _setup = setup();
  updateClientSettings({ livePortsTcpDiscoveryEnabled: true });
  const query = mockTcp([listener]);
  await using screen = await render(panel("a"));
  localStorage.setItem(otherKey, "true");
  await screen.rerender(<HiddenThreadContext value={true}>{panel("a")}</HiddenThreadContext>);
  state.visible = false;
  await screen.rerender(panel("a"));
  state.connected = false;
  state.visible = true;
  await screen.rerender(panel("b"));
  expect(query).not.toHaveBeenCalled();
  state.connected = true;
  await screen.rerender(panel("a"));
  await expect.element(screen.getByText("Other checkouts")).toBeVisible();
  expect(query).toHaveBeenCalled();
});

it("discards escalation when a PID is reused and never downgrades protected rows to PID-only Stop", async () => {
  using _setup = setup();
  state.servers = [{ ...web(5432, "a"), pid: listener.pid }];
  localStorage.setItem(otherKey, "true");
  updateClientSettings({ livePortsTcpDiscoveryEnabled: true });
  const snapshot = (tcp: LocalTcpListener) =>
    AsyncResult.success<LocalTcpPortsSnapshot>({
      supported: true,
      scannedAt: tcp.startedAt,
      listeners: [tcp],
    });
  const atom = Atom.make(snapshot(listener));
  using _query = vi.spyOn(previewEnvironment, "localTcpPorts").mockReturnValue(atom);
  state.stopTcp.mockResolvedValueOnce(
    AsyncResult.success({
      status: "still-alive",
      freedPorts: [],
      remainingPorts: [5432, 5433],
    }),
  );
  await using screen = await render(
    <AppAtomRegistryProvider>{panel("a")}</AppAtomRegistryProvider>,
  );
  await screen.getByText("localhost:5432", { exact: true }).hover();
  const stop = screen.getByRole("button", { name: "Stop localhost:5432" });
  await stop.click();
  await screen.getByRole("button", { name: "Stop", exact: true }).click();
  const force = screen.getByRole("button", { name: "Force kill", exact: true });
  await expect.element(force).toBeVisible();
  const replacement = { ...listener, startedAt: "Tue Dec 15 13:30:00 2026" };
  await act(() => appAtomRegistry.set(atom, snapshot(replacement)));
  await expect.element(force).not.toBeInTheDocument();
  await expect.element(stop).toBeInTheDocument();
  await act(() => appAtomRegistry.set(atom, snapshot({ ...replacement, stoppable: false })));
  await expect.element(stop).not.toBeInTheDocument();
  // Missing from an active TCP snapshot must not downgrade to PID-only Stop.
  await act(() =>
    appAtomRegistry.set(
      atom,
      AsyncResult.success<LocalTcpPortsSnapshot>({
        supported: true,
        scannedAt: "missing",
        listeners: [],
      }),
    ),
  );
  expect(stop.query()).toBeNull();
  // Collapsing Other local ports pauses TCP polling and restores This thread's upstream Stop.
  await screen.getByRole("button", { name: /Other local ports/ }).click();
  await expect.element(stop).toBeInTheDocument();
  expect(state.stopTcp).toHaveBeenCalledTimes(1);
  expect(state.stopServer).not.toHaveBeenCalled();
});

it("allows canceling a web-only stop and confirms the selected PID and port", async () => {
  using _setup = setup();
  state.servers = [web(3000, "a")];
  state.stopServer.mockResolvedValueOnce(AsyncResult.success(undefined));
  await using screen = await render(panel("a"));
  const stop = screen.getByRole("button", { name: "Stop localhost:3000" });
  await screen.getByText("localhost:3000", { exact: true }).hover();
  await stop.click();
  await screen.getByRole("button", { name: "Cancel" }).click();
  expect(state.stopServer).not.toHaveBeenCalled();
  await screen.getByText("localhost:3000", { exact: true }).hover();
  await stop.click();
  await screen.getByRole("button", { name: "Stop", exact: true }).click();
  expect(state.stopServer).toHaveBeenCalledExactlyOnceWith({
    environmentId: "env",
    input: { pid: 3000, port: 3000 },
  });
  expect(state.stopTcp).not.toHaveBeenCalled();
});

it("opens an HTTPS API from a checkout in the current thread and copies its URL", async () => {
  using _setup = setup();
  state.servers = [];
  const url = "https://localhost:8443";
  mockTcp([{ ...listener, url, port: 8443, protocol: "https", processName: "node" }]);
  localStorage.setItem(otherKey, "true");
  updateClientSettings({ livePortsTcpDiscoveryEnabled: true });
  using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await using screen = await render(panel("a"));
  await expect.element(screen.getByText("HTTPS", { exact: true })).toBeVisible();
  await screen.getByText("localhost:8443", { exact: true }).click();
  expect(state.openPreview).toHaveBeenCalledWith(
    expect.objectContaining({
      threadRef: { environmentId: "env", threadId: "a" },
      port: expect.objectContaining({ url, port: 8443 }),
    }),
  );
  await screen.getByText("localhost:8443", { exact: true }).hover();
  await screen.getByRole("button", { name: "Copy https://localhost:8443" }).click();
  expect(write).toHaveBeenCalledWith(url);
});
