# Draft: Boring sidebar: in-folder thread groups, manual ordering, undo, and clearer row states

- **Target repository:** `pingdotgg/t3code`
- **Category:** [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas)
- **Status:** `Ready to Publish`
- **Live fork draft preview:** https://github.com/simmeringc/t3code/pull/1
- **Local media folder (gitignored):** `docs/custom/discussions/assets/boring-sidebar-ergonomics/`
- **Related upstream issues / discussions:** `#51232`, `#57328`, `#45667`, `#48073`, `#56171`, `#49117`

---

## Suggested Discussion Title

```text
Boring sidebar: in-folder thread groups, manual ordering, undo, and clearer row states
```

---

## Ready-to-Paste Body

> _Demo note: Everything below runs on a local fork with fictional demo data (`project-1`, `project-2`, `project-3`). Sharing a working spec and clips for feedback, not opening an unsolicited PR._

### Overview

With 5 to 15 active projects in **Boring sidebar (group by project)**, four gaps get in the way:

1. Changing sidebar layout or row density requires opening Settings (#45667).
2. Thread groups do not appear inside active project folders (#51232).
3. Projects and threads cannot be ordered by hand (#48073, #56171, #49117).
4. Row states are uneven: grouped rows drop the status word, hover buttons overlap status text, and Mark unread waits on the server.

This spec proposes an opt-in fix for each. None requires a database migration or new WebSocket RPCs, and every layout move can be undone with `Cmd+Z` (`Ctrl+Z` on Windows and Linux).

<!-- upload: docs/custom/discussions/assets/boring-sidebar-ergonomics/01-hero-groups-drag-undo.gif -->

_Drag `Fix dark mode flash` into the `Auth` group, toggle two-line folder rows on and off, then undo the move with `Cmd+Z`._

### Features and benefits

#### 1. Header toggles (#45667)

- **Boring sidebar toggle:** an icon button in the sidebar header switches between the flat list and project folders without opening Settings.
- **Two-line rows toggle:** a second button, shown only in Boring sidebar, switches folder rows between one-line and two-line layouts. Grouped rows follow it too.
- **Commands and bindings:** both register in the Command Palette (`sidebar.toggleBoring`, `sidebar.toggleBoringMultiline`) and can be bound in Keybindings.

#### 2. Thread groups inside project folders (#51232, #57328)

<!-- upload: docs/custom/discussions/assets/boring-sidebar-ergonomics/02-sidebar-overview.png -->

_`Auth` and `Billing` sit inside their project folders. Only the open thread (`Add session revoke API`) is highlighted, and each row shows its status word (`Working`, `Input`, `Done`)._

- **In-folder groups:** colored groups render inside their project folder with a soft tint behind member rows, keeping related threads clustered without leaving their project.
- **Project-scoped grouping:** "Add to group" suggests only groups from the same project. Grouping threads from multiple projects creates one independent group per project.
- **Clear focus:** member rows get group-tinted hover and active fills, while group headers highlight on hover only.
- **Instant ungroup:** **Ungroup threads** applies immediately.

#### 3. Manual ordering, collapse, and undo (#48073, #56171, #49117)

- **Drag to reorder:** drag projects directly with a drop-edge indicator, and drag ungrouped threads above, below, or into groups (including the slot between a folder header and its first group).
- **Menu ordering:** **Move up** and **Move down** in context menus provide the same ordering without dragging.
- **Float-to-top switches:** two opt-in switches under _Labs > Boring sidebar_ let active state changes float ungrouped threads or grouped threads above manually ordered rows, or stay pinned when off.
- **Full collapse:** collapsing a project hides every row inside it while keeping a live status dot on the folder header.
- **Session undo:** `Cmd+Z` (`Ctrl+Z` on Windows and Linux) steps back through recent project, thread, group, and Snooze/Settle shelf moves, newest first. A subtle footer notice confirms each move and each undo.

#### 4. Clearer row states

<!-- upload: docs/custom/discussions/assets/boring-sidebar-ergonomics/03-hover-read-collapse.gif -->

_Hovering keeps the colored status icon next to Snooze and Settle, Mark unread updates right away, and collapsing `project-1` hides its open thread._

- **Status words in groups:** grouped rows show the same icon and full status word as ungrouped rows in both one-line and two-line layouts (`Working` cyan, `Input` indigo, `Waiting` orange, `Done` green, `Woke` blue).
- **Hover keeps the icon:** hovering a row hides only the status word and keeps the colored icon beside Snooze and Settle.
- **Instant Read/Unread:** Mark read and Mark unread update the row immediately instead of waiting on a server roundtrip.
- **Inline rename:** Rename edits the sidebar row in place whenever it is visible, instead of jumping to the top chat header.

### UI/UX requirements

- Each thread appears once in Boring sidebar, and a group never spans multiple projects.
- A hovered row always keeps its colored status icon visible, with no text underneath Snooze or Settle.
- Only the open thread row gets the full active fill, never a second competing fill on its group header.
- A collapsed project hides every row inside it, including the currently open thread, and shows live status on its header.
- Layout changes (drag, ungroup, Snooze/Settle shelf moves) apply without confirmation modals, show a footer undo notice, and reverse with `Cmd+Z` / `Ctrl+Z`.
- Every drag action has a menu equivalent (Move up, Move down, Add to group, Ungroup threads).
- `Cmd+Z` / `Ctrl+Z` inside text inputs and editors still undoes text, never sidebar moves.
- Group tints and status colors use paired light and dark alpha scales so both themes stay legible.

### Engineering constraints

- **No SQLite migrations or new RPCs:** new toggles and manual project order live in device-local `ClientSettingsSchema` (proposed as opt-in defaults under Labs, wired into Settings Search and Reset), plus two command IDs in `keybindings.ts`. Thread groups and thread order keys reuse upstream `threadGroups` and `activeOrderKey`.
- **Project order is per device:** manual project order stays local to each client (desktop and `app.t3.codes` keep their own), while server `threadGroups` and thread order keys sync across devices.
- **Built on upstream primitives:** reuses `SidebarOutline` for layout and `createOptimisticThreadLifecycle` for instant Read/Unread while keeping offline retry intact.
- **Existing behavior and i18n:** preserves drag-to-composer context drops and the `t3_thread_group` agent tool; new labels and undo notices go through the existing i18n pipeline.
- **Mobile:** unchanged for now (web and desktop only).
- **Performance:** CSS transitions on state change only, no continuously repainting GPU animations, and no extra WebSocket payloads.

### Open questions

1. **Group scope:** Keep groups strictly single-project inside their folder (each thread appears once), or promote multi-project groups to the root as `@erkineren` explored in #57328?
2. **Float-to-top:** Keep separate switches for ungrouped and grouped threads, or merge them into one?
3. **Landing in pieces:** If manual ordering needs more design work, would smaller fixes like hover status icons and instant Read/Unread be welcome first?
4. **Project order sync:** Is device-local project order fine to start, or should it move to server state so it follows you across devices?

---

## Optional Cross-Link Comment for #57328

_(Post only after creating the main Ideas discussion above, replacing `<DISCUSSION_URL>`.)_

```markdown
Nice prototype. Keeping single-project groups inside their project folder so each thread appears once has held up well in daily use too.

I wrote up a short spec and working clips from a local fork covering tinted in-folder groups, project-scoped group suggestions, manual ordering, session `Cmd+Z` undo, and row-state fixes (hover status icons and instant read/unread): <DISCUSSION_URL>
```

---

## Captured Local Assets (Gitignored)

All files live in `docs/custom/discussions/assets/boring-sidebar-ergonomics/` and were captured in full three-pane desktop framing (`1440x820`, dark graphite T3 surface, calm wireframe center and right-panel placeholders, zero dev header artwork) from an isolated demo state (`dev-mac`, `project-1`, `project-2`, `project-3`) with zero private data:

| File                           | Format | Dimensions | FPS / Duration     | Size     | Upload note                                                                   |
| ------------------------------ | ------ | ---------- | ------------------ | -------- | ----------------------------------------------------------------------------- |
| `01-hero-groups-drag-undo.gif` | GIF    | `1080x616` | `20 fps` / `8.5s`  | `1.1 MB` | Full-window hero clip, seamless loop (MP4 backup: `101 KB`)                   |
| `02-sidebar-overview.png`      | PNG    | `1600x912` | Retina still       | `374 KB` | Full-window 3-pane rest state                                                 |
| `03-hover-read-collapse.gif`   | GIF    | `1080x616` | `20 fps` / `10.5s` | `1.3 MB` | Full-window hover icons, instant unread, full collapse (MP4 backup: `132 KB`) |
