import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  RunId,
  type SidebarProfile,
} from "@t3tools/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { readBrowserClientSettings } from "./clientPersistenceStorage";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
  getClientSettings,
  persistClientSettingsPatch,
} from "./hooks/useSettings";
import { PROJECT_ICON_COLORS } from "./projectIconColors";
import {
  __resetSidebarProfileNavigationForTests,
  clearPendingThreadProfileRestore,
  confirmPersistedSidebarProfiles,
  createSidebarProfile,
  cycleSidebarProfile,
  deleteSidebarProfile,
  filterThreadsForActiveProfileScope,
  filterVisibleSidebarProfiles,
  getActiveSidebarProfile,
  getPendingThreadProfileRestoreKey,
  historyEntryPathname,
  mergeMultiEnvironmentSidebarProfiles,
  planCreateSidebarProfile,
  planDeleteSidebarProfile,
  planReorderSidebarProfiles,
  planUpdateSidebarProfile,
  profileInitial,
  readHistoryEntryProfile,
  recordHistoryEntryProfile,
  recordThreadLastViewedProfile,
  reorderSidebarProfileList,
  requestThreadProfileRestore,
  resolveProfileBadges,
  resolveProfileForNavigation,
  resolveProfileIdForUndo,
  resolveUniqueOwningProfile,
  setActiveSidebarProfileId,
  subscribeHistoryTraverseProfileRestore,
  updateSidebarProfile,
  useActiveSidebarProfile,
  useActiveSidebarProfileId,
  useSidebarActiveProfileStore,
  useSidebarProfileNavigationStore,
  useSidebarProfiles,
  useSidebarProfilesEnabled,
} from "./sidebarProfilesStore";
import { makeThreadFixture } from "./test-fixtures";

const work: SidebarProfile = { id: "work", name: "Work", color: "blue", projectKeys: ["team"] };
const home: SidebarProfile = { id: "home", name: "Home", color: "red", projectKeys: ["personal"] };

it("moves profiles to either edge in both directions and preserves identity for no-ops", () => {
  const third = { ...home, id: "third" };
  const profiles = Object.freeze([work, home, third]);
  const move = (from: string, to: string, edge: "before" | "after") =>
    reorderSidebarProfileList(profiles, from, to, edge);
  expect(move(work.id, third.id, "before")).toEqual([home, work, third]);
  expect(move(work.id, third.id, "after")).toEqual([home, third, work]);
  expect(move(third.id, work.id, "before")).toEqual([third, work, home]);
  expect(move(third.id, work.id, "after")).toEqual([work, third, home]);
  expect(move(home.id, work.id, "after")).toBe(profiles);
  expect(move(work.id, home.id, "before")).toBe(profiles);
  expect(move(work.id, work.id, "after")).toBe(profiles);
  expect(move("missing", home.id, "before")).toBe(profiles);
  expect(move(work.id, "missing", "after")).toBe(profiles);
});

