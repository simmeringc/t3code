import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { UsageDay } from "@t3tools/contracts/usage";
import type { UsageAnalyticsSummary } from "@t3tools/contracts/usageAnalytics";
import { describe, expect, it } from "vite-plus/test";
import {
  analyticsInput,
  deltaPercent,
  mergeUsageAnalytics,
  rankUsage,
  rankModels,
  providerBreakdown,
  toggleProject,
  type EnvironmentAnalytics,
} from "./UsageAnalyticsSection.logic";

const sinceDay = UsageDay.make("2026-01-01");
const untilDay = UsageDay.make("2026-01-02");
const readAt = "2026-01-02T14:00:00Z";
function source(
  id: string,
  costUsd: number,
  totalTokens: number,
  cachedInputTokens: number,
  previousCostUsd: number,
): EnvironmentAnalytics {
  const provider = "antigravity";
  const model = "gemini";
  const amount = { costUsd, totalTokens };
  const sessions = 1;
  const cacheHitPercent = (100 * cachedInputTokens) / totalTokens;
  const totals = { ...amount, sessions, cacheHitPercent, costShare: 1, tokenShare: 1 };
  const projectKey = "project";
  const summary: UsageAnalyticsSummary = {
    sinceDay,
    untilDay,
    readAt,
    timeZone: "UTC",
    activeProjectKey: null,
    insights: {
      totalCostUsd: costUsd,
      totalTokens,
      cachedInputTokens,
      uncachedInputTokens: totalTokens - cachedInputTokens,
      cacheCreationTokens: 0,
      outputTokens: 0,
      cacheHitPercent,
      cacheSavingsUsd: 2,
      peakDay: { day: sinceDay, ...amount },
      currentStreakDays: 1,
      longestStreakDays: 1,
      activeDays: 1,
      sessions,
    },
    heatmapDays: [
      {
        day: sinceDay,
        ...amount,
        sessions,
        cacheHitPercent,
        cachedInputTokens,
        inputTokens: totalTokens,
        cacheSavingsUsd: 2,
        topProjectKey: projectKey,
        topProjectLabel: "Project",
        topModel: model,
        topProvider: provider,
      },
    ],
    projects: [
      {
        projectKey,
        label: "Project",
        projectId: null,
        workspaceRoot: null,
        unattributed: false,
        burningNow: id === "remote",
        ...totals,
        cacheSavingsUsd: 2,
        providers: [{ provider, ...amount }],
        antigravitySplit: {
          geminiCostUsd: costUsd,
          geminiTokens: totalTokens,
          claudeGptCostUsd: 0,
          claudeGptTokens: 0,
        },
      },
    ],
    providerSessions: [{ provider, sessions }],
    models: [
      {
        provider,
        model,
        ...totals,
        unpriced: false,
        cachedInputTokens,
        uncachedInputTokens: totalTokens - cachedInputTokens,
        cacheCreationTokens: 0,
        outputTokens: 0,
        previousCostUsd,
        previousTotalTokens: 0,
        costDeltaPercent: deltaPercent(costUsd, previousCostUsd),
        tokensDeltaPercent: null,
      },
    ],
    antigravitySplit: {
      gemini: { ...amount, sessions, models: [model] },
      claudeGpt: { costUsd: 0, totalTokens: 0, sessions: 0, models: [] },
    },
    sessions: [
      {
        sessionId: "shared",
        title: "Session",
        provider,
        primaryModel: model,
        projectKey,
        projectLabel: "Project",
        projectId: null,
        threadId: ThreadId.make("thread-" + id),
        ...amount,
        cacheHitPercent,
        cacheSavingsUsd: 2,
        lastActivityAt: readAt,
        burningNow: false,
      },
    ],
  };
  return { environmentId: EnvironmentId.make(id), summary };
}

