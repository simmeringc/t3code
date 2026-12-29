import { UsageDay, type UsageProviderKind, UsageReadError } from "@t3tools/contracts/usage";
import type { UsageAnalyticsInput, UsageAnalyticsSummary } from "@t3tools/contracts/usageAnalytics";
import { totalTokens, type UsageRecord } from "@t3tools/provider-core/server/usage";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { makeUsageDayFormatter } from "./usageAggregation.ts";
import { lookupRate, priceUsageWithCacheSavings } from "./usagePricing.ts";
import { makeAttributionReader } from "./usageProjectAttribution.ts";
import * as UsageService from "./UsageService.ts";

type Scan = UsageService.AnalyticsScan;
type Entry = Scan["records"][number];
type Attribution = Awaited<ReturnType<ReturnType<typeof makeAttributionReader>>>;
type Project = ReturnType<Attribution["projectFor"]>;

const dayMs = 86_400_000;
export function analyticsWindow(input: UsageAnalyticsInput) {
  const start = DateTime.make(input.sinceDay);
  const end = DateTime.make(input.untilDay);
  if (
    Option.isNone(start) ||
    Option.isNone(end) ||
    DateTime.formatIsoDate(start.value) !== input.sinceDay ||
    DateTime.formatIsoDate(end.value) !== input.untilDay ||
    input.sinceDay > input.untilDay ||
    Option.isNone(DateTime.zoneMakeNamed(input.timeZone))
  )
    return null;
  const length =
    (DateTime.toEpochMillis(end.value) - DateTime.toEpochMillis(start.value)) / dayMs + 1;
  const dayCount = input.heatmapRange === "53w" ? 371 : 91;
  // Calendar arithmetic uses date labels; local days need not contain 24 hours.
  if (DateTime.formatIsoDate(DateTime.subtract(end.value, { days: dayCount - 1 })).length !== 10)
    return null;
  const days = Array.from({ length: dayCount }, (_, i) =>
    UsageDay.make(DateTime.formatIsoDate(DateTime.subtract(end.value, { days: dayCount - i - 1 }))),
  );
  const toDay = makeUsageDayFormatter(input.timeZone);
  let prior = DateTime.formatIsoDate(DateTime.subtract(start.value, { days: length }));
  let hourly;
  if (input.resolution === "hour") {
    const since = DateTime.make(input.sinceTime ?? "");
    const until = DateTime.make(input.untilTime ?? "");
    if (Option.isNone(since) || Option.isNone(until)) return null;
    const from = DateTime.toEpochMillis(since.value);
    const to = DateTime.toEpochMillis(until.value);
    const duration = to - from;
    if (
      duration <= 0 ||
      duration > dayMs ||
      toDay(from)! < input.sinceDay ||
      toDay(to - 1)! > input.untilDay
    )
      return null;
    hourly = { from, to, previous: from - duration };
    prior = toDay(hourly.previous)!;
  }
  if (prior.length !== 10) return null;
  return {
    days,
    toDay,
    hourly,
    prior,
    sinceDay: UsageDay.make(prior < days[0]! ? prior : days[0]!),
  };
}

function group<K, V>(map: Map<K, V>, key: K, create: () => V): V {
  let item = map.get(key);
  if (item === undefined) {
    item = create();
    map.set(key, item);
  }
  return item;
}

