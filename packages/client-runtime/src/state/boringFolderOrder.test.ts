import {
  EnvironmentId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  createBoringStateFloatTracker,
  orderBoringFolderBlocks,
  orderBoringFolderThreads,
  resolveBoringFolderEffectiveSortKey,
  resolveDurableStateFloatTimestamp,
} from "./boringFolderOrder.ts";
import {
  presentThreadShell,
  type EnvironmentThreadShell,
  type ThreadRuntimeSummary,
} from "./models.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { activeOrderKeyAt } from "./threadSort.ts";

const base = presentThreadShell(EnvironmentId.make("local"), v2ThreadShell);
const now = Date.parse("2026-06-01T12:00:00Z");
const options = { now, groupEnabled: true, floatOnStateChange: true };
const at = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(now + ms));
const keyAt = (ms: number) => activeOrderKeyAt(now + ms);
const group = { id: "g", name: "Group" };
const manual = { activeOrderKey: "n", activeOrderAt: at(-500) };

function row(id: string, fields: Partial<EnvironmentThreadShell> = {}): EnvironmentThreadShell {
  return { ...base, id: ThreadId.make(id), createdAt: at(-5000), ...fields };
}

function runtime(status: ThreadRuntimeSummary["status"]): ThreadRuntimeSummary {
  return {
    status,
    activeRunId: null,
    providerInstanceId: base.providerInstanceId,
    providerName: null,
    lastError: null,
    updatedAt: at(-1000),
  };
}

function run(id: string, status: "running" | "completed" | "failed") {
  return {
    runId: RunId.make(id),
    status,
    requestedAt: at(-1000),
    startedAt: null,
    completedAt: status === "running" ? null : at(0),
    assistantMessageId: null,
  };
}

const working = row("a", { runtime: runtime("running"), latestRun: run("one", "running") });
const ready = row("a", { latestRun: run("one", "completed") });
const approval = row("a", { hasPendingApprovals: true });
const input = row("a", { hasPendingUserInput: true });

