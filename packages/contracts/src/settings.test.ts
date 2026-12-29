import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import { DEFAULT_READ_ALOUD_SETTINGS } from "./readAloud.ts";
import { type CommandId, ProjectId } from "./baseSchemas.ts";
import {
  ProviderDriverKind,
  ProviderInstanceEnvironment,
  ProviderInstanceId,
} from "./providerInstance.ts";
import {
  ClientSettingsSchema,
  ClaudeSettings,
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_UNIFIED_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  requiredScopesForProjectMutation,
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  resolveReportedProviderEnabled,
  ServerSettings,
  ServerSettingsPatch,
  withIdleCompaction,
} from "./settings.ts";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const encodeClientSettings = Schema.encodeSync(ClientSettingsSchema);
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const encodeProviderInstanceEnvironment = Schema.encodeSync(ProviderInstanceEnvironment);
const decodeProviderInstanceEnvironment = Schema.decodeSync(ProviderInstanceEnvironment);
// The environment variable shape builds released before secret references decode.
const decodeStringOnlyEnvironment = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({ name: Schema.String, value: Schema.String, sensitive: Schema.Boolean }),
  ),
);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
const encodeServerSettingsPatch = Schema.encodeSync(ServerSettingsPatch);
const decodeClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);

describe("storage cleanup settings", () => {
  it("keeps cleanup disabled for existing installations", () => {
    expect(decodeServerSettings({}).worktreeCleanup).toBeNull();
    expect(decodeServerSettings({}).storageCleanup).toEqual({
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: false,
      worktreeOnDelete: false,
      worktreeUnchanged: false,
      worktreeKeepWhen: "uncommitted-changes",
      browserArtifactsAfterDays: null,
      logsAfterDays: null,
    });
  });

  it("decodes older custom rules with the default local-file policy", () => {
    const settings = decodeServerSettings({
      worktreeCleanup: {
        mode: "custom",
        rules: {
          worktreeAfterDays: 8,
          worktreeOnMerge: false,
          worktreeOnDelete: false,
          worktreeUnchanged: false,
        },
      },
    });
    expect(settings.worktreeCleanup).toMatchObject({
      rules: { worktreeKeepWhen: "uncommitted-changes" },
    });
    expect(
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } }),
    ).toEqual({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } });
    expect(() =>
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "unknown" } }),
    ).toThrow();
  });
});

describe("ServerSettings secret providers", () => {
  it("stores a provider environment secret reference in a layout older builds still decode", () => {
    const providerInstances = (secret: unknown) => ({
      codex: {
        driver: "codex",
        environment: [
          { name: "OPENAI_API_KEY", sensitive: true, value: "", secret },
          { name: "BASE_URL", value: "https://example.test" },
        ],
      },
    });
    const secret = { provider: "personal", reference: "op://Private/OpenAI/credential" };
    const environment = decodeServerSettings({ providerInstances: providerInstances(secret) })
      .providerInstances[ProviderInstanceId.make("codex")]?.environment;
    expect(environment).toEqual([
      { name: "OPENAI_API_KEY", value: secret, sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    const encoded = encodeProviderInstanceEnvironment(environment ?? []);
    expect(encoded).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true, secret },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);
    expect(decodeProviderInstanceEnvironment(encoded)).toEqual(environment);
    expect(decodeStringOnlyEnvironment(encoded)).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    for (const invalid of [
      { provider: "My Vault", reference: "op://a/b/c" },
      { provider: "personal", reference: " " },
      { provider: "personal", reference: "op://Private/OpenAI\n/credential" },
      { provider: "personal", reference: "x".repeat(1025) },
    ]) {
      expect(() =>
        decodeServerSettings({ providerInstances: providerInstances(invalid) }),
      ).toThrow();
    }
  });
});

describe("custom model settings", () => {
  const capabilities = {
    optionDescriptors: [
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [{ id: "high", label: "High", isDefault: true }],
      },
    ],
  };

  it("accepts legacy bare slugs alongside full entries", () => {
    const decoded = decodeClaudeSettings({
      customModels: ["bare-slug", { slug: "named", name: "Named", capabilities }],
    });
    expect(decoded.customModels).toEqual([
      "bare-slug",
      { slug: "named", name: "Named", capabilities },
    ]);
  });
});

