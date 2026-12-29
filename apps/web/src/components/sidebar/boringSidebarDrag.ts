import { moveProjectInSection, dropProjectAtEdge } from "./boringProjectOrder";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import type { CollisionDetection } from "@dnd-kit/core";
import type { SortingStrategy } from "@dnd-kit/sortable";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  resolveBoringFolderEffectiveSortKey,
  type BoringFolderOrderOptions,
} from "@t3tools/client-runtime/state/boring-folder-order";
import type { EnvironmentThreadShell as Thread } from "@t3tools/client-runtime/state/models";
import { activeOrderKeyAt, pinOrderKeyBetween } from "@t3tools/client-runtime/state/thread-sort";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import {
  resolveSidebarDropTarget,
  sidebarListItemId,
  type SidebarListItem,
} from "../Sidebar.logic";
import type { BoringFolderProjection as Folder } from "./boringSidebarProjection";

const keyOf = (t: Thread) => scopedThreadKey(scopeThreadRef(t.environmentId, t.id));
type Direction = "up" | "down";
type Options = Omit<BoringFolderOrderOptions, "folderKey" | "groupEnabled">;
type Assignment = { id: string; orderKey: string };
type Unit = { ids: string[]; key: string };
type Target = NonNullable<ReturnType<typeof resolveSidebarDropTarget>>;

export function planVisibleProjectMove(
  projectGroups: readonly SidebarProjectSnapshot[],
  projectFolders: readonly { group: SidebarProjectSnapshot }[] | null,
  key: string,
  direction: Direction,
  order: readonly string[],
) {
  const visible = projectFolders?.map((f) => f.group) ?? [];
  const from = visible.findIndex((g) => g.projectKey === key);

  const moved = moveProjectInSection(visible, from, direction, order);
  if (!moved || visible.length === projectGroups.length) return moved;
  const source = visible[from]!;
  const siblings = visible.filter(
    (g) => g.archived === source.archived && (source.archived || g.pinned === source.pinned),
  );
  const adjacent = siblings[siblings.indexOf(source) + (direction === "up" ? -1 : 1)]!;
  return dropProjectAtEdge(
    projectGroups,
    projectGroups.indexOf(source),
    projectGroups.indexOf(adjacent),
    direction === "up" ? "before" : "after",
    order,
  );
}

export function reservedBoringOrderKeys(
  threads: readonly Thread[],
  sorted: ReadonlyMap<string, string | null | undefined>,
  options: BoringFolderOrderOptions,
) {
  const reserved = new Set<string>();
  for (const key of sorted.values()) if (key != null) reserved.add(key);
  for (const thread of threads) {
    if (thread.activeOrderKey != null) reserved.add(thread.activeOrderKey);
    if (
      thread.archivedAt == null &&
      thread.deletedAt == null &&
      thread.settledOverride !== "settled" &&
      thread.pinnedAt == null
    )
      reserved.add(resolveBoringFolderEffectiveSortKey(thread, options));
  }
  return reserved;
}

export function ungroupedSlot(folder: Folder, activeKey: string | undefined) {
  return !folder.collapsed &&
    folder.items.some(
      (row) => row.kind === "thread" && row.key === activeKey && row.group !== undefined,
    ) &&
    !folder.items.some((row) => row.kind === "thread" && row.group === undefined)
    ? folder.folderRowId + ":ungrouped"
    : null;
}

export function indexBoringFolders(folders: readonly { projection: Folder }[]) {
  const byRow = new Map<string, Folder>();
  for (const { projection } of folders) {
    for (const row of projection.items) byRow.set(row.key, projection);
  }
  return byRow;
}

export function boringMoveNeighbor(folder: Folder, key: string, direction: Direction) {
  const row = folder.items.find((item) => item.key === key);
  if (!row || folder.collapsed) return undefined;
  const member = row.kind === "thread" && row.group !== undefined;
  const siblings = folder.items.filter((item) =>
    member
      ? item.kind === "thread" && item.group === row.group
      : item.kind === "group" || item.group === undefined,
  );
  const neighbor = siblings[siblings.indexOf(row) + (direction === "up" ? -1 : 1)];
  if (row.kind === "thread" && neighbor?.kind === "group") {
    return direction === "up" ? beforeGroup(neighbor.key) : "after:" + neighbor.key;
  }
  return neighbor?.key;
}

export const beforeGroup = (id: string) => "before:" + id;

