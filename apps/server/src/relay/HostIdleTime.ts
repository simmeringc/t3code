import type { HostPowerSnapshot } from "@t3tools/contracts/background";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";

const MAC_IDLE_TIMEOUT = "1 second";
const WINDOWS_IDLE_TIMEOUT = "3 seconds";
const WINDOWS_PROBE_CACHE_TTL_MS = 2_000;

export const WINDOWS_GET_LAST_INPUT_INFO_SCRIPT =
  "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class T3Idle { [StructLayout(LayoutKind.Sequential)] struct LII { public uint cbSize; public uint dwTime; } [DllImport(\"user32.dll\")] static extern bool GetLastInputInfo(ref LII lii); public static long Seconds() { var lii = new LII { cbSize = (uint)Marshal.SizeOf(typeof(LII)) }; return GetLastInputInfo(ref lii) ? (long)(unchecked((uint)Environment.TickCount - lii.dwTime) / 1000u) : -1; } }'; [T3Idle]::Seconds()";

export class HostIdleTime extends Context.Service<
  HostIdleTime,
  {
    /**
     * Local keyboard/mouse idle seconds, `Infinity` when screen-locked/suspended,
     * or `null` when unavailable (callers must fail-open on `null`).
     */
    readonly readIdleSeconds: (thresholdSeconds?: number) => Effect.Effect<number | null>;
  }
>()("t3/relay/HostIdleTime") {}

export function parseMacHidIdleTimeSeconds(stdout: string): number | null {
  const match = /"HIDIdleTime"\s*=\s*(\d+)/.exec(stdout);
  if (!match?.[1]) return null;
  const nanos = Number(match[1]);
  if (!Number.isFinite(nanos) || nanos < 0) return null;
  return Math.floor(nanos / 1_000_000_000);
}

export function parseWindowsIdleSeconds(stdout: string): number | null {
  const trimmed = stdout.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const seconds = Number(trimmed);
  return Number.isSafeInteger(seconds) && seconds >= 0 ? seconds : null;
}

export type PowerSnapshotIdleResolution =
  | { readonly resolved: true; readonly idleSeconds: number }
  | { readonly resolved: false };

export function resolvePowerSnapshotIdleSeconds(
  snapshot: HostPowerSnapshot,
  nowMs: number,
  thresholdSeconds?: number,
): PowerSnapshotIdleResolution {
  if (snapshot.stale || snapshot.source === "unknown") {
    return { resolved: false };
  }
  if (snapshot.locked === "true" || snapshot.suspended) {
    return { resolved: true, idleSeconds: Number.POSITIVE_INFINITY };
  }
  if (
    snapshot.idleSeconds === null ||
    !Number.isFinite(snapshot.idleSeconds) ||
    snapshot.idleSeconds < 0
  ) {
    return { resolved: false };
  }
  if (thresholdSeconds === undefined) {
    return { resolved: false };
  }
  const sampleAgeSeconds = Math.max(
    0,
    (nowMs - DateTime.toEpochMillis(snapshot.updatedAt)) / 1_000,
  );
  // True idle time grows by at most 1s per elapsed wall-clock second, so this is a sound upper bound.
  const upperBoundSeconds = Math.floor(snapshot.idleSeconds + sampleAgeSeconds);
  if (upperBoundSeconds < thresholdSeconds) {
    return { resolved: true, idleSeconds: upperBoundSeconds };
  }
  return { resolved: false };
}

export interface HostIdleTimeOptions {
  readonly runCommand?: (
    command: string,
    args: ReadonlyArray<string>,
    timeout: "1 second" | "3 seconds",
  ) => Effect.Effect<string | null>;
}

/** @public */
export const make = Effect.fn("HostIdleTime.make")(function* (options: HostIdleTimeOptions = {}) {
  const platform = yield* HostProcess.Platform;
  const spawnerOpt = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);
  const hostPowerMonitorOpt = yield* Effect.serviceOption(HostPowerMonitor.HostPowerMonitor);
  let windowsProbeCache: { readonly sampledAtMs: number; readonly idleSeconds: number } | undefined;

  const runCommand =
    options.runCommand ??
    ((command: string, args: ReadonlyArray<string>, timeout: "1 second" | "3 seconds") =>
      Option.match(spawnerOpt, {
        onNone: () => Effect.succeed<string | null>(null),
        onSome: (spawner) =>
          spawner.string(ChildProcess.make(command, [...args])).pipe(
            Effect.timeout(timeout),
            Effect.orElseSucceed(() => null),
          ),
      }));

  const readPowerSnapshot = Option.match(hostPowerMonitorOpt, {
    onNone: () => Effect.succeed<HostPowerSnapshot | null>(null),
    onSome: (monitor) => monitor.snapshot.pipe(Effect.orElseSucceed(() => null)),
  });

  const readMacIdleSeconds = Effect.fnUntraced(function* () {
    const stdout = yield* runCommand(
      "/usr/sbin/ioreg",
      ["-c", "IOHIDSystem", "-d", "4"],
      MAC_IDLE_TIMEOUT,
    );
    return stdout === null ? null : parseMacHidIdleTimeSeconds(stdout);
  });

  const readWindowsIdleSeconds = Effect.fnUntraced(function* (nowMs: number) {
    if (
      windowsProbeCache !== undefined &&
      nowMs >= windowsProbeCache.sampledAtMs &&
      nowMs - windowsProbeCache.sampledAtMs < WINDOWS_PROBE_CACHE_TTL_MS
    ) {
      return windowsProbeCache.idleSeconds;
    }
    const stdout = yield* runCommand(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-Command",
        WINDOWS_GET_LAST_INPUT_INFO_SCRIPT,
      ],
      WINDOWS_IDLE_TIMEOUT,
    );
    const parsed = stdout === null ? null : parseWindowsIdleSeconds(stdout);
    if (parsed !== null) {
      windowsProbeCache = { sampledAtMs: nowMs, idleSeconds: parsed };
    }
    return parsed;
  });

  const readIdleSeconds: HostIdleTime["Service"]["readIdleSeconds"] = Effect.fn(
    "HostIdleTime.readIdleSeconds",
  )(function* (thresholdSeconds) {
    const [powerSnapshot, nowMs] = yield* Effect.all([readPowerSnapshot, Clock.currentTimeMillis]);
    const powerResolution =
      powerSnapshot !== null
        ? resolvePowerSnapshotIdleSeconds(powerSnapshot, nowMs, thresholdSeconds)
        : ({ resolved: false } as const);

    if (powerResolution.resolved && !Number.isFinite(powerResolution.idleSeconds)) {
      return powerResolution.idleSeconds;
    }

    if (platform === "darwin") {
      const macIdle = yield* readMacIdleSeconds();
      if (macIdle !== null) return macIdle;
      return powerResolution.resolved ? powerResolution.idleSeconds : null;
    }

    if (platform === "win32") {
      if (powerResolution.resolved) {
        return powerResolution.idleSeconds;
      }
      const winIdle = yield* readWindowsIdleSeconds(nowMs);
      if (winIdle !== null) return winIdle;
      if (
        powerSnapshot !== null &&
        !powerSnapshot.stale &&
        powerSnapshot.source !== "unknown" &&
        powerSnapshot.idleSeconds !== null &&
        thresholdSeconds !== undefined &&
        powerSnapshot.idleSeconds >= thresholdSeconds
      ) {
        return powerSnapshot.idleSeconds;
      }
      return null;
    }

    return powerResolution.resolved ? powerResolution.idleSeconds : null;
  });

  return HostIdleTime.of({ readIdleSeconds });
});

export const layer = Layer.effect(HostIdleTime, make());
