import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type SidebarProfile,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg, mSource } from "gt-react";
import { useSyncExternalStore } from "react";
import { create } from "zustand";

import { resolveThreadStatusPill, type ThreadStatusPill } from "./components/Sidebar.logic";
import { environmentCatalog } from "./connection/catalog";
import {
  getClientSettings,
  isClientSettingsHydrated,
  subscribeClientSettings,
  subscribeClientSettingsHydration,
  updateClientSettings,
  useClientSettings,
} from "./hooks/useSettings";
import { randomUUID } from "./lib/utils";
import { PROJECT_ICON_COLORS } from "./projectIconColors";
import { appAtomRegistry, subscribeAtomChanges } from "./rpc/atomRegistry";
import type { SidebarProjectSnapshot } from "./sidebarProjectGrouping";
import { localEnvironmentIdAtom, primaryEnvironmentIdAtom } from "./state/primaryEnvironment";
import { environmentServerConfigsAtom, serverEnvironment } from "./state/server";
import { environmentSession, sessionHasScope } from "./state/session";

const ACTIVE_PROFILE_KEY = "t3code:sidebar-active-profile:v1";
const PROFILE_ORDER_KEY = "t3code:sidebar-profile-order:v1";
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
  __resetSidebarProfileSyncForTests();
}

export function setActiveSidebarProfileId(id: string | null): void {
  useSidebarProfileNavigationStore.getState().clearPending();
  useSidebarActiveProfileStore.getState().setActiveProfileId(id);
}

export interface EnvironmentSidebarProfilesSource {
  readonly environmentId: EnvironmentId;
  readonly isPrimary: boolean;
  readonly writable: boolean;
  /** Null means the server has not yet migrated from clientSettings. */
  readonly serverProfiles: readonly SidebarProfile[] | null;
}

export interface MergedSidebarProfilesResult {
  readonly profiles: readonly SidebarProfile[];
  readonly ownerEnvironmentIdsByProfileId: ReadonlyMap<string, readonly EnvironmentId[]>;
}

export interface OptimisticSidebarProfilesEntry {
  readonly latestToken: number;
  readonly pendingCount: number;
  readonly settledAwaitingEcho: boolean;
  readonly baseAtSettle: readonly SidebarProfile[] | null;
  readonly next: readonly SidebarProfile[];
}

interface SidebarProfileSyncState {
  readonly optimisticByEnv: ReadonlyMap<EnvironmentId, OptimisticSidebarProfilesEntry>;
  readonly displayOrderIds: readonly string[];
  readonly enqueueOptimistic: (
    environmentId: EnvironmentId,
    token: number,
    next: readonly SidebarProfile[],
  ) => void;
  readonly settleOptimistic: (
    environmentId: EnvironmentId,
    token: number,
    succeeded: boolean,
    serverProfilesAtSettle: readonly SidebarProfile[] | null,
  ) => void;
  readonly setDisplayOrderIds: (ids: readonly string[]) => void;
  readonly reset: () => void;
}

let nextOptimisticWriteToken = 0;
const envWriteQueues = new Map<EnvironmentId, Promise<void>>();

function readDisplayOrderIds(): readonly string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(PROFILE_ORDER_KEY);
    const parsed: unknown = raw && JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every((item) => typeof item === "string") ? parsed : [];
  } catch {
    return [];
  }
}

const useSidebarProfileSyncStore = create<SidebarProfileSyncState>((set) => ({
  optimisticByEnv: new Map(),
  displayOrderIds: readDisplayOrderIds(),
  enqueueOptimistic: (environmentId, token, nextProfiles) =>
    set((state) => {
      const current = state.optimisticByEnv.get(environmentId);
      const next = new Map(state.optimisticByEnv);
      next.set(environmentId, {
        latestToken: token,
        pendingCount: (current?.pendingCount ?? 0) + 1,
        settledAwaitingEcho: false,
        baseAtSettle: null,
        next: nextProfiles,
      });
      return { optimisticByEnv: next };
    }),
  settleOptimistic: (environmentId, token, succeeded, serverProfilesAtSettle) =>
    set((state) => {
      const current = state.optimisticByEnv.get(environmentId);
      if (!current) return state;
      const pendingCount = Math.max(0, current.pendingCount - 1);
      const next = new Map(state.optimisticByEnv);
      if (pendingCount > 0) {
        // Newer writes are still queued/in-flight; keep the latest optimistic state intact.
        next.set(environmentId, { ...current, pendingCount });
        return { optimisticByEnv: next };
      }
      if (!succeeded && current.latestToken === token) {
        // The last queued write failed; roll back to authoritative server state.
        next.delete(environmentId);
        return { optimisticByEnv: next };
      }
      if (succeeded && current.latestToken === token) {
        if (
          serverProfilesAtSettle !== null &&
          sameSidebarProfileList(serverProfilesAtSettle, current.next)
        ) {
          next.delete(environmentId);
          return { optimisticByEnv: next };
        }
        // Bridge only until the next server config stream snapshot supersedes `baseAtSettle`.
        next.set(environmentId, {
          ...current,
          pendingCount: 0,
          settledAwaitingEcho: true,
          baseAtSettle: serverProfilesAtSettle,
        });
        return { optimisticByEnv: next };
      }
      return state;
    }),
  setDisplayOrderIds: (ids) => {
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(PROFILE_ORDER_KEY, JSON.stringify(ids));
      } catch {
        // Ordering remains usable in memory when storage is unavailable.
      }
    }
    set({ displayOrderIds: ids });
  },
  reset: () => set({ optimisticByEnv: new Map(), displayOrderIds: [] }),
}));