export function isFolderTarget(folder: Folder, activeKey: string, overId: string) {
  return (
    overId === folder.folderRowId ||
    overId === ungroupedSlot(folder, activeKey) ||
    folder.items.some(
      (row) =>
        row.key === overId ||
        (row.kind === "group" &&
          (beforeGroup(row.key) === overId || "after:" + row.key === overId)),
    )
  );
}

function folderPlacement(folder: Folder, activeKey: string, overId: string) {
  const source = folder.items.find((row) => row.key === activeKey);
  if (!source || folder.collapsed || activeKey === overId) return null;
  const top = overId === folder.folderRowId;
  const slot = ungroupedSlot(folder, activeKey) === overId;
  const over = folder.items.find(
    (row) =>
      row.key === overId ||
      (row.kind === "group" && (beforeGroup(row.key) === overId || "after:" + row.key === overId)),
  );
  if (!over && !top && !slot) return null;

  const entries = folder.entries.map((entry) =>
    entry.kind === "group"
      ? { ...entry, ids: entry.members.map(keyOf) }
      : { ...entry, ids: [keyOf(entry.thread)] },
  );
  const groups = entries.filter((entry) => entry.kind === "group");
  const from = groups.find((block) => block.groupId === source.group);
  const destination = groups.find((block) => block.groupId === over?.group);
  const edge = over && over.key !== overId;
  const heading = source.kind === "group";
  const to = edge || heading ? undefined : destination;
  const sourceEntry = from ?? entries.find((entry) => entry.ids[0] === activeKey);
  const destinationEntry = destination ?? entries.find((entry) => entry.ids[0] === overId);
  if (!sourceEntry) return null;
  if (heading || !to) {
    const at = destinationEntry ? entries.indexOf(destinationEntry) : -1;
    if (heading && (from === destination || !from)) return null;
    const moving =
      heading || !from
        ? sourceEntry
        : {
            kind: "thread" as const,
            thread: from.members.find((t) => keyOf(t) === activeKey)!,
            ids: [activeKey],
            anchorKey: undefined,
          };
    const index = entries.indexOf(sourceEntry);
    if (from && !heading) from.ids.splice(from.ids.indexOf(activeKey), 1);
    if (moving === sourceEntry || !sourceEntry.ids.length) entries.splice(index, 1);
    const insertAt = top
      ? 0
      : slot
        ? entries.length
        : edge && destination
          ? destination === from && !from.ids.length
            ? index
            : entries.indexOf(destination) + Number(overId.startsWith("after:"))
          : at;
    if (insertAt < 0 || (moving === sourceEntry && index === insertAt)) return null;
    entries.splice(insertAt, 0, moving);
  } else {
    const at = over?.kind === "group" ? 0 : to.ids.indexOf(overId);
    const index = sourceEntry.ids.indexOf(activeKey);
    if (index < 0 || at < 0 || (from === to && index === at)) return null;
    sourceEntry.ids.splice(index, 1);
    if (!sourceEntry.ids.length) entries.splice(entries.indexOf(sourceEntry), 1);
    to.ids.splice(at, 0, activeKey);
  }
  const rows: string[] = [];
  const order: string[] = [];
  const visible = new Set(folder.sortableIds);
  const headings = new Map(folder.outlines.map((o) => [o.group.id, o.id]));
  for (const entry of entries) {
    const headingId = entry.kind === "group" && headings.get(entry.groupId);
    if (headingId) rows.push(headingId);
    rows.push(...entry.ids.filter((k) => visible.has(k)));
    order.push(...entry.ids);
  }
  const target: Target = {
    section: "active",
    activeOrder: order,
    pinnedOrder: [],
    rows,
    group: heading ? source.group : (to?.groupId ?? null),
  };
  return { target, entries, from, to, source };
}

// The lifted row may cover the destination button in the hit-test stack.
export function resolveBoringHeaderMove(
  thread: Thread,
  projects: readonly SidebarProjectSnapshot[],
  point: { x: number; y: number },
) {
  const row = document
    .elementsFromPoint(point.x, point.y)
    .find(
      (element): element is HTMLElement =>
        element instanceof HTMLElement && element.hasAttribute("data-project-folder"),
    );
  const group = row
    ? projects.find((group) => group.projectKey === row.dataset.projectFolder)
    : undefined;
  const members = group?.memberProjects.filter(
    (member) => member.environmentId === thread.environmentId,
  );
  if (!row || !members || members.some((member) => member.id === thread.projectId)) return null;
  const project = members.find((member) => !member.archivedAt && !member.isScratch);
  return project ? { row, thread, projectId: project.id } : null;
}

