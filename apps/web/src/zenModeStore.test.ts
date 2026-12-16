import { afterEach, expect, it } from "vite-plus/test";
import {
  effectiveChatWidth,
  effectiveInlineThreadDetailsVisible,
  effectiveRightPanelMaximized,
  effectiveRightPanelOpen,
  effectiveSidebarOpen,
  effectiveTerminalOpen,
  inactiveZen,
  useZenModeStore,
} from "./zenModeStore";

const session = useZenModeStore.getState;
afterEach(() => useZenModeStore.setState(inactiveZen));

it("starts inactive on cold launch and ignores overrides outside Zen", () => {
  expect(useZenModeStore.getInitialState()).toMatchObject(inactiveZen);
  session().setVisible("sidebar", true);
  expect(session()).toMatchObject(inactiveZen);
  expect(effectiveSidebarOpen(session(), false)).toBe(false);
  expect(effectiveSidebarOpen(session(), true)).toBe(true);
});

it.each([
  ["sidebars", true, true],
  ["sidebars-and-right-panel", false, true],
  ["all", false, false],
] as const)(
  "limits %s to the requested surfaces and preserves the selected tab",
  (scope, panelVisible, terminalVisible) => {
    const panel = Object.freeze({ isOpen: true, maximized: true, activeSurfaceId: "diff" });
    session().toggle();
    expect(effectiveSidebarOpen(session(), true)).toBe(false);
    expect(effectiveInlineThreadDetailsVisible(session(), true)).toBe(false);
    expect(effectiveInlineThreadDetailsVisible(session(), true, "popover")).toBe(true);
    expect(effectiveRightPanelOpen(session(), scope, panel.isOpen)).toBe(panelVisible);
    expect(effectiveRightPanelMaximized(session(), scope, panel)).toBe(panelVisible);
    expect(effectiveTerminalOpen(session(), scope, true)).toBe(terminalVisible);
    session().toggle();
    expect(effectiveRightPanelMaximized(session(), scope, panel)).toBe(true);
    expect(panel.activeSurfaceId).toBe("diff");
    expect(effectiveTerminalOpen(session(), scope, true)).toBe(true);
    expect(effectiveInlineThreadDetailsVisible(session(), true)).toBe(true);
  },
);

it("keeps manual peeks across thread changes and clears them on exit", () => {
  const first = { isOpen: true, maximized: true, terminal: true };
  const second = { isOpen: false, maximized: false, terminal: false };
  session().toggle();
  for (const surface of ["sidebar", "threadDetails", "rightPanel", "terminal"] as const) {
    session().setVisible(surface, true);
  }
  for (const thread of [first, second, first]) {
    expect(session().active).toBe(true);
    expect(effectiveSidebarOpen(session(), false)).toBe(true);
    expect(effectiveInlineThreadDetailsVisible(session(), false)).toBe(true);
    expect(effectiveRightPanelOpen(session(), "all", thread.isOpen)).toBe(true);
    expect(effectiveRightPanelMaximized(session(), "all", thread)).toBe(thread.maximized);
    expect(effectiveTerminalOpen(session(), "all", thread.terminal)).toBe(thread.terminal);
  }
  session().setVisible("threadDetails", false);
  expect(effectiveInlineThreadDetailsVisible(session(), true, "popover")).toBe(false);
  session().toggle();
  expect(session()).toMatchObject(inactiveZen);
  expect(effectiveRightPanelOpen(session(), "all", second.isOpen)).toBe(false);
  expect(effectiveSidebarOpen(session(), false)).toBe(false);
  expect(effectiveInlineThreadDetailsVisible(session(), true)).toBe(true);
  session().toggle();
  expect(effectiveRightPanelOpen(session(), "all", true)).toBe(false);
  expect(effectiveTerminalOpen(session(), "all", true)).toBe(false);
});

it.each(["comfortable", "wide", "full"] as const)(
  "only expands %s when enabled and active",
  (chatWidth) => {
    const settings = Object.freeze({ chatWidth, zenModeExpandChat: true });
    expect(effectiveChatWidth(false, settings)).toBe(chatWidth);
    expect(effectiveChatWidth(true, { chatWidth, zenModeExpandChat: false })).toBe(chatWidth);
    expect(effectiveChatWidth(true, settings)).toBe(
      chatWidth === "comfortable" ? "wide" : chatWidth,
    );
  },
);