describe("resolveIdleCompaction", () => {
  it("lets a Claude instance override the global default", () => {
    const settings = decodeServerSettings({
      idleCompaction: "off",
      providerInstances: {
        claude_work: { driver: "claudeAgent", config: { idleCompaction: "onReturn" } },
        claude_personal: { driver: "claudeAgent" },
      },
    });
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_work"))).toBe(
      "onReturn",
    );
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_personal"))).toBe("off");
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claudeAgent"))).toBe("off");
  });

  it("keeps the legacy switch a boolean, as shipped clients decode it", () => {
    const encode = Schema.encodeSync(Schema.toCodecJson(ServerSettings));
    for (const mode of ["onReturn", "beforeCacheExpires", "off"] as const) {
      const encoded = encode(withIdleCompaction(DEFAULT_SERVER_SETTINGS, mode)) as {
        readonly compactIdleThreads: unknown;
        readonly idleCompaction: unknown;
      };
      expect(encoded.compactIdleThreads).toBe(mode === "beforeCacheExpires");
      expect(encoded.idleCompaction).toBe(mode);
    }
  });
});

it("defaults older clients to window alignment and round-trips only supported anchors", () => {
  expect(decodeClientSettings({}).chatAlignment).toBe("window");
  for (const chatAlignment of ["window", "lane", "canvas"]) {
    expect(encodeClientSettings(decodeClientSettings({ chatAlignment })).chatAlignment).toBe(
      chatAlignment,
    );
  }
  expect(() => decodeClientSettings({ chatAlignment: "unknown" })).toThrow();
});

describe("ClientSettings quit confirmation", () => {
  it.each([
    [true, "hold"],
    [false, "direct"],
  ] as const)("migrates the legacy %s value to %s", (legacyValue, mode) => {
    const settings = decodeClientSettings({ confirmQuit: legacyValue });

    expect(settings.confirmQuit).toBe(mode);
    expect(encodeClientSettings(settings).confirmQuit).toBe(mode);
  });
});

describe("provider enabled defaults", () => {
  it("resolves instance enabled state with explicit false winning", () => {
    const cursor = ProviderDriverKind.make("cursor");
    const codex = ProviderDriverKind.make("codex");
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: {} })).toBe(false);
    expect(resolveProviderInstanceEnabled({ driver: codex, config: {} })).toBe(true);
    expect(
      resolveProviderInstanceEnabled({ driver: ProviderDriverKind.make("ollama"), config: {} }),
    ).toBe(true);
    expect(resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: {} })).toBe(
      true,
    );
    expect(resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: {} })).toBe(
      false,
    );
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: { enabled: true } })).toBe(
      true,
    );
    expect(
      resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: { enabled: false } }),
    ).toBe(false);
    expect(
      resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: { enabled: true } }),
    ).toBe(false);
  });
});

describe("ServerSettings.sourceControlWritingStyle", () => {
  it.each([
    { legacy: "", mode: "repo_conventions", customInstructions: "" },
    {
      legacy: "  Prefer concise wording.\nKeep issue references.  ",
      mode: "custom",
      customInstructions: "Prefer concise wording.\nKeep issue references.",
    },
  ])("normalizes legacy writing style $legacy in snapshots only", ({ legacy, ...expected }) => {
    const style = { ...expected, followChangeRequestTemplates: true };
    for (const [input, normalized] of [
      [{ sourceControlWritingStyle: legacy }, { sourceControlWritingStyle: style }],
      [
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: legacy } } },
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: style } } },
      ],
    ] as const) {
      const settings = decodeServerSettings(input);
      expect(settings).toMatchObject(normalized);
      expect(encodeServerSettings(settings)).toMatchObject(normalized);
      expect(() => decodeServerSettingsPatch(input)).toThrow();
    }
  });
});