describe("Boring folder placement", () => {
  const origin = row("origin", { group });
  const child = row("child", { group, createdAt: at(-2000) });
  const other = row("other", { group: { id: "h", name: "Other" }, createdAt: at(-3000) });

  it("compares loose keys with group anchors without splitting members", () => {
    const first = { ...origin, ...manual, activeOrderKey: "b" };
    const second = { ...child, ...manual, activeOrderKey: "q" };
    const flat = row("flat", { ...manual, activeOrderKey: "d" });
    const last = { ...other, ...manual, activeOrderKey: "f" };
    expect(
      orderBoringFolderThreads([last, second, flat, first], {
        ...options,
        floatOnStateChange: false,
      }),
    ).toEqual([first, second, flat, last]);
  });

  it("floats a moved child only inside its block and interleaves newer flat rows", () => {
    const first = { ...origin, ...manual, activeOrderKey: "m" };
    const second = { ...child, ...manual };
    const flat = row("flat", { createdAt: at(0) });
    const rows = Object.freeze([second, flat, first, other]);
    expect(orderBoringFolderThreads(rows, options)).toEqual([flat, other, first, second]);
    expect(
      orderBoringFolderThreads(rows, {
        ...options,
        observedFloatAt: (thread) => (thread === second ? now : undefined),
      }),
    ).toEqual([flat, other, second, first]);
    const completed = { ...second, latestRun: ready.latestRun };
    expect(orderBoringFolderThreads([completed, first, other], options)).toEqual([
      other,
      completed,
      first,
    ]);
    expect(
      orderBoringFolderThreads([completed, first, other], {
        ...options,
        floatOnStateChange: false,
      }),
    ).toEqual([other, first, completed]);
  });

  it("floats grouped and ungrouped rows independently without moving a group", () => {
    const first = { ...origin, ...manual, activeOrderKey: "m" };
    const second = { ...child, ...manual, latestRun: ready.latestRun };
    const flat = row("flat", { ...manual, activeOrderKey: "p" });
    const done = row("done", { ...manual, activeOrderKey: "q", latestRun: ready.latestRun });
    const order = (floatOnStateChange: boolean, floatGroupedOnStateChange: boolean) =>
      orderBoringFolderThreads([done, second, first, flat], {
        ...options,
        floatOnStateChange,
        floatGroupedOnStateChange,
      });
    expect(order(false, false)).toEqual([first, second, flat, done]);
    expect(order(true, false)).toEqual([done, first, second, flat]);
    expect(order(false, true)).toEqual([second, first, flat, done]);
    expect(order(true, true)).toEqual([done, second, first, flat]);
  });

  it("retains inactive origins until they actually leave the folder group", () => {
    const rows = [child, other];
    expect(orderBoringFolderThreads([...rows, origin], options)).toEqual([other, child, origin]);
    const settled = { ...origin, settledOverride: "settled" as const };
    const snoozed = { ...origin, snoozedUntil: at(1000) };
    for (const inactive of [settled, snoozed]) {
      expect(orderBoringFolderThreads(rows, options, [...rows, inactive])).toEqual([other, child]);
    }
    const ignored = [
      origin,
      { ...settled, group: null },
      { ...settled, archivedAt: at(0) },
      { ...settled, deletedAt: at(0) },
      { ...origin, pinnedAt: at(0) },
    ];
    for (const excluded of ignored) {
      expect(orderBoringFolderThreads(rows, options, [excluded])).toEqual(rows);
    }
  });

  it("limits anchors to this folder including explicitly merged machines", () => {
    const remote = {
      ...origin,
      environmentId: EnvironmentId.make("remote"),
      snoozedUntil: at(500),
    };
    const foreign = {
      ...remote,
      environmentId: base.environmentId,
      projectId: ProjectId.make("elsewhere"),
      latestRun: ready.latestRun,
      activeOrderKey: "p",
    };
    const rows = [child, other];
    expect(orderBoringFolderThreads(rows, options, [foreign, remote])).toEqual(rows);
    expect(
      orderBoringFolderThreads(rows, { ...options, folderKey: (thread) => thread.projectId }, [
        foreign,
        remote,
      ]),
    ).toEqual([other, child]);
  });

  it("honors a header's surviving key run after settlement clears the origin's key", () => {
    const sibling = { ...child, ...manual };
    const earlier = { ...other, ...manual, activeOrderKey: "b" };
    const moved = { ...origin, ...manual, activeOrderKey: "m" };
    expect(orderBoringFolderThreads([moved, earlier, sibling], options)).toEqual([
      earlier,
      moved,
      sibling,
    ]);
    expect(
      orderBoringFolderThreads([sibling, earlier], options, [
        { ...origin, settledOverride: "settled" },
      ]),
    ).toEqual([earlier, sibling]);
  });

  it("ignores hidden groups and orders equal keys with localeCompare matching threadSort", () => {
    const upper = row("A", { createdAt: child.createdAt });
    const lower = { ...child, id: ThreadId.make("a") };
    const remote = { ...lower, environmentId: EnvironmentId.make("remote") };
    const rows = [remote, origin, lower, upper];
    const expectedEqualOrder = [lower, remote, upper].sort(
      (left, right) =>
        left.id.localeCompare(right.id) || left.environmentId.localeCompare(right.environmentId),
    );
    expect(orderBoringFolderThreads(rows, { ...options, groupEnabled: false })).toEqual([
      ...expectedEqualOrder,
      origin,
    ]);
  });

  it("keeps an active unarranged group anchored on origin max(createdAt, unsettledAt) and clamps Stage 1 keys", () => {
    const parkedJoiner = row("joiner", {
      group,
      createdAt: at(-1000),
      activeOrderKey: "t",
      activeOrderAt: at(-500),
    });
    const newerOther = row("newer-other", {
      group: { id: "h", name: "Other" },
      createdAt: at(-3000),
    });
    // Joining a previously parked thread must not drag an unarranged group below older groups,
    // nor promote it when a future/leading key joins.
    const olderGroup = row("older-group", {
      group: { id: "old", name: "Old" },
      createdAt: at(-8000),
    });
    expect(
      orderBoringFolderThreads([parkedJoiner, origin, newerOther, olderGroup], options),
    ).toEqual([newerOther, origin, parkedJoiner, olderGroup]);

    // Reopening a settled unarranged group anchors at origin.unsettledAt.
    const reopenedOrigin = { ...origin, unsettledAt: at(-1000) };
    expect(orderBoringFolderThreads([reopenedOrigin, newerOther], options)).toEqual([
      reopenedOrigin,
      newerOther,
    ]);

    // Stage 1 clamps future-drifted keys in float mode so brand-new groups beat stale future keys.
    const driftedGroup = {
      ...origin,
      activeOrderKey: keyAt(1_000_000),
      activeOrderAt: at(0),
    };
    const brandNewGroup = row("fresh-group", {
      group: { id: "fresh", name: "Fresh" },
      createdAt: at(120_000),
    });
    const floatedChild = {
      ...child,
      latestRun: { ...run("r-float", "completed"), completedAt: at(90_000) },
    };
    const blocks = orderBoringFolderBlocks([driftedGroup, floatedChild, brandNewGroup], {
      ...options,
      now: now + 120_000,
    });
    expect(blocks.groups.map((block) => block.groupId)).toEqual(["fresh", "g"]);
    expect(blocks.groups[1]?.anchorKey).toBe(keyAt(60_000));
    expect(blocks.groups[1]?.members).toEqual([floatedChild, driftedGroup]);
  });
});

