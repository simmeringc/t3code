import { type AtomCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { isUnknownRequestTag } from "@t3tools/client-runtime/state/server";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DESKTOP_PRESENCE_IDLE_SECONDS,
  type ServerReportDesktopPresenceInput,
} from "@t3tools/contracts/desktopPresence";
import type { DesktopBridge } from "@t3tools/contracts/ipc";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "./connection/catalog";
import { isDesktopLocalConnectionTarget } from "./connection/desktopLocal";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { localEnvironmentIdAtom } from "./state/primaryEnvironment";
import { serverEnvironment } from "./state/server";

const SAMPLE_INTERVAL_MS = 10_000;

export interface RemoteDesktopPresenceTarget {
  readonly generation: number;
  readonly idleThresholdSeconds: number;
}

const remoteEnvironmentsAtom = Atom.make((get) => {
  const localId = get(localEnvironmentIdAtom);
  const remotes = new Map<EnvironmentId, RemoteDesktopPresenceTarget>();
  for (const [id, { target }] of get(environmentCatalog.catalogValueAtom).entries) {
    if (id === localId || isDesktopLocalConnectionTarget(target)) continue;
    const state = AsyncResult.getOrElse(get(environmentCatalog.stateAtom(id)), () => null);
    if (
      state?.phase === "connected" &&
      get(serverEnvironment.reportDesktopPresence.permissionAtom(id))
    ) {
      const settings = get(serverEnvironment.settingsValueAtom(id));
      if (settings !== null && settings.mobilePushIdleSeconds <= 0) continue;
      remotes.set(id, {
        generation: state.generation,
        idleThresholdSeconds:
          settings !== null ? settings.mobilePushIdleSeconds : DESKTOP_PRESENCE_IDLE_SECONDS,
      });
    }
  }
  return remotes;
}).pipe(Atom.withLabel("web-desktop-presence-remotes"));

interface Destination {
  readonly generation: number;
  idleThresholdSeconds: number;
  unsupported?: boolean;
  lastState?: string;
  pending?: AbortController;
}

export function startDesktopPresenceSync(
  bridge: Pick<DesktopBridge, "getHostPresence" | "onHostPowerChange"> | undefined,
  remotesAtom: Atom.Atom<
    ReadonlyMap<EnvironmentId, RemoteDesktopPresenceTarget>
  > = remoteEnvironmentsAtom,
  command: AtomCommand<
    { environmentId: EnvironmentId; input: ServerReportDesktopPresenceInput },
    void,
    unknown
  > = serverEnvironment.reportDesktopPresence,
): () => void {
  const read = bridge?.getHostPresence;
  if (!read || !bridge.onHostPowerChange) return () => {};

  const destinations = new Map<EnvironmentId, Destination>();
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function publish(input: ServerReportDesktopPresenceInput, powerEvent: boolean) {
    for (const [environmentId, destination] of destinations) {
      const state = input.suspended
        ? "suspended"
        : input.locked
          ? "locked"
          : input.idleSeconds >= destination.idleThresholdSeconds
            ? "idle"
            : "active";
      if (
        destination.unsupported ||
        (!powerEvent && state !== "active" && destination.lastState === state)
      )
        continue;
      destination.lastState = state;
      destination.pending?.abort();
      const pending = new AbortController();
      destination.pending = pending;
      void runAtomCommand(
        appAtomRegistry,
        command,
        { environmentId, input },
        { reportFailure: false, reportDefect: false, signal: pending.signal },
      ).then((result) => {
        if (pending.signal.aborted || result._tag !== "Failure") return;
        if (isUnknownRequestTag(result.cause)) destination.unsupported = true;
        else delete destination.lastState;
      });
    }
  }

  // Sampling OS input also detects a return to another app while the T3 window stays hidden.
  const refresh = async () => {
    clearTimeout(timer);
    if (![...destinations.values()].some((destination) => !destination.unsupported)) return;
    const request = ++revision;
    const sample = await read().catch(() => null);
    if (request !== revision) return;
    if (sample) publish(sample, false);
    timer = setTimeout(refresh, SAMPLE_INTERVAL_MS);
  };

  const unsubscribePower = bridge.onHostPowerChange((sample) => {
    if (!destinations.size) return;
    // A sample requested before the lock must never undo it when the IPC reply arrives.
    revision++;
    clearTimeout(timer);
    publish(sample, true);
    timer = setTimeout(refresh, SAMPLE_INTERVAL_MS);
  });
  const unsubscribeConnections = appAtomRegistry.subscribe(
    remotesAtom,
    (remotes) => {
      for (const [id, destination] of destinations) {
        const next = remotes.get(id);
        if (next === undefined || next.generation !== destination.generation) {
          destination.pending?.abort();
          destinations.delete(id);
        }
      }
      let needsRefresh = false;
      for (const [id, next] of remotes) {
        const existing = destinations.get(id);
        if (existing) {
          if (existing.idleThresholdSeconds !== next.idleThresholdSeconds) {
            existing.idleThresholdSeconds = next.idleThresholdSeconds;
            delete existing.lastState;
            needsRefresh = true;
          }
          continue;
        }
        destinations.set(id, {
          generation: next.generation,
          idleThresholdSeconds: next.idleThresholdSeconds,
        });
        needsRefresh = true;
      }
      if (needsRefresh) void refresh();
      if (!destinations.size) {
        revision++;
        clearTimeout(timer);
      }
    },
    { immediate: true },
  );

  return () => {
    unsubscribeConnections();
    unsubscribePower();
    revision++;
    clearTimeout(timer);
    for (const destination of destinations.values()) destination.pending?.abort();
    destinations.clear();
  };
}
