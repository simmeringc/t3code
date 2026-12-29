import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  formatUsageRefreshCountdown,
  nextUsagePollDelay,
  nextUsageRefreshAt,
  refreshEnvironmentLimits,
  updateUsageSamples,
} from "./useAmbientUsageLimitsPolling";

const minute = 60_000;
const now = Date.parse("2026-05-01T12:00:31Z");

describe("ambient usage", () => {
  it("suspends while hidden or pending and waits five minutes between automatic reads", () => {
    expect(nextUsagePollDelay(now, null, false, false)).toBeNull();
    expect(nextUsagePollDelay(now, null, true, true)).toBeNull();
    expect(nextUsagePollDelay(now, null, true, false)).toBe(0);
    expect(nextUsagePollDelay(now, now - minute, true, false)).toBe(4 * minute);
    expect(nextUsagePollDelay(now, now - 6 * minute, true, false)).toBe(0);
  });

  it("reads at once on a manual refresh and restarts the shared five-minute timer", async () => {
    vi.useFakeTimers({ now });
    try {
      const id = EnvironmentId.make("timer");
      const read = vi.fn(async () => undefined);
      expect(nextUsageRefreshAt([id])).toBeNull();
      await refreshEnvironmentLimits(id, read, true);
      expect(nextUsageRefreshAt([id])).toBe(now + 5 * minute);

      vi.advanceTimersByTime(2 * minute);
      await refreshEnvironmentLimits(id, read, true);
      expect(read).toHaveBeenCalledTimes(1);
      await refreshEnvironmentLimits(id, read, false);
      expect(read).toHaveBeenCalledTimes(2);
      expect(nextUsageRefreshAt([id])).toBe(now + 7 * minute);

      vi.advanceTimersByTime(5 * minute);
      const failed = vi.fn(async () => Promise.reject(new Error("offline")));
      await expect(refreshEnvironmentLimits(id, failed, true)).rejects.toThrow("offline");
      expect(failed).toHaveBeenCalledTimes(1);
      expect(nextUsageRefreshAt([id])).toBe(now + 12 * minute);
    } finally {
      vi.useRealTimers();
    }
  });

  it("formats the countdown and stops at zero", () => {
    expect(formatUsageRefreshCountdown(5 * minute)).toBe("5:00");
    expect(formatUsageRefreshCountdown(61_001)).toBe("1:02");
    expect(formatUsageRefreshCountdown(-1)).toBe("0:00");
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
