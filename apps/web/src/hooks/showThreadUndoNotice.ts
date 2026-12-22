import {
  latestMovementSequence,
  onMovementNotice,
  undoSidebarMovement,
  type MovementNotice,
} from "../components/sidebar/sidebarMovementUndo";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { getMessages, mSource, msg, plural, part, type Msg } from "gt-react";
import { create } from "zustand";

import { selectSidebarProfile } from "../components/sidebar/SidebarProfileBar";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { getClientSettings } from "./useSettings";
import type { MessageResolver } from "../i18n/messages";
import { shortcutLabelForCommand } from "../keybindings";
import { announce, cancelAnnouncement } from "../lib/announce";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  getActiveSidebarProfile,
  getSidebarProfiles,
  resolveProfileIdForUndo,
} from "../sidebarProfilesStore";
import { primaryServerKeybindingsAtom } from "../state/server";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";

type UndoResult =
  | AtomCommandResult<unknown, unknown>
  | { readonly _tag: "Refused"; readonly message: string };

type UndoOptions = {
  action: "Settled" | "Snoozed" | "Unpinned" | "Archived" | "Discarded";
  undo: () => Promise<UndoResult>;
  failureTitle: string;
  claim: ReturnType<typeof ThreadUndo.begin>;
  commit?: () => void;
  recordMovement?: (() => void) | null;
};

type UndoNotice = {
  action: UndoOptions["action"];
  count: number;
  undo: () => Promise<void>;
};

export const useThreadUndoNotice = create<{
  notice: UndoNotice | null;
  movement: MovementNotice | null;
}>(() => ({ notice: null, movement: null }));

const MOVEMENT = {
  Settled: ({ count }: { count: number }) =>
    msg`${plural({ count }, { "=1": "Settled,", other: part`Settled ${{ count }},` })}`,
  Reopened: ({ count }: { count: number }) =>
    msg`${plural({ count }, { "=1": "Reopened,", other: part`Reopened ${{ count }},` })}`,
  Snoozed: ({ count }: { count: number }) =>
    msg`${plural({ count }, { "=1": "Snoozed,", other: part`Snoozed ${{ count }},` })}`,
  Woke: ({ count }: { count: number }) =>
    msg`${plural({ count }, { "=1": "Woke,", other: part`Woke ${{ count }},` })}`,
  Pinned: ({ count }: { count: number }) =>
    msg`${plural({ count }, { "=1": "Pinned,", other: part`Pinned ${{ count }},` })}`,
  Unpinned: ({ count }: { count: number }) =>
    msg`${plural({ count }, { "=1": "Unpinned,", other: part`Unpinned ${{ count }},` })}`,
  Archived: ({ count }: { count: number }) =>
    msg`${plural({ count }, { "=1": "Archived,", other: part`Archived ${{ count }},` })}`,
  Unarchived: ({ count }: { count: number }) =>
    msg`${plural({ count }, { "=1": "Unarchived,", other: part`Unarchived ${{ count }},` })}`,
  Project: () => msg("Moved project,"),
  Moved: ({ count }: { count: number }) =>
    msg`${plural({ count }, { "=1": "Moved,", other: part`Moved ${{ count }},` })}`,
  Grouped: ({ count }: { count: number }) =>
    msg`${plural({ count }, { "=1": "Grouped,", other: part`Grouped ${{ count }},` })}`,
  Ungrouped: ({ count }: { count: number }) =>
    msg`${plural({ count }, { "=1": "Ungrouped,", other: part`Ungrouped ${{ count }},` })}`,
  Edited: () => msg("Edited group,"),
} satisfies Record<MovementNotice["action"], (values: { count: number }) => string | Msg>;

export function movementSummary(notice: MovementNotice, m: MessageResolver) {
  const { action, count } = notice;
  if (!notice.confirmation) return m(MOVEMENT[action]({ count }));
  if (action === "Project") return m(msg("Undid project move"));
  if (action === "Edited") return m(msg("Undid group edit"));
  if (action === "Grouped" || action === "Ungrouped")
    return m(
      msg`Undid grouping change for ${plural({ count }, { one: part`${{ count }} thread`, other: part`${{ count }} threads` })}`,
    );
  return m(
    msg`Undid move of ${plural({ count }, { one: part`${{ count }} thread`, other: part`${{ count }} threads` })}`,
  );
}

const SUMMARY = {
  Settled: ({ count }: { count: number }) =>
    msg`Settled ${plural(
      { count },
      {
        one: part`${{ count }} thread`,
        other: part`${{ count }} threads`,
      },
    )}`,
  Snoozed: ({ count }: { count: number }) =>
    msg`Snoozed ${plural(
      { count },
      {
        one: part`${{ count }} thread`,
        other: part`${{ count }} threads`,
      },
    )}`,
  Unpinned: ({ count }: { count: number }) =>
    msg`Unpinned ${plural(
      { count },
      {
        one: part`${{ count }} thread`,
        other: part`${{ count }} threads`,
      },
    )}`,
  Archived: ({ count }: { count: number }) =>
    msg`Archived ${plural(
      { count },
      {
        one: part`${{ count }} thread`,
        other: part`${{ count }} threads`,
      },
    )}`,
  Discarded: ({ count }: { count: number }) =>
    msg`Discarded ${plural(
      { count },
      {
        one: part`${{ count }} draft`,
        other: part`${{ count }} drafts`,
      },
    )}`,
} satisfies Record<UndoOptions["action"], (values: { count: number }) => string | Msg>;