export function __resetSidebarProfileSyncForTests(): void {
  attemptedSidebarProfileMigrationGenerations.clear();
  envWriteQueues.clear();
  nextOptimisticWriteToken = 0;
  useSidebarProfileSyncStore.getState().reset();
}

const EMPTY_ENV_SOURCES: readonly EnvironmentSidebarProfilesSource[] = [];
const EMPTY_PROFILES: readonly SidebarProfile[] = [];

const serverSidebarProfilesSourcesAtom = Atom.make(
  (get): readonly EnvironmentSidebarProfilesSource[] => {
    const configs = get(environmentServerConfigsAtom);
    if (configs.size === 0) return EMPTY_ENV_SOURCES;
    const primaryId = get(primaryEnvironmentIdAtom);
    const sources: EnvironmentSidebarProfilesSource[] = [];
    for (const [environmentId, config] of configs) {
      sources.push({
        environmentId,
        isPrimary: environmentId === primaryId,
        writable: sessionHasScope(
          get(environmentSession.sessionStateAtom(environmentId)),
          AuthSettingsWriteScope,
        ),
        serverProfiles: config.settings.sidebarProfiles,
      });
    }
    return sources;
  },
).pipe(Atom.withLabel("web-sidebar-profiles-sources"));

function effectiveEnvironmentProfiles(
  source: EnvironmentSidebarProfilesSource,
  clientProfiles: readonly SidebarProfile[],
  optimisticByEnv?: ReadonlyMap<EnvironmentId, OptimisticSidebarProfilesEntry>,
): readonly SidebarProfile[] {
  const optimistic = optimisticByEnv?.get(source.environmentId);
  if (optimistic) {
    if (optimistic.pendingCount > 0) {
      return optimistic.next;
    }
    if (optimistic.settledAwaitingEcho && source.serverProfiles === optimistic.baseAtSettle) {
      return optimistic.next;
    }
  }
  if (source.serverProfiles !== null) return source.serverProfiles;
  return source.isPrimary ? clientProfiles : EMPTY_PROFILES;
}

function sameSidebarProfile(a: SidebarProfile, b: SidebarProfile): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.color === b.color &&
    a.projectKeys.length === b.projectKeys.length &&
    a.projectKeys.every((key, index) => key === b.projectKeys[index])
  );
}

function sameSidebarProfileList(
  a: readonly SidebarProfile[],
  b: readonly SidebarProfile[],
): boolean {
  return (
    a.length === b.length && a.every((profile, index) => sameSidebarProfile(profile, b[index]!))
  );
}

export function mergeMultiEnvironmentSidebarProfiles(input: {
  readonly environments: readonly EnvironmentSidebarProfilesSource[];
  readonly clientProfiles: readonly SidebarProfile[];
  readonly optimisticByEnv?: ReadonlyMap<EnvironmentId, OptimisticSidebarProfilesEntry> | undefined;
  readonly displayOrderIds?: readonly string[] | undefined;
}): MergedSidebarProfilesResult {
  if (input.environments.length === 0) {
    return {
      profiles: input.clientProfiles,
      ownerEnvironmentIdsByProfileId: new Map(),
    };
  }
  const orderedEnvs = [
    ...input.environments.filter((env) => env.isPrimary),
    ...input.environments.filter((env) => !env.isPrimary),
  ];
  const mergedById = new Map<
    string,
    {
      id: string;
      name: string;
      color: SidebarProfile["color"];
      projectKeys: string[];
      projectKeySet: Set<string>;
      owners: EnvironmentId[];
    }
  >();

  for (const env of orderedEnvs) {
    const list = effectiveEnvironmentProfiles(env, input.clientProfiles, input.optimisticByEnv);
    for (const profile of list) {
      const existing = mergedById.get(profile.id);
      if (!existing) {
        const projectKeys = normalizeProjectKeys(profile.projectKeys);
        mergedById.set(profile.id, {
          id: profile.id,
          name: profile.name,
          color: profile.color,
          projectKeys,
          projectKeySet: new Set(projectKeys),
          owners: [env.environmentId],
        });
      } else {
        for (const rawKey of profile.projectKeys) {
          const key = rawKey.trim();
          if (key && !existing.projectKeySet.has(key)) {
            existing.projectKeySet.add(key);
            existing.projectKeys.push(key);
          }
        }
        if (!existing.owners.includes(env.environmentId)) {
          existing.owners.push(env.environmentId);
        }
      }
    }
  }

  let entries = [...mergedById.values()];
  if (input.displayOrderIds && input.displayOrderIds.length > 0 && entries.length > 1) {
    const rank = new Map(input.displayOrderIds.map((id, index) => [id, index]));
    entries = entries
      .map((entry, originalIndex) => ({
        entry,
        originalIndex,
        rank: rank.get(entry.id) ?? Number.MAX_SAFE_INTEGER,
      }))
      .toSorted((a, b) => a.rank - b.rank || a.originalIndex - b.originalIndex)
      .map(({ entry }) => entry);
  }

  const profiles: SidebarProfile[] = entries.map(({ id, name, color, projectKeys }) => ({
    id,
    name,
    color,
    projectKeys,
  }));
  const ownerEnvironmentIdsByProfileId = new Map<string, readonly EnvironmentId[]>(
    entries.map((entry) => [entry.id, entry.owners]),
  );
  return { profiles, ownerEnvironmentIdsByProfileId };
}