describe("usage analytics across environments", () => {
  it("keeps hourly bounds and dashboard filters without leaking summary-only flags or another environment's model filter", () => {
    const window = {
      sinceDay,
      untilDay,
      timeZone: "UTC",
      resolution: "hour" as const,
      sinceTime: "2026-01-01T14:00:00Z",
      untilTime: readAt,
    };
    const request = analyticsInput(
      { ...window, modelFilter: { include: [] }, provisional: true },
      new Set(["codex", "antigravity"]),
      "project",
      "53w",
    );
    expect(request).toEqual({
      ...window,
      hiddenProviders: ["antigravity", "codex"],
      projectKey: "project",
      heatmapRange: "53w",
    });
    expect(analyticsInput(window, new Set(), null, "13w")).not.toHaveProperty("projectKey");
  });

  it("recomputes rates, trends and pool totals from counts instead of averaging percentages", () => {
    const a = source("local", 6, 100, 100, 2);
    const b = source("remote", 4, 300, 0, 6);
    const merged = mergeUsageAnalytics([
      a,
      {
        ...b,
        summary: {
          ...b.summary,
          models: [
            {
              ...b.summary.models[0]!,
              uncachedInputTokens: 130,
              cacheCreationTokens: 20,
              outputTokens: 150,
            },
          ],
        },
      },
    ])!;
    expect(merged.providerSessions).toEqual([{ provider: "antigravity", sessions: 2 }]);
    expect(merged.insights).toMatchObject({
      totalCostUsd: 10,
      totalTokens: 400,
      cacheHitPercent: 25,
      cacheSavingsUsd: 4,
      sessions: 2,
      activeDays: 1,
      peakDay: { day: sinceDay, costUsd: 10 },
    });
    expect(merged.heatmapDays).toMatchObject([
      { costUsd: 10, cacheHitPercent: 25, cacheSavingsUsd: 4, sessions: 2, representative: true },
    ]);
    expect(merged.models).toMatchObject([
      {
        cachedInputTokens: 100,
        uncachedInputTokens: 130,
        cacheCreationTokens: 20,
        outputTokens: 150,
        cacheHitPercent: 40,
        previousCostUsd: 8,
        costDeltaPercent: 25,
        tokensDeltaPercent: null,
        tokenShare: 1,
        costShare: 1,
      },
    ]);
    expect(merged.projects).toMatchObject([
      {
        burningNow: true,
        cacheHitPercent: 25,
        estimatedCacheHit: true,
        providers: [{ provider: "antigravity", costUsd: 10, totalTokens: 400 }],
        antigravitySplit: { geminiCostUsd: 10, geminiTokens: 400 },
      },
    ]);
    expect(merged.antigravitySplit.gemini).toEqual({
      costUsd: 10,
      totalTokens: 400,
      sessions: 2,
      models: ["gemini"],
    });
    expect(a.summary.projects[0]?.burningNow).toBe(false);
  });

  it("ranks all providers by the selected metric and includes unpriced tokens without double-counting sessions", () => {
    const first = source("local", 6, 10, 0, 0).summary.models[0]!;
    const models = [
      first,
      { ...first, provider: "codex" as const, costUsd: 4, totalTokens: 100 },
      { ...first, model: "unknown", unpriced: true, costUsd: 0, totalTokens: 40 },
    ];
    const sessions = [
      { provider: "antigravity" as const, sessions: 1 },
      { provider: "codex" as const, sessions: 2 },
    ];
    expect(providerBreakdown(models, sessions, "cost")).toMatchObject([
      { provider: "antigravity", share: 0.6, sessions: 1, totalTokens: 50 },
      { provider: "codex", share: 0.4, sessions: 2 },
    ]);
    expect(providerBreakdown(models, sessions, "tokens")[0]).toMatchObject({
      provider: "codex",
      share: 2 / 3,
    });
    expect(rankModels(models, "tokens").at(-1)?.model).toBe("unknown");
    expect(providerBreakdown([models[2]!], sessions, "cost")[0]).toMatchObject({
      share: 0,
      unpriced: true,
    });
  });

  it("joins consecutive activity from different sources and keeps the local daily winners", () => {
    const a = source("local", 4, 100, 0, 3);
    const b = source("remote", 9, 10, 0, 6);
    const result = mergeUsageAnalytics([
      a,
      {
        ...b,
        summary: {
          ...b.summary,
          heatmapDays: [{ ...b.summary.heatmapDays[0]!, day: untilDay, topModel: "other" }],
        },
      },
    ])!;
    expect(result.insights).toMatchObject({
      currentStreakDays: 2,
      longestStreakDays: 2,
      activeDays: 2,
      peakDay: { day: untilDay },
    });
    expect(result.heatmapDays.map((day) => day.topModel)).toEqual(["gemini", "other"]);
  });

  it("uses all projects for project shares, scoped totals for models and separates provider identities", () => {
    const a = source("local", 3, 20, 5, 6);
    const b = source("remote", 9, 60, 15, 0);
    const all = [
      a.summary.projects[0]!,
      { ...b.summary.projects[0]!, unattributed: true, projectKey: "__unattributed__" },
    ];
    const result = mergeUsageAnalytics([
      { ...a, summary: { ...a.summary, activeProjectKey: "project", projects: all } },
    ])!;
    expect(result.projects.map((p) => p.costShare)).toEqual([0.25, 0.75]);
    expect(result.models[0]).toMatchObject({ costShare: 1, costDeltaPercent: -50 });
    const mixed = mergeUsageAnalytics([
      a,
      { ...b, summary: { ...b.summary, models: [{ ...b.summary.models[0]!, provider: "codex" }] } },
    ])!;
    expect(mixed.models.map((model) => model.tokenShare)).toEqual([0.25, 0.75]);
    expect(toggleProject(null, "project")).toBe("project");
    expect(toggleProject("project", "__unattributed__")).toBe("__unattributed__");
    expect(toggleProject("project", "project")).toBeNull();
  });

  it("retains the owning environment even for identical session ids and caps the combined cost ranking", () => {
    const a = source("local", 10, 200, 0, 1);
    const b = source("remote", 20, 100, 0, 1);
    const sessions = mergeUsageAnalytics([a, b])!.sessions;
    expect(sessions.map((r) => [r.sessionId, r.environmentId, r.threadId])).toEqual([
      ["shared", "remote", "thread-remote"],
      ["shared", "local", "thread-local"],
    ]);
    expect(rankUsage(sessions, "tokens")[0]?.environmentId).toBe("local");
    const many = Array.from({ length: 25 }, (_, i) => ({
      ...a.summary.sessions[0]!,
      sessionId: String(i),
      costUsd: i,
      threadId: null,
    }));
    const ranked = mergeUsageAnalytics([
      { ...a, summary: { ...a.summary, sessions: many } },
      b,
    ])!.sessions;
    expect(ranked).toHaveLength(25);
    expect(ranked.at(-1)?.costUsd).toBe(1);
    expect(ranked.find((r) => r.environmentId === b.environmentId)?.threadId).toBe("thread-remote");
  });

  it("combines partial dates for 24h peaks without including usage before the cutoff", () => {
    const a = source("local", 10, 100, 0, 0);
    const b = source("remote", 12, 200, 0, 0);
    const merged = mergeUsageAnalytics(
      [
        {
          ...a,
          summary: {
            ...a.summary,
            insights: {
              ...a.summary.insights,
              activeDays: 2,
              peakDay: { day: sinceDay, costUsd: 6, totalTokens: 75 },
            },
          },
        },
        {
          ...b,
          summary: {
            ...b.summary,
            insights: {
              ...b.summary.insights,
              activeDays: 2,
              peakDay: { day: untilDay, costUsd: 10, totalTokens: 50 },
            },
          },
        },
      ],
      true,
    )!;
    expect(merged.insights.peakDay).toEqual({ day: untilDay, costUsd: 14, totalTokens: 75 });
    expect(merged.tokenPeakDay).toEqual({ day: sinceDay, costUsd: 8, totalTokens: 225 });
  });

  it("preserves hourly peaks, handles empty selections and never divides by zero", () => {
    const a = source("local", 0, 10, 0, 0);
    const peakDay = { day: untilDay, costUsd: 0, totalTokens: 3 };
    const merged = mergeUsageAnalytics([
      { ...a, summary: { ...a.summary, insights: { ...a.summary.insights, peakDay } } },
    ])!;
    expect(merged.insights.peakDay).toEqual(peakDay);
    expect(merged.models[0]).toMatchObject({ costShare: 0, costDeltaPercent: null });
    expect(mergeUsageAnalytics([])).toBeNull();
  });
});
