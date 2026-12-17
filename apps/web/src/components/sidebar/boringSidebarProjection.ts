import {
  scopedProjectKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  createBoringStateFloatTracker,
  orderBoringFolderBlocks,
  type BoringFolderOrderOptions,
} from "@t3tools/client-runtime/state/boring-folder-order";
import { arrayElementsEqual, threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell as Thread } from "@t3tools/client-runtime/state/models";
import {
  buildProjectGroups,
  type ProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { listedThreadGroups, threadGroups } from "@t3tools/client-runtime/state/thread-groups";
import { PROJECT_FOLDER_PREVIEW_COUNT } from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentId, ScopedProjectRef, ThreadGroup } from "@t3tools/contracts";
import type { PrivacyMasker } from "@t3tools/shared/privacyMask";
import { groupIconColor } from "../../projectIconColors";
import {
  threadGroupDestinations,
  type SidebarListItem,
  type SidebarSection,
} from "../Sidebar.logic";

export interface SidebarOutline {
  readonly id: string;
  readonly section: SidebarSection;
  readonly folderKey?: string;
  readonly group: ThreadGroup;
  readonly collapseKey: string;
  readonly members: readonly Thread[];
  readonly partial: boolean;
  readonly active: boolean;
  readonly collapsed: boolean;
  readonly sharedWakeAt: string | null;
  readonly anchorKey?: string;
}

export function sidebarGroupLabel(mask: PrivacyMasker, group: ThreadGroup) {
  return mask.group(group.name, group.id);
}

export function sidebarThreadLabel(
  mask: PrivacyMasker,
  thread: Pick<Thread, "title" | "id" | "environmentId">,
) {
  return mask.thread(thread.title, threadKey(scopeThreadRef(thread.environmentId, thread.id)));
}

function projectFolderResolver(
  projects: readonly EnvironmentProject[],
  settings: ProjectGroupingSettings,
) {
  const folders = buildProjectGroups({ projects, settings, groupScratchProjects: true });
  const folderByRef = new Map(
    folders.flatMap((folder) =>
      folder.memberProjectRefs.map((ref) => [scopedProjectKey(ref), folder.key] as const),
    ),
  );
  return (thread: Thread) => folderByRef.get(scopedProjectKey(thread)) ?? scopedProjectKey(thread);
}

export function folderGroupSuggestions(
  targets: readonly Thread[],
  visible: readonly Thread[],
  projects: readonly EnvironmentProject[],
  settings: ProjectGroupingSettings,
) {
  const folderOf = projectFolderResolver(projects, settings);
  const selected = new Set(targets.map(folderOf));
  if (selected.size !== 1) return [];
  return listedThreadGroups(visible.filter((thread) => selected.has(folderOf(thread))));
}

export function groupAssignments(
  targets: readonly Thread[],
  group: ThreadGroup,
  projects: readonly EnvironmentProject[],
  settings: ProjectGroupingSettings & { readonly boringSidebarEnabled: boolean },
  newId: () => string,
) {
  if (!settings.boringSidebarEnabled) return targets.map((thread) => ({ thread, group }));
  const folderOf = projectFolderResolver(projects, settings);
  const selected = new Set(targets.map(folderOf));
  if (selected.size === 1) return targets.map((thread) => ({ thread, group }));
  const groups = new Map([...selected].map((key) => [key, { ...group, id: newId() }]));
  return targets.map((thread) => ({ thread, group: groups.get(folderOf(thread))! }));
}

export function folderGroupDestinations(
  memberProjectRefs: readonly ScopedProjectRef[],
  eligibility: Omit<Parameters<typeof threadGroupDestinations>[0], "members">,
) {
  return threadGroupDestinations({ members: memberProjectRefs, ...eligibility });
}

export function createFolderObserver() {
  const tracker = createBoringStateFloatTracker();
  let previous = new Map<EnvironmentId, number | null>();
  return (
    threads: readonly Thread[] | null,
    ids: readonly EnvironmentId[],
    generations: readonly (number | null)[],
    options: Pick<BoringFolderOrderOptions, "now" | "isOptimisticallyHeld">,
  ) => {
    const current = new Map(ids.map((id, index) => [id, generations[index] ?? null] as const));
    const observation = tracker.observe(threads, {
      ...options,
      isBaseline: ({ environmentId }) =>
        current.get(environmentId) == null ||
        previous.get(environmentId) !== current.get(environmentId),
    });
    previous = current;
    return { ...observation, ...options };
  };
}

