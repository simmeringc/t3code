# Draft: Boring sidebar: in-folder thread groups, manual ordering, session undo, and consistent row states

- **Target repository:** `pingdotgg/t3code`
- **Category:** [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas)
- **Status:** `Ready to Publish`
- **Live fork draft preview:** https://github.com/simmeringc/t3code/pull/1
- **Local media folder (gitignored):** `docs/custom/discussions/assets/boring-sidebar-ergonomics/`

---

## Suggested Discussion Title

```text
Boring sidebar: in-folder thread groups, manual ordering, session undo, and consistent row states
```

---

## Ready-to-Paste Body

### Overview

Boring sidebar groups threads by project, which works well once five or more repositories are active at once. In practice, a few gaps hold it back: thread groups disappear from active project folders, projects and threads reorder themselves on activity with no way to pin a layout, switching sidebar modes requires opening Settings, and row states collide with hover actions or drop status labels inside groups.

This proposal covers four opt-in upgrades tested on a local fork: tinted thread groups inside project folders, manual ordering with session undo, header toggles with keybindings, and consistent row states with instant read/unread updates. None requires a database migration or new WebSocket RPCs.

<!-- upload: docs/custom/discussions/assets/boring-sidebar-ergonomics/01-hero-groups-drag-undo.gif -->

_Dragging `Fix dark mode flash` into `Auth`, toggling two-line folder rows on and off, and undoing the move with `Cmd+Z`._

### What changes and why

#### 1. Thread groups inside project folders

<!-- upload: docs/custom/discussions/assets/boring-sidebar-ergonomics/02-sidebar-overview.png -->

_`Auth` and `Billing` rendered inside `project-1` and `project-2`, with only the open thread highlighted and full status labels on every row._

Active thread groups render inside their project folder with a soft tint wash behind their rows, keeping related threads clustered without pulling them out of their project. "Add to group" suggests only groups from the current project, and grouping threads across multiple projects creates one independent group per folder so unrelated repositories never link together.

Member rows brighten in their group tint on hover and selection, while group headers highlight on hover only so the open thread remains the single highlighted row. **Ungroup threads** runs immediately without a confirmation dialog.

#### 2. Manual ordering, full collapse, and session undo

Projects can be dragged directly into any order, with a drop line indicating placement. Inside a project folder, ungrouped threads can be dragged above, below, or into groups, including the slot between a folder header and its first group. **Move up** and **Move down** in context menus provide the same ordering without dragging.

For users who still want active work to surface automatically, **Labs > Boring sidebar** exposes two separate opt-in float-to-top switches: one for ungrouped project threads and one for grouped threads. When off, threads stay in place as their status changes.

Collapsing a project hides every row inside it, including the currently open thread, while keeping the hidden thread count and live status dot on the folder header. `Cmd+Z` (`Ctrl+Z` on Windows and Linux) steps back through recent project, thread, group, and Snooze/Settle shelf moves in the current session, with a brief footer notice confirming each move and undo.

#### 3. Header toggles and keybindings

Two compact icon buttons in the sidebar header toggle **Boring sidebar** and **Two-line folder rows** (the second appears while Boring sidebar is active). Turning two-line rows off collapses grouped rows inside project folders to a single line as well. Both actions register as commands (`sidebar.toggleBoring`, `sidebar.toggleBoringMultiline`) for the Command Palette and Keybindings.

#### 4. Consistent row states and instant feedback

<!-- upload: docs/custom/discussions/assets/boring-sidebar-ergonomics/03-hover-read-collapse.gif -->

_Hovering `Working` and `Input` rows keeps their colored status icons beside Snooze and Settle, `Mark unread` updates immediately, and collapsing `project-1` hides the open thread while keeping count `4` and the cyan status dot._

Grouped rows always display the full status word alongside their icon in both one-line and two-line layouts (**Working** cyan, **Input** indigo, **Waiting** orange, **Done** green, **Woke** blue), matching ungrouped rows. On hover, only the status word hides while the colored icon stays beside Snooze and Settle so no text overlaps the action buttons.

**Mark read** and **Mark unread** update optimistically instead of waiting on a server roundtrip. **Rename** edits the active thread inline in the sidebar whenever its row is visible rather than falling back to the top chat header.

### UI/UX specification

