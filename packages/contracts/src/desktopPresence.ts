import * as Schema from "effect/Schema";

export const DESKTOP_PRESENCE_IDLE_SECONDS = 120;
export const MAX_DESKTOP_IDLE_SECONDS = 86_400;

export const ServerReportDesktopPresenceInput = Schema.Struct({
  idleSeconds: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: MAX_DESKTOP_IDLE_SECONDS }),
  ),
  locked: Schema.Boolean,
  suspended: Schema.Boolean,
});
export type ServerReportDesktopPresenceInput = typeof ServerReportDesktopPresenceInput.Type;
