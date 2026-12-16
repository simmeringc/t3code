import type { ClientSettings, ZenModeScope } from "@t3tools/contracts/settings";
import { create } from "zustand";

type ZenSurface = "sidebar" | "threadDetails" | "rightPanel" | "terminal";

interface ZenPresentation {
  readonly active: boolean;
  readonly manualOverrides: Readonly<Partial<Record<ZenSurface, boolean>>>;
}

interface ZenModeState extends ZenPresentation {
  toggle: () => void;
  setVisible: (surface: ZenSurface, visible: boolean) => void;
}

export const inactiveZen: ZenPresentation = { active: false, manualOverrides: {} };

export const useZenModeStore = create<ZenModeState>()((set) => ({
  ...inactiveZen,
  toggle: () => set(({ active }) => ({ active: !active, manualOverrides: {} })),
  setVisible: (surface, visible) =>
    set((state) =>
      !state.active || state.manualOverrides[surface] === visible
        ? state
        : { manualOverrides: { ...state.manualOverrides, [surface]: visible } },
    ),
}));

export function effectiveSidebarOpen(zen: ZenPresentation, open: boolean) {
  return zen.active ? (zen.manualOverrides.sidebar ?? false) : open;
}

export function effectiveInlineThreadDetailsVisible(
  zen: ZenPresentation,
  open: boolean,
  presentation: "inline" | "popover" = "inline",
) {
  return zen.active
    ? (zen.manualOverrides.threadDetails ?? (presentation === "popover" && open))
    : open;
}

export function effectiveRightPanelOpen(zen: ZenPresentation, scope: ZenModeScope, open: boolean) {
  return zen.active && scope !== "sidebars" ? (zen.manualOverrides.rightPanel ?? false) : open;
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
