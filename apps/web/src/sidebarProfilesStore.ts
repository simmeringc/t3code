import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import type { SidebarProfile } from "@t3tools/contracts/settings";
import * as Equal from "effect/Equal";
import { msg, mSource } from "gt-react";
import { useSyncExternalStore } from "react";
import { create } from "zustand";

import { resolveThreadStatusPill, type ThreadStatusPill } from "./components/Sidebar.logic";
import {
  getClientSettings,
  subscribeClientSettings,
  updateClientSettings,
  useClientSettings,
} from "./hooks/useSettings";
import { randomUUID } from "./lib/utils";
import { PROJECT_ICON_COLORS } from "./projectIconColors";
import { subscribeAtomChanges } from "./rpc/atomRegistry";
import type { SidebarProjectSnapshot } from "./sidebarProjectGrouping";
import { readSidebarProfiles, sidebarSyncEnvironmentsAtom } from "./sidebarSync";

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

export interface SidebarProfileSubFilter {
  readonly profileId: string;
  readonly projectKeys: readonly string[];
}

interface SidebarActiveProfileState {
  readonly activeProfileId: string | null;
  readonly profileSubFilter: SidebarProfileSubFilter | null;
  readonly setActiveProfileId: (id: string | null) => void;
  readonly setProfileSubFilter: (subFilter: SidebarProfileSubFilter | null) => void;
}

export const useSidebarActiveProfileStore = create<SidebarActiveProfileState>((set) => ({
  activeProfileId: readActiveProfileId(),
  profileSubFilter: null,
  setActiveProfileId: (id) => {
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(ACTIVE_PROFILE_KEY, JSON.stringify(id));
      } catch {
        // Selection remains usable in memory when storage is unavailable.
      }
    }
    set({ activeProfileId: id, profileSubFilter: null });
  },
  setProfileSubFilter: (profileSubFilter) => set({ profileSubFilter }),
}));

export function setSidebarProfileSubFilter(subFilter: SidebarProfileSubFilter | null): void {
  useSidebarActiveProfileStore.getState().setProfileSubFilter(subFilter);
}

const MAX_PROFILE_HISTORY_ENTRIES = 200;
const historyProfileByEntryKey = new Map<string, string | null>();
const lastViewedProfileByThreadKey = new Map<string, string | null>();
let lastArrivalThreadKey: string | null = null;

export interface PendingProfileTraverse {
  readonly entryKey: string;
  readonly fromPathname: string | null;
  readonly targetPathname: string | null;
}

export interface PendingDraftProfileRestore {
  readonly fromDraftId: string | null;
}

interface SidebarProfileNavigationState {
  readonly pendingTraverse: PendingProfileTraverse | null;
  readonly pendingThreadRestoreKey: string | null;
  readonly pendingDraftRestore: PendingDraftProfileRestore | null;
  readonly setPendingTraverse: (traverse: PendingProfileTraverse | null) => void;
  readonly setPendingThreadRestoreKey: (threadKey: string | null) => void;
  readonly setPendingDraftRestore: (restore: PendingDraftProfileRestore | null) => void;
  readonly clearPendingTraverse: () => void;
  readonly clearPendingThreadRestore: (threadKey?: string) => void;
  readonly clearPendingDraftRestore: () => void;
  readonly clearPending: () => void;
}

export const useSidebarProfileNavigationStore = create<SidebarProfileNavigationState>((set) => ({
  pendingTraverse: null,
  pendingThreadRestoreKey: null,
  pendingDraftRestore: null,
  setPendingTraverse: (traverse) =>
    set({
      pendingTraverse: traverse,
      pendingThreadRestoreKey: null,
      pendingDraftRestore: null,
    }),
  setPendingThreadRestoreKey: (threadKey) =>
    set({
      pendingThreadRestoreKey: threadKey,
      pendingTraverse: null,
      pendingDraftRestore: null,
    }),
  setPendingDraftRestore: (restore) =>
    set({
      pendingDraftRestore: restore,
      pendingTraverse: null,
      pendingThreadRestoreKey: null,
    }),
  clearPendingTraverse: () =>
    set((state) => (state.pendingTraverse === null ? state : { pendingTraverse: null })),
  clearPendingThreadRestore: (threadKey) =>
    set((state) => {
      if (state.pendingThreadRestoreKey === null) return state;
      if (threadKey !== undefined && state.pendingThreadRestoreKey !== threadKey) return state;
      return { pendingThreadRestoreKey: null };
    }),
  clearPendingDraftRestore: () =>
    set((state) => (state.pendingDraftRestore === null ? state : { pendingDraftRestore: null })),
  clearPending: () =>
    set({
      pendingTraverse: null,
      pendingThreadRestoreKey: null,
      pendingDraftRestore: null,
    }),
}));

