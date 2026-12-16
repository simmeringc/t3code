import { RegistryContext } from "@effect/atom-react";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { ProjectId, RunId, RuntimeRequestId } from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { msg, isMsg } from "gt-react";
import { it, expect, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { planBoardEnvironment } from "../../state/planBoard";
import { useRightPanelStore } from "../../rightPanelStore";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { useRecapOverlayStore } from "../../state/recapOverlayStore";
import { environmentThreadShells } from "../../state/threads";
import { recapOperateAtom } from "./recapShortcuts";
import { environmentProjects } from "../../state/projects";
import { recapEnvironment } from "../../state/recap";
import { makeThreadFixture } from "../../test-fixtures";
import { ensureLocalApi } from "../../localApi";
import { ThreadsSettingsPanel, useSettingsRestore } from "../settings/SettingsPanels";
import { SettingsScopeProvider } from "../settings/SettingsScopeContext";
import { CommandCenterOverlay } from "./CommandCenterOverlay";
import "~/index.css";

function makeRegistry(readOnly = false) {
  const thread = makeThreadFixture({ title: "Review sync" });
  const id = thread.environmentId;
  const runId = RunId.make("run");
  const failed = presentThreadShell(id, {
    ...thread.source,
    latestRunId: runId,
    ...(readOnly
      ? {
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("approval"),
            kind: "command" as const,
            createdAt: thread.source.updatedAt,
          },
        }
      : { lastError: "Sync failed" }),
    status: "failed",
  });
  const seeds: Array<readonly [Atom.Atom<unknown>, unknown]> = [
    Atom.initialValue(environmentThreadShells.quietThreadShellsAtom, [failed]),
    Atom.initialValue(environmentThreadShells.navigationThreadShellsAtom, [failed]),
    Atom.initialValue(
      environmentThreadShells.quietThreadShellAtom({ environmentId: id, threadId: thread.id }),
      failed,
    ),
    Atom.initialValue(environmentProjects.projectsAtom, []),
    Atom.initialValue(recapOperateAtom(id), !readOnly),
    Atom.initialValue(
      recapEnvironment.get({
        environmentId: id,
        input: { targets: [{ threadId: thread.id, runId }] },
      }),
      AsyncResult.success({
        entries: [
          {
            threadId: thread.id,
            runId,
            messageId: null,
            messageUpdatedAt: null,
            source: "excerpt" as const,
            generationState: "ready" as const,
            excerpt: "Check the sync log.",
            headline: null,
            askSummary: null,
            highlights: [],
            needsDecision: false,
          },
        ],
      }),
    ),
  ];
  const registry = AtomRegistry.make({ initialValues: seeds });
  for (const [atom] of seeds) registry.mount(atom);
  return registry;
}

