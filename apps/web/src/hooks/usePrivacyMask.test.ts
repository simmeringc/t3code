import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { afterEach, expect, it } from "vite-plus/test";
import { getPrivacyMasker } from "./usePrivacyMask";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
} from "./useSettings";

afterEach(__resetClientSettingsPersistenceForTests);

it("masks before hydration and reads the current preferences at notification dispatch", () => {
  __resetClientSettingsPersistenceForTests();
  const title = "Private thread";
  const root = "/workspace/confidential";
  const pending = getPrivacyMasker();
  expect(pending.thread(title, "id")).not.toBe(title);
  expect(pending.path(root)).not.toBe(root);

  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    privacyModeEnabled: true,
    privacyModeMaskPaths: false,
  });
  expect(getPrivacyMasker().thread(title, "id")).toBe(pending.thread(title, "id"));
  expect(getPrivacyMasker().path(root)).toBe(root);
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  expect(getPrivacyMasker().thread(title, "id")).toBe(title);
});
