import { useAtomValue } from "@effect/atom-react";
import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentProject, ThreadStructure } from "@t3tools/client-runtime/state/models";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { resolveThreadRequest } from "@t3tools/client-runtime/state/thread-status";
import { getUserQueuedThreadRuns } from "@t3tools/client-runtime/state/thread-workflows";
import {
  isListedThreadLineage,
  type IsoDateTime,
  type OrchestrationV2DelegatedFrom,
  type ProviderInstanceId,
  type RunId,
  type ScopedProjectRef,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { projectThreadAwarenessV2, type AgentAwarenessPhase } from "@t3tools/shared/agentAwareness";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";

import { resolveDoneThreadKeys, useSnoozeWakeClock } from "../components/Sidebar.logic";
import {
  composerDraftHasUserContent,
  type ComposerThreadDraftState,
  useComposerDraftStore,
} from "../composerDraftStore";
import { useNowMinute } from "../hooks/useNowMinute";
import { isLatestRunSettled } from "../session-logic";
import type { SidebarThreadSummary } from "../types";
import { useUiStateStore } from "../uiStateStore";
import { useProjects, useQuietThreadShells } from "./entities";
import type { CommandCenterCoreTabId } from "./recapOverlayStore";
import {
  environmentThreadDetails,
  environmentThreadShells,
  environmentThreadStateAtom,
} from "./threads";

export type TriageWorkspaceTabId = CommandCenterCoreTabId;
export type ThreadLineageRelationship = NonNullable<
  SidebarThreadSummary["lineage"]["relationshipToParent"]
>;
export type DelegatedFromRef = OrchestrationV2DelegatedFrom;

export interface TriagePendingRequestSummaryV1 {
  readonly kind: "approval" | "user_input" | "secret" | "link" | "plan";
  readonly count: number;
  readonly summary: string | null;
}

export interface TriageWorkspaceItemV1 {
  readonly threadRef: ScopedThreadRef;
  readonly threadKey: string;
  readonly title: string;
  readonly projectRef: ScopedProjectRef;
  readonly projectTitle: string;
  readonly workspaceRoot: string | null;
  readonly checkoutCwd: string | null;
  readonly branch: string | null;
  readonly updatedAt: IsoDateTime;
  readonly parentThreadRef: ScopedThreadRef | null;
  readonly relationshipToParent: ThreadLineageRelationship | null;
  readonly delegatedFrom: DelegatedFromRef | null;
  readonly childThreadRefs: ReadonlyArray<ScopedThreadRef>;
  readonly awarenessPhase: AgentAwarenessPhase | null;
  readonly isUnreadDone: boolean;
  readonly isSnoozed: boolean;
  readonly snoozedUntil: IsoDateTime | null;
  readonly hasDraft: boolean;
  readonly draftPreview: string | null;
  readonly queuedCount: number | null;
  readonly pendingRequest: TriagePendingRequestSummaryV1 | null;
  readonly hasError: boolean;
  readonly errorSummary: string | null;
  readonly latestRunId: RunId | null;
  readonly waitAgeMs: number | null;
  readonly pullRequestBadge: { readonly number: number; readonly status: string } | null;
  readonly modelBadge: {
    readonly providerInstanceId: ProviderInstanceId;
    readonly model: string;
  } | null;
  readonly tab: TriageWorkspaceTabId | null;
}

export interface TriageWorkspaceSnapshotV1 {
  readonly version: 1;
  readonly items: ReadonlyArray<TriageWorkspaceItemV1>;
  readonly buckets: Record<TriageWorkspaceTabId, ReadonlyArray<TriageWorkspaceItemV1>>;
  readonly counts: Record<TriageWorkspaceTabId, number>;
  readonly attentionCount: number;
}

function preview(text?: string | null): string | null {
  return text?.trim().replace(/\s+/g, " ").slice(0, 160) || null;
}

function pendingKind(thread: SidebarThreadSummary): TriagePendingRequestSummaryV1["kind"] | null {
  const request = resolveThreadRequest(thread);
  if (request === "approval") return "approval";
  if (request === "input" || request === "action") return "user_input";
  if (
    thread.interactionMode === "plan" &&
    thread.hasActionableProposedPlan &&
    isLatestRunSettled(thread.latestRun, thread.runtime)
  ) {
    return "plan";
  }
  return null;
}

function summarizeRequest(
  thread: SidebarThreadSummary,
  kind: TriagePendingRequestSummaryV1["kind"] | null,
  detail?: ThreadStructure,
): TriagePendingRequestSummaryV1 | null {
  if (kind === null) return null;
  const request = thread.source.pendingRuntimeRequest;
  if (!detail || !request || kind === "plan") return { kind, count: 1, summary: null };
  if (request.userOnly) {
    const card = detail.turnItems.findLast((item) => String(item.id) === request.id);
    if (card?.type === "secret_request") return { kind: "secret", count: 1, summary: null };
    if (card?.type === "link_request") return { kind: "link", count: 1, summary: null };
  }
  const pending = detail.runtimeRequests.filter(
    (item) =>
      item.status === "pending" &&
      item.kind !== "auth_refresh" &&
      item.kind !== "dynamic_tool_call",
  );
  const card = detail.turnItems.findLast(
    (item) =>
      (item.type === "approval_request" || item.type === "user_input_request") &&
      item.requestId === request.id,
  );
  const summary =
    card?.type === "approval_request"
      ? (card.prompt ?? card.reason)
      : card?.type === "user_input_request"
        ? card.questions[0]?.question
        : null;
  return { kind, count: Math.max(1, pending.length), summary: preview(summary) };
}

function signals(thread: SidebarThreadSummary, projectTitle: string) {
  const awarenessThread =
    !isListedThreadLineage(thread.source.lineage) || thread.source.delegatedFrom != null
      ? {
          ...thread.source,
          lineage: {
            rootThreadId: thread.source.id,
            parentThreadId: null,
            relationshipToParent: null,
          },
          delegatedFrom: undefined,
        }
      : thread.source;
  const awarenessPhase =
    projectThreadAwarenessV2({
      environmentId: thread.environmentId,
      project: { title: projectTitle },
      thread: awarenessThread,
    })?.phase ?? null;
  const liveRequest = resolveThreadRequest(thread);
  const kind = pendingKind(thread);
  const errorSummary = preview(thread.source.lastError ?? thread.runtime?.lastError);
  const hasError = errorSummary !== null;
  const isSettled = thread.settledOverride === "settled";
  return {
    awarenessPhase,
    kind,
    hasError,
    errorSummary,
    needsYou: isSettled
      ? liveRequest !== null
      : kind !== null || awarenessPhase === "failed" || hasError,
  };
}

function active(thread: SidebarThreadSummary) {
  return thread.archivedAt === null && thread.deletedAt === null;
}

function keyOf(thread: SidebarThreadSummary) {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

type Project = Pick<EnvironmentProject, "environmentId" | "id" | "title" | "workspaceRoot">;

interface WorkspaceInput {
  readonly now: IsoDateTime;
  readonly threads: ReadonlyArray<SidebarThreadSummary>;
  readonly projects: ReadonlyArray<Project>;
  readonly listedKeys?: ReadonlySet<string>;
  readonly localLastVisitedAtById?: Readonly<Record<string, string>>;
  readonly draftsByThreadKey?: Readonly<Record<string, ComposerThreadDraftState>>;
  readonly detailsByThreadKey?: ReadonlyMap<string, ThreadStructure>;
}

export function buildTriageWorkspaceSnapshotV1(input: WorkspaceInput): TriageWorkspaceSnapshotV1 {
  const { now } = input;
  const nowMs = Date.parse(now);
  const threads = input.threads.filter(active);
  const projects = new Map(
    input.projects.map((p) => [scopedProjectKey(scopeProjectRef(p.environmentId, p.id)), p]),
  );
  const children = new Map<string, ScopedThreadRef[]>();
  function addChild(key: string, ref: ScopedThreadRef) {
    const refs = children.get(key);
    if (refs) refs.push(ref);
    else children.set(key, [ref]);
  }
  const open: SidebarThreadSummary[] = [];
  const snoozed = new Set<string>();
  const listed =
    input.listedKeys ??
    new Set(threads.filter((thread) => isListedThreadLineage(thread.lineage)).map(keyOf));
  for (const thread of threads) {
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    const parent = thread.lineage.parentThreadId;
    const localKey = parent ? scopedThreadKey(scopeThreadRef(thread.environmentId, parent)) : null;
    const remoteKey = thread.delegatedFrom ? scopedThreadKey(thread.delegatedFrom) : null;
    if (localKey) addChild(localKey, ref);
    if (remoteKey && remoteKey !== localKey) addChild(remoteKey, ref);
    const key = scopedThreadKey(ref);
    if (effectiveSnoozed(thread, { now })) snoozed.add(key);
    else if (listed.has(key) && thread.settledOverride !== "settled") open.push(thread);
  }
  const doneOrder = new Map(
    resolveDoneThreadKeys(open, input.localLastVisitedAtById ?? {}, now).map((key, index) => [
      key,
      index,
    ]),
  );
  const buckets: Record<TriageWorkspaceTabId, TriageWorkspaceItemV1[]> = {
    "needs-you": [],
    "unread-done": [],
    "drafts-queued": [],
    working: [],
  };
  const items = threads.map((thread): TriageWorkspaceItemV1 => {
    const threadRef = scopeThreadRef(thread.environmentId, thread.id);
    const threadKey = scopedThreadKey(threadRef);
    const projectRef = scopeProjectRef(thread.environmentId, thread.projectId);
    const project = projects.get(scopedProjectKey(projectRef));
    const projectTitle = project?.title ?? thread.projectId;
    const workspaceRoot = project?.workspaceRoot ?? null;
    const { awarenessPhase, kind, hasError, errorSummary, needsYou } = signals(
      thread,
      projectTitle,
    );
    const detail = input.detailsByThreadKey?.get(threadKey);
    const queuedCount = detail ? getUserQueuedThreadRuns(detail).length : null;
    const draft = input.draftsByThreadKey?.[threadKey];
    const hasDraft = composerDraftHasUserContent(draft);
    const pendingRequest = summarizeRequest(thread, kind, detail);
    const isUnreadDone = doneOrder.has(threadKey);
    const isSnoozed = snoozed.has(threadKey);
    const isSettled = thread.settledOverride === "settled";
    let tab: TriageWorkspaceTabId | null = null;
    if (listed.has(threadKey) && !isSnoozed) {
      if (needsYou) tab = "needs-you";
      else if (isUnreadDone) tab = "unread-done";
      else if ((!isSettled && hasDraft) || (queuedCount ?? 0) > 0) tab = "drafts-queued";
      else if (awarenessPhase === "starting" || awarenessPhase === "running") tab = "working";
    }
    const requestAt = thread.source.pendingRuntimeRequest?.createdAt;
    const waitStart = requestAt
      ? DateTime.toEpochMillis(requestAt)
      : Date.parse(thread.pendingUserInputAt ?? thread.latestRun?.completedAt ?? thread.updatedAt);
    const link = visibleThreadPullRequests(thread.pullRequests)[0];
    const pr = link ?? thread.branchPullRequest ?? thread.linkedPullRequest;
    const { parentThreadId, relationshipToParent } = thread.lineage;
    const item: TriageWorkspaceItemV1 = {
      threadRef,
      threadKey,
      title: thread.title,
      projectRef,
      projectTitle,
      workspaceRoot,
      checkoutCwd: thread.worktreePath ?? workspaceRoot,
      branch: thread.branch,
      updatedAt: thread.updatedAt,
      parentThreadRef: parentThreadId ? scopeThreadRef(thread.environmentId, parentThreadId) : null,
      relationshipToParent,
      delegatedFrom: thread.delegatedFrom ?? null,
      childThreadRefs: children.get(threadKey) ?? [],
      awarenessPhase,
      isUnreadDone,
      isSnoozed,
      snoozedUntil: thread.snoozedUntil,
      hasDraft,
      draftPreview: preview(draft?.prompt),
      queuedCount,
      pendingRequest,
      hasError,
      errorSummary,
      latestRunId: thread.latestRun?.runId ?? null,
      waitAgeMs: needsYou && Number.isFinite(waitStart) ? Math.max(0, nowMs - waitStart) : null,
      pullRequestBadge: pr
        ? { number: pr.number, status: link?.snapshot?.state ?? "unknown" }
        : null,
      modelBadge: {
        providerInstanceId: thread.modelSelection.instanceId,
        model: thread.modelSelection.model,
      },
      tab,
    };
    if (tab) buckets[tab].push(item);
    return item;
  });
  const newest = (a: TriageWorkspaceItemV1, b: TriageWorkspaceItemV1) =>
    b.updatedAt.localeCompare(a.updatedAt) || a.threadKey.localeCompare(b.threadKey);
  buckets["needs-you"].sort(
    (a, b) =>
      (b.waitAgeMs ?? 0) - (a.waitAgeMs ?? 0) ||
      Number(b.pendingRequest !== null) - Number(a.pendingRequest !== null) ||
      newest(a, b),
  );
  buckets["unread-done"].sort(
    (a, b) => (doneOrder.get(a.threadKey) ?? 0) - (doneOrder.get(b.threadKey) ?? 0),
  );
  buckets["drafts-queued"].sort(newest);
  buckets.working.sort(newest);
  const counts = {
    "needs-you": buckets["needs-you"].length,
    "unread-done": buckets["unread-done"].length,
    "drafts-queued": buckets["drafts-queued"].length,
    working: buckets.working.length,
  };
  return { version: 1, items, buckets, counts, attentionCount: counts["needs-you"] };
}

const attentionThreadsAtom = Atom.make((get) =>
  get(environmentThreadShells.navigationThreadShellsAtom).filter((thread) => {
    return active(thread) && signals(thread, "").needsYou;
  }),
).pipe(
  Atom.withEquality(arrayElementsEqual<SidebarThreadSummary>),
  Atom.withLabel("recap-attention-threads"),
);

export function useTriageAttentionCount(): number {
  const threads = useAtomValue(attentionThreadsAtom);
  const now = new Date(useSnoozeWakeClock(threads)).toISOString();
  return threads.filter((thread) => !effectiveSnoozed(thread, { now })).length;
}

// Reading an unmounted detail atom would start a separate transcript stream for every thread.
const loadedDetailsAtom = Atom.make((get) => {
  const details = new Map<string, ThreadStructure>();
  for (const thread of get(environmentThreadShells.quietThreadShellsAtom)) {
    if (!active(thread)) continue;
    const atom = environmentThreadStateAtom(thread.environmentId, thread.id);
    if (!get.registry.getNodes().has(atom)) continue;
    const detail = get(
      environmentThreadDetails.quietThreadAtom(scopeThreadRef(thread.environmentId, thread.id)),
    );
    if (detail) details.set(keyOf(thread), detail.projection);
  }
  return details;
}).pipe(Atom.withLabel("recap-loaded-thread-details"));

export function useTriageWorkspaceSnapshot(): TriageWorkspaceSnapshotV1 {
  const threads = useQuietThreadShells();
  const listed = useAtomValue(environmentThreadShells.navigationThreadShellsAtom);
  const projects = useProjects();
  const detailsByThreadKey = useAtomValue(loadedDetailsAtom);
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const drafts = useComposerDraftStore((state) => state.draftsByThreadKey);
  const sessions = useComposerDraftStore((state) => state.draftThreadsByThreadKey);
  const minute = useNowMinute();
  const wake = useSnoozeWakeClock(threads);
  const draftsByThreadKey = { ...drafts };
  for (const [id, session] of Object.entries(sessions)) {
    const draft = drafts[id];
    const key = scopedThreadKey(session);
    if (draft && !draftsByThreadKey[key]) draftsByThreadKey[key] = draft;
  }
  return buildTriageWorkspaceSnapshotV1({
    now: new Date(Math.max(Date.parse(`${minute}:00Z`), wake)).toISOString(),
    threads,
    projects,
    listedKeys: new Set(listed.map(keyOf)),
    localLastVisitedAtById,
    draftsByThreadKey,
    detailsByThreadKey,
  });
}