function totals() {
  return { costUsd: 0, totalTokens: 0 };
}
type Totals = ReturnType<typeof totals>;
function add(sum: Totals, amount: Totals) {
  sum.costUsd += amount.costUsd;
  sum.totalTokens += amount.totalTokens;
}
function rank(a: Totals, b: Totals) {
  return b.costUsd - a.costUsd || b.totalTokens - a.totalTokens;
}
function top<K>(rows: Map<K, Totals>) {
  let best: K | null = null;
  let highest: Totals | undefined;
  for (const [key, row] of rows) {
    if (!highest || rank(row, highest) < 0) {
      best = key;
      highest = row;
    }
  }
  return best;
}
function stats() {
  return {
    ...totals(),
    cachedInputTokens: 0,
    uncachedInputTokens: 0,
    cacheCreationTokens: 0,
    inputTokens: 0,
    cacheSavingsUsd: 0,
    ids: new Set<string>(),
  };
}
type Stats = ReturnType<typeof stats>;
function count(
  sum: Stats,
  amount: Totals & { cacheSavingsUsd: number },
  record: UsageRecord,
  id: string,
) {
  add(sum, amount);
  sum.cachedInputTokens += record.totals.cachedInputTokens;
  sum.uncachedInputTokens += record.totals.uncachedInputTokens;
  sum.cacheCreationTokens += record.totals.cacheCreationTokens;
  sum.inputTokens += amount.totalTokens - record.totals.outputTokens;
  sum.cacheSavingsUsd += amount.cacheSavingsUsd;
  if (record.sessionId) sum.ids.add(id);
}
function tokenComposition(sum: Stats) {
  return {
    cachedInputTokens: sum.cachedInputTokens,
    uncachedInputTokens: sum.uncachedInputTokens,
    cacheCreationTokens: sum.cacheCreationTokens,
    outputTokens: sum.totalTokens - sum.inputTokens,
  };
}
function breakdown(sum: Stats) {
  return {
    costUsd: sum.costUsd,
    totalTokens: sum.totalTokens,
    cacheHitPercent: sum.inputTokens ? (100 * sum.cachedInputTokens) / sum.inputTokens : 0,
    sessions: sum.ids.size,
  };
}
function shares(sum: Totals, all: Totals) {
  return {
    costShare: all.costUsd ? sum.costUsd / all.costUsd : 0,
    tokenShare: all.totalTokens ? sum.totalTokens / all.totalTokens : 0,
  };
}
function delta(value: number, previous: number) {
  return previous ? (100 * (value - previous)) / previous : null;
}
function pool() {
  return { ...totals(), ids: new Set<string>(), models: new Set<string>() };
}
function poolSummary(value: ReturnType<typeof pool>) {
  return {
    costUsd: value.costUsd,
    totalTokens: value.totalTokens,
    sessions: value.ids.size,
    models: [...value.models].sort(),
  };
}
function calendarDay() {
  return {
    ...stats(),
    projects: new Map<string, Totals>(),
    models: new Map<string, Totals>(),
    providers: new Map<UsageProviderKind, Totals>(),
  };
}
function projectStats(project: Project) {
  return {
    project,
    ...stats(),
    burningNow: false,
    providers: new Map<UsageProviderKind, Totals>(),
    gemini: totals(),
    claudeGpt: totals(),
  };
}
function sessionStats(entry: Entry) {
  return { ...stats(), entry, models: new Map<string, Totals>() };
}
function resolveAlias(scan: Scan, record: UsageRecord) {
  const alias = scan.modelAliases.get(record.model);
  if (alias === undefined) return record;
  const { rateModel: _rateModel, ...original } = record;
  const rateModel =
    lookupRate(scan.rates, alias) === null
      ? scan.providerRateModels.get(record.provider)?.(alias)
      : undefined;
  return { ...original, model: alias, ...(rateModel === undefined ? {} : { rateModel }) };
}

