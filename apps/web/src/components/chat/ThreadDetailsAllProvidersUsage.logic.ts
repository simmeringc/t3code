import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts/providerUsageLimits";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import {
  forecastUsage,
  type UsageActiveHours,
  type UsageSample,
} from "@t3tools/shared/usageForecast";
import { sortUsageWindows } from "@t3tools/shared/usageLimits";
import { type M, mSource, msg } from "gt-react";

import { nextPoolReset, resolveThreadDetailsLimits } from "./ThreadDetailsUsage.logic";

interface LimitWindow extends ServerProviderUsageWindow {
  readonly windowKey: string;
  readonly sampleKey: string;
  readonly checkedAt: string;
}

export interface ProviderLimitPool {
  readonly poolKey: string;
  readonly driver: ServerProvider["driver"];
  readonly label: string;
  readonly active: boolean;
  readonly windows: readonly LimitWindow[];
}

interface PoolInput {
  readonly environmentId: EnvironmentId;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly showSubPools?: boolean | undefined;
}

function sidebarProviderLabel(provider: Pick<ServerProvider, "driver" | "displayName">): string {
  const custom = provider.displayName?.trim();
  const defaultName = PROVIDER_DISPLAY_NAMES[provider.driver];
  if (custom && custom !== defaultName) return custom;
  if (provider.driver === "antigravity") return "AGY";
  if (provider.driver === "cursor") return "Grok";
  return defaultName || String(provider.driver);
}

const GEMINI_FAMILY = msg("Gemini");
const CLAUDE_GPT_FAMILY = msg("Claude & GPT");

export function antigravityWindowFamily(
  window: Pick<ServerProviderUsageWindow, "id" | "label">,
  resolve: M = mSource,
): string {
  if (window.id.startsWith("3p-")) return resolve(CLAUDE_GPT_FAMILY);
  if (window.id.startsWith("gemini-")) return resolve(GEMINI_FAMILY);
  const label = window.label.trim();
  const lower = label.toLowerCase();
  if (lower === "session" || lower === "weekly" || lower.startsWith("gemini")) {
    return resolve(GEMINI_FAMILY);
  }
  if (lower.includes("claude") || lower.includes("gpt")) return resolve(CLAUDE_GPT_FAMILY);
  const prefix = label.match(/^(.+?)(?:\s*·\s*.+|\s+(?:session|weekly|quota))$/i)?.[1]?.trim();
  if (prefix && prefix.toLowerCase() !== "antigravity") return prefix;
  return resolve(GEMINI_FAMILY);
}

const ANTIGRAVITY_KIND_ORDER: Record<ServerProviderUsageWindow["kind"], number> = {
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
};

export function antigravityWindowFamilyRank(
  window: Pick<ServerProviderUsageWindow, "id" | "label">,
): number {
  const family = antigravityWindowFamily(window, mSource).toLowerCase();
  if (family === "gemini") return 0;
  if (family.includes("claude") || family.includes("gpt")) return 1;
  return 2;
}

export function sortAntigravityLimitWindows<
  T extends Pick<ServerProviderUsageWindow, "id" | "kind" | "label">,
>(windows: readonly T[], resolve: M = mSource): readonly T[] {
  return windows.toSorted((left, right) => {
    const leftRank = antigravityWindowFamilyRank(left);
    const rightRank = antigravityWindowFamilyRank(right);
    const leftFamily = antigravityWindowFamily(left, resolve);
    const rightFamily = antigravityWindowFamily(right, resolve);
    return (
      leftRank - rightRank ||
      leftFamily.localeCompare(rightFamily, undefined, { sensitivity: "base" }) ||
      ANTIGRAVITY_KIND_ORDER[left.kind] - ANTIGRAVITY_KIND_ORDER[right.kind] ||
      left.id.localeCompare(right.id)
    );
  });
}

function filterSidebarWindows(
  driver: ServerProvider["driver"],
  windows: readonly ServerProviderUsageWindow[],
): readonly ServerProviderUsageWindow[] {
  if (driver === "cursor") {
    const hasAuto = windows.some((window) => window.id === "autoPercentUsed");
    const hasApi = windows.some((window) => window.id === "apiPercentUsed");
    const total = windows.find((window) => window.id === "totalPercentUsed");
    const nonTotal = windows.filter((window) => window.id !== "totalPercentUsed");
    const duplicateTotal =
      total !== undefined &&
      nonTotal.length === 1 &&
      Math.round(total.usedPercent) === Math.round(nonTotal[0]!.usedPercent) &&
      total.resetsAt === nonTotal[0]!.resetsAt;
    if (duplicateTotal) {
      return windows.filter((window) => window.id !== "totalPercentUsed");
    }
    if (hasAuto && hasApi && total) {
      return windows;
    }
    return windows;
  }
  return windows;
}

