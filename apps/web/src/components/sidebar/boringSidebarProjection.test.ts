import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  presentThreadShell,
  type EnvironmentThreadShell as Thread,
} from "@t3tools/client-runtime/state/models";
import { PROJECT_FOLDER_PREVIEW_COUNT } from "@t3tools/client-runtime/state/thread-list";
import { quietThreadShellList } from "@t3tools/client-runtime/state/threads";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import { createPrivacyMasker } from "@t3tools/shared/privacyMask";
import * as DateTime from "effect/DateTime";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";
import { makeThreadFixture } from "../../test-fixtures";
import { resolveSidebarFolderDot } from "../Sidebar.logic";
import {
  createBoringFolderProjector,
  createFolderObserver,
  folderGroupDestinations,
  folderGroupSuggestions,
  groupAssignments,
  outlineRowStyle,
  projectBoringFolder,
  sidebarGroupLabel,
  sidebarThreadLabel,
} from "./boringSidebarProjection";
import { buildSidebarOutlines } from "./SidebarThreadGroup";

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const group = {
  id: "shared",
  name: "Private group",
  icon: { kind: "monogram", text: "G", color: "red" },
} as const;
const base = presentThreadShell(local, makeThreadFixture().source);
const manual = { now: Date.parse("2026-06-12T12:00:00Z"), floatOnStateChange: false };
const cap = PROJECT_FOLDER_PREVIEW_COUNT;
const key = (thread: Thread) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
function row(id: string, overrides: Partial<Thread> = {}): Thread {
  return { ...base, id: ThreadId.make(id), title: "Private " + id, ...overrides };
}
function members(id: string, count: number) {
  return Array.from({ length: count }, (_, i) => row(id + i, { group: { ...group, id } }));
}
function input(threads: readonly Thread[], folderKey = "env:1::/tmp/a:b") {
  return {
    folderKey,
    folderRowId: "folder:" + folderKey,
    threads,
    context: [],
    singleProject: true,
    collapsed: false,
    showAll: false,
    collapsedGroups: new Set<string>(),
    routeRowThreadKey: null,
    groupEnabled: true,
    environmentGroupsEnabled: () => true,
    manualOrder: null,
  };
}