type FolderInput = {
  readonly folderKey: string;
  readonly folderRowId: string;
  readonly threads: readonly Thread[];
  readonly context: readonly Thread[];
  readonly singleProject: boolean;
  readonly collapsed: boolean;
  readonly showAll: boolean;
  readonly collapsedGroups: ReadonlySet<string>;
  readonly routeRowThreadKey: string | null;
  readonly groupEnabled: boolean;
  readonly environmentGroupsEnabled: (id: EnvironmentId) => boolean;
  readonly manualOrder: Omit<BoringFolderOrderOptions, "folderKey" | "groupEnabled"> | null;
};

const rowKey = (thread: Thread) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

function orderedBlocks(input: FolderInput) {
  const { groupEnabled, threads, manualOrder } = input;
  const enabled = (thread: Thread) => input.environmentGroupsEnabled(thread.environmentId);
  const grouped = (thread: Thread) => groupEnabled && thread.group && enabled(thread);
  if (!manualOrder) {
    const groups = Array.from(threadGroups(threads.filter(grouped)), ([groupId, members]) => ({
      kind: "group" as const,
      groupId,
      members,
      anchorKey: undefined,
    }));
    const ungrouped = threads.filter((thread) => !grouped(thread));
    const entries = [
      ...groups,
      ...ungrouped.map((thread) => ({ kind: "thread" as const, thread, anchorKey: undefined })),
    ];
    return { groups, ungrouped, entries };
  }
  const options = {
    ...manualOrder,
    groupEnabled,
    environmentGroupsEnabled: input.environmentGroupsEnabled,
    folderKey: () => input.folderKey,
  };
  return orderBoringFolderBlocks(
    threads,
    options,
    groupEnabled ? input.context.filter(enabled) : [],
  );
}

type FolderItem = Exclude<SidebarListItem, { kind: "marker" }> & {
  readonly navigationParent: string;
};

export function projectBoringFolder(input: FolderInput) {
  const { folderKey, folderRowId, collapsed, routeRowThreadKey } = input;
  const { groups, ungrouped, entries } = orderedBlocks(input);
  const items: FolderItem[] = [];
  const visibleThreads: Thread[] = [];
  const hiddenThreads: Thread[] = [];
  const outlines: SidebarOutline[] = [];
  const showAll = !collapsed && input.showAll;
  let slots = 0;
  let overflow = 0;
  const addRow = (thread: Thread, outline?: SidebarOutline) => {
    visibleThreads.push(thread);
    items.push({
      kind: "thread",
      section: "active",
      key: rowKey(thread),
      navigationParent: outline?.id ?? folderRowId,
      ...(outline ? { group: outline.group.id } : {}),
    });
  };
  for (const entry of entries) {
    if (entry.kind === "thread") {
      const { thread } = entry;
      const active = rowKey(thread) === routeRowThreadKey;
      const preview = slots++ < PROJECT_FOLDER_PREVIEW_COUNT;
      if (!preview && !active) overflow++;
      if (active || (!collapsed && (showAll || preview))) addRow(thread);
      else hiddenThreads.push(thread);

      continue;
    }
    const { groupId, members, anchorKey } = entry;
    const collapseKey = `folder:${folderKey}:${groupId}`;
    const groupCollapsed = input.collapsedGroups.has(collapseKey);
    const active =
      routeRowThreadKey !== null && members.some((t) => rowKey(t) === routeRowThreadKey);
    const cost = groupCollapsed ? 1 : members.length;
    const preview = slots < PROJECT_FOLDER_PREVIEW_COUNT;
    slots += cost;
    if (!preview && !active) overflow += cost;
    if (!active && (collapsed || (!showAll && !preview))) {
      hiddenThreads.push(...members);
      continue;
    }
    const group = members[0]!.group!;
    const icon = group.icon ?? members.find((t) => t.group?.icon)?.group?.icon;
    const outline: SidebarOutline = {
      id: `group:folder:${encodeURIComponent(folderKey)}:${groupId}`,
      group: icon && !group.icon ? { ...group, icon } : group,
      folderKey,
      section: "active",
      collapseKey,
      members,
      partial: false,
      active,
      collapsed: groupCollapsed,
      sharedWakeAt: null,
      ...(anchorKey === undefined ? {} : { anchorKey }),
    };
    // A closed folder exposes only the route row. Its heading would offer a
    // collapse control that cannot expand while the parent stays closed.
    if (!collapsed) {
      outlines.push(outline);
      items.push({
        kind: "group",
        key: outline.id,
        group: groupId,
        section: "active",
        navigationParent: folderRowId,
        ...(groupCollapsed ? { collapsed: true } : {}),
      });
    }
    for (const thread of members) {
      if ((collapsed || groupCollapsed) && rowKey(thread) !== routeRowThreadKey)
        hiddenThreads.push(thread);
      else addRow(thread, collapsed ? undefined : outline);
    }
  }
  const sortableIds = items.map((item) => item.key);
  const showMoreCount = !collapsed && !showAll ? overflow : 0;
  const canShowLess = showAll && overflow > 0;
  return {
    folderKey,
    folderRowId,
    collapsed,
    singleProject: input.singleProject,
    items,
    entries,
    groups,
    ungrouped,
    outlines,
    visibleThreads,
    hiddenThreads,
    sortableIds,
    showMoreCount,
    canShowLess,
    layoutKeyPart: JSON.stringify([
      folderKey,
      collapsed,
      showMoreCount,
      canShowLess,
      sortableIds,
      outlines.map((outline) => outline.collapsed),
    ]),
  };
}

