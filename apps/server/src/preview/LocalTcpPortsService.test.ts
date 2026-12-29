// oxlint-disable-next-line effecttsgo/node-builtin-import -- The sniffer needs an actual loopback HTTP server accepting raw HEAD requests.
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { LocalTcpPortsSnapshot } from "@t3tools/contracts/localPorts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import { makeThread, threadCreatedEvent } from "../../testkit/PersistenceFixtures.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProcessLauncher from "../process/ProcessLauncher.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as Ports from "./LocalTcpPortsService.ts";

const isSnapshot = Schema.is(LocalTcpPortsSnapshot);
const input = {
  pid: 101,
  port: 4567,
  processName: "/opt/Dev Tools/node",
  startedAt: "Tue Dec  8 20:10:05 2026",
};
const output = (stdout: string, code: number | null = 0): ProcessRunner.ProcessRunOutput => ({
  stdout,
  stderr: "",
  code: code === null ? null : ChildProcessSpawner.ExitCode(code),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});
const tree = [
  "10 1 10 501 parent",
  "20 10 20 501 server",
  "30 20 30 501 launcher",
  "40 20 40 501 child",
  "50 30 50 501 child",
].join("\n");
const row = (pid: number, comm = input.processName, uid = 501) =>
  `  ${pid}  ${uid} ${input.startedAt}    ${comm}\n`;

function fixture() {
  const state = {
    platform: "darwin" as NodeJS.Platform,
    uid: 501 as number | undefined,
    listeners: "p101\ncnode\nn*:7654\nn127.0.0.1:4567\nn[::1]:4567\n",
    cwds: "",
    cwdExitCode: 0,
    identities: row(101),
    identityExitCode: undefined as number | null | undefined,
    table: tree + "\n101 1 101 501 " + input.processName,
    tableExitCode: 0 as number | null,
    git: new Map<string, string>(),
    missing: false,
    scanFailed: false,
  };
  const signaler = vi.fn((_pid: number, _signal: "SIGTERM" | "SIGKILL") => {});
  const sniffer = vi.fn(({ host }: { host: string; port: number; processName: string | null }) =>
    Effect.succeed(host === "::1" ? ("https" as const) : ("http" as const)),
  );
  const calls: ProcessRunner.ProcessRunInput[] = [];
  const run: ProcessRunner.ProcessRunner["Service"]["run"] = (request) =>
    Effect.suspend(() => {
      calls.push(request);
      const { command, args, cwd } = request;
      if (command === "lsof") {
        if (state.missing)
          return Effect.fail(
            new ProcessRunner.ProcessSpawnError({
              command,
              argumentCount: args.length,
              cause: PlatformError.systemError({
                _tag: "NotFound",
                module: "ChildProcess",
                method: "spawn",
                description: "missing lsof",
              }),
            }),
          );
        if (state.scanFailed) return Effect.succeed(output("", 2));
        return Effect.succeed(
          args.includes("cwd") ? output(state.cwds, state.cwdExitCode) : output(state.listeners),
        );
      }
      if (command === "ps")
        return Effect.succeed(
          args.includes("-A")
            ? output(state.table, state.tableExitCode)
            : output(
                state.identities,
                state.identityExitCode !== undefined
                  ? state.identityExitCode
                  : state.identities
                    ? 0
                    : 1,
              ),
        );
      if (command === "git" && cwd) {
        const root = state.git.get(cwd);
        return Effect.succeed(root ? output(root + "\n") : output("", 128));
      }
      return Effect.die("unexpected command");
    });
  const layer = (realSockets = false) =>
    Ports.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(ProcessRunner.ProcessRunner, { run }),
          Layer.succeed(ProcessLauncher.ProcessLauncher, { currentPid: Effect.succeed(30) }),
          Layer.succeed(HostProcess.Platform, state.platform),
          Layer.succeed(Ports.CurrentServerPid, 20),
          Layer.succeed(Ports.CurrentUidReader, () => state.uid),
          Layer.succeed(Ports.ProcessSignaler, signaler),
          realSockets ? Layer.empty : Layer.succeed(Ports.ProtocolSniffer, sniffer),
        ),
      ),
    );
  return { state, calls, signaler, sniffer, layer };
}