const decodeDeviceHostSettings = Schema.decodeSync(ServerSettings);

it("validates remote device hosts and rejects ambiguous host ids", () => {
  const host = { id: "mini", label: "Mac mini", target: "user@mini", port: 2222 };
  // Hosts saved before Expo hosts existed have no `kind`; they are SSH hosts.
  expect(decodeDeviceHostSettings({ deviceHosts: [host] }).deviceHosts).toEqual([
    { kind: "ssh", ...host },
  ]);
  expect(() => decodeDeviceHostSettings({ deviceHosts: [host, host] })).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, id: "local" }] })).toThrow();
  expect(() =>
    decodeDeviceHostSettings({ deviceHosts: [{ ...host, target: "-oProxyCommand=bad" }] }),
  ).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, port: 0 }] })).toThrow();
});

describe("ServerSettings project overrides across versions", () => {
  it("sends back an override key from a newer server when an older client edits the entry", () => {
    const projectId = ProjectId.make("project-a");
    // As an older client reads a newer server's settings, with one key it does not know.
    const entry = decodeServerSettings({
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, addedByNewerServer: { mode: "kept" } },
      },
    }).projectSettingsOverrides[projectId];

    const sent = encodeServerSettingsPatch({
      projectSettingsOverrides: { [projectId]: { ...entry, defaultAutoPull: false } },
    });

    expect(decodeServerSettingsPatch(sent).projectSettingsOverrides?.[projectId]).toEqual({
      defaultAutoPull: false,
      addedByNewerServer: { mode: "kept" },
    });
  });
});

describe("resolveReportedProviderEnabled", () => {
  const instanceId = ProviderInstanceId.make("grok");
  const projectId = ProjectId.make("project-a");
  const grok = { driver: ProviderDriverKind.make("grok"), enabled: true };
  const settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: { [instanceId]: grok },
  };
  // Older servers omit `availability`.
  const live = {
    instanceId,
    driver: "grok",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
  };

  it("keeps a legacy Grok an older server still runs selectable", () => {
    expect(resolveReportedProviderEnabled(settings, null, live)).toBe(true);
    expect(
      resolveReportedProviderEnabled(settings, null, { ...live, auth: { status: "unknown" } }),
    ).toBe(true);
    expect(
      resolveReportedProviderEnabled(settings, null, {
        ...live,
        auth: { status: "unauthenticated" },
      }),
    ).toBe(false);
    expect(
      resolveReportedProviderEnabled(settings, null, {
        ...live,
        installed: false,
        availability: "unavailable",
      }),
    ).toBe(false);
  });

  it("still honors every off switch for a live legacy Grok", () => {
    const off = (instance: ServerSettings["providerInstances"][ProviderInstanceId]) =>
      resolveReportedProviderEnabled(
        { ...settings, providerInstances: { [instanceId]: instance } },
        null,
        live,
      );
    expect(off({ ...grok, enabled: false })).toBe(false);
    expect(off({ driver: grok.driver, config: { enabled: false } })).toBe(false);
    expect(
      resolveReportedProviderEnabled(
        {
          ...settings,
          projectSettingsOverrides: {
            [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
          },
        },
        projectId,
        live,
      ),
    ).toBe(false);
  });
});

describe("resolveProjectProviderInstanceEnabled", () => {
  const projectId = "project-a" as ProjectId;
  const instanceId = ProviderInstanceId.make("codex_work");

  it("lets a project disable an instance the machine enabled", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    };
    expect(resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)).toBe(false);
  });
});

describe("requiredScopesForProjectMutation", () => {
  it("adds the settings scope only when a mutation carries scripts", () => {
    const projectId = "project-1" as ProjectId;
    const commandId = "command-1" as CommandId;
    expect(
      requiredScopesForProjectMutation({ type: "project.update", commandId, projectId }),
    ).toEqual(["orchestration:operate"]);
    expect(
      requiredScopesForProjectMutation({
        type: "project.update",
        commandId,
        projectId,
        scripts: [],
      }),
    ).toEqual(["orchestration:operate", "settings:write"]);
  });
});

