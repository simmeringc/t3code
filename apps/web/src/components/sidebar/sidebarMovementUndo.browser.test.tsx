import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell as Thread } from "@t3tools/client-runtime/state/models";
import { useComposerDraftStore } from "../../composerDraftStore";
import { discardComposerDraft } from "../../lib/discardComposerDraft";
import { AuthStandardClientScopes, type AuthSessionState } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { compileResolvedKeybindingsConfig, DEFAULT_KEYBINDINGS } from "@t3tools/shared/keybindings";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, fakeTimers, render } from "../../../test/render";
import { useThreadUndoNotice } from "../../hooks/showThreadUndoNotice";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { ensureLocalApi } from "../../localApi";
import { appAtomRegistry, AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { environmentProjects } from "../../state/projects";
import { environmentSummaries, environmentPresentations } from "../../state/presentation";
import { environmentServerConfigsAtom, primaryServerKeybindingsAtom } from "../../state/server";
import { environmentSession } from "../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { makeThreadFixture } from "../../test-fixtures";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { useUiStateStore } from "../../uiStateStore";
import { AppSidebarLayout } from "../AppSidebarLayout";
import { useSetThreadGroups } from "../ThreadGroupDialog";
import { toastManager } from "../ui/toast";
import { commitManualProjectOrder } from "./boringProjectOrder";
import {
  clearSidebarMovements,
  createSidebarMovement,
  latestMovementSequence,
  recordProjectMovement,
} from "./sidebarMovementUndo";
import "~/index.css";

const environmentId = EnvironmentId.make("local");
const ref = (t: Thread) => scopeThreadRef(environmentId, t.id);
const first = {
  ...makeThreadFixture({ environmentId, id: ThreadId.make("one"), title: "Private title" }),
  lastVisitedAt: null,
  activeOrderAt: "2026-10-01T00:00:00.000Z",
  activeOrderKey: "b",
};
const second = { ...first, id: ThreadId.make("two"), activeOrderKey: "d" };

function setup(stack: DisposableStack, persistent = true) {
  const original = getClientSettings();
  const previous = useUiStateStore.getState();
  stack.defer(() => {
    clearSidebarMovements();
    __setClientSettingsForTests(original);
    useUiStateStore.setState(previous);
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    boringSidebarEnabled: true,
    boringSidebarFloatOnStateChange: false,
    sidebarPersistentMovementUndo: persistent,
  });
  stack.use(vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel"));
  stack.use(
    vi.spyOn(ensureLocalApi().persistence, "setClientSettings").mockResolvedValue(undefined),
  );
  const menu = stack.use(vi.spyOn(ensureLocalApi().contextMenu, "show").mockResolvedValue(null));
  const toast = stack.use(vi.spyOn(toastManager, "add").mockReturnValue("info"));
  const seed = <A,>(atom: Atom.Atom<A>, value: A) => {
    stack.defer(() => appAtomRegistry.refresh(atom));
    stack.defer(appAtomRegistry.mount(atom));
    appAtomRegistry.ensureNode(atom).setInitialValue(value);
  };
  seed(primaryServerKeybindingsAtom, compileResolvedKeybindingsConfig(DEFAULT_KEYBINDINGS));
  seed(environmentSummaries.connectedEnvironmentIdsAtom, [environmentId]);
  seed(
    environmentSession.sessionStateAtom(environmentId),
    AsyncResult.success({
      authenticated: true,
      scopes: AuthStandardClientScopes,
      auth: {
        policy: "loopback-browser",
        bootstrapMethods: ["one-time-token"],
        sessionMethods: ["browser-session-cookie"],
        sessionCookieName: "t3_session",
      },
    } satisfies AuthSessionState),
  );
  seed(
    environmentServerConfigsAtom,
    new Map([
      [
        environmentId,
        {
          settings: { threadGroupsEnabled: true },
          environment: { environmentId, capabilities: {} },
        } as unknown as ServerConfig,
      ],
    ]),
  );
  seed(
    environmentPresentations.serverConfigsAtom,
    appAtomRegistry.get(environmentServerConfigsAtom),
  );
  seed(environmentProjects.projectsAtom, [
    {
      id: first.projectId,
      environmentId,
      title: "Workspace",
      workspaceRoot: "/projects/workspace",
      repositoryIdentity: null,
      defaultModelSelection: null,
      createdAt: first.createdAt,
      updatedAt: first.updatedAt,
      scripts: [],
    },
  ]);
  let threads: Thread[] = [first, second];
  seed(environmentThreadShells.visibleThreadShellsAtom, threads);
  seed(environmentThreadShells.quietThreadShellsAtom, threads);
  seed(environmentThreadShells.threadShellsAtom, threads);
  for (const thread of threads) seed(environmentThreadShells.threadShellAtom(ref(thread)), thread);
  const update = (id: ThreadId, delta: Partial<Thread>) => {
    threads = threads.map((t) => (t.id === id ? { ...t, ...delta } : t));
    appAtomRegistry
      .ensureNode(environmentThreadShells.threadShellAtom(scopeThreadRef(environmentId, id)))
      .setInitialValue(threads.find((t) => t.id === id)!);
    for (const atom of [
      environmentThreadShells.threadShellsAtom,
      environmentThreadShells.visibleThreadShellsAtom,
      environmentThreadShells.quietThreadShellsAtom,
    ])
      appAtomRegistry.ensureNode(atom).setInitialValue(threads);
  };
  const writes: string[] = [];
  const write = (id: ThreadId, change: Partial<Thread>, key: string) => {
    writes.push(key);
    update(id, change);
    return Effect.succeed({ sequence: 1 });
  };
  stack.use(
    vi
      .spyOn(threadEnvironment.reorderActive, "run")
      .mockImplementation((_, { input }) =>
        write(input.threadId, { activeOrderKey: input.orderKey }, "move"),
      ),
  );
  stack.use(
    vi
      .spyOn(threadEnvironment.setGroup, "run")
      .mockImplementation((_, { input }) => write(input.threadId, { group: input.group }, "group")),
  );
  stack.use(
    vi
      .spyOn(threadEnvironment.pin, "run")
      .mockImplementation((_, { input }) =>
        write(
          input.threadId,
          { pinnedAt: first.createdAt, pinOrderKey: input.orderKey ?? null },
          "pin",
        ),
      ),
  );
  stack.use(
    vi
      .spyOn(threadEnvironment.unpin, "run")
      .mockImplementation((_, { input }) =>
        write(input.threadId, { pinnedAt: null, pinOrderKey: null }, "unpin"),
      ),
  );
  return { writes, update, menu, toast, threads: () => threads };
}

function GroupControl({ threads }: { threads: () => Thread[] }) {
  const change = useSetThreadGroups();
  return (
    <button
      type="button"
      onClick={() =>
        void change(
          threads().map((thread) => ({ thread, group: { id: "group", name: "Private label" } })),
        )
      }
    >
      Group selection
    </button>
  );
}
function view(threads: () => Thread[]) {
  return (
    <AppAtomRegistryProvider>
      <AppSidebarLayout>
        <div>
          <GroupControl threads={threads} />
          <textarea aria-label="Composer" />
          <div data-slot="sidebar">
            <input aria-label="Search" />
            <input aria-label="Rename" />
          </div>
          <div data-terminal-owner="drawer">
            <textarea aria-label="Terminal" />
          </div>
          <div data-preview-panel-mode="preview">
            <button type="button">Preview</button>
          </div>
          <div role="dialog">
            <button type="button">Dialog</button>
          </div>
          <button type="button">Chrome</button>
        </div>
      </AppSidebarLayout>
    </AppAtomRegistryProvider>
  );
}

function undo(repeat = false) {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key: "z",
    code: "KeyZ",
    metaKey: true,
    repeat,
  });
  document.activeElement!.dispatchEvent(event);
  return event.defaultPrevented;
}

