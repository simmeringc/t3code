import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  type AuthSessionState,
  AuthOrchestrationReadScope,
  AuthSourceControlWriteScope,
  EnvironmentId,
  ProjectId,
} from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it } from "vite-plus/test";
import * as EnvironmentRegistry from "../connection/registry.ts";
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