export function resolveBoringDropTarget(
  folders: ReadonlyMap<string, Folder>,
  items: readonly SidebarListItem[],
  activeKey: string,
  overId: string,
  canChangeGroup?: (activeKey: string) => boolean,
) {
  const folder = folders.get(activeKey);
  if (folder && (folders.has(overId) || isFolderTarget(folder, activeKey, overId))) {
    const placement = folderPlacement(folder, activeKey, overId);
    if (
      !placement ||
      (placement.source.kind === "thread" &&
        placement.from !== placement.to &&
        canChangeGroup &&
        !canChangeGroup(activeKey))
    ) {
      return null;
    }
    return placement.target;
  }
  const target = resolveSidebarDropTarget(items, activeKey, overId);
  return target?.section === "active" ? null : target;
}

// Rows are measured before sortable transforms. Never bridge a folder header, disclosure,
// or gap with closestCenter: a near miss must not move the last row in the previous folder.
export function createBoringSidebarCollisionDetection(
  items: readonly SidebarListItem[],
  folders: ReadonlyMap<string, Folder>,
  list: () => HTMLElement | null,
  canChangeGroup?: (activeKey: string) => boolean,
): CollisionDetection {
  return ({ active, pointerCoordinates: point, droppableRects: rects, droppableContainers }) => {
    const bounds = list()?.getBoundingClientRect();
    if (!point || !bounds || point.x < bounds.left || point.x > bounds.right) return [];
    const key = String(active.id);
    for (const { id, node } of droppableContainers) {
      const rect = rects.get(id);
      if (!rect) continue;
      const bottom =
        rect.height === 0
          ? (node.current?.firstElementChild?.getBoundingClientRect().bottom ?? rect.bottom)
          : rect.bottom;
      if (point.y < rect.top || point.y >= bottom) continue;
      // The heading owns the full measured row. Its upper edge is a separate
      // destination so the insertion line and the group body never compete.
      const rowId = String(id);
      if (rowId.startsWith("before:group:folder:")) continue;
      const targetId =
        rowId.startsWith("group:folder:") &&
        !key.startsWith("group:") &&
        point.y < rect.top + rect.height * 0.3
          ? beforeGroup(rowId)
          : rowId;
      return resolveBoringDropTarget(folders, items, key, targetId, canChangeGroup)
        ? [{ id: targetId }]
        : [];
    }
    return [];
  };
}

const still = { x: 0, y: 0, scaleX: 1, scaleY: 1 };
export function createBoringSidebarSortingStrategy(
  items: readonly SidebarListItem[],
  folders: ReadonlyMap<string, Folder>,
): SortingStrategy {
  const indices = new Map(items.map((item, i) => [sidebarListItemId(item), i]));
  let previous: Parameters<SortingStrategy>[0] | undefined;
  const shifts = new Map<number, typeof still>();
  return (args) => {
    const { activeIndex, overIndex, rects, index } = args;
    if (
      previous?.rects !== rects ||
      previous.activeIndex !== activeIndex ||
      previous.overIndex !== overIndex
    ) {
      previous = args;
      shifts.clear();
      const active = items[activeIndex],
        over = items[overIndex];
      if (!active || active.kind === "marker" || !over) return still;
      const folder = folders.get(active.key);
      const target = resolveBoringDropTarget(folders, items, active.key, sidebarListItemId(over));
      if (!target || target.section === "settled") return still;
      const local = target.section === "active";
      const first = local
        ? folder?.sortableIds[0]
        : items.find((item) => item.kind !== "marker" && item.section === "pinned");
      const start = typeof first === "string" ? first : first && sidebarListItemId(first);
      let top = start ? rects[indices.get(start)!]?.top : undefined;
      if (top === undefined) return still;
      for (const key of target.rows) {
        const i = indices.get(key);
        if (i === undefined || !rects[i]) continue;
        const rect = rects[i]!;
        if (i !== activeIndex) shifts.set(i, { ...still, y: top - rect.top });
        top += rect.height + 1;
      }
      if (local && folder) {
        const remaining = new Set(target.rows);
        for (const row of folder.items) {
          if (row.kind === "group" && !remaining.has(row.key))
            shifts.set(indices.get(row.key)!, { ...still, scaleY: 0 });
        }
      }
    }
    return shifts.get(index) ?? still;
  };
}