let cachedMergedProfiles: readonly SidebarProfile[] = EMPTY_PROFILES;

function computeMergedSidebarProfilesResult(): MergedSidebarProfilesResult {
  const environments = appAtomRegistry.get(serverSidebarProfilesSourcesAtom);
  const clientProfiles = getClientSettings().sidebarProfiles;
  const syncState = useSidebarProfileSyncStore.getState();
  return mergeMultiEnvironmentSidebarProfiles({
    environments,
    clientProfiles,
    optimisticByEnv: syncState.optimisticByEnv,
    displayOrderIds: syncState.displayOrderIds,
  });
}

export function getSidebarProfiles(): readonly SidebarProfile[] {
  const next = computeMergedSidebarProfilesResult().profiles;
  if (sameSidebarProfileList(cachedMergedProfiles, next)) {
    return cachedMergedProfiles;
  }
  cachedMergedProfiles = next;
  return next;
}

function subscribeMergedSidebarProfiles(listener: () => void): () => void {
  const unsubClient = subscribeClientSettings(listener);
  const unsubServer = subscribeAtomChanges(serverSidebarProfilesSourcesAtom, listener);
  const unsubSync = useSidebarProfileSyncStore.subscribe(listener);
  return () => {
    unsubClient();
    unsubServer();
    unsubSync();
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
    subscribeMergedSidebarProfiles,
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

function isEnvironmentProfileWritable(env: EnvironmentSidebarProfilesSource): boolean {
  // Never initialize an unmigrated remote server's profile array before its own client migrates.
  return env.writable && (env.isPrimary || env.serverProfiles !== null);
}

export function canEditSidebarProfile(profileId: string): boolean {
  const environments = appAtomRegistry.get(serverSidebarProfilesSourcesAtom);
  if (environments.length === 0) return true;
  const merged = computeMergedSidebarProfilesResult();
  const owners = merged.ownerEnvironmentIdsByProfileId.get(profileId) ?? [];
  if (owners.length === 0) return false;
  const envById = new Map(environments.map((env) => [env.environmentId, env]));
  return owners.some((envId) => {
    const env = envById.get(envId);
    return env !== undefined && isEnvironmentProfileWritable(env);
  });
}

export function useCanEditSidebarProfile(profileId: string): boolean {
  // Re-evaluate whenever merged profiles or server environment sources/scopes change.
  useSidebarProfiles();
  return canEditSidebarProfile(profileId);
}

export interface SidebarProfileMutationOptions {
  readonly projectKeyEnvironments?: ReadonlyMap<string, ReadonlySet<EnvironmentId>>;
}

export interface DeferredEmptyProfileCleanup {
  readonly environmentId: EnvironmentId;
  readonly profileId: string;
  readonly mirrorToClientSettings: boolean;
}

export interface SidebarProfileMutationPlan {
  readonly envPatches: ReadonlyMap<EnvironmentId, readonly SidebarProfile[]>;
  readonly clientProfiles?: readonly SidebarProfile[];
  readonly displayOrderIds?: readonly string[];
  readonly cleanupEmptyDraftAfterSuccess?: DeferredEmptyProfileCleanup;
}

export function planCreateSidebarProfile(input: {
  readonly profile: SidebarProfile;
  readonly environments: readonly EnvironmentSidebarProfilesSource[];
  readonly clientProfiles: readonly SidebarProfile[];
  readonly optimisticByEnv?: ReadonlyMap<EnvironmentId, OptimisticSidebarProfilesEntry> | undefined;
  readonly projectKeyEnvironments?: ReadonlyMap<string, ReadonlySet<EnvironmentId>> | undefined;
}): SidebarProfileMutationPlan {
  if (input.environments.length === 0) {
    return {
      envPatches: new Map(),
      clientProfiles: [...input.clientProfiles, input.profile],
    };
  }
  const envPatches = new Map<EnvironmentId, readonly SidebarProfile[]>();
  const primary =
    input.environments.find((env) => env.isPrimary && isEnvironmentProfileWritable(env)) ?? null;
  const writableById = new Map(
    input.environments
      .filter((env) => isEnvironmentProfileWritable(env))
      .map((env) => [env.environmentId, env]),
  );

  const keysByWritableEnv = new Map<EnvironmentId, string[]>();
  const readOnlyOwnedKeys: string[] = [];
  const unmappedKeys: string[] = [];
  for (const key of input.profile.projectKeys) {
    const owners = input.projectKeyEnvironments?.get(key);
    if (owners && owners.size > 0) {
      let assigned = false;
      for (const envId of owners) {
        if (!writableById.has(envId)) continue;
        const list = keysByWritableEnv.get(envId) ?? [];
        list.push(key);
        keysByWritableEnv.set(envId, list);
        assigned = true;
      }
      if (!assigned) readOnlyOwnedKeys.push(key);
    } else {
      unmappedKeys.push(key);
    }
  }

  for (const [envId, keys] of keysByWritableEnv) {
    const env = writableById.get(envId)!;
    const current = effectiveEnvironmentProfiles(env, input.clientProfiles, input.optimisticByEnv);
    envPatches.set(envId, [...current, { ...input.profile, projectKeys: keys }]);
  }

  const primaryNeedsEntry =
    primary !== null &&
    (input.profile.projectKeys.length === 0 ||
      readOnlyOwnedKeys.length > 0 ||
      unmappedKeys.length > 0 ||
      keysByWritableEnv.size === 0);
  if (primary && primaryNeedsEntry) {
    const current = effectiveEnvironmentProfiles(
      primary,
      input.clientProfiles,
      input.optimisticByEnv,
    );
    const existingKeys = keysByWritableEnv.get(primary.environmentId) ?? [];
    const primaryKeys = normalizeProjectKeys([
      ...existingKeys,
      ...readOnlyOwnedKeys,
      ...unmappedKeys,
    ]);
    envPatches.set(primary.environmentId, [
      ...current,
      { ...input.profile, projectKeys: primaryKeys },
    ]);
  } else if (primary === null && envPatches.size === 0) {
    // Hosted clients have no primary; seed a new empty draft onto the first writable migrated remote so its editor opens.
    const fallbackWritable =
      input.environments.find((env) => isEnvironmentProfileWritable(env)) ?? null;
    if (fallbackWritable) {
      const current = effectiveEnvironmentProfiles(
        fallbackWritable,
        input.clientProfiles,
        input.optimisticByEnv,
      );
      envPatches.set(fallbackWritable.environmentId, [
        ...current,
        { ...input.profile, projectKeys: normalizeProjectKeys(unmappedKeys) },
      ]);
    }
  }

  const nextPrimary = primary ? envPatches.get(primary.environmentId) : undefined;
  return {
    envPatches,
    ...(nextPrimary ? { clientProfiles: nextPrimary } : {}),
  };
}

export function planUpdateSidebarProfile(input: {
  readonly id: string;
  readonly patch: Partial<Pick<SidebarProfile, "name" | "color" | "projectKeys">>;
  readonly environments: readonly EnvironmentSidebarProfilesSource[];
  readonly clientProfiles: readonly SidebarProfile[];
  readonly optimisticByEnv?: ReadonlyMap<EnvironmentId, OptimisticSidebarProfilesEntry> | undefined;
  readonly displayOrderIds?: readonly string[] | undefined;
  readonly projectKeyEnvironments?: ReadonlyMap<string, ReadonlySet<EnvironmentId>> | undefined;
}): SidebarProfileMutationPlan | null {
  const merged = mergeMultiEnvironmentSidebarProfiles({
    environments: input.environments,
    clientProfiles: input.clientProfiles,
    optimisticByEnv: input.optimisticByEnv,
    displayOrderIds: input.displayOrderIds,
  });
  const current = merged.profiles.find((profile) => profile.id === input.id);
  if (!current) return null;

  const name = input.patch.name?.trim() || current.name;
  const color = input.patch.color ?? current.color;
  const projectKeys = input.patch.projectKeys
    ? normalizeProjectKeys(input.patch.projectKeys)
    : current.projectKeys;
  if (
    name === current.name &&
    color === current.color &&
    projectKeys.length === current.projectKeys.length &&
    projectKeys.every((key, index) => key === current.projectKeys[index])
  ) {
    return null;
  }

  if (input.environments.length === 0) {
    const nextClientProfiles = input.clientProfiles.map((profile) =>
      profile.id === input.id ? { id: input.id, name, color, projectKeys } : profile,
    );
    return { envPatches: new Map(), clientProfiles: nextClientProfiles };
  }

  const currentKeySet = new Set(current.projectKeys);
  const nextKeySet = new Set(projectKeys);
  const addedKeys = projectKeys.filter((key) => !currentKeySet.has(key));
  const removedKeySet = new Set(current.projectKeys.filter((key) => !nextKeySet.has(key)));

  const ownerIds = new Set(merged.ownerEnvironmentIdsByProfileId.get(input.id) ?? []);
  const writableById = new Map(
    input.environments
      .filter((env) => isEnvironmentProfileWritable(env))
      .map((env) => [env.environmentId, env]),
  );
  const primary =
    input.environments.find((env) => env.isPrimary && isEnvironmentProfileWritable(env)) ?? null;

  const addedByEnv = new Map<EnvironmentId, string[]>();
  const readOnlyOwnedAdded: string[] = [];
  const unmappedAdded: string[] = [];
  for (const key of addedKeys) {
    const keyEnvs = input.projectKeyEnvironments?.get(key);
    if (keyEnvs && keyEnvs.size > 0) {
      let assigned = false;
      for (const envId of keyEnvs) {
        if (!writableById.has(envId)) continue;
        const list = addedByEnv.get(envId) ?? [];
        list.push(key);
        addedByEnv.set(envId, list);
        assigned = true;
      }
      if (!assigned) readOnlyOwnedAdded.push(key);
    } else {
      unmappedAdded.push(key);
    }
  }

  // Known read-only keys must never be sent to an unrelated remote host; retain locally on primary only.
  if (readOnlyOwnedAdded.length > 0 && primary) {
    const list = addedByEnv.get(primary.environmentId) ?? [];
    list.push(...readOnlyOwnedAdded);
    addedByEnv.set(primary.environmentId, list);
  }

  const targetEnvIds = new Set<EnvironmentId>();
  for (const envId of ownerIds) {
    if (writableById.has(envId)) targetEnvIds.add(envId);
  }
  for (const envId of addedByEnv.keys()) {
    targetEnvIds.add(envId);
  }
  if (targetEnvIds.size === 0 && primary && unmappedAdded.length > 0) {
    targetEnvIds.add(primary.environmentId);
  }

  const remoteAcceptedAllAdded =
    addedKeys.length > 0 &&
    readOnlyOwnedAdded.length === 0 &&
    unmappedAdded.length === 0 &&
    primary !== null &&
    !addedByEnv.has(primary.environmentId) &&
    [...addedByEnv.keys()].some((envId) => envId !== primary.environmentId);

  const envPatches = new Map<EnvironmentId, readonly SidebarProfile[]>();
  let cleanupEmptyDraftAfterSuccess: DeferredEmptyProfileCleanup | undefined;
  for (const envId of targetEnvIds) {
    const env = writableById.get(envId)!;
    const currentList = effectiveEnvironmentProfiles(
      env,
      input.clientProfiles,
      input.optimisticByEnv,
    );
    const existing = currentList.find((profile) => profile.id === input.id);
    const envAdded = [
      ...(addedByEnv.get(envId) ?? []),
      ...(env.isPrimary || targetEnvIds.size === 1 ? unmappedAdded : []),
    ];

    if (existing) {
      const remainingKeys = existing.projectKeys.filter((key) => !removedKeySet.has(key));
      const nextEnvKeys = normalizeProjectKeys([...remainingKeys, ...envAdded]);
      // Defer removing a brand-new empty primary draft until the remote destination confirms its write.
      if (
        env.isPrimary &&
        existing.projectKeys.length === 0 &&
        nextEnvKeys.length === 0 &&
        remoteAcceptedAllAdded
      ) {
        cleanupEmptyDraftAfterSuccess = {
          environmentId: envId,
          profileId: input.id,
          mirrorToClientSettings: true,
        };
        continue;
      }
      const updated: SidebarProfile = { id: input.id, name, color, projectKeys: nextEnvKeys };
      if (!sameSidebarProfile(existing, updated)) {
        envPatches.set(
          envId,
          currentList.map((profile) => (profile.id === input.id ? updated : profile)),
        );
      }
    } else if (envAdded.length > 0) {
      envPatches.set(envId, [
        ...currentList,
        { id: input.id, name, color, projectKeys: normalizeProjectKeys(envAdded) },
      ]);
    }
  }

  if (envPatches.size === 0 && !cleanupEmptyDraftAfterSuccess) {
    return null;
  }

  const nextPrimary = primary ? envPatches.get(primary.environmentId) : undefined;
  return {
    envPatches,
    ...(nextPrimary ? { clientProfiles: nextPrimary } : {}),
    ...(cleanupEmptyDraftAfterSuccess ? { cleanupEmptyDraftAfterSuccess } : {}),
  };
}

export function planDeleteSidebarProfile(input: {
  readonly id: string;
  readonly environments: readonly EnvironmentSidebarProfilesSource[];
  readonly clientProfiles: readonly SidebarProfile[];
  readonly optimisticByEnv?: ReadonlyMap<EnvironmentId, OptimisticSidebarProfilesEntry> | undefined;
}): SidebarProfileMutationPlan | null {
  if (input.environments.length === 0) {
    const next = input.clientProfiles.filter((profile) => profile.id !== input.id);
    if (next.length === input.clientProfiles.length) return null;
    return { envPatches: new Map(), clientProfiles: next };
  }
  const envPatches = new Map<EnvironmentId, readonly SidebarProfile[]>();
  for (const env of input.environments) {
    if (!isEnvironmentProfileWritable(env)) continue;
    const current = effectiveEnvironmentProfiles(env, input.clientProfiles, input.optimisticByEnv);
    const next = current.filter((profile) => profile.id !== input.id);
    if (next.length !== current.length) {
      envPatches.set(env.environmentId, next);
    }
  }
  const nextClient = input.clientProfiles.filter((profile) => profile.id !== input.id);
  const clientChanged = nextClient.length !== input.clientProfiles.length;
  if (envPatches.size === 0 && !clientChanged) return null;
  return {
    envPatches,
    ...(clientChanged ? { clientProfiles: nextClient } : {}),
  };
}

export function planReorderSidebarProfiles(input: {
  readonly draggedId: string;
  readonly targetId: string;
  readonly edge: "before" | "after";
  readonly environments: readonly EnvironmentSidebarProfilesSource[];
  readonly clientProfiles: readonly SidebarProfile[];
  readonly optimisticByEnv?: ReadonlyMap<EnvironmentId, OptimisticSidebarProfilesEntry> | undefined;
  readonly displayOrderIds?: readonly string[] | undefined;
}): SidebarProfileMutationPlan | null {
  const merged = mergeMultiEnvironmentSidebarProfiles({
    environments: input.environments,
    clientProfiles: input.clientProfiles,
    optimisticByEnv: input.optimisticByEnv,
    displayOrderIds: input.displayOrderIds,
  });
  const nextMerged = reorderSidebarProfileList(
    merged.profiles,
    input.draggedId,
    input.targetId,
    input.edge,
  );
  if (nextMerged === merged.profiles) return null;
  const nextOrderIds = nextMerged.map((profile) => profile.id);

  if (input.environments.length === 0) {
    return {
      envPatches: new Map(),
      clientProfiles: [...nextMerged],
      displayOrderIds: nextOrderIds,
    };
  }

  const rank = new Map(nextOrderIds.map((id, index) => [id, index]));
  const envPatches = new Map<EnvironmentId, readonly SidebarProfile[]>();
  const primary =
    input.environments.find((env) => env.isPrimary && isEnvironmentProfileWritable(env)) ?? null;

  for (const env of input.environments) {
    if (!isEnvironmentProfileWritable(env)) continue;
    const current = effectiveEnvironmentProfiles(env, input.clientProfiles, input.optimisticByEnv);
    if (current.length < 2) continue;
    const reordered = current
      .map((profile, index) => ({
        profile,
        index,
        rank: rank.get(profile.id) ?? Number.MAX_SAFE_INTEGER,
      }))
      .toSorted((a, b) => a.rank - b.rank || a.index - b.index)
      .map(({ profile }) => profile);
    if (!sameSidebarProfileList(current, reordered)) {
      envPatches.set(env.environmentId, reordered);
    }
  }

  const nextPrimary = primary ? envPatches.get(primary.environmentId) : undefined;
  return {
    envPatches,
    displayOrderIds: nextOrderIds,
    ...(nextPrimary ? { clientProfiles: nextPrimary } : {}),
  };
}

export function confirmPersistedSidebarProfiles(
  returnedProfiles: readonly SidebarProfile[] | null | undefined,
  expectedProfiles: readonly SidebarProfile[],
): boolean {
  return returnedProfiles != null && sameSidebarProfileList(returnedProfiles, expectedProfiles);
}

function enqueueEnvironmentSidebarProfilesWrite(
  environmentId: EnvironmentId,
  nextProfiles: readonly SidebarProfile[],
): Promise<boolean> {
  const token = ++nextOptimisticWriteToken;
  useSidebarProfileSyncStore.getState().enqueueOptimistic(environmentId, token, nextProfiles);
  const previous = envWriteQueues.get(environmentId) ?? Promise.resolve();
  let confirmed = false;
  const current = previous
    .catch(() => undefined)
    .then(async () => {
      const result = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.updateSettings,
        { environmentId, input: { patch: { sidebarProfiles: [...nextProfiles] } } },
        { reportFailure: false },
      );
      confirmed =
        result._tag === "Success" &&
        confirmPersistedSidebarProfiles(result.value.sidebarProfiles, nextProfiles);
    })
    .finally(() => {
      const serverProfilesAtSettle =
        appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))?.sidebarProfiles ??
        null;
      useSidebarProfileSyncStore
        .getState()
        .settleOptimistic(environmentId, token, confirmed, serverProfilesAtSettle);
      if (envWriteQueues.get(environmentId) === current) {
        envWriteQueues.delete(environmentId);
      }
    });
  envWriteQueues.set(environmentId, current);
  return current.then(() => confirmed);
}