function isPrimaryWeeklyWindow(
  driver: ServerProvider["driver"],
  window: Pick<ServerProviderUsageWindow, "id" | "kind" | "label">,
): boolean {
  if (driver === "antigravity") {
    return (
      window.id === "gemini-weekly" || (window.kind === "weekly" && !window.id.startsWith("3p-"))
    );
  }
  if (driver === "claudeAgent") {
    return window.id === "seven_day";
  }
  return window.kind === "weekly";
}

function isPrimarySessionWindow(
  driver: ServerProvider["driver"],
  window: Pick<ServerProviderUsageWindow, "id" | "kind" | "label">,
): boolean {
  if (driver === "antigravity") {
    return window.id === "gemini-5h" || (window.kind === "session" && !window.id.startsWith("3p-"));
  }
  if (driver === "claudeAgent") {
    return window.id === "five_hour";
  }
  return window.kind === "session";
}

function expandedWindowRank(
  driver: ServerProvider["driver"],
  window: Pick<ServerProviderUsageWindow, "id" | "kind" | "label">,
): number {
  if (isPrimarySessionWindow(driver, window)) return 0;
  if (isPrimaryWeeklyWindow(driver, window)) return 1;
  if (driver === "antigravity") {
    if (window.id === "3p-weekly") return 2;
    if (window.id === "3p-5h") return 3;
    return window.kind === "weekly" ? 4 : 5;
  }
  if (driver === "cursor") {
    if (window.id === "autoPercentUsed") return 2;
    if (window.id === "apiPercentUsed") return 3;
  }
  if (window.kind === "weekly") return 2;
  if (window.kind === "session") return 3;
  return 4;
}

export function collectAllProviderLimitPools(
  input: PoolInput,
  now: number,
  resolve: M = mSource,
): ProviderLimitPool[] {
  const {
    environmentId,
    providers,
    sources,
    providerInstanceId,
    model,
    showSubPools = false,
  } = input;
  const pools: Array<{
    readonly pool: ProviderLimitPool;
    readonly baseLabel: string;
    readonly familyRank: number;
  }> = [];
  const activeProvider = providers.find((entry) => entry.instanceId === providerInstanceId);
  const resolvedModel =
    activeProvider && model
      ? (activeProvider.models.find((entry) => entry.aliases?.includes(model))?.slug ?? model)
      : model;
  const activeFamily = /^(claude|gpt)-/i.test(resolvedModel ?? "")
    ? resolve(CLAUDE_GPT_FAMILY)
    : resolve(GEMINI_FAMILY);
  for (const provider of providers) {
    if (
      !provider.enabled ||
      !provider.installed ||
      !isProviderAvailable(provider) ||
      provider.status === "disabled" ||
      provider.status === "error" ||
      provider.auth.status !== "authenticated"
    ) {
      continue;
    }
    const { driver, instanceId, usageLimits } = provider;
    const baseLabel = sidebarProviderLabel(provider);
    const groups = new Map<string, LimitWindow[]>();
    function add(window: ServerProviderUsageWindow, checkedAt: string, source = "") {
      const family =
        driver === "antigravity" && showSubPools ? antigravityWindowFamily(window, resolve) : "";
      const windows = groups.get(family) ?? [];
      const parsedReset = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
      // Quantize resetsAt to 5-minute buckets so API sub-second/few-second jitter does not fragment burst history.
      const resetBucket = Number.isFinite(parsedReset)
        ? Math.round(parsedReset / (5 * 60_000))
        : null;
      windows.push({
        ...window,
        checkedAt,
        windowKey: JSON.stringify([environmentId, instanceId, family, source, window.id]),
        sampleKey: JSON.stringify([environmentId, instanceId, source, window.id, resetBucket]),
      });
      groups.set(family, windows);
    }
    if (
      usageLimits &&
      !usageLimits.needsUsageAccess &&
      !usageLimits.unavailable &&
      usageLimits.windows.length
    ) {
      const ordered = sortUsageWindows(driver, filterSidebarWindows(driver, usageLimits.windows));
      for (const window of ordered) {
        add(window, usageLimits.checkedAt);
      }
    } else if (sources.length) {
      const resolved = resolveThreadDetailsLimits(instanceId, null, providers, sources, now);
      if (resolved?.kind === "pool") {
        const mapped: Array<{ window: ServerProviderUsageWindow; checkedAt: string }> = [];
        for (const window of resolved.windows) {
          const next = nextPoolReset(window, now);
          const checkedAt = window.members
            .map(({ account }) => account.limits.checkedAt)
            .sort()
            .at(-1);
          if (!checkedAt) continue;
          mapped.push({
            checkedAt,
            window: {
              id: window.id,
              kind: window.kind,
              label: window.label,
              usedPercent: window.usedPercent,
              creditBalance: window.creditBalance ?? undefined,
              resetsAt: next?.member.window.resetsAt,
              windowDurationMins: next?.member.window.windowDurationMins,
            },
          });
        }
        const allowed = new Set(
          filterSidebarWindows(
            driver,
            mapped.map((entry) => entry.window),
          ).map((window) => window.id),
        );
        for (const entry of mapped) {
          if (allowed.has(entry.window.id)) add(entry.window, entry.checkedAt);
        }
      }
    }
    for (const source of sources) {
      if (source.kind !== "http") continue;
      for (const account of source.quotaAccounts ?? []) {
        if (account.providerInstanceId !== instanceId) continue;
        for (const window of account.windows) {
          add(
            { ...window, label: `${account.label} · ${window.label}` },
            source.checkedAt,
            JSON.stringify([source.id, account.id]),
          );
        }
      }
    }
    for (const [family, windows] of groups) {
      const familyRank =
        driver === "antigravity" && family && windows[0]
          ? antigravityWindowFamilyRank(windows[0])
          : 0;
      pools.push({
        baseLabel,
        familyRank,
        pool: {
          poolKey: JSON.stringify([environmentId, instanceId, family]),
          driver,
          label: family ? resolve(msg`${{ base: baseLabel }} · ${{ family }}`) : baseLabel,
          active: instanceId === providerInstanceId && (!family || activeFamily === family),
          windows,
        },
      });
    }
  }
  return pools
    .toSorted(
      (left, right) =>
        left.baseLabel.localeCompare(right.baseLabel, undefined, { sensitivity: "base" }) ||
        left.familyRank - right.familyRank ||
        left.pool.label.localeCompare(right.pool.label, undefined, { sensitivity: "base" }) ||
        left.pool.poolKey.localeCompare(right.pool.poolKey),
    )
    .map((entry) => entry.pool);
}

