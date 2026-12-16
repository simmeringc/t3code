import {
  isProviderAvailable,
  PROVIDER_DISPLAY_NAMES,
  type EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { forecastUsage, type UsageSample } from "@t3tools/shared/usageForecast";
import { sortUsageWindows } from "@t3tools/shared/usageLimits";
import { type M, mSource, msg } from "gt-react";

import { nextPoolReset, resolveThreadDetailsLimits } from "./ThreadDetailsUsage.logic";

interface LimitWindow extends ServerProviderUsageWindow {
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
}

export function collectAllProviderLimitPools(
  input: PoolInput,
  now: number,
  resolve: M = mSource,
): ProviderLimitPool[] {
  const { environmentId, providers, sources, providerInstanceId, model } = input;
  const pools: ProviderLimitPool[] = [];
  const activeFamily = /^(claude|gpt)-/i.test(model ?? "") ? "Claude" : "Gemini";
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
    const groups = new Map<string, LimitWindow[]>();
    function add(window: ServerProviderUsageWindow, checkedAt: string, source = "") {
      const family =
        driver !== "antigravity" ? "" : window.id.startsWith("3p-") ? "Claude" : "Gemini";
      const windows = groups.get(family) ?? [];
      windows.push({
        ...window,
        checkedAt,
        sampleKey: JSON.stringify([
          environmentId,
          instanceId,
          family,
          source,
          window.id,
          window.resetsAt,
        ]),
      });
      groups.set(family, windows);
    }
    if (
      usageLimits &&
      !usageLimits.needsUsageAccess &&
      !usageLimits.unavailable &&
      usageLimits.windows.length
    ) {
      for (const window of sortUsageWindows(driver, usageLimits.windows)) {
        add(window, usageLimits.checkedAt);
      }
    } else if (sources.length) {
      const resolved = resolveThreadDetailsLimits(instanceId, null, providers, sources, now);
      if (resolved?.kind === "pool") {
        for (const window of resolved.windows) {
          const next = nextPoolReset(window, now);
          const checkedAt = window.members
            .map(({ account }) => account.limits.checkedAt)
            .sort()
            .at(-1);
          if (!checkedAt) continue;
          add(
            {
              id: window.id,
              kind: window.kind,
              label: window.label,
              usedPercent: window.usedPercent,
              resetsAt: next?.member.window.resetsAt,
              windowDurationMins: next?.member.window.windowDurationMins,
            },
            checkedAt,
          );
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
      pools.push({
        poolKey: JSON.stringify([environmentId, instanceId, family]),
        driver,
        label: family
          ? resolve(msg`AGY · ${{ family }}`)
          : provider.displayName?.trim() || PROVIDER_DISPLAY_NAMES[driver] || driver,
        active: instanceId === providerInstanceId && (!family || activeFamily === family),
        windows,
      });
    }
  }
  return pools;
}

export function forecastLimitPools(
  pools: readonly ProviderLimitPool[],
  now: number,
  samples: ReadonlyMap<string, readonly UsageSample[]>,
  timeZone?: string,
) {
  return pools.map((pool) => {
    const windows = pool.windows.map((window) => {
      const forecast = forecastUsage(window, now, timeZone, samples.get(window.sampleKey));
      const burstAt = forecast.burst.active ? forecast.burst.runsOutAtMs : null;
      const paceAt = forecast.projectedRunOutAtMs;
      const runsOutAt =
        burstAt === null ? paceAt : paceAt === null ? burstAt : Math.min(burstAt, paceAt);
      return { window, forecast, runsOutAt };
    });
    const tightest = windows.reduce((best, row) => {
      if (row.runsOutAt !== best.runsOutAt) {
        return (row.runsOutAt ?? Infinity) < (best.runsOutAt ?? Infinity) ? row : best;
      }
      if (row.forecast.tone !== best.forecast.tone) {
        const rank = { calm: 0, amber: 1, red: 2 };
        return rank[row.forecast.tone] > rank[best.forecast.tone] ? row : best;
      }
      return row.forecast.projectedPercent > best.forecast.projectedPercent ? row : best;
    });
    return { ...pool, windows, tightest };
  });
}
