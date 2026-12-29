import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { vi } from "vite-plus/test";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ElectronPowerMonitor from "../../electron/ElectronPowerMonitor.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { GET_HOST_PRESENCE_CHANNEL, HOST_POWER_CHANGE_CHANNEL } from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { installHostPresence } from "./hostPresence.ts";

it.effect("samples on demand and pushes lock and sleep changes before the OS poll catches up", () =>
  Effect.gen(function* () {
    const handlers = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
    const events = new Map<string, () => void>();
    const send = vi.fn();
    let idleSeconds = 90_000;
    let state: ElectronPowerMonitor.ElectronIdleState = "locked";
    const readIdle = vi.fn(() => idleSeconds);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const windows = yield* ElectronWindow.ElectronWindow;
        yield* windows.setMain({
          isDestroyed: () => false,
          webContents: { send },
        } as unknown as Electron.BrowserWindow);
        yield* installHostPresence();
        assert.equal(readIdle.mock.calls.length, 0);
        const read = Effect.promise(() =>
          Promise.resolve(
            handlers.get(GET_HOST_PRESENCE_CHANNEL)!({ sender: { id: 1 } }, undefined),
          ),
        );
        assert.deepEqual(yield* read, { idleSeconds: 86_400, locked: true, suspended: false });
        state = "active";
        idleSeconds = 2;
        events.get("lock-screen")!();
        assert.deepEqual(yield* read, { idleSeconds: 0, locked: true, suspended: false });
        events.get("suspend")!();
        events.get("resume")!();
        events.get("unlock-screen")!();
        assert.deepEqual(send.mock.calls, [
          [HOST_POWER_CHANGE_CHANNEL, { idleSeconds: 0, locked: true, suspended: false }],
          [HOST_POWER_CHANGE_CHANNEL, { idleSeconds: 0, locked: true, suspended: true }],
          [HOST_POWER_CHANGE_CHANNEL, { idleSeconds: 0, locked: true, suspended: false }],
          [HOST_POWER_CHANGE_CHANNEL, { idleSeconds: 2, locked: false, suspended: false }],
        ]);
      }),
    ).pipe(
      Effect.provide([
        DesktopIpc.layerTest({
          handle: (name, handler) => void handlers.set(name, handler),
          removeHandler: (name) => void handlers.delete(name),
          on: vi.fn(),
          removeAllListeners: vi.fn(),
        }),
        ElectronWindow.layer.pipe(Layer.provide(Layer.succeed(HostProcess.Platform, "darwin"))),
        Layer.succeed(ElectronPowerMonitor.ElectronPowerMonitor, {
          ...ElectronPowerMonitor.make,
          getSystemIdleTime: Effect.sync(readIdle),
          getSystemIdleState: () => Effect.sync(() => state),
          onSimpleEvent: (name, listener) =>
            Effect.acquireRelease(
              Effect.sync(() => void events.set(name, listener)),
              () => Effect.sync(() => void events.delete(name)),
            ),
        }),
      ]),
    );
    assert.equal(events.size, 0);
    assert.equal(handlers.size, 0);
  }),
);