describe("sidebar profiles", () => {
  const storage = new Map<string, string>();
  beforeEach(() => {
    storage.clear();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (name: string) => storage.get(name) ?? null,
        setItem: (name: string, value: string) => storage.set(name, value),
      },
    });
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  });

  afterEach(async () => {
    await persistClientSettingsPatch({}, async () => {});
    __resetClientSettingsPersistenceForTests();
    __resetSidebarProfileNavigationForTests();
    vi.unstubAllGlobals();
    setActiveSidebarProfileId(null);
  });

  it("renders the unfiltered defaults before browser settings hydrate", () => {
    vi.unstubAllGlobals();
    function ProfileSnapshot() {
      const enabled = useSidebarProfilesEnabled();
      const profiles = useSidebarProfiles();
      const active = useActiveSidebarProfile();
      const id = useActiveSidebarProfileId();
      return [enabled, profiles.length, active, id].join("/");
    }
    expect(renderToStaticMarkup(createElement(ProfileSnapshot))).toBe("true/0//");
  });

  it("creates unique names and IDs, rotates non-gray colors and selects the new profile", () => {
    const colors = PROJECT_ICON_COLORS.map(({ value }) => value).filter(
      (color) => color !== "gray",
    );
    const profiles = [...colors, colors[0]].map((color, index) => {
      const profile = createSidebarProfile([" team ", "personal", "team", " "]);
      expect(profile).toMatchObject({
        name: `Profile ${index + 1}`,
        color,
        projectKeys: ["team", "personal"],
      });
      expect(getActiveSidebarProfile()).toEqual(profile);
      return profile;
    });
    expect(getClientSettings().sidebarProfiles).toEqual(profiles);
    expect(new Set(profiles.map(({ id }) => id)).size).toBe(profiles.length);
    deleteSidebarProfile(profiles[0]!.id);
    expect(getActiveSidebarProfile()).toEqual(profiles.at(-1));
    expect(createSidebarProfile([]).name).toBe("Profile 1");
  });

  it("normalizes edits, ignores blank names and avoids redundant settings writes", () => {
    __setClientSettingsForTests({ ...getClientSettings(), sidebarProfiles: [work, home] });
    setActiveSidebarProfileId(work.id);
    const before = getClientSettings();
    updateSidebarProfile("missing", { name: "Missing" });
    deleteSidebarProfile("missing");
    updateSidebarProfile(work.id, { name: " ", color: "blue", projectKeys: ["team", " team "] });
    expect(getClientSettings()).toBe(before);
    updateSidebarProfile(work.id, {
      name: " New ",
      color: "gray",
      projectKeys: ["a", " a ", " b ", ""],
    });
    const edited = { id: work.id, name: "New", color: "gray", projectKeys: ["a", "b"] };
    expect(getClientSettings().sidebarProfiles).toEqual([edited, home]);
    expect(getActiveSidebarProfile()).toEqual(edited);
    updateSidebarProfile(work.id, { projectKeys: [] });
    expect(getActiveSidebarProfile()?.projectKeys).toEqual([]);
  });

  it("treats missing and disabled selections as All projects and clears a deleted selection", () => {
    setActiveSidebarProfileId(work.id);
    expect(getActiveSidebarProfile()).toBeNull();
    __setClientSettingsForTests({
      ...getClientSettings(),
      sidebarProfiles: [work],
      sidebarProfilesEnabled: false,
    });
    expect(getActiveSidebarProfile()).toBeNull();
    __setClientSettingsForTests({ ...getClientSettings(), sidebarProfilesEnabled: true });
    expect(getActiveSidebarProfile()).toEqual(work);
    __setClientSettingsForTests({ ...getClientSettings(), sidebarProfilesEnabled: false });
    deleteSidebarProfile(work.id);
    expect(useSidebarActiveProfileStore.getState().activeProfileId).toBeNull();
    expect(getClientSettings().sidebarProfiles).toEqual([]);
  });

  it("stores only the active ID, restores it and tolerates corrupt or unavailable storage", async () => {
    const key = "t3code:sidebar-active-profile:v1";
    const profile = createSidebarProfile(["team"]);
    await persistClientSettingsPatch({}, async () => {});
    expect(readBrowserClientSettings()?.sidebarProfiles).toEqual([profile]);
    expect(storage.get(key)).toBe(JSON.stringify(profile.id));
    async function reload() {
      vi.resetModules();
      return (await import("./sidebarProfilesStore")).useSidebarActiveProfileStore.getState();
    }
    expect((await reload()).activeProfileId).toBe(profile.id);
    setActiveSidebarProfileId(null);
    expect((await reload()).activeProfileId).toBeNull();
    storage.set(key, "{");
    expect((await reload()).activeProfileId).toBeNull();
    storage.set(key, "42");
    expect((await reload()).activeProfileId).toBeNull();
    vi.stubGlobal("window", {
      get localStorage() {
        throw new Error("Storage blocked");
      },
    });
    expect((await reload()).activeProfileId).toBeNull();
    setActiveSidebarProfileId(home.id);
    expect(useSidebarActiveProfileStore.getState().activeProfileId).toBe(home.id);
  });

  it("uses the first full grapheme and handles blank names", () => {
    expect(profileInitial("  work")).toBe("W");
    expect(profileInitial("👩🏽‍💻 Tools")).toBe("👩🏽‍💻");
    expect(profileInitial("  ")).toBe("?");
  });

  it("cycles both ways through All projects, treating a stale ID as All projects", () => {
    const profiles = [work, home];
    expect(cycleSidebarProfile([], null, 1)).toBeNull();
    expect(cycleSidebarProfile(profiles, null, 1)).toBe(work);
    expect(cycleSidebarProfile(profiles, work.id, 1)).toBe(home);
    expect(cycleSidebarProfile(profiles, home.id, 1)).toBeNull();
    expect(cycleSidebarProfile(profiles, null, -1)).toBe(home);
    expect(cycleSidebarProfile(profiles, home.id, -1)).toBe(work);
    expect(cycleSidebarProfile(profiles, work.id, -1)).toBeNull();
    expect(cycleSidebarProfile(profiles, "missing", -1)).toBe(home);
  });

  it("resolves a unique owning profile for a thread and returns null on zero or multiple owners", () => {
    const thread = makeThreadFixture();
    const remoteThread = { ...thread, environmentId: EnvironmentId.make("remote") };
    const projectGroups = [
      {
        projectKey: "team",
        memberProjectRefs: [
          { environmentId: thread.environmentId, projectId: thread.projectId },
          { environmentId: remoteThread.environmentId, projectId: remoteThread.projectId },
        ],
      },
    ];
    expect(
      resolveUniqueOwningProfile({ profiles: [work, home], projectGroups, thread: remoteThread }),
    ).toEqual(work);
    expect(
      resolveUniqueOwningProfile({
        profiles: [work, { ...home, projectKeys: ["team"] }],
        projectGroups,
        thread,
      }),
    ).toBeNull();
    expect(resolveUniqueOwningProfile({ profiles: [home], projectGroups, thread })).toBeNull();
    expect(
      resolveUniqueOwningProfile({ profiles: [work], projectGroups, thread: undefined }),
    ).toBeNull();
    expect(
      resolveUniqueOwningProfile({
        profiles: [work],
        projectGroups: [{ ...projectGroups[0]!, archived: true }],
        thread,
      }),
    ).toBeNull();
  });

  it("extracts route pathnames for both browser and Electron hash history URLs", () => {
    expect(historyEntryPathname("http://localhost:3773/env/thread-1/")).toBe("/env/thread-1");
    expect(
      historyEntryPathname("file:///Applications/T3.app/index.html#/env/thread-2?tab=diff"),
    ).toBe("/env/thread-2");
    expect(
      historyEntryPathname(
        "file:///Applications/T3.app/index.html#/env/thread-2#assistant-citation=abc",
      ),
    ).toBe("/env/thread-2");
    expect(historyEntryPathname("file:///Applications/T3.app/index.html#/")).toBe("/");
    expect(historyEntryPathname("not-a-url")).toBeNull();
  });

  it("restores profile context across History Back/Forward and Ctrl+Tab transitions", () => {
    const teamThread = makeThreadFixture();
    const personalThread = {
      ...teamThread,
      environmentId: EnvironmentId.make("personal-env"),
    };
    const projectGroups = [
      {
        projectKey: "team",
        archived: false,
        memberProjectRefs: [
          { environmentId: teamThread.environmentId, projectId: teamThread.projectId },
        ],
      },
      {
        projectKey: "personal",
        archived: false,
        memberProjectRefs: [
          { environmentId: personalThread.environmentId, projectId: personalThread.projectId },
        ],
      },
    ];
    const teamKey = `${teamThread.environmentId}:${teamThread.id}`;
    const personalKey = `${personalThread.environmentId}:${personalThread.id}`;

    // Initial history entry stamp is preserved across later chip switches unless explicitly overwritten.
    recordHistoryEntryProfile("entry-all", null);
    recordHistoryEntryProfile("entry-all", work.id);
    expect(readHistoryEntryProfile("entry-all")).toBeNull();
    recordHistoryEntryProfile("entry-work", work.id);
    recordHistoryEntryProfile("entry-deleted", "deleted-profile");
    recordHistoryEntryProfile("entry-work", home.id, { overwrite: true });
    expect(readHistoryEntryProfile("entry-work")).toBe(home.id);
    recordHistoryEntryProfile("entry-work", work.id, { overwrite: true });

    // Waiting for router to finish popstate after Navigation API currententrychange keeps current profile.
    expect(
      resolveProfileForNavigation({
        enabled: true,
        profiles: [work, home],
        activeProfile: home,
        projectGroups,
        thread: personalThread,
        routeThreadKey: personalKey,
        routePathname: "/personal-env/thread-1",
        pendingTraverse: {
          entryKey: "entry-all",
          fromPathname: "/personal-env/thread-1",
          targetPathname: "/env/thread-1",
        },
        pendingThreadRestoreKey: null,
        revealWidensScope: false,
      }),
    ).toEqual({ kind: "keep" });

    // Back to an entry viewed in All projects restores All projects even when Work uniquely owns the thread.
    expect(
      resolveProfileForNavigation({
        enabled: true,
        profiles: [work, home],
        activeProfile: home,
        projectGroups,
        thread: teamThread,
        routeThreadKey: teamKey,
        routePathname: "/env/thread-1",
        pendingTraverse: {
          entryKey: "entry-all",
          fromPathname: "/personal-env/thread-1",
          targetPathname: "/env/thread-1",
        },
        pendingThreadRestoreKey: null,
        revealWidensScope: true,
      }),
    ).toEqual({ kind: "switch", profile: null, source: "traverse" });

    // Forward from All projects into an entry viewed in Work restores Work.
    expect(
      resolveProfileForNavigation({
        enabled: true,
        profiles: [work, home],
        activeProfile: null,
        projectGroups,
        thread: teamThread,
        routeThreadKey: teamKey,
        routePathname: "/env/thread-1",
        pendingTraverse: {
          entryKey: "entry-work",
          fromPathname: "/personal-env/thread-1",
          targetPathname: "/env/thread-1",
        },
        pendingThreadRestoreKey: null,
        revealWidensScope: false,
      }),
    ).toEqual({ kind: "switch", profile: work, source: "traverse" });

    // Deleted profile on a history entry falls back to the thread's unique owner.
    expect(
      resolveProfileForNavigation({
        enabled: true,
        profiles: [work, home],
        activeProfile: home,
        projectGroups,
        thread: teamThread,
        routeThreadKey: teamKey,
        routePathname: "/env/thread-1",
        pendingTraverse: {
          entryKey: "entry-deleted",
          fromPathname: "/personal-env/thread-1",
          targetPathname: "/env/thread-1",
        },
        pendingThreadRestoreKey: null,
        revealWidensScope: true,
      }),
    ).toEqual({ kind: "switch", profile: work, source: "traverse" });

    // Ctrl+Tab restores last-viewed profile (including All projects) once the target route arrives.
    recordThreadLastViewedProfile(teamKey, null);
    expect(
      resolveProfileForNavigation({
        enabled: true,
        profiles: [work, home],
        activeProfile: work,
        projectGroups,
        thread: personalThread,
        routeThreadKey: personalKey,
        pendingTraverse: null,
        pendingThreadRestoreKey: teamKey,
        revealWidensScope: false,
      }),
    ).toEqual({ kind: "keep" });
    expect(
      resolveProfileForNavigation({
        enabled: true,
        profiles: [work, home],
        activeProfile: work,
        projectGroups,
        thread: teamThread,
        routeThreadKey: teamKey,
        pendingTraverse: null,
        pendingThreadRestoreKey: teamKey,
        revealWidensScope: false,
      }),
    ).toEqual({ kind: "switch", profile: null, source: "recent" });

    // Ctrl+Tab onto an unseen thread falls back to its unique owning profile.
    expect(
      resolveProfileForNavigation({
        enabled: true,
        profiles: [work, home],
        activeProfile: null,
        projectGroups,
        thread: personalThread,
        routeThreadKey: personalKey,
        pendingTraverse: null,
        pendingThreadRestoreKey: personalKey,
        revealWidensScope: false,
      }),
    ).toEqual({ kind: "switch", profile: home, source: "recent" });

    // Ctrl+Tab onto a thread owned by two profiles (unseen or deleted profile) falls back to All projects.
    const bothTeam: SidebarProfile = { ...home, projectKeys: ["personal", "team"] };
    expect(
      resolveProfileForNavigation({
        enabled: true,
        profiles: [work, bothTeam],
        activeProfile: work,
        projectGroups,
        thread: teamThread,
        routeThreadKey: `${teamThread.environmentId}:unseen-subagent`,
        pendingTraverse: null,
        pendingThreadRestoreKey: `${teamThread.environmentId}:unseen-subagent`,
        revealWidensScope: false,
      }),
    ).toEqual({ kind: "switch", profile: null, source: "recent" });
    recordThreadLastViewedProfile(`${teamThread.environmentId}:deleted-owner`, "gone-profile");
    expect(
      resolveProfileForNavigation({
        enabled: true,
        profiles: [work, bothTeam],
        activeProfile: work,
        projectGroups,
        thread: teamThread,
        routeThreadKey: `${teamThread.environmentId}:deleted-owner`,
        pendingTraverse: null,
        pendingThreadRestoreKey: `${teamThread.environmentId}:deleted-owner`,
        revealWidensScope: false,
      }),
    ).toEqual({ kind: "switch", profile: null, source: "recent" });

    // Superseded traverse (e.g., closing Settings traverses to A then pushes B) never applies A's profile to B.
    expect(
      resolveProfileForNavigation({
        enabled: true,
        profiles: [work, home],
        activeProfile: work,
        projectGroups,
        thread: personalThread,
        routeThreadKey: personalKey,
        routePathname: "/personal-env/thread-1",
        currentEntryKey: "entry-pushed-b",
        pendingTraverse: {
          entryKey: "entry-all",
          fromPathname: "/settings",
          targetPathname: "/env/thread-1",
        },
        pendingThreadRestoreKey: null,
        revealWidensScope: false,
      }),
    ).toEqual({ kind: "keep" });

    // Non-traverse Navigation API events cancel an in-flight traverse, and blocked Ctrl+Tab requests clear cleanly.
    const listeners = new Set<
      (event: {
        readonly navigationType?: string | null;
        readonly from?: { readonly url?: string | null } | null;
      }) => void
    >();
    let currentNavEntry = { key: "entry-all", url: "file:///index.html#/env/thread-1" };
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (name: string) => storage.get(name) ?? null,
        setItem: (name: string, value: string) => storage.set(name, value),
      },
      navigation: {
        get currentEntry() {
          return currentNavEntry;
        },
        addEventListener: (
          _type: "currententrychange",
          listener: (event: {
            readonly navigationType?: string | null;
            readonly from?: { readonly url?: string | null } | null;
          }) => void,
        ) => listeners.add(listener),
        removeEventListener: (
          _type: "currententrychange",
          listener: (event: {
            readonly navigationType?: string | null;
            readonly from?: { readonly url?: string | null } | null;
          }) => void,
        ) => listeners.delete(listener),
      },
    });
    const unsubscribe = subscribeHistoryTraverseProfileRestore();
    for (const listener of listeners) {
      listener({
        navigationType: "traverse",
        from: { url: "file:///index.html#/settings" },
      });
    }
    expect(useSidebarProfileNavigationStore.getState().pendingTraverse).toEqual({
      entryKey: "entry-all",
      fromPathname: "/settings",
      targetPathname: "/env/thread-1",
    });
    currentNavEntry = { key: "entry-pushed-b", url: "file:///index.html#/personal-env/thread-1" };
    for (const listener of listeners) {
      listener({
        navigationType: "push",
        from: { url: "file:///index.html#/env/thread-1" },
      });
    }
    expect(useSidebarProfileNavigationStore.getState().pendingTraverse).toBeNull();
    unsubscribe();

    requestThreadProfileRestore(teamKey);
    expect(getPendingThreadProfileRestoreKey()).toBe(teamKey);
    clearPendingThreadProfileRestore(personalKey);
    expect(getPendingThreadProfileRestoreKey()).toBe(teamKey);
    clearPendingThreadProfileRestore();
    expect(getPendingThreadProfileRestoreKey()).toBeNull();

    // Command K new-thread draft restores the project's unique owning profile once the new draft arrives.
    expect(
      resolveProfileForNavigation({
        enabled: true,
        profiles: [work, home],
        activeProfile: null,
        projectGroups,
        thread: personalThread,
        routeThreadKey: null,
        routeDraftId: "draft-old",
        pendingTraverse: null,
        pendingThreadRestoreKey: null,
        pendingDraftRestore: { fromDraftId: "draft-old" },
        revealWidensScope: false,
      }),
    ).toEqual({ kind: "keep" });
    expect(
      resolveProfileForNavigation({
        enabled: true,
        profiles: [work, home],
        activeProfile: null,
        projectGroups,
        thread: personalThread,
        routeThreadKey: null,
        routeDraftId: "draft-new",
        pendingTraverse: null,
        pendingThreadRestoreKey: null,
        pendingDraftRestore: { fromDraftId: "draft-old" },
        revealWidensScope: false,
      }),
    ).toEqual({ kind: "switch", profile: home, source: "recent" });
    expect(
      resolveProfileForNavigation({
        enabled: true,
        profiles: [work, bothTeam],
        activeProfile: home,
        projectGroups,
        thread: teamThread,
        routeThreadKey: null,
        routeDraftId: "draft-new",
        pendingTraverse: null,
        pendingThreadRestoreKey: null,
        pendingDraftRestore: { fromDraftId: null },
        revealWidensScope: true,
      }),
    ).toEqual({ kind: "switch", profile: null, source: "recent" });

    // Disabled sidebar profiles never request a profile switch.
    expect(
      resolveProfileForNavigation({
        enabled: false,
        profiles: [work, home],
        activeProfile: work,
        projectGroups,
        thread: teamThread,
        routeThreadKey: teamKey,
        pendingTraverse: {
          entryKey: "entry-all",
          fromPathname: null,
          targetPathname: null,
        },
        pendingThreadRestoreKey: teamKey,
        revealWidensScope: true,
      }),
    ).toEqual({ kind: "keep" });

    // Cmd+Z undo switches back to the frame's profile (or All projects / unique owner when deleted).
    expect(
      resolveProfileIdForUndo({
        enabled: true,
        profiles: [work, home],
        activeProfileId: home.id,
        recordedProfileId: work.id,
        projectGroups,
        thread: teamThread,
      }),
    ).toEqual({ switchTo: work.id });
    expect(
      resolveProfileIdForUndo({
        enabled: true,
        profiles: [work, home],
        activeProfileId: work.id,
        recordedProfileId: work.id,
        projectGroups,
        thread: teamThread,
      }),
    ).toBeNull();
    expect(
      resolveProfileIdForUndo({
        enabled: true,
        profiles: [work, home],
        activeProfileId: work.id,
        recordedProfileId: null,
        projectGroups,
        thread: teamThread,
      }),
    ).toEqual({ switchTo: null });
    expect(
      resolveProfileIdForUndo({
        enabled: true,
        profiles: [work, home],
        activeProfileId: home.id,
        recordedProfileId: "deleted-profile",
        projectGroups,
        thread: teamThread,
      }),
    ).toEqual({ switchTo: work.id });

    // Delete fallback stays scoped to the active profile (and returns [] for an empty profile).
    const emptyProfile: SidebarProfile = {
      id: "empty",
      name: "Empty",
      color: "green",
      projectKeys: [],
    };
    expect(
      filterThreadsForActiveProfileScope({
        threads: [teamThread, personalThread],
        activeProfile: work,
        scopedProjectKeys: new Set([`${teamThread.environmentId}:${teamThread.projectId}`]),
      }),
    ).toEqual([teamThread]);
    expect(
      filterThreadsForActiveProfileScope({
        threads: [teamThread, personalThread],
        activeProfile: emptyProfile,
        scopedProjectKeys: null,
      }),
    ).toEqual([]);
    expect(
      filterThreadsForActiveProfileScope({
        threads: [teamThread, personalThread],
        activeProfile: null,
        scopedProjectKeys: new Set([`${teamThread.environmentId}:${teamThread.projectId}`]),
      }),
    ).toEqual([teamThread, personalThread]);
  });
});

