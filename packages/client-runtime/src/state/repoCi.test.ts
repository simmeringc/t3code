import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import {
  type AuthSessionState,
  AuthOrchestrationReadScope,
  AuthSourceControlWriteScope,
} from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";
import { createRepoCiEnvironmentAtoms } from "./repoCi.ts";

it("isolates CI queries and gates reruns separately from orchestration reads", () => {
  const runtime = Atom.runtime(Layer.effect(EnvironmentRegistry.EnvironmentRegistry, Effect.never));
  const atoms = createRepoCiEnvironmentAtoms(runtime);
  const environmentId = EnvironmentId.make("first");
  const projectId = ProjectId.make("project");
  const target = { environmentId, input: { projectId } };
  const query = atoms.repoStatus(target);
  expect(atoms.repoStatus({ ...target })).toBe(query);
  expect(atoms.repoStatus({ ...target, environmentId: EnvironmentId.make("other") })).not.toBe(
    query,
  );
  expect(atoms.repoStatus({ environmentId, input: { projectId, branch: "topic" } })).not.toBe(
    query,
  );
  expect(atoms.runJobs({ environmentId, input: { projectId, runId: 1 } })).not.toBe(
    atoms.runJobs({ environmentId, input: { projectId, runId: 2 } }),
  );
  expect(atoms.allReposStatus({ environmentId, input: {} })).not.toBe(
    atoms.allReposStatus({ environmentId, input: { excludeProjectId: projectId } }),
  );
  expect(atoms.rerunFailedJobs.requiredScopes()).toEqual([AuthSourceControlWriteScope]);
  const { sessionStateAtom } = createEnvironmentSessionAtoms(runtime);
  const reader = EnvironmentId.make("reader");
  const session = (scope: typeof AuthOrchestrationReadScope | typeof AuthSourceControlWriteScope) =>
    AsyncResult.success({
      authenticated: true,
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "t3_session",
      },
      permissions: [scope],
    } satisfies AuthSessionState);
  const registry = AtomRegistry.make({
    initialValues: [
      [sessionStateAtom(reader), session(AuthOrchestrationReadScope)],
      [sessionStateAtom(environmentId), session(AuthSourceControlWriteScope)],
    ],
  });
  try {
    expect(registry.get(atoms.canReadAtom(null))).toBe(false);
    expect(registry.get(atoms.canReadAtom(reader))).toBe(true);
    expect(registry.get(atoms.canReadAtom(environmentId))).toBe(false);
    expect(registry.get(atoms.canRerunAtom(null))).toBe(false);
    expect(registry.get(atoms.canRerunAtom(reader))).toBe(false);
    expect(registry.get(atoms.canRerunAtom(environmentId))).toBe(true);
  } finally {
    registry.dispose();
  }
});

it.effect("coalesces concurrent rerunFailedJobs calls for the same target via singleFlight", () =>
  Effect.gen(function* () {
    const environmentId = EnvironmentId.make("first");
    const projectId = ProjectId.make("project");
    const started = Latch.makeUnsafe();
    const gate = yield* Deferred.make<void>();
    let calls = 0;
    const session = {
      client: {
        [WS_METHODS.ciRerunFailedJobs]: () =>
          Effect.gen(function* () {
            calls++;
            started.openUnsafe();
            yield* Deferred.await(gate);
            return { outcome: "accepted" as const, message: "GitHub accepted the rerun." };
          }),
      },
    } as unknown as RpcSession;
    const connectionTarget = new PrimaryConnectionTarget({
      environmentId,
      label: "CI",
      httpBaseUrl: "https://example.test",
      wsBaseUrl: "wss://example.test",
    });
    const prepared: PreparedConnection = {
      environmentId,
      label: "CI",
      httpBaseUrl: "https://example.test",
      socketUrl: "wss://example.test",
      httpAuthorization: null,
      target: connectionTarget,
    };
    const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
      target: connectionTarget,
      state: yield* SubscriptionRef.make<SupervisorConnectionState>({
        ...AVAILABLE_CONNECTION_STATE,
        phase: "connected",
        desired: true,
        network: "online",
      }),
      session: yield* SubscriptionRef.make(Option.some(session)),
      prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(
        Option.some(prepared),
      ),
      connect: Effect.void,
      disconnect: Effect.void,
      retryNow: Effect.void,
    });
    const authBody = JSON.stringify({
      authenticated: true,
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "t3_session",
      },
      permissions: [AuthSourceControlWriteScope],
    } satisfies AuthSessionState);
    const runtime = Atom.runtime(
      Layer.mergeAll(
        Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, {
          run: (_, effect) =>
            Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          followStream: (_, stream) =>
            Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        } as EnvironmentRegistry.EnvironmentRegistry["Service"]),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(authBody, {
                  status: 200,
                  headers: { "content-type": "application/json" },
                }),
              ),
            ),
          ),
        ),
      ),
    );
    const atoms = createRepoCiEnvironmentAtoms(runtime);
    const registry = AtomRegistry.make();
    yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
    const command = {
      environmentId,
      input: {
        projectId,
        runId: 12,
        runAttempt: 2,
        headSha: "a".repeat(40),
      },
    };
    const first = yield* Effect.forkChild(atoms.rerunFailedJobs.run(registry, command), {
      startImmediately: true,
    });
    const second = yield* Effect.forkChild(atoms.rerunFailedJobs.run(registry, command), {
      startImmediately: true,
    });
    yield* started.await;
    yield* Deferred.succeed(gate, undefined);
    const [r1, r2] = yield* Effect.all([Fiber.join(first), Fiber.join(second)]);
    expect(calls).toBe(1);
    expect(r1).toEqual({ outcome: "accepted", message: "GitHub accepted the rerun." });
    expect(r2).toEqual(r1);
  }),
);

