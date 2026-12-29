import {
  DEFAULT_RESOLVED_KEYBINDINGS,
  compileResolvedKeybindingsConfig,
} from "@t3tools/shared/keybindings";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../test/render";
import { dispatchMenuAction } from "../shortcuts/dispatcher";
import { inactiveZen, useZenModeStore } from "../zenModeStore";
import { AppSidebarLayout } from "./AppSidebarLayout";
import { AppearanceSettingsPanel } from "./settings/AppearanceSettingsPanel";
import { SettingsScopeProvider } from "./settings/SettingsScopeContext";
import { SidebarTrigger } from "./ui/sidebar";
import { ZenModeExitControl } from "./ZenModeExitControl";
import "~/index.css";

const keybindings = compileResolvedKeybindingsConfig([
  { key: "f8", command: "workspace.toggleZen" },
]);

function zenSession() {
  const stack = new DisposableStack();
  stack.defer(() => useZenModeStore.setState(inactiveZen));
  return stack;
}

it("reveals the rebound shortcut and a keyboard reachable exit only during Zen", async () => {
  using _session = zenSession();
  await page.viewport(1440, 900);
  await using screen = await render(<ZenModeExitControl keybindings={keybindings} />);
  const exit = screen.getByRole("button", { name: /Exit Zen/ });
  await expect.element(exit).not.toBeInTheDocument();
  await act(() => useZenModeStore.getState().toggle());
  await expect.element(exit).toBeVisible();
  await expect.element(screen.getByText("F8")).toBeVisible();
  await userEvent.tab();
  await expect.element(exit).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(exit).not.toBeInTheDocument();
  expect(useZenModeStore.getState().active).toBe(false);
});

it("opens Appearance at the live switch without leaving Zen and supports pointer exit", async () => {
  using _session = zenSession();
  await page.viewport(390, 844);
  useZenModeStore.getState().toggle();
  await using screen = await render(<ZenModeExitControl keybindings={[]} />);
  const exit = screen.getByRole("button", { name: "Exit Zen" });
  await screen.getByRole("button", { name: "Zen mode settings" }).click();
  expect(screen.router?.state.location.href).toBe("/settings/appearance#zen-mode");
  await exit.click();
  await expect.element(exit).not.toBeInTheDocument();
});

it("keeps the shell shortcut, menu, sidebar and Appearance switch in sync", async () => {
  using _session = zenSession();
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  await page.viewport(1440, 900);
  const savedSidebar = localStorage.getItem("chat_thread_sidebar_open");
  await using screen = await render(
    <AppSidebarLayout showSidebar={false}>
      <div>
        <SidebarTrigger />
        <input aria-label="Capture" data-keybinding-capture="" />
        <textarea aria-label="Terminal" data-terminal-owner="drawer" />
        <ZenModeExitControl keybindings={DEFAULT_RESOLVED_KEYBINDINGS} />
        <SettingsScopeProvider search={{}} onChange={() => {}} deviceOnly>
          <AppearanceSettingsPanel />
        </SettingsScopeProvider>
      </div>
    </AppSidebarLayout>,
    { router: "/settings/appearance" },
  );
  const shortcut = "{Meta>}{Control>}{Alt>}{Shift>}z{/Shift}{/Alt}{/Control}{/Meta}";
  const live = screen.getByRole("switch", { name: "Zen mode", exact: true });
  const exit = screen.getByRole("button", { name: /Exit Zen/ });
  const sidebar = screen.getByRole("button", { name: "Toggle Sidebar" });
  await screen.getByRole("textbox", { name: "Capture" }).click();
  await userEvent.keyboard(shortcut);
  await expect.element(live).not.toBeChecked();
  await screen.getByRole("textbox", { name: "Terminal" }).click();
  await userEvent.keyboard(shortcut);
  await expect.element(live).toBeChecked();
  const fullscreen = screen.getByRole("switch", { name: "Enter full screen in Zen mode" });
  await expect.element(fullscreen).toBeChecked();
  await fullscreen.click();
  await expect.element(fullscreen).not.toBeChecked();
  await screen.getByRole("button", { name: "Reset full screen in Zen mode to default" }).click();
  await expect.element(fullscreen).toBeChecked();
  await expect.element(live).toBeChecked();
  await expect.element(sidebar).toHaveAttribute("aria-pressed", "false");
  await userEvent.keyboard("{Escape}");
  await expect.element(exit).toBeVisible();
  await sidebar.click();
  await expect.element(sidebar).toHaveAttribute("aria-pressed", "true");
  await sidebar.click();
  await act(() => dispatchMenuAction("workspace.toggleZen"));
  await expect.element(live).not.toBeChecked();
  await expect.element(sidebar).toHaveAttribute("aria-pressed", "true");
  await live.click();
  await expect.element(exit).toBeVisible();
  await exit.click();
  await expect.element(live).not.toBeChecked();
  expect(localStorage.getItem("chat_thread_sidebar_open")).toBe(savedSidebar);
  expect(useZenModeStore.getState()).toMatchObject(inactiveZen);
});
