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
const anchorTimestamp = (thread: EnvironmentThreadShell) =>
  Math.max(timestamp(thread.createdAt), timestamp(thread.unsettledAt));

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
    request && request.kind !== "auth_refresh" ? DateTime.toEpochMillis(request.createdAt) : 0,
    thread.snoozedUntil ? timestamp(threadWokeAt(thread, { now: iso(now) })) : 0,
  );
}

interface ObservationOptions {
  readonly now: number;
  readonly isOptimisticallyHeld?: (thread: EnvironmentThreadShell) => boolean;
}

export interface BoringFolderOrderOptions extends ObservationOptions {
  readonly floatOnStateChange: boolean;
  readonly floatGroupedOnStateChange?: boolean;
  readonly groupEnabled: boolean;
  readonly environmentGroupsEnabled?: (id: EnvironmentThreadShell["environmentId"]) => boolean;
  readonly observedFloatAt?: (thread: EnvironmentThreadShell) => number | undefined;
  readonly deferCompletion?: (thread: EnvironmentThreadShell) => boolean;
  /** Supply the logical project key for folders spanning multiple machines. */
  readonly folderKey?: (thread: EnvironmentThreadShell) => string;
}

function clampedOrderKey(thread: EnvironmentThreadShell, floatOnStateChange: boolean) {
  const key = thread.activeOrderKey;
  if (key == null) return null;
  if (!floatOnStateChange) return key;
  const moved = toSortableTimestamp(thread.activeOrderAt ?? undefined);
  if (moved === null) return null;
  const top = activeOrderKeyAt(moved + ORDER_CLOCK_SKEW_MS);
  return key < top ? top : key;
}

