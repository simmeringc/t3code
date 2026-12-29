import { AuthOrchestrationReadScope, sessionGrantsScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Atom from "effect/reactivity/Atom";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";

export function createThreadContextSummaryEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const { sessionStateValueAtom } = createEnvironmentSessionAtoms(runtime);
  const summaries = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:thread-context-summaries",
    tag: WS_METHODS.threadContextSummaries,
    idleTtlMs: 0,
  });
  const canReadAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const session = get(sessionStateValueAtom(environmentId));
      return session !== null && sessionGrantsScope(session, AuthOrchestrationReadScope);
    }).pipe(Atom.withLabel("environment-data:thread-context-summaries:can-read")),
  );
  return {
    summaries,
    canReadAtom,
  };
}
