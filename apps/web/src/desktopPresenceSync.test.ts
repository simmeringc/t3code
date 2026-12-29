import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerReportDesktopPresenceInput } from "@t3tools/contracts/desktopPresence";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { startDesktopPresenceSync, type RemoteDesktopPresenceTarget } from "./desktopPresenceSync";
import { appAtomRegistry } from "./rpc/atomRegistry";

const remote = EnvironmentId.make("remote");
const second = EnvironmentId.make("second");
const report = vi.fn(
  (
    _registry: unknown,
    _target: { environmentId: EnvironmentId; input: ServerReportDesktopPresenceInput },
  ): Effect.Effect<void> => Effect.void,
);

const active = { idleSeconds: 3, locked: false, suspended: false };
const locked = { ...active, locked: true };
const idle = { ...active, idleSeconds: 120 };

function setup() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  report.mockReset();
  const remotes = new Map<EnvironmentId, RemoteDesktopPresenceTarget>();
  const remotesAtom = Atom.make(new Map(remotes));
  const getHostPresence = vi.fn(async () => active);
  const removeListener = vi.fn();
  let power!: (sample: ServerReportDesktopPresenceInput) => void;
  const stop = startDesktopPresenceSync(
    {
      getHostPresence,
      onHostPowerChange: (listener) => {
        power = listener;
        return removeListener;
      },
    },
    remotesAtom,
    { label: "test", run: report },
  );
  const connect = async (id: EnvironmentId, generation = 1, idleThresholdSeconds = 120) => {
    remotes.set(id, { generation, idleThresholdSeconds });
    appAtomRegistry.set(remotesAtom, new Map(remotes));
    await vi.advanceTimersByTimeAsync(0);
  };
  return { connect, power, getHostPresence, stop, removeListener, remotesAtom };
}

afterEach(() => vi.useRealTimers());

it("reports immediately on connect and generation changes, and stops on disconnect", async () => {
  const { connect, getHostPresence, stop, removeListener, remotesAtom } = setup();
  try {
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getHostPresence).not.toHaveBeenCalled();
    getHostPresence.mockResolvedValue(idle);
    await connect(remote);
    await connect(second);
    await connect(remote, 2);
    expect(report.mock.calls.map(([, { environmentId }]) => environmentId)).toEqual([
      remote,
      second,
      remote,
    ]);
    appAtomRegistry.set(remotesAtom, new Map());
    await vi.advanceTimersByTimeAsync(30_000);
    expect(getHostPresence).toHaveBeenCalledTimes(3);
  } finally {
    stop();
  }
  expect(removeListener).toHaveBeenCalledOnce();
});

it("sends active heartbeats, one idle transition, and immediate power changes even while idle", async () => {
  const { connect, getHostPresence, power, stop } = setup();
  try {
    await connect(remote);
    await vi.advanceTimersByTimeAsync(10_000);
    getHostPresence.mockResolvedValue(idle);
    await vi.advanceTimersByTimeAsync(30_000);
    power(locked);
    getHostPresence.mockResolvedValue(locked);
    await vi.advanceTimersByTimeAsync(20_000);
    power({ ...locked, suspended: true });
    power(locked);
    power(active);
    getHostPresence.mockResolvedValue(idle);
    await vi.advanceTimersByTimeAsync(20_000);
    getHostPresence.mockResolvedValue(active);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(report.mock.calls.map(([, { input }]) => input)).toEqual([
      active,
      active,
      idle,
      locked,
      { ...locked, suspended: true },
      locked,
      active,
      idle,
      active,
    ]);
  } finally {
    stop();
  }
});

it("drops an in-flight sample when the desktop locks or the publisher stops", async () => {
  const { connect, getHostPresence, power, stop } = setup();
  const pending = Promise.withResolvers<typeof active>();
  getHostPresence.mockReturnValue(pending.promise);
  await connect(remote);
  power(locked);
  pending.resolve(active);
  await vi.advanceTimersByTimeAsync(0);
  stop();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(report.mock.calls.map(([, { input }]) => input)).toEqual([locked]);
  expect(getHostPresence).toHaveBeenCalledOnce();
});

it("silences an older server until its next connection without disabling another server", async () => {
  const { connect, stop } = setup();
  try {
    report.mockReturnValueOnce(Effect.die("Unknown request tag: server.reportDesktopPresence"));
    await connect(remote);
    await connect(second);
    await vi.advanceTimersByTimeAsync(10_000);
    await connect(remote, 2);
    expect(report.mock.calls.map(([, { environmentId }]) => environmentId)).toEqual([
      remote,
      second,
      second,
      second,
      remote,
    ]);
  } finally {
    stop();
  }
});

it("keeps heartbeating past 120s when a remote uses a 5-minute away threshold and stops at 300s", async () => {
  const { connect, getHostPresence, stop } = setup();
  try {
    const midIdle = { ...active, idleSeconds: 180 };
    const longIdle = { ...active, idleSeconds: 300 };
    getHostPresence.mockResolvedValue(midIdle);
    await connect(remote, 1, 300);
    await connect(second, 1, 120);
    await vi.advanceTimersByTimeAsync(10_000);
    getHostPresence.mockResolvedValue(longIdle);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(
      report.mock.calls.map(([, { environmentId, input }]) => [environmentId, input.idleSeconds]),
    ).toEqual([
      [remote, 180],
      [remote, 180],
      [second, 180],
      [remote, 180],
      [remote, 300],
    ]);
  } finally {
    stop();
  }
});
