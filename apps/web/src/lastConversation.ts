import type { AnyRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { isShellLessPage } from "./components/sidebar/mainAppLocation";
import {
  getLocalStorageItem,
  removeLocalStorageItem,
  setLocalStorageItem,
} from "./hooks/useLocalStorage";
import { readHistoryEntryProfile, recordHistoryEntryProfile } from "./sidebarProfilesStore";
import { resolveThreadRouteTarget } from "./threadRoutes";

export const LAST_CONVERSATION_KEY = "t3code:last-conversation:v1";
const RESTORE_CONFIRM_MS = 10_000;
const MAX_BACK_ENTRIES = 40;
const MAX_FORWARD_ENTRIES = 10;

const SavedHistory = Schema.Struct({
  entries: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      profileId: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
  index: Schema.Int,
});
// The first build to save this kept only the open conversation's path.
const Saved = Schema.Union([SavedHistory, Schema.String]);

function pathOf(url: string | null): string {
  const path = url === null ? "" : new URL(url).hash.slice(1);
  // `connect` pairs with the thread's machine, which reopening the app must not repeat.
  return path.startsWith("/linked/") ? path.split("?")[0]! : path;
}

/** Home starts a new thread, and pages outside the app shell can carry credentials. */
function isRestorable(path: string): boolean {
  return /^\/[^/]/.test(path) && !isShellLessPage(path.split(/[?#]/)[0]!);
}

/** The pages Back and Forward reach, with the conversation that was open as the current one. */
function readHistory(conversationKey: string): typeof SavedHistory.Type | null {
  const entries = window.navigation
    .entries()
    .map((entry) => ({ key: entry.key, path: pathOf(entry.url) }))
    .filter((entry) => isRestorable(entry.path));
  const index = entries.findIndex((entry) => entry.key === conversationKey);
  if (index < 0) return null;
  const start = Math.max(0, index - MAX_BACK_ENTRIES);
  return {
    entries: entries.slice(start, index + 1 + MAX_FORWARD_ENTRIES).map(({ key, path }) => {
      const profileId = readHistoryEntryProfile(key);
      return profileId === undefined ? { path } : { path, profileId };
    }),
    index: index - start,
  };
}

function waitForTraversal(delta: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(resolve, 1_000);
    window.addEventListener(
      "popstate",
      () => {
        window.clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    window.history.go(delta);
  });
}

/**
 * Points a bare launch at the conversation that was open last, with the pages around it back in
 * history. Runs before the hash history reads the address, and returns the restored path. The
 * record is used up here, so a conversation that crashes the window is reopened once at most.
 */
export async function restoreLastConversation(): Promise<string | null> {
  const { hash, search } = window.location;
  if ((hash !== "" && hash !== "#/") || search !== "") return null;
  try {
    const saved = getLocalStorageItem(LAST_CONVERSATION_KEY, Saved);
    if (saved === null) return null;
    removeLocalStorageItem(LAST_CONVERSATION_KEY);
    const { entries, index } =
      typeof saved === "string" ? { entries: [{ path: saved }], index: 0 } : saved;
    const current = entries[index];
    if (current === undefined || !entries.every((entry) => isRestorable(entry.path))) return null;

    entries.forEach((entry, position) => {
      const key = `restored-${position}`;
      // The shape the router gives its own entries; Settings and Usage step back by index.
      const state = { key, __TSR_key: key, __TSR_index: position };
      if (position === 0) window.history.replaceState(state, "", `#${entry.path}`);
      else window.history.pushState(state, "", `#${entry.path}`);
      if ("profileId" in entry && entry.profileId !== undefined) {
        recordHistoryEntryProfile(window.navigation.currentEntry?.key ?? null, entry.profileId);
      }
    });
    if (index < entries.length - 1) await waitForTraversal(index - (entries.length - 1));
    return current.path;
  } catch (error) {
    console.warn("Could not reopen the last conversation", error);
    return null;
  }
}

function isConversationOpen(router: AnyRouter): boolean {
  const params = router.state.matches.at(-1)?.params ?? {};
  return resolveThreadRouteTarget(params) !== null || "linkedThreadId" in params;
}

/** Remembers the open thread or draft. Settings, Usage, and list pages keep the one before them. */
export function startLastConversationTracking(
  router: AnyRouter,
  restoredPath: string | null,
): () => void {
  let unconfirmedPath = restoredPath;
  let conversationKey: string | null = null;
  const save = () => {
    unconfirmedPath = null;
    if (conversationKey === null) return;
    try {
      const current = readHistory(conversationKey);
      if (current !== null) setLocalStorageItem(LAST_CONVERSATION_KEY, current, SavedHistory);
    } catch (error) {
      console.warn("Could not remember the open conversation", error);
    }
  };
  const record = () => {
    const entry = window.navigation.currentEntry;
    if (entry && isConversationOpen(router)) conversationKey = entry.key;
    if (entry && pathOf(entry.url) === unconfirmedPath) return;
    save();
  };
  const timer = window.setTimeout(save, RESTORE_CONFIRM_MS);
  window.addEventListener("pagehide", save);
  const unsubscribe = router.subscribe("onResolved", record);
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener("pagehide", save);
    unsubscribe();
  };
}