describe("durable float and manual placement", () => {
  it("uses only durable event dates and distinguishes missing authored history from null", () => {
    const request = {
      id: RuntimeRequestId.make("question"),
      kind: "user_input" as const,
      createdAt: DateTime.makeUnsafe(now),
    };
    const events: Partial<EnvironmentThreadShell>[] = [
      { createdAt: at(0) },
      { unsettledAt: at(0) },
      { latestUserAuthoredMessageAt: at(0) },
      { latestUserMessageAt: at(0) },
      { latestRun: { ...run("a", "running"), requestedAt: at(0) } },
      { latestRun: ready.latestRun },
      { pendingUserInputAt: at(0) },
      { source: { ...base.source, pendingRuntimeRequest: request } },
      { snoozedUntil: at(0) },
    ];
    for (const event of events) {
      expect(resolveDurableStateFloatTimestamp(row("a", event), now)).toBe(now);
    }
    expect(
      resolveDurableStateFloatTimestamp(
        row("a", {
          latestUserAuthoredMessageAt: null,
          latestUserMessageAt: at(0),
          updatedAt: at(0),
          snoozedUntil: at(1),
          latestRun: { ...run("a", "running"), startedAt: at(0) },
          source: {
            ...base.source,
            pendingRuntimeRequest: {
              id: RuntimeRequestId.make("refresh"),
              kind: "auth_refresh",
              createdAt: DateTime.makeUnsafe(now),
            },
          },
        }),
        now,
      ),
    ).toBe(now - 1000);
  });

  it("clamps future keys only in float mode and treats a surviving observation as newer across clocks", () => {
    const moved = row("a", { activeOrderKey: keyAt(1000000), activeOrderAt: at(0) });
    expect(resolveBoringFolderEffectiveSortKey(moved, options)).toBe(keyAt(60000));
    expect(
      resolveBoringFolderEffectiveSortKey(moved, { ...options, floatOnStateChange: false }),
    ).toBe(moved.activeOrderKey);
    expect(
      resolveBoringFolderEffectiveSortKey(moved, { ...options, observedFloatAt: () => now - 1 }),
    ).toBe(keyAt(-1));
    expect(resolveBoringFolderEffectiveSortKey({ ...moved, activeOrderAt: null }, options)).toBe(
      keyAt(-5000),
    );
  });

  it("uses the unsettle time in either mode once settlement erased the manual key, and keeps keyless rows anchored in sticky mode", () => {
    const moved = { ...ready, ...manual };
    const sticky = { ...options, floatOnStateChange: false, observedFloatAt: () => now + 2 };
    expect(resolveBoringFolderEffectiveSortKey(moved, sticky)).toBe("n");
    expect(resolveBoringFolderEffectiveSortKey(moved, options)).toBe(keyAt(0));
    // Keyless thread with a newer run stays anchored at max(createdAt, unsettledAt) in sticky mode.
    expect(resolveBoringFolderEffectiveSortKey(ready, sticky)).toBe(keyAt(-5000));
    expect(resolveBoringFolderEffectiveSortKey(ready, options)).toBe(keyAt(0));
    const returned = { ...moved, activeOrderKey: null, activeOrderAt: null, unsettledAt: at(1) };
    for (const mode of [options, sticky]) {
      expect(resolveBoringFolderEffectiveSortKey(returned, mode)).toBe(keyAt(1));
    }
  });
});