describe("server model preferences", () => {
  it("distinguishes unmigrated lists from deliberately cleared lists", () => {
    expect(decodeServerSettings({})).toMatchObject({
      favorites: null,
      providerModelPreferences: null,
    });
    const input = { favorites: [], providerModelPreferences: {} };
    expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
    expect(decodeServerSettingsPatch(input)).toEqual(input);
  });
});

it.each(["chatgpt", "openai"])(
  "disables retired %s read aloud without resetting other preferences",
  (provider) => {
    const settings = decodeClientSettings({
      speechCorrectionWord: "correct",
      readAloud: {
        ...DEFAULT_READ_ALOUD_SETTINGS,
        provider,
        speed: 1.25,
        backgroundPlayback: false,
      },
    });
    expect(settings.readAloud).toEqual({
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "off",
      speed: 1.25,
      backgroundPlayback: false,
    });
    expect(settings.speechCorrectionWord).toBe("correct");
  },
);

it("enables CI status preferences for older clients and preserves opt-outs", () => {
  const defaults = {
    ciStatusPollingEnabled: true,
    ciStatusShowDeployments: true,
    ciStatusShowOtherRepos: true,
  };
  expect(DEFAULT_CLIENT_SETTINGS).toMatchObject(defaults);
  expect(DEFAULT_UNIFIED_SETTINGS).toMatchObject(defaults);
  expect(decodeClientSettings({})).toMatchObject(defaults);
  for (const key of Object.keys(defaults)) {
    const choices = { ...defaults, [key]: false };
    expect(encodeClientSettings(decodeClientSettings(choices))).toMatchObject(choices);
  }
});

it("defaults Zen preferences without persisting the session", () => {
  const defaults = {
    zenModeScope: "sidebars-and-right-panel",
    zenModeExpandChat: false,
    zenModeFullScreen: true,
  };
  expect(DEFAULT_CLIENT_SETTINGS).toMatchObject(defaults);
  expect(DEFAULT_UNIFIED_SETTINGS).toMatchObject(defaults);
  expect(decodeClientSettings({})).toMatchObject(defaults);
  for (const zenModeScope of ["sidebars", "sidebars-and-right-panel", "all"]) {
    const choices = { zenModeScope, zenModeExpandChat: true, zenModeFullScreen: false };
    const encoded = encodeClientSettings(decodeClientSettings({ ...choices, zenModeActive: true }));
    expect(encoded).toMatchObject(choices);
    expect(encoded).not.toHaveProperty("zenModeActive");
  }
  expect(() => decodeClientSettings({ zenModeScope: "unknown" })).toThrow();
});

describe("usage and live ports client settings", () => {
  it("provides defaults and round-trips usage and live port preferences", () => {
    expect(decodeClientSettings({})).toMatchObject({
      threadDetailsUsageShowAllProviders: true,
      threadDetailsUsageShowSubPools: false,
      usageLimitsShowUsed: false,
      usageHeatmapRange: "13w",
      usageActiveHoursStart: 8,
      usageActiveHoursEnd: 24,
      livePortsShowOtherLocalPorts: false,
      livePortsTcpDiscoveryEnabled: false,
      livePortsFavoritePorts: [],
    });
    const custom = decodeClientSettings({
      threadDetailsUsageShowAllProviders: false,
      threadDetailsUsageShowSubPools: true,
      usageHeatmapRange: "53w",
      usageActiveHoursStart: 6,
      usageActiveHoursEnd: 22,
      livePortsShowOtherLocalPorts: true,
      livePortsTcpDiscoveryEnabled: true,
      livePortsFavoritePorts: [3000, 5173],
    });
    expect(encodeClientSettings(custom)).toMatchObject({
      threadDetailsUsageShowAllProviders: false,
      threadDetailsUsageShowSubPools: true,
      usageHeatmapRange: "53w",
      usageActiveHoursStart: 6,
      usageActiveHoursEnd: 22,
      livePortsShowOtherLocalPorts: true,
      livePortsTcpDiscoveryEnabled: true,
      livePortsFavoritePorts: [3000, 5173],
    });
  });
});