function fixture(registry: AtomRegistry.AtomRegistry, enabled: boolean) {
  const label = msg({ context: "Command Center tab" })`Plans`;
  if (!isMsg(label)) throw new Error("Expected contextual message");
  return (
    <RegistryContext value={registry}>
      <button
        onClick={(event) =>
          useRecapOverlayStore.getState().openOverlay({ returnFocusElement: event.currentTarget })
        }
      >
        Launch
      </button>
      <CommandCenterOverlay
        extensions={[
          {
            enabled,
            id: "plans",
            label,
            badgeCount: 2,
            render: (ctx) => <p>Plan results {ctx.searchQuery}</p>,
          },
        ]}
      />
    </RegistryContext>
  );
}
it("keeps navigation modal, reconciles a removed extension and exits edits before restoring focus", async () => {
  using stack = new DisposableStack();
  stack.defer(() => useRecapOverlayStore.setState(useRecapOverlayStore.getInitialState(), true));
  const registry = stack.adopt(makeRegistry(), (r) => r.dispose());
  await using screen = await render(fixture(registry, true));
  const trigger = screen.getByRole("button", { name: "Launch" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Recap" });
  await expect.element(dialog).toBeVisible();
  for (const name of ["Unread Done", "Drafts & Queued", "Working", "Needs You", "Plans"]) {
    const button = dialog.getByRole("button", { name, exact: false });
    await button.click();
    await expect.element(button).toHaveAttribute("aria-pressed", "true");
  }
  await expect.element(dialog.getByText("Plan results")).toBeVisible();
  await screen.rerender(fixture(registry, false));
  await expect
    .element(dialog.getByRole("button", { name: "Needs You", exact: false }))
    .toHaveAttribute("aria-pressed", "true");
  await userEvent.keyboard("/");
  const search = dialog.getByRole("searchbox");
  await expect.element(search).toHaveFocus();
  await userEvent.keyboard("rse{Escape}");
  await expect.element(search).toHaveValue("");
  await userEvent.keyboard("r");
  const reply = dialog.getByRole("textbox", { name: "Inline reply" });
  await expect.element(reply).toHaveFocus();
  await userEvent.keyboard("jkes");
  await dialog.getByRole("button", { name: "Snooze" }).click();
  const menu = dialog.getByRole("group", { name: "Snooze until" });
  await expect.element(menu).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(menu).not.toBeInTheDocument();
  await expect.element(reply).toHaveValue("jkes");
  await userEvent.keyboard("{Escape}");
  await expect.element(reply).not.toBeInTheDocument();
  await expect.element(dialog).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(trigger).toHaveFocus();
});

it("keeps pending asks separate from excerpts and blocks read-only actions and shortcuts", async () => {
  using stack = new DisposableStack();
  stack.defer(() => useRecapOverlayStore.setState(useRecapOverlayStore.getInitialState(), true));
  const registry = stack.adopt(makeRegistry(true), (r) => r.dispose());
  await using screen = await render(fixture(registry, false));
  await screen.getByRole("button", { name: "Launch" }).click();
  const dialog = page.getByRole("dialog", { name: "Recap" });
  await expect.element(dialog.getByText("Check the sync log.")).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Open to answer" })).toBeVisible();
  await userEvent.keyboard("rste");
  await expect.element(dialog.getByRole("textbox")).not.toBeInTheDocument();
  await expect.element(dialog.getByRole("button", { name: "Settle" })).not.toBeInTheDocument();
  await expect
    .element(dialog.getByRole("button", { name: "Refresh highlights" }))
    .not.toBeInTheDocument();
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await expect.element(dialog.getByRole("button", { name: "Open to answer" })).toHaveFocus();
  await userEvent.keyboard("{Tab}");
  await expect.element(dialog.getByRole("searchbox")).toHaveFocus();
  await dialog.getByRole("button", { name: "Recap settings" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(screen.router?.state.location.href).toBe("/settings/threads#recap-and-plans");
});

it.each(["/worktree", null])(
  "opens documents exclusively on the project root with checkout %s",
  async (worktreePath) => {
    using stack = new DisposableStack();
    stack.defer(() => useRecapOverlayStore.setState(useRecapOverlayStore.getInitialState(), true));
    const initial = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(initial));
    __setClientSettingsForTests({
      ...initial,
      planBoardEnabled: true,
      planBoardInferWorktrees: true,
    });
    const thread = makeThreadFixture({ worktreePath, title: "Build plan" });
    const { environmentId, projectId } = thread;
    const runId = RunId.make("build-run");
    const shell = presentThreadShell(environmentId, {
      ...thread.source,
      latestRunId: runId,
      status: "failed",
      lastError: "Build failed",
    });
    const now = "2026-01-01T00:00:00.000Z";
    const project = {
      environmentId,
      id: projectId,
      workspaceRoot: "/repo",
      title: "Example",
      defaultModelSelection: null,
      scripts: [],
      createdAt: now,
      updatedAt: now,
    };
    const query = planBoardEnvironment.get({
      environmentId,
      input: { projectIds: [projectId], inferWorktrees: true },
    });
    const doc = {
      id: "PLAN.md",
      title: "Rollout",
      relativePath: "PLAN.md",
      status: "draft" as const,
      revisionMtimeMs: 1,
      progress: { done: null, total: 2 },
      slices: [
        { id: "S1", title: "Navigation", done: null, status: "unknown" as const },
        { id: "S2", title: "Verification", done: null, status: "unknown" as const },
      ],
    };
    const seeds: Array<readonly [Atom.Atom<unknown>, unknown]> = [
      Atom.initialValue(environmentProjects.projectsAtom, [project]),
      Atom.initialValue(environmentThreadShells.quietThreadShellsAtom, [shell]),
      Atom.initialValue(environmentThreadShells.navigationThreadShellsAtom, [shell]),
      Atom.initialValue(planBoardEnvironment.canReadAtom(environmentId), true),
      Atom.initialValue(
        query,
        AsyncResult.success({
          entries: [
            {
              projectId,
              workspaceRoot: project.workspaceRoot,
              state: "plan" as const,
              documents: [doc],
              worktrees: [],
              fetchedAt: now,
            },
          ],
        }),
      ),
    ];
    const registry = stack.adopt(AtomRegistry.make({ initialValues: seeds }), (r) => r.dispose());
    for (const [atom] of seeds) registry.mount(atom);
    const openFile = vi.fn();
    const original = useRightPanelStore.getState().openFile;
    stack.defer(() => useRightPanelStore.setState({ openFile: original }));
    useRightPanelStore.setState({ openFile });
    useRecapOverlayStore
      .getState()
      .openOverlay({ tab: "plans", projectFilter: { environmentId, projectId } });
    await using screen = await render(
      <RegistryContext value={registry}>
        <CommandCenterOverlay />
      </RegistryContext>,
    );
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText("2 slices")).toBeVisible();
    await expect.element(dialog.getByRole("progressbar")).not.toBeInTheDocument();
    await expect.element(dialog.getByText("Failed", { exact: true })).toBeVisible();
    await expect.element(dialog.getByText("Stop Card")).not.toBeInTheDocument();
    expect(
      registry.getNodes().has(
        recapEnvironment.get({
          environmentId,
          input: { targets: [{ threadId: thread.id, runId }] },
        }),
      ),
    ).toBe(false);
    await dialog.getByRole("searchbox").fill("navigation");
    await dialog.getByRole("button", { name: "Refresh" }).click();
    expect(registry.get(planBoardEnvironment.refreshTokenAtom(environmentId))).toBe(1);
    await dialog.getByRole("button", { name: "Rollout" }).click();
    if (worktreePath) {
      await expect.element(dialog.getByText("No open thread in this checkout")).toBeVisible();
      await expect.element(dialog.getByText("PLAN.md")).toBeVisible();
      await expect.element(dialog.getByRole("button", { name: "Copy path" })).toBeVisible();
      expect(openFile).not.toHaveBeenCalled();
      await dialog.getByRole("button", { name: "Build plan" }).click();
    } else {
      expect(openFile).toHaveBeenCalledWith(
        { environmentId, threadId: thread.id },
        "PLAN.md",
        undefined,
      );
    }
    await expect.element(dialog).not.toBeInTheDocument();
    expect(screen.router?.state.location.href).toBe(`/${environmentId}/${thread.id}`);
  },
);

it("reconciles Plans when the master preference is off even while closed", async () => {
  using stack = new DisposableStack();
  const initial = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(initial));
  stack.defer(() => useRecapOverlayStore.setState(useRecapOverlayStore.getInitialState(), true));
  __setClientSettingsForTests({ ...initial, planBoardEnabled: false });
  useRecapOverlayStore.getState().setActiveTab("plans");
  await using screen = await render(<CommandCenterOverlay />);
  expect(useRecapOverlayStore.getState().activeTab).toBe("needs-you");
  await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
});

function RestoreSettings() {
  const { changedSettingLabels, restoreDefaults } = useSettingsRestore();
  return <button onClick={restoreDefaults}>{changedSettingLabels.join(", ")}</button>;
}

it("resets each plan preference independently and includes both in Restore defaults", async () => {
  using stack = new DisposableStack();
  const initial = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(initial));
  __setClientSettingsForTests({
    ...initial,
    planBoardEnabled: false,
    planBoardInferWorktrees: false,
  });
  const save = vi
    .spyOn(ensureLocalApi().persistence, "setClientSettings")
    .mockResolvedValue(undefined);
  stack.defer(() => save.mockRestore());
  const confirm = vi.spyOn(ensureLocalApi().dialogs, "confirm").mockResolvedValue(true);
  stack.defer(() => confirm.mockRestore());
  await using screen = await render(
    <SettingsScopeProvider search={{}} onChange={() => {}} deviceOnly>
      <ThreadsSettingsPanel />
      <RestoreSettings />
    </SettingsScopeProvider>,
  );
  await expect.element(screen.getByRole("button", { name: "Open Plans" })).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("switch", { name: "Infer worktrees from Git" }))
    .toBeDisabled();
  await screen.getByRole("button", { name: "Reset Plan board to default" }).click();
  await expect.element(screen.getByRole("button", { name: "Open Plans" })).toBeVisible();
  expect(getClientSettings().planBoardInferWorktrees).toBe(false);
  await screen.getByRole("button", { name: "Reset Infer worktrees from Git to default" }).click();
  const inference = screen.getByRole("switch", { name: "Infer worktrees from Git" });
  const enabled = screen.getByRole("switch", { name: "Plan board", exact: true });
  await expect.element(inference).toBeChecked();
  await inference.click();
  await enabled.click();
  await screen.getByRole("button", { name: /Plan board, Infer worktrees from Git/ }).click();
  await expect.element(enabled).toBeChecked();
  await expect.element(inference).toBeChecked();
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({ planBoardEnabled: true, planBoardInferWorktrees: true }),
  );
});