function commitSidebarProfileMutationPlan(plan: SidebarProfileMutationPlan): void {
  if (plan.displayOrderIds !== undefined) {
    useSidebarProfileSyncStore.getState().setDisplayOrderIds(plan.displayOrderIds);
  }
  if (plan.clientProfiles !== undefined) {
    void updateClientSettings({ sidebarProfiles: [...plan.clientProfiles] });
  }
  if (plan.envPatches.size === 0) return;

  const writePromises: Promise<boolean>[] = [];
  for (const [environmentId, nextProfiles] of plan.envPatches) {
    writePromises.push(enqueueEnvironmentSidebarProfilesWrite(environmentId, nextProfiles));
  }

  const cleanup = plan.cleanupEmptyDraftAfterSuccess;
  if (!cleanup) return;

  void Promise.all(writePromises).then((results) => {
    if (!results.every(Boolean)) return;
    const latestEnvs = appAtomRegistry.get(serverSidebarProfilesSourcesAtom);
    const sourceEnv = latestEnvs.find(
      (env) => env.environmentId === cleanup.environmentId && env.writable,
    );
    if (!sourceEnv) return;
    const currentList = effectiveEnvironmentProfiles(
      sourceEnv,
      getClientSettings().sidebarProfiles,
      useSidebarProfileSyncStore.getState().optimisticByEnv,
    );
    const draft = currentList.find((profile) => profile.id === cleanup.profileId);
    // Only remove the primary shell if it is still empty (user did not add local projects in the meantime).
    if (!draft || draft.projectKeys.length > 0) return;
    const trimmed = currentList.filter((profile) => profile.id !== cleanup.profileId);
    if (cleanup.mirrorToClientSettings) {
      void updateClientSettings({ sidebarProfiles: trimmed });
    }
    void enqueueEnvironmentSidebarProfilesWrite(cleanup.environmentId, trimmed);
  });
}

