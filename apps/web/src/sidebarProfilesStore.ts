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

export function reorderSidebarProfileList(
  profiles: readonly SidebarProfile[],
  draggedId: string,
  targetId: string,
  edge: "before" | "after",
): readonly SidebarProfile[] {
  if (draggedId === targetId) return profiles;
  const from = profiles.findIndex((profile) => profile.id === draggedId);
  const target = profiles.findIndex((profile) => profile.id === targetId);
  const dragged = profiles[from];
  if (!dragged || target < 0) return profiles;
  const to = target + (edge === "after" ? 1 : 0) - (from < target ? 1 : 0);
  if (from === to) return profiles;
  const next = [...profiles];
  next.splice(from, 1);
  next.splice(to, 0, dragged);
  return next;
}

export function reorderSidebarProfiles(
  draggedId: string,
  targetId: string,
  edge: "before" | "after",
): void {
  const profiles = getClientSettings().sidebarProfiles;
  const next = reorderSidebarProfileList(profiles, draggedId, targetId, edge);
  if (next !== profiles) void updateClientSettings({ sidebarProfiles: [...next] });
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

export function resolveUniqueOwningProfile(input: {
  readonly profiles: readonly SidebarProfile[];
  readonly projectGroups: readonly Pick<
    SidebarProjectSnapshot,
    "projectKey" | "memberProjectRefs"
  >[];
  readonly thread: Pick<EnvironmentThreadShell, "environmentId" | "projectId"> | undefined;
}): SidebarProfile | null {
  if (!input.thread || input.profiles.length === 0) return null;
  const { environmentId, projectId } = input.thread;
  const group = input.projectGroups.find((candidate) =>
    candidate.memberProjectRefs.some(
      (ref) => ref.environmentId === environmentId && ref.projectId === projectId,
    ),
  );
  if (!group) return null;
  let match: SidebarProfile | null = null;
  for (const profile of input.profiles) {
    if (!profile.projectKeys.includes(group.projectKey)) continue;
    if (match !== null) return null;
    match = profile;
  }
  return match;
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

type BadgeKind = "attention" | "failed" | "done" | "waiting" | "working";
interface BadgeEntry {
  readonly kind: BadgeKind;
  readonly priority: number;
}
const badgeEntryByLabel = new Map<string, BadgeEntry>([
  [msg("Pending Approval"), { kind: "attention", priority: 9 }],
  [msg("Needs you"), { kind: "attention", priority: 8 }],
  [msg("Awaiting Input"), { kind: "attention", priority: 8 }],
  [msg("Guest Request"), { kind: "attention", priority: 7 }],
  [msg("Failed"), { kind: "failed", priority: 6 }],
  [msg("Plan Ready"), { kind: "done", priority: 5 }],
  [msg("Completed"), { kind: "done", priority: 4 }],
  [msg("Waiting"), { kind: "waiting", priority: 3 }],
  [msg("Working"), { kind: "working", priority: 2 }],
  [msg("Connecting"), { kind: "working", priority: 1 }],
]);
const CONNECTING_LABEL = msg("Connecting");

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
  function add(id: string | null, entry: BadgeEntry, pill: ThreadStatusPill) {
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
    tally[entry.kind]++;
    if (entry.priority > tally.priority) {
      tally.priority = entry.priority;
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
    // Host connectionPhase "connecting" emits a non-pulsing muted pill; skip it like offline/reconnecting.
    if (pill.label === CONNECTING_LABEL && !pill.pulse) continue;
    const entry = badgeEntryByLabel.get(pill.label);
    if (!entry) continue;
    add(null, entry, pill);
    const ids = profilesByProject.get(`${thread.environmentId}:${thread.projectId}`);
    if (ids) {
      for (const id of ids) add(id, entry, pill);
    }
  }
  return new Map([...tallies].map(([id, { priority: _priority, ...badge }]) => [id, badge]));
}
