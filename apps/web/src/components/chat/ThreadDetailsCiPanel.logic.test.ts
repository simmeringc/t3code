import type { RepoCiWorkflowRun } from "@t3tools/contracts/repoCi";
import { describe, expect, it } from "vite-plus/test";
import {
  branchGroups,
  canRetry,
  ciInterval,
  deploymentLink,
  isCiLink,
} from "./ThreadDetailsCiPanel.logic";

function run(id: number, status: string): RepoCiWorkflowRun {
  return {
    id,
    status,
    name: "Build",
    workflowName: "Build",
    displayTitle: "Build",
    headBranch: "main",
    headSha: "a".repeat(40),
    event: "push",
    conclusion: null,
    runNumber: id,
    runAttempt: 1,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    htmlUrl: null,
    actorLogin: null,
  };
}

describe("repository CI", () => {
  const build = run(1, "completed");
  const main = {
    currentBranch: "main",
    defaultBranch: "main",
    currentBranchRuns: [build],
    defaultBranchRuns: [build],
  };
  it("merges identical branches, skips duplicates, and keeps detached HEAD default runs", () => {
    expect(branchGroups(main)).toEqual([{ branch: "main", runs: [build] }]);
    expect(branchGroups({ ...main, currentBranch: null, currentBranchRuns: [] })).toEqual([
      { branch: "main", runs: [build] },
    ]);
    const test = run(2, "queued");
    expect(
      branchGroups({
        ...main,
        currentBranch: "feature",
        currentBranchRuns: [test, build],
        defaultBranchRuns: [build],
      }),
    ).toEqual([{ branch: "feature", runs: [test, build] }]);
  });
  it("only accelerates for an active workflow on either branch", () => {
    expect(ciInterval(null)).toBe(60_000);
    expect(ciInterval(main)).toBe(60_000);
    for (const status of ["queued", "in_progress", "waiting", "requested", "pending"]) {
      for (const key of ["currentBranchRuns", "defaultBranchRuns"]) {
        expect(ciInterval({ ...main, [key]: [run(2, status)] })).toBe(20_000);
      }
    }
  });
  it("limits retries to eligible conclusions", () => {
    expect(
      [null, "success", "failure", "timed_out", "cancelled", "skipped", "action_required"].filter(
        canRetry,
      ),
    ).toEqual(["failure", "timed_out", "cancelled"]);
  });
  it("accepts safe HTTPS links and uses the first available deployment destination", () => {
    for (const url of [
      "http://example.org",
      "javascript:alert(1)",
      "https://a@b",
      "//example.org",
      null,
    ])
      expect(isCiLink(url)).toBe(false);
    const links = {
      environmentUrl: "https://example.org/",
      targetUrl: "https://example.org/job",
      logUrl: "https://example.org/log",
    };
    expect(deploymentLink(links)).toBe(links.environmentUrl);
    expect(deploymentLink({ ...links, environmentUrl: null })).toBe(links.targetUrl);
    expect(deploymentLink({ ...links, environmentUrl: null, targetUrl: null })).toBe(links.logUrl);
    expect(deploymentLink({ environmentUrl: null, targetUrl: null, logUrl: null })).toBeUndefined();
  });
});