it("keeps the two-line button and Hyper+M in sync from a focused terminal", async () => {
  await page.viewport(1440, 900);
  using stack = new DisposableStack();
  const { threads } = setup(stack);
  await using screen = await render(view(threads));
  const button = screen.getByRole("button", { name: "Two-line folder rows" });
  await expect.element(button).toHaveAttribute("aria-pressed", "false");
  await button.click();
  await expect.element(button).toHaveAttribute("aria-pressed", "true");
  await screen.getByRole("textbox", { name: "Terminal" }).click();
  await userEvent.keyboard("{Meta>}{Control>}{Alt>}{Shift>}m{/Shift}{/Alt}{/Control}{/Meta}");
  await expect.element(button).toHaveAttribute("aria-pressed", "false");
  await screen.getByRole("button", { name: "Boring sidebar (group by project)" }).click();
  await expect.element(button).not.toBeInTheDocument();
});

it.each([true, false])(
  "shows the read shortcut and applies the selection action when all unread = %s",
  async (allUnread) => {
    await page.viewport(1440, 900);
    using stack = new DisposableStack();
    const { threads, menu, update } = setup(stack);
    const visited = "2026-08-01T00:00:00.000Z";
    const latestRun = {
      runId: RunId.make("run"),
      status: "completed" as const,
      requestedAt: visited,
      startedAt: null,
      completedAt: "2026-08-02T00:00:00.000Z",
      assistantMessageId: null,
    };
    update(first.id, { latestRun, lastVisitedAt: visited });
    update(second.id, { latestRun, lastVisitedAt: allUnread ? visited : latestRun.completedAt });
    const selection = useThreadSelectionStore.getState();
    stack.defer(() => selection.clearSelection());
    const visit = stack.use(
      vi
        .spyOn(threadEnvironment.visit, "run")
        .mockImplementation(() => Effect.succeed({ sequence: 1 })),
    );
    const unread = stack.use(
      vi
        .spyOn(threadEnvironment.markUnread, "run")
        .mockImplementation(() => Effect.succeed({ sequence: 1 })),
    );
    await using screen = await render(view(threads));
    await act(() =>
      selection.toggleThread(scopedThreadKey(ref(first)), scopedThreadKey(ref(second))),
    );
    menu.mockResolvedValueOnce(allUnread ? "mark-read" : "mark-unread");
    const row = screen.container.querySelector<HTMLElement>(
      `[data-sidebar-row="${CSS.escape(scopedThreadKey(ref(first)))}"]`,
    )!;
    await userEvent.click(page.elementLocator(row), { button: "right" });
    expect(menu.mock.calls[0]![0]).toContainEqual(
      expect.objectContaining({
        label: allUnread ? "Mark read (2)" : "Mark unread (1)",
        detail: "⌃⌥⇧⌘X",
      }),
    );
    await vi.waitFor(() => expect(selection.hasSelection()).toBe(false));
    expect(visit).toHaveBeenCalledTimes(allUnread ? 2 : 0);
    expect(unread).toHaveBeenCalledTimes(allUnread ? 0 : 1);
  },
);

