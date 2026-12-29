import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  threadRuntimeCanArchive,
  type EnvironmentThreadShell as Thread,
} from "@t3tools/client-runtime/state/models";
import {
  executeAtomQuery,
  runAtomCommand,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  activeThreadSortKey,
  activeSortKeys,
  pinOrderKeyBetween,
} from "@t3tools/client-runtime/state/thread-sort";
import {
  isExpiredSnoozeRestoreFailure,
  nextSequence,
  planThreadUndo,
} from "@t3tools/client-runtime/state/thread-undo";
import { AuthOrchestrationOperateScope, AuthPinsWriteScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { sameThreadGroup, type ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { getMessages, mSource, msg } from "gt-react";
import {
  getClientSettings,
  isClientSettingsHydrated,
  subscribeClientSettings,
  subscribeClientSettingsHydration,
} from "../../hooks/useSettings";
import { refreshArchivedThreadsForEnvironment } from "../../lib/archivedThreadsState";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  getActiveSidebarProfile,
  getSidebarProfiles,
  resolveProfileIdForUndo,
  setSidebarProfileSubFilter,
  useSidebarActiveProfileStore,
} from "../../sidebarProfilesStore";
import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import {
  readEnvironmentThreadGroupsEnabled,
  readProjects,
  readThreadShell,
  readThreadShells,
  waitForThreadShell,
} from "../../state/entities";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentSummaries } from "../../state/presentation";
import { readEnvironmentScope } from "../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { waitForAtomValue } from "../../state/waitForAtomValue";
import { toastManager } from "../ui/toast";
import {
  restoreManualProjectOrderSnapshot,
  resumeManualProjectOrderSnapshots,
  type ManualProjectOrderSnapshot,
} from "./boringProjectOrder";
import { reservedBoringOrderKeys } from "./boringSidebarDrag";
import { selectSidebarProfile } from "./SidebarProfileBar";
import { loadSidebarMovements, saveSidebarMovements } from "./sidebarMovementStorage";

type Placement = {
  group: ThreadGroup | null;
  activeOrderKey: string | null;
  pinOrderKey: string | null;
  pinned: boolean;
  settled: boolean;
  archived: boolean;
  snoozedUntil: string | null;
};
type Member = {
  ref: ScopedThreadRef;
  projectId: Thread["projectId"];
  before: Placement;
  after: Placement;
  effectiveKey: string | undefined;
  unsettledAt: string | null;
  pinnedAt: string | null;
};
type Shelf =
  | "Pinned"
  | "Unpinned"
  | "Settled"
  | "Reopened"
  | "Snoozed"
  | "Woke"
  | "Archived"
  | "Unarchived";
type Action = Shelf | "Moved" | "Grouped" | "Ungrouped" | "Edited";
type Frame = { sequence: number; at: number; profileId: string | null } & (
  | { action: Action; members: Member[] }
  | { action: "Project"; snapshot: ManualProjectOrderSnapshot }
);
export type MovementNotice = {
  sequence: number;
  action: Frame["action"];
  count: number;
  confirmation: boolean;
  editedGroup?: ThreadGroup | null | undefined;
};

function placement(thread: Thread): Placement {
  return {
    group: thread.group ?? null,
    pinned: thread.pinnedAt != null,
    pinOrderKey: thread.pinOrderKey ?? null,
    activeOrderKey: thread.activeOrderKey ?? null,
    settled: thread.settledOverride === "settled",
    archived: thread.archivedAt != null,
    snoozedUntil: thread.snoozedUntil ?? null,
  };
}

function matches(a: Placement, b: Placement) {
  return (
    sameThreadGroup(a.group, b.group) &&
    a.pinned === b.pinned &&
    a.settled === b.settled &&
    a.archived === b.archived &&
    a.pinOrderKey === b.pinOrderKey &&
    a.activeOrderKey === b.activeOrderKey &&
    a.snoozedUntil === b.snoozedUntil
  );
}

