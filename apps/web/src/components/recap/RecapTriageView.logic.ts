import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { SnoozePreset } from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentId, RecapTarget, ScopedProjectRef } from "@t3tools/contracts";
import type { TriageWorkspaceItemV1 as Item } from "../../state/triageWorkspace";

export function filterItems(
  items: readonly Item[],
  project: ScopedProjectRef | null,
  query: string,
) {
  const needle = query.trim().toLowerCase();
  return items.filter(
    (item) =>
      (!project || scopedProjectKey(item.projectRef) === scopedProjectKey(project)) &&
      (!needle ||
        [
          item.title,
          item.projectTitle,
          item.branch,
          item.modelBadge?.model,
          item.pendingRequest?.summary,
          item.errorSummary,
          item.draftPreview,
        ].some((value) => value?.toLowerCase().includes(needle))),
  );
}

export function recapBatches(items: readonly Item[]) {
  const groups = new Map<EnvironmentId, RecapTarget[]>();
  for (const {
    threadRef: { environmentId, threadId },
    latestRunId,
  } of items) {
    if (!latestRunId) continue;
    const targets = groups.get(environmentId) ?? [];
    targets.push({ threadId, runId: latestRunId });
    groups.set(environmentId, targets);
  }
  const batches = [];
  for (const [environmentId, targets] of groups) {
    for (let i = 0; i < targets.length; i += 50)
      batches.push({ environmentId, input: { targets: targets.slice(i, i + 50) } });
  }
  return batches;
}

export function actionsFor(item: Item, operate: boolean) {
  return {
    reply: operate && item.pendingRequest === null,
    queue: item.awarenessPhase === "starting" || item.awarenessPhase === "running",
    settle: operate,
    snooze: operate,
    title: operate,
  };
}
export const inverse = {
  visit: "markUnread",
  markUnread: "visit",
  settle: "unsettle",
  snooze: "unsnooze",
} as const;
export type Reversible = keyof typeof inverse;
export type Revision = Pick<Item, "updatedAt" | "latestRunId">;
export type Undo = Revision & Pick<Item, "threadRef"> & { action: Reversible; expires: number };
export function undoAction(undo: Undo, current: Revision | null, now: number) {
  return now < undo.expires &&
    current?.updatedAt === undo.updatedAt &&
    current.latestRunId === undo.latestRunId
    ? inverse[undo.action]
    : null;
}
export function snoozeLabel(preset: SnoozePreset) {
  return [preset.label, preset.whenLabel].filter(Boolean).join(" · ");
}
