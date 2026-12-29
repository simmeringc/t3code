import {
  DEFAULT_SIDEBAR_PROJECT_SORT_ORDER,
  type SidebarProjectSortOrder,
} from "@t3tools/contracts/settings";
import {
  ensureClientSettingsHydrated,
  getClientSettings,
  isClientSettingsHydrated,
  updateClientSettings,
  useClientSettings,
} from "../../hooks/useSettings";
import { legacyProjectCwdPreferenceKey, useUiStateStore } from "../../uiStateStore";

export function resolveEffectiveManualProjectOrder(
  manualOrder: readonly string[] | null,
  legacyOrder: readonly string[],
): readonly string[] {
  return manualOrder === null ? legacyOrder : manualOrder;
}

export function getEffectiveManualProjectOrder() {
  return resolveEffectiveManualProjectOrder(
    getClientSettings().sidebarManualProjectOrder,
    useUiStateStore.getState().projectOrder,
  );
}

export function useEffectiveManualProjectOrder() {
  const order = useClientSettings((settings) => settings.sidebarManualProjectOrder);
  return useUiStateStore((state) => resolveEffectiveManualProjectOrder(order, state.projectOrder));
}

export function useProjectOrderDirty() {
  const mode = useClientSettings((settings) => settings.sidebarProjectSortOrder);
  const order = useEffectiveManualProjectOrder();
  return mode !== DEFAULT_SIDEBAR_PROJECT_SORT_ORDER || order.length > 0;
}

export type ProjectOrderGroup = {
  readonly pinned?: boolean;
  readonly archived?: boolean;
  readonly memberProjects: ReadonlyArray<{
    readonly physicalProjectKey: string;
    readonly workspaceRoot: string;
  }>;
};

function section(group: ProjectOrderGroup) {
  return group.archived ? "archived" : group.pinned ? "pinned" : "open";
}

function sanitizeProjectOrder(order: readonly string[]): string[] {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const key of order) {
    const trimmed = key.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    clean.push(trimmed);
  }
  return clean;
}

function physicalOrder(groups: readonly ProjectOrderGroup[], savedOrder: readonly string[]) {
  const members = groups.flatMap((group) => group.memberProjects);
  const ordered = members.map((member) => member.physicalProjectKey);
  // Only upgrade paths we can resolve. Disconnected projects keep their saved slots.
  const byPath = new Map(
    members.map((member) => [
      legacyProjectCwdPreferenceKey(member.workspaceRoot),
      member.physicalProjectKey,
    ]),
  );
  const saved = new Set(sanitizeProjectOrder(savedOrder).map((key) => byPath.get(key) ?? key));
  const loaded = new Set(ordered);
  let index = 0;
  const result = Array.from(saved, (key) => (loaded.has(key) ? ordered[index++]! : key));
  return sanitizeProjectOrder(result.concat(ordered.slice(index)));
}

export function dropProjectAtEdge(
  groups: readonly ProjectOrderGroup[],
  from: number,
  target: number,
  edge: "before" | "after",
  savedOrder: readonly string[],
): string[] | null {
  const dragged = groups[from];
  const destination = groups[target];
  if (!dragged || !destination || from === target || section(dragged) !== section(destination)) {
    return null;
  }
  const inSection = (group: ProjectOrderGroup) => section(group) === section(dragged);
  const siblings = groups.filter(inSection);
  const source = siblings.indexOf(dragged);
  const to = siblings.indexOf(destination) + Number(edge === "after") - Number(from < target);
  if (to === source) return null;
  siblings.splice(source, 1);
  siblings.splice(to, 0, dragged);
  let index = 0;
  return physicalOrder(
    groups.map((group) => (inSection(group) ? siblings[index++]! : group)),
    savedOrder,
  );
}

export function moveProjectInSection(
  groups: readonly ProjectOrderGroup[],
  from: number,
  direction: "up" | "down",
  savedOrder: readonly string[],
) {
  const source = groups[from];
  if (!source) return null;
  const step = direction === "up" ? -1 : 1;
  for (let target = from + step; target >= 0 && target < groups.length; target += step) {
    if (section(groups[target]!) === section(source)) {
      return dropProjectAtEdge(
        groups,
        from,
        target,
        direction === "up" ? "before" : "after",
        savedOrder,
      );
    }
  }
  return null;
}

