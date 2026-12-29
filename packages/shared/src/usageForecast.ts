import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

const HOUR_MS = 60 * 60_000;
export const USABLE_DAY_MS = 16 * HOUR_MS;
export const BURN_KEEP_MS = 90 * 60_000;
export const BURN_MIN_SPAN_MS = 20 * 60_000;
export const BURN_MIN_RISE = 2;
export const BURN_HORIZON_MS = 8 * HOUR_MS;

export interface UsageSample {
  readonly atMs: number;
  readonly usedPercent: number;
}

export function appendUsageSample(
  samples: readonly UsageSample[],
  next: UsageSample,
): readonly UsageSample[] {
  const last = samples.at(-1);
  if (last && next.atMs < last.atMs) return samples;
  if (last && next.usedPercent < last.usedPercent) return [next];
  return [
    ...samples
      .filter(({ atMs }) => atMs >= next.atMs - BURN_KEEP_MS && atMs < next.atMs)
      .slice(-63),
    next,
  ];
}

export function detectUsageBurst(
  samples: readonly UsageSample[],
  now: number,
  resetsAtMs?: number | null,
) {
  const first = samples.find(({ atMs }) => atMs >= now - BURN_KEEP_MS);
  const last = samples.at(-1);
  const span = first && last ? last.atMs - first.atMs : 0;
  const risePercent = first && last ? Math.max(0, last.usedPercent - first.usedPercent) : 0;
  if (
    !last ||
    last.atMs > now ||
    last.usedPercent >= 100 ||
    span < BURN_MIN_SPAN_MS ||
    risePercent < BURN_MIN_RISE
  ) {
    return { active: false, ratePerHour: null, runsOutInMs: null, runsOutAtMs: null, risePercent };
  }
  const ratePerHour = (risePercent * HOUR_MS) / span;
  const runsOutAtMs = last.atMs + Math.round(((100 - last.usedPercent) * span) / risePercent);
  const runsOutInMs = runsOutAtMs - now;
  const active =
    runsOutInMs > 0 &&
    runsOutAtMs - last.atMs <= BURN_HORIZON_MS &&
    (resetsAtMs == null || runsOutAtMs < resetsAtMs);
  return { active, ratePerHour, runsOutInMs, runsOutAtMs, risePercent };
}

type WindowReading = Pick<
  ServerProviderUsageWindow,
  "usedPercent" | "kind" | "windowDurationMins" | "resetsAt"
>;

export interface UsageActiveHours {
  readonly startHour: number;
  readonly endHour: number;
}

export const DEFAULT_USAGE_ACTIVE_HOURS: UsageActiveHours = {
  startHour: 8,
  endHour: 24,
};

export function resolveUsageActiveHours(activeHours?: UsageActiveHours): UsageActiveHours {
  if (!activeHours) return DEFAULT_USAGE_ACTIVE_HOURS;
  const { startHour, endHour } = activeHours;
  if (
    !Number.isInteger(startHour) ||
    !Number.isInteger(endHour) ||
    startHour < 0 ||
    startHour > 23 ||
    endHour < 1 ||
    endHour > 24 ||
    startHour >= endHour
  ) {
    return DEFAULT_USAGE_ACTIVE_HOURS;
  }
  return { startHour, endHour };
}

function activeSpans(
  start: number,
  end: number,
  timeZone?: string,
  activeHours: UsageActiveHours = DEFAULT_USAGE_ACTIVE_HOURS,
) {
  const spans: [number, number][] = [];
  const zoned = DateTime.makeZoned(start, { timeZone: timeZone ?? DateTime.zoneMakeLocal() });
  if (Option.isNone(zoned)) return spans;
  let day = DateTime.startOf(zoned.value, "day");
  // Advance calendar dates so the overnight break absorbs clock changes.
  while (DateTime.toEpochMillis(day) < end) {
    const tomorrow = DateTime.startOf(DateTime.add(day, { days: 1 }), "day");
    const spanStart =
      activeHours.startHour === 0 ? day : DateTime.setParts(day, { hour: activeHours.startHour });
    const spanEnd =
      activeHours.endHour === 24 ? tomorrow : DateTime.setParts(day, { hour: activeHours.endHour });
    const from = Math.max(start, DateTime.toEpochMillis(spanStart));
    const to = Math.min(end, DateTime.toEpochMillis(spanEnd));
    if (from < to) spans.push([from, to]);
    day = tomorrow;
  }
  return spans;
}