export function forecastLimitPools(
  pools: readonly ProviderLimitPool[],
  now: number,
  samples: ReadonlyMap<string, readonly UsageSample[]>,
  timeZone?: string,
  activeHours?: UsageActiveHours,
) {
  return pools.map((pool) => {
    const windows = pool.windows.map((window) => {
      const forecast = forecastUsage(
        window,
        now,
        timeZone,
        samples.get(window.sampleKey),
        activeHours,
      );
      const burstAt = forecast.burst.active ? forecast.burst.runsOutAtMs : null;
      const paceAt = forecast.projectedRunOutAtMs;
      const runsOutAt =
        burstAt === null ? paceAt : paceAt === null ? burstAt : Math.min(burstAt, paceAt);
      return { window, forecast, runsOutAt };
    });
    const tightest = windows.reduce((best, row) => {
      if (row.forecast.tone !== best.forecast.tone) {
        const rank = { calm: 0, amber: 1, red: 2 };
        return rank[row.forecast.tone] > rank[best.forecast.tone] ? row : best;
      }
      if (row.runsOutAt !== best.runsOutAt) {
        return (row.runsOutAt ?? Infinity) < (best.runsOutAt ?? Infinity) ? row : best;
      }
      return row.forecast.projectedPercent > best.forecast.projectedPercent ? row : best;
    });
    const primary =
      windows.find((row) => isPrimaryWeeklyWindow(pool.driver, row.window)) ??
      windows.find((row) => row.window.kind === "weekly") ??
      (pool.driver === "cursor"
        ? windows.find((row) => row.window.id === "totalPercentUsed")
        : undefined) ??
      windows.find((row) => row.window.kind === "monthly") ??
      tightest;
    const expandedWindows = windows
      .filter((row) => row.window.windowKey !== primary.window.windowKey)
      .toSorted((left, right) => {
        const diff =
          expandedWindowRank(pool.driver, left.window) -
          expandedWindowRank(pool.driver, right.window);
        if (diff !== 0) return diff;
        return left.window.label.localeCompare(right.window.label, undefined, {
          sensitivity: "base",
        });
      });
    return { ...pool, windows, tightest, primary, expandedWindows };
  });
}
