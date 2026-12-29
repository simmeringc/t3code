import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_CLIENT_SETTINGS,
  type SidebarProfile,
  type ClientSettings,
} from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import appCss from "../../index.css?inline";
import { act, render } from "../../../test/render";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
  getClientSettings,
} from "~/hooks/useSettings";
import { ensureLocalApi } from "~/localApi";
import { dispatchMenuAction } from "~/shortcuts/dispatcher";
import { getActiveSidebarProfile, setActiveSidebarProfileId } from "~/sidebarProfilesStore";
import { buildSidebarProjectSnapshots } from "~/sidebarProjectGrouping";
import { makeThreadFixture } from "~/test-fixtures";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import {
  SidebarProfileBar,
  selectSidebarProfile,
  type SidebarProfileBarProps,
} from "./SidebarProfileBar";

const environmentId = EnvironmentId.make("local");
const groups = buildSidebarProjectSnapshots({
  projects: ["Alpha", "Beta", "Gamma", "Delta", "Echo", "Foxtrot"].map((title) => ({
    id: ProjectId.make(title),
    environmentId,
    title,
    projectIcon: { kind: "monogram" as const, text: title.slice(0, 1), color: "blue" as const },
    workspaceRoot: `/projects/${title}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  })),
  settings: DEFAULT_CLIENT_SETTINGS,
  primaryEnvironmentId: environmentId,
  resolveEnvironmentLabel: () => null,
});
const alpha = groups.find((group) => group.title === "Alpha")!;
const beta = groups.find((group) => group.title === "Beta")!;
const work: SidebarProfile = {
  id: "work",
  name: "Work",
  color: "blue",
  projectKeys: [alpha.projectKey],
};
const home: SidebarProfile = {
  id: "home",
  name: "Home",
  color: "red",
  projectKeys: [beta.projectKey],
};

function setup(profiles: readonly SidebarProfile[] | null) {
  __resetClientSettingsPersistenceForTests();
  if (profiles)
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarProfiles: profiles });
  setActiveSidebarProfileId(null);
  const save = vi
    .spyOn(ensureLocalApi().persistence, "setClientSettings")
    .mockResolvedValue(undefined);
  const onScope = vi.fn();
  const onSettings = vi.fn();
  return {
    onScope,
    onSettings,
    save,
    bar: (threads: SidebarProfileBarProps["threads"] = []) => (
      <SharedTooltipProvider>
        <style>{appCss}</style>
        <div data-slot="sidebar" className="flex h-screen w-72 flex-col">
          <div data-sidebar="content" className="flex-1" />
          <SidebarProfileBar
            onOpenProjectSettings={onSettings}
            scopeGroups={groups}
            projectGroups={groups}
            threads={threads}
            delegatedUnderParent={new Set()}
            projectScopeKeys={work.projectKeys}
            onSetProjectScopeKeys={onScope}
          />
        </div>
      </SharedTooltipProvider>
    ),
    [Symbol.dispose]() {
      save.mockRestore();
      setActiveSidebarProfileId(null);
      __resetClientSettingsPersistenceForTests();
    },
  };
}

it("seeds a new profile from the filter only when starting from All projects", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  using fixture = setup([]);
  await using screen = await render(fixture.bar());
  const create = screen.getByRole("button", { name: "New profile" });
  const list = screen.container.querySelector<HTMLElement>('[data-sidebar="content"]')!;
  list.dispatchEvent(new WheelEvent("wheel", { deltaX: 30, bubbles: true }));
  expect(list.style.transform).toBe("");
  list.dispatchEvent(new WheelEvent("wheel", { deltaX: 90, bubbles: true }));
  expect(fixture.onScope).not.toHaveBeenCalled();
  await create.click();
  const name = page.getByRole("textbox", { name: "Profile name" });
  await expect.element(name).toHaveValue("Profile 1");
  await expect
    .element(screen.getByRole("button", { name: "Profile 1" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(getClientSettings().sidebarProfiles).toEqual([
    expect.objectContaining({ projectKeys: work.projectKeys }),
  ]);
  expect(fixture.save).toHaveBeenCalledWith(getClientSettings());
  await page.getByRole("button", { name: "Done" }).click();
  await create.click();
  await expect.element(name).toHaveValue("Profile 2");
  expect(getActiveSidebarProfile()?.projectKeys).toEqual([]);
  expect(fixture.onScope).toHaveBeenLastCalledWith([]);
});

it("saves trimmed names, swatches and membership, and resets scope on active deletion", async () => {
  using fixture = setup([work]);
  await using screen = await render(fixture.bar());
  await screen.getByRole("button", { name: "Work" }).dblClick();
  await page.getByRole("textbox", { name: "Profile name" }).fill("  Team  ");
  await page.getByRole("radio", { name: "Red" }).click();
  await page.getByRole("checkbox", { name: "Beta" }).click();
  expect(getClientSettings().sidebarProfiles).toEqual([
    { ...work, name: "Team", color: "red", projectKeys: [alpha.projectKey, beta.projectKey] },
  ]);
  expect(fixture.onScope).toHaveBeenLastCalledWith([alpha.projectKey, beta.projectKey]);
  await page.getByRole("checkbox", { name: "Alpha" }).click();
  expect(fixture.onScope).toHaveBeenLastCalledWith([beta.projectKey]);
  await page.getByRole("button", { name: "Delete" }).click();
  expect(getClientSettings().sidebarProfiles).toEqual([]);
  expect(getActiveSidebarProfile()).toBeNull();
  expect(fixture.onScope).toHaveBeenLastCalledWith([]);
});

it("edits an inactive profile on right-click without changing the current scope", async () => {
  using fixture = setup([work, home]);
  await using screen = await render(fixture.bar());
  await userEvent.click(screen.getByRole("button", { name: "Home" }), { button: "right" });
  await page.getByRole("checkbox", { name: "Beta" }).click();
  await page.getByRole("textbox", { name: "Profile name" }).fill("  Personal  ");
  await userEvent.keyboard("{Enter}");
  await expect
    .element(screen.getByRole("button", { name: "Personal" }))
    .toHaveAttribute("aria-pressed", "false");
  expect(getClientSettings().sidebarProfiles).toEqual([
    work,
    { ...home, name: "Personal", projectKeys: [] },
  ]);
  expect(fixture.onScope).not.toHaveBeenCalled();
});

it("switches scope and shows the same HUD for chips, menu cycling and palette jumps", async () => {
  using fixture = setup([work, home]);
  await using screen = await render(fixture.bar());
  const hud = () => document.querySelector('[aria-live="polite"]')?.textContent;
  await screen.getByRole("button", { name: "Work" }).click();
  expect(fixture.onScope).toHaveBeenLastCalledWith(work.projectKeys);
  expect(hud()).toContain("Work");
  await screen.getByRole("button", { name: "All projects" }).click();
  expect(fixture.onScope).toHaveBeenLastCalledWith([]);
  expect(hud()).toContain("All projects");
  await act(() => dispatchMenuAction("sidebar.previousProfile"));
  expect(fixture.onScope).toHaveBeenLastCalledWith(home.projectKeys);
  expect(hud()).toContain("Home");
  await act(() => dispatchMenuAction("sidebar.nextProfile"));
  expect(getActiveSidebarProfile()).toBeNull();
  await act(() => selectSidebarProfile(work.id));
  expect(hud()).toContain("Work");
  expect(fixture.onScope).toHaveBeenLastCalledWith(work.projectKeys);
});

it("keeps urgent and pulsing dots on active and inactive chips for their own projects", async () => {
  using fixture = setup([work, home]);
  const working = makeThreadFixture({ environmentId, projectId: alpha.id, remoteWorking: true });
  const urgent = makeThreadFixture({
    environmentId,
    id: ThreadId.make("urgent"),
    projectId: beta.id,
    hasPendingApprovals: true,
  });
  await using screen = await render(fixture.bar([working, urgent]));
  const allChip = screen.getByRole("button", { name: "All projects" });
  expect(allChip.element().querySelector(".bg-amber-500")).toBeTruthy();
  const chip = screen.getByRole("button", { name: "Work" });
  const pulse = chip.element().querySelector(".bg-working");
  expect(pulse?.classList.contains("motion-safe:animate-status-pulse")).toBe(true);
  expect(pulse?.classList.contains("animate-pulse")).toBe(false);
  expect(chip.element().querySelector(".bg-amber-500")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Home" }).element().querySelector(".bg-amber-500"),
  ).toBeTruthy();
  await chip.click();
  const activePulse = chip.element().querySelector(".bg-working");
  expect(activePulse?.classList.contains("motion-safe:animate-status-pulse")).toBe(true);
});

it("blocks creation until saved settings finish hydrating", async () => {
  using fixture = setup(null);
  const pending = Promise.withResolvers<ClientSettings>();
  using _read = vi
    .spyOn(ensureLocalApi().persistence, "getClientSettings")
    .mockReturnValue(pending.promise);
  await using screen = await render(fixture.bar());
  const create = screen.getByRole("button", { name: "New profile" });
  await expect.element(create).toBeDisabled();
  create.element().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  expect(fixture.save).not.toHaveBeenCalled();
  await act(async () => {
    pending.resolve({ ...DEFAULT_CLIENT_SETTINGS, sidebarProfiles: [work] });
    await pending.promise;
  });
  await expect.element(create).toBeEnabled();
  expect(getClientSettings().sidebarProfiles).toEqual([work]);
  expect(fixture.save).not.toHaveBeenCalled();
});

it("moves the list during a Mac swipe and ignores momentum after switching once", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  using fixture = setup([work, home]);
  await using screen = await render(fixture.bar());
  const list = screen.container.querySelector<HTMLElement>('[data-sidebar="content"]')!;
  const swipe = (deltaX: number) =>
    list.dispatchEvent(new WheelEvent("wheel", { deltaX, bubbles: true }));
  swipe(30);
  if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    expect(list.style.transform).toContain("translateX");
  }
  expect(fixture.onScope).not.toHaveBeenCalled();
  await act(() => {
    swipe(35);
    swipe(90);
  });
  expect(list.style.transform).toBe("");
  expect(fixture.onScope).toHaveBeenCalledExactlyOnceWith(work.projectKeys);
});

it("jumps by position through all nine profiles and All projects with resolved Mac hints", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  const profiles = Array.from({ length: 9 }, (_, index) => ({
    ...work,
    id: String(index),
    name: `Team ${index + 1}`,
  }));
  using fixture = setup(profiles);
  await using screen = await render(fixture.bar());
  for (const [index, profile] of profiles.entries()) {
    await act(() => dispatchMenuAction(`sidebar.profile.${index + 1}`));
    expect(getActiveSidebarProfile()?.id).toBe(profile.id);
  }
  await act(() => dispatchMenuAction("sidebar.profile.0"));
  expect(getActiveSidebarProfile()).toBeNull();
  expect(fixture.onScope).toHaveBeenLastCalledWith([]);
  for (const [name, fnKey] of [
    ["All projects", "F10"],
    ["Team 1", "F1"],
    ["Team 9", "F9"],
  ] as const) {
    await userEvent.hover(screen.getByRole("button", { name }));
    await expect.element(page.getByText(`${name} (⌃⌥⇧⌘${fnKey})`)).toBeVisible();
  }
});

it("persists plain and Command drag in both directions without switching profiles", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  using fixture = setup([work, home]);
  await using screen = await render(fixture.bar());
  const source = screen.getByRole("button", { name: "Work" });
  const target = screen.getByRole("button", { name: "Home" });
  for (const meta of [false, true]) {
    await userEvent.hover(source);
    let metaPressed = false;
    source.element().addEventListener(
      "pointerdown",
      (event) => {
        metaPressed = event instanceof PointerEvent && event.metaKey;
      },
      { once: true },
    );
    if (meta) await userEvent.keyboard("{Meta>}");
    await commands.pointerDown();
    try {
      await userEvent.hover(target, { position: { x: meta ? 4 : 20, y: 12 }, force: true });
      await expect.element(source).toHaveAttribute("data-dragging-profile");
      source.element().dispatchEvent(new WheelEvent("wheel", { deltaX: 90, bubbles: true }));
    } finally {
      await commands.pointerUp();
      if (meta) await userEvent.keyboard("{/Meta}");
    }
    expect(metaPressed).toBe(meta);
    expect(getClientSettings().sidebarProfiles).toEqual(meta ? [work, home] : [home, work]);
    expect(fixture.save).toHaveBeenLastCalledWith(getClientSettings());
    expect(fixture.onScope).not.toHaveBeenCalled();
    expect(getActiveSidebarProfile()).toBeNull();
  }
  await act(() => dispatchMenuAction("sidebar.profile.9"));
  expect(fixture.onScope).not.toHaveBeenCalled();
  await source.click();
  expect(fixture.onScope).toHaveBeenCalledExactlyOnceWith(work.projectKeys);
});

it("ignores small movement and cancels an active drag on Escape or pointercancel", async () => {
  using fixture = setup([work, home]);
  await using screen = await render(fixture.bar());
  const source = screen.getByRole("button", { name: "Work" });
  const target = screen.getByRole("button", { name: "Home" });
  for (const escape of [true, false]) {
    await userEvent.hover(source);
    let pointerId = 0;
    source.element().addEventListener(
      "pointerdown",
      (event) => {
        if (event instanceof PointerEvent) pointerId = event.pointerId;
      },
      { once: true },
    );
    await commands.pointerDown();
    try {
      await userEvent.hover(source, { position: { x: 15, y: 12 }, force: true });
      expect(source.element()).not.toHaveAttribute("data-dragging-profile");
      await userEvent.hover(target, { position: { x: 20, y: 12 }, force: true });
      await expect.element(source).toHaveAttribute("data-dragging-profile");
      if (escape) await userEvent.keyboard("{Escape}");
      else
        source
          .element()
          .dispatchEvent(new PointerEvent("pointercancel", { pointerId, bubbles: true }));
      await expect.element(source).not.toHaveAttribute("data-dragging-profile");
    } finally {
      await commands.pointerUp();
    }
  }
  expect(fixture.save).not.toHaveBeenCalled();
  expect(fixture.onScope).not.toHaveBeenCalled();
});

it("handles gap/end drops with vertical drift, hides no-op indicators, and cancels vertical drag-away clicks", async () => {
  const lab: SidebarProfile = {
    id: "lab",
    name: "Lab",
    color: "green",
    projectKeys: [],
  };
  using fixture = setup([work, home, lab]);
  await using screen = await render(fixture.bar());
  const workChip = screen.getByRole("button", { name: "Work" });
  const homeChip = screen.getByRole("button", { name: "Home" });
  const createChip = screen.getByRole("button", { name: "New profile" });
  const list = screen.container.querySelector<HTMLElement>('[data-sidebar="content"]')!;

  // Vertical drag away without crossing horizontal drag threshold cancels click cleanly.
  await userEvent.hover(workChip);
  await commands.pointerDown();
  try {
    await userEvent.hover(list, { position: { x: 40, y: 20 }, force: true });
  } finally {
    await commands.pointerUp();
  }
  expect(fixture.onScope).not.toHaveBeenCalled();

  // Hovering the no-op near half of adjacent Home hides the drop bar; dragging over + with vertical drift drops at the end.
  await userEvent.hover(workChip);
  await commands.pointerDown();
  try {
    await userEvent.hover(homeChip, { position: { x: 2, y: 12 }, force: true });
    await expect.element(workChip).toHaveAttribute("data-dragging-profile");
    expect(screen.container.querySelector("[data-drop-edge]")).toBeNull();
    await userEvent.hover(createChip, { position: { x: 12, y: -12 }, force: true });
    expect(screen.container.querySelector('[data-drop-edge="after"]')).not.toBeNull();
  } finally {
    await commands.pointerUp();
  }
  expect(getClientSettings().sidebarProfiles).toEqual([home, lab, work]);
  expect(fixture.onScope).not.toHaveBeenCalled();
});

it("groups, filters and searches projects with activity, memberships and independent settings", async () => {
  const profiles = [
    work,
    home,
    ...["Lab", "Other", "Personal"].map((name) => ({ ...home, id: name, name })),
  ];
  using fixture = setup(profiles);
  await using screen = await render(
    fixture.bar([
      makeThreadFixture({ environmentId, projectId: alpha.id }),
      makeThreadFixture({ environmentId, projectId: beta.id, settledOverride: "settled" }),
    ]),
  );
  await userEvent.click(screen.getByRole("button", { name: "Work" }), { button: "right" });
  await expect.element(page.getByRole("textbox", { name: "Profile name" })).toHaveFocus();
  const headings = () =>
    page
      .getByRole("heading")
      .elements()
      .map((el) => el.textContent);
  expect(headings()).toEqual(["In this profile", "Unassigned", "In other profiles"]);
  const project = (name: string) => page.getByRole("checkbox", { name });
  expect(project("Alpha").element().textContent).not.toContain("0 active");
  expect(project("Beta").element().textContent).toContain("0 active");
  expect(project("Beta").element().querySelectorAll("[aria-label][role=img]")).toHaveLength(3);
  expect(project("Beta").element().querySelector('[aria-label="Home"]')).toHaveTextContent("H");
  expect(project("Beta").element().textContent).toContain("+1");
  await page.getByRole("button", { name: "Unassigned 4" }).click();
  expect(headings()).toEqual([]);
  expect(page.getByRole("checkbox").elements()).toHaveLength(4);
  await project("Gamma").click();
  expect(project("Gamma").elements()).toHaveLength(0);
  await page.getByRole("button", { name: "In profile 2" }).click();
  expect(page.getByRole("checkbox").elements()).toHaveLength(2);
  await page.getByRole("button", { name: "All 6" }).click();
  const search = page.getByRole("textbox", { name: "Filter projects" });
  await search.fill("missing");
  await expect.element(page.getByText("No matching projects")).toBeVisible();
  await search.fill(" bEt ");
  expect(headings()).toEqual([]);
  expect(page.getByRole("checkbox").elements()).toHaveLength(1);
  await userEvent.hover(project("Beta"));
  await page.getByRole("button", { name: "Project settings for Beta" }).click();
  expect(fixture.onSettings).toHaveBeenCalledExactlyOnceWith(beta);
  expect(getClientSettings().sidebarProfiles[0]?.projectKeys).not.toContain(beta.projectKey);
  expect(fixture.onScope).not.toHaveBeenCalled();
  await expect.element(search).not.toBeInTheDocument();
});

it("ignores unread side chats, which the sidebar shows only under their parent", async () => {
  using fixture = setup([work, home]);
  const completedAt = "2026-01-01T00:01:00.000Z";
  const unread = (title: string, sideChat: boolean) =>
    makeThreadFixture({
      id: ThreadId.make(title),
      environmentId,
      projectId: ProjectId.make(title),
      lastVisitedAt: "2026-01-01T00:00:00.000Z",
      latestRun: {
        runId: RunId.make(title),
        status: "completed",
        requestedAt: null,
        startedAt: null,
        completedAt,
        assistantMessageId: null,
      },
      ...(sideChat && {
        lineage: {
          parentThreadId: ThreadId.make("parent"),
          relationshipToParent: "fork" as const,
          rootThreadId: ThreadId.make("parent"),
          sideChat: true,
        },
      }),
    });
  await using screen = await render(fixture.bar([unread("Alpha", true), unread("Beta", false)]));
  const dot = (name: string) =>
    screen.getByRole("button", { name }).element().querySelector("[aria-hidden]");
  expect(dot("Home")).not.toBeNull();
  expect(dot("Work")).toBeNull();
});
