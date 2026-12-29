import { AuthOrchestrationReadScope, sessionGrantsScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CiGetRepoStatusInput, CiListAllReposStatusInput } from "@t3tools/contracts/repoCi";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { request } from "../rpc/client.ts";
import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "./runtime.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";

export function createRepoCiEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const { sessionStateValueAtom } = createEnvironmentSessionAtoms(runtime);
  const refreshTokenAtom = Atom.family((_environmentId: EnvironmentId) => Atom.make(0));
  const refreshTrigger = ({ environmentId }: { environmentId: EnvironmentId }) =>
    refreshTokenAtom(environmentId);
  // Atoms owed an explicit forceRefresh: their next read skips server caches without changing keys.
  const pendingRefreshes = new WeakMap<
    AtomRegistry.AtomRegistry,
    WeakMap<Atom.Atom<unknown>, symbol>
  >();
  const owe = (registry: AtomRegistry.AtomRegistry, atom: Atom.Atom<unknown>) => {
    let pending = pendingRefreshes.get(registry);
    if (pending === undefined) {
      pending = new WeakMap();
      pendingRefreshes.set(registry, pending);
    }
    pending.set(atom, Symbol());
  };
  const readOwing = Effect.fn("RepoCiEnvironment.readOwing")(function* <A, ERead, RRead>(
    atom: Atom.Atom<unknown>,
    read: (forceRefresh: boolean) => Effect.Effect<A, ERead, RRead>,
  ) {
    const pending = pendingRefreshes.get(yield* AtomRegistry.AtomRegistry);
    const intent = pending?.get(atom);
    if (pending === undefined || intent === undefined) return yield* read(false);
    return yield* read(true).pipe(
      // Invalidation interrupts the read; its replacement still owes the explicit refresh.
      Effect.onExit((exit) =>
        Effect.sync(() => {
          if (!Exit.hasInterrupts(exit) && pending.get(atom) === intent) pending.delete(atom);
        }),
      ),
    );
  });
  const forceRefresh = (registry: AtomRegistry.AtomRegistry, atom: Atom.Atom<unknown>) => {
    owe(registry, atom);
    registry.refresh(atom);
  };
  type RepoStatusRequest = ReturnType<typeof request<typeof WS_METHODS.ciGetRepoStatus>>;
  const repoStatus: ReturnType<
    typeof createEnvironmentRpcQueryAtomFamily<R, E, typeof WS_METHODS.ciGetRepoStatus>
  > = createEnvironmentQueryAtomFamily(runtime, {
    label: "environment-data:repo-ci:status",
    idleTtlMs: 0,
    refreshTrigger,
    execute: Effect.fnUntraced(function* (
      input: CiGetRepoStatusInput,
    ): Effect.fn.Return<
      Effect.Success<RepoStatusRequest>,
      Effect.Error<RepoStatusRequest>,
      Effect.Services<RepoStatusRequest> | AtomRegistry.AtomRegistry
    > {
      const {
        target: { environmentId },
      } = yield* EnvironmentSupervisor.EnvironmentSupervisor;
      return yield* readOwing(repoStatus({ environmentId, input }), (forced) =>
        request(WS_METHODS.ciGetRepoStatus, {
          ...input,
          forceRefresh: forced || input.forceRefresh === true,
        }),
      );
    }),
  });
  type AllReposRequest = ReturnType<typeof request<typeof WS_METHODS.ciListAllReposStatus>>;
  const allReposStatus: ReturnType<
    typeof createEnvironmentRpcQueryAtomFamily<R, E, typeof WS_METHODS.ciListAllReposStatus>
  > = createEnvironmentQueryAtomFamily(runtime, {
    label: "environment-data:repo-ci:all",
    idleTtlMs: 0,
    refreshTrigger,
    execute: Effect.fnUntraced(function* (
      input: CiListAllReposStatusInput,
    ): Effect.fn.Return<
      Effect.Success<AllReposRequest>,
      Effect.Error<AllReposRequest>,
      Effect.Services<AllReposRequest> | AtomRegistry.AtomRegistry
    > {
      const {
        target: { environmentId },
      } = yield* EnvironmentSupervisor.EnvironmentSupervisor;
      return yield* readOwing(allReposStatus({ environmentId, input }), (forced) =>
        request(WS_METHODS.ciListAllReposStatus, {
          ...input,
          forceRefresh: forced || input.forceRefresh === true,
        }),
      );
    }),
  });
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
    forceRefresh,
    repoStatus,
    runJobs: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:repo-ci:jobs",
      tag: WS_METHODS.ciGetRunJobs,
      idleTtlMs: 0,
      refreshTrigger,
    }),
    allReposStatus,
    rerunFailedJobs,
  };
}
