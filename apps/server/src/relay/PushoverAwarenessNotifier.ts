import type { AgentAwarenessThread } from "../orchestration-v2/ProjectionStore.ts";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isListedThreadLineage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import {
  type AgentAwarenessPhase,
  type AgentAwarenessState,
  type SubagentRequestAwareness,
  projectThreadAwarenessV2,
  subagentUserWait,
  turnItemCanChangeUserWait,
} from "@t3tools/shared/agentAwareness";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { turnItemUpdateCanEndBackgroundWork } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { isSnoozed } from "../orchestration-v2/ThreadSettlementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { forkParked } from "../serverActivation.ts";

export const PUSHOVER_CONFIG_FILENAME = "pushover.json";
export const PUSHOVER_DEFAULT_ENDPOINT = "https://api.pushover.net/1/messages.json";
export const PUSHOVER_COMPLETION_CONFIRM_DELAY_MS = 5_000;

export type PushoverAlertPhase =
  | "waiting_for_approval"
  | "waiting_for_input"
  | "completed"
  | "failed";

export type PushoverRedactMode = "off" | "project_only" | "strict";

export interface PushoverEventRule {
  readonly enabled: boolean;
  readonly priority: number;
  readonly sound: string;
  readonly retry?: number;
  readonly expire?: number;
}

export interface PushoverQuietHours {
  readonly enabled: boolean;
  readonly start: string;
  readonly end: string;
  readonly allowEmergency: boolean;
  readonly downgradeCompletedTo: number;
  readonly downgradeBlockingTo: number;
}

export interface PushoverConfig {
  readonly enabled: boolean;
  readonly appToken: string;
  readonly userKey: string;
  readonly device: string;
  readonly onlyWhenMacIdleSeconds: number;
  readonly endpointUrl: string;
  readonly redactMode: PushoverRedactMode;
  readonly quietHours: PushoverQuietHours;
  readonly events: Readonly<Record<PushoverAlertPhase, PushoverEventRule>>;
}

export interface PushoverPayload {
  readonly token: string;
  readonly user: string;
  readonly title: string;
  readonly message: string;
  readonly priority: number;
  readonly retry?: number;
  readonly expire?: number;
  readonly sound?: string;
  readonly device?: string;
  readonly url: string;
  readonly url_title: string;
  readonly timestamp: number;
}

export const PUSHOVER_DEFAULT_EMERGENCY_RETRY_SECONDS = 60;
export const PUSHOVER_DEFAULT_EMERGENCY_EXPIRE_SECONDS = 600;

export const DEFAULT_PUSHOVER_QUIET_HOURS: PushoverQuietHours = {
  enabled: false,
  start: "23:00",
  end: "07:00",
  allowEmergency: false,
  downgradeCompletedTo: -1,
  downgradeBlockingTo: 0,
};

export const DEFAULT_PUSHOVER_EVENTS: Readonly<Record<PushoverAlertPhase, PushoverEventRule>> = {
  waiting_for_approval: { enabled: true, priority: 1, sound: "intermission" },
  waiting_for_input: { enabled: true, priority: 1, sound: "magic" },
  failed: { enabled: true, priority: 1, sound: "falling" },
  completed: { enabled: true, priority: 0, sound: "tugboat" },
};

const RawEventRuleSchema = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  priority: Schema.optional(Schema.Number),
  sound: Schema.optional(Schema.String),
  retry: Schema.optional(Schema.Number),
  expire: Schema.optional(Schema.Number),
});

const RawQuietHoursSchema = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  start: Schema.optional(Schema.String),
  end: Schema.optional(Schema.String),
  allowEmergency: Schema.optional(Schema.Boolean),
  downgradeCompletedTo: Schema.optional(Schema.Number),
  downgradeBlockingTo: Schema.optional(Schema.Number),
});

