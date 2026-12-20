import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import type { ClientSettings, SidebarProfile } from "@t3tools/contracts";
import { msg, mSource } from "gt-react";
import { create } from "zustand";

import { resolveThreadStatusPill, type ThreadStatusPill } from "./components/Sidebar.logic";
import { getClientSettings, updateClientSettings, useClientSettings } from "./hooks/useSettings";
import { randomUUID } from "./lib/utils";
import { PROJECT_ICON_COLORS } from "./projectIconColors";
import type { SidebarProjectSnapshot } from "./sidebarProjectGrouping";

const ACTIVE_PROFILE_KEY = "t3code:sidebar-active-profile:v1";
const profileColors = PROJECT_ICON_COLORS.map(({ value }) => value).filter(
  (color) => color !== "gray",
);

function readActiveProfileId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(ACTIVE_PROFILE_KEY);
    const id: unknown = raw && JSON.parse(raw);
    return typeof id === "string" && id.trim() ? id : null;
  } catch {
    return null;
  }
}

interface SidebarActiveProfileState {
  readonly activeProfileId: string | null;
  readonly setActiveProfileId: (id: string | null) => void;
}

export const useSidebarActiveProfileStore = create<SidebarActiveProfileState>((set) => ({
  activeProfileId: readActiveProfileId(),
  setActiveProfileId: (id) => {
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(ACTIVE_PROFILE_KEY, JSON.stringify(id));
      } catch {
        // Selection remains usable in memory when storage is unavailable.
      }
    }
    set({ activeProfileId: id });
  },
}));

export function setActiveSidebarProfileId(id: string | null): void {
  useSidebarActiveProfileStore.getState().setActiveProfileId(id);
}

function activeProfile(settings: ClientSettings, id: string | null): SidebarProfile | null {
  if (!settings.sidebarProfilesEnabled || id === null) return null;
  return settings.sidebarProfiles.find((profile) => profile.id === id) ?? null;
}

export function getActiveSidebarProfile(): SidebarProfile | null {
  return activeProfile(
    getClientSettings(),
    useSidebarActiveProfileStore.getState().activeProfileId,
  );
}

export function useSidebarProfilesEnabled() {
  return useClientSettings((settings) => settings.sidebarProfilesEnabled);
}

export function useSidebarProfiles() {
  return useClientSettings((settings) => settings.sidebarProfiles);
}

export function useActiveSidebarProfile(): SidebarProfile | null {
  const id = useSidebarActiveProfileStore((state) => state.activeProfileId);
  return useClientSettings((settings) => activeProfile(settings, id));
}

export function useActiveSidebarProfileId(): string | null {
  return useActiveSidebarProfile()?.id ?? null;
}

function normalizeProjectKeys(keys: readonly string[]): string[] {
  return [...new Set(keys.map((key) => key.trim()).filter(Boolean))];
}

export function createSidebarProfile(projectKeys: readonly string[]): SidebarProfile {
  const profiles = getClientSettings().sidebarProfiles;
  const names = new Set(profiles.map((profile) => profile.name));
  let n = 0;
  let name: string;
  do {
    n++;
    name = mSource(msg`Profile ${{ n }}`);
  } while (names.has(name));
  const profile: SidebarProfile = {
    id: randomUUID(),
    name,
    color: profileColors[profiles.length % profileColors.length] ?? "blue",
    projectKeys: normalizeProjectKeys(projectKeys),
  };
  void updateClientSettings({ sidebarProfiles: [...profiles, profile] });
  setActiveSidebarProfileId(profile.id);
  return profile;
}

export function updateSidebarProfile(
  id: string,
  patch: Partial<Pick<SidebarProfile, "name" | "color" | "projectKeys">>,
): void {
  const profiles = getClientSettings().sidebarProfiles;
  const current = profiles.find((profile) => profile.id === id);
  if (!current) return;
  const name = patch.name?.trim() || current.name;
  const color = patch.color ?? current.color;
  const projectKeys = patch.projectKeys
    ? normalizeProjectKeys(patch.projectKeys)
    : current.projectKeys;
  if (
    name === current.name &&
    color === current.color &&
    projectKeys.length === current.projectKeys.length &&
    projectKeys.every((key, index) => key === current.projectKeys[index])
  )
    return;
  const next = profiles.map((profile) =>
    profile === current ? { id, name, color, projectKeys } : profile,
  );
  void updateClientSettings({ sidebarProfiles: next });
}

