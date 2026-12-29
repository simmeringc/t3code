import { useAtomValue } from "@effect/atom-react";
import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { appendUsageSample, BURN_KEEP_MS, type UsageSample } from "@t3tools/shared/usageForecast";
import { use, useEffect, useSyncExternalStore } from "react";

import { useDocumentVisible } from "../../hooks/useDocumentVisible";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { HiddenThreadContext } from "../chat/backgroundThread";

const USAGE_REFRESH_INTERVAL_MS = 5 * 60_000;

export function nextUsagePollDelay(
  now: number,
  lastRefresh: number | null,
  visible: boolean,
  pending: boolean,
) {
  if (!visible || pending) return null;
  if (lastRefresh === null) return 0;
  return Math.max(0, lastRefresh + USAGE_REFRESH_INTERVAL_MS - now);
}

export function formatUsageRefreshCountdown(remainingMs: number) {
  const seconds = Math.max(0, Math.ceil(remainingMs / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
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
const pending = new Map<EnvironmentId, number>();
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

/** Shared by the Usage page and the thread panel, so a refresh in either restarts one timer. */
export async function refreshEnvironmentLimits(
  environmentId: EnvironmentId,
  refresh: () => Promise<unknown>,
  automatic: boolean,
) {
  let ran = false;
  try {
    await refreshUsageLimits(
      environmentId,
      () => {
        ran = true;
        pending.set(environmentId, (pending.get(environmentId) ?? 0) + 1);
        publish();
        return refresh();
      },
      automatic,
    );
  } finally {
    if (ran) {
      const remaining = (pending.get(environmentId) ?? 1) - 1;
      if (remaining > 0) pending.set(environmentId, remaining);
      else pending.delete(environmentId);
      // Stamped after the shared cooldown starts, so a timer set from it never fires too early.
      refreshed.set(environmentId, Date.now());
      publish();
    }
  }
}

export function nextUsageRefreshAt(environmentIds: readonly EnvironmentId[]): number | null {
  const times = environmentIds.flatMap((id) => refreshed.get(id) ?? []);
  return times.length ? Math.min(...times) + USAGE_REFRESH_INTERVAL_MS : null;
}

export function useUsageRefreshSchedule(environmentIds: readonly EnvironmentId[]) {
  const nextAt = useSyncExternalStore(subscribe, () => nextUsageRefreshAt(environmentIds));
  const refreshing = useSyncExternalStore(subscribe, () =>
    environmentIds.some((id) => pending.has(id)),
  );
  return { nextAt, refreshing };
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
    if (!enabled || view.document.hidden || (!fresh && pending.has(environmentId))) return;
    // A second visible panel may already have completed its refresh on the same timer tick.
    if (!fresh && (refreshed.get(environmentId) ?? null) !== lastRefresh) return;
    await refreshEnvironmentLimits(
      environmentId,
      () => refreshProviders({ environmentId, input: { limitsOnly: true, fresh } }),
      !fresh,
    );
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Re-arm the owner window's timer when visibility or a shared refresh changes.
  useEffect(() => {
    const delay = nextUsagePollDelay(Date.now(), lastRefresh, enabled, refreshing);
    if (delay === null) return;
    const timer = view.setTimeout(() => void refresh(false), delay);
    return () => view.clearTimeout(timer);
  }, [enabled, lastRefresh, refreshing, view, refresh]);

  return { refreshing, canRefresh: enabled, refresh: () => refresh(true) };
}
