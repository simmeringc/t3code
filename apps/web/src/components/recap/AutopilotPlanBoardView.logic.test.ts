import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  EnvironmentId,
  ProjectId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { buildTriageWorkspaceSnapshotV1 } from "../../state/triageWorkspace";
import { makeThreadFixture } from "../../test-fixtures";
import {
  indexPlanThreads,
  matchesPlanSearch,
  planCard,
  resolvePlanDocumentTarget,
} from "./AutopilotPlanBoardView.logic";

const environmentId = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const projectId = ProjectId.make("project");
const project = { environmentId, id: projectId, title: "App", workspaceRoot: "/repo" };
const now = "2026-01-01T12:00:00.000Z";
function shell(
  id: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
  env = environmentId,
) {
  return presentThreadShell(env, {
    ...makeThreadFixture({ id: ThreadId.make(id), projectId }).source,
    latestRunId: RunId.make(id),
    title: id,
    ...overrides,
  });
}

it("attaches unlisted children to their own checkouts and keeps explicit stop cards separate from run failures", () => {
  const master = ThreadId.make("master");
  const lineage = {
    rootThreadId: master,
    parentThreadId: master,
    relationshipToParent: "subagent",
  } as const;
  const forkLineage = {
    rootThreadId: master,
    parentThreadId: master,
    relationshipToParent: "fork",
  } as const;
  const snapshot = buildTriageWorkspaceSnapshotV1({
    now,
    projects: [project],
    threads: [
      shell(master, { title: "Run hop 2/3" }),
      shell("child", { lineage, title: "Slice [4B-S1]", worktreePath: "/wt/" }),
      shell("review", { lineage, title: "Re-review S1", lastError: "Failed", status: "failed" }),
      shell("other", {
        delegatedFrom: { ...scopeThreadRef(remote, master), title: "Remote master" },
      }),
      shell("forked", { lineage: forkLineage, title: "Review slice fork" }),
      shell("Review checklist"),
      shell("remote", {}, remote),
    ],
  });
  const index = indexPlanThreads(
    snapshot,
    new Map([
      [
        scopedThreadKey(scopeThreadRef(environmentId, master)),
        {
          threadId: master,
          runId: RunId.make(master),
          messageId: null,
          messageUpdatedAt: null,
          source: "excerpt",
          generationState: "ready",
          headline: null,
          excerpt: "## Stop Card — blocked",
          askSummary: null,
          highlights: [],
          needsDecision: false,
        },
      ],
    ]),
  );
  const card = planCard(
    environmentId,
    {
      projectId,
      workspaceRoot: "/repo",
      state: "inferred",
      documents: [],
      worktrees: [
        { checkoutPath: "/private/repo", branch: "custom", cleanliness: "clean", isMain: true },
        { checkoutPath: "/wt", branch: "feature", cleanliness: "dirty", isMain: false },
      ],
      fetchedAt: now,
    },
    project.title,
    index,
  );
  expect(card.threads).toMatchObject([
    { role: "master", hop: "2/3", stopCard: true },
    { role: "executor", slice: "4B-S1", parentTitle: "Run hop 2/3", item: { tab: null } },
    { role: "reviewer", slice: "S1", failed: true, stopCard: false },
    { role: "subagent", parentTitle: "Remote master" },
    { role: "thread" },
    { role: "thread" },
  ]);
  expect(card.checkouts.find((c) => c.path === "/private/repo")?.main).toBe(true);
  expect(card.checkouts.find((c) => c.lane?.branch === "feature")?.threads).toEqual([
    card.threads[1],
  ]);
  for (const query of ["APP", "Feature", "/wt", "executor", "4b-s1"])
    expect(matchesPlanSearch(card, query)).toBe(true);
  expect(matchesPlanSearch(card, "unrelated")).toBe(false);
});

it("only opens a matching root, preferring the active thread then the newest", () => {
  const { items } = buildTriageWorkspaceSnapshotV1({
    now,
    projects: [
      project,
      { ...project, environmentId: remote },
      { ...project, id: ProjectId.make("other") },
    ],
    threads: [
      shell("worktree", { worktreePath: "/repo/sub" }),
      shell("wrong", {}, remote),
      shell("other", { projectId: ProjectId.make("other") }),
      shell("active"),
      shell("latest"),
    ],
  });
  const ref = { environmentId, projectId };
  const candidates = [
    ...items.slice(0, 4),
    { ...items[4]!, updatedAt: "2099-01-01T00:00:00.000Z" },
  ];
  expect(
    resolvePlanDocumentTarget(items.slice(0, 3), ref, "/repo", items[0]!.threadRef),
  ).toBeNull();
  expect(resolvePlanDocumentTarget(candidates, ref, "/repo/", items[0]!.threadRef)?.title).toBe(
    "latest",
  );
  expect(resolvePlanDocumentTarget(candidates, ref, "/repo", items[3]!.threadRef)?.title).toBe(
    "active",
  );
});
