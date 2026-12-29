import * as Schema from "effect/Schema";
import { IsoDateTime, NonNegativeInt, ThreadId } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { ThreadTokenUsageSnapshot } from "./providerRuntime.ts";

export const THREAD_CONTEXT_SUMMARY_MAX_IDS = 32;

export const ThreadContextSummariesInput = Schema.Struct({
  threadIds: Schema.Array(ThreadId).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(THREAD_CONTEXT_SUMMARY_MAX_IDS),
  ),
});
export type ThreadContextSummariesInput = typeof ThreadContextSummariesInput.Type;

export const ThreadContextSummaryEntry = Schema.Struct({
  threadId: ThreadId,
  providerInstanceId: ProviderInstanceId,
  modelSelection: ModelSelection,
  contextUsage: Schema.NullOr(ThreadTokenUsageSnapshot),
  compactionCount: Schema.optional(NonNegativeInt),
  compacting: Schema.optional(Schema.Boolean),
  latestCompactionBeforeTokens: Schema.optional(Schema.NullOr(NonNegativeInt)),
  latestCompactionAfterTokens: Schema.optional(Schema.NullOr(NonNegativeInt)),
  updatedAt: IsoDateTime,
});
export type ThreadContextSummaryEntry = typeof ThreadContextSummaryEntry.Type;

export const ThreadContextSummariesResult = Schema.Struct({
  entries: Schema.Array(ThreadContextSummaryEntry).check(
    Schema.isMaxLength(THREAD_CONTEXT_SUMMARY_MAX_IDS),
  ),
});
export type ThreadContextSummariesResult = typeof ThreadContextSummariesResult.Type;

export class ThreadContextSummaryError extends Schema.TaggedError<ThreadContextSummaryError>()(
  "ThreadContextSummaryError",
  {
    detail: Schema.String,
  },
) {
  override get message() {
    return this.detail;
  }
}