it.effect(
  "batches unique PIDs and keeps only local bindings, with one probe per process and port",
  () => {
    const { state, calls, sniffer, layer } = fixture();
    state.listeners += [
      "n[::]:3100",
      "n[::1]:3101",
      "n[::1]:3102",
      "n127.0.0.1:3102",
      "n*:0",
      "n*:65536",
      "n*:123junk",
      "p102",
      "cpostgres",
      "n0.0.0.0:3100",
      "p103",
      "cnode",
      "n192.168.1.5:3333",
      "p104",
      "cnode",
      "n*:5432",
    ].join("\n");
    state.cwds = "p101\nn/work/Dev Tools/api\np102\nn/\np104\nn/usr/local";
    state.identities += row(102, "/usr/bin/postgres") + row(104);
    return Effect.gen(function* () {
      const service = yield* Ports.LocalTcpPortsService;
      const result = yield* service.listPorts();
      expect(isSnapshot(result)).toBe(true);
      expect(result.supported).toBe(true);
      expect(calls.filter((c) => c.command === "lsof").map((c) => c.args)).toEqual([
        ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"],
        ["-nP", "-a", "-d", "cwd", "-F", "pn", "-p", "101,102,104"],
      ]);
      expect(calls.filter((c) => c.command === "ps").map((c) => c.args)).toEqual(
        expect.arrayContaining([
          ["-ww", "-o", "pid=,uid=,lstart=,comm=", "-p", "101,102,104"],
          ["-A", "-ww", "-o", "pid=,ppid=,pgid=,uid=,comm="],
        ]),
      );
      expect(result.listeners.map((l) => [l.pid, l.port, l.bindAddress, l.protocol])).toEqual([
        [101, 3100, "[::]", "https"],
        [102, 3100, "0.0.0.0", "tcp"],
        [101, 3101, "[::1]", "https"],
        [101, 3102, "127.0.0.1", "http"],
        [101, 4567, "127.0.0.1", "http"],
        [104, 5432, "*", "tcp"],
        [101, 7654, "*", "http"],
      ]);
      expect(result.listeners[4]).toMatchObject({
        ...input,
        host: "localhost",
        cwd: "/work/Dev Tools/api",
        url: "http://localhost:4567",
        portCountForPid: 5,
        stoppable: true,
      });
      expect(result.listeners[0]?.url).toBe("https://localhost:3100");
      expect(result.listeners[5]?.url).toBeNull();
      expect(sniffer).toHaveBeenCalledTimes(5);
      expect(
        sniffer.mock.calls.every(
          ([probe]) => probe.processName === input.processName && probe.port !== 5432,
        ),
      ).toBe(true);
      yield* service.listPorts();
      expect(sniffer).toHaveBeenCalledTimes(5);
      yield* TestClock.adjust("30 seconds");
      yield* service.listPorts();
      expect(sniffer).toHaveBeenCalledTimes(10);
      state.identities = row(101).replace("2026", "2025");
      yield* service.listPorts();
      expect(sniffer).toHaveBeenCalledTimes(15);
      expect(calls.filter((c) => c.command === "git")).toHaveLength(1);
    }).pipe(Effect.provide(layer()));
  },
);

it.effect("retains surviving listeners when macOS lsof reports a partial cwd selection", () => {
  const { state, layer } = fixture();
  state.listeners += "p102\nn*:8888";
  state.cwds = "p101\nfcwd\nn/work/app";
  state.cwdExitCode = 1;
  return Effect.gen(function* () {
    const service = yield* Ports.LocalTcpPortsService;
    const { listeners } = yield* service.listPorts();
    expect(listeners.map((listener) => [listener.pid, listener.port, listener.cwd])).toEqual([
      [101, 4567, "/work/app"],
      [101, 7654, "/work/app"],
    ]);
  }).pipe(Effect.provide(layer()));
});