const history: Frame[] = [];
const pending: Frame[] = [];
let queue = Promise.resolve();
let listener: ((notice: MovementNotice | null) => void) | undefined;
let unsubscribe: (() => void) | undefined;
let expiry: ReturnType<typeof setTimeout> | undefined;
let keepsAcrossRestarts = false;

function save() {
  if (keepsAcrossRestarts) saveSidebarMovements(history);
}

export function onMovementNotice(callback: (notice: MovementNotice | null) => void) {
  listener = callback;
}

export function clearSidebarMovements() {
  history.length = 0;
  clearTimeout(expiry);
  expiry = undefined;
  unsubscribe?.();
  unsubscribe = undefined;
  save();
  listener?.(null);
}

function clearWhenTurnedOff() {
  unsubscribe ??= subscribeClientSettings(() => {
    if (!getClientSettings().sidebarPersistentMovementUndo) clearSidebarMovements();
  });
}

/** Brings back the last session's undo history. Undo still skips anything that changed since. */
export function startSidebarMovementHistory(): void {
  let stopWaiting = () => {};
  const load = () => {
    if (keepsAcrossRestarts || !isClientSettingsHydrated()) return;
    stopWaiting();
    keepsAcrossRestarts = true;
    if (!getClientSettings().sidebarPersistentMovementUndo) {
      save();
      return;
    }
    const saved = loadSidebarMovements();
    const projectMoves = resumeManualProjectOrderSnapshots(
      saved.flatMap((movement) => (movement.action === "Project" ? [movement.snapshot] : [])),
    );
    for (const movement of saved) {
      const sequence = nextSequence();
      if (movement.action === "Project") {
        history.push({ ...movement, sequence, snapshot: projectMoves.shift()! });
      } else {
        history.push({
          ...movement,
          sequence,
          members: movement.members.map((member) => ({
            ...member,
            before: { ...member.before },
            after: { ...member.after },
            effectiveKey: member.effectiveKey,
          })),
        });
      }
    }
    if (history.length > 0) clearWhenTurnedOff();
  };
  stopWaiting = subscribeClientSettingsHydration(load);
  load();
}

function summary(frame: Frame, confirmation: boolean): MovementNotice {
  return {
    sequence: frame.sequence,
    action: frame.action,
    count: frame.action === "Project" ? 1 : frame.members.length,
    confirmation,
    editedGroup: frame.action === "Edited" ? frame.members[0]?.before.group : undefined,
  };
}

function push(frame: Frame) {
  const persistent = getClientSettings().sidebarPersistentMovementUndo;
  if (persistent && !unsubscribe) {
    if (expiry !== undefined) clearSidebarMovements();
    clearWhenTurnedOff();
  }
  if (!persistent) {
    if ((history.at(-1)?.sequence ?? 0) > frame.sequence) return;
    history.length = 0;
    clearTimeout(expiry);
    expiry = setTimeout(clearSidebarMovements, 5000);
  }
  const newer = history.findIndex((entry) => entry.sequence > frame.sequence);
  history.splice(newer < 0 ? history.length : newer, 0, frame);
  if (history.length > 200) history.shift();
  if (persistent) save();
  if (history.at(-1) === frame) listener?.(summary(frame, false));
}

export function recordProjectMovement(
  snapshot: ManualProjectOrderSnapshot,
  sequence = nextSequence(),
) {
  push({
    action: "Project",
    sequence,
    at: Date.now(),
    profileId: getActiveSidebarProfile()?.id ?? null,
    snapshot,
  });
}

