import { afterEach, expect, it } from "vite-plus/test";
import {
  effectiveChatWidth,
  effectiveInlineThreadDetailsVisible,
  effectiveRightPanelMaximized,
  effectiveRightPanelOpen,
  effectiveSidebarOpen,
  effectiveTerminalOpen,
  effectiveThreadDetailsPopoverOpen,
  inactiveZen,
  useZenModeStore,
  wasOpenedFromClosed,
} from "./zenModeStore";

const session = useZenModeStore.getState;
afterEach(() => useZenModeStore.setState(inactiveZen));

it("starts inactive on cold launch and ignores overrides outside Zen", () => {
  expect(useZenModeStore.getInitialState()).toMatchObject(inactiveZen);
  session().setVisible("sidebar", true);
  session().markOpenedFromClosed("terminal", "env:t1");
  session().setThreadDetailsPopoverOpen("env:t1", true);
  expect(session()).toMatchObject(inactiveZen);
  expect(effectiveSidebarOpen(session(), false)).toBe(false);
  expect(effectiveSidebarOpen(session(), true)).toBe(true);
  expect(effectiveThreadDetailsPopoverOpen(session(), "env:t1", false)).toBe(false);
  expect(effectiveThreadDetailsPopoverOpen(session(), "env:t1", true)).toBe(true);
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
    expect(effectiveThreadDetailsPopoverOpen(session(), "env:t1", true)).toBe(false);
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

it("keeps manual peeks across thread changes without forcing closed thread panels open", () => {
  const first = { isOpen: true, maximized: true, terminal: true, inlineDetails: true };
  const second = { isOpen: false, maximized: false, terminal: false, inlineDetails: false };
  session().toggle();
  for (const surface of ["sidebar", "threadDetails", "rightPanel", "terminal"] as const) {
    session().setVisible(surface, true);
  }
  for (const thread of [first, second, first]) {
    expect(session().active).toBe(true);
    expect(effectiveSidebarOpen(session(), false)).toBe(true);
    expect(effectiveInlineThreadDetailsVisible(session(), thread.inlineDetails)).toBe(
      thread.inlineDetails,
    );
    expect(effectiveRightPanelOpen(session(), "all", thread.isOpen)).toBe(thread.isOpen);
    expect(effectiveRightPanelMaximized(session(), "all", thread)).toBe(thread.maximized);
    expect(effectiveTerminalOpen(session(), "all", thread.terminal)).toBe(thread.terminal);
  }
  session().toggle();
  expect(session()).toMatchObject(inactiveZen);
  expect(effectiveRightPanelOpen(session(), "all", second.isOpen)).toBe(false);
  expect(effectiveSidebarOpen(session(), false)).toBe(false);
  expect(effectiveInlineThreadDetailsVisible(session(), true)).toBe(true);
  session().toggle();
  expect(effectiveRightPanelOpen(session(), "all", true)).toBe(false);
  expect(effectiveTerminalOpen(session(), "all", true)).toBe(false);
});

it("keeps inline thread details override and ephemeral popover state completely separate", () => {
  session().toggle();
  session().setVisible("threadDetails", true);
  expect(effectiveInlineThreadDetailsVisible(session(), true)).toBe(true);
  expect(effectiveThreadDetailsPopoverOpen(session(), "env:t1", false)).toBe(false);
  expect(effectiveThreadDetailsPopoverOpen(session(), "env:t1", true)).toBe(false);

  session().setVisible("threadDetails", false);
  session().setThreadDetailsPopoverOpen("env:t1", true);
  expect(effectiveThreadDetailsPopoverOpen(session(), "env:t1", false)).toBe(true);
  expect(effectiveThreadDetailsPopoverOpen(session(), "env:t2", false)).toBe(false);
  expect(effectiveInlineThreadDetailsVisible(session(), true)).toBe(false);
  expect(effectiveInlineThreadDetailsVisible(session(), false)).toBe(false);

  session().toggle();
  expect(effectiveThreadDetailsPopoverOpen(session(), "env:t1", false)).toBe(false);
});

it("tracks surfaces opened from closed during Zen and clears them on close or exit", () => {
  session().toggle();
  session().markOpenedFromClosed("terminal", "env:t1");
  session().markOpenedFromClosed("rightPanel", "env:t1");
  session().markOpenedFromClosed("threadDetails", "env:t1");
  expect(wasOpenedFromClosed(session(), "terminal", "env:t1")).toBe(true);
  expect(wasOpenedFromClosed(session(), "terminal", "env:t2")).toBe(false);
  expect(wasOpenedFromClosed(session(), "rightPanel", "env:t1")).toBe(true);
  expect(wasOpenedFromClosed(session(), "threadDetails", "env:t1")).toBe(true);

  session().clearOpenedFromClosed("terminal", "env:t1");
  expect(wasOpenedFromClosed(session(), "terminal", "env:t1")).toBe(false);
  expect(wasOpenedFromClosed(session(), "rightPanel", "env:t1")).toBe(true);

  session().toggle();
  expect(wasOpenedFromClosed(session(), "rightPanel", "env:t1")).toBe(false);
  expect(wasOpenedFromClosed(session(), "threadDetails", "env:t1")).toBe(false);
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