it.effect(
  "matches the deepest checkout at a path boundary and caches successful and failed Git reads",
  () => {
    const { state, calls, layer } = fixture();
    const paths = [
      "/work/app/nested tree/api",
      "/work/app/src",
      "/work/app2/src",
      "/elsewhere",
      "/",
      "/System",
      "/usr/bin",
      "/var",
      "/private/var/tmp",
      "/unknown",
      "/unknown",
    ];
    state.listeners = paths.map((_, i) => `p${101 + i}\nn*:${8000 + i}\n`).join("");
    state.cwds = paths.map((path, i) => `p${101 + i}\nn${path}\n`).join("");
    state.identities = paths.map((_, i) => row(101 + i)).join("");
    state.git.set(paths[0]!, "/work/app");
    state.git.set(paths[2]!, "/work/app2");
    state.git.set(paths[3]!, "/work/app/nested tree");
    const projectId = ProjectId.make("project");
    const threadId = ThreadId.make("thread");
    const stores = Layer.mergeAll(
      ProjectStore.layer,
      ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
    ).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));
    return Effect.gen(function* () {
      const projects = yield* ProjectStore.ProjectStoreV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const at = "2026-01-01T00:00:00.000Z";
      yield* projects.apply({
        aggregateKind: "project",
        aggregateId: projectId,
        sequence: 1,
        eventId: EventId.make("created"),
        type: "project.created",
        occurredAt: at,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: {
          projectId,
          title: "App",
          workspaceRoot: "/work/app/",
          defaultModelSelection: null,
          scripts: [],
          createdAt: at,
          updatedAt: at,
        },
      });
      yield* projections.apply(
        threadCreatedEvent(
          "thread-created",
          makeThread(threadId, DateTime.makeUnsafe(at), {
            projectId,
            worktreePath: "/work/app/nested tree",
          }),
        ),
      );
      const service = yield* Ports.LocalTcpPortsService;
      const { listeners } = yield* service.listPorts();
      const nested = {
        projectName: "App",
        projectId,
        checkoutRoot: "/work/app/nested tree",
        threadId,
      };
      expect(listeners[0]).toMatchObject(nested);
      expect(listeners[1]).toMatchObject({
        projectName: "App",
        projectId,
        checkoutRoot: "/work/app",
        threadId: null,
      });
      expect(listeners[2]).toMatchObject({
        projectName: "app2",
        projectId: null,
        checkoutRoot: "/work/app2",
        threadId: null,
      });
      expect(listeners[3]).toMatchObject(nested);
      for (const listener of listeners.slice(4))
        expect(listener).toMatchObject({
          projectName: null,
          projectId: null,
          checkoutRoot: null,
          threadId: null,
        });
      yield* service.listPorts();
      expect(calls.filter((c) => c.command === "git").map((c) => c.cwd)).toEqual([
        ...paths.slice(0, 4),
        "/unknown",
      ]);
      yield* TestClock.adjust("60 seconds");
      yield* service.listPorts();
      expect(calls.filter((c) => c.command === "git")).toHaveLength(10);
    }).pipe(Effect.provide(layer().pipe(Layer.provideMerge(stores))));
  },
);

it.effect(
  "distinguishes an empty scan, absent lsof, a failed command and an unsupported host",
  () => {
    const { state, calls, layer } = fixture();
    state.listeners = "";
    const list = Ports.LocalTcpPortsService.use((service) => service.listPorts());
    return Effect.gen(function* () {
      expect(yield* list.pipe(Effect.provide(layer()))).toMatchObject({
        supported: true,
        listeners: [],
      });
      state.missing = true;
      expect(yield* list.pipe(Effect.provide(layer()))).toMatchObject({
        supported: false,
        listeners: [],
      });
      state.missing = false;
      state.scanFailed = true;
      expect(yield* list.pipe(Effect.provide(layer()), Effect.flip)).toMatchObject({
        reason: "scan-failed",
      });
      state.platform = "win32";
      expect(yield* list.pipe(Effect.provide(layer()))).toMatchObject({
        supported: false,
        listeners: [],
      });
      expect(calls.map((c) => c.command)).toEqual(["lsof", "lsof", "lsof"]);
    });
  },
);

