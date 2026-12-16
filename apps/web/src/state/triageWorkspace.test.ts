import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import type { ComposerThreadDraftState } from "../composerDraftStore";
import {
  makeStreamingTimelineFixture,
  makeThreadFixture,
  makeThreadProjectionFixture,
} from "../test-fixtures";
import { buildTriageWorkspaceSnapshotV1 } from "./triageWorkspace";

const now = "2026-01-01T12:00:00.000Z";
const earlier = DateTime.makeUnsafe("2026-01-01T10:00:00.000Z");
const later = DateTime.makeUnsafe("2026-01-01T11:00:00.000Z");
const env = EnvironmentId.make("local");
const ref = (id: string) => scopeThreadRef(env, ThreadId.make(id));
const key = (id: string) => scopedThreadKey(ref(id));
function thread(id: string, overrides: Partial<OrchestrationV2ThreadShell> = {}) {
  return presentThreadShell(env, {
    ...makeThreadFixture({ id: ThreadId.make(id) }).source,
    latestRunId: RunId.make(id),
    status: "completed",
    updatedAt: earlier,
    latestRunCompletedAt: later,
    lastVisitedAt: earlier,
    ...overrides,
  });
}

const draft: ComposerThreadDraftState = {
  prompt: "  follow up\n  tomorrow  ",
  images: [],
  files: [],
  nonPersistedImageIds: [],
  persistedAttachments: [],
  terminalContexts: [],
  previewAnnotations: [],
  reviewComments: [],
  threadContexts: [],
  environmentContexts: [],
  replyTo: null,
  modelSelectionByProvider: {},
  activeProvider: null,
  runtimeMode: null,
  interactionMode: null,
};
const plan = { interactionMode: "plan", hasActionableProposedPlan: true } as const;
const running = { status: "running", latestRunCompletedAt: null } as const;
const request = {
  kind: "user_input",
  id: RuntimeRequestId.make("card"),
  createdAt: earlier,
} as const;

