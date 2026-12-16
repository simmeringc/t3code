import {
  ClientSettingsSchema,
  DEFAULT_CLIENT_SETTINGS,
  type ClientSettings,
} from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
  getClientSettings,
  updateClientSettings,
} from "../../hooks/useSettings";
import { legacyProjectCwdPreferenceKey, useUiStateStore } from "../../uiStateStore";
import {
  clearManualProjectOrder,
  commitManualProjectOrder,
  dropProjectAtEdge,
  getEffectiveManualProjectOrder,
  moveProjectInSection,
  resolveEffectiveManualProjectOrder,
  restoreManualProjectOrderSnapshot,
} from "./boringProjectOrder";

const legacySchema = Schema.Struct({
  sidebarProjectSortOrder: ClientSettingsSchema.fields.sidebarProjectSortOrder,
});
const encodeLegacy = Schema.encodeSync(legacySchema);
const decodeLegacy = Schema.decodeSync(legacySchema);
const encodeCurrent = Schema.encodeSync(ClientSettingsSchema);
const decodeCurrent = Schema.decodeSync(ClientSettingsSchema);

const group = (key: string, section: "pinned" | "open" | "archived" = "open") => ({
  pinned: section === "pinned",
  archived: section === "archived",
  memberProjects: [{ physicalProjectKey: key, workspaceRoot: "/" + key }],
});
const groups = [group("a"), group("b"), group("c")];

it("resolves legacy paths only for loaded projects and preserves offline slots", () => {
  const offline = legacyProjectCwdPreferenceKey("/offline");
  const saved = [legacyProjectCwdPreferenceKey("/a"), "offline:key", "a", "b", offline, "c"];
  expect(moveProjectInSection(groups, 1, "up", saved)).toEqual([
    "b",
    "offline:key",
    "a",
    offline,
    "c",
  ]);
  expect(moveProjectInSection(groups, 1, "down", saved)).toEqual([
    "a",
    "offline:key",
    "c",
    offline,
    "b",
  ]);
});

it("keeps each section in its slots and stops at its boundaries", () => {
  const mixed = [
    group("p", "pinned"),
    group("a"),
    group("q", "pinned"),
    group("b"),
    group("r", "archived"),
  ];
  expect(moveProjectInSection(mixed, 1, "up", [])).toBeNull();
  expect(moveProjectInSection(mixed, 3, "down", [])).toBeNull();
  expect(moveProjectInSection(mixed, 4, "up", [])).toBeNull();
  expect(moveProjectInSection(mixed, 1, "down", [])).toEqual(["p", "b", "q", "a", "r"]);
  expect(moveProjectInSection(mixed, 2, "up", [])).toEqual(["q", "a", "p", "b", "r"]);
  expect(dropProjectAtEdge(mixed, 0, 1, "after", [])).toBeNull();
});

it("applies both drop edges in either direction and ignores unchanged drops", () => {
  expect(dropProjectAtEdge(groups, 0, 2, "before", [])).toEqual(["b", "a", "c"]);
  expect(dropProjectAtEdge(groups, 0, 2, "after", [])).toEqual(["b", "c", "a"]);
  expect(dropProjectAtEdge(groups, 2, 0, "before", [])).toEqual(["c", "a", "b"]);
  expect(dropProjectAtEdge(groups, 2, 0, "after", [])).toEqual(["a", "c", "b"]);
  expect(dropProjectAtEdge(groups, 1, 2, "before", [])).toBeNull();
  expect(dropProjectAtEdge(groups, 0, 0, "after", [])).toBeNull();
});

