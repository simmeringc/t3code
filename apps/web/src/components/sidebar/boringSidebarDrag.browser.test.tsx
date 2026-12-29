import { toastManager } from "../ui/toast";
import { environmentShell } from "../../state/shell";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell as Thread } from "@t3tools/client-runtime/state/models";
import { AuthStandardClientScopes, type AuthSessionState } from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import appCss from "../../index.css?inline";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { makeThreadFixture } from "../../test-fixtures";
import { appAtomRegistry, AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { environmentProjects } from "../../state/projects";
import { environmentSession } from "../../state/session";
import { environmentServerConfigsAtom } from "../../state/server";
import { environmentPresentations, environmentSummaries } from "../../state/presentation";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { canMoveThreadWorkspaceAtom, threadWorkspaceDialogAtom } from "../../state/threadWorkspace";
import { useUiStateStore } from "../../uiStateStore";
import { ensureLocalApi } from "../../localApi";

import * as Effect from "effect/Effect";
import { THREAD_CONTEXT_DROP_EVENT, useThreadContextDragGhost } from "../chat/threadContextDrag";
import Sidebar from "../Sidebar";
import { ThreadGroupDialogHost, openThreadGroupDialog } from "../ThreadGroupDialog";
import { SidebarProvider } from "../ui/sidebar";

function seed<A>(stack: DisposableStack, atom: Atom.Atom<A>, value: A) {
  stack.defer(() => appAtomRegistry.refresh(atom));
  stack.defer(appAtomRegistry.mount(atom));
  appAtomRegistry.ensureNode(atom).setInitialValue(value);
}
const environmentId = EnvironmentId.make("local");
const project = (title: string) => ({
  id: ProjectId.make(title),
  environmentId,
  title,
  workspaceRoot: "/projects/" + title,
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  scripts: [],
});
const first = project("alpha"),
  second = project("beta");
const group = { id: "group-a", name: "Group A" };
const make = (id: string, activeOrderKey: string, overrides: Partial<Thread> = {}): Thread => ({
  ...makeThreadFixture({ environmentId, id: ThreadId.make(id), title: id, projectId: first.id }),
  activeOrderKey,
  activeOrderAt: "2026-10-01T00:00:00.000Z",
  ...overrides,
});
const key = (thread: Thread) => scopedThreadKey(scopeThreadRef(environmentId, thread.id));
const row = (thread: Thread) =>
  document.querySelector<HTMLElement>(`[data-sidebar-row="${CSS.escape(key(thread))}"]`)!;
const headers = () => Array.from(document.querySelectorAll<HTMLElement>("[data-project-folder]"));

function setup(stack: DisposableStack, threads: Thread[], manual = true) {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  const settings = getClientSettings(),
    store = useUiStateStore.getState();
  stack.defer(() => {
    style.remove();
    __setClientSettingsForTests(settings);
    useUiStateStore.setState(store);
    appAtomRegistry.set(threadWorkspaceDialogAtom, null);
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    boringSidebarEnabled: true,
    boringSidebarManualOrder: manual,
    boringSidebarThreadGroups: true,
    boringSidebarFloatOnStateChange: true,
  });
  useUiStateStore.setState({
    sidebarProjectScopeKeys: [],
    projectExpandedById: {},
    projectOrder: [],
  });
  const session: AuthSessionState = {
    authenticated: true,
    scopes: AuthStandardClientScopes,
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "t3_session",
    },
  };
  const configs = new Map([
    [
      environmentId,
      {
        environment: { environmentId, capabilities: {} },
        settings: { threadGroupsEnabled: true },
      } as unknown as ServerConfig,
    ],
  ]);
  seed(stack, environmentSession.sessionStateAtom(environmentId), AsyncResult.success(session));
  seed(stack, environmentProjects.projectsAtom, [first, second]);
  seed(stack, environmentPresentations.serverConfigsAtom, configs);
  seed(stack, environmentServerConfigsAtom, configs);
  seed(stack, environmentSummaries.connectedEnvironmentIdsAtom, [environmentId]);
  seed(stack, environmentThreadShells.visibleThreadShellsAtom, threads);
  seed(stack, environmentThreadShells.quietThreadShellsAtom, threads);
  seed(stack, canMoveThreadWorkspaceAtom(environmentId), true);
  for (const t of threads)
    seed(stack, environmentThreadShells.threadShellAtom(scopeThreadRef(environmentId, t.id)), t);
  const write = vi.fn();
  const run = (_: unknown, value: unknown) => {
    write(value);
    return Effect.succeed({ sequence: 1 });
  };
  stack.use(vi.spyOn(threadEnvironment.reorderActive, "run").mockImplementation(run));
  stack.use(vi.spyOn(threadEnvironment.pin, "run").mockImplementation(run));
  stack.use(vi.spyOn(threadEnvironment.settle, "run").mockImplementation(run));
  stack.use(vi.spyOn(threadEnvironment.setGroup, "run").mockImplementation(run));
  const api = ensureLocalApi();
  const show = stack.use(vi.spyOn(api.contextMenu, "show").mockResolvedValue(null));
  stack.use(vi.spyOn(api.persistence, "setClientSettings").mockResolvedValue(undefined));
  return { write, show };
}
function view() {
  return (
    <AppAtomRegistryProvider>
      <SidebarProvider>
        <div className="h-screen w-72">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
        <div className="fixed right-0 top-0 h-20 w-24" data-thread-context-drop="true">
          Composer
        </div>
      </SidebarProvider>
    </AppAtomRegistryProvider>
  );
}

