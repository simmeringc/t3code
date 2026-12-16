import {
  getClientSettings,
  isClientSettingsHydrated,
  persistClientSettingsUpdate,
  updateClientSettings,
} from "../hooks/useSettings";
import { registerCommands, registerMenuAction } from "../shortcuts/dispatcher";

export async function togglePrivacyMode() {
  if (isClientSettingsHydrated()) {
    await updateClientSettings({ privacyModeEnabled: !getClientSettings().privacyModeEnabled });
    return;
  }
  try {
    await persistClientSettingsUpdate((current) => ({
      ...current,
      privacyModeEnabled: !current.privacyModeEnabled,
    }));
  } catch {
    return;
  }
}

// Rendered HTML can synthesize a keydown for an allowed command sharing this chord.
// Trusted desktop Preview shortcuts arrive separately as menu actions.
export function canTogglePrivacyFromKey(event: KeyboardEvent) {
  return event.isTrusted && event.key !== "Escape";
}

export function registerPrivacyShellCommands() {
  const stopKeys = registerCommands(
    {
      "privacy.toggle": (event) => {
        if (!canTogglePrivacyFromKey(event)) return false;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) void togglePrivacyMode();
      },
    },
    { capture: true },
  );
  const stopMenu = registerMenuAction("privacy.toggle", togglePrivacyMode);
  return () => {
    stopKeys();
    stopMenu();
  };
}