export function deleteSidebarProfile(id: string): void {
  const profiles = getClientSettings().sidebarProfiles;
  const next = profiles.filter((profile) => profile.id !== id);
  if (next.length === profiles.length) return;
  void updateClientSettings({ sidebarProfiles: next });
  if (useSidebarActiveProfileStore.getState().activeProfileId === id) {
    setActiveSidebarProfileId(null);
  }
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function profileInitial(name: string): string {
  return segmenter.segment(name.trim()).containing(0)?.segment.toLocaleUpperCase() ?? "?";
}

export function cycleSidebarProfile(
  profiles: readonly SidebarProfile[],
  activeProfileId: string | null,
  direction: 1 | -1,
): SidebarProfile | null {
  const index = profiles.findIndex((profile) => profile.id === activeProfileId);
  // The extra slot after the last profile is All projects (also index -1).
  const count = profiles.length + 1;
  return profiles[(index + direction + count) % count] ?? null;
}

export interface ProfileBadge {
  readonly dotClass: string;
  readonly pulse: boolean;
  readonly attention: number;
  readonly failed: number;
  readonly done: number;
  readonly waiting: number;
  readonly working: number;
}

const rank = { attention: 5, failed: 4, done: 3, waiting: 2, working: 1 };
type BadgeKind = keyof typeof rank;
const kindByLabel = new Map<string, BadgeKind>([
  [msg("Pending Approval"), "attention"],
  [msg("Needs you"), "attention"],
  [msg("Awaiting Input"), "attention"],
  [msg("Guest Request"), "attention"],
  [msg("Failed"), "failed"],
  [msg("Plan Ready"), "done"],
  [msg("Completed"), "done"],
  [msg("Waiting"), "waiting"],
  [msg("Working"), "working"],
  [msg("Connecting"), "working"],
]);

export function resolveProfileBadges(input: {
  readonly profiles: readonly SidebarProfile[];
  readonly projectGroups: readonly Pick<
    SidebarProjectSnapshot,
    "projectKey" | "memberProjectRefs"
  >[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly isListed: (thread: EnvironmentThreadShell) => boolean;
  readonly lastVisitedAt: (thread: EnvironmentThreadShell) => string | null | undefined;
  readonly now?: string;
}): ReadonlyMap<string | null, ProfileBadge> {
  const profilesByGroup = new Map<string, Set<string>>();
  for (const profile of input.profiles) {
    for (const key of profile.projectKeys) {
      const ids = profilesByGroup.get(key) ?? new Set<string>();
      ids.add(profile.id);
      profilesByGroup.set(key, ids);
    }
  }
  const profilesByProject = new Map<string, Set<string>>();
  for (const group of input.projectGroups) {
    const ids = profilesByGroup.get(group.projectKey);
    if (!ids) continue;
    for (const ref of group.memberProjectRefs) {
      profilesByProject.set(`${ref.environmentId}:${ref.projectId}`, ids);
    }
  }

  const tallies = new Map<
    string | null,
    Record<BadgeKind, number> & {
      priority: number;
      dotClass: string;
      pulse: boolean;
    }
  >();
  function add(id: string | null, kind: BadgeKind, pill: ThreadStatusPill) {
    let tally = tallies.get(id);
    if (!tally) {
      tally = {
        priority: 0,
        dotClass: "",
        pulse: false,
        attention: 0,
        failed: 0,
        done: 0,
        waiting: 0,
        working: 0,
      };
      tallies.set(id, tally);
    }
    tally[kind]++;
    if (rank[kind] > tally.priority) {
      tally.priority = rank[kind];
      tally.dotClass = pill.dotClass;
      tally.pulse = pill.pulse;
    }
  }

  const now = input.now ?? new Date().toISOString();
  for (const thread of input.threads) {
    if (thread.archivedAt !== null || !input.isListed(thread) || effectiveSnoozed(thread, { now }))
      continue;
    const pill = resolveThreadStatusPill({
      thread: { ...thread, lastVisitedAt: input.lastVisitedAt(thread) },
    });
    if (!pill) continue;
    const kind = kindByLabel.get(pill.label);
    if (!kind) continue;
    add(null, kind, pill);
    const ids = profilesByProject.get(`${thread.environmentId}:${thread.projectId}`);
    if (ids) {
      for (const id of ids) add(id, kind, pill);
    }
  }
  return new Map([...tallies].map(([id, { priority: _priority, ...badge }]) => [id, badge]));
}
