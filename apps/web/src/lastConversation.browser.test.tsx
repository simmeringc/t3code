import type { AnyRouter } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";

import { fakeTimers } from "../test/render";
import {
  LAST_CONVERSATION_KEY,
  restoreLastConversation,
  startLastConversationTracking,
} from "./lastConversation";
import {
  __resetSidebarProfileNavigationForTests,
  currentHistoryEntryKey,
  readHistoryEntryProfile,
  recordHistoryEntryProfile,
} from "./sidebarProfilesStore";

const threadPath = (threadId: string) => `/environment-one/${threadId}`;

function track(restoredPath: string | null) {
  let resolved = () => {};
  const state = { matches: [{ params: {} }] };
  const router = {
    state,
    subscribe: (_event: string, listener: () => void) => {
      resolved = listener;
      return () => {};
    },
  } as unknown as AnyRouter;
  const stop = startLastConversationTracking(router, restoredPath);
  const resolve = (threadId: string | null) => {
    state.matches = [{ params: threadId ? { environmentId: "environment-one", threadId } : {} }];
    resolved();
  };
  return {
    resolve,
    openThread: (threadId: string) => {
      window.history.pushState(null, "", `#${threadPath(threadId)}`);
      resolve(threadId);
    },
    openPage: (path: string) => {
      window.history.pushState(null, "", `#${path}`);
      resolve(null);
    },
    [Symbol.dispose]: stop,
  };
}

/** A new launch: a bare address, and none of this session's pages behind it. */
function launch(): Promise<string | null> {
  window.history.pushState(null, "", window.location.pathname);
  __resetSidebarProfileNavigationForTests();
  return restoreLastConversation();
}

function cleanLaunchState(): Disposable {
  const reset = () => {
    localStorage.removeItem(LAST_CONVERSATION_KEY);
    window.history.pushState(null, "", window.location.pathname);
  };
  reset();
  return { [Symbol.dispose]: reset };
}

async function traverse(direction: "back" | "forward"): Promise<string> {
  const moved = new Promise((resolve) =>
    window.addEventListener("popstate", resolve, { once: true }),
  );
  window.history[direction]();
  await moved;
  return window.location.hash;
}

describe("last conversation", () => {
  it("reopens the conversation under Settings with Back, Forward and profiles", async () => {
    using _state = cleanLaunchState();
    {
      using page = track(null);
      page.openThread("one");
      recordHistoryEntryProfile(currentHistoryEntryKey(), "work");
      page.openPage("/pair?token=secret");
      page.openThread("two");
      page.openPage("/settings/general");
    }
    expect(localStorage.getItem(LAST_CONVERSATION_KEY)).not.toContain("secret");

    expect(await launch()).toBe(threadPath("two"));
    expect(window.location.hash).toBe(`#${threadPath("two")}`);
    expect(await traverse("back")).toBe(`#${threadPath("one")}`);
    expect(readHistoryEntryProfile(currentHistoryEntryKey())).toBe("work");
    expect(await traverse("forward")).toBe(`#${threadPath("two")}`);
    expect(await traverse("forward")).toBe("#/settings/general");
  });

  it("leaves other addresses alone and reads the first format it saved", async () => {
    using _state = cleanLaunchState();
    localStorage.setItem(LAST_CONVERSATION_KEY, JSON.stringify(threadPath("one")));
    window.history.pushState(null, "", "#/pair");
    expect(await restoreLastConversation()).toBeNull();
    expect(window.location.hash).toBe("#/pair");

    expect(await launch()).toBe(threadPath("one"));
  });

  it("reopens a conversation that crashes the window only once", async () => {
    using _state = cleanLaunchState();
    {
      using page = track(null);
      page.openThread("one");
    }
    expect(await launch()).toBe(threadPath("one"));
    {
      using page = track(threadPath("one"));
      page.resolve("one");
    }
    expect(await launch()).toBeNull();

    using _timers = fakeTimers();
    window.history.pushState(null, "", `#${threadPath("one")}`);
    using page = track(threadPath("one"));
    page.resolve("one");
    expect(localStorage.getItem(LAST_CONVERSATION_KEY)).toBeNull();
    vi.advanceTimersByTime(10_000);
    expect(localStorage.getItem(LAST_CONVERSATION_KEY)).toContain(threadPath("one"));
  });
});