export function summarize(
  input: UsageAnalyticsInput,
  window: NonNullable<ReturnType<typeof analyticsWindow>>,
  scan: Scan,
  attribution: Attribution,
  now: number,
): UsageAnalyticsSummary {
  const all = totals();
  const selected = stats();
  const calendar = new Map(window.days.map((day) => [day, calendarDay()] as const));
  const projects = new Map<string, ReturnType<typeof projectStats>>();
  const labels = new Map<string, string>();
  const models = new Map<
    string,
    Stats & { provider: UsageProviderKind; model: string; unpriced: boolean }
  >();
  const previous = new Map<string, Totals>();
  const sessions = new Map<string, ReturnType<typeof sessionStats>>();
  const active = new Map<UsageDay, Totals>();
  const split = { gemini: pool(), claudeGpt: pool() };
  const providerSessions = new Map<UsageProviderKind, number>();
  const recent = (ms: number) => ms <= now && ms >= now - 600_000;

  const hidden = new Set(input.hiddenProviders);
  for (const entry of scan.records) {
    if (hidden.has(entry.record.provider)) continue;
    const record = resolveAlias(scan, entry.record);
    const { provider, timestampMs, model, sessionId } = record;
    const day = window.toDay(timestampMs) as UsageDay | null;
    if (!day) continue;
    const { hourly } = window;
    const current = hourly
      ? timestampMs >= hourly.from && timestampMs < hourly.to
      : day >= input.sinceDay && day <= input.untilDay;
    const prior = hourly
      ? timestampMs >= hourly.previous && timestampMs < hourly.from
      : day >= window.prior && day < input.sinceDay;
    const heat = calendar.get(day);
    if (!current && !prior && !heat) continue;
    const project = attribution.projectFor(entry);
    const { projectKey } = project;
    const id = provider + "\0" + sessionId;
    const modelKey = provider + "\0" + model;
    const { costUsd, cacheSavingsUsd, costSource } = priceUsageWithCacheSavings(
      scan.rates,
      record,
      scan.priceOverrides,
    );
    const amount = {
      costUsd,
      cacheSavingsUsd: cacheSavingsUsd ?? 0,
      totalTokens: totalTokens(record.totals),
    };
    const family =
      /claude|gpt/i.test(model) || /claude|gpt/i.test(entry.record.model) ? "claudeGpt" : "gemini";
    if (current) {
      const row = group(projects, projectKey, () => projectStats(project));
      count(row, amount, record, id);
      add(all, amount);
      add(group(row.providers, provider, totals), amount);
      if (provider === "antigravity") add(row[family], amount);
      row.burningNow ||=
        recent(timestampMs) ||
        (project.projectId !== null && attribution.working.has(project.projectId));
    }
    if (input.projectKey && projectKey !== input.projectKey) continue;
    if (prior) add(group(previous, modelKey, totals), amount);
    if (heat) {
      labels.set(projectKey, project.label);
      count(heat, amount, record, id);
      add(group(heat.projects, projectKey, totals), amount);
      add(group(heat.models, model, totals), amount);
      add(group(heat.providers, provider, totals), amount);
    }
    if (!current) continue;
    count(selected, amount, record, id);
    add(group(active, day, totals), amount);
    const modelStats = group(models, modelKey, () => ({
      ...stats(),
      provider,
      model,
      unpriced: true,
    }));
    modelStats.unpriced &&= costSource === "unpriced";
    count(modelStats, amount, record, id);
    if (provider === "antigravity") {
      const part = split[family];
      add(part, amount);
      part.models.add(model);
      if (sessionId) part.ids.add(id);
    }
    if (sessionId) {
      const session = group(sessions, id, () => {
        providerSessions.set(provider, (providerSessions.get(provider) ?? 0) + 1);
        return sessionStats(entry);
      });
      count(session, amount, record, id);
      add(group(session.models, model, totals), amount);
      if (timestampMs > session.entry.record.timestampMs) session.entry = entry;
    }
  }

  let streak = 0;
  let longestStreakDays = 0;
  const heatmapDays = Array.from(calendar, ([day, row]) => {
    if (row.projects.size > 0) streak++;
    else if (day !== input.untilDay) streak = 0;
    longestStreakDays = Math.max(longestStreakDays, streak);
    const topProjectKey = top(row.projects);
    return {
      day,
      ...breakdown(row),
      cachedInputTokens: row.cachedInputTokens,
      inputTokens: row.inputTokens,
      cacheSavingsUsd: row.cacheSavingsUsd,
      topProjectKey,
      topProjectLabel: topProjectKey ? (labels.get(topProjectKey) ?? null) : null,
      topModel: top(row.models),
      topProvider: top(row.providers),
    };
  });
  const peak = top(active);
  return {
    readAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
    sinceDay: input.sinceDay,
    untilDay: input.untilDay,
    timeZone: input.timeZone,
    activeProjectKey: input.projectKey ?? null,
    insights: {
      totalCostUsd: selected.costUsd,
      totalTokens: selected.totalTokens,
      ...tokenComposition(selected),
      cacheSavingsUsd: selected.cacheSavingsUsd,
      cacheHitPercent: breakdown(selected).cacheHitPercent,
      peakDay: peak ? { day: peak, ...active.get(peak)! } : null,
      activeDays: active.size,
      currentStreakDays: streak,
      longestStreakDays,
      sessions: selected.ids.size,
    },
    heatmapDays,
    projects: [...projects.values()].sort(rank).map((row) => ({
      ...row.project,
      ...breakdown(row),
      ...shares(row, all),
      burningNow: row.burningNow,
      cacheSavingsUsd: row.cacheSavingsUsd,
      providers: Array.from(row.providers, ([provider, usage]) => ({ provider, ...usage })).sort(
        rank,
      ),
      antigravitySplit: {
        geminiCostUsd: row.gemini.costUsd,
        geminiTokens: row.gemini.totalTokens,
        claudeGptCostUsd: row.claudeGpt.costUsd,
        claudeGptTokens: row.claudeGpt.totalTokens,
      },
    })),
    providerSessions: Array.from(providerSessions, ([provider, sessions]) => ({
      provider,
      sessions,
    })),
    models: Array.from(models, ([key, row]) => {
      const prev = previous.get(key) ?? totals();
      return {
        provider: row.provider,
        model: row.model,
        unpriced: row.unpriced,
        ...tokenComposition(row),
        ...breakdown(row),
        ...shares(row, selected),
        previousCostUsd: prev.costUsd,
        previousTotalTokens: prev.totalTokens,
        costDeltaPercent: delta(row.costUsd, prev.costUsd),
        tokensDeltaPercent: delta(row.totalTokens, prev.totalTokens),
      };
    }).sort(rank),
    antigravitySplit: {
      gemini: poolSummary(split.gemini),
      claudeGpt: poolSummary(split.claudeGpt),
    },
    sessions: [...sessions.values()]
      .sort(rank)
      .slice(0, 25)
      .map((row) => {
        const { sessionId, provider, timestampMs, model } = row.entry.record;
        const project = attribution.projectFor(row.entry);
        const match = attribution.sessionFor(row.entry);
        return {
          sessionId,
          provider,
          threadId: match.threadId,
          title: match.title,
          primaryModel: top(row.models) ?? model,
          projectKey: project.projectKey,
          projectLabel: project.label,
          projectId: project.projectId,
          costUsd: row.costUsd,
          totalTokens: row.totalTokens,
          cacheSavingsUsd: row.cacheSavingsUsd,
          cacheHitPercent: breakdown(row).cacheHitPercent,
          lastActivityAt: DateTime.formatIso(DateTime.makeUnsafe(timestampMs)),
          burningNow: recent(timestampMs) || match.working,
        };
      }),
  };
}

