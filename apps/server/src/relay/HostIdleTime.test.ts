import { assert, describe, it } from "@effect/vitest";
import type { HostPowerSnapshot } from "@t3tools/contracts/background";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as HostIdleTime from "./HostIdleTime.ts";

const NOW = DateTime.makeUnsafe("2026-09-04T12:00:30.000Z");

function powerSnapshot(overrides: Partial<HostPowerSnapshot> = {}): HostPowerSnapshot {
  return {
    source: "electron-main",
    idle: "false",
    idleSeconds: 5,
    locked: "false",
    suspended: false,
    onBattery: "false",
    lowPowerMode: "false",
    thermalState: "nominal",
    stale: false,
    updatedAt: NOW,
    ...overrides,
  };
}

describe("HostIdleTime parsers", () => {
  it("parses macOS ioreg HIDIdleTime nanoseconds into whole seconds", () => {
    assert.equal(
      HostIdleTime.parseMacHidIdleTimeSeconds('    | |     "HIDIdleTime" = 42891234567\n'),
      42,
    );
    assert.equal(HostIdleTime.parseMacHidIdleTimeSeconds('"HIDIdleTime" = 0'), 0);
    assert.equal(HostIdleTime.parseMacHidIdleTimeSeconds("no match here"), null);
  });

  it("parses Windows GetLastInputInfo output strictly as non-negative integer seconds", () => {
    assert.equal(HostIdleTime.parseWindowsIdleSeconds("0\r\n"), 0);
    assert.equal(HostIdleTime.parseWindowsIdleSeconds("  125 \n"), 125);
    assert.equal(HostIdleTime.parseWindowsIdleSeconds("-1\r\n"), null);
    assert.equal(HostIdleTime.parseWindowsIdleSeconds("Add-Type : error"), null);
  });

  it("resolves fresh HostPowerMonitor locked, suspended, and active upper-bound snapshots", () => {
    const nowMs = DateTime.toEpochMillis(NOW) + 10_000;
    assert.deepEqual(
      HostIdleTime.resolvePowerSnapshotIdleSeconds(powerSnapshot({ locked: "true" }), nowMs, 60),
      { resolved: true, idleSeconds: Number.POSITIVE_INFINITY },
    );
    assert.deepEqual(
      HostIdleTime.resolvePowerSnapshotIdleSeconds(powerSnapshot({ suspended: true }), nowMs, 60),
      { resolved: true, idleSeconds: Number.POSITIVE_INFINITY },
    );
    assert.deepEqual(HostIdleTime.resolvePowerSnapshotIdleSeconds(powerSnapshot(), nowMs, 60), {
      resolved: true,
      idleSeconds: 15,
    });
    assert.deepEqual(
      HostIdleTime.resolvePowerSnapshotIdleSeconds(powerSnapshot({ idleSeconds: 55 }), nowMs, 60),
      { resolved: false },
    );
    assert.deepEqual(
      HostIdleTime.resolvePowerSnapshotIdleSeconds(powerSnapshot({ stale: true }), nowMs, 60),
      { resolved: false },
    );
  });
});

describe("HostIdleTime service", () => {
  it.effect("reads macOS ioreg idle seconds and returns Infinity immediately when locked", () =>
    Effect.gen(function* () {
      let spawnCount = 0;
      const monitor = yield* HostPowerMonitor.make(powerSnapshot({ locked: "false" }));
      const service = yield* HostIdleTime.make({
        runCommand: () => {
          spawnCount += 1;
          return Effect.succeed('    "HIDIdleTime" = 19000000000');
        },
      }).pipe(
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HostPowerMonitor.HostPowerMonitor, monitor),
      );
      assert.equal(yield* service.readIdleSeconds(60), 19);
      assert.equal(spawnCount, 1);

      yield* monitor.report(
        powerSnapshot({
          locked: "true",
          updatedAt: DateTime.makeUnsafe("2026-09-04T12:00:35.000Z"),
        }),
      );
      assert.equal(yield* service.readIdleSeconds(60), Number.POSITIVE_INFINITY);
      assert.equal(spawnCount, 1);
    }),
  );

  it.effect(
    "uses zero-spawn HostPowerMonitor fast path on Windows while active and probes on boundary",
    () =>
      Effect.gen(function* () {
        let spawnCount = 0;
        yield* TestClock.setTime(DateTime.toEpochMillis(NOW) + 10_000);
        const monitor = yield* HostPowerMonitor.make(powerSnapshot({ idleSeconds: 5 }));
        const service = yield* HostIdleTime.make({
          runCommand: () => {
            spawnCount += 1;
            return Effect.succeed("72\r\n");
          },
        }).pipe(
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.provideService(HostPowerMonitor.HostPowerMonitor, monitor),
        );

        assert.equal(yield* service.readIdleSeconds(60), 15);
        assert.equal(spawnCount, 0);

        yield* TestClock.adjust("50 seconds");
        assert.equal(yield* service.readIdleSeconds(60), 72);
        assert.equal(spawnCount, 1);

        yield* TestClock.adjust("1 second");
        assert.equal(yield* service.readIdleSeconds(60), 72);
        assert.equal(spawnCount, 1);

        yield* TestClock.adjust("2 seconds");
        assert.equal(yield* service.readIdleSeconds(60), 72);
        assert.equal(spawnCount, 2);
      }),
  );

  it.effect("fails open (null) on unsupported platforms or when OS probe fails", () =>
    Effect.gen(function* () {
      const linuxService = yield* HostIdleTime.make({
        runCommand: () => Effect.succeed("0"),
      }).pipe(Effect.provideService(HostProcess.Platform, "linux"));
      assert.equal(yield* linuxService.readIdleSeconds(60), null);

      const failingWindowsService = yield* HostIdleTime.make({
        runCommand: () => Effect.succeed(null),
      }).pipe(Effect.provideService(HostProcess.Platform, "win32"));
      assert.equal(yield* failingWindowsService.readIdleSeconds(60), null);
    }),
  );
});
