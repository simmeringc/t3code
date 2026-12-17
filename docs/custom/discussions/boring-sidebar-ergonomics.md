# Draft: Boring sidebar: in-folder thread groups, manual ordering, undo, and cleaner row states

- **Target repository:** `pingdotgg/t3code`
- **Category:** [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas)
- **Status:** `Ready to Review`
- **Local media folder (gitignored):** `docs/custom/discussions/assets/boring-sidebar-ergonomics/`
- **Related upstream issues / discussions:** `#51232`, `#57328`, `#45667`, `#48073`, `#56171`, `#49117`

---

## Suggested Discussion Title

```text
Boring sidebar: in-folder thread groups, manual ordering, undo, and cleaner row states
```

---

## Ready-to-Paste Body

> _Note: Everything below runs on a local fork with fictional demo data so I could test how it feels in real use. Sharing clips and notes here for feedback, not pushing an unsolicited PR._

### Problem

When you run a dozen active projects in **Boring sidebar (group by project)**, a few rough edges get in the way fast:

- Thread groups disappear from active project folders (`#51232`), showing up only once threads are settled.
- Projects and threads jump around with no manual order (`#48073`, `#56171`, `#49117`), and collapsing a project still leaves the active thread peeking out underneath.
- Turning Boring sidebar or two-line rows on and off still takes a trip into Settings (`#45667`).
- Row states are harder to scan than they need to be: grouped rows drop the status word in two-line mode, hovering a row ghosts the status label behind Snooze and Settle, active selection lights up both the tinted group header and the active thread, and toggling Read or Unread waits on a server roundtrip.

### What I tested

<!-- upload: docs/custom/discussions/assets/boring-sidebar-ergonomics/01-overview-sidebar.png -->

_Boring sidebar with tinted in-folder groups (`Release 2.4`, `Auth refactor`), full status words (`Working`, `Input`, `Done`), hover-only group header fill so the active thread stays the clear focus, and quick header toggles._

#### 1. Quick header toggles and keybindings (`#45667`)

- Added a **Boring sidebar** icon toggle to the sidebar header, plus a bindable `sidebar.toggleBoring` command in the Command Palette and Keybindings.
- Added a **Two-line folder rows** toggle right beside it when Boring mode is on (`sidebar.toggleBoringMultiline`). Turning it off also collapses grouped rows to one clean line.

#### 2. Tinted in-folder groups and cleaner highlights (`#51232`, `#57328`)

- Colored thread groups render inside their project folder with a soft tint behind their rows.
- "Add to group" suggests only groups from the current project, and grouping across multiple folders creates separate per-folder groups instead of linking unrelated projects.
- Member rows get brighter group-tinted hover and active fills, tinted group headers highlight only on hover (so the active child stays the clear focus), and **Ungroup threads** runs right away with one-press `Cmd+Z` undo.

#### 3. Manual ordering, full collapse, and session undo (`#48073`, `#56171`, `#49117`)

- Drag projects directly with a drop-edge indicator, and drag ungrouped threads above, below, or into groups (including between a project header and its first group). Context menus also include **Move up** and **Move down**.
- Split float-to-top under _Labs > Boring sidebar_ into two switches: project threads vs. grouped threads.
- Collapsing a project hides every row inside it, even the active thread, while keeping the count and live status dot on the folder header.
- `Cmd+Z` undoes recent moves across projects, threads, groups, and shelves without intercepting text inputs.

<!-- upload: docs/custom/discussions/assets/boring-sidebar-ergonomics/02-groups-drag-undo.gif -->

_Dragging a thread into a tinted group, toggling two-line folder rows on and off (including grouped rows), instant Ungroup, and one-press `Cmd+Z` undo._

#### 4. Readable row states and instant feedback

- Grouped rows always show the full status word alongside the icon (`Working` in cyan, `Waiting` in orange, `Done` in green, `Woke` in blue), matching ungrouped rows.
- Hovering a row hides only the status word and keeps the colored icon next to Snooze and Settle, with no ghosted text behind the buttons.
- Read and Unread update right away using the optimistic thread lifecycle layer, and inline rename stays in the sidebar whenever the active thread row is visible.

<!-- upload: docs/custom/discussions/assets/boring-sidebar-ergonomics/03-hover-read-collapse.gif -->

_Compact status icon beside hover actions (no ghosting), instant optimistic Mark unread, and full project collapse hiding the active thread._

### Keeping it light

No SQLite migrations (new preferences live in local `ClientSettingsSchema` and default off), reuses `threadGroups` and optimistic lifecycle helpers, and adds no continuous GPU animations.

### Open questions

1. **Single-project vs. cross-project groups:** Keeping groups inside one project folder means every thread appears once. In `#57328`, `@erkineren` floated cross-project groups to the root. Which feels right for upstream?
2. **Float-to-top:** Is splitting project threads and grouped threads worth two toggles, or is one toggle cleaner?
3. **Small wins first:** Even if full in-folder ordering waits, would smaller pieces like the hover status icon fix or optimistic Read/Unread be worth splitting out on their own?

---

## Optional Cross-Link Comment for `#57328`

_(Post only after creating the main Ideas discussion above, replacing `<DISCUSSION_URL>`.)_

```markdown
Nice prototype `@erkineren`. Keeping single-project groups nested inside their project folder so each thread appears once has felt really natural in daily use too.

I tested a similar Boring sidebar setup locally with tinted in-folder groups, project-scoped group suggestions, manual ordering, session `Cmd+Z` undo, and a few row-state fixes (hover status icons and instant read/unread). Posted a short writeup with clips here if you want to compare notes: <DISCUSSION_URL>
```

---

## Captured Local Assets (Gitignored)

All files live in `docs/custom/discussions/assets/boring-sidebar-ergonomics/` and were captured from an isolated fictional dev state (`dev-mac`, `mobile-kit`, `acme-web`, `acme-api`) with zero private paths, credentials, or personal data:

| File                         | Format | Dimensions  | Duration | Size     | Upload note                                                            |
| ---------------------------- | ------ | ----------- | -------- | -------- | ---------------------------------------------------------------------- |
| `01-overview-sidebar.png`    | PNG    | `1280x1052` | Still    | `927 KB` | Drop directly into GitHub Discussion editor                            |
| `02-groups-drag-undo.gif`    | GIF    | `720x592`   | `10.5s`  | `1.3 MB` | Drop into GitHub editor for inline auto-loop (or use `.mp4`, `253 KB`) |
| `03-hover-read-collapse.gif` | GIF    | `720x592`   | `9.3s`   | `967 KB` | Drop into GitHub editor for inline auto-loop (or use `.mp4`, `190 KB`) |
