import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { Project } from "@t3tools/contracts/project";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as PushoverAwarenessNotifier from "./PushoverAwarenessNotifier.ts";

const ENV_ID = EnvironmentId.make("env-local-test");
const PROJECT_ID = ProjectId.make("proj-1");
const THREAD_ID = ThreadId.make("mcp:thread-1");
const CHILD_THREAD_ID = ThreadId.make("mcp:child-1");
const BASE_TIME = "2026-12-13T19:00:00.000Z";

function makeShell(
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  return {
    id: THREAD_ID,
    projectId: PROJECT_ID,
    title: "Daily Upstream Monitor",
    providerInstanceId: ProviderInstanceId.make("cursor"),
    modelSelection: { instanceId: ProviderInstanceId.make("cursor"), model: "grok-4.7" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: THREAD_ID, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: null,
    linkedPullRequest: null,
    status: "running",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestUserMessageAt: null,
    createdAt: DateTime.makeUnsafe(BASE_TIME),
    updatedAt: DateTime.makeUnsafe(BASE_TIME),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    ...overrides,
  };
}

function makeProject(): Project {
  return {
    id: PROJECT_ID,
    title: "T3",
    workspaceRoot: "/tmp/t3code",
    defaultModelSelection: null,
    scripts: [],
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
    deletedAt: null,
  };
}

describe("PushoverAwarenessNotifier", () => {
  it("parses valid pushover.json and rejects disabled or incomplete config", () => {
    const valid = PushoverAwarenessNotifier.parsePushoverConfigJson(
      JSON.stringify({
        enabled: true,
        appToken: "app-tok-123",
        userKey: "user-key-456",
        device: "test-phone",
        onlyWhenMacIdleSeconds: 45,
        events: {
          completed: { priority: 5, sound: "pop" },
        },
      }),
    );
    assert.isNotNull(valid);
    assert.strictEqual(valid!.appToken, "app-tok-123");
    assert.strictEqual(valid!.userKey, "user-key-456");
    assert.strictEqual(valid!.device, "test-phone");
    assert.strictEqual(valid!.onlyWhenMacIdleSeconds, 45);
    assert.strictEqual(valid!.events.completed.priority, 2);
    assert.strictEqual(valid!.events.completed.retry, 60);
    assert.strictEqual(valid!.events.completed.expire, 600);
    assert.strictEqual(valid!.events.completed.sound, "pop");
    assert.strictEqual(valid!.events.waiting_for_approval.priority, 1);
    assert.strictEqual(valid!.redactMode, "off");
    assert.strictEqual(valid!.quietHours.enabled, false);

    assert.isNull(
      PushoverAwarenessNotifier.parsePushoverConfigJson(
        JSON.stringify({ enabled: false, appToken: "a", userKey: "u" }),
      ),
    );
    assert.isNull(
      PushoverAwarenessNotifier.parsePushoverConfigJson(
        JSON.stringify({ enabled: true, appToken: "", userKey: "u" }),
      ),
    );
    assert.isNull(
      PushoverAwarenessNotifier.parsePushoverConfigJson(
        JSON.stringify({
          enabled: true,
          appToken: "a",
          userKey: "u",
          endpointUrl: "http://evil.example.com/hook",
        }),
      ),
    );
    assert.isNull(
      PushoverAwarenessNotifier.parsePushoverConfigJson(
        JSON.stringify({
          enabled: true,
          appToken: "a",
          userKey: "u",
          endpointUrl: "http://127.0.0.1.evil.example.com/hook",
        }),
      ),
    );
    const localEndpoint = PushoverAwarenessNotifier.parsePushoverConfigJson(
      JSON.stringify({
        enabled: true,
        appToken: "a",
        userKey: "u",
        endpointUrl: "http://127.0.0.1:8080/messages.json",
        redactMode: "stict",
      }),
    );
    assert.isNotNull(localEndpoint);
    assert.strictEqual(localEndpoint!.endpointUrl, "http://127.0.0.1:8080/messages.json");
    assert.strictEqual(localEndpoint!.redactMode, "strict");
  });

  it.effect(
    "sends approval, completion, and failure alerts with exact deep links and deduplication",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(BASE_TIME));
        const sentPayloads: Array<PushoverAwarenessNotifier.PushoverPayload> = [];
        const currentShells = new Map<ThreadId, OrchestrationV2ThreadShell>();
        let configJson = JSON.stringify({
          enabled: true,
          appToken: "tok-test",
          userKey: "usr-test",
          device: "test-phone",
        });

        const mockHttp = HttpClient.make((request) =>
          Effect.sync(() => {
            if (request.body._tag === "Uint8Array") {
              const text = new TextDecoder().decode(request.body.body);
              sentPayloads.push(JSON.parse(text) as PushoverAwarenessNotifier.PushoverPayload);
            }
            return HttpClientResponse.fromWeb(
              request,
              new Response(JSON.stringify({ status: 1 }), { status: 200 }),
            );
          }),
        );

        const notifier = yield* PushoverAwarenessNotifier.makeWithOptions({
          completionConfirmDelayMs: 0,
          getMacIdleSeconds: () => Effect.succeed(999),
        }).pipe(
          Effect.provideService(ServerConfig.ServerConfig, {
            stateDir: "/tmp/t3-pushover-test",
          } as ServerConfig.ServerConfig["Service"]),
          Effect.provideService(ServerEnvironment.ServerEnvironment, {
            getEnvironmentId: Effect.succeed(ENV_ID),
          } as ServerEnvironment.ServerEnvironment["Service"]),
          Effect.provideService(ThreadManagementService.ThreadManagementService, {
            streamDomainEvents: Stream.empty,
            getAgentAwarenessSnapshot: (id?: ThreadId) =>
              Effect.sync(() => {
                if (id !== undefined) {
                  const found = currentShells.get(id);
                  return { threads: found ? [found] : [] };
                }
                return { threads: [...currentShells.values()] };
              }),
          } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
          Effect.provideService(ProjectService.ProjectService, {
            getById: () => Effect.succeedSome(makeProject()),
          } as unknown as ProjectService.ProjectService["Service"]),
          Effect.provideService(FileSystem.FileSystem, {
            readFileString: () => Effect.sync(() => configJson),
          } as unknown as FileSystem.FileSystem),
          Effect.provideService(Path.Path, {
            join: (...parts: ReadonlyArray<string>) => parts.join("/"),
          } as unknown as Path.Path),
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provideService(
            ChildProcessSpawner.ChildProcessSpawner,
            {} as unknown as ChildProcessSpawner.ChildProcessSpawner["Service"],
          ),
          Effect.provideService(HttpClient.HttpClient, mockHttp),
        );

        // 1. Old completed thread from before startup must NOT alert
        currentShells.set(
          THREAD_ID,
          makeShell({
            status: "completed",
            latestRunId: RunId.make("run-old"),
            latestRunCompletedAt: DateTime.makeUnsafe("2020-01-01T00:00:00.000Z"),
          }),
        );
        yield* notifier.evaluateThread(THREAD_ID);
        yield* notifier.drain;
        assert.strictEqual(sentPayloads.length, 0);

        // 2. Active run transitions to command approval needed -> high-priority alert
        currentShells.set(
          THREAD_ID,
          makeShell({
            status: "running",
            activityRunStatus: "running",
            pendingRuntimeRequest: {
              id: RuntimeRequestId.make("req-cmd-1"),
              kind: "command",
              createdAt: DateTime.makeUnsafe(BASE_TIME),
            },
          }),
        );
        yield* notifier.evaluateThread(THREAD_ID);
        yield* notifier.drain;
        assert.strictEqual(sentPayloads.length, 1);
        assert.strictEqual(sentPayloads[0]!.title, "Approval needed · T3");
        assert.include(sentPayloads[0]!.message, "Daily Upstream Monitor");
        assert.include(sentPayloads[0]!.message, "Needs approval to run a command.");
        assert.include(sentPayloads[0]!.message, "Model: grok-4.7");
        assert.strictEqual(sentPayloads[0]!.priority, 1);
        assert.strictEqual(sentPayloads[0]!.sound, "intermission");
        assert.strictEqual(sentPayloads[0]!.device, "test-phone");
        assert.strictEqual(
          sentPayloads[0]!.url,
          `t3code://threads/${encodeURIComponent(ENV_ID)}/${encodeURIComponent(THREAD_ID)}`,
        );
        assert.strictEqual(sentPayloads[0]!.url_title, "Approve in T3");

        // 3. Re-evaluating same pending approval must NOT duplicate alert
        yield* notifier.evaluateThread(THREAD_ID);
        yield* notifier.drain;
        assert.strictEqual(sentPayloads.length, 1);

        // 4. Thread runs again, then finishes with proposed plan -> Plan ready alert
        currentShells.set(
          THREAD_ID,
          makeShell({ status: "running", activityRunStatus: "running" }),
        );
        yield* notifier.evaluateThread(THREAD_ID);
        yield* notifier.drain;
        assert.strictEqual(sentPayloads.length, 1);

        currentShells.set(
          THREAD_ID,
          makeShell({
            status: "completed",
            activityRunStatus: null,
            hasActionableProposedPlan: true,
            latestRunId: RunId.make("run-2"),
            latestRunCompletedAt: DateTime.makeUnsafe("2099-01-01T00:00:00.000Z"),
          }),
        );
        yield* notifier.evaluateThread(THREAD_ID);
        yield* notifier.drain;
        assert.strictEqual(sentPayloads.length, 2);
        assert.strictEqual(sentPayloads[1]!.title, "Plan ready · T3");
        assert.include(sentPayloads[1]!.message, "Proposed plan is ready to review.");
        assert.strictEqual(sentPayloads[1]!.priority, 0);
        assert.strictEqual(sentPayloads[1]!.sound, "tugboat");

        // 5. Subagent waiting on user input bubbles up to parent thread
        currentShells.set(
          THREAD_ID,
          makeShell({
            status: "running",
            activityRunStatus: "running",
            latestRunId: RunId.make("run-3"),
          }),
        );
        currentShells.set(
          CHILD_THREAD_ID,
          makeShell({
            id: CHILD_THREAD_ID,
            title: "Subagent",
            lineage: {
              rootThreadId: THREAD_ID,
              parentThreadId: THREAD_ID,
              relationshipToParent: "subagent",
            },
            createdBy: "agent",
            creationSource: "mcp",
            activityRunStatus: "running",
            pendingRuntimeRequest: {
              id: RuntimeRequestId.make("req-sub-1"),
              kind: "user_input",
              userOnly: true,
              createdAt: DateTime.makeUnsafe("2099-01-01T00:05:00.000Z"),
            },
            updatedAt: DateTime.makeUnsafe("2099-01-01T00:05:00.000Z"),
          }),
        );
        yield* notifier.evaluateThread(CHILD_THREAD_ID);
        yield* notifier.drain;
        assert.strictEqual(sentPayloads.length, 3);
        assert.strictEqual(sentPayloads[2]!.title, "Input needed · T3");
        assert.include(sentPayloads[2]!.message, "A subagent needs your input.");
        assert.strictEqual(sentPayloads[2]!.priority, 1);

        // 6. Failure alerts with high priority
        currentShells.delete(CHILD_THREAD_ID);
        yield* notifier.evaluateThread(CHILD_THREAD_ID);
        currentShells.set(
          THREAD_ID,
          makeShell({
            status: "failed",
            activityRunStatus: null,
            latestRunId: RunId.make("run-4"),
            latestRunCompletedAt: DateTime.makeUnsafe("2099-01-01T00:10:00.000Z"),
          }),
        );
        yield* notifier.evaluateThread(THREAD_ID);
        yield* notifier.drain;
        assert.strictEqual(sentPayloads.length, 4);
        assert.strictEqual(sentPayloads[3]!.title, "Agent failed · T3");
        assert.strictEqual(sentPayloads[3]!.priority, 1);
        assert.strictEqual(sentPayloads[3]!.sound, "falling");

        // 7. When Mac idle gate is configured and Mac is active, skip sending
        configJson = JSON.stringify({
          enabled: true,
          appToken: "tok-test",
          userKey: "usr-test",
          onlyWhenMacIdleSeconds: 1200,
        });
        currentShells.set(
          THREAD_ID,
          makeShell({
            status: "failed",
            activityRunStatus: null,
            latestRunId: RunId.make("run-5"),
            latestRunCompletedAt: DateTime.makeUnsafe("2099-01-01T00:15:00.000Z"),
          }),
        );
        yield* notifier.evaluateThread(THREAD_ID);
        yield* notifier.drain;
        assert.strictEqual(sentPayloads.length, 4);
      }),
  );

  it.effect(
    "debounces completed alerts by 5 seconds and suppresses false pings if run resumes",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(BASE_TIME));
        const sentPayloads: Array<PushoverAwarenessNotifier.PushoverPayload> = [];
        let currentShell = makeShell({ status: "running", activityRunStatus: "running" });

        const mockHttp = HttpClient.make((request) =>
          Effect.sync(() => {
            if (request.body._tag === "Uint8Array") {
              sentPayloads.push(
                JSON.parse(
                  new TextDecoder().decode(request.body.body),
                ) as PushoverAwarenessNotifier.PushoverPayload,
              );
            }
            return HttpClientResponse.fromWeb(
              request,
              new Response(JSON.stringify({ status: 1 }), { status: 200 }),
            );
          }),
        );

        const notifier = yield* PushoverAwarenessNotifier.makeWithOptions({
          getMacIdleSeconds: () => Effect.succeed(999),
        }).pipe(
          Effect.provideService(ServerConfig.ServerConfig, {
            stateDir: "/tmp/t3-pushover-test",
          } as ServerConfig.ServerConfig["Service"]),
          Effect.provideService(ServerEnvironment.ServerEnvironment, {
            getEnvironmentId: Effect.succeed(ENV_ID),
          } as ServerEnvironment.ServerEnvironment["Service"]),
          Effect.provideService(ThreadManagementService.ThreadManagementService, {
            streamDomainEvents: Stream.empty,
            getAgentAwarenessSnapshot: () => Effect.sync(() => ({ threads: [currentShell] })),
          } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
          Effect.provideService(ProjectService.ProjectService, {
            getById: () => Effect.succeedSome(makeProject()),
          } as unknown as ProjectService.ProjectService["Service"]),
          Effect.provideService(FileSystem.FileSystem, {
            readFileString: () =>
              Effect.succeed(JSON.stringify({ enabled: true, appToken: "tok", userKey: "usr" })),
          } as unknown as FileSystem.FileSystem),
          Effect.provideService(Path.Path, {
            join: (...parts: ReadonlyArray<string>) => parts.join("/"),
          } as unknown as Path.Path),
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provideService(
            ChildProcessSpawner.ChildProcessSpawner,
            {} as unknown as ChildProcessSpawner.ChildProcessSpawner["Service"],
          ),
          Effect.provideService(HttpClient.HttpClient, mockHttp),
        );

        // Mark active, then complete briefly
        yield* notifier.evaluateThread(THREAD_ID);
        yield* notifier.drain;

        currentShell = makeShell({
          status: "completed",
          activityRunStatus: null,
          latestRunId: RunId.make("run-brief"),
          latestRunCompletedAt: DateTime.makeUnsafe("2026-12-13T19:00:01.000Z"),
        });
        yield* notifier.evaluateThread(THREAD_ID);
        yield* notifier.drain;
        assert.strictEqual(sentPayloads.length, 0);

        // Resumes after 2 seconds -> cancels completion alert
        yield* TestClock.adjust("2 seconds");
        currentShell = makeShell({ status: "running", activityRunStatus: "running" });
        yield* notifier.evaluateThread(THREAD_ID);
        yield* notifier.drain;
        yield* TestClock.adjust("5 seconds");
        yield* notifier.drain;
        assert.strictEqual(sentPayloads.length, 0);

        // Truly completes and stays completed past 5 seconds -> sends once
        currentShell = makeShell({
          status: "completed",
          activityRunStatus: null,
          latestRunId: RunId.make("run-final"),
          latestRunCompletedAt: DateTime.makeUnsafe("2026-12-13T19:00:10.000Z"),
        });
        yield* notifier.evaluateThread(THREAD_ID);
        yield* notifier.drain;
        assert.strictEqual(sentPayloads.length, 0);

        yield* TestClock.adjust("5 seconds");
        yield* notifier.drain;
        assert.strictEqual(sentPayloads.length, 1);
        assert.strictEqual(sentPayloads[0]!.title, "Agent finished · T3");
      }),
  );

  it("applies strict/project_only redaction, emergency priority retry/expire, and quiet hours", () => {
    const strictCfg = PushoverAwarenessNotifier.parsePushoverConfigJson(
      JSON.stringify({
        enabled: true,
        appToken: "tok",
        userKey: "usr",
        redactMode: "strict",
        quietHours: {
          enabled: true,
          start: "23:00",
          end: "07:00",
          allowEmergency: false,
          downgradeCompletedTo: -1,
          downgradeBlockingTo: 0,
        },
        events: {
          waiting_for_approval: { priority: 2, retry: 15, expire: 99999, sound: "intermission" },
          completed: { priority: 0, sound: "tugboat" },
        },
      }),
    )!;
    assert.isNotNull(strictCfg);
    assert.strictEqual(strictCfg.redactMode, "strict");
    assert.strictEqual(strictCfg.events.waiting_for_approval.priority, 2);
    assert.strictEqual(strictCfg.events.waiting_for_approval.retry, 30);
    assert.strictEqual(strictCfg.events.waiting_for_approval.expire, 10_800);

    const approvalState = {
      environmentId: ENV_ID,
      threadId: THREAD_ID,
      projectTitle: "secret-quant-repo",
      threadTitle: "Alpha strategy refactor",
      modelTitle: "Gemini 4 Neon",
      phase: "waiting_for_approval" as const,
      headline: "Approval needed",
      updatedAt: BASE_TIME,
      deepLink: `/threads/${encodeURIComponent(ENV_ID)}/${encodeURIComponent(THREAD_ID)}`,
    };
    const approvalThread = makeShell({
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-1"),
        kind: "command",
        createdAt: DateTime.makeUnsafe(BASE_TIME),
      },
    });

    // Daytime (14:00 = 840m): strict redaction + emergency priority 2 with retry/expire
    const daytimeApproval = PushoverAwarenessNotifier.buildPushoverPayload({
      config: strictCfg,
      state: approvalState,
      thread: approvalThread,
      isSubagentWait: false,
      fallbackNowMs: Date.parse(BASE_TIME),
      localMinutesOfDay: 14 * 60,
    })!;
    assert.strictEqual(daytimeApproval.title, "T3 · Approval needed");
    assert.strictEqual(daytimeApproval.message, "Needs approval to run a command.");
    assert.notInclude(JSON.stringify(daytimeApproval), "secret-quant-repo");
    assert.notInclude(JSON.stringify(daytimeApproval), "Alpha strategy");
    assert.notInclude(JSON.stringify(daytimeApproval), "Gemini");
    assert.strictEqual(daytimeApproval.priority, 2);
    assert.strictEqual(daytimeApproval.retry, 30);
    assert.strictEqual(daytimeApproval.expire, 10_800);
    assert.strictEqual(
      daytimeApproval.url,
      `t3code://threads/${encodeURIComponent(ENV_ID)}/${encodeURIComponent(THREAD_ID)}`,
    );

    // Overnight (02:00 = 120m): emergency approval downgraded to 0, retry/expire omitted
    const overnightApproval = PushoverAwarenessNotifier.buildPushoverPayload({
      config: strictCfg,
      state: approvalState,
      thread: approvalThread,
      isSubagentWait: false,
      fallbackNowMs: Date.parse(BASE_TIME),
      localMinutesOfDay: 2 * 60,
    })!;
    assert.strictEqual(overnightApproval.priority, 0);
    assert.isUndefined(overnightApproval.retry);
    assert.isUndefined(overnightApproval.expire);

    // Overnight (23:30 = 1410m): completed downgraded to -1 (silent)
    const overnightDone = PushoverAwarenessNotifier.buildPushoverPayload({
      config: strictCfg,
      state: { ...approvalState, phase: "completed" as const, headline: "Agent finished" },
      thread: makeShell({ status: "completed" }),
      isSubagentWait: false,
      fallbackNowMs: Date.parse(BASE_TIME),
      localMinutesOfDay: 23 * 60 + 30,
    })!;
    assert.strictEqual(overnightDone.title, "T3 · Agent finished");
    assert.strictEqual(overnightDone.message, "Review the completed task.");
    assert.strictEqual(overnightDone.priority, -1);

    // project_only mode keeps project title, still strips thread title and model name
    const projectOnlyCfg = PushoverAwarenessNotifier.parsePushoverConfigJson(
      JSON.stringify({
        enabled: true,
        appToken: "tok",
        userKey: "usr",
        redactMode: "project_only",
      }),
    )!;
    const projectOnlyPayload = PushoverAwarenessNotifier.buildPushoverPayload({
      config: projectOnlyCfg,
      state: approvalState,
      thread: approvalThread,
      isSubagentWait: false,
      fallbackNowMs: Date.parse(BASE_TIME),
      localMinutesOfDay: 14 * 60,
    })!;
    assert.strictEqual(projectOnlyPayload.title, "Approval needed · secret-quant-repo");
    assert.strictEqual(projectOnlyPayload.message, "Needs approval to run a command.");
    assert.notInclude(projectOnlyPayload.message, "Alpha strategy");
    assert.notInclude(projectOnlyPayload.message, "Gemini");
  });
});