it("cascades across the real sidebar menu, bulk group, project and pin after the notice fades", async () => {
  await page.viewport(1440, 900);
  using stack = new DisposableStack();
  const { threads, writes, menu } = setup(stack);
  await using screen = await render(view(threads));
  const row = () =>
    screen.container.querySelector<HTMLElement>(
      `[data-sidebar-row="${CSS.escape(scopedThreadKey(ref(first)))}"]`,
    )!;
  const unread = stack.use(
    vi
      .spyOn(threadEnvironment.markUnread, "run")
      .mockImplementation(() => Effect.succeed({ sequence: 1 })),
  );
  menu.mockResolvedValueOnce("mark-unread");
  await userEvent.click(page.elementLocator(row()), { button: "right" });
  await vi.waitFor(() => expect(unread).toHaveBeenCalledOnce());
  expect(latestMovementSequence()).toBe(0);
  menu.mockResolvedValueOnce("move-down");
  await userEvent.click(page.elementLocator(row()), { button: "right" });
  await vi.waitFor(() => expect(writes).toEqual(["move"]));
  await userEvent.click(screen.getByText("Group selection"));
  await vi.waitFor(() => expect(writes).toEqual(["move", "group", "group"]));
  const prior = getClientSettings().sidebarProjectSortOrder;
  await act(async () => recordProjectMovement(await commitManualProjectOrder(["a", "b"])));
  menu.mockResolvedValueOnce("pin");
  using _timers = fakeTimers();
  await act(async () => {
    row().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(writes.at(-1)).toBe("pin");
  await act(() => vi.advanceTimersByTimeAsync(5001));
  expect(useThreadUndoNotice.getState().movement).toBeNull();
  screen.getByText("Chrome").element().focus();
  await act(async () => {
    expect(undo()).toBe(true);
    expect(undo(true)).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(writes.at(-1)).toBe("unpin");
  expect(getClientSettings().sidebarProjectSortOrder).toBe("manual");
  await act(async () => {
    expect(undo()).toBe(true);
    expect(undo()).toBe(true);
    expect(undo()).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(getClientSettings().sidebarProjectSortOrder).toBe(prior);
  expect(writes.slice(4)).toEqual(["unpin", "group", "group", "move"]);
  expect(threads()[0]!.activeOrderKey).toBe("b");
  const confirmation = screen.getByText("Undid move of 1 thread").element().closest("li");
  expect(confirmation?.textContent).toBe("Undid move of 1 thread");
  expect(screen.container.textContent).not.toContain("to undo");
  expect(undo()).toBe(false);
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(useThreadUndoNotice.getState().movement).toBeNull();
});

it("ungroups every member immediately and restores the group with one undo", async () => {
  using stack = new DisposableStack();
  const { threads, writes } = setup(stack);
  await using screen = await render(view(threads));
  await userEvent.click(screen.getByText("Group selection"));
  await vi.waitFor(() => expect(writes).toHaveLength(2));
  const heading = screen.container.querySelector<HTMLElement>(
    "[data-sidebar-row^='group:folder:']",
  )!;
  await userEvent.click(page.elementLocator(heading), { button: "right" });
  await page.getByRole("menuitem", { name: "Ungroup threads" }).click();
  await vi.waitFor(() => expect(threads().map((t) => t.group)).toEqual([null, null]));
  screen.getByText("Chrome").element().focus();
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await vi.waitFor(() => expect(threads().map((t) => t.group?.id)).toEqual(["group", "group"]));
  expect(writes).toHaveLength(6);
});

it("leaves edit, modal, terminal and preview history alone, then skips a deleted row", async () => {
  using stack = new DisposableStack();
  const { threads, writes, update, toast } = setup(stack);
  await using screen = await render(view(threads));
  await userEvent.click(screen.getByText("Group selection"));
  await vi.waitFor(() => expect(latestMovementSequence()).toBeGreaterThan(0));
  const composer = screen.getByRole("textbox", { name: "Composer" }).element();
  composer.focus();
  composer.dispatchEvent(new Event("input", { bubbles: true }));
  for (const name of ["Composer", "Search", "Rename", "Terminal", "Preview", "Dialog"]) {
    const target = screen
      .getByRole(["Preview", "Dialog"].includes(name) ? "button" : "textbox", { name })
      .element();
    target.focus();
    expect(undo()).toBe(false);
  }
  update(first.id, { deletedAt: first.createdAt });
  screen.getByText("Chrome").element().focus();
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await vi.waitFor(() => expect(toast).toHaveBeenCalled());
  expect(writes).toEqual(["group", "group", "group"]);
  expect(latestMovementSequence()).toBe(0);
});

it("expires disabled-mode movement and independently releases a discarded draft", async () => {
  using stack = new DisposableStack();
  const { threads } = setup(stack, false);
  await using screen = await render(view(threads));
  using _timers = fakeTimers();
  const file = new File(["image bytes"], "image.png", { type: "image/png" });
  const previewUrl = URL.createObjectURL(file);
  stack.defer(() => URL.revokeObjectURL(previewUrl));
  const revoke = stack.use(vi.spyOn(URL, "revokeObjectURL"));
  await act(async () => {
    useComposerDraftStore.getState().addImage(ref(first), {
      type: "image",
      id: file.name,
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      file,
      previewUrl,
    });
    discardComposerDraft(ref(first));
    await vi.advanceTimersByTimeAsync(1000);
    const batch = createSidebarMovement("Moved");
    batch.add(first, { activeOrderKey: "f" });
    batch.commit();
    await vi.advanceTimersByTimeAsync(3999);
    expect(revoke).not.toHaveBeenCalledWith(previewUrl);
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(revoke).toHaveBeenCalledWith(previewUrl);
  expect(latestMovementSequence()).toBeGreaterThan(0);
  await act(() => vi.advanceTimersByTimeAsync(1000));
  screen.getByText("Chrome").element().focus();
  expect(undo()).toBe(false);
});
