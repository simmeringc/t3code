import {
  DESKTOP_PRESENCE_IDLE_SECONDS,
  MAX_DESKTOP_IDLE_SECONDS,
  ServerReportDesktopPresenceInput,
} from "@t3tools/contracts/desktopPresence";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ElectronPowerMonitor from "../../electron/ElectronPowerMonitor.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { GET_HOST_PRESENCE_CHANNEL, HOST_POWER_CHANGE_CHANNEL } from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const installHostPresence = Effect.fn("desktop.ipc.installHostPresence")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  const power = yield* ElectronPowerMonitor.ElectronPowerMonitor;
  const windows = yield* ElectronWindow.ElectronWindow;
  let locked = false;
  let suspended = false;

  const sample = Effect.gen(function* () {
    if (locked || suspended) return { idleSeconds: 0, locked, suspended };
    const idleSeconds = yield* power.getSystemIdleTime;
    const state = yield* power.getSystemIdleState(DESKTOP_PRESENCE_IDLE_SECONDS);
    return {
      idleSeconds: Math.min(idleSeconds, MAX_DESKTOP_IDLE_SECONDS),
      locked: state === "locked",
      suspended,
    };
  });
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: GET_HOST_PRESENCE_CHANNEL,
      payload: Schema.Void,
      result: ServerReportDesktopPresenceInput,
      handler: () => sample,
    }),
  );

  // Send the sample with the event so suspend doesn't have to wait for a renderer round trip.
  const runSync = Effect.runSyncWith(yield* Effect.context<never>());
  const notify = Effect.gen(function* () {
    const main = yield* windows.main;
    if (Option.isSome(main)) {
      main.value.webContents.send(HOST_POWER_CHANGE_CHANNEL, yield* sample);
    }
  });
  for (const event of ["lock-screen", "unlock-screen", "suspend", "resume"] as const) {
    yield* power.onSimpleEvent(event, () => {
      if (event === "lock-screen" || event === "unlock-screen") locked = event === "lock-screen";
      else suspended = event === "suspend";
      runSync(Effect.ignoreCause(notify));
    });
  }
});
