import type { AnyRouter } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";

import { fakeTimers } from "../test/render";
import {
  LAST_CONVERSATION_KEY,
  restoreLastConversation,
  startLastConversationTracking,
} from "./lastConversation";

const THREAD_PATH = "/environment-one/thread-one";
const THREAD_PARAMS = { environmentId: "environment-one", threadId: "thread-one" };

function fakeRouter() {
  let resolved = () => {};
  const state = { matches: [{ params: {} }], location: { pathname: "/" } };
  return {
    router: {
      state,
      subscribe: (_event: string, listener: () => void) => {
        resolved = listener;
        return () => {};
      },
    } as unknown as AnyRouter,
    open: (pathname: string, params: Record<string, string> = {}) => {
      state.matches = [{ params }];
      state.location = { pathname };
      resolved();
    },
  };
}

function track(restoredPath: string | null) {
  const { router, open } = fakeRouter();
  return { open, [Symbol.dispose]: startLastConversationTracking(router, restoredPath) };
}

const launch = () => {
  window.history.replaceState(null, "", window.location.pathname);
  return restoreLastConversation();
};

function cleanLaunchState(): Disposable {
  const reset = () => {
    localStorage.removeItem(LAST_CONVERSATION_KEY);
    window.history.replaceState(null, "", window.location.pathname);
  };
  reset();
  return { [Symbol.dispose]: reset };
}

describe("last conversation", () => {
  it("reopens the thread under Settings on a bare launch, and leaves other addresses alone", () => {
    using _state = cleanLaunchState();
    using page = track(null);
    page.open(THREAD_PATH, THREAD_PARAMS);
    page.open("/settings/general");

    window.history.replaceState(null, "", `${window.location.pathname}#/pair`);
    expect(restoreLastConversation()).toBeNull();
    expect(window.location.hash).toBe("#/pair");

    expect(launch()).toBe(THREAD_PATH);
    expect(window.location.hash).toBe(`#${THREAD_PATH}`);
  });

  it("reopens a conversation that crashes the window only once", () => {
    using _timers = fakeTimers();
    using _state = cleanLaunchState();
    {
      using page = track(null);
      page.open(THREAD_PATH, THREAD_PARAMS);
    }
    {
      using page = track(launch());
      page.open(THREAD_PATH, THREAD_PARAMS);
    }
    expect(launch()).toBeNull();

    using page = track(THREAD_PATH);
    page.open(THREAD_PATH, THREAD_PARAMS);
    vi.advanceTimersByTime(10_000);
    expect(launch()).toBe(THREAD_PATH);
  });
});
