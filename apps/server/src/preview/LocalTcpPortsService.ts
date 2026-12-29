// oxlint-disable effecttsgo/node-builtin-import -- Raw loopback probes need socket bytes and TLS handshakes. The host tools return POSIX paths.
import * as NodeNet from "node:net";
import * as NodePathPosix from "node:path/posix";
import * as NodeTls from "node:tls";

import {
  type LocalTcpListener,
  LocalTcpPortsError,
  type LocalTcpPortsSnapshot,
  type LocalTcpProtocol,
  LocalTcpStopError,
  type LocalTcpStopInput,
  type LocalTcpStopResult,
} from "@t3tools/contracts/localPorts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { LSOF_LOCAL_HOST_TOKENS } from "@t3tools/shared/preview";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProcessLauncher from "../process/ProcessLauncher.ts";
import * as ProcessRunner from "../processRunner.ts";

type Probe = Pick<LocalTcpListener, "host" | "port" | "processName">;
const passivePorts = new Set([22, 5432, 3306, 6379, 27017, 11211, 5672, 9092, 6380, 1433, 5984]);
const passiveNames = new Set([
  "postgres",
  "mysqld",
  "redis-server",
  "mongod",
  "memcached",
  "beam.smp",
  "sshd",
]);
const protectedNames = new Set([
  "sh",
  "bash",
  "zsh",
  "fish",
  "csh",
  "tcsh",
  "ksh",
  "dash",
  "ash",
  "nu",
  "nushell",
  "pwsh",
  "login",
  "codex",
  "claude",
  "claude-code",
  "agy",
  "antigravity",
  "grok",
  "cursor",
  "cursor-agent",
  "opencode",
  "kiro",
  "pi",
  "muse",
  "fx",
  "aider",
  "gemini",
  "copilot",
  "t3",
  "t3 helper",
  "t3 code",
  "t3 code helper",
  "t3code",
  "t3-resource-monitor",
  "electron",
  "electron helper",
  "herdr",
  "herdr helper",
  "herdr-core",
  "hc",
  "tailscale",
  "tailscaled",
  "ipnextension",
  "antigravity-acp",
  "codex-code-mode-host",
  "controlcenter",
  "rapportd",
  "sshd",
  "launchd",
  "loginwindow",
  "windowserver",
]);

const isSystemDaemonPath = (comm: string) =>
  /^\/(?:System|usr\/libexec|usr\/sbin|sbin)(?:\/|$)/.test(comm);

const basename = (comm: string) => NodePathPosix.basename(comm).replace(/^-/, "").toLowerCase();

