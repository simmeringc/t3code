import type { EnvironmentThreadShell as Thread } from "@t3tools/client-runtime/state/models";
import { resolveBoringFolderEffectiveSortKey } from "@t3tools/client-runtime/state/boring-folder-order";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { useThreadUndoNotice } from "../../hooks/showThreadUndoNotice";
import {
  __setClientSettingsForTests,
  getClientSettings,
  updateClientSettings,
} from "../../hooks/useSettings";
import * as announcements from "../../lib/announce";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import * as entities from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentSummaries } from "../../state/presentation";
import * as session from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import * as waits from "../../state/waitForAtomValue";
import { makeThreadFixture } from "../../test-fixtures";
import { useUiStateStore } from "../../uiStateStore";
import { toastManager } from "../ui/toast";
import { commitManualProjectOrder, invalidateManualProjectOrderUndo } from "./boringProjectOrder";
import {
  captureShelfMovement,
  clearSidebarMovements,
  createSidebarMovement,
  latestMovementSequence,
  recordProjectMovement,
  recordGroupMovement,
  startSidebarMovementHistory,
  undoSidebarMovement,
} from "./sidebarMovementUndo";
import { loadSidebarMovements, saveSidebarMovements } from "./sidebarMovementStorage";

const thread: Thread = makeThreadFixture({ title: "Confidential" });
const time = "2099-06-01T12:00:00.000Z";
const success = AsyncResult.success(undefined);
const receipt = () => Effect.succeed({ sequence: 1 });
const connected = environmentSummaries.connectedEnvironmentIdsAtom;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", {
    desktopBridge: { setClientSettings: vi.fn().mockResolvedValue(undefined) },
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    sidebarManualProjectOrder: ["a", "b"],
  });
  appAtomRegistry.ensureNode(connected).setInitialValue([thread.environmentId]);
  vi.spyOn(session, "readEnvironmentScope").mockReturnValue(true);
  vi.spyOn(entities, "readEnvironmentThreadGroupsEnabled").mockReturnValue(true);
  vi.spyOn(entities, "readThreadShells").mockReturnValue([]);
  vi.spyOn(entities, "readThreadShell").mockReturnValue(thread);
  vi.spyOn(announcements, "announce").mockImplementation(() => {});
  vi.spyOn(toastManager, "add").mockReturnValue("toast");
});
afterEach(() => {
  clearSidebarMovements();
  appAtomRegistry.refresh(connected);
  useUiStateStore.setState({ projectOrder: [] });
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function move(from: string | null, to: string, key?: string) {
  const frame = createSidebarMovement("Moved");
  frame.add({ ...thread, activeOrderKey: from }, { activeOrderKey: to }, key);
  frame.commit();
}

it("evicts only the oldest movement at 201, even after the footer has faded", async () => {
  for (let i = 0; i < 201; i++) move("key" + i, "current");
  await vi.advanceTimersByTimeAsync(5001);
  expect(useThreadUndoNotice.getState().movement).toBeNull();
  appAtomRegistry.ensureNode(connected).setInitialValue([thread.environmentId]);
  vi.mocked(entities.readThreadShell).mockReturnValue({ ...thread, activeOrderKey: "current" });
  const write = vi.spyOn(threadEnvironment.reorderActive, "run").mockImplementation(receipt);
  for (let i = 0; i < 200; i++) await undoSidebarMovement();
  expect(write).toHaveBeenCalledTimes(200);
  expect(write.mock.calls[0]![1].input.orderKey).toBe("key200");
  expect(write.mock.calls.at(-1)![1].input.orderKey).toBe("key1");
  expect(undoSidebarMovement()).toBeUndefined();
});

it("clears the session on opt-out and expires new movements after five seconds", async () => {
  move("a", "b");
  await updateClientSettings({ sidebarPersistentMovementUndo: false });
  expect(latestMovementSequence()).toBe(0);
  move("b", "c");
  vi.advanceTimersByTime(4999);
  expect(latestMovementSequence()).toBeGreaterThan(0);
  vi.advanceTimersByTime(1);
  expect(undoSidebarMovement()).toBeUndefined();
});

it("serializes rapid taps, including an implied-key move after a group change, without recording the inverse", async () => {
  const group = { id: "g", name: "Private group" };
  const grouped = { ...thread, group };
  const effective = resolveBoringFolderEffectiveSortKey(thread, {
    now: Date.parse(time),
    floatOnStateChange: false,
    groupEnabled: true,
  });
  const batch = createSidebarMovement("Grouped");
  batch.add(thread, { group });
  batch.commit();
  const move = createSidebarMovement("Moved");
  move.add(grouped, { activeOrderKey: "f" }, effective);
  move.commit();
  vi.mocked(entities.readThreadShell).mockReturnValue({ ...grouped, activeOrderKey: "f" });
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  vi.spyOn(threadEnvironment.reorderActive, "run").mockImplementation((_, { input }) =>
    Effect.promise(async () => {
      started.resolve();
      await release.promise;
      expect(input.orderKey).toBe(effective);
      vi.mocked(entities.readThreadShell).mockReturnValue({
        ...grouped,
        activeOrderKey: input.orderKey,
      });
      return { sequence: 1 };
    }),
  );
  vi.spyOn(waits, "waitForAtomValue").mockResolvedValue(true);
  const setGroup = vi.spyOn(threadEnvironment.setGroup, "run").mockImplementation(receipt);
  const one = undoSidebarMovement(),
    two = undoSidebarMovement();
  await started.promise;
  expect(setGroup).not.toHaveBeenCalled();
  release.resolve();
  await Promise.all([one, two]);
  expect(setGroup.mock.calls[0]?.[1].input).toMatchObject({ group: null, expectedGroup: group });
  expect(latestMovementSequence()).toBe(0);
  expect(toastManager.add).not.toHaveBeenCalled();
  expect(announcements.announce).toHaveBeenCalledWith(
    expect.stringContaining("Undid"),
    "thread-undo-notice",
  );
  expect(JSON.stringify(vi.mocked(announcements.announce).mock.calls)).not.toMatch(
    /Private group|Confidential/,
  );
  vi.advanceTimersByTime(3000);
  expect(useThreadUndoNotice.getState().movement).toBeNull();
});

it("reserves order keys from other folders before restoring a null active key", async () => {
  vi.mocked(entities.readThreadShell).mockReturnValue({ ...thread, activeOrderKey: "h" });
  vi.mocked(entities.readThreadShells).mockReturnValue(
    ["b", "c"].map((activeOrderKey) => ({
      ...thread,
      id: ThreadId.make(activeOrderKey),
      activeOrderKey,
    })),
  );
  const write = vi.spyOn(threadEnvironment.reorderActive, "run").mockImplementation(receipt);
  move(null, "h", "b");
  await undoSidebarMovement();
  const actual = write.mock.calls[0]![1].input.orderKey;
  expect(actual > "b" && actual < "c").toBe(true);
});

it("restores both project settings in order and refuses a newer generation", async () => {
  const original = getClientSettings();
  recordProjectMovement(await commitManualProjectOrder(["b", "a"]));
  recordProjectMovement(await commitManualProjectOrder(["a", "b"]));
  await undoSidebarMovement();
  expect(getClientSettings().sidebarManualProjectOrder).toEqual(["b", "a"]);
  await undoSidebarMovement();
  expect(getClientSettings()).toMatchObject({
    sidebarProjectSortOrder: original.sidebarProjectSortOrder,
    sidebarManualProjectOrder: ["a", "b"],
  });
  recordProjectMovement(await commitManualProjectOrder(["b", "a"]));
  invalidateManualProjectOrderUndo();
  await undoSidebarMovement();
  expect(getClientSettings().sidebarManualProjectOrder).toEqual(["b", "a"]);
  expect(toastManager.add).toHaveBeenCalledOnce();
});

it("reverses group add, move, edit and ungroup in one checked frame per submission", async () => {
  const a: ThreadGroup = {
    id: "a",
    name: "First",
    icon: { kind: "lucide", name: "flag", color: "rose" },
  };
  const b = { id: "b", name: "Second" };
  const edited: ThreadGroup = {
    ...b,
    name: "New",
    icon: { kind: "monogram", text: "N", color: "teal" },
  };
  const setGroup = vi.spyOn(threadEnvironment.setGroup, "run").mockImplementation(receipt);
  vi.spyOn(waits, "waitForAtomValue").mockResolvedValue(true);
  const states = [null, a, b, edited, null];
  for (const [i, group] of states.slice(1).entries()) {
    const previous = states[i]!;
    const targets = [thread, { ...thread, id: ThreadId.make("second") }].map((t) => ({
      ...t,
      group: previous,
    }));
    recordGroupMovement(
      targets.map((t) => ({ thread: t, group })),
      [success, success],
      createSidebarMovement(group === edited ? "Edited" : "Grouped"),
    );
    vi.mocked(entities.readThreadShell).mockImplementation((ref) => ({
      ...thread,
      id: ref.threadId,
      group,
    }));
    await undoSidebarMovement();
    if (group === edited) {
      await vi.advanceTimersByTimeAsync(0);
      expect(announcements.announce).toHaveBeenCalledWith(
        "Undid edit to Second",
        "thread-undo-notice",
      );
    }
    expect(setGroup).toHaveBeenCalledTimes(2);
    expect(setGroup.mock.calls.map((call) => call[1].input)).toEqual(
      targets.map((t) => ({ threadId: t.id, group: previous, expectedGroup: group })),
    );
    expect(latestMovementSequence()).toBe(0);
    setGroup.mockClear();
  }
});

it("restores pin, unpin, settle, reopen, snooze and wake, including dependent placement writes", async () => {
  const pinned = { ...thread, pinnedAt: thread.createdAt, pinOrderKey: "d" };
  const snoozed = { ...thread, snoozedUntil: time };
  const settled = { ...thread, settledOverride: "settled" as const };
  const writes: string[] = [];
  for (const action of [
    "pin",
    "unpin",
    "settle",
    "unsettle",
    "snooze",
    "unsnooze",
    "reorderActive",
    "reorderPin",
  ] as const)
    vi.spyOn(threadEnvironment[action], "run").mockImplementation(() => {
      writes.push(action);
      return receipt();
    });
  const cases = [
    ["Pinned", thread, pinned, ["unpin"], "d"],
    ["Unpinned", pinned, thread, ["pin"]],
    [
      "Settled",
      { ...pinned, activeOrderKey: "a", snoozedUntil: time },
      settled,
      ["unsettle", "reorderActive", "pin", "snooze"],
    ],
    ["Reopened", settled, thread, ["settle"]],
    ["Snoozed", thread, snoozed, ["unsnooze"], time],
    ["Woke", snoozed, thread, ["snooze"]],
  ] as const;
  for (const [action, before, live, expected, value] of cases) {
    vi.mocked(entities.readThreadShell).mockReturnValue(live);
    captureShelfMovement(before, action, undefined, value)(success);
    await undoSidebarMovement();
    expect(writes.splice(0)).toEqual(expected);
  }
  const movement = createSidebarMovement("Moved");
  movement.add({ ...pinned, pinOrderKey: "a" }, { pinOrderKey: "d" });
  movement.commit();
  vi.mocked(entities.readThreadShell).mockReturnValue(pinned);
  await undoSidebarMovement();
  expect(writes).toEqual(["reorderPin"]);
  expect(vi.mocked(threadEnvironment.reorderPin.run).mock.calls[0]![1].input.orderKey).toBe("a");
});

it("rechecks the archive snapshot before undoing an archive and can reverse unarchive", async () => {
  const archived = makeThreadFixture({ archivedAt: thread.createdAt });
  vi.spyOn(orchestrationEnvironment, "archivedShellSnapshot").mockReturnValue(
    Atom.make(
      AsyncResult.success({
        threads: [archived.source],
        projects: [],
        schemaVersion: 1,
        snapshotSequence: 1,
      }),
    ),
  );
  vi.spyOn(entities, "waitForThreadShell").mockResolvedValue(true);
  const unarchive = vi.spyOn(threadEnvironment.unarchive, "run").mockImplementation(receipt);
  const archive = vi.spyOn(threadEnvironment.archive, "run").mockImplementation(receipt);
  captureShelfMovement(thread, "Archived")(success);
  await undoSidebarMovement();
  expect(unarchive).toHaveBeenCalledOnce();
  captureShelfMovement(archived, "Unarchived")(success);
  await undoSidebarMovement();
  expect(archive).toHaveBeenCalledOnce();
});

it("skips expired wakes, deletion, changed groups, lost permission and offline members while restoring valid rows", async () => {
  const write = vi.spyOn(threadEnvironment.unpin, "run").mockImplementation(receipt);
  const snooze = vi.spyOn(threadEnvironment.snooze, "run").mockImplementation(receipt);
  const batch = createSidebarMovement("Pinned");
  for (const id of ["deleted", "other", "valid"])
    captureShelfMovement({ ...thread, id: ThreadId.make(id) }, "Pinned", batch)(success);
  batch.commit();
  vi.mocked(entities.readThreadShell).mockImplementation((ref) => ({
    ...thread,
    id: ref.threadId,
    pinnedAt: thread.createdAt,
    deletedAt: ref.threadId === "deleted" ? time : null,
    group: ref.threadId === "other" ? { id: "new", name: "Other" } : null,
  }));
  await undoSidebarMovement();
  expect(write).toHaveBeenCalledOnce();
  expect(write.mock.calls[0]![1].input.threadId).toBe("valid");
  vi.mocked(entities.readThreadShell).mockReturnValue(thread);
  captureShelfMovement({ ...thread, snoozedUntil: "2020-01-01T00:00:00.000Z" }, "Woke")(success);
  await undoSidebarMovement();
  vi.mocked(session.readEnvironmentScope).mockReturnValue(false);
  captureShelfMovement({ ...thread, snoozedUntil: time }, "Woke")(success);
  await undoSidebarMovement();
  vi.mocked(session.readEnvironmentScope).mockReturnValue(true);
  appAtomRegistry.ensureNode(connected).setInitialValue([]);
  captureShelfMovement({ ...thread, snoozedUntil: time }, "Woke")(success);
  await undoSidebarMovement();
  expect(snooze).not.toHaveBeenCalled();
  expect(toastManager.add).toHaveBeenCalledTimes(4);
});

it("ignores read and visit metadata when recording and validating moves", async () => {
  const batch = createSidebarMovement("Moved");
  batch.add({ ...thread, lastVisitedAt: time }, {});
  batch.commit();
  expect(latestMovementSequence()).toBe(0);
  const write = vi.spyOn(threadEnvironment.reorderActive, "run").mockImplementation(receipt);
  move("b", "c");
  vi.mocked(entities.readThreadShell).mockReturnValue({
    ...thread,
    activeOrderKey: "c",
    lastVisitedAt: time,
  });
  await undoSidebarMovement();
  expect(write).toHaveBeenCalledOnce();
});

it("undoes settling, pinning, and re-snoozing threads with expired historical snoozedUntil", async () => {
  const pastWake = "2020-01-01T00:00:00.000Z";
  const unsettle = vi.spyOn(threadEnvironment.unsettle, "run").mockImplementation(receipt);
  const unpin = vi.spyOn(threadEnvironment.unpin, "run").mockImplementation(receipt);
  const unsnooze = vi.spyOn(threadEnvironment.unsnooze, "run").mockImplementation(receipt);
  const snooze = vi.spyOn(threadEnvironment.snooze, "run").mockImplementation(receipt);

  // Settle a previously-woken thread (past snoozedUntil) → Cmd+Z un-settles without re-snoozing.
  captureShelfMovement({ ...thread, snoozedUntil: pastWake }, "Settled")(success);
  vi.mocked(entities.readThreadShell).mockReturnValue({
    ...thread,
    settledOverride: "settled",
    snoozedUntil: null,
  });
  await undoSidebarMovement();
  expect(unsettle).toHaveBeenCalledOnce();
  expect(snooze).not.toHaveBeenCalled();

  // Pin a previously-woken thread (past snoozedUntil) → Cmd+Z unpins without redundant unsnooze.
  captureShelfMovement({ ...thread, snoozedUntil: pastWake }, "Pinned")(success);
  vi.mocked(entities.readThreadShell).mockReturnValue({
    ...thread,
    pinnedAt: thread.createdAt,
    snoozedUntil: null,
  });
  await undoSidebarMovement();
  expect(unpin).toHaveBeenCalledOnce();
  expect(unsnooze).not.toHaveBeenCalled();

  // Re-snooze a previously-woken thread → Cmd+Z unsnoozes back to active.
  captureShelfMovement({ ...thread, snoozedUntil: pastWake }, "Snoozed", undefined, time)(success);
  vi.mocked(entities.readThreadShell).mockReturnValue({ ...thread, snoozedUntil: time });
  await undoSidebarMovement();
  expect(unsnooze).toHaveBeenCalledOnce();
  expect(snooze).not.toHaveBeenCalled();
  expect(toastManager.add).not.toHaveBeenCalled();
});

it("undoes settling or pinning a snoozed thread cleanly even after its prior wake time elapses", async () => {
  const expiredWake = "2020-01-01T00:00:00.000Z";
  const unsettle = vi.spyOn(threadEnvironment.unsettle, "run").mockImplementation(receipt);
  const unpin = vi.spyOn(threadEnvironment.unpin, "run").mockImplementation(receipt);
  const snooze = vi.spyOn(threadEnvironment.snooze, "run").mockImplementation(receipt);
  const unsnooze = vi.spyOn(threadEnvironment.unsnooze, "run").mockImplementation(receipt);

  captureShelfMovement({ ...thread, snoozedUntil: expiredWake }, "Settled")(success);
  vi.mocked(entities.readThreadShell).mockReturnValue({
    ...thread,
    settledOverride: "settled",
    snoozedUntil: null,
  });
  await undoSidebarMovement();
  expect(unsettle).toHaveBeenCalledOnce();

  captureShelfMovement({ ...thread, snoozedUntil: expiredWake }, "Pinned")(success);
  vi.mocked(entities.readThreadShell).mockReturnValue({
    ...thread,
    pinnedAt: thread.createdAt,
    snoozedUntil: null,
  });
  await undoSidebarMovement();
  expect(unpin).toHaveBeenCalledOnce();
  expect(snooze).not.toHaveBeenCalled();
  expect(unsnooze).not.toHaveBeenCalled();
  expect(toastManager.add).not.toHaveBeenCalled();
});

it("undoes joining a snoozed group by unsnoozing and removing the server-inherited group", async () => {
  const group = { id: "snoozed-group", name: "Snoozed Group" };
  const unsnooze = vi.spyOn(threadEnvironment.unsnooze, "run").mockImplementation(receipt);
  const setGroup = vi.spyOn(threadEnvironment.setGroup, "run").mockImplementation(receipt);
  vi.spyOn(waits, "waitForAtomValue").mockResolvedValue(true);
  const batch = createSidebarMovement("Grouped");
  recordGroupMovement([{ thread, group }], [success], batch);

  vi.mocked(entities.readThreadShell).mockReturnValue({
    ...thread,
    group,
    snoozedUntil: time,
  });
  await undoSidebarMovement();
  expect(unsnooze).toHaveBeenCalledOnce();
  expect(setGroup).toHaveBeenCalledOnce();
  expect(setGroup.mock.calls[0]![1].input).toMatchObject({
    threadId: thread.id,
    group: null,
    expectedGroup: group,
  });
  expect(toastManager.add).not.toHaveBeenCalled();
});

it("undoes movements saved by the last session, newest first, and forgets stale ones", async () => {
  const stored = new Map<string, string>();
  vi.stubGlobal("window", {
    desktopBridge: { setClientSettings: vi.fn().mockResolvedValue(undefined) },
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
    dispatchEvent: () => true,
  });
  const placement = {
    group: null,
    activeOrderKey: "a",
    pinOrderKey: null,
    pinned: false,
    settled: false,
    archived: false,
    snoozedUntil: null,
  };
  const movement = (at: number, from: string) => ({
    at,
    profileId: null,
    action: "Moved" as const,
    members: [
      {
        ref: { environmentId: thread.environmentId, threadId: thread.id },
        projectId: thread.projectId,
        before: { ...placement, activeOrderKey: from },
        after: { ...placement, activeOrderKey: "z" },
        unsettledAt: null,
        pinnedAt: null,
      },
    ],
  });
  const now = Date.parse("2026-01-02T00:00:00.000Z");
  vi.setSystemTime(now);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    sidebarProjectSortOrder: "manual",
    sidebarManualProjectOrder: ["b", "a"],
  });
  saveSidebarMovements([
    movement(now - 25 * 60 * 60 * 1000, "stale"),
    movement(now - 1000, "b"),
    {
      at: now,
      profileId: null,
      action: "Project",
      snapshot: {
        previous: { sidebarProjectSortOrder: "manual", sidebarManualProjectOrder: ["a", "b"] },
        order: ["b", "a"],
        generation: 9,
        previousGeneration: 8,
      },
    },
  ]);
  startSidebarMovementHistory();

  await undoSidebarMovement();
  expect(getClientSettings().sidebarManualProjectOrder).toEqual(["a", "b"]);
  expect(loadSidebarMovements()).toHaveLength(1);

  vi.mocked(entities.readThreadShell).mockReturnValue({ ...thread, activeOrderKey: "z" });
  const write = vi.spyOn(threadEnvironment.reorderActive, "run").mockImplementation(receipt);
  await undoSidebarMovement();
  expect(write.mock.calls[0]![1].input.orderKey).toBe("b");
  expect(undoSidebarMovement()).toBeUndefined();
  expect(loadSidebarMovements()).toEqual([]);
});
