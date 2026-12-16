import * as Schema from "effect/Schema";
import { IsoDateTime, MessageId, RunId, ThreadId } from "./baseSchemas.ts";

export const RecapTarget = Schema.Struct({ threadId: ThreadId, runId: RunId });
export type RecapTarget = typeof RecapTarget.Type;

export const RecapGetInput = Schema.Struct({
  targets: Schema.Array(RecapTarget).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
});
export type RecapGetInput = typeof RecapGetInput.Type;

export const RecapRefreshInput = Schema.Struct({
  ...RecapTarget.fields,
  force: Schema.optionalKey(Schema.Boolean),
});
export type RecapRefreshInput = typeof RecapRefreshInput.Type;

export const ThreadRecapSource = Schema.Literals(["ai", "excerpt", "empty"]);
export type ThreadRecapSource = typeof ThreadRecapSource.Type;

export const ThreadRecapGenerationState = Schema.Literals([
  "ready",
  "not_requested",
  "unsupported",
  "failed",
  "stale_run",
]);
export type ThreadRecapGenerationState = typeof ThreadRecapGenerationState.Type;

const bounded = (limit: number) => Schema.String.check(Schema.isMaxLength(limit));
export const ThreadRecapEntry = Schema.Struct({
  ...RecapTarget.fields,
  messageId: Schema.NullOr(MessageId),
  messageUpdatedAt: Schema.NullOr(IsoDateTime),
  source: ThreadRecapSource,
  generationState: ThreadRecapGenerationState,
  excerpt: bounded(280),
  headline: Schema.NullOr(bounded(110)),
  highlights: Schema.Array(bounded(90)).check(Schema.isMaxLength(3)),
  askSummary: Schema.NullOr(bounded(160)),
  needsDecision: Schema.Boolean,
  errorDetail: Schema.optionalKey(bounded(160)),
});
export type ThreadRecapEntry = typeof ThreadRecapEntry.Type;

export const RecapGetResult = Schema.Struct({
  entries: Schema.Array(ThreadRecapEntry).check(Schema.isMaxLength(50)),
});
export type RecapGetResult = typeof RecapGetResult.Type;

export const RecapRefreshResult = Schema.Struct({ entry: ThreadRecapEntry });
export type RecapRefreshResult = typeof RecapRefreshResult.Type;

export class RecapError extends Schema.TaggedError<RecapError>()("RecapError", {
  operation: Schema.Literals(["get", "refresh"]),
}) {
  override get message() {
    return this.operation === "get" ? "Could not read recaps." : "Could not refresh the recap.";
  }
}