async function pickup(element: HTMLElement) {
  await userEvent.hover(page.elementLocator(element));
  await commands.pointerDown();
  await userEvent.hover(page.elementLocator(element), { position: { x: 30, y: 10 }, force: true });
}
async function over(element: HTMLElement) {
  await userEvent.hover(page.elementLocator(element), { force: true });
}

const longList = () => [
  ...["one", "two", "three", "four"].map((id, index) => make(id, `b${index}b`)),
  ...Array.from({ length: 6 }, (_, index) =>
    make(`other-${index}`, `c${index}b`, { projectId: second.id }),
  ),
];
function shrinkList(container: Element) {
  const viewport = container
    .querySelector("[data-project-folder]")!
    .closest<HTMLElement>("[data-slot=scroll-area-viewport]")!;
  viewport.style.height = "200px";
  return viewport;
}

it("creates a separate group when a typed name exists only in another project", async () => {
  using stack = new DisposableStack();
  const source = make("one", "b");
  const foreign = make("foreign", "d", { projectId: second.id, group });
  const { write } = setup(stack, [source, foreign]);
  __setClientSettingsForTests({ ...getClientSettings(), boringSidebarThreadGroups: false });
  seed(stack, environmentThreadShells.threadShellsAtom, [source, foreign]);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <ThreadGroupDialogHost />
    </AppAtomRegistryProvider>,
  );
  await act(() => openThreadGroupDialog({ kind: "add", threads: [source] }));
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Group name" }).fill(group.name);
  await expect
    .element(dialog.getByRole("button", { name: group.name, exact: true }))
    .not.toBeInTheDocument();
  await dialog.getByRole("button", { name: "Create group" }).click();
  await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
  expect(write.mock.calls[0]![0].input.group.name).toBe(group.name);
  expect(write.mock.calls[0]![0].input.group.id).not.toBe(group.id);
  await expect.element(dialog).not.toBeInTheDocument();
});

it("rejects the foreign body, confirms the header and hands an outside drop to the composer", async () => {
  using stack = new DisposableStack();
  const source = make("one", "b"),
    foreign = make("other", "d", { projectId: second.id });
  const { write } = setup(stack, [source, foreign]);
  await using screen = await render(view());
  const target = headers().find((h) => h.textContent?.includes("beta"))!;
  await pickup(row(source));
  await over(target);
  expect(target.hasAttribute("data-thread-move-over")).toBe(true);
  await over(row(foreign));
  await commands.pointerUp();
  expect(appAtomRegistry.get(threadWorkspaceDialogAtom)).toBeNull();
  expect(write).not.toHaveBeenCalled();
  await pickup(row(source));
  await over(target);
  await commands.pointerUp();
  expect(appAtomRegistry.get(threadWorkspaceDialogAtom)).toMatchObject({
    thread: scopeThreadRef(environmentId, source.id),
    mode: "project",
    projectId: second.id,
  });
  const composer = screen.getByText("Composer").element();
  const drop = vi.fn();
  composer.addEventListener(THREAD_CONTEXT_DROP_EVENT, drop);
  await pickup(row(source));
  await over(composer as HTMLElement);
  await commands.pointerUp();
  expect(drop).toHaveBeenCalledOnce();
  expect(write).not.toHaveBeenCalled();
});

