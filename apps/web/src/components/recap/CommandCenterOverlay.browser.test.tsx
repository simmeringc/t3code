import { RegistryContext } from "@effect/atom-react";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { RunId, RuntimeRequestId } from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { msg, isMsg } from "gt-react";
import { it, expect } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { useRecapOverlayStore } from "../../state/recapOverlayStore";
import { environmentThreadShells } from "../../state/threads";
import { recapOperateAtom } from "./recapShortcuts";
import { environmentProjects } from "../../state/projects";
import { recapEnvironment } from "../../state/recap";
import { makeThreadFixture } from "../../test-fixtures";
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