// Only successful writes enter a frame. Never retain render closures, shells or draft data.
export function createSidebarMovement(action: Action) {
  const sequence = nextSequence();
  const profileId = getActiveSidebarProfile()?.id ?? null;
  const members = new Map<string, Member>();
  return {
    add(thread: Thread, change: Partial<Placement>, effectiveKey?: string) {
      const ref = scopeThreadRef(thread.environmentId, thread.id);
      const key = scopedThreadKey(ref);
      const before = placement(thread);
      const member = members.get(key) ?? {
        ref,
        before,
        after: before,
        projectId: thread.projectId,
        effectiveKey,
        unsettledAt: thread.unsettledAt ?? null,
        pinnedAt: thread.pinnedAt ?? null,
      };
      member.after = { ...member.after, ...change };
      if (change.activeOrderKey != null)
        member.effectiveKey ??= effectiveKey ?? activeThreadSortKey(thread);
      members.set(key, member);
    },
    commit() {
      const changed = [...members.values()].filter(
        (member) => !matches(member.before, member.after),
      );
      members.clear();
      if (changed.length) push({ action, sequence, at: Date.now(), profileId, members: changed });
    },
  };
}
export type SidebarMovement = ReturnType<typeof createSidebarMovement>;

export function recordGroupMovement(
  changes: readonly { thread: Thread; group: ThreadGroup | null }[],
  results: readonly AtomCommandResult<unknown, unknown>[],
  movement: SidebarMovement,
) {
  changes.forEach(({ thread, group }, index) => {
    if (results[index]?._tag === "Success") movement.add(thread, { group });
  });
  movement.commit();
}

export function captureShelfMovement(
  thread: Thread | null | undefined,
  action: Shelf,
  batch?: SidebarMovement,
  value?: string,
) {
  const movement = batch ?? createSidebarMovement(action);
  const changes = {
    Pinned: { pinned: true, pinOrderKey: value ?? null, settled: false, snoozedUntil: null },
    Unpinned: { pinned: false, pinOrderKey: null },
    Settled: {
      settled: true,
      pinned: false,
      pinOrderKey: null,
      activeOrderKey: null,
      snoozedUntil: null,
    },
    Reopened: { settled: false },
    Snoozed: { snoozedUntil: value ?? null },
    Woke: { snoozedUntil: null },
    Archived: { archived: true },
    Unarchived: { archived: false },
  };
  return <A extends AtomCommandResult<unknown, unknown>>(result: A) => {
    if (thread && result._tag === "Success") {
      movement.add(thread, changes[action]);
      if (!batch) movement.commit();
    }
    return result;
  };
}

const changesPinOnly = ({ before, after }: Member) =>
  matches(before, { ...after, pinned: before.pinned, pinOrderKey: before.pinOrderKey });

const isPinStep = ({ action }: Step) =>
  action === "pin" || action === "unpin" || action === "reorderPin";

function writable(ref: ScopedThreadRef, pinOnly: boolean) {
  return (
    appAtomRegistry
      .get(environmentSummaries.connectedEnvironmentIdsAtom)
      .includes(ref.environmentId) &&
    readEnvironmentScope(
      ref.environmentId,
      pinOnly ? AuthPinsWriteScope : AuthOrchestrationOperateScope,
    )
  );
}

async function currentThread(member: Member) {
  const { ref, after } = member;
  if (!after.archived) {
    const live = readThreadShell(ref);
    // Group and unarchive RPCs can resolve before their shell deltas arrive.
    if (!live && member.before.archived) {
      return (await waitForThreadShell(ref)) ? readThreadShell(ref) : null;
    }
    if (
      live &&
      !sameThreadGroup(member.before.group, after.group) &&
      sameThreadGroup(live.group, member.before.group)
    ) {
      await waitForAtomValue({
        registry: appAtomRegistry,
        atom: environmentThreadShells.threadShellAtom(ref),
        predicate: (t) => !t || !sameThreadGroup(t.group, member.before.group),
        timeoutMs: 5000,
      });
      return readThreadShell(ref);
    }
    return live;
  }
  const result = await executeAtomQuery(
    appAtomRegistry,
    orchestrationEnvironment.archivedShellSnapshot({
      environmentId: ref.environmentId,
      input: {},
    }),
    { refresh: true, reportFailure: false },
  );
  if (result._tag !== "Success") return null;
  const archived = result.value.threads.find((t) => t.id === ref.threadId);
  return archived ? presentThreadShell(ref.environmentId, archived) : null;
}

