import { assert, describe, it } from "@effect/vitest";
import { ServerReportDesktopPresenceInput } from "@t3tools/contracts/desktopPresence";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import * as ConnectedDesktopPresence from "./ConnectedDesktopPresence.ts";

const active = { idleSeconds: 3, locked: false, suspended: false };

describe("connected desktop presence", () => {
  it("accepts only whole idle seconds from zero through one day", () => {
    const valid = Schema.is(ServerReportDesktopPresenceInput);
    for (const idleSeconds of [0, 86_400]) assert.isTrue(valid({ ...active, idleSeconds }));
    for (const idleSeconds of [-1, 0.5, NaN, Infinity, 86_401]) {
      assert.isFalse(valid({ ...active, idleSeconds }));
    }
  });

  it("requires Electron even on a desktop browser, including when telemetry is off", () => {
    const desktop = "Chrome/152.0 Electron/44.0";
    assert.isTrue(ConnectedDesktopPresence.isDesktopClient(desktop, { surface: "desktop" }));
    assert.isTrue(ConnectedDesktopPresence.isDesktopClient(desktop, {}));
    assert.isFalse(ConnectedDesktopPresence.isDesktopClient(desktop, { surface: "mobile" }));
    assert.isFalse(ConnectedDesktopPresence.isDesktopClient(desktop, { surface: "web" }));
    assert.isFalse(
      ConnectedDesktopPresence.isDesktopClient("Chrome/152.0", { clientDeviceType: "desktop" }),
    );
    assert.isFalse(ConnectedDesktopPresence.isDesktopClient(undefined, {}));
  });

  it.effect(
    "projects each sample on the receiving clock and expires silent sockets independently",
    () =>
      Effect.gen(function* () {
        const presence = yield* ConnectedDesktopPresence.ConnectedDesktopPresence;
        const start = yield* Clock.currentTimeMillis;
        yield* presence.report("first", active);
        assert.equal(yield* presence.readMinIdleSeconds(start - 500), 3);
        assert.equal(yield* presence.readMinIdleSeconds(start + 1_999), 4);
        yield* TestClock.adjust("10 seconds");
        yield* presence.report("second", { ...active, idleSeconds: 24 });
        yield* presence.report("locked", { ...active, locked: true });
        yield* presence.report("asleep", { ...active, suspended: true });
        assert.equal(yield* presence.readMinIdleSeconds(start + 10_000), 13);
        assert.equal(yield* presence.readMinIdleSeconds(start + 45_001), 59);
        assert.isNull(yield* presence.readMinIdleSeconds(start + 55_001));
      }).pipe(Effect.provide(ConnectedDesktopPresence.layer)),
  );

  it.effect("isolates overlapping sockets and clears only the closing socket", () =>
    Effect.gen(function* () {
      const presence = yield* ConnectedDesktopPresence.ConnectedDesktopPresence;
      const now = yield* Clock.currentTimeMillis;
      const web = yield* ConnectedDesktopPresence.forConnection(false);
      yield* web(active);
      assert.isNull(yield* presence.readMinIdleSeconds(now));
      const first = yield* ConnectedDesktopPresence.forConnection(true);
      yield* first({ ...active, idleSeconds: 26 });
      yield* Effect.scoped(
        Effect.gen(function* () {
          const second = yield* ConnectedDesktopPresence.forConnection(true);
          yield* second(active);
          assert.equal(yield* presence.readMinIdleSeconds(now), 3);
        }),
      );
      assert.equal(yield* presence.readMinIdleSeconds(now), 26);
    }).pipe(Effect.provide(ConnectedDesktopPresence.layer)),
  );
});
