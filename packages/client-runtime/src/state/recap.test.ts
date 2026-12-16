import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  type AuthSessionState,
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  EnvironmentId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it } from "vite-plus/test";
import * as EnvironmentRegistry from "../connection/registry.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";
import { createRecapEnvironmentAtoms } from "./recap.ts";

it("isolates recap queries by environment and run and gates generation on operate", () => {
  const runtime = Atom.runtime(Layer.effect(EnvironmentRegistry.EnvironmentRegistry, Effect.never));
  const atoms = createRecapEnvironmentAtoms(runtime);
  const environmentId = EnvironmentId.make("first");
  const threadId = ThreadId.make("thread");
  const input = { targets: [{ threadId, runId: RunId.make("run") }] };
  const query = atoms.get({ environmentId, input });
  expect(atoms.get({ environmentId, input })).toBe(query);
  expect(atoms.get({ environmentId: EnvironmentId.make("other"), input })).not.toBe(query);
  expect(
    atoms.get({ environmentId, input: { targets: [{ threadId, runId: RunId.make("later") }] } }),
  ).not.toBe(query);
  expect(atoms.refresh.requiredScopes()).toEqual([AuthOrchestrationOperateScope]);
  const { sessionStateAtom } = createEnvironmentSessionAtoms(runtime);
  const reader = EnvironmentId.make("reader");
  const session = (
    scope: typeof AuthOrchestrationReadScope | typeof AuthOrchestrationOperateScope,
  ) =>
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
      [sessionStateAtom(environmentId), session(AuthOrchestrationOperateScope)],
    ],
  });
  try {
    expect(registry.get(atoms.refresh.permissionAtom(null))).toBe(false);
    expect(registry.get(atoms.refresh.permissionAtom(reader))).toBe(false);
    expect(registry.get(atoms.refresh.permissionAtom(environmentId))).toBe(true);
  } finally {
    registry.dispose();
  }
});