export class UsageAnalyticsService extends Context.Service<
  UsageAnalyticsService,
  {
    readonly getSummary: (
      input: UsageAnalyticsInput,
    ) => Effect.Effect<UsageAnalyticsSummary, UsageReadError>;
  }
>()("t3/usage/UsageAnalyticsService") {}

const make = Effect.gen(function* () {
  const usage = yield* UsageService.UsageService;
  const projects = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);
  const projections = yield* Effect.serviceOption(ProjectionStore.ProjectionStoreV2);
  const attribute = makeAttributionReader();
  const getSummary = Effect.fn("UsageAnalyticsService.getSummary")(function* (
    input: UsageAnalyticsInput,
  ) {
    const window = analyticsWindow(input);
    if (!window)
      return yield* new UsageReadError({
        reason: "invalidWindow",
        detail: "Invalid analytics dates, time zone or hourly bounds",
      });
    const scan = yield* usage.readRecordsForAnalytics({
      sinceDay: window.sinceDay,
      untilDay: input.untilDay,
      timeZone: input.timeZone,
      modelFilter: input.modelFilter,
    });
    const roots = Option.isSome(projects)
      ? yield* projects.value.listShells().pipe(Effect.orElseSucceed(() => []))
      : [];
    const shells = Option.isSome(projections)
      ? yield* projections.value.getShellSnapshot({ location: "active" }).pipe(
          Effect.map((value) => value.threads),
          Effect.orElseSucceed(() => []),
        )
      : [];
    const threads = shells.map((thread) => ({
      id: thread.id,
      projectId: thread.projectId,
      worktreePath: thread.worktreePath,
      title: thread.title,
      provider: scan.instanceProviders.get(thread.providerInstanceId),
      updatedAtMs: DateTime.toEpochMillis(thread.updatedAt),
      createdAtMs: DateTime.toEpochMillis(thread.createdAt),
      working: ["preparing", "starting", "running"].includes(
        thread.activityRunStatus ?? thread.status,
      ),
    }));
    const attribution = yield* Effect.tryPromise({
      try: () => attribute(scan.records, roots, threads),
      catch: (cause) =>
        new UsageReadError({
          reason: "scanFailed",
          detail: "Failed to attribute usage records",
          cause,
        }),
    });
    return summarize(input, window, scan, attribution, yield* Clock.currentTimeMillis);
  });
  return UsageAnalyticsService.of({ getSummary });
});

export const layer = Layer.effect(UsageAnalyticsService, make);
