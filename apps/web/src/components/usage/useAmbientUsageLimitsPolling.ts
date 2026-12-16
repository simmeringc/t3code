import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { appendUsageSample, BURN_KEEP_MS, type UsageSample } from "@t3tools/shared/usageForecast";
import { use, useEffect, useSyncExternalStore } from "react";

import { useDocumentVisible } from "../../hooks/useDocumentVisible";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { HiddenThreadContext } from "../chat/backgroundThread";

export function nextUsagePollDelay(
  now: number,
  lastRefresh: number | null,
  working: boolean,
  visible: boolean,
  pending: boolean,
) {
  if (!visible || pending) return null;
  if (lastRefresh === null) return 0;
  return Math.max(0, lastRefresh + (working ? 2 : 5) * 60_000 - now);
}

type Samples = ReadonlyMap<string, readonly UsageSample[]>;
interface Reading {
  readonly sampleKey: string;
  readonly checkedAt: string;
  readonly usedPercent: number;
}

export function updateUsageSamples(
  previous: Samples,
  readings: readonly Reading[],
  now: number,
): Samples {
  const next = new Map(previous);
  for (const [key, ring] of previous) {
    if (ring[0] && ring[0].atMs < now - BURN_KEEP_MS) {
      const kept = ring.filter(({ atMs }) => atMs >= now - BURN_KEEP_MS);
      if (kept.length) next.set(key, kept);
      else next.delete(key);
    }
  }
  for (const { sampleKey, checkedAt, usedPercent } of readings) {
    // Sample the provider's observation once, even when the panel remounts or its clock ticks.
    const atMs = Date.parse(checkedAt);
    if (!Number.isFinite(atMs) || atMs < now - BURN_KEEP_MS || atMs > now) continue;
    const ring = next.get(sampleKey) ?? [];
    const last = ring.at(-1);
    if (last && (last.atMs > atMs || (last.atMs === atMs && last.usedPercent === usedPercent))) {
      continue;
    }
    next.set(sampleKey, appendUsageSample(ring, { atMs, usedPercent }));
  }
  return next.size === previous.size && [...next].every(([key, ring]) => previous.get(key) === ring)
    ? previous
    : next;
}

let samples: Samples = new Map();
const pending = new Set<EnvironmentId>();
const refreshed = new Map<EnvironmentId, number>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function publish() {
  for (const listener of listeners) listener();
}

async function runEnvironmentLimitsRefresh(
  environmentId: EnvironmentId,
  refreshProviders: (args: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly limitsOnly: true; readonly fresh: boolean };
  }) => Promise<unknown>,
  fresh: boolean,
) {
  pending.add(environmentId);
  publish();
  try {
    await refreshProviders({ environmentId, input: { limitsOnly: true, fresh } });
    refreshed.set(environmentId, Date.now());
  } finally {
    pending.delete(environmentId);
    publish();
  }
}

export function useUsageBurstSamples() {
  return useSyncExternalStore(subscribe, () => samples);
}

export function useAmbientUsageLimitsPolling(
  environmentId: EnvironmentId,
  readings: readonly Reading[],
  now: number,
) {
  const view = useOwnerWindow();
  const visible = useDocumentVisible();
  const hiddenThread = use(HiddenThreadContext);
  const canRefresh = useAtomValue(serverEnvironment.refreshProviders.permissionAtom(environmentId));
  const connected = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) => presentations.get(environmentId)?.connection.phase === "connected",
  );
  const working = useAtomValue(
    environmentThreadShells.environmentThreadsAtom(environmentId),
    (threads) =>
      threads.some((thread) => {
        const status = thread.activityRunStatus ?? thread.status;
        return (
          status === "preparing" ||
          status === "queued" ||
          status === "starting" ||
          status === "running"
        );
      }),
  );
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const refreshing = useSyncExternalStore(subscribe, () => pending.has(environmentId));
  const lastRefresh = useSyncExternalStore(subscribe, () => refreshed.get(environmentId) ?? null);
  const enabled = visible && !hiddenThread && connected && canRefresh;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Save new server readings in the shared rolling history while this panel is visible.
  useEffect(() => {
    if (!visible || hiddenThread) return;
    const next = updateUsageSamples(samples, readings, now);
    if (next === samples) return;
    samples = next;
    publish();
  }, [visible, hiddenThread, readings, now]);

  async function refresh(fresh: boolean) {
    if (!enabled || view.document.hidden || pending.has(environmentId)) return;
    // A second visible panel may already have completed its refresh on the same timer tick.
    if (!fresh && (refreshed.get(environmentId) ?? null) !== lastRefresh) return;
    await runEnvironmentLimitsRefresh(environmentId, refreshProviders, fresh);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Re-arm the owner window's timer when visibility, activity or a shared refresh changes.
  useEffect(() => {
    const delay = nextUsagePollDelay(Date.now(), lastRefresh, working, enabled, refreshing);
    if (delay === null) return;
    const timer = view.setTimeout(() => void refresh(false), delay);
    return () => view.clearTimeout(timer);
  }, [enabled, lastRefresh, working, refreshing, view, refresh]);

  return { refreshing, canRefresh: enabled, refresh: () => refresh(true) };
}
