import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
import { RecapGetInput, RecapRefreshInput, ThreadRecapEntry } from "./recap.ts";

const validRefresh = Schema.is(RecapRefreshInput);
const target = { threadId: "thread", runId: "run" };

it("bounds recap requests and validates the refresh flag", () => {
  const valid = Schema.is(RecapGetInput);
  for (const count of [0, 1, 50, 51]) {
    expect(valid({ targets: Array.from({ length: count }, () => target) })).toBe(
      count === 1 || count === 50,
    );
  }
  expect(validRefresh(target)).toBe(true);
  expect(validRefresh({ ...target, force: "yes" })).toBe(false);
});

it("rejects oversized recap fields and unknown generation states", () => {
  const valid = Schema.is(ThreadRecapEntry);
  const entry = {
    ...target,
    messageId: "message",
    messageUpdatedAt: "2026-01-01T00:00:00Z",
    source: "ai",
    generationState: "ready",
    excerpt: "x".repeat(280),
    headline: "x".repeat(110),
    highlights: ["x".repeat(90), "two", "three"],
    askSummary: "x".repeat(160),
    needsDecision: true,
  };
  expect(valid(entry)).toBe(true);
  for (const change of [
    { excerpt: entry.excerpt + "!" },
    { headline: entry.headline + "!" },
    { highlights: [...entry.highlights, "four"] },
    { highlights: ["x".repeat(91)] },
    { askSummary: entry.askSummary + "!" },
    { generationState: "pending" },
    { errorDetail: "x".repeat(161) },
  ])
    expect(valid({ ...entry, ...change })).toBe(false);
});