const UNDONE = {
  Settled: ({ count }: { count: number }) =>
    msg`Undid settle of ${plural(
      { count },
      {
        one: part`${{ count }} thread`,
        other: part`${{ count }} threads`,
      },
    )}`,
  Snoozed: ({ count }: { count: number }) =>
    msg`Undid snooze of ${plural(
      { count },
      {
        one: part`${{ count }} thread`,
        other: part`${{ count }} threads`,
      },
    )}`,
  Unpinned: ({ count }: { count: number }) =>
    msg`Undid unpin of ${plural(
      { count },
      {
        one: part`${{ count }} thread`,
        other: part`${{ count }} threads`,
      },
    )}`,
  Archived: ({ count }: { count: number }) =>
    msg`Undid archive of ${plural(
      { count },
      {
        one: part`${{ count }} thread`,
        other: part`${{ count }} threads`,
      },
    )}`,
  Discarded: ({ count }: { count: number }) =>
    msg`Undid discard of ${plural(
      { count },
      {
        one: part`${{ count }} draft`,
        other: part`${{ count }} drafts`,
      },
    )}`,
} satisfies Record<UndoOptions["action"], (values: { count: number }) => string | Msg>;

function threadUndoNoticeSummary(
  notice: Pick<UndoNotice, "action" | "count">,
  m: MessageResolver,
): string {
  return m(SUMMARY[notice.action]({ count: notice.count }));
}

/** Components pass `useMessages()` so the label follows a language switch. */
export function threadUndoLabel(
  keybindings: Parameters<typeof shortcutLabelForCommand>[0],
  resolve: MessageResolver = mSource,
) {
  const shortcut = shortcutLabelForCommand(keybindings, "thread.undo");
  return shortcut ? resolve(msg`${{ shortcut }} to undo`) : resolve(msg("Undo"));
}

let announcedSummary: string | null = null;

// A live region that mounts already filled is skipped by screen readers, and settling
// usually moves focus to the next thread at the same moment, so the notice is announced
// separately from the alert that shows it.
function setNotice(notice: UndoNotice | null) {
  useThreadUndoNotice.setState({ notice });
  if (!notice) {
    announcedSummary = null;
    cancelAnnouncement("thread-undo-notice");
    return;
  }
  void getMessages().then((m) => {
    if (useThreadUndoNotice.getState().notice !== notice) return;
    const summary = threadUndoNoticeSummary(notice, m);
    if (summary === announcedSummary) return;
    announcedSummary = summary;
    const label = threadUndoLabel(appAtomRegistry.get(primaryServerKeybindingsAtom), m);
    announce(m(msg`${{ summary }}, ${{ label }}`), "thread-undo-notice");
  });
}

let liveUndos: (UndoOptions & {
  sequence: number;
  profileId: string | null;
  expiry: ReturnType<typeof setTimeout>;
})[] = [];
let movementExpiry: ReturnType<typeof setTimeout> | undefined;

// A new notice owns mod+z even inside a text field, until the user presses
// another key or edits text. After that, mod+z is the field's own undo again.
let shortcutClaimed = false;

