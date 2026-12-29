import type { UsageAnalyticsInput, UsageAnalyticsSummary } from "@t3tools/contracts/usageAnalytics";

export type HeatmapRange = NonNullable<UsageAnalyticsInput["heatmapRange"]>;
export type ActivityDay = UsageAnalyticsSummary["heatmapDays"][number];
export type ActivityMetric = "cost" | "tokens";
export type Amount = Pick<ActivityDay, "costUsd" | "totalTokens">;

export function metricValue(row: Amount, metric: ActivityMetric) {
  return metric === "cost" ? row.costUsd : row.totalTokens;
}

export function usageRunRate(total: number, sinceDay: string, untilDay: string, hourly: boolean) {
  // The rolling 24-hour window can cross midnight.
  const days = hourly
    ? 1
    : Math.max(1, (Date.parse(untilDay) - Date.parse(sinceDay)) / 86_400_000 + 1);
  const daily = total / days;
  return { daily, monthly: daily * 30 };
}

function active(day: ActivityDay) {
  return day.topProjectKey !== null || day.totalTokens > 0 || day.costUsd > 0 || day.sessions > 0;
}

export function peakDay(days: readonly ActivityDay[], metric: ActivityMetric) {
  let best: ActivityDay | null = null;
  for (const day of days) {
    if (!active(day)) continue;
    const diff = best ? metricValue(day, metric) - metricValue(best, metric) : 0;
    if (!best || diff > 0 || (diff === 0 && day.totalTokens > best.totalTokens)) best = day;
  }
  return best;
}

// The server supplies local date labels. UTC arithmetic on labels keeps DST out of the grid.
export function calendarInsights(days: readonly ActivityDay[], since: string, until: string) {
  let currentStreakDays = 0;
  let longestStreakDays = 0;
  let previous = 0;
  for (const day of days) {
    const date = Date.parse(day.day);
    if (date - previous !== 86_400_000) currentStreakDays = 0;
    if (active(day)) currentStreakDays++;
    else if (day.day !== until) currentStreakDays = 0;
    longestStreakDays = Math.max(longestStreakDays, currentStreakDays);
    previous = date;
  }
  const windowDays = days.filter((d) => d.day >= since && d.day <= until && active(d));
  return {
    currentStreakDays,
    longestStreakDays,
    activeDays: windowDays.length,
    peakDay: peakDay(windowDays, "cost"),
  };
}

export function intensity(value: number, max: number) {
  return max <= 0 || value <= 0 ? 0 : Math.min(4, Math.ceil((4 * value) / max));
}

export function activityCalendar(days: readonly ActivityDay[], metric: ActivityMetric) {
  const offset = days.length ? new Date(days[0]!.day).getUTCDay() : 0;
  const max = days.reduce((high, day) => Math.max(high, metricValue(day, metric)), 0);
  let total = 0;
  const cells = days.map((day, index) => {
    const value = metricValue(day, metric);
    total += value;
    return {
      day,
      value,
      level: intensity(value, max),
      cumulative: total,
      column: Math.floor((offset + index) / 7),
      weekday: (offset + index) % 7,
    };
  });
  const columns = Math.ceil((offset + days.length) / 7);
  // Keep the full rolling range, including both partial calendar weeks at its edges.
  const weeks = Array.from({ length: Math.ceil(days.length / 7) }, (_, index) => {
    const group = days.slice(index * 7, index * 7 + 7);
    return {
      start: group[0]!.day,
      end: group.at(-1)!.day,
      value: group.reduce((sum, day) => sum + metricValue(day, metric), 0),
      peak: peakDay(group, metric) ?? group[0]!,
    };
  });
  const curve = cells
    .map(
      ({ cumulative }, i) =>
        `${(1000 * i) / Math.max(1, cells.length - 1)},${100 - (total ? (100 * cumulative) / total : 0)}`,
    )
    .join(" ");
  return { cells, columns, weeks, curve, total };
}