it.each(["folder", "edge"])(
  "drops above the first group via its %s without joining",
  async (target) => {
    using stack = new DisposableStack();
    const member = make("member", "b", { group });
    const loose = make("loose", "d");
    const { write } = setup(stack, [member, loose]);
    await using screen = await render(view());
    const heading = screen.container.querySelector<HTMLElement>(
      "[data-sidebar-row^='group:folder:']",
    )!;
    await pickup(row(loose));
    if (target === "folder")
      await over(headers().find((h) => h.dataset.sidebarRow === heading.dataset.sidebarParent)!);
    else
      await userEvent.hover(page.elementLocator(heading), {
        position: { x: 30, y: 2 },
        force: true,
      });
    await commands.pointerUp();
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(write.mock.calls[0]![0].input.orderKey < "b").toBe(true);
    expect(threadEnvironment.setGroup.run).not.toHaveBeenCalled();
    expect(
      Array.from(screen.container.querySelectorAll("[data-sidebar-row]"), (node) =>
        node.getAttribute("data-sidebar-row"),
      ).filter(
        (id) => id === key(loose) || id === heading.dataset.sidebarRow || id === key(member),
      ),
    ).toEqual([key(loose), heading.dataset.sidebarRow, key(member)]);
  },
);

it("reorders within a folder and floats a newly active member after acknowledgement", async () => {
  using stack = new DisposableStack();
  const a = make("one", "b"),
    b = make("two", "d");
  const { write } = setup(stack, [a, b]);
  await using screen = await render(view());
  await pickup(row(a));
  await over(row(b));
  await commands.pointerUp();
  await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
  const orderKey = write.mock.calls[0]![0].input.orderKey;
  expect(orderKey > "d").toBe(true);
  const moved = { ...a, activeOrderKey: orderKey };
  appAtomRegistry
    .ensureNode(environmentThreadShells.quietThreadShellsAtom)
    .setInitialValue([moved, b]);
  await screen.rerender(view());
  expect(document.querySelector("[data-thread-item]")?.getAttribute("data-thread-item")).toBe(
    key(b),
  );
  appAtomRegistry
    .ensureNode(environmentThreadShells.quietThreadShellsAtom)
    .setInitialValue([{ ...moved, latestUserAuthoredMessageAt: "2026-11-01T00:00:00.000Z" }, b]);
  await screen.rerender(view());
  expect(document.querySelector("[data-thread-item]")?.getAttribute("data-thread-item")).toBe(
    key(a),
  );
});

it.each(["pinned", "settled"] as const)(
  "drops onto the %s shelf without an active reorder",
  async (shelf) => {
    using stack = new DisposableStack();
    const a = make("one", "b");
    const { write } = setup(stack, [a, make("two", "d")]);
    await using screen = await render(view());
    await pickup(row(a));
    await over(screen.getByTestId("sidebar-" + shelf + "-header").element() as HTMLElement);
    await commands.pointerUp();
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(write.mock.calls[0]![0].input.threadId).toBe(a.id);
    expect(row(a)?.closest("li")?.dataset.sidebarSection).toBe(
      shelf === "pinned" ? "pinned" : undefined,
    );
  },
);

it.each([false, true])(
  "changes group membership with a checked drop, leaving the last member = %s",
  async (leave) => {
    using stack = new DisposableStack();
    const a = make("one", "b", { group });
    const b = make("two", "d");
    const { write } = setup(stack, leave ? [a] : [a, b]);
    await using screen = await render(view());
    await pickup(row(leave ? a : b));
    const target = screen.container.querySelector<HTMLElement>(
      leave ? "[data-ungrouped-slot]" : "[data-sidebar-row^='group:folder:']",
    )!;
    await over(target);
    await commands.pointerUp();
    await vi.waitFor(() =>
      expect(write).toHaveBeenCalledWith(
        expect.objectContaining({
          input: {
            threadId: leave ? a.id : b.id,
            group: leave ? null : group,
            expectedGroup: leave ? group : null,
          },
        }),
      ),
    );
  },
);