it("names a filtered project without threads and keeps git inference distinct from discovery errors", async () => {
  using stack = new DisposableStack();
  stack.defer(() => useRecapOverlayStore.setState(useRecapOverlayStore.getInitialState(), true));
  const { environmentId } = makeThreadFixture();
  const now = "2026-01-01T00:00:00.000Z";
  const entries = (
    ["inferred", "missing", "unsupported", "inaccessible", "malformed"] as const
  ).map((state) => ({
    projectId: ProjectId.make(state),
    workspaceRoot: `/repo/${state}`,
    state,
    fetchedAt: now,
    documents: [],
    worktrees:
      state === "inferred"
        ? [
            {
              checkoutPath: "/checkout",
              branch: "release",
              cleanliness: "dirty" as const,
              isMain: false,
            },
          ]
        : [],
    ...(state === "malformed" ? { errorDetail: "File too large" } : {}),
  }));
  const projects = entries.map(({ projectId, workspaceRoot }) => ({
    environmentId,
    id: projectId,
    workspaceRoot,
    title: `Project ${projectId}`,
    scripts: [],
    defaultModelSelection: null,
    createdAt: now,
    updatedAt: now,
  }));
  const seeds: Array<readonly [Atom.Atom<unknown>, unknown]> = [
    Atom.initialValue(environmentThreadShells.quietThreadShellsAtom, []),
    Atom.initialValue(environmentThreadShells.navigationThreadShellsAtom, []),
    Atom.initialValue(environmentProjects.projectsAtom, projects),
    Atom.initialValue(planBoardEnvironment.canReadAtom(environmentId), true),
  ];
  for (const selected of [entries.slice(0, 1), entries]) {
    seeds.push(
      Atom.initialValue(
        planBoardEnvironment.get({
          environmentId,
          input: { projectIds: selected.map((e) => e.projectId).sort(), inferWorktrees: true },
        }),
        AsyncResult.success({ entries: selected }),
      ),
    );
  }
  const registry = stack.adopt(AtomRegistry.make({ initialValues: seeds }), (r) => r.dispose());
  for (const [atom] of seeds) registry.mount(atom);
  useRecapOverlayStore.getState().openOverlay({
    tab: "plans",
    projectFilter: { environmentId, projectId: entries[0]!.projectId },
  });
  await using screen = await render(
    <RegistryContext value={registry}>
      <CommandCenterOverlay />
    </RegistryContext>,
  );
  const dialog = page.getByRole("dialog");
  const clear = dialog.getByRole("button", { name: "Clear project filter" });
  await expect.element(clear).toHaveTextContent("Project inferred");
  await expect.element(dialog.getByText("Dirty")).toBeVisible();
  await expect.element(dialog.getByText("File too large")).not.toBeInTheDocument();
  await clear.click();
  for (const label of [
    "Inferred from git",
    "No plans",
    "Unsupported",
    "Inaccessible",
    "Malformed",
    "File too large",
  ]) {
    await expect.element(dialog.getByText(label, { exact: true })).toBeVisible();
  }
  await dialog.getByRole("button", { name: "Plan settings" }).click();
  expect(screen.router?.state.location.href).toBe("/settings/threads#recap-and-plans");
});

