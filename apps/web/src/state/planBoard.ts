import { useAtomValue } from "@effect/atom-react";
import { createPlanBoardEnvironmentAtoms } from "@t3tools/client-runtime/state/plan-board";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { connectionAtomRuntime } from "../connection/runtime";
import { useClientSettings } from "../hooks/useSettings";
import { useEnvironmentQuery } from "./query";

export const planBoardEnvironment = createPlanBoardEnvironmentAtoms(connectionAtomRuntime);

export function usePlanBoard(environmentId: EnvironmentId, projectIds: readonly ProjectId[]) {
  const enabled = useClientSettings((s) => s.planBoardEnabled);
  const inferWorktrees = useClientSettings((s) => s.planBoardInferWorktrees);
  const canRead = useAtomValue(planBoardEnvironment.canReadAtom(environmentId));
  const query = useEnvironmentQuery(
    enabled && canRead && projectIds.length > 0
      ? planBoardEnvironment.get({ environmentId, input: { projectIds, inferWorktrees } })
      : null,
  );
  return { canRead, query };
}
