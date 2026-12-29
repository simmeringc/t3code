import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ServerSettings,
  ServerSettingsPatch,
  SidebarProfile,
  SyncedSidebarProfiles,
  SyncedSidebarProjectOrder,
} from "@t3tools/contracts/settings";
import { type ClientSettingsPatch, DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { getEffectiveManualProjectOrder } from "./components/sidebar/boringProjectOrder";
import { environmentCatalog } from "./connection/catalog";
import {
  getClientSettings,
  isClientSettingsHydrated,
  subscribeClientSettings,
  subscribeClientSettingsHydration,
  updateClientSettings,
} from "./hooks/useSettings";
import { appAtomRegistry } from "./rpc/atomRegistry";
import {
  joinUnsyncedProfiles,
  nextSidebarStamp,
  planSidebarSync,
  type SidebarReplica,
} from "./sidebarSync.logic";
import { primaryEnvironmentIdAtom } from "./state/primaryEnvironment";
import { serverEnvironment } from "./state/server";
import { environmentSession, sessionHasScope } from "./state/session";

interface SidebarSyncEnvironment {
  readonly environmentId: EnvironmentId;
  readonly generation: number;
  readonly writable: boolean;
  readonly settings: ServerSettings;
}

export const sidebarSyncEnvironmentsAtom = Atom.make((get) => {
  const ids = [...get(environmentCatalog.catalogValueAtom).entries.keys()];
  const primaryId = get(primaryEnvironmentIdAtom);
  const environments = ids.flatMap((environmentId): SidebarSyncEnvironment[] => {
    const generation = Option.match(
      AsyncResult.value(get(environmentCatalog.stateAtom(environmentId))),
      {
        onNone: () => null,
        onSome: (connection) => (connection.phase === "connected" ? connection.generation : null),
      },
    );
    const settings = get(serverEnvironment.settingsValueAtom(environmentId));
    if (generation === null || settings === null) return [];
    const writable = sessionHasScope(
      get(environmentSession.sessionStateAtom(environmentId)),
      AuthSettingsWriteScope,
    );
    return [{ environmentId, generation, writable, settings }];
  });
  return {
    environments: environments.toSorted(
      (a, b) => Number(b.environmentId === primaryId) - Number(a.environmentId === primaryId),
    ),
    // Starting from a partial view would drop what the missing computers hold.
    canStart:
      ids.length > 0 &&
      environments.length === ids.length &&
      environments.every(({ writable }) => writable),
  };
}).pipe(Atom.withLabel("web-sidebar-sync-environments"));

/** The profiles to show: the synced list, or every computer's own list until the first sync. */
export function readSidebarProfiles(): readonly SidebarProfile[] {
  const { sidebarProfiles, sidebarProfilesUpdatedAt } = getClientSettings();
  if (sidebarProfilesUpdatedAt > 0) return sidebarProfiles;
  const { environments } = appAtomRegistry.get(sidebarSyncEnvironmentsAtom);
  const saved = environments.flatMap(({ settings }) =>
    settings.sidebarProfiles ? [settings.sidebarProfiles] : [],
  );
  return saved.length === 0 ? sidebarProfiles : joinUnsyncedProfiles([...saved, sidebarProfiles]);
}

// A server that predates these settings accepts the write but never reports the copy back.
const attemptedWrites = new Map<string, string>();

function syncCopies<T extends { readonly updatedAt: number }>(input: {
  readonly name: string;
  readonly environments: readonly SidebarSyncEnvironment[];
  readonly local: T;
  readonly saved: (settings: ServerSettings) => T | null;
  readonly toClientPatch: (copy: T) => ClientSettingsPatch;
  readonly toServerPatch: (copy: T) => ServerSettingsPatch;
}): void {
  const replicas = input.environments.map(
    ({ environmentId, writable, settings }): SidebarReplica<T> => ({
      environmentId,
      writable,
      saved: input.saved(settings),
    }),
  );
  const { newest, adopt, outdated } = planSidebarSync(input.local, replicas);
  for (const environmentId of outdated) {
    const generation = input.environments.find(
      (environment) => environment.environmentId === environmentId,
    )?.generation;
    const key = `${input.name}:${environmentId}`;
    const attempt = `${generation}:${newest.updatedAt}`;
    if (attemptedWrites.get(key) === attempt) continue;
    attemptedWrites.set(key, attempt);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      { environmentId, input: { patch: input.toServerPatch(newest) } },
      { reportFailure: false },
    ).then((result) => {
      if (result._tag === "Failure" && attemptedWrites.get(key) === attempt) {
        attemptedWrites.delete(key);
      }
    });
  }
  // Last: this notifies settings listeners, which run the sync again.
  if (adopt) void updateClientSettings(input.toClientPatch(adopt));
}