const RawPushoverConfigSchema = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  appToken: Schema.optional(Schema.String),
  userKey: Schema.optional(Schema.String),
  device: Schema.optional(Schema.String),
  onlyWhenMacIdleSeconds: Schema.optional(Schema.Number),
  endpointUrl: Schema.optional(Schema.String),
  redactMode: Schema.optional(Schema.String),
  quietHours: Schema.optional(RawQuietHoursSchema),
  events: Schema.optional(
    Schema.Struct({
      waiting_for_approval: Schema.optional(RawEventRuleSchema),
      waiting_for_input: Schema.optional(RawEventRuleSchema),
      failed: Schema.optional(RawEventRuleSchema),
      completed: Schema.optional(RawEventRuleSchema),
    }),
  ),
});

const decodeRawPushoverConfig = Schema.decodeUnknownOption(
  Schema.fromJsonString(RawPushoverConfigSchema),
);

function clampInt(value: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function clampPushoverPriority(value: number | undefined, fallback: number): number {
  return clampInt(value, -2, 2, fallback);
}

function parseRedactMode(value: string | undefined): PushoverRedactMode {
  if (value === undefined) return "off";
  const normalized = value.trim().toLowerCase();
  if (normalized.length === 0) return "off";
  if (normalized === "strict" || normalized === "project_only" || normalized === "off") {
    return normalized;
  }
  return "strict";
}

function isAllowedPushoverEndpoint(endpointUrl: string): boolean {
  try {
    const parsed = new URL(endpointUrl);
    if (parsed.username.length > 0 || parsed.password.length > 0) return false;
    if (parsed.protocol === "https:") return parsed.hostname.length > 0;
    return (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname === "[::1]")
    );
  } catch {
    return false;
  }
}

function parseHhmmMinutes(value: string): number | null {
  const parts = value.trim().split(":");
  if (parts.length !== 2) return null;
  const hour = Number(parts[0]);
  const minute = Number(parts[1]);
  if (
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return null;
  }
  return hour * 60 + minute;
}

export function isInPushoverQuietHours(
  quietHours: PushoverQuietHours,
  localMinutesOfDay: number,
): boolean {
  if (!quietHours.enabled) return false;
  const start = parseHhmmMinutes(quietHours.start);
  const end = parseHhmmMinutes(quietHours.end);
  if (start === null || end === null || start === end) return false;
  if (start < end) {
    return localMinutesOfDay >= start && localMinutesOfDay < end;
  }
  return localMinutesOfDay >= start || localMinutesOfDay < end;
}

function mergeQuietHours(override?: typeof RawQuietHoursSchema.Type): PushoverQuietHours {
  const start =
    override?.start !== undefined && parseHhmmMinutes(override.start) !== null
      ? override.start.trim()
      : DEFAULT_PUSHOVER_QUIET_HOURS.start;
  const end =
    override?.end !== undefined && parseHhmmMinutes(override.end) !== null
      ? override.end.trim()
      : DEFAULT_PUSHOVER_QUIET_HOURS.end;
  return {
    enabled: override?.enabled ?? DEFAULT_PUSHOVER_QUIET_HOURS.enabled,
    start,
    end,
    allowEmergency: override?.allowEmergency ?? DEFAULT_PUSHOVER_QUIET_HOURS.allowEmergency,
    downgradeCompletedTo: clampInt(
      override?.downgradeCompletedTo,
      -2,
      1,
      DEFAULT_PUSHOVER_QUIET_HOURS.downgradeCompletedTo,
    ),
    downgradeBlockingTo: clampInt(
      override?.downgradeBlockingTo,
      -2,
      1,
      DEFAULT_PUSHOVER_QUIET_HOURS.downgradeBlockingTo,
    ),
  };
}