describe("Boring session transitions", () => {
  it("observes run starts, repeated failures and changes in attention without another run", () => {
    const tracker = createBoringStateFloatTracker();
    const failed = row("a", { runtime: runtime("failed"), latestRun: run("one", "failed") });
    const plan = { ...approval, interactionMode: "plan" as const, hasActionableProposedPlan: true };
    const states = [
      row("a", { runtime: runtime("preparing") }),
      working,
      failed,
      { ...failed, latestRun: run("two", "failed") },
      approval,
      input,
      approval,
      plan,
      { ...plan, pendingGuestMessageCount: 1 },
    ];
    tracker.observe([row("a")], { now });
    for (const [index, thread] of states.entries()) {
      const time = now + index + 1;
      expect(tracker.observe([thread], { now: time }).observedFloatAt(thread)).toBe(time);
    }
    expect(
      tracker
        .observe([{ ...plan, pendingGuestMessageCount: 2 }], { now: now + 100 })
        .observedFloatAt(plan),
    ).toBe(now + states.length);
  });

  it("releases working and waiting rows immediately on actionable exits", () => {
    const exits = [
      approval,
      input,
      row("a", { pendingGuestMessageCount: 1 }),
      row("a", { runtime: runtime("failed") }),
      row("a", { runtime: { ...runtime("failed"), lastErrorClass: "usage_limit" } }),
      row("a", {
        hasPendingUserInput: true,
        pendingBackgroundTasks: [{ taskId: "task", kind: "command", needsUserAction: true }],
      }),
    ];
    for (const start of [working, row("a", { runtime: runtime("idle") })]) {
      for (const exit of exits) {
        const tracker = createBoringStateFloatTracker();
        tracker.observe([start], { now });
        const result = tracker.observe([exit], { now: now + 1 });
        expect(result.observedFloatAt(exit)).toBe(now + 1);
        expect(result.nextDeadline).toBeNull();
      }
    }
  });

  it("defers completion and cancels a brief same-run gap without losing the next exit", () => {
    const tracker = createBoringStateFloatTracker();
    const busy = { ...working, ...manual };
    const done = { ...ready, ...manual };
    tracker.observe([busy], { now });
    const held = tracker.observe([done], { now });
    expect(held.nextDeadline).toBe(now + 2000);
    expect(resolveBoringFolderEffectiveSortKey(done, { ...options, ...held })).toBe("n");
    const resumed = tracker.observe([busy], { now: now + 1500 });
    expect(resumed.nextDeadline).toBeNull();
    expect(resumed.observedFloatAt(busy)).toBeUndefined();
    tracker.observe([done], { now: now + 1600 });
    expect(tracker.observe([done], { now: now + 3599 }).observedFloatAt(done)).toBeUndefined();
    const released = tracker.observe([done], { now: now + 3600 });
    expect(released.observedFloatAt(done)).toBe(now);
    expect(released.nextDeadline).toBeNull();
    expect(held.observedFloatAt(done)).toBeUndefined();
    expect(resolveBoringFolderEffectiveSortKey(done, { ...options, ...released })).toBe(keyAt(0));
  });

  it("keeps a completion already visible while waiting when background work ends", () => {
    const tracker = createBoringStateFloatTracker();
    const done = { ...ready, ...manual };
    const waiting = { ...done, runtime: runtime("idle") };
    tracker.observe([waiting], { now });
    const held = tracker.observe([done], { now: now + 1 });
    expect(resolveBoringFolderEffectiveSortKey(done, { ...options, ...held })).toBe(keyAt(0));
    expect(held.nextDeadline).toBe(now + 2001);
    const released = tracker.observe([done], { now: now + 2001 });
    expect(released.observedFloatAt(done)).toBe(now + 2001);
  });

  it("tracks pinned, settled and snoozed rows separately even with matching thread IDs", () => {
    const tracker = createBoringStateFloatTracker();
    const pinned = row("p", { pinnedAt: at(-1) });
    const local = row("a");
    const remote = { ...local, environmentId: EnvironmentId.make("remote") };
    tracker.observe(
      [pinned, { ...local, snoozedUntil: at(500) }, { ...remote, settledOverride: "settled" }],
      { now },
    );
    const first = tracker.observe(
      [{ ...pinned, hasPendingApprovals: true }, local, { ...remote, settledOverride: "settled" }],
      { now: now + 1 },
    );
    expect(first.observedFloatAt(local)).toBe(now + 1);
    expect(first.observedFloatAt(remote)).toBeUndefined();
    expect(first.observedFloatAt(pinned)).toBe(now + 1);
    const second = tracker.observe([local, remote], { now: now + 2 });
    expect(second.observedFloatAt(local)).toBe(now + 1);
    expect(second.observedFloatAt(remote)).toBe(now + 2);
    expect(second.observedFloatAt(pinned)).toBeUndefined();

    // Waking directly from snoozed/settled into an already-running thread still floats.
    const snoozedBusy = { ...working, snoozedUntil: at(500) };
    const settledBusy = { ...working, id: ThreadId.make("b"), settledOverride: "settled" as const };
    tracker.observe([snoozedBusy, settledBusy], { now });
    const wokeBusy = tracker.observe([working, { ...settledBusy, settledOverride: null }], {
      now: now + 10,
    });
    expect(wokeBusy.observedFloatAt(working)).toBe(now + 10);
    expect(wokeBusy.observedFloatAt(settledBusy)).toBe(now + 10);
  });

  it("baselines hydration, reconnects, pruned rows and Hyper+B re-entry per sidebar", () => {
    const tracker = createBoringStateFloatTracker();
    expect(tracker.observe([approval], { now }).observedFloatAt(approval)).toBeUndefined();
    expect(tracker.observe([input], { now }).observedFloatAt(input)).toBe(now);
    expect(
      createBoringStateFloatTracker().observe([input], { now }).observedFloatAt(input),
    ).toBeUndefined();
    expect(
      tracker.observe([working], { now, isBaseline: () => true }).observedFloatAt(working),
    ).toBeUndefined();
    tracker.observe([{ ...working, connectionPhase: "reconnecting" }], { now });
    expect(tracker.observe([working], { now }).observedFloatAt(working)).toBeUndefined();
    for (const reset of [[], null]) {
      tracker.observe([approval], { now });
      tracker.observe(reset, { now });
      expect(tracker.observe([input], { now }).observedFloatAt(input)).toBeUndefined();
    }
  });

  it("clears observations and pending returns on server moves and optimistic drops", () => {
    const tracker = createBoringStateFloatTracker();
    tracker.observe([working], { now });
    const live = tracker.observe([approval], { now });
    expect(live.observedFloatAt(approval)).toBe(now);
    const moved = { ...input, ...manual };
    expect(tracker.observe([moved], { now }).observedFloatAt(moved)).toBeUndefined();
    const busy = { ...working, ...manual };
    const done = { ...ready, ...manual };
    tracker.observe([busy], { now });
    expect(tracker.observe([done], { now }).nextDeadline).toBe(now + 2000);
    const hold = { ...options, isOptimisticallyHeld: () => true };
    expect(resolveBoringFolderEffectiveSortKey(done, { ...hold, ...live })).toBe("n");
    expect(tracker.observe([done], hold).nextDeadline).toBeNull();
    expect(tracker.observe([done], { now: now + 3000 }).observedFloatAt(done)).toBeUndefined();
  });

  it("ignores visits, selection, title and group edits, and streaming progress", () => {
    const tracker = createBoringStateFloatTracker();
    const initial = { ...working, group, selected: false };
    tracker.observe([initial], { now });
    const edited = {
      ...initial,
      lastVisitedAt: at(0),
      selected: true,
      title: "Revised",
      itemCount: 100,
      updatedAt: at(0),
      group: { ...group, icon: { kind: "lucide", name: "star", color: "blue" } as const },
    };
    expect(tracker.observe([edited], { now: now + 1 }).observedFloatAt(edited)).toBeUndefined();
    expect(resolveDurableStateFloatTimestamp(edited, now)).toBe(now - 1000);
  });

  it("ignores quiet scheduled checks including ones reported quiet only on completion", () => {
    const quiet = {
      ...ready,
      latestUserMessageAt: at(-1000),
      source: { ...base.source, latestRunQuiet: true },
    };
    expect(resolveDurableStateFloatTimestamp(quiet, now)).toBe(now - 5000);
    for (const started of [false, true]) {
      const tracker = createBoringStateFloatTracker();
      tracker.observe([row("a")], { now });
      if (started) tracker.observe([working], { now });
      const result = tracker.observe([quiet], { now: now + 1 });
      expect(result.nextDeadline).toBeNull();
      expect(result.observedFloatAt(quiet)).toBeUndefined();
    }
    // preparing (before runId attaches) -> working (new runId) -> ready (quiet) reverts cleanly.
    const tracker = createBoringStateFloatTracker();
    tracker.observe([row("a")], { now });
    tracker.observe([row("a", { runtime: runtime("preparing") })], { now: now + 1 });
    tracker.observe([working], { now: now + 2 });
    const quietAfterPrep = tracker.observe([quiet], { now: now + 3 });
    expect(quietAfterPrep.nextDeadline).toBeNull();
    expect(quietAfterPrep.observedFloatAt(quiet)).toBeUndefined();
  });
});
