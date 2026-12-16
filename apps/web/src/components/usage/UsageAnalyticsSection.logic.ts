import type {
  EnvironmentId,
  UsageAnalyticsInput,
  UsageAnalyticsSummary,
  UsageProviderKind,
  UsageSummaryInput,
} from "@t3tools/contracts";
import {
  calendarInsights,
  metricValue,
  peakDay,
  type ActivityMetric,
  type Amount,
} from "./UsageActivityHeatmap.logic";

type Summary = UsageAnalyticsSummary;
type Project = Summary["projects"][number];
export type Model = Summary["models"][number];
export type EnvironmentAnalytics = { environmentId: EnvironmentId; summary: Summary };
export type DashboardAnalytics = Omit<Summary, "sessions" | "projects" | "heatmapDays"> & {
  tokenPeakDay: Summary["insights"]["peakDay"];
  sessions: readonly (Summary["sessions"][number] & { environmentId: EnvironmentId })[];
  projects: readonly (Project & { estimatedCacheHit: boolean })[];
  heatmapDays: readonly (Summary["heatmapDays"][number] & { representative: boolean })[];
};

export function analyticsInput(
  window: UsageSummaryInput,
  hiddenProviders: ReadonlySet<UsageProviderKind>,
  projectKey: string | null,
  heatmapRange: NonNullable<UsageAnalyticsInput["heatmapRange"]>,
): UsageAnalyticsInput {
  return {
    sinceDay: window.sinceDay,
    untilDay: window.untilDay,
    timeZone: window.timeZone,
    resolution: window.resolution,
    sinceTime: window.sinceTime,
    untilTime: window.untilTime,
    hiddenProviders: [...hiddenProviders].sort(),
    heatmapRange,
    ...(projectKey === null ? {} : { projectKey }),
  };
}

export function toggleProject(current: string | null, next: string) {
  return current === next ? null : next;
}

export function rankUsage<T extends Amount>(rows: readonly T[], metric: ActivityMetric) {
  return rows.toSorted(
    (a, b) =>
      metricValue(b, metric) - metricValue(a, metric) ||
      b.costUsd - a.costUsd ||
      b.totalTokens - a.totalTokens,
  );
}

function groups<T>(rows: readonly T[], key: (row: T) => string) {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    const group = map.get(id);
    if (group) group.push(row);
    else map.set(id, [row]);
  }
  return [...map.values()];
}

function sum<T>(rows: readonly T[], value: (row: T) => number) {
  return rows.reduce((total, row) => total + value(row), 0);
}

function totals(rows: readonly Amount[]) {
  return { costUsd: sum(rows, (r) => r.costUsd), totalTokens: sum(rows, (r) => r.totalTokens) };
}

export function ratio(part: number, whole: number) {
  return whole ? part / whole : 0;
}

function breakdown(rows: readonly (Project | Model)[], all: Amount) {
  const amount = totals(rows);
  // Project and model rows omit input counts. Only the daily and overall rates can be exact.
  const cacheHitPercent =
    rows.length === 1
      ? rows[0]!.cacheHitPercent
      : ratio(
          sum(rows, (r) => r.totalTokens * r.cacheHitPercent),
          amount.totalTokens,
        );
  return {
    ...amount,
    sessions: sum(rows, (r) => r.sessions),
    cacheHitPercent,
    costShare: ratio(amount.costUsd, all.costUsd),
    tokenShare: ratio(amount.totalTokens, all.totalTokens),
  };
}

export function deltaPercent(current: number, previous: number) {
  return previous ? (100 * (current - previous)) / previous : null;
}

function mergeModels(rows: readonly Model[], all: Amount) {
  return groups(rows, (r) => `${r.provider}:${r.model}`).map((group) => {
    const amount = breakdown(group, all);
    const previousCostUsd = sum(group, (r) => r.previousCostUsd);
    const previousTotalTokens = sum(group, (r) => r.previousTotalTokens);
    return {
      ...group[0]!,
      ...amount,
      previousCostUsd,
      previousTotalTokens,
      costDeltaPercent: deltaPercent(amount.costUsd, previousCostUsd),
      tokensDeltaPercent: deltaPercent(amount.totalTokens, previousTotalTokens),
    };
  });
}

function mergeProjects(rows: readonly Project[]) {
  const all = totals(rows);
  return groups(rows, (r) => r.projectKey).map((group) => ({
    ...group[0]!,
    ...breakdown(group, all),
    estimatedCacheHit: group.length > 1,
    burningNow: group.some((r) => r.burningNow),
    cacheSavingsUsd: sum(group, (r) => r.cacheSavingsUsd),
    providers: groups(
      group.flatMap((r) => r.providers),
      (r) => r.provider,
    ).map((entries) => ({ provider: entries[0]!.provider, ...totals(entries) })),
    antigravitySplit: {
      geminiCostUsd: sum(group, (r) => r.antigravitySplit.geminiCostUsd),
      geminiTokens: sum(group, (r) => r.antigravitySplit.geminiTokens),
      claudeGptCostUsd: sum(group, (r) => r.antigravitySplit.claudeGptCostUsd),
      claudeGptTokens: sum(group, (r) => r.antigravitySplit.claudeGptTokens),
    },
  }));
}