it.effect("sends one-shot forceRefresh in place without changing atom identity", () =>
  Effect.gen(function* () {
    const environmentId = EnvironmentId.make("first");
    const projectId = ProjectId.make("project");
    const repoFlags: Array<boolean | undefined> = [];
    const otherFlags: Array<boolean | undefined> = [];
    const stamp = "2026-01-01T00:00:00Z";
    const session = {
      client: {
        [WS_METHODS.ciGetRepoStatus]: (input: { forceRefresh?: boolean }) =>
          Effect.sync(() => {
            repoFlags.push(input.forceRefresh);
            return {
              state: "ok" as const,
              repository: null,
              currentBranch: null,
              defaultBranch: null,
              currentBranchRuns: [],
              defaultBranchRuns: [],
              deployments: [],
              fetchedAt: stamp,
              rateLimitResetAt: null,
              errorMessage: null,
            };
          }),
        [WS_METHODS.ciListAllReposStatus]: (input: { forceRefresh?: boolean }) =>
          Effect.sync(() => {
            otherFlags.push(input.forceRefresh);
            return { repos: [], capped: false, fetchedAt: stamp };
          }),
      },
    } as unknown as RpcSession;
    const connectionTarget = new PrimaryConnectionTarget({
      environmentId,
      label: "CI",
      httpBaseUrl: "https://example.test",
      wsBaseUrl: "wss://example.test",
    });
    const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
      target: connectionTarget,
      state: yield* SubscriptionRef.make<SupervisorConnectionState>({
        ...AVAILABLE_CONNECTION_STATE,
        phase: "connected",
        desired: true,
        network: "online",
      }),
      session: yield* SubscriptionRef.make(Option.some(session)),
      prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none()),
      connect: Effect.void,
      disconnect: Effect.void,
      retryNow: Effect.void,
    });
    const runtime = Atom.runtime(
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, {
        run: (_, effect) =>
          Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        followStream: (_, stream) =>
          Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      } as EnvironmentRegistry.EnvironmentRegistry["Service"]),
    );
    const atoms = createRepoCiEnvironmentAtoms(runtime);
    const registry = AtomRegistry.make();
    yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
    const repoAtom = atoms.repoStatus({ environmentId, input: { projectId } });
    const otherAtom = atoms.allReposStatus({
      environmentId,
      input: { excludeProjectId: projectId },
    });
    const unmountRepo = registry.mount(repoAtom);
    const unmountOther = registry.mount(otherAtom);
    yield* AtomRegistry.getResult(registry, repoAtom, { suspendOnWaiting: true });
    yield* AtomRegistry.getResult(registry, otherAtom, { suspendOnWaiting: true });
    expect(repoFlags).toEqual([false]);
    expect(otherFlags).toEqual([false]);

    atoms.forceRefresh(registry, repoAtom);
    yield* AtomRegistry.getResult(registry, repoAtom, { suspendOnWaiting: true });
    expect(repoFlags).toEqual([false, true]);
    expect(otherFlags).toEqual([false]);

    registry.refresh(repoAtom);
    yield* AtomRegistry.getResult(registry, repoAtom, { suspendOnWaiting: true });
    expect(repoFlags).toEqual([false, true, false]);

    atoms.forceRefresh(registry, otherAtom);
    yield* AtomRegistry.getResult(registry, otherAtom, { suspendOnWaiting: true });
    expect(otherFlags).toEqual([false, true]);

    registry.refresh(otherAtom);
    yield* AtomRegistry.getResult(registry, otherAtom, { suspendOnWaiting: true });
    expect(otherFlags).toEqual([false, true, false]);
    unmountRepo();
    unmountOther();
  }),
);
