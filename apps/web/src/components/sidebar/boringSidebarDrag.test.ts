import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { orderBoringFolderBlocks } from "@t3tools/client-runtime/state/boring-folder-order";
import type { EnvironmentThreadShell as Thread } from "@t3tools/client-runtime/state/models";
import { activeOrderKeyAt, pinOrderKeyBetween } from "@t3tools/client-runtime/state/thread-sort";
import { ThreadId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { makeThreadFixture } from "../../test-fixtures";
import { sidebarMarkerId, type SidebarListItem } from "../Sidebar.logic";
import { projectBoringFolder } from "./boringSidebarProjection";
import {
  boringMoveNeighbor,
  beforeGroup,
  indexBoringFolders,
  isBoringOptimisticDropReleased,
  planBoringFolderDrop,
  recoverBoringDrop,
  reservedBoringOrderKeys,
  resolveBoringDropTarget,
  ungroupedSlot,
} from "./boringSidebarDrag";

const key = (t: Thread) => scopedThreadKey(scopeThreadRef(t.environmentId, t.id));
const manualOrder = { now: Date.parse("2026-09-01T00:00:00Z"), floatOnStateChange: false };
const row = (id: string, activeOrderKey: string, groupId?: string): Thread => ({
  ...makeThreadFixture({ id: ThreadId.make(id) }),
  activeOrderKey,
  group: groupId ? { id: groupId, name: groupId } : null,
});
function setup(threads: Thread[], groupEnabled = true, folderKey = "one", ordering = manualOrder) {
  const folder = projectBoringFolder({
    folderKey,
    folderRowId: "folder:" + folderKey,
    threads,
    context: [],
    manualOrder: ordering,
    collapsed: false,
    singleProject: true,
    showAll: true,
    collapsedGroups: new Set(["folder:one:closed"]),
    routeRowThreadKey: null,
    groupEnabled,
    environmentGroupsEnabled: () => true,
  });
  const allThreadByKey = new Map(threads.map((t) => [key(t), t]));
  const writable = new Set(allThreadByKey.keys());
  const reservedKeys = new Set(threads.map((t) => t.activeOrderKey!));
  const plan = (activeKey: string, overId: string) =>
    planBoringFolderDrop({
      activeKey,
      overId,
      folder,
      manualOrder: ordering,
      allThreadByKey,
      writable,
      reservedKeys,
      groupsEnabled: () => groupEnabled,
    });
  return { folder, allThreadByKey, writable, reservedKeys, plan };
}

it.each(["join", "reorder"] as const)(
  "preserves both neighbors of a floated group on %s",
  (action) => {
    const ordering = { ...manualOrder, floatOnStateChange: true };
    const moved = "2026-08-31T00:00:00.000Z";
    const now = "2026-09-01T00:00:00.000Z";
    const placed = (id: string, orderKey: string, group?: string) => ({
      ...row(id, orderKey, group),
      activeOrderAt: moved,
      createdAt: "2026-08-01T00:00:00.000Z",
    });
    const g1 = { ...placed("G1", "d", "G"), latestUserAuthoredMessageAt: now };
    const g2 = placed("G2", "w", "G");
    const c = placed("C", "h");
    const threads = [placed("A", "b"), g1, g2, placed("B", "f"), c];
    const { folder, plan } = setup(threads, true, "one", ordering);
    expect(folder.visibleThreads.map((t) => t.id)).toEqual(["A", "G1", "G2", "B", "C"]);
    const active = action === "join" ? c : g2;
    const drop = plan(key(active), action === "join" ? folder.outlines[0]!.id : key(g1))!;
    const writes = new Map(drop.plan.assignments.map((a) => [a.id, a.orderKey]));
    for (const orderKey of writes.values()) expect(orderKey > "b" && orderKey < "f").toBe(true);
    const updated = threads.map((t) => ({
      ...t,
      ...(writes.has(key(t)) ? { activeOrderAt: now, activeOrderKey: writes.get(key(t))! } : {}),
      ...(t === active && drop.group ? { group: drop.group.to } : {}),
    }));
    expect(setup(updated, true, "one", ordering).folder.visibleThreads.map((t) => t.id)).toEqual(
      action === "join" ? ["A", "C", "G1", "G2", "B"] : ["A", "G2", "G1", "B", "C"],
    );
  },
);

it("reserves the flat effective key when a saved group is hidden locally or on its machine", () => {
  const thread = {
    ...row("member", "w", "G"),
    activeOrderAt: "2026-08-31T00:00:00.000Z",
    latestUserAuthoredMessageAt: "2026-09-01T00:00:00.000Z",
  };
  for (const groupEnabled of [true, false]) {
    const options = {
      ...manualOrder,
      groupEnabled,
      environmentGroupsEnabled: () => !groupEnabled,
      floatOnStateChange: true,
      floatGroupedOnStateChange: false,
    };
    expect(reservedBoringOrderKeys([thread], new Map(), options)).toContain(
      activeOrderKeyAt(manualOrder.now),
    );
  }
});

it("rejects other folder bodies and headers while keeping both shelf destinations", () => {
  const a = row("a", "b"),
    b = row("b", "d"),
    c = row("c", "g");
  const { folder } = setup([a, b]);
  const other = setup([c], true, "other").folder;
  const folders = indexBoringFolders([{ projection: folder }, { projection: other }]);
  const items: SidebarListItem[] = [
    { kind: "marker", marker: "pinned-header" },
    { kind: "marker", marker: "pinned-divider" },
    ...folder.items,
    ...other.items,
    { kind: "marker", marker: "settled-header" },
  ];
  const target = (over: string) => resolveBoringDropTarget(folders, items, key(a), over);
  expect(target(key(c))).toBeNull();
  expect(target(other.folderRowId)).toBeNull();
  expect(target("composer")).toBeNull();
  expect(target(sidebarMarkerId("pinned-header"))?.section).toBe("pinned");
  expect(target(sidebarMarkerId("settled-header"))?.section).toBe("settled");
  expect(target(key(b))?.activeOrder).toEqual([key(b), key(a)]);
});

it("reserves foreign active keys and preserves hidden groups while moving flat rows", () => {
  const a = row("a", "b", "hidden"),
    b = row("b", "f"),
    c = row("c", "q");
  const { plan, reservedKeys, folder } = setup([a, b, c], false);
  const occupied = pinOrderKeyBetween("f", "q")!;
  for (const k of reservedBoringOrderKeys([row("foreign", occupied)], new Map(), {
    ...manualOrder,
    groupEnabled: false,
  }))
    reservedKeys.add(k);
  const moved = plan(key(a), key(b))!;
  expect(moved.group).toBeUndefined();
  expect(moved.plan.assignments.map((a) => a.id)).toEqual([key(a)]);
  const next = moved.plan.assignments[0]!.orderKey;
  expect(next > "f" && next < "q" && !reservedKeys.has(next)).toBe(true);
  expect(boringMoveNeighbor(folder, key(a), "up")).toBeUndefined();
  expect(boringMoveNeighbor(folder, key(a), "down")).toBe(key(b));
});
it("splits an equal-key boundary locally or rejects it with both sides offline", () => {
  const a = row("a", "b"),
    b = row("b", "f"),
    c = row("c", "f");
  const { plan, writable } = setup([a, b, c]);
  writable.delete(key(b));
  expect(plan(key(a), key(b))?.plan.assignments.map((a) => a.id)).toEqual([key(a), key(c)]);
  writable.delete(key(c));
  expect(plan(key(a), key(b))).toBeNull();
});
it("requires every collapsed member, keeps header moves within siblings and reserves the entire run", () => {
  const a = row("a", "b", "closed"),
    b = row("b", "f", "closed"),
    c = row("c", "q", "open"),
    d = row("d", "y");
  const { plan, folder, writable, reservedKeys } = setup([a, b, c, d]);
  const [closed, open] = folder.outlines;
  const over = boringMoveNeighbor(folder, closed!.id, "down")!;
  expect(over).toBe(open!.id);
  expect(boringMoveNeighbor(folder, key(c), "down")).toBeUndefined();
  expect(boringMoveNeighbor(folder, over, "down")).toBe(key(d));
  reservedKeys.add(pinOrderKeyBetween("q", null)!);
  const moved = plan(closed!.id, over)!;
  expect(moved.plan.assignments.map((a) => a.id)).toEqual([key(a), key(b)]);
  expect(
    moved.plan.assignments.every((a) => a.orderKey > "q" && !reservedKeys.has(a.orderKey)),
  ).toBe(true);
  writable.delete(key(b));
  expect(plan(closed!.id, over)).toBeNull();
});
it("places loose rows between groups or at the top and moves headings past loose siblings", () => {
  const a = row("a", "b", "a"),
    b = row("b", "f", "b"),
    c = row("c", "q");
  const { folder, plan } = setup([a, b, c]);
  const heading = folder.outlines[1]!.id;
  const top = plan(key(c), folder.folderRowId)!;
  expect(top.target.activeOrder).toEqual([key(c), key(a), key(b)]);
  expect(top.group).toBeUndefined();
  expect(top.plan.assignments[0]!.orderKey < "b").toBe(true);
  expect(boringMoveNeighbor(folder, key(c), "up")).toBe(beforeGroup(heading));
  const middle = plan(key(c), beforeGroup(heading))!;
  expect(middle.target.activeOrder).toEqual([key(a), key(c), key(b)]);
  const next = middle.plan.assignments[0]!.orderKey;
  expect(next > "b" && next < "f").toBe(true);
  expect(plan(heading, key(c))?.target.activeOrder).toEqual(middle.target.activeOrder);
  expect(plan(key(c), heading)?.group?.to?.id).toBe("b");
  expect(plan(key(a), folder.folderRowId)?.group).toEqual({ from: "a", to: null });
});

it("allows the final member to leave and blocks a departure with an unwritable heir", () => {
  const a = row("a", "b", "g"),
    b = row("b", "f", "g");
  const only = setup([a]);
  const slot = ungroupedSlot(only.folder, key(a))!;
  expect(only.plan(key(a), slot)?.group).toEqual({ from: "g", to: null });
  const both = setup([a, b]);
  both.writable.delete(key(b));
  expect(both.plan(key(a), slot)).toBeNull();
});
it("holds until hidden assignments and group writes land, ignoring unrelated canonical changes", () => {
  const a = row("a", "b"),
    b = row("b", "f", "g"),
    c = row("c", "q");
  const { allThreadByKey } = setup([a, b, c]);
  const rendered = new Map([[key(a), a]]);
  const keys = [key(a), key(b)];
  const hold = {
    folderKey: "one",
    key: key(a),
    folderCanonicalKeys: keys,
    order: keys,
    group: { from: null, to: b.group! },
    assignedKeys: new Map([[key(b), "k"]]),
    keysAtDrop: new Map([
      [key(a), "b"],
      [key(b), "f"],
    ]),
  };
  const released = (members = keys) =>
    isBoringOptimisticDropReleased(hold, members, allThreadByKey, rendered);
  expect(released()).toBe(false);
  expect(released([key(a)])).toBe(true);
  allThreadByKey.set(key(b), { ...b, activeOrderKey: "k" });
  expect(released()).toBe(false);
  allThreadByKey.set(key(a), { ...a, group: b.group });
  expect(released()).toBe(true);
});
it("clears a partial drop and refreshes each affected environment once before notifying", () => {
  const a = row("a", "b"),
    b = { ...row("b", "d"), environmentId: EnvironmentId.make("remote") };
  const clear = vi.fn(),
    refresh = vi.fn(),
    notify = vi.fn();
  recoverBoringDrop([a, b, b], clear, refresh, notify);
  expect(clear).toHaveBeenCalledBefore(refresh);
  expect(refresh.mock.calls).toEqual([[a.environmentId], [b.environmentId]]);
  expect(refresh).toHaveBeenCalledBefore(notify);
});
it("preserves adjacent group order when moving group 1's leader into slot 0 of group 2", () => {
  const g1a = row("g1a", "b", "g1"),
    g1b = row("g1b", "f", "g1"),
    g2a = row("g2a", "d", "g2"),
    g2b = row("g2b", "h", "g2");
  const { plan, folder } = setup([g1a, g1b, g2a, g2b]);
  const g2Heading = folder.outlines.find((o) => o.group.id === "g2")!;
  const moved = plan(key(g1a), g2Heading.id)!;
  const byId = new Map(moved.plan.assignments.map((a) => [a.id, a.orderKey]));
  const updated = [g1a, g1b, g2a, g2b].map((t) => ({
    ...t,
    activeOrderKey: byId.get(key(t)) ?? t.activeOrderKey,
    group: key(t) === key(g1a) ? (moved.group?.to ?? t.group) : t.group,
  }));
  const ordered = orderBoringFolderBlocks(updated, {
    ...manualOrder,
    groupEnabled: true,
    folderKey: () => "one",
  });
  expect(ordered.groups.map((g) => g.groupId)).toEqual(["g1", "g2"]);
  expect(ordered.groups[1]!.members.map((m) => m.id)).toEqual(["g1a", "g2a", "g2b"]);
});
it("rejects dropping a thread from a groups-disabled environment onto a folder group", () => {
  const grouped = row("a", "b", "g1"),
    disabled = { ...row("b", "d"), environmentId: EnvironmentId.make("disabled") };
  const { folder } = setup([grouped, disabled]);
  const folders = indexBoringFolders([{ projection: folder }]);
  const heading = folder.outlines[0]!;
  expect(
    resolveBoringDropTarget(folders, folder.items, key(disabled), heading.id, () => false),
  ).toBeNull();
});