function mergePool(rows: readonly Summary["antigravitySplit"]["gemini"][]) {
  return {
    ...totals(rows),
    sessions: sum(rows, (r) => r.sessions),
    models: [...new Set(rows.flatMap((r) => r.models))].sort(),
  };
}

function mergeDays(rows: Summary["heatmapDays"]) {
  return groups(rows, (r) => r.day)
    .map((group) => {
      const cachedInputTokens = sum(group, (r) => r.cachedInputTokens);
      const inputTokens = sum(group, (r) => r.inputTokens);
      // The RPC returns local winners without their weights. Keep labels from the busiest source.
      return {
        ...rankUsage(group, "cost")[0]!,
        ...totals(group),
        representative: group.filter((r) => r.topProjectKey !== null).length > 1,
        sessions: sum(group, (r) => r.sessions),
        cachedInputTokens,
        inputTokens,
        cacheSavingsUsd: sum(group, (r) => r.cacheSavingsUsd),
        cacheHitPercent: 100 * ratio(cachedInputTokens, inputTokens),
      };
    })
    .sort((a, b) => a.day.localeCompare(b.day));
}

// The 24h window usually spans two partial dates. The heatmap includes the whole
// first date, so recover its in-window amount from the reported peak and total.
function hourlyPeaks(summaries: readonly Summary[]) {
  const { sinceDay, untilDay } = summaries[0]!;
  if (Date.parse(untilDay) - Date.parse(sinceDay) > 86_400_000) return null;
  const parts = summaries.flatMap(({ insights }) => {
    const peak = insights.peakDay;
    if (!peak) return [];
    if (insights.activeDays < 2) return [peak];
    return [
      peak,
      {
        day: peak.day === sinceDay ? untilDay : sinceDay,
        costUsd: insights.totalCostUsd - peak.costUsd,
        totalTokens: insights.totalTokens - peak.totalTokens,
      },
    ];
  });
  const days = groups(parts, (r) => r.day).map((rows) => ({ day: rows[0]!.day, ...totals(rows) }));
  return {
    activeDays: days.length,
    peakDay: rankUsage(days, "cost")[0] ?? null,
    tokenPeakDay: rankUsage(days, "tokens")[0] ?? null,
  };
}

export function mergeUsageAnalytics(
  sources: readonly EnvironmentAnalytics[],
  hourly = false,
): DashboardAnalytics | null {
  const first = sources[0]?.summary;
  if (!first) return null;
  const summaries = sources.map((r) => r.summary);
  const insights = summaries.map((r) => r.insights);
  const heatmapDays =
    sources.length === 1
      ? first.heatmapDays.map((day) => ({ ...day, representative: false }))
      : mergeDays(summaries.flatMap((r) => r.heatmapDays));
  const partial = hourly ? hourlyPeaks(summaries) : null;
  const tokenPeakDay = partial
    ? partial.tokenPeakDay
    : peakDay(
        heatmapDays.filter((day) => day.day >= first.sinceDay && day.day <= first.untilDay),
        "tokens",
      );
  const sessions = sources.flatMap(({ environmentId, summary }) =>
    summary.sessions.map((row) => ({ ...row, environmentId })),
  );
  const cachedInputTokens = sum(insights, (r) => r.cachedInputTokens);
  const uncachedInputTokens = sum(insights, (r) => r.uncachedInputTokens);
  const cacheCreationTokens = sum(insights, (r) => r.cacheCreationTokens);
  const totalTokens = sum(insights, (r) => r.totalTokens);
  const totalCostUsd = sum(insights, (r) => r.totalCostUsd);
  return {
    ...first,
    tokenPeakDay,
    heatmapDays,
    insights:
      sources.length === 1
        ? first.insights
        : {
            totalTokens,
            totalCostUsd,
            cachedInputTokens,
            uncachedInputTokens,
            cacheCreationTokens,
            sessions: sum(insights, (r) => r.sessions),
            outputTokens: sum(insights, (r) => r.outputTokens),
            cacheSavingsUsd: sum(insights, (r) => r.cacheSavingsUsd),
            cacheHitPercent:
              100 *
              ratio(
                cachedInputTokens,
                cachedInputTokens + uncachedInputTokens + cacheCreationTokens,
              ),
            ...calendarInsights(heatmapDays, first.sinceDay, first.untilDay),
            ...(partial && { peakDay: partial.peakDay, activeDays: partial.activeDays }),
          },
    projects: mergeProjects(summaries.flatMap((r) => r.projects)),
    models: mergeModels(
      summaries.flatMap((r) => r.models),
      { costUsd: totalCostUsd, totalTokens },
    ),
    antigravitySplit: {
      gemini: mergePool(summaries.map((r) => r.antigravitySplit.gemini)),
      claudeGpt: mergePool(summaries.map((r) => r.antigravitySplit.claudeGpt)),
    },
    sessions: rankUsage(sessions, "cost").slice(0, 25),
  };
}