type ProjectOrderPatch = {
  readonly sidebarProjectSortOrder: SidebarProjectSortOrder;
  readonly sidebarManualProjectOrder: readonly string[];
};

export type ManualProjectOrderSnapshot = {
  readonly previous: ProjectOrderPatch;
  readonly order: readonly string[];
  readonly generation: number;
  readonly previousGeneration: number;
};

// Each move gets a unique generation. Only a successful undo can re-enable its predecessor.
let writeGeneration = 0;
let activeGeneration = 0;

function mirrorOrder(order: readonly string[]) {
  useUiStateStore.setState({ projectOrder: [...order] });
}

export async function commitManualProjectOrder(
  order: readonly string[],
): Promise<ManualProjectOrderSnapshot> {
  if (!isClientSettingsHydrated()) await ensureClientSettingsHydrated();
  const nextOrder = sanitizeProjectOrder(order);
  const snapshot = {
    previous: {
      sidebarProjectSortOrder: getClientSettings().sidebarProjectSortOrder,
      sidebarManualProjectOrder: sanitizeProjectOrder(getEffectiveManualProjectOrder()),
    },
    order: nextOrder,
    previousGeneration: activeGeneration,
    generation: ++writeGeneration,
  };
  activeGeneration = snapshot.generation;
  const persisted = updateClientSettings({
    sidebarProjectSortOrder: "manual",
    sidebarManualProjectOrder: snapshot.order,
  });
  mirrorOrder(snapshot.order);
  await persisted;
  return snapshot;
}

export function invalidateManualProjectOrderUndo() {
  activeGeneration = ++writeGeneration;
}

/** Renumbers saved moves for this session, so the newest one can be undone first again. */
export function resumeManualProjectOrderSnapshots(
  snapshots: readonly ManualProjectOrderSnapshot[],
): ManualProjectOrderSnapshot[] {
  return snapshots.map((snapshot) => {
    const previousGeneration = activeGeneration;
    activeGeneration = ++writeGeneration;
    return { ...snapshot, previousGeneration, generation: activeGeneration };
  });
}

export async function restoreManualProjectOrderSnapshot(snapshot: ManualProjectOrderSnapshot) {
  const { sidebarProjectSortOrder, sidebarManualProjectOrder } = getClientSettings();
  if (
    snapshot.generation !== activeGeneration ||
    sidebarProjectSortOrder !== "manual" ||
    sidebarManualProjectOrder?.length !== snapshot.order.length ||
    !sidebarManualProjectOrder.every((key, index) => key === snapshot.order[index])
  ) {
    return false;
  }
  ++writeGeneration;
  activeGeneration = snapshot.previousGeneration;
  const persisted = updateClientSettings(snapshot.previous);
  mirrorOrder(snapshot.previous.sidebarManualProjectOrder);
  await persisted;
  return true;
}

export function clearManualProjectOrder(
  write: (patch: ProjectOrderPatch) => void | Promise<void> = updateClientSettings,
) {
  activeGeneration = ++writeGeneration;
  const persisted = write({
    sidebarProjectSortOrder: DEFAULT_SIDEBAR_PROJECT_SORT_ORDER,
    sidebarManualProjectOrder: [],
  });
  mirrorOrder([]);
  return persisted;
}

export async function reorderProjects(
  groups: readonly ProjectOrderGroup[],
  from: number,
  to: number,
) {
  if (!isClientSettingsHydrated()) {
    try {
      await ensureClientSettingsHydrated();
    } catch {
      // The legacy drag handler cannot reconstruct offline slots without the saved order.
      return;
    }
  }
  const order = dropProjectAtEdge(
    groups,
    from,
    to,
    from < to ? "after" : "before",
    getEffectiveManualProjectOrder(),
  );
  if (order) await commitManualProjectOrder(order);
}