function restoreKey(member: Member, reservedKeys: Set<string>) {
  const original = member.effectiveKey;
  if (!original) return null;
  let key: string | null = original;
  if (reservedKeys.has(original)) {
    let upper: string | null = null;
    for (const other of reservedKeys) {
      if (other > original && (upper === null || other < upper)) upper = other;
    }
    key = pinOrderKeyBetween(original, upper);
  }
  if (key) reservedKeys.add(key);
  return key;
}

function reservedKeysForUndo() {
  const settings = getClientSettings();
  const all = readThreadShells();
  return reservedBoringOrderKeys(
    all,
    new Map(
      [...activeSortKeys(all)].map(([t, key]) => [
        scopedThreadKey(scopeThreadRef(t.environmentId, t.id)),
        key,
      ]),
    ),
    {
      now: Date.now(),
      groupEnabled: settings.boringSidebarThreadGroups,
      environmentGroupsEnabled: readEnvironmentThreadGroupsEnabled,
      floatOnStateChange: settings.boringSidebarFloatOnStateChange,
      floatGroupedOnStateChange: settings.boringSidebarFloatGroupedOnStateChange,
    },
  );
}

type Step =
  | ReturnType<typeof planThreadUndo>[number]
  | { action: "settle" | "unpin" | "archive" | "unarchive" }
  | { action: "reorderPin"; orderKey: string }
  | { action: "group"; group: ThreadGroup | null; expectedGroup: ThreadGroup | null };

function restoreSteps(member: Member, activeKey: string | null): Step[] {
  const { before, after, unsettledAt } = member;
  if (after.archived !== before.archived)
    return [{ action: after.archived ? "unarchive" : "archive" }];
  const steps: Step[] = [];
  const source = { ...before, pinnedAt: before.pinned ? member.pinnedAt : null, unsettledAt };
  if (after.settled && !before.settled) {
    steps.push(...planThreadUndo("settle", source));
  } else if (before.settled && !after.settled) {
    steps.push({ action: "settle" });
  } else {
    const resetPin =
      before.pinned && after.pinned && before.pinOrderKey === null && after.pinOrderKey !== null;
    if (after.pinned && (!before.pinned || resetPin)) steps.push({ action: "unpin" });
    if (before.activeOrderKey !== after.activeOrderKey && activeKey !== null)
      steps.push({ action: "reorderActive", orderKey: activeKey });
    if (before.pinned && (!after.pinned || resetPin)) {
      steps.push(...planThreadUndo("unpin", source));
    } else if (before.pinOrderKey !== after.pinOrderKey && before.pinOrderKey !== null) {
      steps.push({ action: "reorderPin", orderKey: before.pinOrderKey });
    }
    if (
      before.snoozedUntil !== after.snoozedUntil &&
      !steps.some((step) => step.action === "snooze") &&
      (after.snoozedUntil !== null ||
        (before.snoozedUntil !== null && !isExpiredSnoozeRestoreFailure(null, before.snoozedUntil)))
    )
      steps.push(...planThreadUndo("snooze", source));
  }
  if (!sameThreadGroup(before.group, after.group))
    steps.push({ action: "group", group: before.group, expectedGroup: after.group });
  return steps;
}

