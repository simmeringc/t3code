import { ProviderThreadId, RunAttemptId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import {
  summarizeThreadContextRecords,
  type ThreadContextSourceRecords,
} from "./ThreadContextSummaryService.ts";

const THREAD_ID = ThreadId.make("child-thread-1");
const PROVIDER_INSTANCE = ProviderInstanceId.make("codex");
const PROVIDER_THREAD_OLD = ProviderThreadId.make("pt-old");
const PROVIDER_THREAD_NEW = ProviderThreadId.make("pt-new");
const RUN_KEPT = RunId.make("run-kept");
const RUN_ROLLED_BACK = RunId.make("run-rolled-back");
const ATTEMPT_KEPT = RunAttemptId.make("attempt-kept");
const ATTEMPT_ROLLED_BACK = RunAttemptId.make("attempt-rolled-back");

describe("summarizeThreadContextRecords", () => {
  it("picks the newest non-rolled-back turn token usage on the active provider thread", () => {
    const records: ThreadContextSourceRecords = {
      thread: {
        id: THREAD_ID,
        activeProviderThreadId: PROVIDER_THREAD_NEW,
        modelSelection: {
          instanceId: PROVIDER_INSTANCE,
          model: "gpt-6.3-astra",
        },
        updatedAt: DateTime.makeUnsafe("2026-12-17T10:00:00.000Z"),
      },
      providerThreads: [
        {
          id: PROVIDER_THREAD_OLD,
          contextUsage: { usedTokens: 90_000, maxTokens: 200_000 },
          updatedAt: DateTime.makeUnsafe("2026-12-17T09:50:00.000Z"),
        },
        {
          id: PROVIDER_THREAD_NEW,
          contextUsage: { usedTokens: 12_000, maxTokens: 400_000 },
          updatedAt: DateTime.makeUnsafe("2026-12-17T09:55:00.000Z"),
        },
      ],
      providerTurns: [
        {
          providerThreadId: PROVIDER_THREAD_OLD,
          runAttemptId: ATTEMPT_KEPT,
          tokenUsage: {
            usedTokens: 95_000,
            maxTokens: 200_000,
            updatedAt: "2026-12-17T09:59:00.000Z",
          },
        },
        {
          providerThreadId: PROVIDER_THREAD_NEW,
          runAttemptId: ATTEMPT_KEPT,
          tokenUsage: {
            usedTokens: 42_500,
            maxTokens: 400_000,
            inputTokens: 30_000,
            cachedInputTokens: 10_000,
            outputTokens: 2_500,
            autoCompactThreshold: 320_000,
            updatedAt: "2026-12-17T09:57:00.000Z",
          },
        },
        {
          providerThreadId: PROVIDER_THREAD_NEW,
          runAttemptId: ATTEMPT_ROLLED_BACK,
          tokenUsage: {
            usedTokens: 180_000,
            maxTokens: 400_000,
            updatedAt: "2026-12-17T09:58:00.000Z",
          },
        },
      ],
      runs: [
        { id: RUN_KEPT, status: "completed" },
        { id: RUN_ROLLED_BACK, status: "rolled_back" },
      ],
      attempts: [
        { id: ATTEMPT_KEPT, runId: RUN_KEPT },
        { id: ATTEMPT_ROLLED_BACK, runId: RUN_ROLLED_BACK },
      ],
    };

    const summary = summarizeThreadContextRecords(records);
    expect(summary.threadId).toBe(THREAD_ID);
    expect(summary.providerInstanceId).toBe(PROVIDER_INSTANCE);
    expect(summary.contextUsage).toEqual({
      usedTokens: 42_500,
      maxTokens: 400_000,
      inputTokens: 30_000,
      cachedInputTokens: 10_000,
      outputTokens: 2_500,
      autoCompactThreshold: 320_000,
    });
    expect(summary.updatedAt).toBe("2026-12-17T09:57:00.000Z");
  });

  it("falls back to active providerThread contextUsage when turns have no tokenUsage", () => {
    const records: ThreadContextSourceRecords = {
      thread: {
        id: THREAD_ID,
        activeProviderThreadId: PROVIDER_THREAD_NEW,
        modelSelection: {
          instanceId: PROVIDER_INSTANCE,
          model: "gpt-6.3-astra",
        },
        updatedAt: DateTime.makeUnsafe("2026-12-17T10:00:00.000Z"),
      },
      providerThreads: [
        {
          id: PROVIDER_THREAD_NEW,
          contextUsage: { usedTokens: 18_000, maxTokens: 400_000 },
          updatedAt: DateTime.makeUnsafe("2026-12-17T09:55:00.000Z"),
        },
      ],
      providerTurns: [],
      runs: [],
      attempts: [],
    };

    const summary = summarizeThreadContextRecords(records);
    expect(summary.contextUsage).toEqual({ usedTokens: 18_000, maxTokens: 400_000 });
    expect(summary.updatedAt).toBe("2026-12-17T09:55:00.000Z");
  });

  it("counts active provider thread compactions and reflects post-compaction token usage", () => {
    const records: ThreadContextSourceRecords = {
      thread: {
        id: THREAD_ID,
        activeProviderThreadId: PROVIDER_THREAD_NEW,
        modelSelection: {
          instanceId: PROVIDER_INSTANCE,
          model: "gpt-6.3-astra",
        },
        updatedAt: DateTime.makeUnsafe("2026-12-17T10:00:00.000Z"),
      },
      providerThreads: [
        {
          id: PROVIDER_THREAD_NEW,
          contextUsage: { usedTokens: 320_000, maxTokens: 400_000 },
          updatedAt: DateTime.makeUnsafe("2026-12-17T09:50:00.000Z"),
        },
      ],
      providerTurns: [],
      runs: [],
      attempts: [],
      compactions: [
        {
          providerThreadId: PROVIDER_THREAD_OLD,
          beforeTokenCount: 200_000,
          afterTokenCount: 30_000,
          updatedAt: "2026-12-17T09:40:00.000Z",
        },
        {
          providerThreadId: PROVIDER_THREAD_NEW,
          beforeTokenCount: 320_000,
          afterTokenCount: 48_000,
          updatedAt: "2026-12-17T09:59:00.000Z",
        },
      ],
    };

    const summary = summarizeThreadContextRecords(records);
    const compactingAgain = summarizeThreadContextRecords({
      ...records,
      compactions: [
        ...(records.compactions ?? []),
        {
          running: true,
          providerThreadId: PROVIDER_THREAD_NEW,
          beforeTokenCount: null,
          afterTokenCount: null,
          updatedAt: "2026-12-17T09:59:30.000Z",
        },
      ],
    });
    expect(compactingAgain).toEqual({ ...summary, compacting: true });
    expect(summary.compacting).toBe(false);
    expect(summary.compactionCount).toBe(1);
    expect(summary.latestCompactionBeforeTokens).toBe(320_000);
    expect(summary.latestCompactionAfterTokens).toBe(48_000);
    expect(summary.contextUsage?.usedTokens).toBe(48_000);
    expect(summary.contextUsage?.maxTokens).toBe(400_000);
  });
});