const listen = (server: NodeNet.Server) =>
  Effect.acquireRelease(
    Effect.callback<number, Error>((resume) => {
      server.once("error", (cause) => resume(Effect.fail(cause)));
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (address && typeof address !== "string") resume(Effect.succeed(address.port));
      });
    }),
    () =>
      Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void));
      }),
  );

it.live(
  "sniffs real loopback HTTP without an HTML requirement and leaves banner protocols as TCP",
  () =>
    Effect.gen(function* () {
      const { state, layer } = fixture();
      const requests: string[] = [];
      const web = yield* listen(
        NodeHttp.createServer((req, res) => {
          requests.push(`${req.method} ${req.url} ${req.headers.host}`);
          res.writeHead(404, { "Content-Type": "application/json" }).end();
        }),
      );
      const tcp = yield* listen(
        NodeNet.createServer((socket) => {
          socket.on("error", () => {});
          socket.resume();
          socket.end("220 Example server\r\n");
        }),
      );
      let resetConnections = 0;
      const resetTcp = yield* listen(
        NodeNet.createServer((socket) => {
          resetConnections += 1;
          socket.on("error", () => {});
          socket.once("data", () => {
            socket.resetAndDestroy();
          });
        }),
      );
      state.listeners = `p101\nn127.0.0.1:${web}\nn*:${tcp}\nn127.0.0.1:${resetTcp}\n`;
      yield* Effect.gen(function* () {
        const service = yield* Ports.LocalTcpPortsService;
        const { listeners } = yield* service.listPorts();
        expect(listeners.find((l) => l.port === web)).toMatchObject({
          protocol: "http",
          url: `http://localhost:${web}`,
        });
        expect(listeners.find((l) => l.port === tcp)).toMatchObject({ protocol: "tcp", url: null });
        expect(listeners.find((l) => l.port === resetTcp)).toMatchObject({
          protocol: "tcp",
          url: null,
        });
        expect(resetConnections).toBe(2);
        yield* service.listPorts();
        expect(requests).toEqual(["HEAD / localhost"]);
      }).pipe(Effect.provide(layer(true)));
    }).pipe(Effect.scoped),
);

it.effect("refuses missing, stale or unowned processes, even under force", () => {
  const { state, signaler, layer } = fixture();
  return Effect.gen(function* () {
    const service = yield* Ports.LocalTcpPortsService;
    for (const force of [false, true]) {
      for (const [identities, listeners, reason] of [
        ["", "", "not-found"],
        ["", "p101\nn*:4567", "not-found"],
        [row(101), "p101\nn*:4568\np102\nn*:4567", "not-found"],
        [row(101).replace("2026", "2025"), "", "pid-reused"],
        [row(101).replace("2026", "2025"), "p101\nn*:4567", "pid-reused"],
        [row(101, "/elsewhere/node"), "p101\nn*:4567", "pid-reused"],
        [row(101, input.processName, 0), "p101\nn*:4567", "permission-denied"],
        [row(101, input.processName, 502), "p101\nn*:4567", "permission-denied"],
      ] as const) {
        state.identities = identities;
        state.listeners = listeners;
        expect((yield* service.stopProcess({ ...input, force }).pipe(Effect.flip)).reason).toBe(
          reason,
        );
      }
    }
    state.uid = undefined;
    expect((yield* service.stopProcess(input).pipe(Effect.flip)).reason).toBe("unsupported");
    expect(signaler).not.toHaveBeenCalled();
  }).pipe(Effect.provide(layer()));
});

