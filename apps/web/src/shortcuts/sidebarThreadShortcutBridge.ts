export type SidebarThreadActionCommand = "thread.rename" | "thread.toggleRead" | "thread.archive";

type SidebarThreadActionHandler = (
  command: SidebarThreadActionCommand,
  event: KeyboardEvent | null,
) => boolean;

let sidebarHandler: SidebarThreadActionHandler | null = null;
const claimedKeyboardEvents = new WeakSet<KeyboardEvent>();
let threadArchiveLocked = false;

export function registerSidebarThreadActionHandler(
  handler: SidebarThreadActionHandler,
): () => void {
  sidebarHandler = handler;
  return () => {
    if (sidebarHandler === handler) {
      sidebarHandler = null;
    }
  };
}

/**
 * Gives visible sidebar selections and focused sidebar rows explicit precedence over ChatView
 * regardless of capture-listener registration order, and ensures each KeyboardEvent is handled
 * at most once (including when a terminal is focused).
 */
export function runSidebarThreadAction(
  command: SidebarThreadActionCommand,
  event: KeyboardEvent | null,
): boolean {
  if (event !== null) {
    if (claimedKeyboardEvents.has(event)) return true;
    // Pop-out windows own their active thread; never steal a main-window sidebar selection.
    const mainWindow = typeof window === "undefined" ? null : window;
    if (mainWindow !== null && (event.view ?? mainWindow) !== mainWindow) return false;
  }
  const claimed = sidebarHandler?.(command, event) ?? false;
  if (claimed && event !== null) {
    claimedKeyboardEvents.add(event);
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  }
  return claimed;
}

export function isThreadShortcutEventClaimed(event: KeyboardEvent): boolean {
  return claimedKeyboardEvents.has(event);
}

export function claimThreadShortcutEvent(event: KeyboardEvent): void {
  claimedKeyboardEvents.add(event);
}

export function tryAcquireThreadArchiveLock(): boolean {
  if (threadArchiveLocked) return false;
  threadArchiveLocked = true;
  return true;
}

export function releaseThreadArchiveLock(): void {
  threadArchiveLocked = false;
}