describe("triage workspace v1", () => {
  it("assigns one tab in priority order without losing independent signals", () => {
    const snapshot = buildTriageWorkspaceSnapshotV1({
      now,
      projects: [],
      threads: [
        thread("plan", plan),
        thread("done"),
        thread("draft", running),
        thread("busy", running),
        thread("starting", { status: "starting", updatedAt: later }),
        thread("failed", { status: "failed", lastError: " failed\n to run " }),
        thread("error", { ...running, lastError: "provider error" }),
      ],
      draftsByThreadKey: { [key("plan")]: draft, [key("done")]: draft, [key("draft")]: draft },
    });
    expect(snapshot.version).toBe(1);
    expect(snapshot.counts).toEqual({
      "needs-you": 3,
      "unread-done": 1,
      "drafts-queued": 1,
      working: 2,
    });
    expect(snapshot.attentionCount).toBe(3);
    expect(snapshot.items[0]).toMatchObject({
      tab: "needs-you",
      isUnreadDone: true,
      hasDraft: true,
      pendingRequest: { kind: "plan" },
    });
    expect(snapshot.buckets["unread-done"][0]).toMatchObject({
      threadKey: key("done"),
      hasDraft: true,
    });
    expect(snapshot.buckets["drafts-queued"][0]).toMatchObject({
      awarenessPhase: "running",
      draftPreview: "follow up tomorrow",
      queuedCount: null,
    });
    expect(snapshot.buckets.working.map((item) => item.threadKey)).toEqual([
      key("starting"),
      key("busy"),
    ]);
    expect(snapshot.items[5]).toMatchObject({
      hasError: true,
      errorSummary: "failed to run",
      awarenessPhase: "failed",
    });
  });

  it("uses completion order and sidebar quiet, visited, woke and snooze rules", () => {
    const snapshot = buildTriageWorkspaceSnapshotV1({
      now,
      projects: [],
      threads: [
        thread("older", { updatedAt: later }),
        thread("quiet", { latestRunQuiet: true }),
        thread("newer", { latestRunCompletedAt: DateTime.makeUnsafe(now) }),
        thread("visited", { lastVisitedAt: undefined }),
        thread("woke", { snoozedUntil: later }),
        thread("asleep", { snoozedAt: earlier, snoozedUntil: DateTime.makeUnsafe("2026-01-02") }),
        thread("archived", { archivedAt: later }),
        thread("deleted", { deletedAt: later }),
      ],
      localLastVisitedAtById: { [key("visited")]: now, [key("older")]: now },
    });
    expect(snapshot.items).toHaveLength(6);
    expect(snapshot.items[1]).toMatchObject({ awarenessPhase: null, isUnreadDone: false });
    expect(snapshot.items[5]).toMatchObject({ isSnoozed: true, tab: null });
    expect(snapshot.buckets["unread-done"].map((item) => item.threadKey)).toEqual([
      key("newer"),
      key("older"),
    ]);
  });

  it("counts only loaded user queues and sorts by last update", () => {
    const detail = makeThreadProjectionFixture();
    const queued = {
      id: RunId.make("queued"),
      threadId: detail.thread.id,
      ordinal: 1,
      providerInstanceId: detail.thread.providerInstanceId,
      modelSelection: detail.thread.modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make("message"),
      rootNodeId: null,
      activeAttemptId: null,
      status: "queued",
      requestedAt: earlier,
      startedAt: null,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    } as const;
    const snapshot = buildTriageWorkspaceSnapshotV1({
      now,
      projects: [],
      threads: [
        thread("unknown", running),
        thread("empty", running),
        thread("queued", { ...running, updatedAt: later }),
      ],
      draftsByThreadKey: { [key("unknown")]: draft, [key("empty")]: { ...draft, prompt: "  " } },
      detailsByThreadKey: new Map([
        [key("empty"), detail],
        [key("queued"), { ...detail, runs: [queued] }],
      ]),
    });
    expect(snapshot.items.map((item) => item.queuedCount)).toEqual([null, 0, 1]);
    expect(snapshot.buckets["drafts-queued"].map((item) => item.threadKey)).toEqual([
      key("queued"),
      key("unknown"),
    ]);
    expect(snapshot.items[1]).toMatchObject({
      tab: "working",
      draftPreview: null,
      hasDraft: false,
    });
  });

  it("orders waits by age and wakes a snoozed question only for a fresh request", () => {
    const snooze = { snoozedAt: earlier, snoozedUntil: DateTime.makeUnsafe("2026-01-02") };
    const snapshot = buildTriageWorkspaceSnapshotV1({
      now,
      projects: [],
      threads: [
        thread("question", { ...snooze, pendingRuntimeRequest: { ...request, createdAt: later } }),
        thread("approval", { pendingRuntimeRequest: { ...request, kind: "command" } }),
        thread("deferred", { ...snooze, pendingRuntimeRequest: request }),
      ],
    });
    expect(snapshot.attentionCount).toBe(2);
    expect(
      snapshot.buckets["needs-you"].map((item) => [item.pendingRequest?.kind, item.waitAgeMs]),
    ).toEqual([
      ["approval", 7200000],
      ["user_input", 3600000],
    ]);
    expect(snapshot.items[2]).toMatchObject({
      tab: null,
      isSnoozed: true,
      pendingRequest: { kind: "user_input" },
    });
  });

  it("summarizes the shell's current approval and counts only outstanding requests", () => {
    const { base, runId } = makeStreamingTimelineFixture();
    const approval = {
      ...request,
      kind: "command",
      nodeId: NodeId.make("node"),
      providerTurnId: null,
      nativeRequestRef: null,
      status: "pending",
      responseCapability: { type: "message" },
      resolvedAt: null,
    } as const;
    const detail = {
      ...makeThreadProjectionFixture(),
      runtimeRequests: [
        approval,
        { ...approval, id: RuntimeRequestId.make("second") },
        { ...approval, id: RuntimeRequestId.make("old"), status: "resolved", resolvedAt: later },
      ],
      turnItems: [
        {
          ...base("approval", runId, 1),
          type: "approval_request",
          requestId: request.id,
          requestKind: "command",
          prompt: "  Review\n changes ",
        },
      ],
    } as const;
    const snapshot = buildTriageWorkspaceSnapshotV1({
      now,
      projects: [],
      threads: [thread("approve", { pendingRuntimeRequest: approval })],
      detailsByThreadKey: new Map([[key("approve"), detail]]),
    });
    expect(snapshot.items[0]?.pendingRequest).toEqual({
      kind: "approval",
      count: 2,
      summary: "Review changes",
    });
  });

  it("matches secret and link cards by shell request id without exposing private details", () => {
    const { base, runId } = makeStreamingTimelineFixture();
    const card = { ...base("card", runId, 0), status: "waiting", reason: "private" } as const;
    const secret: OrchestrationV2TurnItem = {
      ...card,
      type: "secret_request",
      label: "private",
      secretStatus: "pending",
    };
    const link: OrchestrationV2TurnItem = { ...card, type: "link_request", linkStatus: "pending" };
    const waiting = { pendingRuntimeRequest: { ...request, userOnly: true } };
    const detail = makeThreadProjectionFixture();
    const snapshot = buildTriageWorkspaceSnapshotV1({
      now,
      projects: [],
      threads: [thread("secret", waiting), thread("link", waiting), thread("unknown", waiting)],
      detailsByThreadKey: new Map([
        [key("secret"), { ...detail, turnItems: [secret] }],
        [key("link"), { ...detail, turnItems: [link] }],
      ]),
    });
    expect(snapshot.items.map((item) => item.pendingRequest)).toEqual(
      ["secret", "link", "user_input"].map((kind) => ({ kind, count: 1, summary: null })),
    );
  });

  it("keeps scoped lineage and checkout identity even for unlisted and idle family members", () => {
    const parent = thread("parent", { lastVisitedAt: later });
    const remote = EnvironmentId.make("remote");
    const delegatedFrom = { ...ref("parent"), title: parent.title };
    const child = thread("child", {
      lineage: {
        rootThreadId: parent.id,
        parentThreadId: parent.id,
        relationshipToParent: "subagent",
      },
      worktreePath: "/repo/task",
      branch: "task",
    });
    const delegate = presentThreadShell(remote, { ...child.source, delegatedFrom });
    const snapshot = buildTriageWorkspaceSnapshotV1({
      now,
      threads: [parent, child, delegate],
      projects: [
        { id: parent.projectId, environmentId: env, title: "Workspace", workspaceRoot: "/repo" },
      ],
    });
    expect(snapshot.items[0]).toMatchObject({
      projectTitle: "Workspace",
      workspaceRoot: "/repo",
      checkoutCwd: "/repo",
      tab: null,
      childThreadRefs: [ref("child"), scopeThreadRef(remote, child.id)],
    });
    expect(snapshot.items[1]).toMatchObject({
      parentThreadRef: ref("parent"),
      relationshipToParent: "subagent",
      branch: "task",
      checkoutCwd: "/repo/task",
      awarenessPhase: "completed",
      tab: null,
    });
    expect(snapshot.items[2]).toMatchObject({
      delegatedFrom,
      workspaceRoot: null,
      awarenessPhase: "completed",
      tab: null,
    });
  });

  it("keeps live awareness phases on unlisted subagents and remote delegates without triaging them", () => {
    const parent = thread("parent", { lastVisitedAt: later });
    const remote = EnvironmentId.make("remote");
    const delegatedFrom = { ...ref("parent"), title: parent.title };
    const subagentRunning = thread("sub-running", {
      ...running,
      lineage: {
        rootThreadId: parent.id,
        parentThreadId: parent.id,
        relationshipToParent: "subagent",
      },
    });
    const subagentFailed = thread("sub-failed", {
      status: "failed",
      lastError: "tool failed",
      lineage: {
        rootThreadId: parent.id,
        parentThreadId: parent.id,
        relationshipToParent: "subagent",
      },
    });
    const remoteFailed = presentThreadShell(remote, {
      ...subagentFailed.source,
      id: ThreadId.make("remote-failed"),
      delegatedFrom,
    });
    const snapshot = buildTriageWorkspaceSnapshotV1({
      now,
      projects: [],
      threads: [parent, subagentRunning, subagentFailed, remoteFailed],
    });
    expect(snapshot.attentionCount).toBe(0);
    expect(snapshot.counts).toEqual({
      "needs-you": 0,
      "unread-done": 0,
      "drafts-queued": 0,
      working: 0,
    });
    expect(snapshot.items[1]).toMatchObject({ awarenessPhase: "running", tab: null });
    expect(snapshot.items[2]).toMatchObject({ awarenessPhase: "failed", tab: null });
    expect(snapshot.items[3]).toMatchObject({ awarenessPhase: "failed", tab: null });
  });

  it("excludes settled threads from triage unless live runtime requests, queues, or runs remain", () => {
    const detail = makeThreadProjectionFixture();
    const queued = {
      id: RunId.make("queued-settled"),
      threadId: detail.thread.id,
      ordinal: 1,
      providerInstanceId: detail.thread.providerInstanceId,
      modelSelection: detail.thread.modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make("message"),
      rootNodeId: null,
      activeAttemptId: null,
      status: "queued",
      requestedAt: earlier,
      startedAt: null,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    } as const;
    const snapshot = buildTriageWorkspaceSnapshotV1({
      now,
      projects: [],
      threads: [
        thread("settled-failed", {
          settledOverride: "settled",
          status: "failed",
          lastError: "stale error",
        }),
        thread("settled-plan", { settledOverride: "settled", ...plan }),
        thread("settled-draft", { settledOverride: "settled" }),
        thread("settled-approval", {
          settledOverride: "settled",
          pendingRuntimeRequest: { ...request, kind: "command" },
        }),
        thread("settled-queued", { settledOverride: "settled" }),
        thread("settled-running", { settledOverride: "settled", ...running }),
      ],
      draftsByThreadKey: { [key("settled-draft")]: draft },
      detailsByThreadKey: new Map([[key("settled-queued"), { ...detail, runs: [queued] }]]),
    });
    expect(snapshot.attentionCount).toBe(1);
    expect(snapshot.counts).toEqual({
      "needs-you": 1,
      "unread-done": 0,
      "drafts-queued": 1,
      working: 1,
    });
    expect(snapshot.items[0]).toMatchObject({
      hasError: true,
      errorSummary: "stale error",
      tab: null,
      waitAgeMs: null,
    });
    expect(snapshot.items[1]).toMatchObject({
      pendingRequest: { kind: "plan" },
      tab: null,
      waitAgeMs: null,
    });
    expect(snapshot.items[2]).toMatchObject({ hasDraft: true, tab: null });
    expect(snapshot.items[3]).toMatchObject({
      pendingRequest: { kind: "approval" },
      tab: "needs-you",
    });
    expect(snapshot.items[4]).toMatchObject({ queuedCount: 1, tab: "drafts-queued" });
    expect(snapshot.items[5]).toMatchObject({ awarenessPhase: "running", tab: "working" });
  });
});
