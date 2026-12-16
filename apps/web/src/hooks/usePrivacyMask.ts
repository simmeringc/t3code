import { useAtomValue } from "@effect/atom-react";
import { projectKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { createPrivacyMasker } from "@t3tools/shared/privacyMask";
import { Atom } from "effect/reactivity";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentProjects } from "../state/projects";
import { environmentThreadShells } from "../state/threads";
import {
  getClientSettings,
  isClientSettingsHydrated,
  subscribeClientSettings,
  subscribeClientSettingsHydration,
  useClientSettings,
  useClientSettingsHydrated,
} from "./useSettings";

// Share one collision index across rows and notifications. Use projectKey / threadKey
// as stable IDs so identical IDs from separate environments remain distinct.
function makeMaskAtom(enabled: boolean, maskPaths: boolean) {
  return Atom.make((get) =>
    createPrivacyMasker(
      { enabled, maskPaths },
      enabled
        ? {
            knownProjectIds: get(environmentProjects.projectRefsAtom).map(projectKey),
            knownThreadIds: get(environmentThreadShells.threadRefsAtom).map(threadKey),
          }
        : undefined,
    ),
  );
}

const masked = makeMaskAtom(true, true);
const labelsOnly = makeMaskAtom(true, false);
const disabled = makeMaskAtom(false, true);
const disabledWithoutPaths = makeMaskAtom(false, false);

function privacyAtom(ready: boolean, enabled: boolean, maskPaths: boolean) {
  if (!ready) return masked;
  if (enabled) return maskPaths ? masked : labelsOnly;
  return maskPaths ? disabled : disabledWithoutPaths;
}

export function getPrivacyMasker() {
  const { privacyModeEnabled, privacyModeMaskPaths } = getClientSettings();
  return appAtomRegistry.get(
    privacyAtom(isClientSettingsHydrated(), privacyModeEnabled, privacyModeMaskPaths),
  );
}

export function subscribePrivacyMask(listener: () => void): () => void {
  const unsubSettings = subscribeClientSettings(listener);
  const unsubHydration = subscribeClientSettingsHydration(listener);
  const unsubProjects = appAtomRegistry.subscribe(environmentProjects.projectRefsAtom, listener);
  const unsubThreads = appAtomRegistry.subscribe(environmentThreadShells.threadRefsAtom, listener);
  return () => {
    unsubSettings();
    unsubHydration();
    unsubProjects();
    unsubThreads();
  };
}

export function usePrivacyMask() {
  const ready = useClientSettingsHydrated();
  const enabled = useClientSettings((settings) => settings.privacyModeEnabled);
  const maskPaths = useClientSettings((settings) => settings.privacyModeMaskPaths);
  return useAtomValue(privacyAtom(ready, enabled, maskPaths));
}