function mergeEventRule(
  phase: PushoverAlertPhase,
  override?: typeof RawEventRuleSchema.Type,
): PushoverEventRule {
  const defaults = DEFAULT_PUSHOVER_EVENTS[phase];
  const priority = clampPushoverPriority(override?.priority, defaults.priority);
  const retry =
    priority === 2
      ? clampInt(override?.retry, 30, 3_600, PUSHOVER_DEFAULT_EMERGENCY_RETRY_SECONDS)
      : undefined;
  const expire =
    priority === 2
      ? clampInt(override?.expire, 60, 10_800, PUSHOVER_DEFAULT_EMERGENCY_EXPIRE_SECONDS)
      : undefined;
  return {
    enabled: override?.enabled ?? defaults.enabled,
    priority,
    sound: (override?.sound ?? defaults.sound).trim(),
    ...(retry !== undefined ? { retry } : {}),
    ...(expire !== undefined ? { expire } : {}),
  };
}

export function parsePushoverConfigJson(raw: string): PushoverConfig | null {
  const decoded = decodeRawPushoverConfig(raw);
  if (Option.isNone(decoded)) return null;
  const value = decoded.value;
  const appToken = value.appToken?.trim() ?? "";
  const userKey = value.userKey?.trim() ?? "";
  if (value.enabled !== true || appToken.length === 0 || userKey.length === 0) {
    return null;
  }
  const endpointUrl = value.endpointUrl?.trim() || PUSHOVER_DEFAULT_ENDPOINT;
  if (!isAllowedPushoverEndpoint(endpointUrl)) {
    return null;
  }
  return {
    enabled: true,
    appToken,
    userKey,
    device: value.device?.trim() ?? "",
    onlyWhenMacIdleSeconds:
      typeof value.onlyWhenMacIdleSeconds === "number" &&
      Number.isFinite(value.onlyWhenMacIdleSeconds) &&
      value.onlyWhenMacIdleSeconds > 0
        ? Math.floor(value.onlyWhenMacIdleSeconds)
        : 0,
    endpointUrl,
    redactMode: parseRedactMode(value.redactMode),
    quietHours: mergeQuietHours(value.quietHours),
    events: {
      waiting_for_approval: mergeEventRule(
        "waiting_for_approval",
        value.events?.waiting_for_approval,
      ),
      waiting_for_input: mergeEventRule("waiting_for_input", value.events?.waiting_for_input),
      failed: mergeEventRule("failed", value.events?.failed),
      completed: mergeEventRule("completed", value.events?.completed),
    },
  };
}

export function isPushoverAlertPhase(phase: AgentAwarenessPhase): phase is PushoverAlertPhase {
  return (
    phase === "waiting_for_approval" ||
    phase === "waiting_for_input" ||
    phase === "completed" ||
    phase === "failed"
  );
}