// Dispatch directly through the same authorized atom commands, bypassing all recording hooks.
async function dispatch(ref: ScopedThreadRef, step: Step) {
  if (!writable(ref, isPinStep(step))) return false;
  const { environmentId, threadId } = ref;
  const target = { environmentId, input: { threadId } };
  const options = { reportFailure: false };
  const result = await (() => {
    switch (step.action) {
      case "group":
        return runAtomCommand(
          appAtomRegistry,
          threadEnvironment.setGroup,
          {
            environmentId,
            input: { threadId, group: step.group, expectedGroup: step.expectedGroup },
          },
          options,
        );
      case "pin":
        return runAtomCommand(
          appAtomRegistry,
          threadEnvironment.pin,
          {
            environmentId,
            input: { threadId, ...(step.orderKey != null ? { orderKey: step.orderKey } : {}) },
          },
          options,
        );
      case "unsettle":
        return runAtomCommand(
          appAtomRegistry,
          threadEnvironment.unsettle,
          {
            environmentId,
            input: {
              threadId,
              reason: "user",
              restoreUnsettledAt: step.restoreUnsettledAt ?? null,
            },
          },
          options,
        );
      case "snooze":
        return runAtomCommand(
          appAtomRegistry,
          threadEnvironment.snooze,
          { environmentId, input: { threadId, snoozedUntil: step.snoozedUntil } },
          options,
        );
      case "unsnooze":
        return runAtomCommand(
          appAtomRegistry,
          threadEnvironment.unsnooze,
          { environmentId, input: { threadId, reason: "user" } },
          options,
        );
      case "reorderActive":
      case "reorderPin":
        return runAtomCommand(
          appAtomRegistry,
          threadEnvironment[step.action],
          { environmentId, input: { threadId, orderKey: step.orderKey } },
          options,
        );
      case "settle":
      case "unpin":
      case "archive":
      case "unarchive":
        return runAtomCommand(appAtomRegistry, threadEnvironment[step.action], target, options);
    }
  })();
  if (result._tag !== "Success") return false;
  if (step.action === "archive" || step.action === "unarchive") {
    refreshArchivedThreadsForEnvironment(environmentId);
    if (step.action === "unarchive") return waitForThreadShell(ref);
  }
  if (step.action === "group") {
    return waitForAtomValue({
      registry: appAtomRegistry,
      atom: environmentThreadShells.threadShellAtom(ref),
      predicate: (t) => t != null && sameThreadGroup(t.group, step.group),
      timeoutMs: 5000,
    });
  }
  return true;
}

async function restoreMember(member: Member, sequence: number, reserved: () => Set<string>) {
  const { ref, before, after } = member;
  if (!writable(ref, changesPinOnly(member))) return false;
  const live = await currentThread(member);
  if (
    !live ||
    live.deletedAt != null ||
    live.projectId !== member.projectId ||
    (before.archived && !threadRuntimeCanArchive(live.runtime)) ||
    (!sameThreadGroup(before.group, after.group) &&
      !readEnvironmentThreadGroupsEnabled(ref.environmentId))
  )
    return false;
  const livePlacement = placement(live);
  const inheritedGroupSnooze =
    before.snoozedUntil === null &&
    after.snoozedUntil === null &&
    after.group !== null &&
    !sameThreadGroup(before.group, after.group) &&
    live.snoozedUntil !== null &&
    matches(livePlacement, { ...after, snoozedUntil: live.snoozedUntil });
  if (!inheritedGroupSnooze && !matches(livePlacement, after)) return false;
  const onlySnoozeChange =
    before.archived === after.archived &&
    before.settled === after.settled &&
    before.pinned === after.pinned &&
    before.pinOrderKey === after.pinOrderKey &&
    before.activeOrderKey === after.activeOrderKey &&
    sameThreadGroup(before.group, after.group) &&
    before.snoozedUntil !== after.snoozedUntil;
  if (onlySnoozeChange) {
    if (
      after.snoozedUntil === null
        ? before.snoozedUntil !== null && isExpiredSnoozeRestoreFailure(null, before.snoozedUntil)
        : isExpiredSnoozeRestoreFailure(null, after.snoozedUntil)
    )
      return false;
  }
  const effectiveMember =
    inheritedGroupSnooze &&
    live.snoozedUntil !== null &&
    !isExpiredSnoozeRestoreFailure(null, live.snoozedUntil)
      ? { ...member, after: { ...after, snoozedUntil: live.snoozedUntil } }
      : member;
  const reorder =
    before.activeOrderKey !== after.activeOrderKey && !after.settled && !before.settled;
  const key = reorder ? (before.activeOrderKey ?? restoreKey(member, reserved())) : null;
  if (reorder && !key) return false;
  for (const step of restoreSteps(effectiveMember, key)) {
    if (!(await dispatch(ref, step))) return false;
  }
  // Restoring a previously implied position necessarily materializes a key on the server.
  if (key && before.activeOrderKey === null) {
    let expected = before;
    for (const frame of [...pending, ...history.toReversed()]) {
      if (frame.action === "Project" || frame.sequence >= sequence) continue;
      const previous = frame.members.find((m) => scopedThreadKey(m.ref) === scopedThreadKey(ref));
      if (!previous) continue;
      if (!matches(previous.after, expected)) break;
      previous.after.activeOrderKey = key;
      if (previous.before.activeOrderKey !== null || previous.before.settled) break;
      expected = { ...previous.before };
      previous.before.activeOrderKey = key;
    }
  }
  return true;
}