describe("profile badges", () => {
  const now = "2026-03-09T10:05:00.000Z";
  const before = "2026-03-09T10:00:00.000Z";
  const later = "2026-03-09T10:10:00.000Z";
  const latestRun = {
    runId: RunId.make("run"),
    status: "completed",
    requestedAt: before,
    startedAt: before,
    completedAt: now,
    assistantMessageId: null,
  } as const;
  const working = makeThreadFixture({ remoteWorking: true });
  const connecting = makeThreadFixture({
    runtime: {
      status: "starting",
      providerInstanceId: working.providerInstanceId,
      providerName: null,
      activeRunId: null,
      lastError: null,
      updatedAt: now,
    },
  });
  const waiting = makeThreadFixture({
    pendingBackgroundTasks: [{ taskId: "job", kind: "command", awaited: true }],
  });
  const done = makeThreadFixture({ latestRun });
  const failed = makeThreadFixture({ latestRun: { ...latestRun, status: "failed" } });
  const approval = makeThreadFixture({ hasPendingApprovals: true });
  const base = {
    profiles: [work, home],
    projectGroups: [
      {
        projectKey: "team",
        memberProjectRefs: [{ environmentId: working.environmentId, projectId: working.projectId }],
      },
    ],
    isListed: () => true,
    lastVisitedAt: () => before,
    now,
  };

  it("counts each status and keeps the highest-ranked pill's exact dot and pulse", () => {
    const threads = [done, waiting, working, failed, approval];
    for (const [count, dotClass, pulse] of [
      [1, "bg-emerald-500 dark:bg-emerald-300/90", false],
      [2, "bg-orange-500 dark:bg-orange-400", false],
      [3, "bg-working", true],
      [4, "bg-red-500 dark:bg-red-300/90", false],
      [5, "bg-amber-500 dark:bg-amber-300/90", false],
    ] as const) {
      const subset = threads.slice(0, count);
      for (const ordered of [subset, subset.toReversed()]) {
        const badges = resolveProfileBadges({ ...base, threads: ordered });
        expect(badges.get(work.id)).toMatchObject({ dotClass, pulse });
        expect(badges.get(null)).toEqual(badges.get(work.id));
        expect(badges.has(home.id)).toBe(false);
      }
    }
    const badges = resolveProfileBadges({
      ...base,
      threads: [
        ...threads,
        makeThreadFixture({ pendingSubagentRequest: "user_input" }),
        makeThreadFixture({
          hasPendingUserInput: true,
          pendingBackgroundTasks: [{ taskId: "job", kind: "command", needsUserAction: true }],
        }),
        makeThreadFixture({ pendingGuestMessageCount: 1 }),
        makeThreadFixture({ latestRun, interactionMode: "plan", hasActionableProposedPlan: true }),
        connecting,
      ],
    });
    expect(badges.get(null)).toMatchObject({
      attention: 4,
      failed: 1,
      done: 2,
      waiting: 1,
      working: 2,
    });
  });

  it("matches all group members across environments and counts overlapping profiles only once per thread", () => {
    const remote = { ...waiting, environmentId: EnvironmentId.make("remote") };
    const other = { ...approval, environmentId: EnvironmentId.make("other") };
    const badges = resolveProfileBadges({
      ...base,
      profiles: [work, { ...home, projectKeys: ["team", "team"] }],
      projectGroups: [{ projectKey: "team", memberProjectRefs: [working, remote] }],
      threads: [working, remote, other],
    });
    expect(badges.get(work.id)).toMatchObject({ working: 1, waiting: 1, attention: 0 });
    expect(badges.get(home.id)).toEqual(badges.get(work.id));
    expect(badges.get(null)).toMatchObject({ working: 1, waiting: 1, attention: 1 });
  });

  it("keeps an approval that wakes a snoozed thread visible even without a saved profile", () => {
    const badges = resolveProfileBadges({
      ...base,
      profiles: [],
      threads: [{ ...approval, snoozedAt: before, snoozedUntil: later }],
    });
    expect(badges.size).toBe(1);
    expect(badges.get(null)?.attention).toBe(1);
  });

  it("skips archived, settled, unlisted, snoozed, read, offline and host-connecting rows while preserving due snoozes and runtime starting", () => {
    const hostConnecting = { ...connecting, connectionPhase: "connecting" as const };
    const hostConnectingApproval = {
      ...approval,
      connectionPhase: "connecting" as const,
    };
    const badges = resolveProfileBadges({
      ...base,
      threads: [
        hostConnecting,
        { ...working, archivedAt: before },
        { ...done, settledOverride: "settled" },
        approval,
        { ...working, snoozedUntil: later },
        done,
        { ...connecting, connectionPhase: "offline" },
        { ...working, snoozedUntil: now },
      ],
      isListed: (thread) => thread !== approval,
      lastVisitedAt: () => now,
    });
    expect(badges.get(null)).toEqual({
      dotClass: "bg-working",
      pulse: true,
      attention: 0,
      failed: 0,
      done: 0,
      waiting: 0,
      working: 1,
    });

    // Settled completed threads never produce a green dot even when unvisited.
    expect(
      resolveProfileBadges({
        ...base,
        threads: [{ ...done, settledOverride: "settled" }],
      }).size,
    ).toBe(0);

    // Higher-precedence approval on a connecting host is still reported.
    const approvalBadges = resolveProfileBadges({
      ...base,
      threads: [hostConnecting, hostConnectingApproval],
    });
    expect(approvalBadges.get(work.id)).toEqual({
      dotClass: "bg-amber-500 dark:bg-amber-300/90",
      pulse: false,
      attention: 1,
      failed: 0,
      done: 0,
      waiting: 0,
      working: 0,
    });
  });

  it("keeps dot color deterministic across thread order within attention and done tiers", () => {
    const userInput = makeThreadFixture({ pendingSubagentRequest: "user_input" });
    const guest = makeThreadFixture({ pendingGuestMessageCount: 1 });
    const planReady = makeThreadFixture({
      latestRun,
      interactionMode: "plan",
      hasActionableProposedPlan: true,
    });

    for (const pair of [
      [guest, approval],
      [approval, guest],
      [userInput, approval],
      [approval, userInput],
    ] as const) {
      expect(resolveProfileBadges({ ...base, threads: pair }).get(work.id)?.dotClass).toBe(
        "bg-amber-500 dark:bg-amber-300/90",
      );
    }
    for (const pair of [
      [guest, userInput],
      [userInput, guest],
    ] as const) {
      expect(resolveProfileBadges({ ...base, threads: pair }).get(work.id)?.dotClass).toBe(
        "bg-indigo-500 dark:bg-indigo-300/90",
      );
    }
    for (const pair of [
      [done, planReady],
      [planReady, done],
    ] as const) {
      expect(resolveProfileBadges({ ...base, threads: pair }).get(work.id)?.dotClass).toBe(
        "bg-violet-500 dark:bg-violet-300/90",
      );
    }
  });

  it("hides profiles whose projects do not exist on the current machine unless active or empty", () => {
    const remoteOnly = {
      id: "remote-only",
      name: "Quant",
      color: "fuchsia" as const,
      projectKeys: ["github.com/simmeringc/quant-platform"],
    };
    const localMatch = {
      id: "local-match",
      name: "System",
      color: "amber" as const,
      projectKeys: ["github.com/pingdotgg/t3code"],
    };
    const brandNew = {
      id: "brand-new",
      name: "Profile 1",
      color: "cyan" as const,
      projectKeys: [],
    };
    const scopeGroups = [{ projectKey: "github.com/pingdotgg/t3code" }];

    expect(
      filterVisibleSidebarProfiles({
        profiles: [remoteOnly, localMatch, brandNew],
        scopeGroups,
        activeProfileId: null,
      }).map((p) => p.id),
    ).toEqual(["local-match", "brand-new"]);

    expect(
      filterVisibleSidebarProfiles({
        profiles: [remoteOnly, localMatch],
        scopeGroups,
        activeProfileId: "remote-only",
      }).map((p) => p.id),
    ).toEqual(["remote-only", "local-match"]);
  });

  it("merges multi-environment server profiles live, unions shared keys, and routes cross-env edits", () => {
    const macEnv = EnvironmentId.make("mac-primary");
    const winEnv = EnvironmentId.make("win-remote");
    const sharedMac: SidebarProfile = {
      id: "system",
      name: "System",
      color: "amber",
      projectKeys: ["local:mac-ai", "git:control-plane"],
    };
    const sharedWin: SidebarProfile = {
      id: "system",
      name: "System",
      color: "amber",
      projectKeys: ["local:win-ai", "git:control-plane"],
    };
    const gameDevWin: SidebarProfile = {
      id: "game-dev",
      name: "Game Dev",
      color: "emerald",
      projectKeys: ["local:win-game"],
    };
    const environments = [
      { environmentId: macEnv, isPrimary: true, writable: true, serverProfiles: [sharedMac] },
      {
        environmentId: winEnv,
        isPrimary: false,
        writable: true,
        serverProfiles: [sharedWin, gameDevWin],
      },
    ];

    const merged = mergeMultiEnvironmentSidebarProfiles({
      environments,
      clientProfiles: [],
    });
    expect(merged.profiles).toEqual([
      {
        id: "system",
        name: "System",
        color: "amber",
        projectKeys: ["local:mac-ai", "git:control-plane", "local:win-ai"],
      },
      gameDevWin,
    ]);
    expect(merged.ownerEnvironmentIdsByProfileId.get("system")).toEqual([macEnv, winEnv]);
    expect(merged.ownerEnvironmentIdsByProfileId.get("game-dev")).toEqual([winEnv]);

    // Unmigrated primary (null) falls back to clientProfiles while still merging remote server profiles.
    const unmigratedPrimary = mergeMultiEnvironmentSidebarProfiles({
      environments: [
        { environmentId: macEnv, isPrimary: true, writable: true, serverProfiles: null },
        { environmentId: winEnv, isPrimary: false, writable: true, serverProfiles: [gameDevWin] },
      ],
      clientProfiles: [sharedMac],
    });
    expect(unmigratedPrimary.profiles.map((p) => p.id)).toEqual(["system", "game-dev"]);

    // Editing a remote-only profile from Mac patches the remote environment without duplicating it on primary.
    const renameRemote = planUpdateSidebarProfile({
      id: "game-dev",
      patch: { name: "Unreal & Games", color: "teal" },
      environments,
      clientProfiles: [],
    })!;
    expect(renameRemote.envPatches.has(macEnv)).toBe(false);
    expect(renameRemote.envPatches.get(winEnv)).toEqual([
      sharedWin,
      { ...gameDevWin, name: "Unreal & Games", color: "teal" },
    ]);

    // Adding a Windows project to a fresh empty Mac draft writes the remote first and defers primary cleanup until confirmation.
    const draft: SidebarProfile = {
      id: "new-id",
      name: "Profile 1",
      color: "blue",
      projectKeys: [],
    };
    const createDraft = planCreateSidebarProfile({
      profile: draft,
      environments,
      clientProfiles: [],
    });
    expect(createDraft.envPatches.get(macEnv)).toEqual([sharedMac, draft]);
    const envsWithDraft = [
      {
        environmentId: macEnv,
        isPrimary: true,
        writable: true,
        serverProfiles: [sharedMac, draft],
      },
      environments[1]!,
    ];
    const assignRemoteProject = planUpdateSidebarProfile({
      id: "new-id",
      patch: { projectKeys: ["local:win-shader"] },
      environments: envsWithDraft,
      clientProfiles: [sharedMac, draft],
      projectKeyEnvironments: new Map([["local:win-shader", new Set([winEnv])]]),
    })!;
    expect(assignRemoteProject.envPatches.has(macEnv)).toBe(false);
    expect(assignRemoteProject.clientProfiles).toBeUndefined();
    expect(assignRemoteProject.envPatches.get(winEnv)).toEqual([
      sharedWin,
      gameDevWin,
      { ...draft, projectKeys: ["local:win-shader"] },
    ]);
    expect(assignRemoteProject.cleanupEmptyDraftAfterSuccess).toEqual({
      environmentId: macEnv,
      profileId: "new-id",
      mirrorToClientSettings: true,
    });

    // Rapid edits with an interleaved earlier server echo never discard newer optimistic selections.
    const step1 = { ...sharedMac, projectKeys: [...sharedMac.projectKeys, "local:mac-a"] };
    const step2 = { ...step1, projectKeys: [...step1.projectKeys, "local:mac-b"] };
    const optimisticAfterStep2 = new Map([
      [
        macEnv,
        {
          latestToken: 2,
          pendingCount: 1,
          settledAwaitingEcho: false,
          baseAtSettle: null,
          next: [step2],
        },
      ],
    ]);
    const envsWithEcho1 = [
      { environmentId: macEnv, isPrimary: true, writable: true, serverProfiles: [step1] },
      environments[1]!,
    ];
    const step3Plan = planUpdateSidebarProfile({
      id: "system",
      patch: { projectKeys: [...step2.projectKeys, "local:win-ai", "local:mac-c"] },
      environments: envsWithEcho1,
      clientProfiles: [],
      optimisticByEnv: optimisticAfterStep2,
      projectKeyEnvironments: new Map([["local:mac-c", new Set([macEnv])]]),
    })!;
    expect(step3Plan.envPatches.get(macEnv)?.[0]?.projectKeys).toEqual([
      "local:mac-ai",
      "git:control-plane",
      "local:mac-a",
      "local:mac-b",
      "local:mac-c",
    ]);

    // A settled optimistic bridge yields immediately when a later server update arrives.
    const settledBase = [step1];
    const settledOptimistic = new Map([
      [
        macEnv,
        {
          latestToken: 2,
          pendingCount: 0,
          settledAwaitingEcho: true,
          baseAtSettle: settledBase,
          next: [step2],
        },
      ],
    ]);
    expect(
      mergeMultiEnvironmentSidebarProfiles({
        environments: [
          { environmentId: macEnv, isPrimary: true, writable: true, serverProfiles: settledBase },
        ],
        clientProfiles: [],
        optimisticByEnv: settledOptimistic,
      }).profiles,
    ).toEqual([step2]);
    const laterRemoteEdit = [{ ...step2, name: "Renamed Elsewhere" }];
    expect(
      mergeMultiEnvironmentSidebarProfiles({
        environments: [
          {
            environmentId: macEnv,
            isPrimary: true,
            writable: true,
            serverProfiles: laterRemoteEdit,
          },
        ],
        clientProfiles: [],
        optimisticByEnv: settledOptimistic,
      }).profiles,
    ).toEqual(laterRemoteEdit);

    // Adding a read-only environment's project key to a remote-only profile never leaks it to that unrelated remote server.
    const readOnlyEnv = EnvironmentId.make("vps-readonly");
    const envsWithReadOnly = [
      ...environments,
      { environmentId: readOnlyEnv, isPrimary: false, writable: false, serverProfiles: [] },
    ];
    const addReadOnlyKey = planUpdateSidebarProfile({
      id: "game-dev",
      patch: { projectKeys: ["local:win-game", "local:vps-secret-path"] },
      environments: envsWithReadOnly,
      clientProfiles: [],
      projectKeyEnvironments: new Map([
        ["local:win-game", new Set([winEnv])],
        ["local:vps-secret-path", new Set([readOnlyEnv])],
      ]),
    })!;
    expect(addReadOnlyKey.envPatches.has(winEnv)).toBe(false);
    expect(addReadOnlyKey.envPatches.get(macEnv)?.find((p) => p.id === "game-dev")).toEqual({
      ...gameDevWin,
      projectKeys: ["local:vps-secret-path"],
    });
    // Without a writable primary (hosted mode), a read-only key addition is rejected cleanly rather than leaked.
    const hostedNoPrimary = planUpdateSidebarProfile({
      id: "game-dev",
      patch: { projectKeys: ["local:win-game", "local:vps-secret-path"] },
      environments: [
        { environmentId: winEnv, isPrimary: false, writable: true, serverProfiles: [gameDevWin] },
        { environmentId: readOnlyEnv, isPrimary: false, writable: false, serverProfiles: [] },
      ],
      clientProfiles: [],
      projectKeyEnvironments: new Map([
        ["local:win-game", new Set([winEnv])],
        ["local:vps-secret-path", new Set([readOnlyEnv])],
      ]),
    });
    expect(hostedNoPrimary).toBeNull();

    // Mixed-version confirmation rejects an older server that silently drops sidebarProfiles (returning null).
    expect(confirmPersistedSidebarProfiles(null, [gameDevWin])).toBe(false);
    expect(confirmPersistedSidebarProfiles([], [gameDevWin])).toBe(false);
    expect(confirmPersistedSidebarProfiles([gameDevWin], [gameDevWin])).toBe(true);

    // Hosted clients (writable remote, no primary) seed empty drafts onto the writable remote so the editor opens.
    const hostedCreate = planCreateSidebarProfile({
      profile: draft,
      environments: [
        { environmentId: winEnv, isPrimary: false, writable: true, serverProfiles: [gameDevWin] },
      ],
      clientProfiles: [],
    });
    expect(hostedCreate.envPatches.get(winEnv)).toEqual([gameDevWin, draft]);

    // Unmigrated remote servers (serverProfiles === null) are never initialized before their own client migrates.
    const unmigratedRemoteEnv = EnvironmentId.make("win-unmigrated");
    const createTargetingUnmigratedRemote = planCreateSidebarProfile({
      profile: { ...draft, projectKeys: ["local:win-unmigrated-proj"] },
      environments: [
        { environmentId: macEnv, isPrimary: true, writable: true, serverProfiles: [sharedMac] },
        {
          environmentId: unmigratedRemoteEnv,
          isPrimary: false,
          writable: true,
          serverProfiles: null,
        },
      ],
      clientProfiles: [],
      projectKeyEnvironments: new Map([
        ["local:win-unmigrated-proj", new Set([unmigratedRemoteEnv])],
      ]),
    });
    expect(createTargetingUnmigratedRemote.envPatches.has(unmigratedRemoteEnv)).toBe(false);
    expect(createTargetingUnmigratedRemote.envPatches.get(macEnv)?.at(-1)?.projectKeys).toEqual([
      "local:win-unmigrated-proj",
    ]);

    // Deleting a shared profile removes it from both writable environments.
    const deleted = planDeleteSidebarProfile({
      id: "system",
      environments,
      clientProfiles: [sharedMac],
    })!;
    expect(deleted.envPatches.get(macEnv)).toEqual([]);
    expect(deleted.envPatches.get(winEnv)).toEqual([gameDevWin]);

    // Reordering a remote-only profile before a primary profile saves displayOrderIds.
    const reordered = planReorderSidebarProfiles({
      draggedId: "game-dev",
      targetId: "system",
      edge: "before",
      environments,
      clientProfiles: [],
    })!;
    expect(reordered.displayOrderIds).toEqual(["game-dev", "system"]);
    const afterReorder = mergeMultiEnvironmentSidebarProfiles({
      environments,
      clientProfiles: [],
      displayOrderIds: reordered.displayOrderIds,
    });
    expect(afterReorder.profiles.map((p) => p.id)).toEqual(["game-dev", "system"]);
  });
});