export function createSidebarProfile(
  projectKeys: readonly string[],
  options?: SidebarProfileMutationOptions,
): SidebarProfile {
  const environments = appAtomRegistry.get(serverSidebarProfilesSourcesAtom);
  const clientProfiles = getClientSettings().sidebarProfiles;
  const syncState = useSidebarProfileSyncStore.getState();
  const profiles = mergeMultiEnvironmentSidebarProfiles({
    environments,
    clientProfiles,
    optimisticByEnv: syncState.optimisticByEnv,
    displayOrderIds: syncState.displayOrderIds,
  }).profiles;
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
  const plan = planCreateSidebarProfile({
    profile,
    environments,
    clientProfiles,
    optimisticByEnv: syncState.optimisticByEnv,
    projectKeyEnvironments: options?.projectKeyEnvironments,
  });
  commitSidebarProfileMutationPlan(plan);
  setActiveSidebarProfileId(profile.id);
  return profile;
}

export function updateSidebarProfile(
  id: string,
  patch: Partial<Pick<SidebarProfile, "name" | "color" | "projectKeys">>,
  options?: SidebarProfileMutationOptions,
): void {
  const environments = appAtomRegistry.get(serverSidebarProfilesSourcesAtom);
  const clientProfiles = getClientSettings().sidebarProfiles;
  const syncState = useSidebarProfileSyncStore.getState();
  const plan = planUpdateSidebarProfile({
    id,
    patch,
    environments,
    clientProfiles,
    optimisticByEnv: syncState.optimisticByEnv,
    displayOrderIds: syncState.displayOrderIds,
    projectKeyEnvironments: options?.projectKeyEnvironments,
  });
  if (!plan) return;
  commitSidebarProfileMutationPlan(plan);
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
  const environments = appAtomRegistry.get(serverSidebarProfilesSourcesAtom);
  const clientProfiles = getClientSettings().sidebarProfiles;
  const syncState = useSidebarProfileSyncStore.getState();
  const plan = planReorderSidebarProfiles({
    draggedId,
    targetId,
    edge,
    environments,
    clientProfiles,
    optimisticByEnv: syncState.optimisticByEnv,
    displayOrderIds: syncState.displayOrderIds,
  });
  if (!plan) return;
  commitSidebarProfileMutationPlan(plan);
}