function truncateText(value: string, maxLength: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

function describeApprovalDetail(
  thread: Pick<AgentAwarenessThread, "pendingRuntimeRequest">,
  isSubagentWait: boolean,
): string {
  if (isSubagentWait) return "A subagent needs your approval.";
  switch (thread.pendingRuntimeRequest?.kind) {
    case "command":
      return "Needs approval to run a command.";
    case "file-change":
      return "Needs approval to edit files.";
    case "file-read":
      return "Needs approval to read files.";
    case "mcp-elicitation":
      return "MCP tool needs your approval.";
    case "dynamic_tool_call":
      return "Tool call needs your approval.";
    case "permission":
      return "Permission requested to continue.";
    default:
      return "Needs your approval to continue.";
  }
}

function describeInputDetail(
  thread: Pick<AgentAwarenessThread, "pendingBackgroundTasks" | "pendingRuntimeRequest">,
  isSubagentWait: boolean,
): string {
  if (isSubagentWait) return "A subagent needs your input.";
  if (thread.pendingRuntimeRequest?.kind === "user_input") {
    return "Agent asked a question and is waiting for your reply.";
  }
  if ((thread.pendingBackgroundTasks ?? []).some((task) => task.needsUserAction === true)) {
    return "A background task needs your input.";
  }
  return "Waiting for your input.";
}

function urlTitleForPhase(phase: PushoverAlertPhase): string {
  switch (phase) {
    case "waiting_for_approval":
      return "Approve in T3";
    case "waiting_for_input":
      return "Reply in T3";
    case "failed":
      return "Inspect in T3";
    case "completed":
      return "Open in T3";
  }
}

export function buildPushoverPayload(input: {
  readonly config: PushoverConfig;
  readonly state: AgentAwarenessState & { readonly phase: PushoverAlertPhase };
  readonly thread: Pick<
    AgentAwarenessThread,
    "hasActionableProposedPlan" | "pendingBackgroundTasks" | "pendingRuntimeRequest"
  >;
  readonly isSubagentWait: boolean;
  readonly fallbackNowMs: number;
  readonly localMinutesOfDay?: number;
}): PushoverPayload | null {
  const { config, state, thread, isSubagentWait, fallbackNowMs } = input;
  const rule = config.events[state.phase];
  if (!rule.enabled) return null;

  let heading: string;
  let detail: string;
  switch (state.phase) {
    case "waiting_for_approval":
      heading = "Approval needed";
      detail = describeApprovalDetail(thread, isSubagentWait);
      break;
    case "waiting_for_input":
      heading = "Input needed";
      detail = describeInputDetail(thread, isSubagentWait);
      break;
    case "failed":
      heading = "Agent failed";
      detail = "The agent run failed.";
      break;
    case "completed":
      heading = thread.hasActionableProposedPlan ? "Plan ready" : "Agent finished";
      detail = thread.hasActionableProposedPlan
        ? "Proposed plan is ready to review."
        : "Review the completed task.";
      break;
  }

  let title: string;
  let message: string;
  if (config.redactMode === "strict") {
    title = truncateText(`T3 · ${heading}`, 250);
    message = truncateText(detail, 1024);
  } else if (config.redactMode === "project_only") {
    const projectLabel = state.projectTitle.trim() || "T3";
    title = truncateText(`${heading} · ${projectLabel}`, 250);
    message = truncateText(detail, 1024);
  } else {
    const projectLabel = state.projectTitle.trim() || "T3";
    const threadLabel = state.threadTitle.trim() || "Untitled thread";
    const modelLabel = state.modelTitle.trim();
    title = truncateText(`${heading} · ${projectLabel}`, 250);
    const messageLines = [threadLabel, detail];
    if (modelLabel.length > 0) {
      messageLines.push(`Model: ${modelLabel}`);
    }
    message = truncateText(messageLines.join("\n"), 1024);
  }

  let priority = rule.priority;
  const localMinutes =
    input.localMinutesOfDay ??
    (() => {
      const localParts = DateTime.toParts(
        DateTime.setZone(DateTime.makeUnsafe(fallbackNowMs), DateTime.zoneMakeLocal()),
      );
      return localParts.hour * 60 + localParts.minute;
    })();
  if (isInPushoverQuietHours(config.quietHours, localMinutes)) {
    if (state.phase === "completed") {
      priority = config.quietHours.downgradeCompletedTo;
    } else if (priority === 2 && !config.quietHours.allowEmergency) {
      priority = config.quietHours.downgradeBlockingTo;
    }
  }

  const deepLinkPath = state.deepLink.startsWith("/") ? state.deepLink.slice(1) : state.deepLink;
  const parsedTimestamp = Date.parse(state.updatedAt);
  const timestamp = Number.isFinite(parsedTimestamp)
    ? Math.floor(parsedTimestamp / 1_000)
    : Math.floor(fallbackNowMs / 1_000);

  return {
    token: config.appToken,
    user: config.userKey,
    title,
    message,
    priority,
    ...(priority === 2
      ? {
          retry: rule.retry ?? PUSHOVER_DEFAULT_EMERGENCY_RETRY_SECONDS,
          expire: rule.expire ?? PUSHOVER_DEFAULT_EMERGENCY_EXPIRE_SECONDS,
        }
      : {}),
    ...(rule.sound.length > 0 ? { sound: rule.sound } : {}),
    ...(config.device.length > 0 ? { device: config.device } : {}),
    url: `t3code://${deepLinkPath}`,
    url_title: urlTitleForPhase(state.phase),
    timestamp,
  };
}

export function buildPushoverAlertKey(input: {
  readonly state: AgentAwarenessState & { readonly phase: PushoverAlertPhase };
  readonly thread: Pick<
    AgentAwarenessThread,
    "latestRunCompletedAt" | "latestRunId" | "pendingRuntimeRequest"
  >;
  readonly subagentWait: SubagentRequestAwareness | null;
}): string {
  const { state, thread, subagentWait } = input;
  if (state.phase === "waiting_for_approval" || state.phase === "waiting_for_input") {
    const waitId = subagentWait?.requestId ?? thread.pendingRuntimeRequest?.id ?? state.updatedAt;
    return `${state.phase}:${waitId}`;
  }
  const runKey =
    thread.latestRunId ??
    (thread.latestRunCompletedAt != null
      ? DateTime.formatIso(thread.latestRunCompletedAt)
      : state.updatedAt);
  return `${state.phase}:${runKey}`;
}

function isTurnItemPayload(
  payload: unknown,
): payload is Pick<OrchestrationV2TurnItem, "type" | "status"> {
  return (
    typeof payload === "object" && payload !== null && "type" in payload && "status" in payload
  );
}

function shouldEvaluateEvent(
  event: Pick<OrchestrationV2DomainEvent, "type"> & { readonly payload?: unknown },
): boolean {
  if (
    event.type === "thread.created" &&
    typeof event.payload === "object" &&
    event.payload !== null &&
    "historyOrigin" in event.payload &&
    event.payload.historyOrigin === "v1_import"
  ) {
    return false;
  }
  switch (event.type) {
    case "thread.created":
    case "thread.archived":
    case "thread.unarchived":
    case "thread.deleted":
    case "thread.metadata-updated":
    case "thread.settled":
    case "thread.model-selection-updated":
    case "thread.provider-switched":
    case "run.created":
    case "run.updated":
    case "runtime-request.updated":
    case "subagent.updated":
    case "provider-thread.updated":
      return true;
    case "turn-item.updated":
      return (
        isTurnItemPayload(event.payload) &&
        (turnItemUpdateCanEndBackgroundWork(event.payload) ||
          turnItemCanChangeUserWait(event.payload))
      );
    default:
      return false;
  }
}

function snoozedCompletion(
  thread: AgentAwarenessThread,
  state: { readonly phase: string } | null,
): boolean {
  if (state?.phase !== "completed" || thread.latestRunCompletedAt == null) return false;
  const completedAt = DateTime.toEpochMillis(thread.latestRunCompletedAt);
  if (thread.snoozedAt != null && completedAt < DateTime.toEpochMillis(thread.snoozedAt)) {
    return false;
  }
  return isSnoozed(thread, completedAt);
}

function terminalWorkSinceStart(thread: AgentAwarenessThread, startedAt: number): boolean {
  return (
    thread.latestRunCompletedAt != null &&
    DateTime.toEpochMillis(thread.latestRunCompletedAt) > startedAt
  );
}

const waitingUser = (thread: AgentAwarenessThread | null) =>
  thread !== null && thread.archivedAt === null ? subagentUserWait(thread) : null;

const readMacIdleSeconds = Effect.fn("PushoverAwarenessNotifier.readMacIdleSeconds")(function* (
  platform: string,
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
) {
  if (platform !== "darwin") return null;
  const stdout = yield* spawner
    .string(ChildProcess.make("/usr/sbin/ioreg", ["-c", "IOHIDSystem", "-d", "4"]))
    .pipe(
      Effect.timeout("1 second"),
      Effect.orElseSucceed(() => null),
    );
  if (stdout === null) return null;
  const match = /"HIDIdleTime"\s*=\s*(\d+)/.exec(stdout);
  if (!match?.[1]) return null;
  const nanos = Number(match[1]);
  return Number.isFinite(nanos) ? Math.floor(nanos / 1_000_000_000) : null;
});

export class PushoverAwarenessNotifier extends Context.Service<
  PushoverAwarenessNotifier,
  {
    readonly evaluateThread: (threadId: ThreadId) => Effect.Effect<void>;
    readonly drain: Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/relay/PushoverAwarenessNotifier") {}

export interface PushoverNotifierOptions {
  readonly completionConfirmDelayMs?: number;
  readonly getMacIdleSeconds?: () => Effect.Effect<number | null>;
  readonly getLocalMinutesOfDay?: () => number;
}

export const makeWithOptions = Effect.fn("PushoverAwarenessNotifier.makeWithOptions")(function* (
  options?: PushoverNotifierOptions,
) {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const httpClient = yield* HttpClient.HttpClient;
  const platform = yield* HostProcess.Platform;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const scope = yield* Effect.scope;

  const configPath = path.join(serverConfig.stateDir, PUSHOVER_CONFIG_FILENAME);
  const startedAt = (yield* DateTime.now).epochMilliseconds;
  const confirmDelayMs = options?.completionConfirmDelayMs ?? PUSHOVER_COMPLETION_CONFIRM_DELAY_MS;
  const getMacIdleSeconds =
    options?.getMacIdleSeconds ?? (() => readMacIdleSeconds(platform, spawner));

  const lastAlertKeyByThread = new Map<ThreadId, string>();
  const activeSinceStart = new Set<ThreadId>();
  const completionConfirmDeadlines = new Map<ThreadId, number>();
  const subagentRequests = new Map<
    ThreadId,
    { readonly topLevelThreadId: ThreadId; readonly requestId: string }
  >();

  let scheduleConfirm: (threadId: ThreadId) => Effect.Effect<void> = () => Effect.void;
  let enqueueTopLevel: (threadId: ThreadId) => Effect.Effect<void> = () => Effect.void;

  const readConfig = Effect.suspend(() => fs.readFileString(configPath)).pipe(
    Effect.map(parsePushoverConfigJson),
    Effect.orElseSucceed(() => null),
  );

  const readAwarenessThread = (threadId: ThreadId) =>
    threads
      .getAgentAwarenessSnapshot(threadId)
      .pipe(Effect.map((snapshot) => snapshot.threads[0] ?? null));

  const findTopLevelThreadId = Effect.fnUntraced(function* (child: AgentAwarenessThread) {
    const seen = new Set<ThreadId>([child.id]);
    let current: AgentAwarenessThread | null = child;
    while (
      current?.lineage.relationshipToParent === "subagent" ||
      current?.lineage.sideChat === true
    ) {
      const parentId: ThreadId | null = current.lineage.parentThreadId;
      if (parentId === null || seen.has(parentId)) return null;
      seen.add(parentId);
      current = yield* readAwarenessThread(parentId);
    }
    return current?.id ?? null;
  });

  const trackSubagentRequest = Effect.fnUntraced(function* (
    threadId: ThreadId,
    threadShell: AgentAwarenessThread | null,
  ) {
    const requestId = waitingUser(threadShell)?.id;
    const previous = subagentRequests.get(threadId);
    if (threadShell === null || requestId === undefined) {
      if (previous === undefined) return;
      subagentRequests.delete(threadId);
      yield* enqueueTopLevel(previous.topLevelThreadId);
      return;
    }
    const topLevelThreadId =
      previous?.topLevelThreadId ?? (yield* findTopLevelThreadId(threadShell));
    if (topLevelThreadId === null) return;
    subagentRequests.set(threadId, { topLevelThreadId, requestId });
    yield* enqueueTopLevel(topLevelThreadId);
  });

  const currentSubagentRequestFor = Effect.fnUntraced(function* (topLevelThreadId: ThreadId) {
    let pending: SubagentRequestAwareness | null = null;
    for (const [childId, entry] of subagentRequests) {
      if (entry.topLevelThreadId !== topLevelThreadId) continue;
      const child = yield* readAwarenessThread(childId);
      const wait = waitingUser(child);
      if (child === null || wait === null) {
        subagentRequests.delete(childId);
        continue;
      }
      if (wait.id !== entry.requestId) {
        subagentRequests.set(childId, { ...entry, requestId: wait.id });
      }
      if (pending === null || DateTime.isGreaterThan(child.updatedAt, pending.updatedAt)) {
        pending = {
          requestId: wait.id,
          updatedAt: child.updatedAt,
          waitsForInput: wait.waitsForInput,
        };
      }
    }
    return pending;
  });

  const sendPushover = Effect.fnUntraced(function* (endpointUrl: string, payload: PushoverPayload) {
    const request = HttpClientRequest.post(endpointUrl).pipe(
      HttpClientRequest.bodyJsonUnsafe(payload),
    );
    const response = yield* httpClient.execute(request).pipe(Effect.timeout("10 seconds"));
    if (response.status < 200 || response.status >= 300) {
      yield* Effect.logWarning("Pushover alert request rejected", {
        status: response.status,
        title: payload.title,
      });
      return false;
    }
    yield* Effect.logInfo("Pushover alert sent", {
      title: payload.title,
      priority: payload.priority,
      url: payload.url,
    });
    return true;
  });

  const evaluateThreadUnsafe = Effect.fnUntraced(function* (threadId: ThreadId) {
    const config = yield* readConfig;
    if (config === null) {
      completionConfirmDeadlines.delete(threadId);
      return;
    }

    const threadShell = yield* readAwarenessThread(threadId);
    yield* trackSubagentRequest(threadId, threadShell);

    if (
      threadShell === null ||
      threadShell.archivedAt !== null ||
      !isListedThreadLineage(threadShell.lineage)
    ) {
      completionConfirmDeadlines.delete(threadId);
      if (threadShell === null || threadShell.archivedAt !== null) {
        lastAlertKeyByThread.delete(threadId);
        activeSinceStart.delete(threadId);
      }
      return;
    }

    const project = yield* projects.getById(threadShell.projectId);
    if (Option.isNone(project)) {
      completionConfirmDeadlines.delete(threadId);
      return;
    }

    const environmentId: EnvironmentId = yield* serverEnvironment.getEnvironmentId;
    const pendingSubagentRequest = yield* currentSubagentRequestFor(threadId);
    const awarenessInput = {
      environmentId,
      project: project.value,
      thread: threadShell,
    };
    const state = projectThreadAwarenessV2({
      ...awarenessInput,
      pendingSubagentRequest,
    });
    if (state === null || snoozedCompletion(threadShell, state)) {
      completionConfirmDeadlines.delete(threadId);
      return;
    }

    if (state.phase === "starting" || state.phase === "running") {
      activeSinceStart.add(threadId);
      completionConfirmDeadlines.delete(threadId);
      return;
    }

    if (!isPushoverAlertPhase(state.phase)) {
      completionConfirmDeadlines.delete(threadId);
      return;
    }

    const alertState = state as AgentAwarenessState & { readonly phase: PushoverAlertPhase };

    if (
      (alertState.phase === "completed" || alertState.phase === "failed") &&
      !activeSinceStart.has(threadId) &&
      !terminalWorkSinceStart(threadShell, startedAt)
    ) {
      completionConfirmDeadlines.delete(threadId);
      return;
    }

    const childDrivesWait =
      pendingSubagentRequest !== null &&
      state.phase !== projectThreadAwarenessV2(awarenessInput)?.phase;
    const alertKey = buildPushoverAlertKey({
      state: alertState,
      thread: threadShell,
      subagentWait: childDrivesWait ? pendingSubagentRequest : null,
    });

    if (lastAlertKeyByThread.get(threadId) === alertKey) {
      completionConfirmDeadlines.delete(threadId);
      return;
    }

    if (alertState.phase === "completed" && confirmDelayMs > 0) {
      const nowMs = (yield* DateTime.now).epochMilliseconds;
      const deadline = completionConfirmDeadlines.get(threadId);
      if (deadline === undefined) {
        completionConfirmDeadlines.set(threadId, nowMs + confirmDelayMs);
        yield* scheduleConfirm(threadId);
        return;
      }
      if (nowMs < deadline) {
        return;
      }
    }
    completionConfirmDeadlines.delete(threadId);

    const nowMs = (yield* DateTime.now).epochMilliseconds;
    const payload = buildPushoverPayload({
      config,
      state: alertState,
      thread: threadShell,
      isSubagentWait: childDrivesWait,
      fallbackNowMs: nowMs,
      ...(options?.getLocalMinutesOfDay !== undefined
        ? { localMinutesOfDay: options.getLocalMinutesOfDay() }
        : {}),
    });
    if (payload === null) {
      lastAlertKeyByThread.set(threadId, alertKey);
      return;
    }

    if (config.onlyWhenMacIdleSeconds > 0) {
      const idleSeconds = yield* getMacIdleSeconds();
      if (idleSeconds !== null && idleSeconds < config.onlyWhenMacIdleSeconds) {
        lastAlertKeyByThread.set(threadId, alertKey);
        yield* Effect.logDebug("Pushover alert skipped; Mac is active", {
          threadId,
          phase: alertState.phase,
          idleSeconds,
          threshold: config.onlyWhenMacIdleSeconds,
        });
        return;
      }
    }

    const sent = yield* sendPushover(config.endpointUrl, payload);
    if (sent) {
      lastAlertKeyByThread.set(threadId, alertKey);
    }
  });

  const worker = yield* makeDrainableWorker((threadId: ThreadId) =>
    evaluateThreadUnsafe(threadId).pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.void;
        return Effect.logWarning("Pushover alert evaluation failed", {
          threadId,
          cause: Cause.pretty(cause),
        });
      }),
    ),
  );

  enqueueTopLevel = (threadId) => worker.enqueue(threadId);

  const confirmTimers = new Map<ThreadId, Fiber.Fiber<void>>();
  scheduleConfirm = Effect.fn("PushoverAwarenessNotifier.scheduleConfirm")(function* (
    threadId: ThreadId,
  ) {
    const existing = confirmTimers.get(threadId);
    if (existing !== undefined) {
      yield* Fiber.interrupt(existing);
    }
    let createdFiber: Fiber.Fiber<void> | undefined;
    const fiber = yield* Effect.sleep(confirmDelayMs).pipe(
      Effect.andThen(worker.enqueue(threadId)),
      Effect.ensuring(
        Effect.sync(() => {
          if (createdFiber !== undefined && confirmTimers.get(threadId) === createdFiber) {
            confirmTimers.delete(threadId);
          }
        }),
      ),
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.void;
        return Effect.logWarning("Pushover deferred confirmation failed", {
          threadId,
          cause: Cause.pretty(cause),
        });
      }),
      Effect.forkIn(scope),
    );
    createdFiber = fiber;
    confirmTimers.set(threadId, fiber);
  });

  const start: PushoverAwarenessNotifier["Service"]["start"] = Effect.fn(
    "PushoverAwarenessNotifier.start",
  )(function* () {
    const initialConfig = yield* readConfig;
    if (initialConfig !== null) {
      yield* Effect.logInfo("Pushover local alerts enabled", {
        configPath,
        onlyWhenMacIdleSeconds: initialConfig.onlyWhenMacIdleSeconds,
        hasDeviceFilter: initialConfig.device.length > 0,
        redactMode: initialConfig.redactMode,
        quietHoursEnabled: initialConfig.quietHours.enabled,
      });
    }
    yield* forkParked(
      Stream.runForEach(threads.streamDomainEvents, (event) => {
        if (!shouldEvaluateEvent(event)) {
          return Effect.void;
        }
        return worker.enqueue(event.threadId);
      }),
    );
  });

  const evaluateThread = Effect.fn("PushoverAwarenessNotifier.evaluateThread")(function* (
    threadId: ThreadId,
  ) {
    yield* worker.enqueue(threadId);
  });

  return PushoverAwarenessNotifier.of({
    evaluateThread,
    drain: worker.drain,
    start,
  });
});

export const make = makeWithOptions();

export const layer = Layer.effect(PushoverAwarenessNotifier, make);
