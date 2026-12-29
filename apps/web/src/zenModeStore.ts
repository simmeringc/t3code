import type { ClientSettings, ZenModeScope } from "@t3tools/contracts/settings";
import { create } from "zustand";

type ZenSurface = "sidebar" | "threadDetails" | "rightPanel" | "terminal";
type ZenOpenedSurface = "threadDetails" | "rightPanel" | "terminal";

interface ZenPresentation {
  readonly active: boolean;
  readonly manualOverrides: Readonly<Partial<Record<ZenSurface, boolean>>>;
  readonly openedFromClosed: Readonly<Record<ZenOpenedSurface, Readonly<Record<string, true>>>>;
  readonly threadDetailsPopoverOpen: Readonly<Record<string, boolean>>;
}

interface ZenModeState extends ZenPresentation {
  toggle: () => void;
  setVisible: (surface: ZenSurface, visible: boolean) => void;
  markOpenedFromClosed: (surface: ZenOpenedSurface, threadKey: string) => void;
  clearOpenedFromClosed: (surface: ZenOpenedSurface, threadKey: string) => void;
  setThreadDetailsPopoverOpen: (threadKey: string, open: boolean) => void;
}

const EMPTY_OPENED_FROM_CLOSED: ZenPresentation["openedFromClosed"] = {
  threadDetails: {},
  rightPanel: {},
  terminal: {},
};

export const inactiveZen: ZenPresentation = {
  active: false,
  manualOverrides: {},
  openedFromClosed: EMPTY_OPENED_FROM_CLOSED,
  threadDetailsPopoverOpen: {},
};

export const useZenModeStore = create<ZenModeState>()((set) => ({
  ...inactiveZen,
  toggle: () =>
    set(({ active }) => ({
      active: !active,
      manualOverrides: {},
      openedFromClosed: EMPTY_OPENED_FROM_CLOSED,
      threadDetailsPopoverOpen: {},
    })),
  setVisible: (surface, visible) =>
    set((state) =>
      !state.active || state.manualOverrides[surface] === visible
        ? state
        : { manualOverrides: { ...state.manualOverrides, [surface]: visible } },
    ),
  markOpenedFromClosed: (surface, threadKey) =>
    set((state) =>
      !state.active || state.openedFromClosed[surface][threadKey]
        ? state
        : {
            openedFromClosed: {
              ...state.openedFromClosed,
              [surface]: { ...state.openedFromClosed[surface], [threadKey]: true },
            },
          },
    ),
  clearOpenedFromClosed: (surface, threadKey) =>
    set((state) => {
      if (!state.openedFromClosed[surface][threadKey]) return state;
      const { [threadKey]: _removed, ...rest } = state.openedFromClosed[surface];
      return {
        openedFromClosed: {
          ...state.openedFromClosed,
          [surface]: rest,
        },
      };
    }),
  setThreadDetailsPopoverOpen: (threadKey, open) =>
    set((state) =>
      !state.active || (state.threadDetailsPopoverOpen[threadKey] ?? false) === open
        ? state
        : {
            threadDetailsPopoverOpen: {
              ...state.threadDetailsPopoverOpen,
              [threadKey]: open,
            },
          },
    ),
}));

export function wasOpenedFromClosed(
  zen: ZenPresentation,
  surface: ZenOpenedSurface,
  threadKey: string | null,
) {
  return threadKey !== null && zen.openedFromClosed[surface][threadKey] === true;
}

export function effectiveSidebarOpen(zen: ZenPresentation, open: boolean) {
  return zen.active ? (zen.manualOverrides.sidebar ?? false) : open;
}

export function effectiveInlineThreadDetailsVisible(zen: ZenPresentation, open: boolean) {
  return open && (!zen.active || zen.manualOverrides.threadDetails === true);
}

export function effectiveThreadDetailsPopoverOpen(
  zen: ZenPresentation,
  threadKey: string | null,
  open: boolean,
) {
  return zen.active ? threadKey !== null && zen.threadDetailsPopoverOpen[threadKey] === true : open;
}

export function effectiveRightPanelOpen(zen: ZenPresentation, scope: ZenModeScope, open: boolean) {
  return open && (!zen.active || scope === "sidebars" || zen.manualOverrides.rightPanel === true);
}

export function effectiveRightPanelMaximized(
  zen: ZenPresentation,
  scope: ZenModeScope,
  panel: { readonly isOpen: boolean; readonly maximized?: boolean },
) {
  return effectiveRightPanelOpen(zen, scope, panel.isOpen) && panel.maximized === true;
}

export function effectiveTerminalOpen(zen: ZenPresentation, scope: ZenModeScope, open: boolean) {
  return open && (!zen.active || scope !== "all" || zen.manualOverrides.terminal === true);
}

export function effectiveChatWidth(
  zenActive: boolean,
  settings: Pick<ClientSettings, "chatWidth" | "zenModeExpandChat">,
) {
  return zenActive && settings.zenModeExpandChat && settings.chatWidth === "comfortable"
    ? "wide"
    : settings.chatWidth;
}
