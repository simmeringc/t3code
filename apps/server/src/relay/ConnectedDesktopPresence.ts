import type { ServerReportDesktopPresenceInput } from "@t3tools/contracts/desktopPresence";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

export const DESKTOP_PRESENCE_TTL_MS = 45_000;
type ConnectionId = string | symbol;
type Sample = ServerReportDesktopPresenceInput & { readonly receivedAtMs: number };

export class ConnectedDesktopPresence extends Context.Service<
  ConnectedDesktopPresence,
  {
    readonly report: (
      id: ConnectionId,
      input: ServerReportDesktopPresenceInput,
    ) => Effect.Effect<void>;
    readonly clear: (id: ConnectionId) => Effect.Effect<void>;
    readonly readMinIdleSeconds: (nowMs: number) => Effect.Effect<number | null>;
    readonly nextExpiryMs: Effect.Effect<number>;
    readonly streamWakeups: Stream.Stream<void>;
  }
>()("t3/relay/ConnectedDesktopPresence") {}

const unlocked = (sample: ServerReportDesktopPresenceInput | undefined) =>
  sample !== undefined && !sample.locked && !sample.suspended;

const make = Effect.gen(function* () {
  const entries = new Map<ConnectionId, Sample>();
  const wakeups = yield* PubSub.sliding<void>(1);

  const report = Effect.fn("ConnectedDesktopPresence.report")(function* (
    id: ConnectionId,
    input: ServerReportDesktopPresenceInput,
  ) {
    const receivedAtMs = yield* Clock.currentTimeMillis;
    const previous = entries.get(id);
    entries.set(id, { ...input, receivedAtMs });
    if (unlocked(previous) && !unlocked(input)) yield* PubSub.publish(wakeups, undefined);
  });

  const clear = Effect.fn("ConnectedDesktopPresence.clear")(function* (id: ConnectionId) {
    const previous = entries.get(id);
    entries.delete(id);
    if (unlocked(previous)) yield* PubSub.publish(wakeups, undefined);
  });

  const readMinIdleSeconds = Effect.fn("ConnectedDesktopPresence.readMinIdleSeconds")(
    (nowMs: number) =>
      Effect.sync(() => {
        let min = Infinity;
        for (const [id, sample] of entries) {
          const ageMs = Math.max(0, nowMs - sample.receivedAtMs);
          if (ageMs >= DESKTOP_PRESENCE_TTL_MS) {
            entries.delete(id);
          } else if (unlocked(sample)) {
            min = Math.min(min, sample.idleSeconds + Math.floor(ageMs / 1_000));
          }
        }
        return Number.isFinite(min) ? min : null;
      }),
  );

  // Reuse the relay's waiting timer. A lost socket may never deliver a close event.
  const nextExpiryMs = Effect.sync(() => {
    let expiry = Infinity;
    for (const sample of entries.values()) {
      if (unlocked(sample))
        expiry = Math.min(expiry, sample.receivedAtMs + DESKTOP_PRESENCE_TTL_MS);
    }
    return expiry;
  });
  return ConnectedDesktopPresence.of({
    report,
    clear,
    readMinIdleSeconds,
    nextExpiryMs,
    streamWakeups: Stream.fromPubSub(wakeups),
  });
});

export const layer = Layer.effect(ConnectedDesktopPresence, make);

// Telemetry opt-out omits the surface. A regular browser on a computer also reports deviceType "desktop".
export function isDesktopClient(
  userAgent: string | undefined,
  metadata: Readonly<Record<string, unknown>>,
) {
  return (
    /\bElectron\/\d/i.test(userAgent ?? "") &&
    (metadata.surface === undefined || metadata.surface === "desktop") &&
    (metadata.clientDeviceType === undefined || metadata.clientDeviceType === "desktop")
  );
}

export const forConnection = Effect.fn("ConnectedDesktopPresence.forConnection")(function* (
  desktop: boolean,
) {
  const presence = yield* ConnectedDesktopPresence;
  if (!desktop) return () => Effect.void;
  // A session can hold overlapping sockets, and RPC client IDs are local to each protocol instance.
  const id = Symbol();
  yield* Effect.addFinalizer(() => presence.clear(id));
  return (input: ServerReportDesktopPresenceInput) => presence.report(id, input);
});