it.effect(
  "applies the same server, launcher, ancestry and process group exclusions to listing and both signals",
  () => {
    const { state, signaler, layer } = fixture();
    return Effect.gen(function* () {
      const service = yield* Ports.LocalTcpPortsService;
      for (const [pid, ppid, pgid] of [
        [1, 0, 1],
        [10, 1, 10],
        [20, 10, 20],
        [30, 20, 30],
        [40, 20, 40],
        [50, 30, 50],
        [101, 1, 10],
        [101, 1, 20],
        [101, 1, 30],
        [101, 1, 40],
        [101, 1, 50],
      ] as const) {
        state.table = tree + `\n${pid} ${ppid} ${pgid} 501 ${input.processName}`;
        state.listeners = `p${pid}\nn*:4567`;
        state.identities = row(pid);
        expect((yield* service.listPorts()).listeners[0]?.stoppable).toBe(false);
        for (const force of [false, true]) {
          expect(
            (yield* service.stopProcess({ ...input, pid, force }).pipe(Effect.flip)).reason,
          ).toBe("protected-process");
        }
      }
      state.table = "101 1 101 501 " + input.processName;
      expect((yield* service.stopProcess(input).pipe(Effect.flip)).reason).toBe(
        "protected-process",
      );
      expect(signaler).not.toHaveBeenCalled();
    }).pipe(Effect.provide(layer()));
  },
);

it.effect(
  "protects login shells, agents and critical host processes by normalized executable name",
  () => {
    const { state, signaler, layer } = fixture();
    return Effect.gen(function* () {
      const service = yield* Ports.LocalTcpPortsService;
      for (const processName of [
        "zsh",
        "-zsh",
        "/bin/bash",
        "fish",
        "sh",
        "codex",
        "claude",
        "/opt/bin/agy",
        "grok",
        "herdr-core",
        "Herdr Helper (GPU)",
        "T3",
        "T3 Code",
        "T3 Code Helper (Renderer)",
        "t3-resource-monitor",
        "/Applications/T3 Helper",
        "Electron Helper (Renderer)",
        "Tailscale",
        "IPNExtension",
        "antigravity-acp",
        "codex-code-mode-host",
        "/System/Library/CoreServices/ControlCenter.app/Contents/MacOS/ControlCenter",
        "/usr/libexec/rapportd",
        "/usr/sbin/mDNSResponder",
        "launchd",
        "sshd",
      ]) {
        state.identities = row(101, processName);
        state.table = tree + "\n101 1 101 501 " + processName;
        expect((yield* service.listPorts()).listeners[0]?.stoppable).toBe(false);
        expect(
          (yield* service.stopProcess({ ...input, processName, force: true }).pipe(Effect.flip))
            .reason,
        ).toBe("protected-process");
      }
      // User-invoked runtimes under /usr/bin remain stoppable.
      state.identities = row(101, "/usr/bin/python3");
      state.table = tree + "\n101 1 101 501 /usr/bin/python3";
      expect((yield* service.listPorts()).listeners[0]?.stoppable).toBe(true);
      // Signal-killed ps -A (exit code null) fails closed.
      state.tableExitCode = null;
      expect((yield* service.listPorts().pipe(Effect.flip)).reason).toBe("scan-failed");
      expect(
        (yield* service
          .stopProcess({ ...input, processName: "/usr/bin/python3" })
          .pipe(Effect.flip)).reason,
      ).toBe("signal-failed");
      expect(signaler).not.toHaveBeenCalled();
    }).pipe(Effect.provide(layer()));
  },
);

it.effect(
  "signals only the verified positive PID and treats reuse while polling as an exit",
  () => {
    const { state, signaler, layer } = fixture();
    return Effect.gen(function* () {
      const service = yield* Ports.LocalTcpPortsService;
      for (const force of [false, true]) {
        state.identities = row(101);
        signaler.mockImplementationOnce(() => {
          state.identities = force ? "" : row(101, "other");
        });
        const stop = yield* service.stopProcess({ ...input, force }).pipe(Effect.forkChild);
        yield* TestClock.adjust(250);
        expect(yield* Fiber.join(stop)).toEqual({
          status: "stopped",
          freedPorts: [4567, 7654],
          remainingPorts: [],
        });
      }
      expect(signaler.mock.calls).toEqual([
        [101, "SIGTERM"],
        [101, "SIGKILL"],
      ]);
    }).pipe(Effect.provide(layer()));
  },
);

