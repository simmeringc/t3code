import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../test/render";
import { getPrivacyMasker, usePrivacyMask } from "../hooks/usePrivacyMask";
import { __setClientSettingsForTests } from "../hooks/useSettings";
import { appAtomRegistry, AppAtomRegistryProvider } from "../rpc/atomRegistry";
import { primaryServerKeybindingsAtom } from "../state/server";
import { dispatchMenuAction } from "../shortcuts/dispatcher";
import { AppSidebarLayout } from "./AppSidebarLayout";
import { PrivacyModeBannerPill } from "./PrivacyModeBannerPill";
import { GeneralSettingsPanel } from "./settings/SettingsPanels";
import { SettingsScopeProvider } from "./settings/SettingsScopeContext";
import "~/index.css";

function ProjectLabel() {
  const mask = usePrivacyMask();
  return <span>{mask.project("Private workspace", "test-id")}</span>;
}

it("only accepts trusted rebound keys and keeps the pill, settings and dispatch-time mask in sync", async () => {
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  await page.viewport(1440, 900);
  const bindings = compileResolvedKeybindingsConfig([{ key: "f8", command: "privacy.toggle" }]);
  using session = new DisposableStack();
  session.defer(() => appAtomRegistry.refresh(primaryServerKeybindingsAtom));
  session.defer(appAtomRegistry.mount(primaryServerKeybindingsAtom));
  appAtomRegistry.ensureNode(primaryServerKeybindingsAtom).setInitialValue(bindings);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <AppSidebarLayout showSidebar={false}>
        <div>
          <textarea aria-label="Terminal" data-terminal-owner="drawer" />
          <PrivacyModeBannerPill keybindings={bindings} />
          <ProjectLabel />
          <SettingsScopeProvider search={{}} onChange={() => {}} deviceOnly>
            <GeneralSettingsPanel />
          </SettingsScopeProvider>
        </div>
      </AppSidebarLayout>
    </AppAtomRegistryProvider>,
    { router: "/settings/general" },
  );
  const live = screen.getByRole("switch", { name: "Screen-share privacy mode" });
  const paths = screen.getByRole("switch", { name: "Mask local paths & repo URLs" });
  const pill = screen.getByRole("button", { name: /Privacy on/ });
  await expect.element(paths).toBeDisabled();
  await expect.element(pill).not.toBeInTheDocument();
  await screen.getByRole("textbox", { name: "Terminal" }).click();
  await userEvent.keyboard("{F8}");
  await expect.element(live).toBeChecked();
  await expect.element(pill).toBeVisible();
  await expect.element(screen.getByText("F8")).toBeVisible();
  await expect
    .element(screen.getByText(getPrivacyMasker().project("Private workspace", "test-id")))
    .toBeVisible();
  await expect.element(screen.getByText("Private workspace")).not.toBeInTheDocument();
  const frame = document.createElement("iframe");
  screen.container.append(frame);
  frame.dispatchEvent(new KeyboardEvent("keydown", { key: "F8", code: "F8", bubbles: true }));
  frame.remove();
  expect(getPrivacyMasker().enabled).toBe(true);
  await paths.click();
  await expect.element(paths).not.toBeChecked();
  await screen.getByRole("button", { name: "Reset screen-share privacy mode to default" }).click();
  await expect.element(paths).toBeDisabled();
  await expect.element(paths).not.toBeChecked();
  await act(() => dispatchMenuAction("privacy.toggle"));
  await screen
    .getByRole("button", { name: "Reset local path and repo URL masking to default" })
    .click();
  await expect.element(paths).toBeChecked();
  await expect.element(live).toBeChecked();
  await pill.click();
  await expect.element(live).not.toBeChecked();
  await expect.element(screen.getByText("Private workspace")).toBeVisible();
});

it("opens General at the privacy toggle and exits with one tap on a narrow screen", async () => {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, privacyModeEnabled: true });
  await page.viewport(390, 844);
  await using screen = await render(
    <AppSidebarLayout showSidebar={false}>
      <PrivacyModeBannerPill keybindings={[]} />
    </AppSidebarLayout>,
  );
  await screen.getByRole("button", { name: "Screen-share privacy settings" }).click();
  expect(screen.router?.state.location.href).toBe("/settings/general#privacy-mode");
  const pill = screen.getByRole("button", { name: /Privacy on/ });
  await pill.click();
  await expect.element(pill).not.toBeInTheDocument();
});