async function restore(frame: Frame) {
  if (frame.action === "Project") return restoreManualProjectOrderSnapshot(frame.snapshot);
  let reserved: Set<string> | undefined;
  let complete = true;
  for (const member of frame.members) {
    try {
      if (
        !(await restoreMember(member, frame.sequence, () => (reserved ??= reservedKeysForUndo())))
      )
        complete = false;
    } catch {
      complete = false;
    }
  }
  return complete;
}

export function latestMovementSequence() {
  return history.at(-1)?.sequence ?? 0;
}

function restoreProfileForUndoFrame(frame: Frame) {
  const settings = getClientSettings();
  if (!settings.sidebarProfilesEnabled) return;
  const projectGroups = buildSidebarProjectSnapshots(
    {
      projects: readProjects(),
      settings: selectProjectGroupingSettings(settings),
      groupScratchProjects: true,
      primaryEnvironmentId: appAtomRegistry.get(primaryEnvironmentIdAtom),
      resolveEnvironmentLabel: () => null,
    },
    mSource,
  );
  const firstMember = frame.action === "Project" ? undefined : frame.members[0];
  const decision = resolveProfileIdForUndo({
    enabled: settings.sidebarProfilesEnabled,
    profiles: getSidebarProfiles(),
    activeProfileId: getActiveSidebarProfile()?.id ?? null,
    recordedProfileId: frame.profileId,
    projectGroups,
    thread: firstMember
      ? { environmentId: firstMember.ref.environmentId, projectId: firstMember.projectId }
      : undefined,
  });
  if (decision) {
    selectSidebarProfile(decision.switchTo);
    return;
  }
  if (useSidebarActiveProfileStore.getState().profileSubFilter !== null) {
    setSidebarProfileSubFilter(null);
  }
}

export function undoSidebarMovement(): Promise<void> | undefined {
  const frame = history.pop();
  if (!frame) return;
  clearTimeout(expiry);
  expiry = undefined;
  pending.push(frame);
  save();
  listener?.(null);
  queue = queue.then(async () => {
    pending.shift();
    if (await restore(frame).catch(() => false)) {
      restoreProfileForUndoFrame(frame);
      listener?.(summary(frame, true));
    } else {
      const m = await getMessages();
      toastManager.add({
        type: "info",
        title: m(msg("Could not undo all changes. Check the sidebar and your connection.")),
      });
    }
    // Undoing can give older movements the position it materialized.
    save();
  });
  return queue;
}

export function runSidebarBatch<T>(
  action: Shelf,
  targets: readonly T[],
  apply: (target: T, movement: SidebarMovement) => Promise<void> | undefined,
) {
  const movement = createSidebarMovement(action);
  void Promise.allSettled(targets.map((t) => apply(t, movement))).then(movement.commit);
}
