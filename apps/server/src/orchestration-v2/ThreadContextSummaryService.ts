import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2ProviderTurnTokenUsage,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
} from "@t3tools/contracts/orchestrationV2";
import type { ThreadTokenUsageSnapshot } from "@t3tools/contracts/providerRuntime";
import {
  type ThreadContextSummariesInput,
  type ThreadContextSummariesResult,
  type ThreadContextSummaryEntry,
  ThreadContextSummaryError,
} from "@t3tools/contracts/threadContext";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as ProjectionStore from "./ProjectionStore.ts";

export interface ThreadCompactionRow {
  readonly running?: boolean | undefined;
  readonly providerThreadId: string | null;
  readonly beforeTokenCount: number | null;
  readonly afterTokenCount: number | null;
  readonly updatedAt: string;
}

export interface ThreadContextSourceRecords {
  readonly thread: Pick<
    OrchestrationV2AppThread,
    "id" | "activeProviderThreadId" | "modelSelection" | "updatedAt"
  >;
  readonly providerThreads: ReadonlyArray<
    Pick<OrchestrationV2ProviderThread, "id" | "contextUsage" | "updatedAt">
  >;
  readonly providerTurns: ReadonlyArray<
    Pick<OrchestrationV2ProviderTurn, "providerThreadId" | "runAttemptId" | "tokenUsage">
  >;
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "status">>;
  readonly attempts: ReadonlyArray<Pick<OrchestrationV2RunAttempt, "id" | "runId">>;
  readonly compactions?: ReadonlyArray<ThreadCompactionRow> | undefined;
}

function toSnapshotFromTurnUsage(
  usage: OrchestrationV2ProviderTurnTokenUsage,
): ThreadTokenUsageSnapshot {
  return {
    usedTokens: Math.max(0, Math.round(usage.usedTokens)),
    ...(usage.maxTokens != null && usage.maxTokens > 0
      ? { maxTokens: Math.round(usage.maxTokens) }
      : {}),
    ...(usage.inputTokens != null
      ? { inputTokens: Math.max(0, Math.round(usage.inputTokens)) }
      : {}),
    ...(usage.cachedInputTokens != null
      ? { cachedInputTokens: Math.max(0, Math.round(usage.cachedInputTokens)) }
      : {}),
    ...(usage.outputTokens != null
      ? { outputTokens: Math.max(0, Math.round(usage.outputTokens)) }
      : {}),
    ...(usage.reasoningOutputTokens != null
      ? { reasoningOutputTokens: Math.max(0, Math.round(usage.reasoningOutputTokens)) }
      : {}),
    ...(usage.autoCompactThreshold != null && usage.autoCompactThreshold > 0
      ? { autoCompactThreshold: Math.round(usage.autoCompactThreshold) }
      : {}),
  };
}

function asNonNegativeInt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : null;
}

export function summarizeThreadContextRecords(
  records: ThreadContextSourceRecords,
): ThreadContextSummaryEntry {
  const { thread, providerThreads, providerTurns, runs, attempts, compactions = [] } = records;
  const activeProviderThread =
    (thread.activeProviderThreadId !== null
      ? providerThreads.find((candidate) => candidate.id === thread.activeProviderThreadId)
      : undefined) ??
    providerThreads.reduce<
      Pick<OrchestrationV2ProviderThread, "id" | "contextUsage" | "updatedAt"> | undefined
    >(
      (latest, candidate) =>
        latest === undefined ||
        DateTime.toEpochMillis(candidate.updatedAt) >= DateTime.toEpochMillis(latest.updatedAt)
          ? candidate
          : latest,
      undefined,
    );

  const rolledBackRuns = new Set(
    runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
  );
  const discardedAttempts =
    rolledBackRuns.size === 0
      ? null
      : new Set(
          attempts
            .filter((attempt) => rolledBackRuns.has(attempt.runId))
            .map((attempt) => attempt.id),
        );

  let latestTurnUsage: OrchestrationV2ProviderTurnTokenUsage | null = null;
  for (const turn of providerTurns) {
    if (turn.tokenUsage === undefined) continue;
    if (
      discardedAttempts !== null &&
      turn.runAttemptId !== null &&
      discardedAttempts.has(turn.runAttemptId)
    ) {
      continue;
    }
    if (activeProviderThread !== undefined && turn.providerThreadId !== activeProviderThread.id) {
      continue;
    }
    if (
      latestTurnUsage === null ||
      Date.parse(turn.tokenUsage.updatedAt) >= Date.parse(latestTurnUsage.updatedAt)
    ) {
      latestTurnUsage = turn.tokenUsage;
    }
  }

  let compactionCount = 0;
  let compacting = false;
  let latestCompactionBeforeTokens: number | null = null;
  let latestCompactionAfterTokens: number | null = null;
  let latestCompactionAt: string | null = null;
  for (const compaction of compactions) {
    if (
      activeProviderThread !== undefined &&
      compaction.providerThreadId !== null &&
      compaction.providerThreadId !== activeProviderThread.id
    ) {
      continue;
    }
    compacting = compaction.running === true;
    if (compacting) continue;
    compactionCount += 1;
    latestCompactionBeforeTokens = asNonNegativeInt(compaction.beforeTokenCount);
    latestCompactionAfterTokens = asNonNegativeInt(compaction.afterTokenCount);
    latestCompactionAt = compaction.updatedAt;
  }

  let contextUsage =
    latestTurnUsage !== null
      ? toSnapshotFromTurnUsage(latestTurnUsage)
      : (activeProviderThread?.contextUsage ?? null);

  let updatedAt =
    latestTurnUsage?.updatedAt ??
    DateTime.formatIso(activeProviderThread?.updatedAt ?? thread.updatedAt);

  if (
    latestCompactionAt !== null &&
    latestCompactionAfterTokens !== null &&
    (contextUsage === null || Date.parse(latestCompactionAt) > Date.parse(updatedAt))
  ) {
    const maxTokens = contextUsage?.maxTokens;
    const autoCompactThreshold = contextUsage?.autoCompactThreshold;
    contextUsage = {
      usedTokens: latestCompactionAfterTokens,
      ...(maxTokens !== undefined && maxTokens > 0 ? { maxTokens } : {}),
      ...(autoCompactThreshold !== undefined && autoCompactThreshold > 0
        ? { autoCompactThreshold }
        : {}),
      ...(latestCompactionBeforeTokens !== null
        ? { totalProcessedTokens: latestCompactionBeforeTokens }
        : {}),
      compactsAutomatically: true,
    };
    updatedAt = latestCompactionAt;
  }

  return {
    threadId: thread.id,
    providerInstanceId: thread.modelSelection.instanceId,
    modelSelection: thread.modelSelection,
    contextUsage,
    compactionCount,
    compacting,
    latestCompactionBeforeTokens,
    latestCompactionAfterTokens,
    updatedAt,
  };
}