function activeTimeAfter(spans: readonly [number, number][], now: number, remaining: number) {
  for (const [start, end] of spans) {
    const from = Math.max(start, now);
    if (end <= from) continue;
    if (remaining <= end - from) return Math.round(from + remaining);
    remaining -= end - from;
  }
  return null;
}

export interface UsageForecast {
  readonly status: "insufficient" | "on_pace" | "ahead" | "exhausted";
  readonly usedPercent: number;
  readonly remainingPercent: number;
  readonly elapsedPercent: number | null;
  readonly projectedPercent: number;
  readonly projectedRunOutAtMs: number | null;
  readonly willLast: boolean;
  readonly tone: "calm" | "amber" | "red";
  readonly burst: ReturnType<typeof detectUsageBurst>;
}

export function forecastUsage(
  window: WindowReading,
  now: number,
  timeZone?: string,
  samples: readonly UsageSample[] = [],
  activeHours?: UsageActiveHours,
): UsageForecast {
  const resolvedHours = resolveUsageActiveHours(activeHours);
  const usableDayMs = (resolvedHours.endHour - resolvedHours.startHour) * HOUR_MS;
  const usedPercent = Math.min(100, Math.max(0, window.usedPercent));
  const remainingPercent = 100 - usedPercent;
  const reset = window.resetsAt ? Date.parse(window.resetsAt) : null;
  const minutes =
    window.windowDurationMins ??
    (window.kind === "weekly" ? 7 * 24 * 60 : window.kind === "session" ? 300 : 0);
  const duration = minutes * 60_000;
  const burst = detectUsageBurst(usedPercent > 0 ? samples : [], now, reset);
  let projectedPercent = usedPercent;
  let projectedRunOutAtMs: number | null = usedPercent === 100 ? now : null;
  let elapsedPercent: number | null = null;
  if (
    reset !== null &&
    reset > now &&
    duration > 0 &&
    duration <= 33 * 24 * HOUR_MS &&
    reset - duration <= now
  ) {
    const spans = activeSpans(reset - duration, reset, timeZone, resolvedHours);
    let elapsed = 0;
    let total = 0;
    for (const [start, end] of spans) {
      total += end - start;
      elapsed += Math.max(0, Math.min(now, end) - start);
    }
    if (total > 0) {
      elapsedPercent = (100 * elapsed) / total;
      const floor = duration >= 24 * HOUR_MS ? usableDayMs : Math.max(HOUR_MS, duration / 4);
      const effective = Math.min(total, Math.max(elapsed, floor));
      projectedPercent = (usedPercent * total) / effective;
      if (usedPercent < 100 && projectedPercent > 100) {
        projectedRunOutAtMs = activeTimeAfter(
          spans,
          now,
          (remainingPercent * effective) / usedPercent,
        );
      }
    }
  }
  return {
    status:
      usedPercent >= 100
        ? "exhausted"
        : elapsedPercent === null
          ? "insufficient"
          : projectedRunOutAtMs !== null
            ? "ahead"
            : "on_pace",
    usedPercent,
    remainingPercent,
    elapsedPercent,
    projectedPercent,
    projectedRunOutAtMs,
    willLast: projectedRunOutAtMs === null,
    tone:
      usedPercent >= 90
        ? "red"
        : usedPercent >= 70 || projectedPercent >= 85 || burst.active
          ? "amber"
          : "calm",
    burst,
  };
}

export function boundAntigravityBucketHistory<Live, Peak>(
  live: readonly Live[],
  weeklyPeaks: readonly Peak[],
) {
  return { live: live.slice(-16), weeklyPeaks: weeklyPeaks.slice(-12) };
}