// Expand around a tied or exhausted interval only as far as the first writable solution.
// A group is indivisible when moving headings, including its unmounted members.
function allocate(
  units: Unit[],
  at: number,
  writable: ReadonlySet<string>,
  reservedKeys: ReadonlySet<string>,
  now: number,
  lowerLimit?: string,
  upperLimit?: string,
) {
  if (at < 0 || !units[at]?.ids.every((key) => writable.has(key))) return null;
  const canWrite = (unit: Unit) => unit.ids.every((id) => writable.has(id));
  let first = at,
    last = at;
  while (first > 0 && canWrite(units[first - 1]!)) first--;
  while (last + 1 < units.length && canWrite(units[last + 1]!)) last++;
  for (let width = 1; width <= last - first + 1; width++) {
    for (
      let left = Math.max(first, at - width + 1);
      left <= Math.min(at, last + 1 - width);
      left++
    ) {
      const right = left + width;
      // Floated member keys can lie outside the group's top-level interval.
      // Expand the writable run until it fits between both neighboring entries.
      let upper = units[right]?.key ?? null;
      let lower = units[left - 1]?.key ?? null;
      if (lowerLimit != null && (lower === null || lower < lowerLimit)) lower = lowerLimit;
      if (upperLimit != null && (upper === null || upper > upperLimit)) upper = upperLimit;
      if (lower !== null && upper !== null && lower >= upper) continue;
      const ids = units.slice(left, right).flatMap((unit) => unit.ids);
      const top = activeOrderKeyAt(now);
      if (lower === null && (upper === null || top < upper)) lower = top;
      const assignments: Assignment[] = [];
      for (const id of ids) {
        let key = pinOrderKeyBetween(lower, upper);
        while (key !== null && reservedKeys.has(key)) key = pinOrderKeyBetween(key, upper);
        if (key === null) break;
        assignments.push({ id, orderKey: key });
        lower = key;
      }
      if (assignments.length === ids.length) return assignments;
    }
  }
  return null;
}

export function planBoringFolderDrop(input: {
  folder: Folder;
  activeKey: string;
  overId: string;
  manualOrder: Options;
  allThreadByKey: ReadonlyMap<string, Thread>;
  writable: ReadonlySet<string>;
  reservedKeys: ReadonlySet<string>;
  groupsEnabled: (thread: Thread) => boolean;
}) {
  const { folder, activeKey, overId, manualOrder, allThreadByKey, writable, reservedKeys } = input;
  const placement = folderPlacement(folder, activeKey, overId);
  if (!placement) return null;
  const { target, entries, source, from, to } = placement;
  const heading = source.kind === "group";
  const thread = heading ? from?.members[0] : allThreadByKey.get(activeKey);
  if (!thread) return null;
  if (target.activeOrder.some((id) => !allThreadByKey.has(id))) return null;
  const options = { ...manualOrder, groupEnabled: true };
  const member = (id: string) => ({
    ids: [id],
    key: resolveBoringFolderEffectiveSortKey(allThreadByKey.get(id)!, options),
  });
  const blocks = entries.map((entry) => ({ ids: entry.ids, key: entry.anchorKey! }));
  const indexOfBlock = (ids: string[]) => blocks.findIndex((unit) => unit.ids === ids);
  const assignments = to
    ? allocate(
        to.ids.map(member),
        to.ids.indexOf(activeKey),
        writable,
        reservedKeys,
        manualOrder.now,
        blocks[indexOfBlock(to.ids) - 1]?.key,
        blocks[indexOfBlock(to.ids) + 1]?.key,
      )
    : allocate(
        blocks,
        blocks.findIndex((unit) =>
          heading ? unit.ids === from?.ids : unit.ids.includes(activeKey),
        ),
        writable,
        reservedKeys,
        manualOrder.now,
      );
  if (!assignments) return null;
  let group: { from: string | null; to: ThreadGroup | null } | undefined;
  if (!heading && from !== to) {
    if (!input.groupsEnabled(thread)) return null;
    group = { from: thread.group?.id ?? null, to: to?.members[0]?.group ?? null };
  }
  // Moving the leader can otherwise pull its old block past the next heading.
  if (
    !heading &&
    from &&
    from.ids.length &&
    keyOf(from.members[0]!) === activeKey &&
    from.ids[0] !== activeKey
  ) {
    const heir = from.ids[0]!;
    const next = member(heir).key;
    const anchor = from.anchorKey!;
    const nextBlock = blocks[indexOfBlock(from.ids) + 1];
    let following = nextBlock?.key;
    if (nextBlock) {
      const nextKeys = assignments
        .filter((a) => nextBlock.ids.includes(a.id))
        .map((a) => a.orderKey);
      if (nextKeys.length === nextBlock.ids.length) following = nextKeys[0];
      else
        for (const key of nextKeys) if (following === undefined || key < following) following = key;
    }
    if (
      next > anchor &&
      (from !== to || (following !== undefined && next >= following)) &&
      !assignments.some((a) => a.id === heir)
    ) {
      if (!writable.has(heir)) return null;
      const taken = new Set([...reservedKeys, ...assignments.map((a) => a.orderKey)]);
      const upper = following !== undefined && following < next ? following : next;
      let inherited = pinOrderKeyBetween(anchor, upper);
      while (inherited !== null && taken.has(inherited))
        inherited = pinOrderKeyBetween(inherited, upper);
      if (inherited === null) return null;
      assignments.push({ id: heir, orderKey: inherited });
    }
  }
  return {
    thread,
    target,
    source: "active" as const,
    group,
    plan: {
      kind: "move-active" as const,
      order: target.activeOrder,
      assignments,
      unpin: false,
      unsettle: false,
      unsnooze: false,
    },
  };
}

