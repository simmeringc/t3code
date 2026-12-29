import { describe, expect, it } from "vite-plus/test";
import { mSource, type Msg } from "gt-react";

import {
  filterAvailableSettingsSearchItems,
  getSettingsSearchTargetScope,
  isSettingsSearchScopeAvailable,
  movedSettingsPath,
  searchSettings,
  settingsNavGroups,
  SETTINGS_NAV_LABELS,
  SETTINGS_SECTION_LABELS,
  type SettingsSearchItem,
} from "./settingsSearch";

const ITEMS: ReadonlyArray<SettingsSearchItem> = [
  {
    id: "word-wrap",
    title: "Word wrap",
    to: "/settings/general",
    searchTerms: ["long lines in code previews"],
  },
  {
    id: "network-access",
    title: "Network access",
    to: "/settings/access",
    searchTerms: ["remote pairing backend"],
  },
  {
    id: "providers",
    title: "Providers",
    to: "/settings/providers",
    searchTerms: ["claude codex agents"],
  },
  {
    id: "provider-updates",
    title: "Update checks",
    to: "/settings/general",
  },
  {
    id: "automatic-updates",
    title: "Automatic updates",
    to: "/settings/general",
  },
];

describe("searchSettings", () => {
  it("finds chat alignment in Appearance by the transcript or its anchor", () => {
    for (const query of [
      "off-center transcript",
      "sidebar center",
      "window",
      "lane layout",
      "canvas",
    ]) {
      expect(searchSettings(query)).toContainEqual(
        expect.objectContaining({ id: "chat-alignment", to: "/settings/appearance" }),
      );
    }
  });

  it("finds folder controls through their always-visible parent and sidebar actions in General", () => {
    for (const [query, id] of [
      ["boring thread groups", "boring-sidebar-thread-groups"],
      ["boring manual thread order", "boring-sidebar-manual-order"],
      ["float grouped threads", "boring-sidebar-float-grouped-on-state-change"],
      ["float project threads", "boring-sidebar-float-on-state-change"],
    ] as const) {
      expect(searchSettings(query)).toContainEqual(
        expect.objectContaining({ id, to: "/settings/labs", targetId: "boring-sidebar" }),
      );
    }
    expect(searchSettings("sidebar undo")).toContainEqual(
      expect.objectContaining({ id: "sidebar-persistent-movement-undo", to: "/settings/general" }),
    );
    expect(searchSettings("workspace switcher")).toContainEqual(
      expect.objectContaining({ id: "sidebar-profiles", to: "/settings/general" }),
    );
    expect(searchSettings("drag projects")).toContainEqual(
      expect.objectContaining({ id: "project-order", to: "/settings/general" }),
    );
    expect(searchSettings("boring tint")).toContainEqual(
      expect.objectContaining({ id: "thread-group-tint", to: "/settings/labs" }),
    );
  });

  it("finds all CI controls under Diffs & pull requests", () => {
    const results = searchSettings("CI & deploys");
    for (const id of ["ci-status-polling", "ci-status-deployments", "ci-status-other-repos"]) {
      expect(results).toContainEqual(expect.objectContaining({ id, to: "/settings/diffs" }));
    }
  });

  it("matches titles, sections, and remembered setting details", () => {
    expect(searchSettings("word", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    expect(searchSettings("network", ITEMS).map((item) => item.id)).toEqual(["network-access"]);
    expect(searchSettings("sharing", ITEMS).map((item) => item.id)).toEqual(["network-access"]);
    expect(searchSettings("claude", ITEMS).map((item) => item.id)).toEqual(["providers"]);
    expect(searchSettings("long lines", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    const spanish = (message: string | Msg) =>
      message === "Word wrap" ? "Ajuste de línea" : mSource(message);
    expect(searchSettings("ajuste", ITEMS, spanish).map((item) => item.id)).toEqual(["word-wrap"]);
    const sourceControlItems: ReadonlyArray<SettingsSearchItem> = [
      { id: "commit-style", title: "Commit style", to: "/settings/source-control" },
    ];
    for (const [section, nav] of [
      ["Versionshantering och ärenden", "Versioner och ärenden"],
      ["Page title", "Navigation: localized suffix"],
    ] as const) {
      const translate = (message: string | Msg) =>
        message === SETTINGS_NAV_LABELS["/settings/source-control"]
          ? nav
          : message === SETTINGS_SECTION_LABELS["/settings/source-control"]
            ? section
            : mSource(message);
      for (const query of [section, nav]) {
        expect(
          searchSettings(query, sourceControlItems, translate).map((item) => item.id),
          query,
        ).toEqual(["commit-style"]);
      }
    }
    for (const query of ["fallback", "fallback agent", "fallback model"]) {
      expect(searchSettings(query)[0]).toMatchObject({
        id: "fallback-model",
        to: "/settings/threads",
        scope: "environment-defaults",
      });
    }
  });

  it("finds settings by the section heading they sit under", () => {
    const ids = (query: string) => searchSettings(query).map((item) => item.id);
    expect(ids("creation")).toEqual(
      expect.arrayContaining([
        "storage-worktrees-location",
        "worktree-submodules",
        "start-from-origin",
      ]),
    );
    expect(ids("confirmations")).toEqual(
      expect.arrayContaining(["unpin-confirmation", "terminal-close-confirmation"]),
    );
    expect(ids("display")).toEqual(
      expect.arrayContaining(["usage-limits-show-used", "language", "time-format"]),
    );
    expect(ids("updates")).toEqual(
      expect.arrayContaining(["provider-update-checks", "continue-threads-after-server-update"]),
    );
    const german = (message: string | Msg) =>
      mSource(message) === "Background activity" ? "Hintergrundaktivität" : mSource(message);
    for (const query of ["Background activity", "Hintergrundaktivität"]) {
      expect(searchSettings(query, undefined, german).map((item) => item.id)).toEqual([
        "background-activity",
        "keep-awake-while-agents-work",
        "git-fetch-interval",
      ]);
    }
    expect(ids("microphone shortcut")).toContain("dictation-shortcut-mode");
    expect(ids("recognition")).toEqual(
      expect.arrayContaining([
        "speech-translate-to-english",
        "speech-silence-filtering",
        "remove-filler-words",
        "speech-streaming",
        "speech-hardware",
      ]),
    );
    expect(ids("opening threads")).toEqual(["open-threads-at-last-user-message"]);
    expect(ids("checkouts")).toContain("project-overview");
    expect(ids("browsing")).toEqual(
      expect.arrayContaining([
        "browser-profiles",
        "browser-default-profile",
        "browser-link-target",
        "browser-auto-show-floating-preview",
        "browser-search-engine",
        "browser-default-viewport",
        "browser-default-zoom",
        "browser-default-appearance",
      ]),
    );
  });

  it("matches query words across fields and ranks the strongest result first", () => {
    expect(searchSettings("pairing remote", ITEMS).map((item) => item.id)).toEqual([
      "network-access",
    ]);
    expect(
      searchSettings("remote pairing")
        .slice(0, 2)
        .map((item) => item.id),
    ).toEqual(["network-access", "connections-environment"]);
  });

  it("hides settings whose controls are unavailable", () => {
    const available = filterAvailableSettingsSearchItems({
      hasCloudPublicConfig: false,
      hasEnvironment: false,
      hasProviderSettingsEnvironment: false,
      canManageLocalBackend: false,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: false,
    });

    const gatedIds = new Set<string>([
      "follow-change-request-templates",
      "git-fetch-interval",
      "network-access",
      "publish-agent-activity",
      "provider-health-check-interval",
      "source-control-writer-model",
      "review-guide-model",
      "review-guide-instructions",
      "source-control-writing-style",
      "t3-connect",
      "hold-webhooks-while-offline",
      "tailscale-https",
      "wsl-backend",
      "auto-settle-inactive-threads",
      "auto-settle-merged-threads",
      "days-before-auto-settle",
      "linked-environments",
      "agent-feedback",
    ]);
    expect(available.map((item) => item.id).filter((id) => gatedIds.has(id))).toEqual([]);
  });

  it("finds keybinding commands by label, command id, and default key", () => {
    expect(searchSettings("toggle sidebar")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("sidebar.toggle")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("mod+b")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("copy link")[0]).toMatchObject({
      id: "keybinding-thread.copyReference",
      to: "/settings/keybindings",
    });
  });

  it("opens Labs search results under All environments", () => {
    const labsItems = filterAvailableSettingsSearchItems({
      hasCloudPublicConfig: true,
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      canManageLocalBackend: true,
      isWslSettingsRowVisible: true,
      hasThreadAutoSettlement: true,
      hasPrimaryEnvironment: true,
      managedTunnelActive: true,
      hasPeerLinkHost: true,
      hasFastWorktreeCheckoutEnvironment: true,
      hasAgentFeedbackEnvironment: true,
      hasTextGeneratorsEnvironment: true,
      hasSecretProvidersEnvironment: true,
    }).filter((item) => item.to === "/settings/labs");

    const blockedInAllScope = labsItems
      .filter(
        (item) =>
          !isSettingsSearchScopeAvailable(getSettingsSearchTargetScope(item.id)!.scope, "all"),
      )
      .map((item) => item.id);

    expect(blockedInAllScope).toEqual(["worktree-fast-checkout"]);
  });

  it("opens commit and pull request writing targets from project and checkout scopes", () => {
    for (const id of ["source-control-writing-style", "follow-change-request-templates"]) {
      const scope = getSettingsSearchTargetScope(id)!.scope;
      expect(isSettingsSearchScopeAvailable(scope, "project")).toBe(true);
      expect(isSettingsSearchScopeAvailable(scope, "checkout")).toBe(true);
    }
  });

  it("finds the session switch and all Zen preferences in Appearance", () => {
    for (const [query, id] of [
      ["focus mode", "zen-mode"],
      ["zen mode scope", "zen-mode-scope"],
      ["enter full screen in zen mode", "zen-mode-full-screen"],
      ["expand chat width in zen mode", "zen-mode-expand-chat"],
    ] as const) {
      expect(searchSettings(query)[0]).toMatchObject({ id, to: "/settings/appearance" });
    }
  });

  it("exposes dedicated Usage settings and Live Ports appearance settings in nav, search, and redirects", () => {
    const navPaths = settingsNavGroups(false).flatMap((group) => group.paths);
    expect(navPaths).toContain("/settings/usage");
    expect(movedSettingsPath("/settings/general", "usage-limits-show-used")).toBe(
      "/settings/usage",
    );
    expect(movedSettingsPath("/settings/general", "thread-details-usage-all-providers")).toBe(
      "/settings/usage",
    );
    expect(searchSettings("active pace hours")[0]).toMatchObject({
      id: "usage-active-hours",
      to: "/settings/usage",
    });
    expect(searchSettings("usage history retention")[0]).toMatchObject({
      id: "usage-history-retention",
      to: "/settings/usage",
      scope: "environment-defaults",
    });
    expect(searchSettings("tcp port discovery")[0]).toMatchObject({
      id: "live-ports-tcp-discovery",
      to: "/settings/appearance",
    });
    expect(searchSettings("phone alerts when away")[0]?.id).toBe("mobile-push-idle-seconds");
    expect(searchSettings("while at your desk, pause")[0]?.id).toBe("mobile-push-idle-scope");
    expect(searchSettings("mobile alerts when away")[0]).toMatchObject({
      id: "mobile-push-idle-seconds",
      to: "/settings/general",
    });
    expect(searchSettings("mobile idle gate scope")[0]).toMatchObject({
      id: "mobile-push-idle-scope",
      to: "/settings/general",
    });
  });
});
