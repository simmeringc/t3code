import {
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2ProviderTurnTokenUsage,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type ThreadContextSummariesInput,
  type ThreadContextSummariesResult,
  type ThreadContextSummaryEntry,
  ThreadContextSummaryError,
  type ThreadId,
  type ThreadTokenUsageSnapshot,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ProjectionStore from "./ProjectionStore.ts";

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

export function summarizeThreadContextRecords(
  records: ThreadContextSourceRecords,
): ThreadContextSummaryEntry {
  const { thread, providerThreads, providerTurns, runs, attempts } = records;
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

  const contextUsage =
    latestTurnUsage !== null
      ? toSnapshotFromTurnUsage(latestTurnUsage)
      : (activeProviderThread?.contextUsage ?? null);

  const updatedAt =
    latestTurnUsage?.updatedAt ??
    DateTime.formatIso(activeProviderThread?.updatedAt ?? thread.updatedAt);

  return {
    threadId: thread.id,
    providerInstanceId: thread.modelSelection.instanceId,
    modelSelection: thread.modelSelection,
    contextUsage,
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

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;

  const readOne = Effect.fn("ThreadContextSummaryService.readOne")(function* (threadId: ThreadId) {
    return yield* projections
      .getThreadRecords(threadId, ["providerThreads", "providerTurns", "runs", "attempts"])
      .pipe(
        Effect.map(summarizeThreadContextRecords),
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