it.effect(
  "never escalates on timeout and rechecks the listener, identity and group before force",
  () => {
    const { state, calls, signaler, layer } = fixture();
    return Effect.gen(function* () {
      const service = yield* Ports.LocalTcpPortsService;
      const stop = yield* service.stopProcess(input).pipe(Effect.forkChild);
      yield* TestClock.adjust(3500);
      expect(yield* Fiber.join(stop)).toEqual({
        status: "still-alive",
        freedPorts: [],
        remainingPorts: [4567, 7654],
      });
      expect(calls.filter((c) => c.args.includes("-ww") && c.args.includes("-p"))).toHaveLength(15);
      expect(calls.some((c) => c.args.includes("-A") && c.args.includes("-ww"))).toBe(true);
      expect(signaler.mock.calls).toEqual([[101, "SIGTERM"]]);
      const force = { ...input, force: true };
      state.identities = row(101).replace("2026", "2025");
      expect((yield* service.stopProcess(force).pipe(Effect.flip)).reason).toBe("pid-reused");
      state.identities = row(101);
      state.listeners = "p101\nn*:7654";
      expect((yield* service.stopProcess(force).pipe(Effect.flip)).reason).toBe("not-found");
      state.listeners = "p101\nn*:4567";
      state.table = tree + "\n101 1 20 501 " + input.processName;
      expect((yield* service.stopProcess(force).pipe(Effect.flip)).reason).toBe(
        "protected-process",
      );
      expect(signaler.mock.calls).toEqual([[101, "SIGTERM"]]);
      state.table = tree + "\n101 1 101 501 " + input.processName;
      const kill = yield* service.stopProcess(force).pipe(Effect.forkChild);
      yield* TestClock.adjust(1500);
      expect(yield* Fiber.join(kill)).toEqual({
        status: "still-alive",
        freedPorts: [],
        remainingPorts: [4567],
      });
      expect(signaler.mock.calls).toEqual([
        [101, "SIGTERM"],
        [101, "SIGKILL"],
      ]);
    }).pipe(Effect.provide(layer()));
  },
);

it.effect("handles signal races and keeps raw system errors out of messages", () => {
  const { signaler, layer } = fixture();
  return Effect.gen(function* () {
    const service = yield* Ports.LocalTcpPortsService;
    for (const code of ["ESRCH", "EPERM", "EIO"]) {
      const cause = Object.assign(new Error("sensitive OS details"), { code });
      signaler.mockImplementationOnce(() => {
        throw cause;
      });
      if (code === "ESRCH") {
        expect(yield* service.stopProcess(input)).toEqual({
          status: "already-exited",
          freedPorts: [4567, 7654],
          remainingPorts: [],
        });
      } else {
        const error = yield* service.stopProcess(input).pipe(Effect.flip);
        expect(error.reason).toBe(code === "EPERM" ? "permission-denied" : "signal-failed");
        expect(error.cause).toBe(cause);
        expect(error.message).not.toContain(cause.message);
      }
    }
  }).pipe(Effect.provide(layer()));
});

it.effect("recovers from transient ps errors while waiting after sending a signal", () => {
  const { state, signaler, layer } = fixture();
  return Effect.gen(function* () {
    const service = yield* Ports.LocalTcpPortsService;
    signaler.mockImplementationOnce(() => {
      state.identityExitCode = 2;
    });
    const stop = yield* service.stopProcess(input).pipe(Effect.forkChild);
    yield* TestClock.adjust(250);
    state.identityExitCode = undefined;
    state.identities = "";
    yield* TestClock.adjust(250);
    expect(yield* Fiber.join(stop)).toEqual({
      status: "stopped",
      freedPorts: [4567, 7654],
      remainingPorts: [],
    });

    state.identities = row(101);
    signaler.mockImplementationOnce(() => {
      state.identityExitCode = 2;
    });
    const stuck = yield* service.stopProcess(input).pipe(Effect.forkChild);
    yield* TestClock.adjust(3500);
    expect(yield* Fiber.join(stuck)).toEqual({
      status: "still-alive",
      freedPorts: [],
      remainingPorts: [4567, 7654],
    });
  }).pipe(Effect.provide(layer()));
});
