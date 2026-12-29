import {
  RepoCiHttpsUrl,
  type CiGetRepoStatusResult,
  type RepoCiDeployment,
  type RepoCiWorkflowRun,
} from "@t3tools/contracts/repoCi";
import * as Schema from "effect/Schema";

export const CI_IDLE_MS = 60_000;
export const isCiLink = Schema.is(RepoCiHttpsUrl);

export function deploymentLink(
  deployment: Pick<RepoCiDeployment, "environmentUrl" | "targetUrl" | "logUrl">,
) {
  return [deployment.environmentUrl, deployment.targetUrl, deployment.logUrl].find(isCiLink);
}

export function isActive(status: string) {
  return ["queued", "in_progress", "waiting", "requested", "pending"].includes(status);
}

export function canRetry(conclusion: string | null) {
  return conclusion === "failure" || conclusion === "timed_out" || conclusion === "cancelled";
}

type BranchStatus = Pick<
  CiGetRepoStatusResult,
  "currentBranch" | "defaultBranch" | "currentBranchRuns" | "defaultBranchRuns"
>;

export function branchGroups(status: BranchStatus) {
  const { currentBranch, defaultBranch, currentBranchRuns, defaultBranchRuns } = status;
  const same = currentBranch === defaultBranch;
  const seen = new Set<number>();
  function unique(runs: readonly RepoCiWorkflowRun[]) {
    return runs.filter(({ id }) => {
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }
  return [
    {
      branch: currentBranch,
      runs: unique(same ? [...currentBranchRuns, ...defaultBranchRuns] : currentBranchRuns),
    },
    { branch: defaultBranch, runs: same ? [] : unique(defaultBranchRuns) },
  ].filter(({ runs }) => runs.length > 0);
}

export function ciInterval(status: BranchStatus | null) {
  return status &&
    [...status.currentBranchRuns, ...status.defaultBranchRuns].some((run) => isActive(run.status))
    ? 20_000
    : CI_IDLE_MS;
}