- Each thread appears once in Boring sidebar; groups never bridge unrelated projects.
- Only the open thread row receives the full active fill; tinted group headers highlight on hover only.
- Hovering any row preserves its status icon beside Snooze and Settle with zero overlapping text.
- Collapsing a project hides every row inside it, including the active thread, while showing the thread count and live status dot on the header.
- Drag, ungroup, and Snooze/Settle shelf moves apply without confirmation modals, show a brief footer confirmation, and undo with `Cmd+Z` / `Ctrl+Z` without intercepting undo inside text inputs or editors.
- Every drag operation has a context-menu equivalent (**Move up**, **Move down**, **Add to group**, **Ungroup threads**).

### Engineering constraints

- **No SQLite migrations or new WebSocket RPCs:** new toggles and manual project order live in device-local `ClientSettingsSchema` (proposed as opt-in Labs settings, wired into Settings Search and Reset), plus two command IDs in `keybindings.ts`.
- **Sync boundary:** groups and thread order keys reuse upstream `threadGroups` and `activeOrderKey` and sync across devices; manual project folder order stays local to each client.
- **Upstream primitives:** builds on `SidebarOutline` and `createOptimisticThreadLifecycle` (preserving offline retry for read/unread), and keeps drag-to-composer context drops and `t3_thread_group` intact.
- **Theming, i18n, and performance:** group tints use paired light and dark alpha scales, all new copy routes through the existing i18n pipeline, and motion is limited to state-driven CSS transitions with no continuously repainting animations.
- **Surface scope:** web and desktop first; mobile is unchanged in this scope.

### Open questions

1. **Group scope:** Should groups in Boring sidebar stay strictly single-project inside their folder, or promote multi-project groups to the top level?
2. **Float-to-top switches:** Are separate switches for ungrouped and grouped threads worth keeping, or should they collapse into a single toggle?
3. **Project order sync:** Is device-local project order acceptable to start, or should manual project order live on the server so it syncs across devices?

### Related discussions

- [Toggling Boring sidebar from the Command Palette](https://github.com/pingdotgg/t3code/discussions/45667)
- [Missing active thread groups in project view](https://github.com/pingdotgg/t3code/issues/51232)
- [Showing thread groups alongside project folders](https://github.com/pingdotgg/t3code/discussions/57328)
- [Nested folders, thread priority and manual ordering](https://github.com/pingdotgg/t3code/discussions/48073)
- [Projects jumping after sending a message](https://github.com/pingdotgg/t3code/issues/56171)
- [Working threads jumping to the top of a project](https://github.com/pingdotgg/t3code/issues/49117)

---

_Recorded on an unofficial local fork using sample data (`project-1`, `project-2`, `project-3`). Shared for design feedback; no PR will be opened unless maintainers want one._

---

## Optional Cross-Link Comment for #57328

_(Post only after creating the main Ideas discussion above, replacing `<DISCUSSION_URL>`.)_

```markdown
We tested a similar approach on a local fork where each thread stays inside its own project folder so it appears once, with tinted in-folder groups, manual ordering, session undo, and consistent row states. Full spec and demos here if useful to compare approaches: <DISCUSSION_URL>
```

---

## Captured Local Assets (Gitignored)

All files live in `docs/custom/discussions/assets/boring-sidebar-ergonomics/` and were captured in full three-pane desktop framing (`1440x820`, `332px` dark graphite sidebar, calm wireframe center and right-panel placeholders, zero dev header artwork, zero tooltip pop-outs) from an isolated demo state (`dev-mac`, `project-1`, `project-2`, `project-3`) with zero private data:

| File                           | Format | Dimensions | FPS / Duration     | Size     | Upload note                                                                     |
| ------------------------------ | ------ | ---------- | ------------------ | -------- | ------------------------------------------------------------------------------- |
| `01-hero-groups-drag-undo.gif` | GIF    | `1080x616` | `25 fps` / `9.1s`  | `1.2 MB` | Single-take zero-cut hero clip, seamless loop (MP4: `120 KB`)                   |
| `02-sidebar-overview.png`      | PNG    | `1600x912` | Retina still       | `374 KB` | Full-window 3-pane rest state                                                   |
| `03-hover-read-collapse.gif`   | GIF    | `1080x616` | `25 fps` / `11.4s` | `996 KB` | Single-take zero-cut hover icons, instant unread, full collapse (MP4: `124 KB`) |
