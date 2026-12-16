import { resolveSnoozePresets } from "@t3tools/client-runtime/state/thread-settled";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { it, expect } from "vite-plus/test";
import { makeThreadFixture } from "../../test-fixtures";
import { buildTriageWorkspaceSnapshotV1 } from "../../state/triageWorkspace";
import {
  actionsFor,
  filterItems,
  parseRecapQueryKey,
  recapBatches,
  recapQueryKey,
  snoozeLabel,
  undoAction,
} from "./RecapTriageView.logic";

const now = "2026-01-01T12:00:00.000Z";
function fixture(n: number, env = "local") {
  const thread = makeThreadFixture({
    environmentId: EnvironmentId.make(env),
    id: ThreadId.make(String(n)),
    title: "Fix sync",
    branch: "release",
  });
  const item = buildTriageWorkspaceSnapshotV1({ threads: [thread], projects: [], now }).items[0]!;
  return { ...item, latestRunId: RunId.make(String(n)) };
}
it("filters by scoped project and case-insensitive content together", () => {
  const a = fixture(1),
    b = fixture(1, "remote");
  expect(filterItems([a, b], a.projectRef, " ReLEase ")).toEqual([a]);
  expect(filterItems([a, b], null, "sync")).toEqual([a, b]);
  expect(filterItems([a, b], a.projectRef, "missing")).toEqual([]);
});
it("keeps equal thread ids in different environments apart and caps requests at 50", () => {
  const batches = recapBatches([
    ...Array.from({ length: 51 }, (_, i) => fixture(i)),
    fixture(1, "remote"),
    { ...fixture(100), latestRunId: null },
  ]);
  expect(batches.map((b) => [b.environmentId, b.input.targets.length])).toEqual([
    ["local", 50],
    ["local", 1],
    ["remote", 1],
  ]);
});
it("routes all asks to native prompts, queues active follow-ups and requires operate permission", () => {
  const item = fixture(1);
  for (const kind of ["secret", "approval", "link", "user_input", "plan"] as const) {
    expect(
      actionsFor({ ...item, pendingRequest: { kind, count: 1, summary: null } }, true).reply,
    ).toBe(false);
  }
  for (const awarenessPhase of ["starting", "running"] as const)
    expect(actionsFor({ ...item, awarenessPhase }, true)).toMatchObject({
      reply: true,
      queue: true,
    });
  expect(actionsFor(item, true)).toMatchObject({ reply: true, queue: false });
  expect(actionsFor(item, false)).toMatchObject({
    reply: false,
    title: false,
    snooze: false,
    settle: false,
  });
});
it("only reverses an acknowledged action on the same revision or matching server delta before the deadline", () => {
  const item = fixture(1);
  const until = "2026-01-01T13:00:00.000Z";
  const serverNow = "2026-01-01T12:00:01.000Z";
  const laterMutation = "2026-01-01T12:00:05.000Z";
  const undo = { ...item, action: "snooze" as const, snoozedUntil: until, expires: 6000 };
  expect(undoAction(undo, item, 5999)).toBe("unsnooze");
  expect(
    undoAction(
      undo,
      { ...item, updatedAt: serverNow, snoozedAt: serverNow, snoozedUntil: until },
      5999,
    ),
  ).toBe("unsnooze");
  expect(
    undoAction(
      undo,
      { ...item, updatedAt: laterMutation, snoozedAt: serverNow, snoozedUntil: until },
      5999,
    ),
  ).toBeNull();
  expect(
    undoAction(
      undo,
      {
        ...item,
        updatedAt: serverNow,
        snoozedAt: serverNow,
        snoozedUntil: "2026-01-01T14:00:00.000Z",
      },
      5999,
    ),
  ).toBeNull();
  expect(undoAction({ ...undo, action: "settle" }, item, 1)).toBe("unsettle");
  expect(
    undoAction(
      { ...undo, action: "settle" },
      { ...item, updatedAt: serverNow, settledOverride: "settled", settledAt: serverNow },
      1,
    ),
  ).toBe("unsettle");
  expect(
    undoAction(
      { ...undo, action: "settle" },
      { ...item, updatedAt: laterMutation, settledOverride: "settled", settledAt: serverNow },
      1,
    ),
  ).toBeNull();
  expect(undoAction({ ...undo, action: "visit" }, item, 1)).toBe("markUnread");
  expect(undoAction({ ...undo, action: "markUnread" }, item, 1)).toBe("visit");
  for (const changed of [
    null,
    { ...item, updatedAt: now },
    { ...item, latestRunId: RunId.make("new") },
  ]) {
    expect(undoAction(undo, changed, 1)).toBeNull();
  }
  expect(undoAction(undo, item, 6000)).toBeNull();
});
it("round-trips a stable query key for recap batches across environments", () => {
  const a = fixture(1);
  const b = fixture(2, "remote");
  const key = recapQueryKey([a, b]);
  expect(recapQueryKey([a, b])).toBe(key);
  expect(parseRecapQueryKey(key)).toEqual({
    envIds: [EnvironmentId.make("local"), EnvironmentId.make("remote")],
    batches: recapBatches([a, b]),
  });
});
it("shows the configured snooze duration and its wake time together", () => {
  const preset = resolveSnoozePresets(new Date(now), {
    presets: [{ kind: "after", minutes: 45 }],
    formatTime: () => "12:45",
  })[0]!;
  expect(snoozeLabel(preset)).toContain("45");
  expect(snoozeLabel(preset)).toContain("12:45");
});
