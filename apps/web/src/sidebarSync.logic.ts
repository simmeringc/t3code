import type { ClientSettings, ClientSettingsPatch } from "@t3tools/contracts/settings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SidebarProfile } from "@t3tools/contracts/settings";

/** Later than the last known edit even when this computer's clock runs behind. */
export function nextSidebarStamp(previous: number): number {
  return Math.max(Date.now(), previous + 1);
}

/** Dates local edits to synced sidebar settings. A patch that carries its own date is a received copy. */
export function stampSidebarEdit(
  patch: ClientSettingsPatch,
  current: ClientSettings,
): ClientSettingsPatch {
  const editsProfiles =
    patch.sidebarProfiles !== undefined && patch.sidebarProfilesUpdatedAt === undefined;
  const editsOrder =
    (patch.sidebarManualProjectOrder !== undefined ||
      patch.sidebarProjectSortOrder !== undefined) &&
    patch.sidebarProjectOrderUpdatedAt === undefined;
  if (!editsProfiles && !editsOrder) return patch;
  return {
    ...patch,
    ...(editsProfiles
      ? { sidebarProfilesUpdatedAt: nextSidebarStamp(current.sidebarProfilesUpdatedAt) }
      : {}),
    ...(editsOrder
      ? { sidebarProjectOrderUpdatedAt: nextSidebarStamp(current.sidebarProjectOrderUpdatedAt) }
      : {}),
  };
}

export interface SidebarReplica<T> {
  readonly environmentId: EnvironmentId;
  readonly writable: boolean;
  readonly saved: T | null;
}

/**
 * Newest copy wins. `adopt` is a copy newer than this client's; `outdated` are the environments
 * this client may write that hold an older copy than the newest one.
 */
export function planSidebarSync<T extends { readonly updatedAt: number }>(
  local: T,
  replicas: readonly SidebarReplica<T>[],
): { readonly newest: T; readonly adopt: T | null; readonly outdated: readonly EnvironmentId[] } {
  let newest = local;
  for (const { saved } of replicas) {
    if (saved && saved.updatedAt > newest.updatedAt) newest = saved;
  }
  return {
    newest,
    adopt: newest === local ? null : newest,
    outdated:
      newest.updatedAt === 0
        ? []
        : replicas
            .filter(({ writable, saved }) => writable && (saved?.updatedAt ?? 0) < newest.updatedAt)
            .map(({ environmentId }) => environmentId),
  };
}

/**
 * Before the first synced edit each environment holds only its own part of the profiles. Joins
 * them by id; the first list given, this computer's own, decides name, color and order.
 */
export function joinUnsyncedProfiles(
  lists: readonly (readonly SidebarProfile[])[],
): readonly SidebarProfile[] {
  const joined = new Map<string, SidebarProfile>();
  for (const profile of lists.flat()) {
    const existing = joined.get(profile.id);
    joined.set(profile.id, {
      ...(existing ?? profile),
      projectKeys: [...new Set([...(existing?.projectKeys ?? []), ...profile.projectKeys])],
    });
  }
  return [...joined.values()];
}
