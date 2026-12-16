import * as DateTime from "effect/DateTime";

import { scopedProjectKey } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { threadGroups } from "./threadGroups.ts";
import { isThreadWorking } from "./threadInbox.ts";
import { resolveThreadListSection } from "./threadList.ts";
import { effectiveSnoozed, threadWokeAt } from "./threadSettled.ts";
import { activeOrderKeyAt, toSortableTimestamp } from "./threadSort.ts";
import { resolveThreadListStatus, type ThreadListStatus } from "./threadStatus.ts";

const ORDER_CLOCK_SKEW_MS = 60_000;
const WORKING_EXIT_GRACE_MS = 2_000;

const threadKey = (thread: EnvironmentThreadShell) => `${thread.environmentId}:${thread.id}`;
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const timestamp = (at: string | null | undefined) => toSortableTimestamp(at ?? undefined) ?? 0;

export function resolveDurableStateFloatTimestamp(
  thread: EnvironmentThreadShell,
  now: number,
  deferCompletion = false,
) {
  const quiet = thread.source.latestRunQuiet === true;
  const request = thread.source.pendingRuntimeRequest;
  const authored = thread.latestUserAuthoredMessageAt;
  return Math.max(
    timestamp(thread.createdAt),
    timestamp(thread.unsettledAt),
    timestamp(authored === undefined && !quiet ? thread.latestUserMessageAt : authored),
    quiet ? 0 : timestamp(thread.latestRun?.requestedAt),
    quiet || deferCompletion ? 0 : timestamp(thread.latestRun?.completedAt),
    timestamp(thread.pendingUserInputAt),
    request ? DateTime.toEpochMillis(request.createdAt) : 0,
    thread.snoozedUntil ? timestamp(threadWokeAt(thread, { now: iso(now) })) : 0,
  );
}

interface ObservationOptions {
  readonly now: number;
  readonly isOptimisticallyHeld?: (thread: EnvironmentThreadShell) => boolean;
}

export interface BoringFolderOrderOptions extends ObservationOptions {
  readonly floatOnStateChange: boolean;
  readonly groupEnabled: boolean;
  readonly observedFloatAt?: (thread: EnvironmentThreadShell) => number | undefined;
  readonly deferCompletion?: (thread: EnvironmentThreadShell) => boolean;
  /** Supply the logical project key for folders spanning multiple machines. */
  readonly folderKey?: (thread: EnvironmentThreadShell) => string;
}

export function resolveBoringFolderEffectiveSortKey(
  thread: EnvironmentThreadShell,
  options: BoringFolderOrderOptions,
) {
  const key = thread.activeOrderKey;
  if (!options.floatOnStateChange || options.isOptimisticallyHeld?.(thread)) {
    return key ?? activeOrderKeyAt(resolveDurableStateFloatTimestamp(thread, options.now));
  }
  const observed = options.observedFloatAt?.(thread);
  const durable = resolveDurableStateFloatTimestamp(
    thread,
    options.now,
    options.deferCompletion?.(thread),
  );
  const moved = toSortableTimestamp(thread.activeOrderAt ?? undefined);
  // A surviving observation followed the move, even if the server clock is ahead.
  if (observed !== undefined || key == null || moved === null || durable > moved) {
    return activeOrderKeyAt(Math.max(durable, observed ?? 0));
  }
  const top = activeOrderKeyAt(moved + ORDER_CLOCK_SKEW_MS);
  return key < top ? top : key;
}

function compare(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0;
}

type Placement = { readonly key: string; readonly thread: EnvironmentThreadShell };

function compareIdentity(left: EnvironmentThreadShell, right: EnvironmentThreadShell) {
  return compare(left.id, right.id) || compare(left.environmentId, right.environmentId);
}

function comparePlacement(left: Placement, right: Placement) {
  return compare(left.key, right.key) || compareIdentity(left.thread, right.thread);
}

export function boringFolderMemberOrder<T extends EnvironmentThreadShell>(
  members: readonly T[],
  options: BoringFolderOrderOptions,
) {
  return members
    .map((thread) => ({ thread, key: resolveBoringFolderEffectiveSortKey(thread, options) }))
    .sort(comparePlacement)
    .map((row) => row.thread);
}

