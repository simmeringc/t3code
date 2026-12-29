import { UsageDay } from "@t3tools/contracts/usage";
import { enumerateDays } from "@t3tools/shared/usageFormat";
import { describe, expect, it } from "vite-plus/test";
import {
  activityCalendar,
  calendarInsights,
  intensity,
  peakDay,
  usageRunRate,
  type ActivityDay,
} from "./UsageActivityHeatmap.logic";

function day(label: string, costUsd = 0, totalTokens = 0): ActivityDay {
  return {
    day: UsageDay.make(label),
    costUsd,
    totalTokens,
    sessions: 0,
    cacheHitPercent: 0,
    cachedInputTokens: 0,
    inputTokens: 0,
    cacheSavingsUsd: 0,
    topProjectKey: null,
    topProjectLabel: null,
    topModel: null,
    topProvider: null,
  };
}

describe("usage activity calendar", () => {
  it("averages the whole inclusive window, counting a rolling 24h across midnight once", () => {
    expect(usageRunRate(90, "2026-03-08", "2026-03-09", true)).toEqual({
      daily: 90,
      monthly: 2700,
    });
    expect(usageRunRate(7, "2026-03-06", "2026-03-12", false)).toEqual({ daily: 1, monthly: 30 });
    expect(usageRunRate(90, "2026-01-01", "2026-01-30", false)).toEqual({ daily: 3, monthly: 90 });
    expect(usageRunRate(90, "2026-01-01", "2026-03-31", false)).toEqual({ daily: 1, monthly: 30 });
    expect(usageRunRate(5, "2026-01-02", "2026-01-01", false).daily).toBe(5);
  });

  it("keeps the first and last partial columns and local dates across DST", () => {
    const days = enumerateDays("2026-03-07", "2026-06-05").map((date, i) =>
      day(date, i === 0 ? 4 : 0, i === 90 ? 8 : 0),
    );
    const { cells, columns, weeks, total } = activityCalendar(days, "tokens");
    expect(cells).toHaveLength(91);
    expect(columns).toBe(14);
    expect(cells[0]).toMatchObject({ weekday: 6, column: 0, level: 0 });
    expect(cells[1]).toMatchObject({ weekday: 0, column: 1 });
    expect(cells.at(-1)).toMatchObject({ weekday: 5, column: 13, level: 4 });
    expect(weeks).toHaveLength(13);
    expect(weeks.at(-1)).toMatchObject({ peak: days.at(-1), value: 8 });
    expect(total).toBe(8);
  });

  it("uses the active metric for weekly peaks, intensity and the cumulative curve", () => {
    const days = [day("2026-01-01", 5, 1), day("2026-01-02", 1, 25), day("2026-01-03", 4, 4)];
    const cost = activityCalendar(days, "cost");
    const tokens = activityCalendar(days, "tokens");
    expect(cost.weeks[0]).toMatchObject({ peak: days[0], value: 10 });
    expect(tokens.weeks[0]).toMatchObject({ peak: days[1], value: 30 });
    expect(cost.cells.map((c) => c.cumulative)).toEqual([5, 6, 10]);
    expect(cost.curve).toBe("0,50 500,40 1000,0");
    expect([0, 1, 2, 3, 4].map((n) => intensity(n, 4))).toEqual([0, 1, 2, 3, 4]);
    expect(peakDay(days, "tokens")).toEqual(days[1]);
  });

  it("uses the lookback for streaks, allows an idle today and limits peak to the selected window", () => {
    const days = [
      day("2026-11-01", 20),
      day("2026-11-02", 9),
      day("2026-11-03", 0, 100),
      day("2026-11-04"),
      day("2026-11-05", 2),
      day("2026-11-06"),
    ];
    expect(calendarInsights(days, "2026-11-04", "2026-11-06")).toEqual({
      currentStreakDays: 1,
      longestStreakDays: 3,
      activeDays: 1,
      peakDay: days[4],
    });
    expect(
      calendarInsights([days[0]!, days[4]!], "2026-11-01", "2026-11-05").longestStreakDays,
    ).toBe(1);
  });

  it("renders a flat empty 53-week range without inventing a peak or invalid coordinates", () => {
    const days = enumerateDays("2025-12-28", "2027-01-02").map((d) => day(d));
    const grid = activityCalendar(days, "cost");
    expect(grid.columns).toBe(53);
    expect(grid.weeks).toHaveLength(53);
    expect(grid.cells.every((c) => c.level === 0 && c.cumulative === 0)).toBe(true);
    expect(grid.curve).not.toMatch(/NaN|Infinity/);
    expect(peakDay(days, "cost")).toBeNull();
  });
});