const probeSocket = Effect.fn("LocalTcpPortsService.probeSocket")(function (
  { host, port }: Probe,
  secure: boolean,
) {
  return Effect.callback<"web" | "retry-tls" | "tcp">((resume) => {
    const socket = secure
      ? NodeTls.connect({ host, port, rejectUnauthorized: false, servername: "localhost" })
      : NodeNet.connect({ host, port });
    let prefix = "";
    let finished = false;
    const finish = (result: "web" | "retry-tls" | "tcp") => {
      if (finished) return;
      finished = true;
      socket.destroy();
      resume(Effect.succeed(result));
    };
    socket.once(secure ? "secureConnect" : "connect", () => {
      socket.write("HEAD / HTTP/1.0\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    });
    socket.on("error", (err: NodeJS.ErrnoException) => {
      finish(!secure && prefix === "" && err?.code === "ECONNRESET" ? "retry-tls" : "tcp");
    });
    socket.once("close", (error) => {
      if (!error) finish(!secure && prefix === "" ? "retry-tls" : "tcp");
    });
    socket.on("data", (data: Buffer) => {
      prefix += data.toString("latin1", 0, 5 - prefix.length);
      if (prefix === "HTTP/") finish("web");
      else if (!"HTTP/".startsWith(prefix)) {
        const first = prefix.charCodeAt(0);
        finish(!secure && (first < 32 || first > 126) ? "retry-tls" : "tcp");
      }
    });
    return Effect.sync(() => {
      finished = true;
      socket.destroy();
    });
  }).pipe(
    Effect.timeoutOrElse({ duration: "1 second", orElse: () => Effect.succeed("tcp" as const) }),
  );
});

const sniff = Effect.fn("LocalTcpPortsService.sniff")(function* (
  input: Probe,
): Effect.fn.Return<LocalTcpProtocol> {
  const result = yield* probeSocket(input, false);
  if (result === "web") return "http";
  if (result === "retry-tls" && (yield* probeSocket(input, true)) === "web") return "https";
  return "tcp";
});

export const ProcessSignaler = Context.Reference<
  (pid: number, signal: "SIGTERM" | "SIGKILL") => void
>("t3/preview/LocalTcpPortsService/ProcessSignaler", {
  defaultValue: () => (pid, signal) => {
    if (!Number.isInteger(pid) || pid <= 1) throw new Error("Invalid PID");
    process.kill(pid, signal);
  },
});
export const CurrentUidReader = Context.Reference<() => number | undefined>(
  "t3/preview/LocalTcpPortsService/CurrentUidReader",
  { defaultValue: () => () => process.getuid?.() },
);
export const CurrentServerPid = Context.Reference<number>(
  "t3/preview/LocalTcpPortsService/CurrentServerPid",
  { defaultValue: () => process.pid },
);
export const ProtocolSniffer = Context.Reference<(input: Probe) => Effect.Effect<LocalTcpProtocol>>(
  "t3/preview/LocalTcpPortsService/ProtocolSniffer",
  { defaultValue: () => sniff },
);

interface Binding {
  readonly bindAddress: string;
  readonly host: string;
  readonly name: string;
}

function parseListeners(raw: string) {
  const listeners = new Map<number, Map<number, Binding>>();
  let pid = 0;
  let name = "";
  for (const line of raw.split("\n")) {
    const value = line.slice(1).trim();
    if (line.startsWith("p")) {
      pid = Number(value);
      name = "";
    } else if (line.startsWith("c")) {
      name = value;
    } else if (line.startsWith("n") && Number.isSafeInteger(pid) && pid > 0) {
      const match = /^(.+):(\d+)(?:\s+\(LISTEN\))?$/.exec(value);
      if (!match || !LSOF_LOCAL_HOST_TOKENS.has(match[1]!)) continue;
      const bindAddress = match[1]!;
      const port = Number(match[2]);
      if (port < 1 || port > 65535) continue;
      const ports = listeners.get(pid) ?? new Map<number, Binding>();
      const host = bindAddress.includes(":") ? "::1" : "127.0.0.1";
      if (!ports.has(port) || host === "127.0.0.1") ports.set(port, { bindAddress, host, name });
      listeners.set(pid, ports);
    }
  }
  return listeners;
}

function parseCwds(raw: string) {
  const cwds = new Map<number, string>();
  let pid = 0;
  for (const line of raw.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n/")) cwds.set(pid, NodePathPosix.resolve(line.slice(1).trim()));
  }
  return cwds;
}

interface Identity {
  readonly pid: number;
  readonly uid: number;
  readonly startedAt: string;
  readonly processName: string;
}

function parseIdentities(raw: string) {
  const rows = new Map<number, Identity>();
  for (const line of raw.split("\n")) {
    const match = /^(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})\s+(.+)$/.exec(
      line.trim(),
    );
    if (!match) continue;
    const pid = Number(match[1]);
    rows.set(pid, { pid, uid: Number(match[2]), startedAt: match[3]!, processName: match[4]! });
  }
  return rows;
}

interface ProcessRow {
  readonly ppid: number;
  readonly pgid: number;
  readonly uid: number;
  readonly comm: string;
}

function parseTable(raw: string) {
  const rows = new Map<number, ProcessRow>();
  for (const line of raw.split("\n")) {
    const match = /^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line.trim());
    if (match)
      rows.set(Number(match[1]), {
        ppid: Number(match[2]),
        pgid: Number(match[3]),
        uid: Number(match[4]),
        comm: match[5]!,
      });
  }
  return rows;
}

function protectedGroups(
  table: ReadonlyMap<number, ProcessRow>,
  serverPid: number,
  launcherPid: number | undefined,
) {
  const groups = new Set<number>();
  const seen = new Set<number>();
  for (let pid = serverPid; pid > 1;) {
    const row = table.get(pid);
    if (!row || seen.has(pid)) return null;
    seen.add(pid);
    groups.add(row.pgid);
    pid = row.ppid;
  }
  if (launcherPid !== undefined && !table.has(launcherPid)) return null;
  for (const [pid, row] of table) {
    if (pid === launcherPid || row.ppid === serverPid || row.ppid === launcherPid)
      groups.add(row.pgid);
  }
  return groups;
}

function isProtectedProcess(
  identity: Identity,
  table: ReadonlyMap<number, ProcessRow>,
  groups: ReadonlySet<number> | null,
) {
  const row = table.get(identity.pid);
  const name = basename(identity.processName);
  return (
    identity.pid <= 1 ||
    !row ||
    row.uid !== identity.uid ||
    basename(row.comm) !== name ||
    row.pgid <= 1 ||
    !groups ||
    groups.has(row.pgid) ||
    isSystemDaemonPath(identity.processName) ||
    isSystemDaemonPath(row.comm) ||
    protectedNames.has(name) ||
    /^(?:t3(?: code)?|electron|herdr) helper \(/.test(name)
  );
}

const sameIdentity = (row: Identity, input: LocalTcpStopInput) =>
  row.startedAt === input.startedAt && row.processName === input.processName;

type Attribution = Pick<
  LocalTcpListener,
  "projectId" | "projectName" | "checkoutRoot" | "threadId"
>;
type Checkout = Attribution & { readonly checkoutRoot: string };
const unattributed: Attribution = {
  projectId: null,
  projectName: null,
  checkoutRoot: null,
  threadId: null,
};
const isCheckoutPath = (path: string) =>
  path !== "/" && !/^\/(?:System|usr|var|private\/var)(?:\/|$)/.test(path);

function attribute(
  cwd: string,
  gitRoot: string | null,
  candidates: ReadonlyArray<Checkout>,
): Attribution {
  const match = (path: string) =>
    candidates.find(
      ({ checkoutRoot }) => path === checkoutRoot || path.startsWith(checkoutRoot + "/"),
    );
  return (
    match(cwd) ??
    (gitRoot ? match(gitRoot) : null) ??
    (gitRoot
      ? { ...unattributed, checkoutRoot: gitRoot, projectName: NodePathPosix.basename(gitRoot) }
      : unattributed)
  );
}

export class LocalTcpPortsService extends Context.Service<
  LocalTcpPortsService,
  {
    readonly listPorts: () => Effect.Effect<LocalTcpPortsSnapshot, LocalTcpPortsError>;
    readonly stopProcess: (
      input: LocalTcpStopInput,
    ) => Effect.Effect<LocalTcpStopResult, LocalTcpStopError>;
  }
>()("t3/preview/LocalTcpPortsService") {}

const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const launcher = yield* ProcessLauncher.ProcessLauncher;
  const platform = yield* HostProcess.Platform;
  const projects = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);
  const projections = yield* Effect.serviceOption(ProjectionStore.ProjectionStoreV2);
  const serverPid = yield* CurrentServerPid;
  const readUid = yield* CurrentUidReader;
  const signaler = yield* ProcessSignaler;
  const sniffer = yield* ProtocolSniffer;

  const read = Effect.fn("LocalTcpPortsService.read")(function* (
    command: "lsof" | "ps",
    args: ReadonlyArray<string>,
  ) {
    const result = yield* runner
      .run({
        command,
        args,
        timeout: "5 seconds",
        maxOutputBytes: (command === "ps" ? 8 : 1) * 1024 * 1024,
        env: { LC_ALL: "C" },
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new LocalTcpPortsError({
              reason:
                command === "lsof" &&
                cause._tag === "ProcessSpawnError" &&
                PlatformError.isPlatformError(cause.cause) &&
                cause.cause.reason._tag === "NotFound"
                  ? "unsupported"
                  : "scan-failed",
              cause,
            }),
        ),
      );
    // Both tools exit 1 on no matches. macOS lsof also returns 1 with partial cwd rows
    // when a selected process exited between passes.
    const selectionMiss =
      result.code === 1 &&
      args[0] !== "-A" &&
      !result.stderr.trim() &&
      (!result.stdout.trim() || (command === "lsof" && args.includes("cwd")));
    if ((result.code !== 0 && !selectionMiss) || result.stdoutTruncated || result.timedOut) {
      return yield* new LocalTcpPortsError({ reason: "scan-failed" });
    }
    return result.stdout;
  });

  const readListeners = read("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"]).pipe(
    Effect.map(parseListeners),
  );
  const readTable = read("ps", ["-A", "-ww", "-o", "pid=,ppid=,pgid=,uid=,comm="]).pipe(
    Effect.map(parseTable),
  );
  const identities = Effect.fn("LocalTcpPortsService.identities")(function* (pids: string) {
    const raw = yield* read("ps", ["-ww", "-o", "pid=,uid=,lstart=,comm=", "-p", pids]);
    const rows = parseIdentities(raw);
    if (raw.trim() && !rows.size) return yield* new LocalTcpPortsError({ reason: "scan-failed" });
    return rows;
  });

  const gitRoots = yield* Cache.make({
    capacity: 256,
    timeToLive: "60 seconds",
    lookup: (cwd: string) =>
      runner
        .run({
          command: "git",
          args: ["rev-parse", "--show-toplevel"],
          cwd,
          timeout: "1500 millis",
          maxOutputBytes: 16_384,
        })
        .pipe(
          Effect.map(({ code, stdout }) =>
            code === 0 && stdout.startsWith("/") ? NodePathPosix.resolve(stdout.trim()) : null,
          ),
          Effect.orElseSucceed(() => null),
        ),
  });

  const checkouts = Effect.fn("LocalTcpPortsService.checkouts")(function* (
    cwds: ReadonlyMap<number, string>,
  ) {
    const paths = [...new Set(cwds.values())].filter(isCheckoutPath);
    if (!paths.length) return new Map<string, Attribution>();
    const roots = Option.isSome(projects)
      ? yield* projects.value.listShells().pipe(Effect.orElseSucceed(() => []))
      : [];
    const threads = Option.isSome(projections)
      ? yield* projections.value.getShellSnapshot({ location: "active" }).pipe(
          Effect.map((snapshot) => snapshot.threads),
          Effect.orElseSucceed(() => []),
        )
      : [];
    const names = new Map(roots.map((project) => [project.id, project.title.trim() || null]));
    const candidates: Checkout[] = [];
    for (const thread of threads) {
      if (thread.worktreePath)
        candidates.push({
          checkoutRoot: NodePathPosix.resolve(thread.worktreePath),
          projectId: thread.projectId,
          projectName: names.get(thread.projectId) ?? null,
          threadId: thread.id,
        });
    }
    for (const project of roots)
      candidates.push({
        checkoutRoot: NodePathPosix.resolve(project.workspaceRoot),
        projectId: project.id,
        projectName: names.get(project.id) ?? null,
        threadId: null,
      });
    candidates.sort((a, b) => b.checkoutRoot.length - a.checkoutRoot.length);
    const matches = yield* Effect.forEach(
      paths,
      (cwd) =>
        Cache.get(gitRoots, cwd).pipe(
          Effect.map(
            (root) =>
              [
                cwd,
                attribute(cwd, root && isCheckoutPath(root) ? root : null, candidates),
              ] as const,
          ),
        ),
      { concurrency: 4 },
    );
    return new Map(matches);
  });

  const protocols = new Map<string, { protocol: LocalTcpProtocol; expires: number }>();
  const protocolFor = Effect.fn("LocalTcpPortsService.protocolFor")(function* (
    identity: Identity,
    port: number,
    binding: Binding,
  ): Effect.fn.Return<LocalTcpProtocol> {
    const { pid, startedAt, processName } = identity;
    if (
      passivePorts.has(port) ||
      passiveNames.has(basename(processName)) ||
      passiveNames.has(basename(binding.name))
    )
      return "tcp";
    const key = `${pid}:${port}:${startedAt}`;
    const cached = protocols.get(key);
    if (cached && cached.expires > (yield* Clock.currentTimeMillis)) return cached.protocol;
    const protocol = yield* sniffer({ host: binding.host, port, processName });
    if (protocols.size >= 512) protocols.delete(protocols.keys().next().value!);
    protocols.set(key, { protocol, expires: (yield* Clock.currentTimeMillis) + 30_000 });
    return protocol;
  });

  const listPorts = Effect.fn("LocalTcpPortsService.listPorts")(function* (): Effect.fn.Return<
    LocalTcpPortsSnapshot,
    LocalTcpPortsError
  > {
    const scannedAt = DateTime.formatIso(yield* DateTime.now);
    const unsupported = { listeners: [], scannedAt, supported: false };
    if (platform === "win32") return unsupported;
    const bindings = yield* readListeners.pipe(
      Effect.catchIf(
        (error) => error.reason === "unsupported",
        () => Effect.succeed(null),
      ),
    );
    if (!bindings) return unsupported;
    if (!bindings.size) return { listeners: [], scannedAt, supported: true };
    const pids = [...bindings.keys()].join(",");
    const [cwds, processes, table] = yield* Effect.all(
      [
        read("lsof", ["-nP", "-a", "-d", "cwd", "-F", "pn", "-p", pids]).pipe(
          Effect.map(parseCwds),
        ),
        identities(pids),
        readTable,
      ],
      { concurrency: "unbounded" },
    );
    const groups = protectedGroups(table, serverPid, yield* launcher.currentPid);
    const uid = readUid();
    const attribution = yield* checkouts(cwds);
    const now = yield* Clock.currentTimeMillis;
    for (const [key, entry] of protocols) if (entry.expires <= now) protocols.delete(key);
    const jobs = [];
    for (const [pid, ports] of bindings) {
      const identity = processes.get(pid);
      if (!identity) continue;
      const cwd = cwds.get(pid) ?? null;
      const stoppable =
        identity.uid > 0 && identity.uid === uid && !isProtectedProcess(identity, table, groups);
      for (const [port, binding] of ports) {
        jobs.push(
          protocolFor(identity, port, binding).pipe(
            Effect.map((protocol): LocalTcpListener => ({
              host: "localhost",
              bindAddress: binding.bindAddress,
              port,
              protocol,
              url: protocol === "tcp" ? null : `${protocol}://localhost:${port}`,
              pid,
              processName: identity.processName,
              startedAt: identity.startedAt,
              cwd,
              ...(cwd ? (attribution.get(cwd) ?? unattributed) : unattributed),
              stoppable,
              portCountForPid: ports.size,
            })),
          ),
        );
      }
    }
    const listeners = yield* Effect.all(jobs, { concurrency: 4 });
    listeners.sort((a, b) => a.port - b.port || a.pid - b.pid);
    return { listeners, scannedAt, supported: true };
  });

  const stopProcess = Effect.fn("LocalTcpPortsService.stopProcess")(function* (
    input: LocalTcpStopInput,
  ): Effect.fn.Return<LocalTcpStopResult, LocalTcpStopError> {
    const uid = readUid();
    if (platform === "win32" || uid === undefined)
      return yield* new LocalTcpStopError({ reason: "unsupported" });
    const { pid, port, force } = input;
    if (!Number.isSafeInteger(pid) || pid <= 1)
      return yield* new LocalTcpStopError({ reason: "protected-process" });
    const stopFailure = (cause: LocalTcpPortsError) =>
      new LocalTcpStopError({
        reason: cause.reason === "unsupported" ? "unsupported" : "signal-failed",
        cause,
      });
    const ports = (yield* readListeners.pipe(Effect.mapError(stopFailure))).get(pid);
    const readIdentity = identities(String(pid)).pipe(
      Effect.mapError(stopFailure),
      Effect.map((rows) => rows.get(pid)),
    );
    const table = ports?.has(port) ? yield* readTable.pipe(Effect.mapError(stopFailure)) : null;
    const launcherPid = yield* launcher.currentPid;
    // Read identity last to minimize the time between verification and the single-PID signal.
    const identity = yield* readIdentity;
    if (!identity) return yield* new LocalTcpStopError({ reason: "not-found" });
    if (!sameIdentity(identity, input))
      return yield* new LocalTcpStopError({ reason: "pid-reused" });
    if (!table || !ports) return yield* new LocalTcpStopError({ reason: "not-found" });
    if (!identity.uid || identity.uid !== uid)
      return yield* new LocalTcpStopError({ reason: "permission-denied" });
    if (isProtectedProcess(identity, table, protectedGroups(table, serverPid, launcherPid))) {
      return yield* new LocalTcpStopError({ reason: "protected-process" });
    }
    const pidPorts = [...ports.keys()].sort((a, b) => a - b);
    const sent = yield* Effect.try({
      try: () => {
        signaler(pid, force === true ? "SIGKILL" : "SIGTERM");
        return true;
      },
      catch: (cause) => {
        const code =
          typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined;
        return code === "ESRCH"
          ? ("already-exited" as const)
          : new LocalTcpStopError({
              reason: code === "EPERM" ? "permission-denied" : "signal-failed",
              cause,
            });
      },
    }).pipe(
      Effect.catchIf(
        (error) => error === "already-exited",
        () => Effect.succeed(false),
      ),
    );
    if (!sent) return { status: "already-exited", freedPorts: pidPorts, remainingPorts: [] };
    const deadline = (yield* Clock.currentTimeMillis) + (force === true ? 1_500 : 3_500);
    let remaining = deadline - (yield* Clock.currentTimeMillis);
    while (remaining > 0) {
      yield* Effect.sleep(Math.min(remaining, 250));
      const current = yield* readIdentity.pipe(Effect.option);
      if (Option.isSome(current) && (!current.value || !sameIdentity(current.value, input)))
        return { status: "stopped", freedPorts: pidPorts, remainingPorts: [] };
      remaining = deadline - (yield* Clock.currentTimeMillis);
    }
    return { status: "still-alive", freedPorts: [], remainingPorts: pidPorts };
  });

  return LocalTcpPortsService.of({ listPorts, stopProcess });
});

export const layer = Layer.effect(LocalTcpPortsService, make);