export const boringFolderUngroupedOrder = boringFolderMemberOrder;

function sectionOf(thread: EnvironmentThreadShell, now: string) {
  return resolveThreadListSection({
    snoozed: effectiveSnoozed(thread, { now }),
    settled: thread.settledOverride === "settled",
    pinned: thread.pinnedAt != null,
    working: isThreadWorking(thread),
  });
}

// A header move writes a contiguous run. Keep its leading surviving key even when
// settlement cleared the origin's key. Unarranged groups stay at their oldest creation.
function blockAnchor(members: readonly EnvironmentThreadShell[]) {
  let origin = members[0]!;
  let arranged: Placement | undefined;
  for (const thread of members) {
    const age = timestamp(thread.createdAt) - timestamp(origin.createdAt);
    if (age < 0 || (age === 0 && compareIdentity(thread, origin) < 0)) origin = thread;
    if (thread.activeOrderKey != null) {
      const placement = { thread, key: thread.activeOrderKey };
      if (!arranged || comparePlacement(placement, arranged) < 0) arranged = placement;
    }
  }
  return arranged ?? { thread: origin, key: activeOrderKeyAt(timestamp(origin.createdAt)) };
}

export function orderBoringFolderBlocks<T extends EnvironmentThreadShell>(
  active: readonly T[],
  options: BoringFolderOrderOptions,
  context: readonly EnvironmentThreadShell[] = [],
) {
  const groups = options.groupEnabled ? threadGroups(active) : new Map<string, T[]>();
  if (!groups.size) return { groups: [], ungrouped: boringFolderUngroupedOrder(active, options) };

  const folderKey = options.folderKey ?? scopedProjectKey;
  const folders = new Set(active.map(folderKey));
  const seen = new Set(active.map(threadKey));
  const anchors = new Map<string, EnvironmentThreadShell[]>();
  const now = iso(options.now);
  for (const thread of context) {
    if (
      !thread.group ||
      !groups.has(thread.group.id) ||
      thread.archivedAt != null ||
      thread.deletedAt != null ||
      !folders.has(folderKey(thread)) ||
      seen.has(threadKey(thread))
    )
      continue;
    const section = sectionOf(thread, now);
    if (section !== "snoozed" && section !== "settled") continue;
    seen.add(threadKey(thread));
    const extra = anchors.get(thread.group.id);
    if (extra) extra.push(thread);
    else anchors.set(thread.group.id, [thread]);
  }
  const blocks = Array.from(groups, ([id, members]) => ({
    ...blockAnchor([...members, ...(anchors.get(id) ?? [])]),
    members,
  })).sort(comparePlacement);
  return {
    groups: blocks.map((block) => block.members),
    ungrouped: boringFolderUngroupedOrder(
      active.filter((thread) => !thread.group),
      options,
    ),
  };
}

export function orderBoringFolderThreads<T extends EnvironmentThreadShell>(
  active: readonly T[],
  options: BoringFolderOrderOptions,
  context?: readonly EnvironmentThreadShell[],
): T[] {
  const { groups, ungrouped } = orderBoringFolderBlocks(active, options, context);
  return groups.flatMap((group) => boringFolderMemberOrder(group, options)).concat(ungrouped);
}

function stateOf(thread: EnvironmentThreadShell, now: string) {
  return {
    section: sectionOf(thread, now),
    listStatus: resolveThreadListStatus(thread),
    actionablePlan: thread.interactionMode === "plan" && thread.hasActionableProposedPlan,
    pendingGuestCount: (thread.pendingGuestMessageCount ?? 0) > 0,
    runId: thread.latestRun?.runId,
    runStatus: thread.latestRun?.status,
    completedAt: thread.latestRun?.completedAt,
    runError: thread.runtime?.lastError,
    quiet: thread.source.latestRunQuiet === true,
    orderedAt: thread.activeOrderAt ?? null,
  };
}

