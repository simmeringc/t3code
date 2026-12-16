import { scopedProjectKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { normalizeProjectPathForComparison as normalize } from "@t3tools/client-runtime/state/projects";
import type {
  EnvironmentId,
  PlanDocumentProgress,
  ProjectPlanBoardEntry,
  ScopedProjectRef,
  ScopedThreadRef,
  ThreadRecapEntry,
} from "@t3tools/contracts";
import { msg, part, plural } from "gt-react";
import type {
  TriageWorkspaceItemV1 as Item,
  TriageWorkspaceSnapshotV1,
} from "../../state/triageWorkspace";

export const boardStateLabels = {
  inferred: msg("Inferred from git"),
  missing: msg("No plans"),
  inaccessible: msg("Inaccessible"),
  unsupported: msg("Unsupported"),
  malformed: msg("Malformed"),
};

export function progressLabel({ done, total }: PlanDocumentProgress) {
  if (total === null) return msg("No slice count");
  if (done !== null) return msg`${{ done }}/${{ total }}`;
  return msg`${plural({ total }, { one: part`${{ total }} slice`, other: part`${{ total }} slices` })}`;
}

function roleOf(item: Item, child: boolean) {
  if (item.childThreadRefs.length || /^autopilot:/i.test(item.title)) return "master";
  if (!child) return "thread";
  if (/\b(?:re[- ]?)?review(?:er)?\b/i.test(item.title)) return "reviewer";
  if (/\b(?:executor|slice)\b/i.test(item.title)) return "executor";
  return "subagent";
}

export function resolvePlanDocumentTarget(
  items: readonly Item[],
  project: ScopedProjectRef,
  workspaceRoot: string,
  active: ScopedThreadRef | null = null,
): Item | null {
  const root = normalize(workspaceRoot);
  if (!root) return null;
  let newest: Item | null = null;
  for (const item of items) {
    if (
      item.threadRef.environmentId !== project.environmentId ||
      scopedProjectKey(item.projectRef) !== scopedProjectKey(project) ||
      !item.checkoutCwd ||
      normalize(item.checkoutCwd) !== root
    )
      continue;
    if (active && scopedThreadKey(item.threadRef) === scopedThreadKey(active)) return item;
    if (!newest || Date.parse(item.updatedAt) > Date.parse(newest.updatedAt)) newest = item;
  }
  return newest;
}

export function groupBy<T, K>(items: readonly T[], keyOf: (item: T) => K) {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

export function indexPlanThreads(
  snapshot: TriageWorkspaceSnapshotV1,
  recaps: ReadonlyMap<string, ThreadRecapEntry>,
) {
  const byKey = new Map(snapshot.items.map((item) => [item.threadKey, item]));
  const parents = new Map<string, Item>();
  for (const item of snapshot.items) {
    for (const ref of item.childThreadRefs) parents.set(scopedThreadKey(ref), item);
  }
  const threads = snapshot.items.map((item) => {
    const parentRef = item.parentThreadRef ?? item.delegatedFrom;
    const parent = parentRef ? byKey.get(scopedThreadKey(parentRef)) : parents.get(item.threadKey);
    const isChildAgent =
      item.relationshipToParent === "subagent" ||
      !!item.delegatedFrom ||
      (item.relationshipToParent === null && !!(parent || parentRef));
    const role = roleOf(item, isChildAgent);
    const recap = recaps.get(item.threadKey);
    const cached =
      recap && recap.runId === item.latestRunId && recap.generationState !== "stale_run"
        ? recap
        : null;
    return {
      item,
      role,
      parentTitle: parent?.title ?? item.delegatedFrom?.title,
      checkout: item.checkoutCwd ? normalize(item.checkoutCwd) : null,
      hop: item.title.match(/\bhop\s+(\d+\s*\/\s*\d+)\b/i)?.[1],
      slice: item.title.match(/\b(?:\d+[a-z]+-)?S\d+\b/i)?.[0],
      failed: item.hasError || item.awarenessPhase === "failed",
      stopCard: [cached?.headline, cached?.excerpt].some(
        (text) => text && /^[#*>\s[\]-]*stop[- ]card\b/im.test(text),
      ),
      headline: cached?.headline,
    } as const;
  });
  return groupBy(threads, ({ item }) => scopedProjectKey(item.projectRef));
}

function priority(thread: { item: Item; failed: boolean; stopCard: boolean }) {
  if (thread.item.pendingRequest || thread.failed || thread.stopCard) return 0;
  if (thread.item.awarenessPhase === "running" || thread.item.awarenessPhase === "starting")
    return 1;
  return 2;
}

export function planCard(
  environmentId: EnvironmentId,
  entry: ProjectPlanBoardEntry,
  title: string,
  index: ReturnType<typeof indexPlanThreads>,
) {
  const project = { environmentId, projectId: entry.projectId };
  const threads = index.get(scopedProjectKey(project)) ?? [];
  const root = normalize(entry.workspaceRoot);
  const lanes = new Map(entry.worktrees.map((lane) => [normalize(lane.checkoutPath), lane]));
  const groups = groupBy(threads, (thread) => thread.checkout);
  const paths = new Set([...lanes.keys(), ...groups.keys()]);
  return {
    project,
    title,
    entry,
    threads,
    checkouts: Array.from(paths, (path) => {
      const lane = path ? lanes.get(path) : undefined;
      return {
        path,
        main: path === root || !!lane?.isMain,
        lane,
        threads: (groups.get(path) ?? []).toSorted(
          (a, b) => priority(a) - priority(b) || b.item.updatedAt.localeCompare(a.item.updatedAt),
        ),
      };
    }),
  };
}

export type PlanCard = ReturnType<typeof planCard>;

export function matchesPlanSearch({ entry, title, threads }: PlanCard, search: string) {
  const term = search.trim().toLowerCase();
  if (!term) return true;
  const match = (value?: string | null) => value?.toLowerCase().includes(term);
  return (
    match(title) ||
    match(entry.workspaceRoot) ||
    entry.documents.some(
      (doc) =>
        match(doc.title) ||
        match(doc.relativePath) ||
        doc.slices.some((slice) => match(slice.id) || match(slice.title)),
    ) ||
    entry.worktrees.some((lane) => match(lane.branch) || match(lane.checkoutPath)) ||
    threads.some(
      ({ item, role }) =>
        match(item.title) || match(role) || match(item.branch) || match(item.checkoutCwd),
    )
  );
}
