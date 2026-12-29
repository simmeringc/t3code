import { describe, expect, it } from "vite-plus/test";

import {
  appendUsageSample,
  boundAntigravityBucketHistory,
  detectUsageBurst,
  forecastUsage,
  type UsageSample,
} from "./usageForecast.ts";

const minute = 60_000;
const hour = 60 * minute;
const now = Date.parse("2026-05-01T10:00:00Z");
const session = { kind: "session", usedPercent: 30, resetsAt: "2026-05-01T14:00:00Z" } as const;

describe("active hours", () => {
  it("limits first-day extrapolation without moving the even-pace tick", () => {
    const result = forecastUsage(
      { kind: "weekly", resetsAt: "2026-05-08T09:00:00Z", usedPercent: 15 },
      now,
      "UTC",
    );
    expect(result.elapsedPercent).toBeCloseTo(100 / 112);
    expect(result.projectedPercent).toBe(105);
    expect(result.projectedRunOutAtMs).toBe(Date.parse("2026-05-06T20:40:00Z"));
    expect(result.willLast).toBe(false);
    expect(result.tone).toBe("amber");
    expect(forecastUsage(session, now, "UTC")).toMatchObject({
      elapsedPercent: 20,
      projectedPercent: 120,
      projectedRunOutAtMs: now + 175 * minute,
    });
  });

  it.each([
    ["2026-03-08T06:00:00Z", "2026-03-08T15:00:00Z", "2026-03-13T06:00:00Z"],
    ["2026-11-01T05:00:00Z", "2026-11-01T16:00:00Z", "2026-11-06T05:00:00Z"],
  ])("skips the overnight break across a clock change at %s", (instant, expected, resetsAt) => {
    const time = Date.parse(instant);
    // 32 active hours spent, two more needed: 23:00 to midnight, then 08:00 to 09:00.
    const result = forecastUsage(
      { kind: "weekly", usedPercent: (100 * 32) / 34, resetsAt },
      time,
      "America/Denver",
    );
    expect(result.projectedRunOutAtMs).toBe(Date.parse(expected));
    expect(result.tone).toBe("red");
  });

  it("avoids false alarms for untouched, expired and entirely overnight windows", () => {
    expect(forecastUsage({ kind: "session", usedPercent: 0 }, now)).toMatchObject({
      status: "insufficient",
      remainingPercent: 100,
      projectedRunOutAtMs: null,
      tone: "calm",
    });
    expect(forecastUsage(session, now + 5 * hour, "UTC").status).toBe("insufficient");
    expect(forecastUsage(session, now, "America/Los_Angeles").projectedPercent).toBe(30);
    expect(forecastUsage({ ...session, usedPercent: 25 }, now, "UTC")).toMatchObject({
      projectedPercent: 100,
      projectedRunOutAtMs: null,
      willLast: true,
    });
    expect(forecastUsage({ ...session, usedPercent: 100 }, now, "UTC")).toMatchObject({
      status: "exhausted",
      projectedRunOutAtMs: now,
      willLast: false,
    });
  });
});

describe("recent usage", () => {
  it("requires enough history and excludes exhaustion at or beyond the reset", () => {
    const samples = [
      { atMs: now - 20 * minute, usedPercent: 50 },
      { atMs: now, usedPercent: 52 },
    ];
    expect(detectUsageBurst(samples, now)).toEqual({
      active: true,
      ratePerHour: 6,
      runsOutAtMs: now + 8 * hour,
      runsOutInMs: 8 * hour,
      risePercent: 2,
    });
    expect(detectUsageBurst(samples, now, now + 8 * hour).active).toBe(false);
    expect(detectUsageBurst(samples, now + 71 * minute).active).toBe(false);
    expect(
      detectUsageBurst(
        [
          { atMs: now - 20 * minute, usedPercent: 49 },
          { atMs: now, usedPercent: 51 },
        ],
        now + 15 * minute,
      ).active,
    ).toBe(false);
    expect(
      detectUsageBurst([{ atMs: now - 19 * minute, usedPercent: 10 }, samples[1]!], now).active,
    ).toBe(false);
    expect(
      detectUsageBurst(
        [
          { atMs: now - 20 * minute, usedPercent: 98 },
          { atMs: now, usedPercent: 99 },
        ],
        now,
      ).active,
    ).toBe(false);
    expect(forecastUsage({ kind: "other", usedPercent: 52 }, now, "UTC", samples).tone).toBe(
      "amber",
    );
  });

  it("bounds high-frequency samples, expires old readings and starts over on rollover", () => {
    const samples = Array.from({ length: 75 }, (_, i) => ({
      atMs: i * minute,
      usedPercent: i,
    })).reduce<readonly UsageSample[]>(appendUsageSample, []);
    expect(samples).toHaveLength(64);
    expect(appendUsageSample(samples, { atMs: 75 * minute, usedPercent: 1 })).toHaveLength(1);
    expect(appendUsageSample(samples, { atMs: 165 * minute, usedPercent: 80 })).toHaveLength(1);
    const live = Array.from({ length: 20 }, (_, i) => ({ ...session, usedPercent: i }));
    const untouched = { kind: "session", id: "3p-5h", usedPercent: 0 } as const;
    const history = boundAntigravityBucketHistory([...live, untouched], live);
    expect(history.live).toHaveLength(16);
    expect(history.live.at(-1)).toEqual(untouched);
    expect(history.weeklyPeaks).toEqual(live.slice(-12));
  });

  it("honors custom active hours including 24-hour schedules and falls back on invalid bounds", () => {
    const start = Date.parse("2026-06-01T00:00:00Z");
    const midday = start + 3.5 * 24 * hour;
    const weekly = {
      kind: "weekly" as const,
      usedPercent: 50,
      resetsAt: "2026-06-08T00:00:00Z",
    };
    const fullDay = forecastUsage(weekly, midday, "UTC", [], { startHour: 0, endHour: 24 });
    expect(fullDay.elapsedPercent).toBeCloseTo(50, 5);
    const custom = forecastUsage(weekly, start + 10 * hour, "UTC", [], {
      startHour: 6,
      endHour: 22,
    });
    expect(custom.elapsedPercent).toBeCloseTo((4 / (7 * 16)) * 100, 5);
    const invalid = forecastUsage(weekly, midday, "UTC", [], { startHour: 22, endHour: 8 });
    const fallback = forecastUsage(weekly, midday, "UTC", []);
    expect(invalid.elapsedPercent).toBe(fallback.elapsedPercent);
  });
});