it("shows both project edges and switches to manual even with thread ordering off", async () => {
  using stack = new DisposableStack();
  const { show } = setup(
    stack,
    [make("one", "b"), make("other", "c", { projectId: second.id })],
    false,
  );
  await using screen = await render(view());
  const [a, b] = headers();
  const transfer = new DataTransfer();
  async function drag(type: string, element: HTMLElement, offset: number) {
    await act(() => {
      element.dispatchEvent(
        new DragEvent(type, {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
          clientY: element.getBoundingClientRect().top + offset,
        }),
      );
    });
  }
  await drag("dragstart", a!, 5);
  await drag("dragover", b!, 2);
  expect(b!.dataset.dropEdge).toBe("before");
  await drag("dragover", b!, 28);
  expect(b!.dataset.dropEdge).toBe("after");
  await drag("drop", b!, 28);
  expect(getClientSettings().sidebarProjectSortOrder).toBe("manual");
  await vi.waitFor(() => expect(headers()[1]).toBe(a));
  show.mockResolvedValueOnce("move-up");
  await act(() => {
    a!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
  expect(show.mock.calls[0]![0]).toContainEqual(
    expect.objectContaining({ id: "move-down", disabled: true }),
  );
  await vi.waitFor(() => expect(headers()[0]).toBe(a));
  await expect.element(page.elementLocator(a!)).toHaveFocus();
  expect(screen.container.contains(a!)).toBe(true);
});
it("scrolls while a project is held past either edge", async () => {
  using stack = new DisposableStack();
  setup(stack, longList());
  await using screen = await render(view());
  const viewport = shrinkList(screen.container);
  const bounds = viewport.getBoundingClientRect();
  const source = headers()[0]!;
  const transfer = new DataTransfer();
  const fire = (type: string, clientY: number) =>
    act(() => {
      source.dispatchEvent(
        new DragEvent(type, {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
          clientX: bounds.left + 40,
          clientY,
        }),
      );
    });
  await fire("dragstart", bounds.top + 10);
  await fire("dragover", bounds.bottom + 30);
  await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(100));
  await fire("dragover", bounds.top - 30);
  await vi.waitFor(() => expect(viewport.scrollTop).toBe(0));
  await fire("dragend", bounds.top - 30);
});

it("scrolls while a thread is held over another project's header at the edge", async () => {
  using stack = new DisposableStack();
  const threads = longList();
  setup(stack, threads);
  await using screen = await render(view());
  const viewport = shrinkList(screen.container);
  const target = headers()[1]!;
  viewport.scrollTop +=
    target.getBoundingClientRect().bottom - viewport.getBoundingClientRect().bottom + 4;
  const start = viewport.scrollTop;
  expect(start).toBeGreaterThan(0);
  await pickup(row(threads.findLast((thread) => thread.projectId === first.id)!));
  await over(target);
  expect(target.hasAttribute("data-thread-move-over")).toBe(true);
  await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(start + 60));
  await userEvent.keyboard("{Escape}");
  await commands.pointerUp();
});

it("disables the first thread's upward move and returns focus after moving down", async () => {
  using stack = new DisposableStack();
  const a = make("one", "b");
  const { show, write } = setup(stack, [a, make("two", "d")]);
  await using screen = await render(view());
  show.mockResolvedValueOnce("move-down");
  await userEvent.click(page.elementLocator(row(a)), { button: "right" });
  expect(show.mock.calls[0]![0].flatMap((item) => item.children ?? [item])).toContainEqual(
    expect.objectContaining({ id: "move-up", disabled: true }),
  );
  await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
  await expect.element(page.elementLocator(row(a))).toHaveFocus();
  expect(screen.container.contains(row(a))).toBe(true);
});
it("moves a group with its members from the keyboard menu and restores heading focus", async () => {
  using stack = new DisposableStack();
  const a = make("one", "b", { group }),
    b = make("two", "d", { group: { id: "g2", name: "Group B" } });
  const { write } = setup(stack, [a, b]);
  await using screen = await render(view());
  const heading = screen.container.querySelector<HTMLElement>(
    "[data-sidebar-row^='group:folder:']",
  )!;
  await userEvent.click(page.elementLocator(heading), { button: "right" });
  await expect
    .element(page.getByRole("menuitem", { name: "Move up" }))
    .toHaveAttribute("aria-disabled", "true");
  await userEvent.click(page.getByRole("menuitem", { name: "Move down" }));
  await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
  await expect.element(page.elementLocator(heading)).toHaveFocus();
});

