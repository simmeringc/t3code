import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type SidebarProfile,
  type ClientSettings,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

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
  projects: ["Alpha", "Beta"].map((title) => ({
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
  return {
    onScope,
    save,
    bar: (threads: SidebarProfileBarProps["threads"] = []) => (
      <SharedTooltipProvider>
        <style>{appCss}</style>
        <div data-slot="sidebar" className="flex h-screen w-72 flex-col">
          <div data-sidebar="content" className="flex-1" />
          <SidebarProfileBar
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

it("keeps urgent and pulsing dots on the inactive chips for their own projects", async () => {
  using fixture = setup([work, home]);
  const working = makeThreadFixture({ environmentId, projectId: alpha.id, remoteWorking: true });
  const urgent = makeThreadFixture({
    environmentId,
    id: ThreadId.make("urgent"),
    projectId: beta.id,
    hasPendingApprovals: true,
  });
  await using screen = await render(fixture.bar([working, urgent]));
  const chip = screen.getByRole("button", { name: "Work" });
  const pulse = chip.element().querySelector(".bg-working");
  expect(pulse?.classList.contains("motion-safe:animate-status-pulse")).toBe(true);
  expect(pulse?.classList.contains("animate-pulse")).toBe(false);
  expect(chip.element().querySelector(".bg-amber-500")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Home" }).element().querySelector(".bg-amber-500"),
  ).toBeTruthy();
  await chip.click();
  expect(chip.element().querySelector(".bg-working")).toBeNull();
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
