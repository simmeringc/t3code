import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  claimThreadShortcutEvent,
  isThreadShortcutEventClaimed,
  registerSidebarThreadActionHandler,
  releaseThreadArchiveLock,
  runSidebarThreadAction,
  tryAcquireThreadArchiveLock,
} from "./sidebarThreadShortcutBridge";

const MAIN_WINDOW = {} as Window;

function keyboardEvent(view: Window | null = MAIN_WINDOW): KeyboardEvent & {
  readonly _stopped: boolean;
  readonly _immediateStopped: boolean;
} {
  let prevented = false;
  let stopped = false;
  let immediateStopped = false;
  return {
    view,
    get defaultPrevented() {
      return prevented;
    },
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
    stopImmediatePropagation() {
      immediateStopped = true;
    },
    get _stopped() {
      return stopped;
    },
    get _immediateStopped() {
      return immediateStopped;
    },
  } as unknown as KeyboardEvent & {
    readonly _stopped: boolean;
    readonly _immediateStopped: boolean;
  };
}

describe("sidebarThreadShortcutBridge", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    releaseThreadArchiveLock();
  });

  it("gives sidebar explicit precedence and claims the KeyboardEvent once", () => {
    vi.stubGlobal("window", MAIN_WINDOW);
    const handler = vi.fn(() => true);
    const dispose = registerSidebarThreadActionHandler(handler);
    try {
      const event = keyboardEvent();
      expect(runSidebarThreadAction("thread.archive", event)).toBe(true);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(isThreadShortcutEventClaimed(event)).toBe(true);
      expect(event.defaultPrevented).toBe(true);
      expect(event._stopped).toBe(true);
      expect(event._immediateStopped).toBe(true);

      // A second listener seeing the same KeyboardEvent does not re-run the handler.
      expect(runSidebarThreadAction("thread.archive", event)).toBe(true);
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      dispose();
    }
  });

  it("falls through to active-thread handling when sidebar does not claim the event", () => {
    vi.stubGlobal("window", MAIN_WINDOW);
    const handler = vi.fn(() => false);
    const dispose = registerSidebarThreadActionHandler(handler);
    try {
      const event = keyboardEvent();
      expect(runSidebarThreadAction("thread.rename", event)).toBe(false);
      expect(isThreadShortcutEventClaimed(event)).toBe(false);
      expect(event.defaultPrevented).toBe(false);

      claimThreadShortcutEvent(event);
      expect(isThreadShortcutEventClaimed(event)).toBe(true);
    } finally {
      dispose();
    }
  });

  it("ignores the main-window sidebar handler for pop-out window events", () => {
    vi.stubGlobal("window", MAIN_WINDOW);
    const handler = vi.fn(() => true);
    const dispose = registerSidebarThreadActionHandler(handler);
    try {
      const popoutWindow = {} as Window;
      const event = keyboardEvent(popoutWindow);
      expect(runSidebarThreadAction("thread.archive", event)).toBe(false);
      expect(handler).not.toHaveBeenCalled();
      expect(isThreadShortcutEventClaimed(event)).toBe(false);
    } finally {
      dispose();
    }
  });

  it("shares a single archive lock across callers", () => {
    expect(tryAcquireThreadArchiveLock()).toBe(true);
    expect(tryAcquireThreadArchiveLock()).toBe(false);
    releaseThreadArchiveLock();
    expect(tryAcquireThreadArchiveLock()).toBe(true);
  });
});