export type BoringFolderProjection = ReturnType<typeof projectBoringFolder>;

export function outlineRowStyle(
  outline: SidebarOutline | undefined,
  thread: Thread,
  tintEnabled: boolean,
  singleProject: boolean,
) {
  return {
    groupTint: tintEnabled ? groupIconColor(outline?.group.icon) : undefined,
    lastInGroup: outline?.collapsed === true || outline?.members.at(-1) === thread,
    hideProjectIcon: outline?.folderKey !== undefined && singleProject,
  };
}

// Retain just the last pass. An unchanged sibling keeps its outline and member
// references even when the caller has to repartition the entire shell list.
export function createBoringFolderProjector() {
  let previous = new Map<string, BoringFolderProjection>();
  return (inputs: readonly FolderInput[]) => {
    const next = new Map<string, BoringFolderProjection>();
    for (const input of inputs) {
      const folder = projectBoringFolder(input);
      const old = previous.get(folder.folderKey);
      const same =
        old &&
        old.layoutKeyPart === folder.layoutKeyPart &&
        old.folderRowId === folder.folderRowId &&
        old.singleProject === folder.singleProject &&
        arrayElementsEqual(old.ungrouped, folder.ungrouped) &&
        folder.entries.every((entry, i) => {
          const prior = old.entries[i];
          return (
            prior?.anchorKey === entry.anchorKey &&
            (entry.kind === "thread"
              ? prior?.kind === "thread" && prior.thread === entry.thread
              : prior?.kind === "group" && prior.groupId === entry.groupId)
          );
        }) &&
        old.groups.length === folder.groups.length &&
        folder.groups.every(
          (block, i) =>
            block.anchorKey === old.groups[i]?.anchorKey &&
            arrayElementsEqual(block.members, old.groups[i]!.members),
        ) &&
        arrayElementsEqual(old.visibleThreads, folder.visibleThreads) &&
        arrayElementsEqual(old.hiddenThreads, folder.hiddenThreads) &&
        folder.outlines.every((outline, index) => {
          const prior = old.outlines[index];
          return (
            prior &&
            prior.active === outline.active &&
            prior.anchorKey === outline.anchorKey &&
            arrayElementsEqual(prior.members, outline.members)
          );
        });
      next.set(folder.folderKey, same ? old : folder);
    }
    previous = next;
    return [...next.values()];
  };
}