describe("Boring folder projection", () => {
  it("offers only live folder groups for suggestions and same-name reuse", () => {
    const target = row("target");
    const localGroup = row("here", { group });
    const other = row("other", {
      projectId: ProjectId.make("other"),
      group: { ...group, id: "other" },
    });
    const settled = row("settled", { group: other.group, settledOverride: "settled" });
    const settings = {
      sidebarProjectGroupingMode: "separate" as const,
      sidebarProjectGroupingOverrides: {},
    };
    expect(folderGroupSuggestions([target, other], [localGroup, other], [], settings)).toEqual([]);
    expect(folderGroupSuggestions([target], [target, other, settled], [], settings)).toEqual([]);
    expect(folderGroupSuggestions([target], [localGroup, other], [], settings)).toEqual([group]);
  });

  it("creates one independent group per folder even with folder groups hidden", () => {
    const targets = [
      row("first"),
      row("second"),
      row("other", { projectId: ProjectId.make("other") }),
    ];
    const settings = {
      sidebarProjectGroupingMode: "separate" as const,
      sidebarProjectGroupingOverrides: {},
      boringSidebarEnabled: true,
      boringSidebarThreadGroups: false,
    };
    let sequence = 0;
    const fresh = () => String(++sequence);
    expect(
      groupAssignments(targets, group, [], settings, fresh).map((change) => change.group.id),
    ).toEqual(["1", "1", "2"]);
    expect(
      groupAssignments(targets, group, [], { ...settings, boringSidebarEnabled: false }, fresh).map(
        (change) => change.group.id,
      ),
    ).toEqual([group.id, group.id, group.id]);
  });

  it("keeps each slice of a shared group independent across paths and scratch folders", () => {
    const a = row("a", { group });
    const b = row("b", { group });
    const left = input([a]);
    const right = input([b], "scratch::/tmp/work space:1");
    const collapsedGroups = new Set(["folder:" + left.folderKey + ":shared"]);
    const [first, second] = [left, right].map(
      (folder) => projectBoringFolder({ ...folder, collapsedGroups }).outlines[0]!,
    );
    expect(first).toMatchObject({
      id: "group:folder:env%3A1%3A%3A%2Ftmp%2Fa%3Ab:shared",
      section: "active",
      members: [a],
      collapsed: true,
      collapseKey: "folder:env:1::/tmp/a:b:shared",
    });
    expect(second).toMatchObject({
      id: "group:folder:scratch%3A%3A%2Ftmp%2Fwork%20space%3A1:shared",
      members: [b],
      collapsed: false,
      collapseKey: "folder:scratch::/tmp/work space:1:shared",
    });
  });
  it("shares order between tree parents, sortable rows and motion", () => {
    const a = row("a", { group }),
      b = row("b", { group }),
      flat = row("flat");
    const folder = input([flat, a, b]);
    const result = projectBoringFolder(folder);
    const [heading] = result.outlines;
    expect(result.sortableIds).toEqual([heading!.id, key(a), key(b), key(flat)]);
    expect(result.items.map((i) => i.navigationParent)).toEqual([
      folder.folderRowId,
      heading!.id,
      heading!.id,
      folder.folderRowId,
    ]);
    expect(result.visibleThreads).toEqual([a, b, flat]);
    expect(projectBoringFolder({ ...folder, threads: [b, a, flat] }).layoutKeyPart).not.toBe(
      result.layoutKeyPart,
    );
  });
  it("interleaves loose rows and whole groups at the preview boundary", () => {
    const loose = Array.from({ length: cap - 1 }, (_, i) =>
      row("flat" + i, { activeOrderKey: "b" + i }),
    );
    const block = members("block", 3).map((thread) => ({ ...thread, activeOrderKey: "m" }));
    const tail = row("tail", { activeOrderKey: "z" });
    const projected = projectBoringFolder({
      ...input([...block, tail, ...loose]),
      manualOrder: manual,
    });
    expect(projected.visibleThreads).toEqual([...loose, ...block]);
    expect(projected.hiddenThreads).toEqual([tail]);
    expect(projected.items[cap - 1]?.kind).toBe("group");
    expect(projected.showMoreCount).toBe(1);
  });

  it("charges one slot for a closed group and never splits an open block", () => {
    const first = members("first", cap - 2);
    const closed = members("closed", cap + 1);
    closed[0] = row("urgent", { group: closed[0]!.group, hasPendingUserInput: true });
    const last = members("last", 4);
    const tail = members("tail", 2);
    const flat = row("flat");
    const folder = {
      ...input([...first, ...closed, ...last, ...tail, flat], "p"),
      collapsedGroups: new Set(["folder:p:closed"]),
    };
    const preview = projectBoringFolder(folder);
    expect(preview.visibleThreads).toEqual([...first, ...last]);
    expect(preview.hiddenThreads).toEqual([...closed, ...tail, flat]);
    expect(resolveSidebarFolderDot(preview.hiddenThreads)).toBe("attention");
    expect(preview.showMoreCount).toBe(3);
    const all = projectBoringFolder({ ...folder, showAll: true });
    expect(all.canShowLess).toBe(true);
    expect(all.showMoreCount).toBe(0);
    expect(all.hiddenThreads).toEqual(closed);
    expect(all.visibleThreads).toEqual([...first, ...last, ...tail, flat]);
  });
  it("keeps a route in a closed group beyond the cap without leaking its siblings", () => {
    const first = members("first", cap);
    const tail = members("tail", 3);
    const active = tail[1]!;
    const flat = row("flat");
    const folder = {
      ...input([...first, ...tail, flat], "p"),
      routeRowThreadKey: key(active),
      collapsedGroups: new Set(["folder:p:tail"]),
    };
    const result = projectBoringFolder(folder);
    expect(result.visibleThreads).toEqual([...first, active]);
    expect(result.showMoreCount).toBe(1);
    expect(result.outlines.at(-1)).toMatchObject({ active: true, collapsed: true });
    expect(result.items.at(-1)?.navigationParent).toBe(result.outlines.at(-1)?.id);
    expect(outlineRowStyle(result.outlines.at(-1), active, true, true).lastInGroup).toBe(true);
    const closed = projectBoringFolder({ ...folder, collapsed: true, showAll: true });
    expect(closed.visibleThreads).toEqual([]);
    expect(closed.hiddenThreads).toEqual([...first, ...tail, flat]);
    expect(closed.items).toEqual([]);
    expect(closed.outlines).toEqual([]);
    expect(closed.canShowLess).toBe(false);
    const closedFlat = projectBoringFolder({
      ...folder,
      routeRowThreadKey: key(flat),
      collapsed: true,
    });
    expect(closedFlat.visibleThreads).toEqual([]);
    expect(closedFlat.hiddenThreads).toEqual([...first, ...tail, flat]);
    expect(closedFlat.items).toEqual([]);
    expect(projectBoringFolder({ ...folder, routeRowThreadKey: key(flat) }).visibleThreads).toEqual(
      [...first, flat],
    );
    expect(projectBoringFolder({ ...folder, collapsedGroups: new Set() }).visibleThreads).toEqual([
      ...first,
      ...tail,
    ]);
  });
  it("keeps icon tint, end rounding, privacy aliases and project icon visibility consistent", () => {
    const a = row("a", { group }),
      b = row("b", { group });
    const outline = projectBoringFolder(input([a, b])).outlines[0]!;
    expect(outlineRowStyle(outline, a, true, true)).toEqual({
      groupTint: "red",
      lastInGroup: false,
      hideProjectIcon: true,
    });
    expect(outlineRowStyle(outline, b, false, false)).toEqual({
      groupTint: undefined,
      lastInGroup: true,
      hideProjectIcon: false,
    });
    const mask = createPrivacyMasker({ enabled: true, maskPaths: true });
    expect(sidebarGroupLabel(mask, outline.group)).toBe(mask.group(group.name, group.id));
    expect(sidebarGroupLabel(mask, outline.group)).not.toBe(group.name);
    expect(sidebarThreadLabel(mask, a)).not.toBe(a.title);
    expect(sidebarThreadLabel(mask, a)).not.toBe(
      sidebarThreadLabel(mask, { ...a, environmentId: remote }),
    );
    expect(sidebarThreadLabel(createPrivacyMasker({ enabled: false, maskPaths: false }), a)).toBe(
      a.title,
    );
  });
  it.each([null, manual])(
    "honors each machine and the client switch without changing membership (%o)",
    (manualOrder) => {
      const a = row("a", { group }),
        b = row("b", { group, environmentId: remote });
      const folder = {
        ...input([b, a]),
        manualOrder,
        environmentGroupsEnabled: (id: EnvironmentId) => id === local,
      };
      const mixed = projectBoringFolder(folder);
      expect(mixed.outlines[0]?.members).toEqual([a]);
      expect(mixed.visibleThreads).toEqual([a, b]);
      expect(mixed.items.at(-1)?.navigationParent).toBe(folder.folderRowId);
      const flat = projectBoringFolder({ ...folder, groupEnabled: false });
      expect(flat.outlines).toEqual([]);
      expect(flat.visibleThreads).toEqual(manualOrder ? [a, b] : [b, a]);
      expect(b.group).toBe(group);
    },
  );
  it("orders members separately from the logical folder's inactive anchor", () => {
    const a = row("a", { group, activeOrderKey: "m" }),
      b = row("b", { group, activeOrderKey: "l" });
    const inactive = row("old", {
      environmentId: remote,
      projectId: ProjectId.make("other"),
      group,
      settledOverride: "settled",
      activeOrderKey: "a",
    });
    const result = projectBoringFolder({
      ...input([a, b]),
      manualOrder: manual,
      context: [inactive],
    });
    expect(result.outlines[0]).toMatchObject({ anchorKey: "a", members: [b, a] });
    expect(result.visibleThreads).toEqual([b, a]);
  });
  it("offers only eligible physical projects in this folder, deduplicating direct and submenu targets", () => {
    const a = { environmentId: local, projectId: ProjectId.make("a") };
    const b = { environmentId: remote, projectId: ProjectId.make("b") };
    const targets = (eligible: string[]) =>
      folderGroupDestinations([a, b, a], {
        projectLabel: (ref) => (eligible.includes(ref.projectId) ? ref.projectId : null),
        environmentLabel: (id) => id,
      });
    expect(targets(["elsewhere"])).toEqual([]);
    expect(targets(["b"])).toEqual([{ projectRef: b, projectLabel: "b", environmentLabel: null }]);
    expect(targets(["a", "b"]).map((t) => t.environmentLabel)).toEqual([local, remote]);
  });
  it("baselines only the machine replacing its snapshot and resets while disabled", () => {
    const observe = createFolderObserver();
    const a = row("a");
    const b = row("b", { environmentId: remote });
    const ids = [local, remote];
    const now = manual.now;
    const first = observe([a, b], ids, [1, 1], { now });
    expect(first.nextDeadline).toBeNull();
    const pending = [a, b].map((t) => ({ ...t, hasPendingApprovals: true }));
    const mixed = observe(pending, ids, [1, 2], { now: now + 10 });
    expect(mixed.observedFloatAt(a)).toBe(now + 10);
    expect(mixed.observedFloatAt(b)).toBeUndefined();
    observe([a, b], ids, [null, 2], { now: now + 20 });
    expect(observe(pending, ids, [1, 2], { now: now + 30 }).observedFloatAt(a)).toBeUndefined();
    observe(null, [], [], { now: now + 40 });
    expect(observe(pending, ids, [1, 2], { now: now + 50 }).observedFloatAt(b)).toBeUndefined();
  });

  it("keeps the sidebar subscription silent on streaming ticks and reuses unaffected folder rows", () => {
    const registry = AtomRegistry.make();
    const runId = RunId.make("run");
    const running = (seconds: number) =>
      presentThreadShell(local, {
        ...base.source,
        status: "running",
        activeRunId: runId,
        latestRunId: runId,
        itemCount: 1,
        visibleItemCount: 1,
        updatedAt: DateTime.add(base.source.updatedAt, { seconds }),
      });
    const sibling = row("other", { group });
    const live = Atom.make<readonly Thread[]>([running(1), sibling]);
    const quiet = quietThreadShellList(live);
    let updates = 0;
    const stop = registry.subscribe(quiet, () => {
      updates++;
    });
    try {
      const initial = registry.get(quiet);
      registry.set(live, [running(2), sibling]);
      expect(registry.get(quiet)).toBe(initial);
      expect(updates).toBe(0);
      const project = createBoringFolderProjector();
      const render = (thread: Thread) => project([input([thread]), input([sibling], "scratch")]);
      const before = render(initial[0]!);
      const after = render({ ...initial[0]!, hasPendingApprovals: true });
      expect(before[0]).not.toBe(after[0]);
      expect(before[1]).toBe(after[1]);
      expect(before[1]!.outlines[0]).toBe(after[1]!.outlines[0]);
      expect(before[1]!.items[1]).toBe(after[1]!.items[1]);
    } finally {
      stop();
      registry.dispose();
    }
  });

  it("inherits fallback group icons from other loaded threads and keeps collapsed members addressable", () => {
    const iconlessGroup = { id: "shared", name: "Shared" };
    const first = row("a", { group: iconlessGroup });
    const second = row("b", { group: iconlessGroup });
    const settledIconCarrier = row("settled-carrier", {
      group,
      settledOverride: "settled",
    });
    const folder = projectBoringFolder({
      ...input([first, second]),
      collapsedGroups: new Set(["folder:env:1::/tmp/a:b:shared"]),
    });
    expect(folder.visibleThreads).toEqual([]);
    expect(folder.hiddenThreads).toEqual([first, second]);
    expect(folder.outlines[0]?.members).toEqual([first, second]);
    const built = buildSidebarOutlines({
      collapsedGroups: new Set(["folder:env:1::/tmp/a:b:shared"]),
      folderOutlines: folder.outlines,
      sections: [],
      routeKey: null,
      threadKeys: [],
      settledThreads: [settledIconCarrier],
      loadedThreads: [first, second, settledIconCarrier],
    });
    const resolved = built.outlinesById.get(folder.outlines[0]!.id);
    expect(resolved?.group.icon).toEqual(group.icon);
    expect(built.outlines.get(key(first))?.group.icon).toEqual(group.icon);
    expect(built.outlines.get(key(second))?.members).toEqual([first, second]);
  });
});
