import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  sessionGrantsScope,
  WS_METHODS,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";

export function createRepoCiEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const { sessionStateValueAtom } = createEnvironmentSessionAtoms(runtime);
  const refreshTokenAtom = Atom.family((_environmentId: EnvironmentId) => Atom.make(0));
  const refreshTrigger = ({ environmentId }: { environmentId: EnvironmentId }) =>
    refreshTokenAtom(environmentId);
  const rerunFailedJobs = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:repo-ci:rerun-failed-jobs",
    tag: WS_METHODS.ciRerunFailedJobs,
    concurrency: {
      mode: "singleFlight",
      key: ({ environmentId, input }) =>
        JSON.stringify([
          environmentId,
          input.projectId,
          input.worktreePath ?? null,
          input.runId,
          input.runAttempt,
          input.headSha,
        ]),
    },
  });
  return {
    canReadAtom: Atom.family((environmentId: EnvironmentId | null) =>
      Atom.make((get) => {
        if (environmentId === null) return false;
        const session = get(sessionStateValueAtom(environmentId));
        return session !== null && sessionGrantsScope(session, AuthOrchestrationReadScope);
      }),
    ),
    canRerunAtom: rerunFailedJobs.permissionAtom,
    refreshTokenAtom,
    repoStatus: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:repo-ci:status",
      tag: WS_METHODS.ciGetRepoStatus,
      idleTtlMs: 0,
      refreshTrigger,
    }),
    runJobs: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:repo-ci:jobs",
      tag: WS_METHODS.ciGetRunJobs,
      idleTtlMs: 0,
      refreshTrigger,
    }),
    allReposStatus: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:repo-ci:all",
      tag: WS_METHODS.ciListAllReposStatus,
      idleTtlMs: 0,
      refreshTrigger,
    }),
    rerunFailedJobs,
  };
}