it("keeps cached Stop Card badges when switching from Needs You to Plans and re-rendering", async () => {
  using stack = new DisposableStack();
  stack.defer(() => useRecapOverlayStore.setState(useRecapOverlayStore.getInitialState(), true));
  const initial = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(initial));
  __setClientSettingsForTests({
    ...initial,
    planBoardEnabled: true,
    planBoardInferWorktrees: true,
  });
  const thread = makeThreadFixture({ title: "Autopilot: Plan 4" });
  const { environmentId, projectId } = thread;
  const runId = RunId.make("stop-run");
  const shell = presentThreadShell(environmentId, {
    ...thread.source,
    latestRunId: runId,
    status: "failed",
    lastError: "Blocked on review",
  });
  const now = "2026-01-01T00:00:00.000Z";
  const project = {
    environmentId,
    id: projectId,
    workspaceRoot: "/repo",
    title: "Mission",
    defaultModelSelection: null,
    scripts: [],
    createdAt: now,
    updatedAt: now,
  };
  const recapAtom = recapEnvironment.get({
    environmentId,
    input: { targets: [{ threadId: thread.id, runId }] },
  });
  const boardAtom = planBoardEnvironment.get({
    environmentId,
    input: { projectIds: [projectId], inferWorktrees: true },
  });
  const seeds: Array<readonly [Atom.Atom<unknown>, unknown]> = [
    Atom.initialValue(environmentProjects.projectsAtom, [project]),
    Atom.initialValue(environmentThreadShells.quietThreadShellsAtom, [shell]),
    Atom.initialValue(environmentThreadShells.navigationThreadShellsAtom, [shell]),
    Atom.initialValue(
      environmentThreadShells.quietThreadShellAtom({ environmentId, threadId: thread.id }),
      shell,
    ),
    Atom.initialValue(recapOperateAtom(environmentId), false),
    Atom.initialValue(planBoardEnvironment.canReadAtom(environmentId), true),
    Atom.initialValue(
      boardAtom,
      AsyncResult.success({
        entries: [
          {
            projectId,
            workspaceRoot: project.workspaceRoot,
            state: "inferred" as const,
            documents: [],
            worktrees: [],
            fetchedAt: now,
          },
        ],
      }),
    ),
  ];
  const registry = stack.adopt(
    AtomRegistry.make({
      initialValues: [
        ...seeds,
        Atom.initialValue(
          recapAtom,
          AsyncResult.success({
            entries: [
              {
                threadId: thread.id,
                runId,
                messageId: null,
                messageUpdatedAt: null,
                source: "ai" as const,
                generationState: "ready" as const,
                headline: "Stop Card: awaiting approval",
                excerpt: "## Stop Card — awaiting approval",
                askSummary: null,
                highlights: [],
                needsDecision: false,
              },
            ],
          }),
        ),
      ],
    }),
    (r) => r.dispose(),
  );
  // Keep board/project seeds mounted, but let RecapTriageView alone own recapAtom's idleTtlMs: 0 mount.
  for (const [atom] of seeds) registry.mount(atom);
  useRecapOverlayStore.getState().openOverlay({ tab: "needs-you" });
  await using _screen = await render(
    <RegistryContext value={registry}>
      <CommandCenterOverlay />
    </RegistryContext>,
  );
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("Stop Card: awaiting approval")).toBeVisible();
  await dialog.getByRole("button", { name: "Plans", exact: false }).click();
  await expect.element(dialog.getByText("Stop Card", { exact: true })).toBeVisible();
  expect(registry.getNodes().has(recapAtom)).toBe(false);
  await dialog.getByRole("searchbox").fill("Mission");
  await expect.element(dialog.getByText("Stop Card", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("Stop Card: awaiting approval")).toBeVisible();
  expect(registry.getNodes().has(recapAtom)).toBe(false);
});
