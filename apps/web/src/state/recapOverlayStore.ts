import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts";
import type { Msg } from "gt-react";
import type { ReactNode } from "react";
import { create } from "zustand";

import type { TriageWorkspaceSnapshotV1 } from "./triageWorkspace";

export type CommandCenterCoreTabId = "needs-you" | "unread-done" | "drafts-queued" | "working";
export type CommandCenterTabId = CommandCenterCoreTabId | CommandCenterTabExtension["id"];

export interface CommandCenterTabExtension {
  readonly id: "plans";
  readonly label: Msg;
  readonly badgeCount?: number;
  readonly enabled: boolean;
  readonly render: (ctx: CommandCenterTabContext) => ReactNode;
}

export interface CommandCenterTabContext {
  readonly snapshot: TriageWorkspaceSnapshotV1;
  readonly projectFilter: ScopedProjectRef | null;
  readonly setProjectFilter: (ref: ScopedProjectRef | null) => void;
  readonly searchQuery: string;
  readonly openThread: (ref: ScopedThreadRef) => void;
  readonly openThreadFile: (ref: ScopedThreadRef, relativePath: string, line?: number) => void;
  readonly closeOverlay: () => void;
  readonly openRecapSettings: () => void;
}

interface OpenOptions {
  readonly tab?: CommandCenterTabId;
  readonly projectFilter?: ScopedProjectRef | null;
  readonly returnFocusElement?: HTMLElement | null;
}

interface RecapOverlayState {
  readonly open: boolean;
  readonly activeTab: CommandCenterTabId;
  readonly projectFilter: ScopedProjectRef | null;
  readonly returnFocusElement: HTMLElement | null;
  readonly openOverlay: (options?: OpenOptions) => void;
  readonly closeOverlay: () => void;
  readonly toggleOverlay: (options?: OpenOptions) => void;
  readonly setActiveTab: (tab: CommandCenterTabId) => void;
  readonly setProjectFilter: (projectFilter: ScopedProjectRef | null) => void;
  readonly reconcileActiveTab: (enabledExtensionIds: ReadonlySet<string>) => void;
}

const coreTabs: ReadonlySet<CommandCenterTabId> = new Set<CommandCenterCoreTabId>([
  "needs-you",
  "unread-done",
  "drafts-queued",
  "working",
]);

export const useRecapOverlayStore = create<RecapOverlayState>((set, get) => ({
  open: false,
  activeTab: "needs-you",
  projectFilter: null,
  returnFocusElement: null,
  openOverlay(options = {}) {
    let trigger = options.returnFocusElement;
    if (trigger === undefined) {
      const active = typeof document === "undefined" ? null : document.activeElement;
      trigger = get().open
        ? get().returnFocusElement
        : active && active instanceof HTMLElement
          ? active
          : null;
    }
    set({
      open: true,
      activeTab: options.tab ?? "needs-you",
      projectFilter: options.projectFilter ?? null,
      returnFocusElement: trigger?.isConnected ? trigger : null,
    });
  },
  closeOverlay() {
    set({ open: false, projectFilter: null, returnFocusElement: null });
  },
  toggleOverlay(options) {
    if (get().open) get().closeOverlay();
    else get().openOverlay(options);
  },
  setActiveTab: (activeTab) => set({ activeTab }),
  setProjectFilter: (projectFilter) => set({ projectFilter }),
  reconcileActiveTab(enabledExtensionIds) {
    const { activeTab } = get();
    if (!coreTabs.has(activeTab) && !enabledExtensionIds.has(activeTab)) {
      set({ activeTab: "needs-you" });
    }
  },
}));