export function resolveBoringFolderEffectiveSortKey(
  thread: EnvironmentThreadShell,
  options: BoringFolderOrderOptions,
) {
  const key = thread.activeOrderKey;
  const float =
    options.groupEnabled &&
    thread.group &&
    options.environmentGroupsEnabled?.(thread.environmentId) !== false
      ? (options.floatGroupedOnStateChange ?? options.floatOnStateChange)
      : options.floatOnStateChange;
  if (!float) {
    return key ?? activeOrderKeyAt(anchorTimestamp(thread));
  }
  const durable = resolveDurableStateFloatTimestamp(
    thread,
    options.now,
    options.deferCompletion?.(thread),
  );
  if (options.isOptimisticallyHeld?.(thread)) {
    return key ?? activeOrderKeyAt(durable);
  }
  const observed = options.observedFloatAt?.(thread);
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
  return left.id.localeCompare(right.id) || left.environmentId.localeCompare(right.environmentId);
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

// Keep an active unarranged origin anchored at max(createdAt, unsettledAt) so joining a
// previously-ordered member never hijacks the group block; use the leading surviving
// clamped key when the group itself was moved (even after settling clears origin's key).
function blockAnchor(
  activeMembers: readonly EnvironmentThreadShell[],
  inactiveAnchors: readonly EnvironmentThreadShell[],
  floatOnStateChange: boolean,
) {
  const allMembers = [...activeMembers, ...inactiveAnchors];
  const activeKeys = new Set(activeMembers.map(threadKey));
  let origin = allMembers[0]!;
  for (const thread of allMembers) {
    const age = timestamp(thread.createdAt) - timestamp(origin.createdAt);
    if (age < 0 || (age === 0 && compareIdentity(thread, origin) < 0)) origin = thread;
  }
  if (activeKeys.has(threadKey(origin)) && clampedOrderKey(origin, floatOnStateChange) === null) {
    return { thread: origin, key: activeOrderKeyAt(anchorTimestamp(origin)) };
  }
  let arranged: Placement | undefined;
  for (const thread of allMembers) {
    const key = clampedOrderKey(thread, floatOnStateChange);
    if (key != null) {
      const placement = { thread, key };
      if (!arranged || comparePlacement(placement, arranged) < 0) arranged = placement;
    }
  }
  return arranged ?? { thread: origin, key: activeOrderKeyAt(anchorTimestamp(origin)) };
}

export interface BoringFolderGroupBlock<T extends EnvironmentThreadShell> {
  readonly kind: "group";
  readonly groupId: string;
  readonly anchorKey: string;
  readonly members: T[];
}

export function orderBoringFolderBlocks<T extends EnvironmentThreadShell>(
  active: readonly T[],
  options: BoringFolderOrderOptions,
  context: readonly EnvironmentThreadShell[] = [],
): {
  readonly entries: (
    | BoringFolderGroupBlock<T>
    | { kind: "thread"; thread: T; anchorKey: string }
  )[];
  readonly groups: BoringFolderGroupBlock<T>[];
  readonly ungrouped: T[];
} {
  const grouped = (thread: T) =>
    options.groupEnabled &&
    thread.group != null &&
    options.environmentGroupsEnabled?.(thread.environmentId) !== false;
  const groups = threadGroups(active.filter(grouped));
  const looseOptions = { ...options, groupEnabled: false };
  const loose = active
    .filter((thread) => !grouped(thread))
    .map((thread) => {
      const key = resolveBoringFolderEffectiveSortKey(thread, looseOptions);
      return { key, thread, entry: { kind: "thread" as const, thread, anchorKey: key } };
    });
  if (!groups.size) {
    loose.sort(comparePlacement);
    return {
      entries: loose.map((row) => row.entry),
      groups: [],
      ungrouped: loose.map((row) => row.thread),
    };
  }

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
  const blocks = Array.from(groups, ([groupId, members]) => {
    const anchor = blockAnchor(
      members,
      anchors.get(groupId) ?? [],
      options.floatGroupedOnStateChange ?? options.floatOnStateChange,
    );
    return {
      ...anchor,
      entry: {
        kind: "group" as const,
        groupId,
        anchorKey: anchor.key,
        members: boringFolderMemberOrder(members, options),
      },
    };
  });
  const entries = [...blocks, ...loose].sort(comparePlacement).map((row) => row.entry);
  return {
    entries,
    groups: entries.filter((entry) => entry.kind === "group"),
    ungrouped: entries.filter((entry) => entry.kind === "thread").map((entry) => entry.thread),
  };
}

export function orderBoringFolderThreads<T extends EnvironmentThreadShell>(
  active: readonly T[],
  options: BoringFolderOrderOptions,
  context?: readonly EnvironmentThreadShell[],
): T[] {
  const { entries } = orderBoringFolderBlocks(active, options, context);
  return entries.flatMap((entry) => (entry.kind === "group" ? entry.members : [entry.thread]));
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
  readonly graceCompletedAt: number | undefined;
}

function disconnected(status: ThreadListStatus) {
  return status === "connecting" || status === "reconnecting" || status === "offline";
}

function transition(previous: Observation, next: State, now: number): Observation {
  const { listStatus: status, section } = next;
  const changed = status !== previous.listStatus;
  const newRun = next.runId !== undefined && next.runId !== previous.runId;
  const starting = changed && (status === "preparing" || status === "working");
  const beforeRunAt =
    (starting && previous.listStatus !== "preparing" && previous.listStatus !== "working") ||
    (newRun && previous.listStatus !== "preparing")
      ? previous.observedAt
      : previous.beforeRunAt;
  const returned =
    (section === "active" || section === "working") &&
    (previous.section === "snoozed" || previous.section === "settled");
  const attention =
    (next.actionablePlan && !previous.actionablePlan) ||
    (next.pendingGuestCount && !previous.pendingGuestCount) ||
    (changed &&
      (status === "approval" || status === "input" || status === "action" || status === "request"));
  const failed =
    (changed && (status === "limited" || status === "failed")) ||
    (next.runStatus === "failed" &&
      (previous.runStatus !== "failed" || next.runError !== previous.runError));
  let observedAt = previous.observedAt;
  let deadline: number | undefined;
  let graceCompletedAt: number | undefined;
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
    const nextCompletedMs = toSortableTimestamp(next.completedAt ?? undefined);
    const prevCompletedMs = toSortableTimestamp(previous.completedAt ?? undefined);
    const candidateCompletedAt =
      nextCompletedMs !== null && nextCompletedMs !== prevCompletedMs
        ? nextCompletedMs
        : previous.graceCompletedAt;
    deadline = previous.deadline ?? now + WORKING_EXIT_GRACE_MS;
    if (deadline <= now) {
      observedAt = candidateCompletedAt ?? deadline;
      deadline = undefined;
    } else {
      graceCompletedAt = candidateCompletedAt;
    }
  }
  // Background work can outlive an already visible completion. Hold only a new one.
  const completedAt = deadline === undefined ? next.completedAt : previous.completedAt;
  return { ...next, completedAt, observedAt, beforeRunAt, deadline, graceCompletedAt };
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
          ? {
              ...next,
              observedAt: undefined,
              beforeRunAt: undefined,
              deadline: undefined,
              graceCompletedAt: undefined,
            }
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