it("preserves saved sidebar profiles while disabled and defaults older clients to All projects", () => {
  const defaults = { sidebarProfilesEnabled: true, sidebarProfiles: [] };
  expect(DEFAULT_CLIENT_SETTINGS).toMatchObject(defaults);
  expect(DEFAULT_UNIFIED_SETTINGS).toMatchObject(defaults);
  expect(decodeClientSettings({})).toMatchObject(defaults);
  const profile = { id: "p1", name: "Work", color: "blue", projectKeys: ["local:a", "remote:b"] };
  const saved = { sidebarProfilesEnabled: false, sidebarProfiles: [profile] };
  expect(decodeClientSettings(encodeClientSettings(decodeClientSettings(saved)))).toMatchObject(
    saved,
  );
  for (const invalid of [{ id: "" }, { name: " " }, { color: "unknown" }, { projectKeys: [" "] }]) {
    expect(() => decodeClientSettings({ sidebarProfiles: [{ ...profile, ...invalid }] })).toThrow();
  }
});

it("distinguishes unmigrated and cleared sidebar orders across client versions", () => {
  const defaults = {
    boringSidebarThreadGroups: true,
    boringSidebarManualOrder: true,
    boringSidebarFloatOnStateChange: true,
    boringSidebarFloatGroupedOnStateChange: true,
    sidebarPersistentMovementUndo: true,
    sidebarManualProjectOrder: null,
  };
  expect(decodeClientSettings({})).toMatchObject(defaults);
  const previous = ClientSettingsSchema.mapFields(
    Struct.omit([
      "boringSidebarThreadGroups",
      "boringSidebarManualOrder",
      "boringSidebarFloatOnStateChange",
      "boringSidebarFloatGroupedOnStateChange",
      "sidebarPersistentMovementUndo",
      "sidebarManualProjectOrder",
    ]),
  );
  for (const sidebarManualProjectOrder of [null, [], ["local:a", "remote:b"]]) {
    const choices = {
      boringSidebarEnabled: true,
      boringSidebarThreadGroups: false,
      boringSidebarManualOrder: false,
      boringSidebarFloatOnStateChange: false,
      boringSidebarFloatGroupedOnStateChange: false,
      sidebarPersistentMovementUndo: false,
      sidebarManualProjectOrder,
    };
    const encoded = encodeClientSettings(decodeClientSettings(choices));
    expect(decodeClientSettings({ ...encoded, futureSetting: true })).toMatchObject(choices);
    const downgraded = Schema.decodeSync(previous)(encoded);
    expect(downgraded).not.toHaveProperty("sidebarManualProjectOrder");
    expect(decodeClientSettings(Schema.encodeSync(previous)(downgraded))).toMatchObject({
      ...defaults,
      boringSidebarEnabled: true,
    });
  }
  expect(() => decodeClientSettings({ sidebarManualProjectOrder: [" "] })).toThrow();
});

it("defaults and validates mobilePushIdleSeconds and mobilePushIdleScope on ServerSettings", () => {
  const defaults = decodeServerSettings({});
  expect(defaults.mobilePushIdleSeconds).toBe(0);
  expect(defaults.mobilePushIdleScope).toBe("all");

  const custom = decodeServerSettings({
    mobilePushIdleSeconds: 60,
    mobilePushIdleScope: "completed-only",
  });
  expect(custom.mobilePushIdleSeconds).toBe(60);
  expect(custom.mobilePushIdleScope).toBe("completed-only");

  expect(() => decodeServerSettings({ mobilePushIdleSeconds: -1 })).toThrow();
  expect(() => decodeServerSettings({ mobilePushIdleSeconds: 3601 })).toThrow();
  expect(() => decodeServerSettings({ mobilePushIdleSeconds: 1.5 })).toThrow();
  expect(() => decodeServerSettings({ mobilePushIdleScope: "invalid" })).toThrow();
});