export type FolderHold = {
  folderKey?: string;
  folderCanonicalKeys?: readonly string[];
  key: string;
  order: readonly string[] | null;
  keysAtDrop: ReadonlyMap<string, string | null>;
  assignedKeys: ReadonlyMap<string, string>;
  group?: { from: string | null; to: ThreadGroup | null };
};
// Folder moves stay within Active. Project all assigned keys only after the canonical
// shelf and folder partition, so an incoming pin, settle or transfer can release the hold.
export function applyBoringFolderDrop(
  threads: readonly Thread[],
  hold: FolderHold & { occurredAt: string },
) {
  return threads.map((thread) => {
    const id = keyOf(thread);
    const key = hold.assignedKeys.get(id);
    if (key === undefined) return thread;
    return {
      ...thread,
      activeOrderKey: key,
      activeOrderAt: hold.occurredAt,
      ...(id === hold.key && hold.group ? { group: hold.group.to } : {}),
    };
  });
}

export function isBoringOptimisticDropReleased(
  hold: FolderHold,
  canonicalKeys: readonly string[],
  allThreadByKey: ReadonlyMap<string, Thread>,
  renderedThreadByKey: ReadonlyMap<string, Thread>,
) {
  const heldOrder = hold.order;
  if (!heldOrder || !hold.folderCanonicalKeys) return true;
  const members = new Set(canonicalKeys);
  if (
    members.size !== heldOrder.length ||
    hold.folderCanonicalKeys.length !== members.size ||
    heldOrder.some((id) => !members.has(id)) ||
    hold.folderCanonicalKeys.some((id) => !members.has(id))
  )
    return true;
  let pending = false;
  for (const id of heldOrder) {
    const thread = allThreadByKey.get(id);
    if (!thread || thread.archivedAt != null || thread.deletedAt != null) return true;
    const current = thread.activeOrderKey ?? null;
    const expected = hold.assignedKeys.get(id);
    if (current !== expected && current !== hold.keysAtDrop.get(id)) return true;
    if (expected !== undefined && current !== expected) pending = true;
    if (id === hold.key && hold.group) {
      const actual = thread.group?.id ?? null;
      if (actual === hold.group.from) pending = true;
      else if (actual !== (hold.group.to?.id ?? null)) return true;
    }
    if (thread.pinnedAt != null || thread.settledOverride === "settled") return true;
    const rendered = renderedThreadByKey.get(id);
    if (rendered && rendered.projectId !== thread.projectId) return true;
  }
  return !pending;
}

export function recoverBoringDrop(
  threads: readonly Thread[],
  clear: () => void,
  refresh: (id: Thread["environmentId"]) => void,
  notify: () => void,
) {
  clear();
  for (const id of new Set(threads.map((t) => t.environmentId))) refresh(id);
  notify();
}

export function focusBoringRow(list: HTMLElement | null, key: string) {
  requestAnimationFrame(() =>
    list?.querySelector<HTMLElement>(`[data-sidebar-row="${CSS.escape(key)}"]`)?.focus(),
  );
}