/** Gives the first copy a date so it can spread. Returns null while there is nothing to start from. */
function firstSyncPatch(
  environments: readonly SidebarSyncEnvironment[],
): ClientSettingsPatch | null {
  const client = getClientSettings();
  const profiles = readSidebarProfiles();
  const startProfiles =
    client.sidebarProfilesUpdatedAt === 0 &&
    profiles.length > 0 &&
    environments.every(({ settings }) => settings.syncedSidebarProfiles === null);
  const projectKeys = getEffectiveManualProjectOrder();
  const startOrder =
    client.sidebarProjectOrderUpdatedAt === 0 &&
    (projectKeys.length > 0 ||
      client.sidebarProjectSortOrder !== DEFAULT_CLIENT_SETTINGS.sidebarProjectSortOrder) &&
    environments.every(({ settings }) => settings.syncedSidebarProjectOrder === null);
  if (!startProfiles && !startOrder) return null;
  return {
    ...(startProfiles
      ? { sidebarProfiles: profiles, sidebarProfilesUpdatedAt: nextSidebarStamp(0) }
      : {}),
    ...(startOrder
      ? {
          sidebarManualProjectOrder: projectKeys,
          sidebarProjectOrderUpdatedAt: nextSidebarStamp(0),
        }
      : {}),
  };
}

function syncSidebar(): void {
  if (!isClientSettingsHydrated()) return;
  const { environments, canStart } = appAtomRegistry.get(sidebarSyncEnvironmentsAtom);
  const first = canStart ? firstSyncPatch(environments) : null;
  if (first) {
    void updateClientSettings(first);
    return;
  }
  const client = getClientSettings();
  syncCopies<SyncedSidebarProfiles>({
    name: "profiles",
    environments,
    local: { updatedAt: client.sidebarProfilesUpdatedAt, profiles: client.sidebarProfiles },
    saved: (settings) => settings.syncedSidebarProfiles,
    toClientPatch: ({ updatedAt, profiles }) => ({
      sidebarProfiles: profiles,
      sidebarProfilesUpdatedAt: updatedAt,
    }),
    toServerPatch: (copy) => ({ syncedSidebarProfiles: copy, sidebarProfiles: copy.profiles }),
  });
  syncCopies<SyncedSidebarProjectOrder>({
    name: "project-order",
    environments,
    local: {
      updatedAt: client.sidebarProjectOrderUpdatedAt,
      sortOrder: client.sidebarProjectSortOrder,
      projectKeys: getEffectiveManualProjectOrder(),
    },
    saved: (settings) => settings.syncedSidebarProjectOrder,
    toClientPatch: ({ updatedAt, sortOrder, projectKeys }) => ({
      sidebarProjectSortOrder: sortOrder,
      sidebarManualProjectOrder: projectKeys,
      sidebarProjectOrderUpdatedAt: updatedAt,
    }),
    toServerPatch: (copy) => ({ syncedSidebarProjectOrder: copy }),
  });
}

/**
 * Keeps sidebar profiles and project order the same on every connected computer. A computer this
 * client may only read still supplies its newer edits; the client that can write both spreads them.
 */
export function startSidebarSync(): () => void {
  const unsubscribes = [
    appAtomRegistry.subscribe(sidebarSyncEnvironmentsAtom, syncSidebar),
    subscribeClientSettings(syncSidebar),
    subscribeClientSettingsHydration(syncSidebar),
  ];
  syncSidebar();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