export function deleteSidebarProfile(id: string): void {
  const environments = appAtomRegistry.get(serverSidebarProfilesSourcesAtom);
  const clientProfiles = getClientSettings().sidebarProfiles;
  const syncState = useSidebarProfileSyncStore.getState();
  const plan = planDeleteSidebarProfile({
    id,
    environments,
    clientProfiles,
    optimisticByEnv: syncState.optimisticByEnv,
  });
  if (!plan) return;
  commitSidebarProfileMutationPlan(plan);
  if (useSidebarActiveProfileStore.getState().activeProfileId === id) {
    setActiveSidebarProfileId(null);
  }
}

const attemptedSidebarProfileMigrationGenerations = new Map<EnvironmentId, number>();

const sidebarProfilesMigrationTargetAtom = Atom.make((get) => {
  const localEnvironmentId = get(localEnvironmentIdAtom);
  if (localEnvironmentId === null) return null;
  const generation = Option.match(
    AsyncResult.value(get(environmentCatalog.stateAtom(localEnvironmentId))),
    {
      onNone: () => null,
      onSome: (connection) => (connection.phase === "connected" ? connection.generation : null),
    },
  );
  const settings = get(serverEnvironment.settingsValueAtom(localEnvironmentId));
  if (generation === null || settings === null) return null;
  const writable = sessionHasScope(
    get(environmentSession.sessionStateAtom(localEnvironmentId)),
    AuthSettingsWriteScope,
  );
  if (!writable) return null;
  return { environmentId: localEnvironmentId, generation, settings };
}).pipe(Atom.withLabel("web-sidebar-profiles-migration-target"));

