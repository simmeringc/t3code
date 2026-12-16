import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { SnoozePreset } from "@t3tools/client-runtime/state/thread-settled";
import {
  EnvironmentId,
  RunId,
  ThreadId,
  type RecapTarget,
  type ScopedProjectRef,
} from "@t3tools/contracts";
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

export function recapQueryKey(items: readonly Item[]): string {
  const envIds = [...new Set(items.map((item) => item.threadRef.environmentId))].toSorted();
  const batches = recapBatches(items).map((batch) => [
    batch.environmentId,
    batch.input.targets.map((target) => [target.threadId, target.runId] as const),
  ]);
  return JSON.stringify([envIds, batches]);
}

export function parseRecapQueryKey(queryKey: string): {
  readonly envIds: ReadonlyArray<EnvironmentId>;
  readonly batches: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly input: { readonly targets: ReadonlyArray<RecapTarget> };
  }>;
} {
  const parsed: unknown = JSON.parse(queryKey);
  if (!Array.isArray(parsed) || parsed.length !== 2) return { envIds: [], batches: [] };
  const [rawEnvIds, rawBatches] = parsed;
  const envIds = Array.isArray(rawEnvIds)
    ? rawEnvIds
        .filter((id): id is string => typeof id === "string")
        .map((id) => EnvironmentId.make(id))
    : [];
  const batches: Array<{
    readonly environmentId: EnvironmentId;
    readonly input: { readonly targets: ReadonlyArray<RecapTarget> };
  }> = [];
  if (Array.isArray(rawBatches)) {
    for (const rawBatch of rawBatches) {
      if (!Array.isArray(rawBatch) || rawBatch.length !== 2) continue;
      const [rawEnvId, rawTargets] = rawBatch;
      if (typeof rawEnvId !== "string" || !Array.isArray(rawTargets)) continue;
      const targets: RecapTarget[] = [];
      for (const rawTarget of rawTargets) {
        if (!Array.isArray(rawTarget) || rawTarget.length !== 2) continue;
        const [rawThreadId, rawRunId] = rawTarget;
        if (typeof rawThreadId === "string" && typeof rawRunId === "string") {
          targets.push({ threadId: ThreadId.make(rawThreadId), runId: RunId.make(rawRunId) });
        }
      }
      if (targets.length > 0) {
        batches.push({ environmentId: EnvironmentId.make(rawEnvId), input: { targets } });
      }
    }
  }
  return { envIds, batches };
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
export interface Revision {
  readonly updatedAt: Item["updatedAt"];
  readonly latestRunId: Item["latestRunId"];
  readonly settledOverride?: "settled" | "active" | null;
  readonly settledAt?: string | null;
  readonly snoozedAt?: string | null;
  readonly snoozedUntil?: string | null;
}
export type Undo = Pick<Item, "threadRef" | "updatedAt" | "latestRunId"> & {
  readonly action: Reversible;
  readonly expires: number;
  readonly snoozedUntil?: string;
};

function sameTimestamp(left: string | null | undefined, right: string | null | undefined): boolean {
  if (!left || !right) return false;
  if (left === right) return true;
  const leftMs = Date.parse(left);
  const rightMs = Date.parse(right);
  return Number.isFinite(leftMs) && Number.isFinite(rightMs) && leftMs === rightMs;
}

function isNotOlderThan(current: string, baseline: string): boolean {
  const currentMs = Date.parse(current);
  const baselineMs = Date.parse(baseline);
  return Number.isFinite(currentMs) && Number.isFinite(baselineMs)
    ? currentMs >= baselineMs
    : current >= baseline;
}

export function undoAction(undo: Undo, current: Revision | null, now: number) {
  if (now >= undo.expires || !current || current.latestRunId !== undo.latestRunId) return null;
  if (current.updatedAt === undo.updatedAt) return inverse[undo.action];
  if (
    undo.action === "settle" &&
    current.settledOverride === "settled" &&
    sameTimestamp(current.settledAt, current.updatedAt) &&
    isNotOlderThan(current.updatedAt, undo.updatedAt)
  ) {
    return inverse.settle;
  }
  if (
    undo.action === "snooze" &&
    sameTimestamp(current.snoozedUntil, undo.snoozedUntil) &&
    sameTimestamp(current.snoozedAt, current.updatedAt) &&
    isNotOlderThan(current.updatedAt, undo.updatedAt)
  ) {
    return inverse.snooze;
  }
  return null;
}
export function snoozeLabel(preset: SnoozePreset) {
  return [preset.label, preset.whenLabel].filter(Boolean).join(" · ");
}
