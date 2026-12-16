import { expect, it } from "@effect/vitest";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  type AuthSessionState,
  EnvironmentId,
  ProjectId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type SupervisorConnectionState,
  type PreparedConnection,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import { createPlanBoardEnvironmentAtoms } from "./planBoard.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";

const environmentId = EnvironmentId.make("first");
const other = EnvironmentId.make("second");
const input = { inferWorktrees: false };

it("isolates queries by environment, project selection and git preference and checks the session", () => {
  const runtime = Atom.runtime(Layer.effect(EnvironmentRegistry.EnvironmentRegistry, Effect.never));
  const atoms = createPlanBoardEnvironmentAtoms(runtime);
  const query = atoms.get({ environmentId, input });
  expect(atoms.get({ environmentId, input: { ...input } })).toBe(query);
  expect(atoms.get({ environmentId: other, input })).not.toBe(query);
  expect(
    atoms.get({ environmentId, input: { ...input, projectIds: [ProjectId.make("only")] } }),
  ).not.toBe(query);
  expect(atoms.get({ environmentId, input: { inferWorktrees: true } })).not.toBe(query);
  const { sessionStateAtom } = createEnvironmentSessionAtoms(runtime);
  const session = (scope: typeof AuthFilesystemReadScope | typeof AuthOrchestrationReadScope) =>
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
      [sessionStateAtom(environmentId), session(AuthFilesystemReadScope)],
      [sessionStateAtom(other), session(AuthOrchestrationReadScope)],
    ],
  });
  try {
    expect(registry.get(atoms.canReadAtom(null))).toBe(false);
    expect(registry.get(atoms.canReadAtom(other))).toBe(false);
    expect(registry.get(atoms.canReadAtom(environmentId))).toBe(true);
  } finally {
    registry.dispose();
  }
});

it.effect(
  "refreshes only mounted queries in the requested environment and releases the cache immediately",
  () =>
    Effect.gen(function* () {
      let calls = 0;
      const session = {
        client: {
          [WS_METHODS.plansGetBoard]: () =>
            Effect.sync(() => {
              calls++;
              return { entries: [] };
            }),
        },
      } as unknown as RpcSession;
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: new PrimaryConnectionTarget({
          environmentId,
          label: "Plans",
          httpBaseUrl: "https://example.test",
          wsBaseUrl: "wss://example.test",
        }),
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
      const atoms = createPlanBoardEnvironmentAtoms(runtime);
      const query = atoms.get({ environmentId, input });
      const registry = AtomRegistry.make();
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      const read = AtomRegistry.getResult(registry, query, { suspendOnWaiting: true });
      const unmount = registry.mount(query);
      yield* read;
      expect(calls).toBe(1);
      registry.set(atoms.refreshTokenAtom(other), 1);
      yield* read;
      expect(calls).toBe(1);
      registry.set(atoms.refreshTokenAtom(environmentId), 1);
      yield* read;
      expect(calls).toBe(2);
      unmount();
      yield* Effect.yieldNow;
      registry.set(atoms.refreshTokenAtom(environmentId), 1);
      expect(calls).toBe(2);
      const remount = registry.mount(query);
      yield* read;
      expect(calls).toBe(3);
      remount();
    }),
);