type State = ReturnType<typeof stateOf>;
interface Observation extends State {
  readonly observedAt: number | undefined;
  readonly beforeRunAt: number | undefined;
  readonly deadline: number | undefined;
}

function disconnected(status: ThreadListStatus) {
  return status === "connecting" || status === "reconnecting" || status === "offline";
}

function transition(previous: Observation, next: State, now: number): Observation {
  const { listStatus: status, section } = next;
  const changed = status !== previous.listStatus;
  const newRun = next.runId !== undefined && next.runId !== previous.runId;
  const beforeRunAt = newRun ? previous.observedAt : previous.beforeRunAt;
  const returned =
    section === "active" && (previous.section === "snoozed" || previous.section === "settled");
  const attention =
    (next.actionablePlan && !previous.actionablePlan) ||
    (next.pendingGuestCount && !previous.pendingGuestCount) ||
    (changed &&
      (status === "approval" || status === "input" || status === "action" || status === "request"));
  const failed =
    (changed && (status === "limited" || status === "failed")) ||
    (next.runStatus === "failed" &&
      (previous.runStatus !== "failed" || next.runError !== previous.runError));
  const starting = changed && (status === "preparing" || status === "working");
  let observedAt = previous.observedAt;
  let deadline: number | undefined;
  if (returned || attention) {
    observedAt = now;
  } else if (next.quiet) {
    // A scheduled run can be marked quiet only when it completes.
    if (!previous.quiet && !newRun) observedAt = beforeRunAt;
  } else if (newRun || failed || (starting && previous.deadline === undefined)) {
    observedAt = now;
  } else if (
    status === "ready" &&
    (previous.listStatus === "working" ||
      previous.listStatus === "waiting" ||
      previous.deadline !== undefined)
  ) {
    deadline = previous.deadline ?? now + WORKING_EXIT_GRACE_MS;
    if (deadline <= now) {
      observedAt = deadline;
      deadline = undefined;
    }
  }
  // Background work can outlive an already visible completion. Hold only a new one.
  const completedAt = deadline === undefined ? next.completedAt : previous.completedAt;
  return { ...next, completedAt, observedAt, beforeRunAt, deadline };
}

/**
 * Observe the full eligible population, passing null while disabled. Mark replacement
 * snapshots per environment with isBaseline. Reobserve at nextDeadline even if the
 * shells stay idle, and spread the observation into the folder order options.
 */
export function createBoringStateFloatTracker() {
  let states = new Map<string, Observation>();
  return {
    observe(
      threads: readonly EnvironmentThreadShell[] | null,
      options: ObservationOptions & {
        readonly isBaseline?: (thread: EnvironmentThreadShell) => boolean;
      },
    ) {
      const snapshot = new Map<string, Observation>();
      const now = iso(options.now);
      let nextDeadline: number | null = null;
      for (const thread of threads ?? []) {
        if (thread.archivedAt != null || thread.deletedAt != null) continue;
        const key = threadKey(thread);
        const previous = states.get(key);
        const next = stateOf(thread, now);
        const reset =
          !previous ||
          previous.orderedAt !== next.orderedAt ||
          options.isOptimisticallyHeld?.(thread) ||
          options.isBaseline?.(thread) ||
          disconnected(previous.listStatus) ||
          disconnected(next.listStatus);
        const current = reset
          ? { ...next, observedAt: undefined, beforeRunAt: undefined, deadline: undefined }
          : transition(previous, next, options.now);
        snapshot.set(key, current);
        if (current.deadline !== undefined) {
          nextDeadline = Math.min(nextDeadline ?? Infinity, current.deadline);
        }
      }
      states = snapshot;
      return {
        nextDeadline,
        observedFloatAt: (thread: EnvironmentThreadShell) =>
          snapshot.get(threadKey(thread))?.observedAt,
        deferCompletion: (thread: EnvironmentThreadShell) => {
          const state = snapshot.get(threadKey(thread));
          return (
            state?.deadline !== undefined && state.completedAt !== thread.latestRun?.completedAt
          );
        },
      };
    },
  };
}
