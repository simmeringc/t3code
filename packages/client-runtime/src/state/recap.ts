import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createRecapEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    get: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:recap:get",
      tag: WS_METHODS.recapGet,
      idleTtlMs: 0,
    }),
    refresh: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:recap:refresh",
      tag: WS_METHODS.recapRefresh,
    }),
  };
}