function refreshNotice() {
  const stale = liveUndos.filter(({ claim }) => !claim.isCurrent());
  liveUndos = liveUndos.filter((entry) => !stale.includes(entry));
  for (const entry of stale) {
    clearTimeout(entry.expiry);
    entry.commit?.();
  }
  if (useThreadUndoNotice.getState().movement) return;
  const latest = liveUndos.at(-1);
  if (!latest || latest.sequence < latestMovementSequence()) {
    setNotice(null);
    return;
  }
  const group: typeof liveUndos = [];
  for (let index = liveUndos.length - 1; index >= 0; index--) {
    const entry = liveUndos[index]!;
    if (entry.action !== latest.action || entry.sequence < latestMovementSequence()) break;
    group.push(entry);
  }
  setNotice({
    action: latest.action,
    count: group.length,
    undo: async () => {
      const current = group.filter((entry) => liveUndos.includes(entry) && entry.claim.isCurrent());
      if (current.length === 0) return;
      // A timer left running would commit an undone discard and delete the restored uploads.
      for (const entry of current) clearTimeout(entry.expiry);
      // Remove before awaiting to prevent repeated actions restoring a group twice.
      liveUndos = liveUndos.filter((entry) => !group.includes(entry));
      refreshNotice();
      let undone = 0;
      const refused: (UndoOptions & { profileId: string | null })[] = [];
      await Promise.all(
        current.map(async (entry) => {
          const { undo, failureTitle, claim } = entry;
          const m = await getMessages();
          const reportFailure = (error: unknown) => {
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: m(failureTitle),
                description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
              }),
            );
          };
          try {
            const result = await undo();
            if (result._tag === "Refused") {
              reportFailure(new Error(result.message));
              if (claim.isCurrent()) {
                refused.push(entry);
              } else {
                entry.commit?.();
              }
              return;
            }
            claim.finish();
            if (result._tag === "Success") undone++;
            else if (!isAtomCommandInterrupted(result)) {
              reportFailure(squashAtomCommandFailure(result));
            }
          } catch (error) {
            claim.finish();
            reportFailure(error);
          }
        }),
      );
      if (refused.length > 0) {
        const stillCurrent: (UndoOptions & { profileId: string | null })[] = [];
        for (const entry of refused) {
          if (entry.claim.isCurrent()) {
            stillCurrent.push(entry);
          } else {
            entry.commit?.();
          }
        }
        if (stillCurrent.length > 0) {
          stillCurrent.reverse();
          for (const entry of stillCurrent) {
            const sequence = ThreadUndo.nextSequence();
            const expiry = setTimeout(() => {
              liveUndos = liveUndos.filter((item) => item.sequence !== sequence);
              entry.claim.finish();
              entry.commit?.();
              refreshNotice();
            }, 5000);
            liveUndos.push({ ...entry, sequence, expiry });
          }
          refreshNotice();
        }
      }
      // Failures already raise a toast, so only what was actually restored is spoken.
      if (undone > 0) {
        const activeProfileId = getActiveSidebarProfile()?.id ?? null;
        if (latest.profileId !== activeProfileId) {
          const settings = getClientSettings();
          const decision = resolveProfileIdForUndo({
            enabled: settings.sidebarProfilesEnabled,
            profiles: getSidebarProfiles(),
            activeProfileId,
            recordedProfileId: latest.profileId,
            projectGroups: [],
          });
          if (decision) selectSidebarProfile(decision.switchTo);
        }
        announce((await getMessages())(UNDONE[latest.action]({ count: undone })));
      }
    },
  });
}

ThreadUndo.subscribe(refreshNotice);

function clearMovementNotice() {
  clearTimeout(movementExpiry);
  if (!useThreadUndoNotice.getState().movement) return;
  useThreadUndoNotice.setState({ movement: null });
  cancelAnnouncement("thread-undo-notice");
}

onMovementNotice((movement) => {
  if (!movement) {
    clearMovementNotice();
    refreshNotice();
    return;
  }
  if (
    (liveUndos.at(-1)?.sequence ?? 0) > movement.sequence ||
    (movement.confirmation && latestMovementSequence() > movement.sequence)
  )
    return;
  clearMovementNotice();
  setNotice(null);

  shortcutClaimed = !movement.confirmation;
  useThreadUndoNotice.setState({ movement });
  movementExpiry = setTimeout(
    () => {
      clearMovementNotice();
      refreshNotice();
    },
    movement.confirmation ? 3000 : 5000,
  );
  void getMessages().then((m) => {
    if (useThreadUndoNotice.getState().movement !== movement) return;
    const group = movement.editedGroup;
    const summary =
      movement.confirmation && group
        ? m(msg`Undid edit to ${{ name: group.name }}`)
        : movementSummary(movement, m);
    const label = threadUndoLabel(appAtomRegistry.get(primaryServerKeybindingsAtom), m);
    announce(
      movement.confirmation ? summary : m(msg`${{ summary }} ${{ label }}`),
      "thread-undo-notice",
    );
  });
});

export function undoLatestThreadAction(): boolean {
  if (latestMovementSequence() > (liveUndos.at(-1)?.sequence ?? 0)) {
    void undoSidebarMovement();
    return true;
  }
  if (liveUndos.length === 0) return false;
  clearMovementNotice();
  refreshNotice();
  const notice = useThreadUndoNotice.getState().notice;
  if (!notice) return false;
  void notice.undo();
  return true;
}

/** Whether mod+z should undo the notice's actions even while a text field is focused. */
export function threadUndoClaimsShortcut(): boolean {
  const { notice, movement } = useThreadUndoNotice.getState();
  return shortcutClaimed && (notice !== null || movement?.confirmation === false);
}

/** Called on any other keypress or text edit; hands mod+z back to text fields. */
export function releaseThreadUndoShortcut() {
  shortcutClaimed = false;
}

/** Shows one compact confirmation for the currently undoable thread actions. */
export function showThreadUndoNotice(options: UndoOptions) {
  if (!options.claim.isCurrent()) return;
  if (options.recordMovement) {
    options.claim.finish();
    options.recordMovement();
    return;
  }
  const sequence = ThreadUndo.nextSequence();
  const profileId = getActiveSidebarProfile()?.id ?? null;

  clearMovementNotice();
  const expiry = setTimeout(() => {
    liveUndos = liveUndos.filter((entry) => entry.sequence !== sequence);
    options.claim.finish();
    options.commit?.();
    refreshNotice();
  }, 5000);
  liveUndos.push({ ...options, sequence, profileId, expiry });
  shortcutClaimed = true;
  refreshNotice();
}