describe("device project order", () => {
  const save = vi.fn<(settings: ClientSettings) => Promise<void>>();
  beforeEach(() => {
    save.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal("window", { desktopBridge: { setClientSettings: save } });
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    useUiStateStore.setState({ projectOrder: ["legacy"] });
  });

  afterEach(() => {
    __resetClientSettingsPersistenceForTests();
    useUiStateStore.setState({ projectOrder: [] });
    vi.unstubAllGlobals();
  });

  it("migrates the effective legacy order with the sort mode in one write and restores both", async () => {
    expect(getEffectiveManualProjectOrder()).toEqual(["legacy"]);
    const snapshot = await commitManualProjectOrder(["b", "a"]);
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        sidebarProjectSortOrder: "manual",
        sidebarManualProjectOrder: ["b", "a"],
      }),
    );
    expect(useUiStateStore.getState().projectOrder).toEqual(["b", "a"]);
    expect(await restoreManualProjectOrderSnapshot(snapshot)).toBe(true);
    expect(getClientSettings()).toMatchObject({
      sidebarProjectSortOrder: DEFAULT_CLIENT_SETTINGS.sidebarProjectSortOrder,
      sidebarManualProjectOrder: ["legacy"],
    });
    expect(useUiStateStore.getState().projectOrder).toEqual(["legacy"]);
  });

  it("rejects stale and replayed restores but allows consecutive undo in reverse order", async () => {
    const first = await commitManualProjectOrder(["b", "a"]);
    const second = await commitManualProjectOrder(["a", "b"]);
    expect(second.generation).toBeGreaterThan(first.generation);
    expect(await restoreManualProjectOrderSnapshot(first)).toBe(false);
    expect(getEffectiveManualProjectOrder()).toEqual(["a", "b"]);
    expect(await restoreManualProjectOrderSnapshot(second)).toBe(true);
    expect(await restoreManualProjectOrderSnapshot(second)).toBe(false);
    expect(await restoreManualProjectOrderSnapshot(first)).toBe(true);
    const third = await commitManualProjectOrder(["a", "b"]);
    expect(third.generation).toBeGreaterThan(second.generation);
    expect(await restoreManualProjectOrderSnapshot(second)).toBe(false);
    await updateClientSettings({ sidebarProjectSortOrder: "created_at" });
    expect(await restoreManualProjectOrderSnapshot(third)).toBe(false);
  });

  it("uses the saved order when the legacy mirror disagrees on a drag", async () => {
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      sidebarManualProjectOrder: ["a", "remote:offline", "b", "c"],
    });
    await useUiStateStore.getState().reorderProjects(groups, 1, 0);
    expect(getEffectiveManualProjectOrder()).toEqual(["b", "remote:offline", "a", "c"]);
    expect(useUiStateStore.getState().projectOrder).toEqual(getEffectiveManualProjectOrder());
  });

  it("does not resurrect legacy keys after reset, including on the next drag", async () => {
    const snapshot = await commitManualProjectOrder(["b", "a"]);
    await clearManualProjectOrder();
    expect(useUiStateStore.getState().projectOrder).toEqual([]);
    expect(getClientSettings().sidebarProjectSortOrder).toBe(
      DEFAULT_CLIENT_SETTINGS.sidebarProjectSortOrder,
    );
    useUiStateStore.setState({ projectOrder: ["stale"] });
    expect(getEffectiveManualProjectOrder()).toEqual([]);
    expect(await restoreManualProjectOrderSnapshot(snapshot)).toBe(false);
    await useUiStateStore.getState().reorderProjects(groups, 0, 2);
    expect(getEffectiveManualProjectOrder()).toEqual(["b", "c", "a"]);
  });

  it("recovers the mirror after an older client rewrites settings without the order field", async () => {
    await commitManualProjectOrder(["remote:b", "local:a"]);
    for (const expected of [["remote:b", "local:a"], []]) {
      if (!expected.length) await clearManualProjectOrder();
      const encoded = encodeCurrent(getClientSettings());
      const rewritten = encodeLegacy(decodeLegacy(encoded));
      const upgraded = decodeCurrent(rewritten);
      expect(upgraded.sidebarManualProjectOrder).toBeNull();
      expect(
        resolveEffectiveManualProjectOrder(
          upgraded.sidebarManualProjectOrder,
          useUiStateStore.getState().projectOrder,
        ),
      ).toEqual(expected);
    }
  });
});