it("clears the preview and reloads the shell if the group write fails after reordering", async () => {
  using stack = new DisposableStack();
  const a = make("one", "b", { group }),
    b = make("two", "d");
  const { write } = setup(stack, [a, b]);
  vi.mocked(threadEnvironment.setGroup.run).mockReturnValueOnce(Effect.interrupt);
  await using screen = await render(view());
  using refresh = vi.spyOn(appAtomRegistry, "refresh");
  using notice = vi.spyOn(toastManager, "add");
  await pickup(row(b));
  await over(screen.container.querySelector<HTMLElement>("[data-sidebar-row^='group:folder:']")!);
  await commands.pointerUp();
  await vi.waitFor(() =>
    expect(refresh).toHaveBeenCalledWith(environmentShell.stateAtom(environmentId)),
  );
  expect(write).toHaveBeenCalledOnce();
  expect(notice).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  expect(row(b).dataset.sidebarParent).toMatch(/^folder:/);
});

it("does not move a group with a read-only member, including after the group collapses", async () => {
  using stack = new DisposableStack();
  const a = make("one", "b", { group }),
    b = make("two", "d", { group }),
    c = make("three", "q", { group: { id: "g2", name: "Group B" } });
  const { write } = setup(stack, [a, b, c]);
  const state = environmentSession.sessionStateAtom(environmentId);
  const session = AsyncResult.getOrThrow(appAtomRegistry.get(state));
  appAtomRegistry
    .ensureNode(state)
    .setInitialValue(AsyncResult.success({ ...session, scopes: [] }));
  await using screen = await render(view());
  const heading = screen.container.querySelector<HTMLElement>(
    "[data-sidebar-row^='group:folder:']",
  )!;
  await userEvent.click(page.elementLocator(heading));
  await userEvent.click(page.elementLocator(heading), { button: "right" });
  await expect
    .element(page.getByRole("menuitem", { name: "Move down" }))
    .toHaveAttribute("aria-disabled", "true");
  await userEvent.keyboard("{Escape}");
  await userEvent.click(page.elementLocator(heading));
  expect(write).not.toHaveBeenCalled();
});

it("cancels a group drag on Escape and moves the full block on a new pickup", async () => {
  using stack = new DisposableStack();
  const a = make("one", "b", { group }),
    b = make("two", "d", { group }),
    c = make("three", "q", { group: { id: "g2", name: "Group B" } });
  const { write } = setup(stack, [a, b, c]);
  await using screen = await render(view());
  const [firstHeading, secondHeading] = screen.container.querySelectorAll<HTMLElement>(
    "[data-sidebar-row^='group:folder:']",
  );
  await pickup(firstHeading!);
  await over(secondHeading!);
  await userEvent.keyboard("{Escape}");
  await commands.pointerUp();
  expect(write).not.toHaveBeenCalled();
  await pickup(firstHeading!);
  await over(secondHeading!);
  await commands.pointerUp();
  await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
  expect(write.mock.calls.map(([value]) => value.input.threadId)).toEqual([a.id, b.id]);
});

it("keeps the immediate context preview when thread ordering is disabled", async () => {
  using stack = new DisposableStack();
  const a = make("one", "b"),
    b = make("two", "d");
  const { write } = setup(stack, [a, b], false);
  await using screen = await render(
    <>
      {view()}
      <Ghost />
    </>,
  );
  await pickup(row(a));
  expect(screen.getByTestId("ghost").element().textContent).toBe("one");
  await over(row(b));
  await commands.pointerUp();
  expect(write).not.toHaveBeenCalled();
});
function Ghost() {
  const ghost = useThreadContextDragGhost();
  return <span data-testid="ghost">{ghost?.title}</span>;
}
