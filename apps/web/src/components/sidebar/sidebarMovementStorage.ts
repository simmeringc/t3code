import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { SidebarProjectSortOrder } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";

import {
  getLocalStorageItem,
  removeLocalStorageItem,
  setLocalStorageItem,
} from "../../hooks/useLocalStorage";

export const SIDEBAR_MOVEMENTS_KEY = "t3code:sidebar-movements:v1";
const MAX_STORED_MOVEMENTS = 50;
// Undoing something from days ago would look like the sidebar moving by itself.
const MAX_MOVEMENT_AGE_MS = 24 * 60 * 60 * 1000;

const NullableString = Schema.NullOr(Schema.String);
const Placement = Schema.Struct({
  group: Schema.NullOr(ThreadGroup),
  activeOrderKey: NullableString,
  pinOrderKey: NullableString,
  pinned: Schema.Boolean,
  settled: Schema.Boolean,
  archived: Schema.Boolean,
  snoozedUntil: NullableString,
});
const Member = Schema.Struct({
  ref: ScopedThreadRef,
  projectId: ProjectId,
  before: Placement,
  after: Placement,
  effectiveKey: Schema.optional(Schema.String),
  unsettledAt: NullableString,
  pinnedAt: NullableString,
});
const Recorded = { at: Schema.Number, profileId: NullableString };
const StoredMovement = Schema.Union([
  Schema.Struct({
    ...Recorded,
    action: Schema.Literals([
      "Pinned",
      "Unpinned",
      "Settled",
      "Reopened",
      "Snoozed",
      "Woke",
      "Archived",
      "Unarchived",
      "Moved",
      "Grouped",
      "Ungrouped",
      "Edited",
    ]),
    members: Schema.Array(Member),
  }),
  Schema.Struct({
    ...Recorded,
    action: Schema.Literal("Project"),
    snapshot: Schema.Struct({
      previous: Schema.Struct({
        sidebarProjectSortOrder: SidebarProjectSortOrder,
        sidebarManualProjectOrder: Schema.Array(Schema.String),
      }),
      order: Schema.Array(Schema.String),
      generation: Schema.Number,
      previousGeneration: Schema.Number,
    }),
  }),
]);
export type StoredMovement = typeof StoredMovement.Type;
const StoredMovements = Schema.Array(StoredMovement);

export function saveSidebarMovements(movements: readonly StoredMovement[]): void {
  try {
    if (movements.length === 0) removeLocalStorageItem(SIDEBAR_MOVEMENTS_KEY);
    else
      setLocalStorageItem(
        SIDEBAR_MOVEMENTS_KEY,
        movements.slice(-MAX_STORED_MOVEMENTS),
        StoredMovements,
      );
  } catch (error) {
    console.warn("Could not save sidebar undo history", error);
  }
}

export function loadSidebarMovements(): readonly StoredMovement[] {
  try {
    const oldest = Date.now() - MAX_MOVEMENT_AGE_MS;
    return (getLocalStorageItem(SIDEBAR_MOVEMENTS_KEY, StoredMovements) ?? []).filter(
      (movement) => movement.at >= oldest,
    );
  } catch (error) {
    console.warn("Could not read sidebar undo history", error);
    return [];
  }
}
