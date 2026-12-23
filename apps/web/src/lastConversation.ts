import type { AnyRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import {
  getLocalStorageItem,
  removeLocalStorageItem,
  setLocalStorageItem,
} from "./hooks/useLocalStorage";
import { resolveThreadRouteTarget } from "./threadRoutes";

export const LAST_CONVERSATION_KEY = "t3code:last-conversation:v1";
const RESTORE_CONFIRM_MS = 10_000;

function save(path: string): void {
  try {
    setLocalStorageItem(LAST_CONVERSATION_KEY, path, Schema.String);
  } catch (error) {
    console.warn("Could not remember the open conversation", error);
  }
}

/**
 * Points a bare launch at the conversation that was open last. Runs before the hash history reads
 * the address, and returns the restored path. The record is used up here, so a conversation that
 * crashes the window is reopened once at most; tracking writes it back.
 */
export function restoreLastConversation(): string | null {
  const { hash, search } = window.location;
  if ((hash !== "" && hash !== "#/") || search !== "") return null;
  try {
    const path = getLocalStorageItem(LAST_CONVERSATION_KEY, Schema.String);
    if (path === null) return null;
    removeLocalStorageItem(LAST_CONVERSATION_KEY);
    if (!/^\/[^/]/.test(path)) return null;
    window.history.replaceState(window.history.state, "", `#${path}`);
    return path;
  } catch (error) {
    console.warn("Could not reopen the last conversation", error);
    return null;
  }
}

function openConversationPath(router: AnyRouter): string | null {
  const params = router.state.matches.at(-1)?.params ?? {};
  return resolveThreadRouteTarget(params) !== null || "linkedThreadId" in params
    ? router.state.location.pathname
    : null;
}

/** Remembers the open thread or draft. Settings, Usage, and list pages keep the one before them. */
export function startLastConversationTracking(
  router: AnyRouter,
  restoredPath: string | null,
): () => void {
  let unconfirmedPath = restoredPath;
  const confirm = () => {
    if (unconfirmedPath !== null) save(unconfirmedPath);
    unconfirmedPath = null;
  };
  const record = () => {
    const path = openConversationPath(router);
    if (path === null || path === unconfirmedPath) return;
    unconfirmedPath = null;
    save(path);
  };
  const timer = window.setTimeout(confirm, RESTORE_CONFIRM_MS);
  window.addEventListener("pagehide", confirm);
  const unsubscribe = router.subscribe("onResolved", record);
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener("pagehide", confirm);
    unsubscribe();
  };
}