function migrateLocalSidebarProfiles(): void {
  if (!isClientSettingsHydrated()) return;
  const target = appAtomRegistry.get(sidebarProfilesMigrationTargetAtom);
  if (!target) return;
  if (target.settings.sidebarProfiles !== null) return;
  const clientProfiles = getClientSettings().sidebarProfiles;
  if (clientProfiles.length === 0) return;
  if (attemptedSidebarProfileMigrationGenerations.get(target.environmentId) === target.generation) {
    return;
  }
  attemptedSidebarProfileMigrationGenerations.set(target.environmentId, target.generation);
  void runAtomCommand(
    appAtomRegistry,
    serverEnvironment.updateSettings,
    {
      environmentId: target.environmentId,
      input: { patch: { migrateSidebarProfiles: [...clientProfiles] } },
    },
    { reportFailure: false },
  );
}

/** Moves this client's saved sidebar profiles onto its local server once per connection. */
export function startSidebarProfilesMigration(): () => void {
  const unsubscribes = [
    appAtomRegistry.subscribe(sidebarProfilesMigrationTargetAtom, migrateLocalSidebarProfiles, {
      immediate: true,
    }),
    subscribeClientSettings(migrateLocalSidebarProfiles),
    subscribeClientSettingsHydration(migrateLocalSidebarProfiles),
  ];
  migrateLocalSidebarProfiles();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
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
          return { kind: "switch", profile: resolved.profile, source: "traverse" };
        }
        return {
          kind: "switch",
          profile: resolveUniqueOwningProfile({
            profiles: input.profiles,
            projectGroups: input.projectGroups,
            thread: input.thread,
          }),
          source: "traverse",
        };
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
        return { kind: "switch", profile: resolved.profile, source: "recent" };
      }
    }
    return {
      kind: "switch",
      profile: resolveUniqueOwningProfile({
        profiles: input.profiles,
        projectGroups: input.projectGroups,
        thread: input.thread,
      }),
      source: "recent",
    };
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
      return { kind: "switch", profile: unique, source: "recent" };
    }
    if (input.revealWidensScope) {
      return { kind: "switch", profile: null, source: "recent" };
    }
    return { kind: "keep" };
  }

  if (input.revealWidensScope) {
    const target =
      input.activeProfile !== null
        ? resolveUniqueOwningProfile({
            profiles: input.profiles,
            projectGroups: input.projectGroups,
            thread: input.thread,
          })
        : null;
    return { kind: "switch", profile: target, source: "reveal" };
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
  [msg("Pending Approval"), { kind: "attention", priority: 9 }],
  [msg("Needs you"), { kind: "attention", priority: 8 }],
  [msg("Awaiting Input"), { kind: "attention", priority: 8 }],
  [msg("Guest Request"), { kind: "attention", priority: 7 }],
  [msg("Failed"), { kind: "failed", priority: 6 }],
  [msg("Working"), { kind: "working", priority: 5 }],
  [msg("Connecting"), { kind: "working", priority: 4 }],
  [msg("Waiting"), { kind: "waiting", priority: 3 }],
  [msg("Plan Ready"), { kind: "done", priority: 2 }],
  [msg("Completed"), { kind: "done", priority: 1 }],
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
    if (
      thread.archivedAt !== null ||
      thread.settledOverride === "settled" ||
      !input.isListed(thread) ||
      effectiveSnoozed(thread, { now })
    ) {
      continue;
    }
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
