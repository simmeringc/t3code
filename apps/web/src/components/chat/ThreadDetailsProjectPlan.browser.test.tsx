import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { planBoardEnvironment } from "../../state/planBoard";
import { useRecapOverlayStore } from "../../state/recapOverlayStore";
import { ThreadDetailsProjectPlan } from "./ThreadDetailsProjectPlan";

const environmentId = EnvironmentId.make("remote");
const projectId = ProjectId.make("repo");
const ref = { environmentId, projectId };
const query = planBoardEnvironment.get({
  environmentId,
  input: { projectIds: [projectId], inferWorktrees: false },
});

it("uses the saved inference preference and opens the scoped board with a focus target", async () => {
  using stack = new DisposableStack();
  const initial = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(initial));
  stack.defer(() => useRecapOverlayStore.setState(useRecapOverlayStore.getInitialState(), true));
  __setClientSettingsForTests({
    ...initial,
    planBoardEnabled: true,
    planBoardInferWorktrees: false,
  });
  const registry = stack.adopt(
    AtomRegistry.make({
      initialValues: [
        Atom.initialValue(planBoardEnvironment.canReadAtom(environmentId), true),
        Atom.initialValue(
          query,
          AsyncResult.success({
            entries: [
              {
                projectId,
                state: "plan" as const,
                workspaceRoot: "/repo",
                fetchedAt: "2026-01-01T00:00:00Z",
                worktrees: [],
                documents: [
                  {
                    id: "PLAN.md",
                    relativePath: "PLAN.md",
                    title: "Milestone",
                    revisionMtimeMs: 1,
                    status: "draft" as const,
                    progress: { done: 2, total: 5 },
                    slices: [],
                  },
                ],
              },
            ],
          }),
        ),
      ],
    }),
    (r) => r.dispose(),
  );
  await using screen = await render(
    <RegistryContext value={registry}>
      <ThreadDetailsProjectPlan {...ref} />
    </RegistryContext>,
  );
  const row = screen.getByRole("button", { name: /Project plan.*Milestone.*2\/5/ });
  await row.click();
  const state = useRecapOverlayStore.getState();
  expect(state.activeTab).toBe("plans");
  expect(state.projectFilter).toEqual(ref);
  expect(state.returnFocusElement).toBe(row.element());
});

it("leaves the board query unmounted without filesystem read permission", async () => {
  using stack = new DisposableStack();
  const initial = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(initial));
  __setClientSettingsForTests({ ...initial, planBoardEnabled: true });
  const registry = stack.adopt(
    AtomRegistry.make({
      initialValues: [Atom.initialValue(planBoardEnvironment.canReadAtom(environmentId), false)],
    }),
    (r) => r.dispose(),
  );
  await using screen = await render(
    <RegistryContext value={registry}>
      <ThreadDetailsProjectPlan {...ref} />
    </RegistryContext>,
  );
  await expect.element(screen.getByText("File access required")).toBeVisible();
  for (const inferWorktrees of [true, false])
    expect(
      registry.getNodes().has(
        planBoardEnvironment.get({
          environmentId,
          input: { projectIds: [projectId], inferWorktrees },
        }),
      ),
    ).toBe(false);
});
