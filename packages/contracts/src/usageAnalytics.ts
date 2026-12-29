import * as Schema from "effect/Schema";
import { ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { UsageDay, UsageModelFilter, UsageProviderKind, UsageResolution } from "./usage.ts";

export const UsageAnalyticsInput = Schema.Struct({
  sinceDay: UsageDay,
  untilDay: UsageDay,
  timeZone: TrimmedNonEmptyString,
  resolution: Schema.optional(UsageResolution),
  sinceTime: Schema.optional(TrimmedNonEmptyString),
  untilTime: Schema.optional(TrimmedNonEmptyString),
  modelFilter: Schema.optional(UsageModelFilter),
  hiddenProviders: Schema.optional(Schema.Array(UsageProviderKind)),
  projectKey: Schema.optional(TrimmedNonEmptyString),
  heatmapRange: Schema.optional(Schema.Literals(["13w", "53w"])),
});
export type UsageAnalyticsInput = typeof UsageAnalyticsInput.Type;

const totals = { costUsd: Schema.Number, totalTokens: Schema.Number };
const tokenComposition = {
  cachedInputTokens: Schema.Number,
  uncachedInputTokens: Schema.Number,
  cacheCreationTokens: Schema.Number,
  outputTokens: Schema.Number,
};
const breakdown = {
  ...totals,
  sessions: Schema.Number,
  cacheHitPercent: Schema.Number,
};
const shares = { costShare: Schema.Number, tokenShare: Schema.Number };
const pool = Schema.Struct({
  ...totals,
  sessions: Schema.Number,
  models: Schema.Array(Schema.String),
});

export const UsageAnalyticsSummary = Schema.Struct({
  readAt: Schema.String,
  timeZone: TrimmedNonEmptyString,
  sinceDay: UsageDay,
  untilDay: UsageDay,
  activeProjectKey: Schema.NullOr(Schema.String),
  insights: Schema.Struct({
    totalCostUsd: Schema.Number,
    totalTokens: Schema.Number,
    ...tokenComposition,
    cacheHitPercent: Schema.Number,
    cacheSavingsUsd: Schema.Number,
    peakDay: Schema.NullOr(Schema.Struct({ day: UsageDay, ...totals })),
    currentStreakDays: Schema.Number,
    longestStreakDays: Schema.Number,
    activeDays: Schema.Number,
    sessions: Schema.Number,
  }),
  heatmapDays: Schema.Array(
    Schema.Struct({
      day: UsageDay,
      ...breakdown,
      cachedInputTokens: Schema.Number,
      inputTokens: Schema.Number,
      cacheSavingsUsd: Schema.Number,
      topProjectKey: Schema.NullOr(Schema.String),
      topProjectLabel: Schema.NullOr(Schema.String),
      topModel: Schema.NullOr(Schema.String),
      topProvider: Schema.NullOr(UsageProviderKind),
    }),
  ),
  projects: Schema.Array(
    Schema.Struct({
      projectKey: Schema.String,
      label: Schema.String,
      projectId: Schema.NullOr(ProjectId),
      workspaceRoot: Schema.NullOr(Schema.String),
      unattributed: Schema.Boolean,
      burningNow: Schema.Boolean,
      ...breakdown,
      ...shares,
      cacheSavingsUsd: Schema.Number,
      providers: Schema.Array(Schema.Struct({ provider: UsageProviderKind, ...totals })),
      antigravitySplit: Schema.Struct({
        geminiCostUsd: Schema.Number,
        geminiTokens: Schema.Number,
        claudeGptCostUsd: Schema.Number,
        claudeGptTokens: Schema.Number,
      }),
    }),
  ),
  providerSessions: Schema.Array(
    Schema.Struct({ provider: UsageProviderKind, sessions: Schema.Number }),
  ),
  models: Schema.Array(
    Schema.Struct({
      provider: UsageProviderKind,
      model: Schema.String,
      unpriced: Schema.Boolean,
      ...tokenComposition,
      ...breakdown,
      ...shares,
      previousCostUsd: Schema.Number,
      previousTotalTokens: Schema.Number,
      costDeltaPercent: Schema.NullOr(Schema.Number),
      tokensDeltaPercent: Schema.NullOr(Schema.Number),
    }),
  ),
  antigravitySplit: Schema.Struct({ gemini: pool, claudeGpt: pool }),
  sessions: Schema.Array(
    Schema.Struct({
      sessionId: Schema.String,
      title: Schema.String,
      provider: UsageProviderKind,
      primaryModel: Schema.String,
      projectKey: Schema.String,
      projectLabel: Schema.String,
      projectId: Schema.NullOr(ProjectId),
      threadId: Schema.NullOr(ThreadId),
      ...totals,
      cacheHitPercent: Schema.Number,
      cacheSavingsUsd: Schema.Number,
      lastActivityAt: Schema.String,
      burningNow: Schema.Boolean,
    }),
  ),
});
export type UsageAnalyticsSummary = typeof UsageAnalyticsSummary.Type;