export class ThreadContextSummaryService extends Context.Service<
  ThreadContextSummaryService,
  {
    readonly getSummaries: (
      input: ThreadContextSummariesInput,
    ) => Effect.Effect<ThreadContextSummariesResult, ThreadContextSummaryError>;
  }
>()("t3/orchestration-v2/ThreadContextSummaryService") {}

interface RawCompactionQueryRow {
  readonly status: string;
  readonly provider_thread_id: string | null;
  readonly updated_at: string;
  readonly before_token_count: number | null;
  readonly after_token_count: number | null;
  readonly completed_at: string | null;
}

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const sqlOption = yield* Effect.serviceOption(SqlClient.SqlClient);

  const readCompactions = Effect.fn("ThreadContextSummaryService.readCompactions")(function* (
    threadId: ThreadId,
  ): Effect.fn.Return<ReadonlyArray<ThreadCompactionRow>, never> {
    if (Option.isNone(sqlOption)) return [];
    const sql = sqlOption.value;
    return yield* sql<RawCompactionQueryRow>`
      SELECT
        status,
        provider_thread_id,
        updated_at,
        json_extract(payload_json, '$.beforeTokenCount') AS before_token_count,
        json_extract(payload_json, '$.afterTokenCount') AS after_token_count,
        json_extract(payload_json, '$.completedAt') AS completed_at
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${threadId}
        AND type = 'compaction'
        AND status IN ('completed', 'running')
      ORDER BY ordinal ASC
    `.pipe(
      Effect.map((rows) =>
        rows.map((row) => ({
          running: row.status === "running",
          providerThreadId: row.provider_thread_id,
          beforeTokenCount: asNonNegativeInt(row.before_token_count),
          afterTokenCount: asNonNegativeInt(row.after_token_count),
          updatedAt:
            typeof row.completed_at === "string" && row.completed_at.length > 0
              ? row.completed_at
              : row.updated_at,
        })),
      ),
      Effect.orElseSucceed(() => [] as ReadonlyArray<ThreadCompactionRow>),
    );
  });

  const readOne = Effect.fn("ThreadContextSummaryService.readOne")(function* (threadId: ThreadId) {
    return yield* projections
      .getThreadRecords(threadId, ["providerThreads", "providerTurns", "runs", "attempts"])
      .pipe(
        Effect.zipWith(readCompactions(threadId), (records, compactions) =>
          summarizeThreadContextRecords({ ...records, compactions }),
        ),
        Effect.catchTags({
          ProjectionStoreThreadNotFoundError: () => Effect.succeed(null),
        }),
        Effect.mapError(
          (cause) =>
            new ThreadContextSummaryError({
              detail: `Failed to read thread context summary for ${threadId}: ${String(cause)}`,
            }),
        ),
      );
  });

  const getSummaries: ThreadContextSummaryService["Service"]["getSummaries"] = Effect.fn(
    "ThreadContextSummaryService.getSummaries",
  )(function* (input) {
    const uniqueIds = Array.from(new Set(input.threadIds));
    const entries = yield* Effect.forEach(uniqueIds, readOne, { concurrency: 6 });
    return {
      entries: entries.filter((entry): entry is ThreadContextSummaryEntry => entry !== null),
    };
  });

  return ThreadContextSummaryService.of({ getSummaries });
});

export const layer = Layer.effect(ThreadContextSummaryService, make);
