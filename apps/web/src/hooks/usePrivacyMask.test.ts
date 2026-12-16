import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { togglePrivacyMode } from "../components/privacyShortcuts";
import { getPrivacyMasker, subscribePrivacyMask } from "./usePrivacyMask";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
  ensureClientSettingsHydrated,
  getClientSettings,
} from "./useSettings";

const getClientSettingsMock = vi.fn<() => Promise<ClientSettings | null>>();
const setClientSettingsMock = vi.fn<(settings: ClientSettings) => Promise<void>>();

beforeEach(() => {
  getClientSettingsMock.mockReset().mockResolvedValue(null);
  setClientSettingsMock.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("window", {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    desktopBridge: {
      getClientSettings: getClientSettingsMock,
      setClientSettings: setClientSettingsMock,
    },
  });
  __resetClientSettingsPersistenceForTests();
});

afterEach(() => {
  __resetClientSettingsPersistenceForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("masks before hydration and reads the current preferences at notification dispatch", () => {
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

it("notifies non-React subscribers when hydration settles with or without persisted settings", async () => {
  for (const persisted of [null, { ...DEFAULT_CLIENT_SETTINGS, privacyModeEnabled: false }]) {
    __resetClientSettingsPersistenceForTests();
    let resolveRead!: (value: ClientSettings | null) => void;
    getClientSettingsMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRead = resolve;
      }),
    );
    const observed: boolean[] = [];
    const unsubscribe = subscribePrivacyMask(() => {
      observed.push(getPrivacyMasker().enabled);
    });
    try {
      expect(getPrivacyMasker().enabled).toBe(true);
      resolveRead(persisted);
      await ensureClientSettingsHydrated();
      expect(observed.at(-1)).toBe(false);
      expect(getPrivacyMasker().enabled).toBe(false);
    } finally {
      unsubscribe();
    }
  }
});

it("serializes concurrent pre-hydration privacy toggles without dropping the second toggle", async () => {
  let resolveRead!: (value: ClientSettings | null) => void;
  getClientSettingsMock.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveRead = resolve;
    }),
  );
  const first = togglePrivacyMode();
  const second = togglePrivacyMode();
  resolveRead({ ...DEFAULT_CLIENT_SETTINGS, privacyModeEnabled: false });
  await Promise.all([first, second]);
  expect(setClientSettingsMock).toHaveBeenCalledTimes(2);
  expect(setClientSettingsMock.mock.calls[0]?.[0].privacyModeEnabled).toBe(true);
  expect(setClientSettingsMock.mock.calls[1]?.[0].privacyModeEnabled).toBe(false);
  expect(getClientSettings().privacyModeEnabled).toBe(false);
});