function setBoundedMapEntry<V>(map: Map<string, V>, key: string, value: V): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > MAX_PROFILE_HISTORY_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function normalizePathname(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
}

export function historyEntryPathname(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const rawPath = parsed.hash.startsWith("#/")
      ? (parsed.hash.slice(1).split(/[?#]/)[0] ?? "/")
      : parsed.pathname;
    return normalizePathname(rawPath);
  } catch {
    return null;
  }
}

export function isTraverseWaitingForRoute(
  pendingTraverse: PendingProfileTraverse | null,
  routePathname: string | null | undefined,
): boolean {
  if (!pendingTraverse || !routePathname) return false;
  return (
    pendingTraverse.fromPathname !== null &&
    pendingTraverse.targetPathname !== null &&
    pendingTraverse.fromPathname !== pendingTraverse.targetPathname &&
    normalizePathname(routePathname) === pendingTraverse.fromPathname
  );
}

interface BrowserNavigationEntryLike {
  readonly key?: string | null;
  readonly url?: string | null;
}

interface BrowserNavigationLike {
  readonly currentEntry?: BrowserNavigationEntryLike | null;
  addEventListener: (
    type: "currententrychange",
    listener: (event: {
      readonly navigationType?: string | null;
      readonly from?: BrowserNavigationEntryLike | null;
    }) => void,
  ) => void;
  removeEventListener: (
    type: "currententrychange",
    listener: (event: {
      readonly navigationType?: string | null;
      readonly from?: BrowserNavigationEntryLike | null;
    }) => void,
  ) => void;
}

function browserNavigation(): BrowserNavigationLike | null {
  if (typeof window === "undefined") return null;
  const nav = (window as unknown as { navigation?: BrowserNavigationLike }).navigation;
  return nav && typeof nav.addEventListener === "function" ? nav : null;
}

export function currentHistoryEntryKey(): string | null {
  const key = browserNavigation()?.currentEntry?.key;
  return typeof key === "string" && key.length > 0 ? key : null;
}

export function subscribeHistoryTraverseProfileRestore(): () => void {
  const nav = browserNavigation();
  if (!nav) return () => {};
  const onEntryChange = (event: {
    readonly navigationType?: string | null;
    readonly from?: BrowserNavigationEntryLike | null;
  }) => {
    if (event.navigationType !== "traverse") {
      useSidebarProfileNavigationStore.getState().clearPendingTraverse();
      return;
    }
    const entryKey = currentHistoryEntryKey();
    if (!entryKey) return;
    useSidebarProfileNavigationStore.getState().setPendingTraverse({
      entryKey,
      fromPathname: historyEntryPathname(event.from?.url),
      targetPathname: historyEntryPathname(nav.currentEntry?.url),
    });
  };
  nav.addEventListener("currententrychange", onEntryChange);
  return () => nav.removeEventListener("currententrychange", onEntryChange);
}

export function recordHistoryEntryProfile(
  entryKey: string | null,
  profileId: string | null,
  options?: { readonly overwrite?: boolean },
): void {
  if (!entryKey) return;
  if (!options?.overwrite && historyProfileByEntryKey.has(entryKey)) return;
  setBoundedMapEntry(historyProfileByEntryKey, entryKey, profileId);
}

export function readHistoryEntryProfile(entryKey: string | null): string | null | undefined {
  if (!entryKey) return undefined;
  return historyProfileByEntryKey.get(entryKey);
}

export function recordThreadLastViewedProfile(threadKey: string, profileId: string | null): void {
  if (!threadKey) return;
  lastArrivalThreadKey = threadKey;
  setBoundedMapEntry(lastViewedProfileByThreadKey, threadKey, profileId);
}

export function recordThreadArrivalProfile(
  threadKey: string | null,
  profileId: string | null,
): void {
  if (!threadKey) {
    lastArrivalThreadKey = null;
    return;
  }
  if (lastArrivalThreadKey === threadKey) return;
  lastArrivalThreadKey = threadKey;
  setBoundedMapEntry(lastViewedProfileByThreadKey, threadKey, profileId);
}

export function readThreadLastViewedProfile(threadKey: string): string | null | undefined {
  return lastViewedProfileByThreadKey.get(threadKey);
}

export function requestThreadProfileRestore(threadKey: string): void {
  if (!threadKey) return;
  useSidebarProfileNavigationStore.getState().setPendingThreadRestoreKey(threadKey);
}

export function getPendingThreadProfileRestoreKey(): string | null {
  return useSidebarProfileNavigationStore.getState().pendingThreadRestoreKey;
}

export function clearPendingThreadProfileRestore(threadKey?: string): void {
  useSidebarProfileNavigationStore.getState().clearPendingThreadRestore(threadKey);
}

export function requestDraftProfileRestore(fromDraftId: string | null = null): void {
  useSidebarProfileNavigationStore.getState().setPendingDraftRestore({ fromDraftId });
}

export function clearPendingDraftProfileRestore(): void {
  useSidebarProfileNavigationStore.getState().clearPendingDraftRestore();
}

export function clearPendingProfileNavigation(): void {
  useSidebarProfileNavigationStore.getState().clearPending();
}

export function __resetSidebarProfileNavigationForTests(): void {
  historyProfileByEntryKey.clear();
  lastViewedProfileByThreadKey.clear();
  lastArrivalThreadKey = null;
  useSidebarProfileNavigationStore.getState().clearPending();
}

export function setActiveSidebarProfileId(id: string | null): void {
  useSidebarProfileNavigationStore.getState().clearPending();
  useSidebarActiveProfileStore.getState().setActiveProfileId(id);
}

const EMPTY_PROFILES: readonly SidebarProfile[] = [];
let cachedProfiles: readonly SidebarProfile[] = EMPTY_PROFILES;

export function getSidebarProfiles(): readonly SidebarProfile[] {
  const next = readSidebarProfiles();
  if (!Equal.equals(cachedProfiles, next)) cachedProfiles = next;
  return cachedProfiles;
}

function subscribeSidebarProfiles(listener: () => void): () => void {
  const unsubscribeClient = subscribeClientSettings(listener);
  const unsubscribeServers = subscribeAtomChanges(sidebarSyncEnvironmentsAtom, listener);
  return () => {
    unsubscribeClient();
    unsubscribeServers();
  };
}

const getDefaultSidebarProfiles = (): readonly SidebarProfile[] => EMPTY_PROFILES;

export function getActiveSidebarProfile(): SidebarProfile | null {
  const id = useSidebarActiveProfileStore.getState().activeProfileId;
  if (id === null || !getClientSettings().sidebarProfilesEnabled) return null;
  return getSidebarProfiles().find((profile) => profile.id === id) ?? null;
}

export function useSidebarProfilesEnabled() {
  return useClientSettings((settings) => settings.sidebarProfilesEnabled);
}

export function useSidebarProfiles(): readonly SidebarProfile[] {
  return useSyncExternalStore(
    subscribeSidebarProfiles,
    getSidebarProfiles,
    getDefaultSidebarProfiles,
  );
}

export function useActiveSidebarProfile(): SidebarProfile | null {
  const enabled = useSidebarProfilesEnabled();
  const profiles = useSidebarProfiles();
  const id = useSidebarActiveProfileStore((state) => state.activeProfileId);
  if (!enabled || id === null) return null;
  return profiles.find((profile) => profile.id === id) ?? null;
}

export function useActiveSidebarProfileId(): string | null {
  return useActiveSidebarProfile()?.id ?? null;
}

function normalizeProjectKeys(keys: readonly string[]): string[] {
  return [...new Set(keys.map((key) => key.trim()).filter(Boolean))];
}

function saveSidebarProfiles(sidebarProfiles: readonly SidebarProfile[]): void {
  void updateClientSettings({ sidebarProfiles });
}

export function createSidebarProfile(projectKeys: readonly string[]): SidebarProfile {
  const profiles = getSidebarProfiles();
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
  saveSidebarProfiles([...profiles, profile]);
  setActiveSidebarProfileId(profile.id);
  return profile;
}

export function updateSidebarProfile(
  id: string,
  patch: Partial<Pick<SidebarProfile, "name" | "color" | "projectKeys">>,
): void {
  const profiles = getSidebarProfiles();
  const current = profiles.find((profile) => profile.id === id);
  if (!current) return;
  const next: SidebarProfile = {
    id,
    name: patch.name?.trim() || current.name,
    color: patch.color ?? current.color,
    projectKeys: patch.projectKeys ? normalizeProjectKeys(patch.projectKeys) : current.projectKeys,
  };
  if (Equal.equals(current, next)) return;
  saveSidebarProfiles(profiles.map((profile) => (profile === current ? next : profile)));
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
  const profiles = getSidebarProfiles();
  const next = reorderSidebarProfileList(profiles, draggedId, targetId, edge);
  if (next !== profiles) saveSidebarProfiles(next);
}

export function deleteSidebarProfile(id: string): void {
  const profiles = getSidebarProfiles();
  const next = profiles.filter((profile) => profile.id !== id);
  if (next.length === profiles.length) return;
  saveSidebarProfiles(next);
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

type ProfileProjectGroupRef = Pick<SidebarProjectSnapshot, "projectKey" | "memberProjectRefs"> & {
  readonly archived?: boolean;
};

export function resolveUniqueOwningProfile(input: {
  readonly profiles: readonly SidebarProfile[];
  readonly projectGroups: readonly ProfileProjectGroupRef[];
  readonly thread: Pick<EnvironmentThreadShell, "environmentId" | "projectId"> | undefined;
}): SidebarProfile | null {
  if (!input.thread || input.profiles.length === 0) return null;
  const { environmentId, projectId } = input.thread;
  const group = input.projectGroups.find(
    (candidate) =>
      !candidate.archived &&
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

export function profileContainsThread(input: {
  readonly profile: SidebarProfile | null;
  readonly projectGroups: readonly ProfileProjectGroupRef[];
  readonly thread: Pick<EnvironmentThreadShell, "environmentId" | "projectId"> | undefined;
}): boolean {
  if (input.profile === null || !input.thread) return true;
  const { environmentId, projectId } = input.thread;
  const group = input.projectGroups.find(
    (candidate) =>
      !candidate.archived &&
      candidate.memberProjectRefs.some(
        (ref) => ref.environmentId === environmentId && ref.projectId === projectId,
      ),
  );
  return group !== undefined && input.profile.projectKeys.includes(group.projectKey);
}

export type NavigationProfileDecision =
  | { readonly kind: "keep" }
  | {
      readonly kind: "switch";
      readonly profile: SidebarProfile | null;
      readonly source: "traverse" | "recent" | "reveal";
    };

export function resolveProfileForNavigation(input: {
  readonly enabled: boolean;
  readonly profiles: readonly SidebarProfile[];
  readonly activeProfile: SidebarProfile | null;
  readonly projectGroups: readonly ProfileProjectGroupRef[];
  readonly thread: Pick<EnvironmentThreadShell, "environmentId" | "projectId"> | undefined;
  readonly routeThreadKey: string | null;
  readonly routeDraftId?: string | null;
  readonly routePathname?: string | null;
  readonly currentEntryKey?: string | null;
  readonly pendingTraverse: PendingProfileTraverse | null;
  readonly pendingThreadRestoreKey: string | null;
  readonly pendingDraftRestore?: PendingDraftProfileRestore | null;
  readonly revealWidensScope: boolean;
}): NavigationProfileDecision {
  if (!input.enabled) return { kind: "keep" };
  if (isTraverseWaitingForRoute(input.pendingTraverse, input.routePathname)) {
    return { kind: "keep" };
  }

  const resolveValidProfile = (
    profileId: string | null,
  ):
    | { readonly valid: true; readonly profile: SidebarProfile | null }
    | { readonly valid: false } => {
    if (profileId === null) return { valid: true, profile: null };
    const profile = input.profiles.find((candidate) => candidate.id === profileId);
    if (!profile) return { valid: false };
    if (
      !profileContainsThread({
        profile,
        projectGroups: input.projectGroups,
        thread: input.thread,
      })
    ) {
      return { valid: false };
    }
    return { valid: true, profile };
  };

  const decideSwitch = (
    profile: SidebarProfile | null,
    source: "traverse" | "recent" | "reveal",
  ): NavigationProfileDecision =>
    input.activeProfile === null && profile === null
      ? { kind: "keep" }
      : { kind: "switch", profile, source };

  if (input.pendingTraverse !== null) {
    const entryMatches =
      input.currentEntryKey === undefined ||
      input.currentEntryKey === null ||
      input.currentEntryKey === input.pendingTraverse.entryKey;
    const pathnameMatches =
      input.pendingTraverse.targetPathname === null ||
      input.routePathname === undefined ||
      input.routePathname === null ||
      normalizePathname(input.routePathname) === input.pendingTraverse.targetPathname;
    if (entryMatches && pathnameMatches) {
      const recorded = readHistoryEntryProfile(input.pendingTraverse.entryKey);
      if (recorded !== undefined) {
        const resolved = resolveValidProfile(recorded);
        if (resolved.valid) {
          return decideSwitch(resolved.profile, "traverse");
        }
        return decideSwitch(
          resolveUniqueOwningProfile({
            profiles: input.profiles,
            projectGroups: input.projectGroups,
            thread: input.thread,
          }),
          "traverse",
        );
      }
    }
  }

  if (
    input.pendingThreadRestoreKey !== null &&
    input.pendingThreadRestoreKey === input.routeThreadKey
  ) {
    const recorded = readThreadLastViewedProfile(input.pendingThreadRestoreKey);
    if (recorded !== undefined) {
      const resolved = resolveValidProfile(recorded);
      if (resolved.valid) {
        return decideSwitch(resolved.profile, "recent");
      }
    }
    return decideSwitch(
      resolveUniqueOwningProfile({
        profiles: input.profiles,
        projectGroups: input.projectGroups,
        thread: input.thread,
      }),
      "recent",
    );
  }

  const pendingDraftRestore = input.pendingDraftRestore ?? null;
  if (
    pendingDraftRestore !== null &&
    input.routeDraftId != null &&
    input.routeDraftId !== pendingDraftRestore.fromDraftId &&
    input.thread !== undefined
  ) {
    const unique = resolveUniqueOwningProfile({
      profiles: input.profiles,
      projectGroups: input.projectGroups,
      thread: input.thread,
    });
    if (unique !== null) {
      return decideSwitch(unique, "recent");
    }
    if (input.revealWidensScope) {
      return decideSwitch(null, "recent");
    }
    return { kind: "keep" };
  }

  if (input.revealWidensScope) {
    if (input.activeProfile === null) {
      return { kind: "keep" };
    }
    return decideSwitch(
      resolveUniqueOwningProfile({
        profiles: input.profiles,
        projectGroups: input.projectGroups,
        thread: input.thread,
      }),
      "reveal",
    );
  }

  return { kind: "keep" };
}

export function resolveProfileIdForUndo(input: {
  readonly enabled: boolean;
  readonly profiles: readonly SidebarProfile[];
  readonly activeProfileId: string | null;
  readonly recordedProfileId: string | null;
  readonly projectGroups: readonly ProfileProjectGroupRef[];
  readonly thread?: Pick<EnvironmentThreadShell, "environmentId" | "projectId"> | undefined;
}): { readonly switchTo: string | null } | null {
  if (!input.enabled) return null;
  let targetId: string | null = null;
  if (input.recordedProfileId !== null) {
    const saved = input.profiles.find((profile) => profile.id === input.recordedProfileId) ?? null;
    if (
      saved !== null &&
      (!input.thread ||
        profileContainsThread({
          profile: saved,
          projectGroups: input.projectGroups,
          thread: input.thread,
        }))
    ) {
      targetId = saved.id;
    } else if (input.thread) {
      targetId =
        resolveUniqueOwningProfile({
          profiles: input.profiles,
          projectGroups: input.projectGroups,
          thread: input.thread,
        })?.id ?? null;
    }
  }
  return targetId === input.activeProfileId ? null : { switchTo: targetId };
}

export function clearPendingSidebarRouteReveal(reveal: { pendingKey: string | null }): void {
  reveal.pendingKey = null;
}

export function filterVisibleSidebarProfiles(input: {
  readonly profiles: readonly SidebarProfile[];
  readonly scopeGroups: readonly Pick<SidebarProjectSnapshot, "projectKey">[];
  readonly activeProfileId: string | null;
  readonly editingProfileId?: string | null;
}): readonly SidebarProfile[] {
  if (input.profiles.length === 0) return input.profiles;
  const availableKeys = new Set(input.scopeGroups.map((group) => group.projectKey));
  return input.profiles.filter((profile) => {
    if (profile.id === input.activeProfileId || profile.id === input.editingProfileId) {
      return true;
    }
    if (profile.projectKeys.length === 0) return true;
    return profile.projectKeys.some((key) => availableKeys.has(key));
  });
}

export function filterThreadsForActiveProfileScope<
  T extends Pick<EnvironmentThreadShell, "environmentId" | "projectId">,
>(input: {
  readonly threads: readonly T[];
  readonly activeProfile: SidebarProfile | null;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
}): readonly T[] {
  if (input.activeProfile === null) return input.threads;
  if (input.activeProfile.projectKeys.length === 0) return [];
  if (input.scopedProjectKeys === null) return input.threads;
  return input.threads.filter((thread) =>
    input.scopedProjectKeys!.has(`${thread.environmentId}:${thread.projectId}`),
  );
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
  [mSource(msg("Pending Approval")), { kind: "attention", priority: 9 }],
  [mSource(msg("Needs you")), { kind: "attention", priority: 8 }],
  [mSource(msg("Awaiting Input")), { kind: "attention", priority: 8 }],
  [mSource(msg("Guest Request")), { kind: "attention", priority: 7 }],
  [mSource(msg("Failed")), { kind: "failed", priority: 6 }],
  [
    mSource(msg({ context: "thread status: usage limited" })`Limited`),
    { kind: "failed", priority: 6 },
  ],
  [mSource(msg("Working")), { kind: "working", priority: 5 }],
  [
    mSource(msg({ context: "thread status: working on a goal" })`Goal`),
    { kind: "working", priority: 5 },
  ],
  [mSource(msg("Setting up")), { kind: "working", priority: 4 }],
  [mSource(msg("Connecting")), { kind: "working", priority: 4 }],
  [mSource(msg("Waiting")), { kind: "waiting", priority: 3 }],
  [mSource(msg("Plan Ready")), { kind: "done", priority: 2 }],
  [mSource(msg("Completed")), { kind: "done", priority: 1 }],
]);
const CONNECTING_LABEL = mSource(msg("Connecting"));

export function resolveProfileBadges(input: {
  readonly profiles: readonly SidebarProfile[];
  readonly projectGroups: readonly Pick<
    SidebarProjectSnapshot,
    "projectKey" | "memberProjectRefs"
  >[];
  readonly threads: readonly EnvironmentThreadShell[];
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
    if (
      thread.archivedAt !== null ||
      thread.settledOverride === "settled" ||
      effectiveSnoozed(thread, { now })
    ) {
      continue;
    }
    const pill = resolveThreadStatusPill({
      thread: { ...thread, lastVisitedAt: input.lastVisitedAt(thread) },
    });
    if (!pill) continue;
    const pillLabel = mSource(pill.label);
    // Host connectionPhase "connecting" emits a non-pulsing muted pill; skip it like offline/reconnecting.
    if (pillLabel === CONNECTING_LABEL && !pill.pulse) continue;
    const entry = badgeEntryByLabel.get(pillLabel);
    if (!entry) continue;
    add(null, entry, pill);
    const ids = profilesByProject.get(`${thread.environmentId}:${thread.projectId}`);
    if (ids) {
      for (const id of ids) add(id, entry, pill);
    }
  }
  return new Map([...tallies].map(([id, { priority: _priority, ...badge }]) => [id, badge]));
}
