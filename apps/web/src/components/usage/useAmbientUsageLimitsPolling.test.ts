import { describe, expect, it } from "vite-plus/test";

import { nextUsagePollDelay, updateUsageSamples } from "./useAmbientUsageLimitsPolling";

const minute = 60_000;
const now = Date.parse("2026-05-01T12:00:31Z");

describe("ambient usage", () => {
  it("suspends while hidden or pending and recomputes the remaining cooldown on activity changes", () => {
    expect(nextUsagePollDelay(now, null, false, false, false)).toBeNull();
    expect(nextUsagePollDelay(now, null, true, true, true)).toBeNull();
    expect(nextUsagePollDelay(now, null, true, true, false)).toBe(0);
    expect(nextUsagePollDelay(now, now - minute, false, true, false)).toBe(4 * minute);
    expect(nextUsagePollDelay(now, now - minute, true, true, false)).toBe(minute);
    expect(nextUsagePollDelay(now, now - 3 * minute, true, true, false)).toBe(0);
  });

  it("samples fresh observations once, keeps windows separate and expires inactive pools", () => {
    const first = { sampleKey: "one", checkedAt: new Date(now).toISOString(), usedPercent: 20 };
    const initial = updateUsageSamples(new Map(), [first, { ...first, sampleKey: "two" }], now);
    expect(updateUsageSamples(initial, [first], now + minute)).toBe(initial);
    const next = updateUsageSamples(
      initial,
      [first, { ...first, checkedAt: new Date(now + 2 * minute).toISOString(), usedPercent: 22 }],
      now + 2 * minute,
    );
    expect(next.get("one")).toEqual([
      { atMs: now, usedPercent: 20 },
      { atMs: now + 2 * minute, usedPercent: 22 },
    ]);
    expect(next.get("two")).toHaveLength(1);
    const after = updateUsageSamples(next, [first], now + 91 * minute);
    expect(after.has("two")).toBe(false);
    expect(after.get("one")).toEqual([{ atMs: now + 2 * minute, usedPercent: 22 }]);
  });
});
