import * as AsyncResult from "effect/reactivity/AsyncResult";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import {
  createSidebarMovement,
  clearSidebarMovements,
  latestMovementSequence,
} from "../components/sidebar/sidebarMovementUndo";
import { makeThreadFixture } from "../test-fixtures";
import { __setClientSettingsForTests } from "./useSettings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { toastManager } from "../components/ui/toast";
import {
  releaseThreadUndoShortcut,
  showThreadUndoNotice,
  threadUndoClaimsShortcut,
  useThreadUndoNotice,
  undoLatestThreadAction,
} from "./showThreadUndoNotice";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";

vi.mock("../lib/announce", () => ({ announce: vi.fn(), cancelAnnouncement: vi.fn() }));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  clearSidebarMovements();
  vi.runAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function setup() {
  const add = vi.spyOn(toastManager, "add").mockReturnValue("error-toast");
  const undo = vi.fn(async () => AsyncResult.success(undefined));
  const claim = ThreadUndo.begin("pin", "env/thread");
  const options = { action: "Unpinned" as const, failureTitle: "Restore failed", undo, claim };
  return { add, undo, claim, options };
}

function notice() {
  const value = useThreadUndoNotice.getState().notice;
  if (!value) throw new Error("Undo notice is missing");
  return value;
}

describe("thread undo notice", () => {
  it("drops invalidated claims immediately and rejects a captured stale undo", async () => {
    const { undo, options } = setup();
    showThreadUndoNotice(options);
    const stale = notice();
    ThreadUndo.invalidate("pin", "env/thread");
    expect(useThreadUndoNotice.getState().notice).toBeNull();
    showThreadUndoNotice({ ...options, claim: ThreadUndo.begin("pin", "env/thread") });
    await stale.undo();
    expect(undo).not.toHaveBeenCalled();
    await notice().undo();
    expect(undo).toHaveBeenCalledOnce();
  });

  it("claims mod+z from text fields until the user types, then again for a new notice", () => {
    const { options } = setup();
    expect(threadUndoClaimsShortcut()).toBe(false);
    showThreadUndoNotice(options);
    expect(threadUndoClaimsShortcut()).toBe(true);
    releaseThreadUndoShortcut();
    expect(threadUndoClaimsShortcut()).toBe(false);
    showThreadUndoNotice({ ...options, claim: ThreadUndo.begin("pin", "env/next") });
    expect(threadUndoClaimsShortcut()).toBe(true);
  });
});

it("expires discarded draft uploads and blob URLs on their own clock and prefers a newer draft", async () => {
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const commit = vi.fn(() => URL.revokeObjectURL("blob:draft"));
  const undo = vi.fn(async () => AsyncResult.success(undefined));
  const discard = (id: string) =>
    showThreadUndoNotice({
      action: "Discarded",
      claim: ThreadUndo.begin("discard", id),
      failureTitle: "Failed",
      commit,
      undo,
    });
  discard("first");
  vi.advanceTimersByTime(3000);
  const batch = createSidebarMovement("Moved");
  batch.add(makeThreadFixture(), { activeOrderKey: "d" });
  batch.commit();
  const sequence = latestMovementSequence();
  discard("second");
  expect(undoLatestThreadAction()).toBe(true);
  await vi.advanceTimersByTimeAsync(1999);
  expect(undo).toHaveBeenCalledOnce();
  expect(commit).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:draft");
  vi.advanceTimersByTime(5000);
  expect(commit).toHaveBeenCalledOnce();
  expect(sequence).toBeGreaterThan(0);
  expect(latestMovementSequence()).toBe(sequence);
});
