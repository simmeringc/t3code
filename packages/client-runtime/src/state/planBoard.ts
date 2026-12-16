import {
  AuthFilesystemReadScope,
  type EnvironmentId,
  sessionGrantsScope,
  WS_METHODS,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";

export function createPlanBoardEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const { sessionStateValueAtom } = createEnvironmentSessionAtoms(runtime);
  const refreshTokenAtom = Atom.family((_environmentId: EnvironmentId) => Atom.make(0));
  return {
    canReadAtom: Atom.family((environmentId: EnvironmentId | null) =>
      Atom.make((get) => {
        if (environmentId === null) return false;
        const session = get(sessionStateValueAtom(environmentId));
        return session !== null && sessionGrantsScope(session, AuthFilesystemReadScope);
      }),
    ),
    refreshTokenAtom,
    get: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:plan-board:get",
      tag: WS_METHODS.plansGetBoard,
      idleTtlMs: 0,
      refreshTrigger: ({ environmentId }) => refreshTokenAtom(environmentId),
    }),
  };
}
