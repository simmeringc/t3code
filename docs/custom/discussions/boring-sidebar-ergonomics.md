# Draft: Boring sidebar with thread groups inside projects, manual ordering and undo

- **Target repository:** `pingdotgg/t3code`
- **Category:** [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas)
- **Status:** `Ready to Publish`
- **Live fork draft preview:** https://github.com/simmeringc/t3code/pull/1
- **Local media folder (gitignored):** `docs/custom/discussions/assets/boring-sidebar-ergonomics/`

---

## Suggested Discussion Title

```text
Boring sidebar with thread groups inside projects, manual ordering and undo
```

---

## Ready-to-Paste Body

### Overview

I built a version of Boring sidebar where you can group threads inside each project and drag them into the order you want.

The part I like most is what happens when an agent starts working. The status changes and the thread stays exactly where I put it.

<!-- upload: docs/custom/discussions/assets/boring-sidebar-ergonomics/01-hero-groups-drag-undo.gif -->

_Watch `Fix dark mode flash`. I drag it into `Auth`, toggle two-line rows on and off, then hit `Cmd+Z`. It lands right back below `Upgrade Vite to v7`._

### Features and benefits

#### See which thread needs you

<!-- upload: docs/custom/discussions/assets/boring-sidebar-ergonomics/02-sidebar-overview.png -->

I've got `Add session revoke API` open in `Auth`. The OAuth fix is still running. One glance at `Billing` tells me the invoice export is done and `Stripe webhook retries` needs my input.

The subtle group colors make it easy to follow related work across a busy sidebar. Only the thread I'm reading gets the stronger highlight.

#### Put things where you want them

Drag projects to reorder them. A line shows where each folder will land.

Inside a project, you can drop a thread above, below or into a group. You can even put a one-off task right at the top, between the folder header and its first group. **Move up** and **Move down** work from the context menu too.

Prefer to have activity float to the top? **Labs > Boring sidebar** has two independent switches. One controls ungrouped project threads, the other controls grouped threads. Both are opt-in.

#### Change the view without leaving your thread

The **Boring sidebar** button beside Search switches between the flat list and project folders. A second button appears in folder view for **Two-line folder rows**. Turn it off and grouped threads fit on one line again too.

Both controls are available in the Command Palette and Keybindings.

#### Make room without losing track

<!-- upload: docs/custom/discussions/assets/boring-sidebar-ergonomics/03-hover-read-collapse.gif -->

When I hover over the OAuth and Stripe threads, their colored status icons stay visible beside Snooze and Settle.

I mark `Add --dry-run flag` unread and its green **Done** badge comes right back. Then I collapse `project-1`. Even the open thread disappears, and the little cyan dot tells me work is still running inside.

### UI/UX rules

- Each thread appears once. **Add to group** suggests groups from the same project. Grouping a selection across projects creates one independent group per folder.
- Member rows brighten in their group color on hover or selection. Group headers highlight only on hover.
- Both row layouts show full status words inside groups. **Working** is cyan, **Input** indigo, **Waiting** orange, **Done** green and **Woke** blue. On hover, the word disappears completely so no text shows through the action buttons.
- **Mark read** and **Mark unread** update immediately. **Rename** edits the active thread directly in the sidebar whenever its row is visible.
- **Ungroup threads** takes effect without a confirmation dialog. A brief footer notice confirms moves and undos.
- `Cmd+Z` or `Ctrl+Z` steps back through project, thread, group and Snooze/Settle shelf moves for the current session, newest first. Text fields and editors keep their own undo.

### Engineering constraints

No SQLite migrations or new WebSocket RPCs. Web and desktop only for now, with mobile unchanged.

- Keep the new switches and manual project order in device-local `ClientSettingsSchema`, with opt-in settings under Labs and support for Settings Search and Reset.
- Reuse `threadGroups` and `activeOrderKey` so groups and thread order sync across devices. Project folder order stays local to each device.
- Register `sidebar.toggleBoring` and `sidebar.toggleBoringMultiline` through the existing command system.
- Reuse `SidebarOutline` and `createOptimisticThreadLifecycle`, including offline retries for read and unread changes. Preserve drag-to-composer context drops and `t3_thread_group`.
- Use the existing i18n pipeline for labels and notices. Pair light and dark alpha scales for group colors. Limit motion to CSS transitions on state changes.

### Open questions

1. If a release spans two repos, would you want a group inside each project or one shared group at the top level?
2. Would you use separate float-to-top settings for grouped and ungrouped threads, or would one switch be enough?
3. Should your project order follow you across devices?

### Related discussions

- [Toggling Boring sidebar from the Command Palette](https://github.com/pingdotgg/t3code/discussions/45667)
- [Missing active thread groups in project view](https://github.com/pingdotgg/t3code/issues/51232)
- [Showing thread groups alongside project folders](https://github.com/pingdotgg/t3code/discussions/57328)
- [Nested folders, thread priority and manual ordering](https://github.com/pingdotgg/t3code/discussions/48073)
- [Projects jumping after sending a message](https://github.com/pingdotgg/t3code/issues/56171)
- [Working threads jumping to the top of a project](https://github.com/pingdotgg/t3code/issues/49117)

---

_I recorded these demos on an unofficial local fork using fictional data. I'm sharing the design for feedback and will only open a PR if the maintainers want one._

---

## Optional Cross-Link Comment for #57328

_(Post only after creating the main Ideas discussion above, replacing `<DISCUSSION_URL>`.)_

```markdown
I tried a variation where each thread appears once. In your release example, `backend` and `frontend` would each get their own group inside their project folder.
[Here's the working demo](DISCUSSION_URL), including drag and drop and undo. Would you still want a single view of the whole release?
```

---

## Captured Local Assets (Gitignored)

All files live in `docs/custom/discussions/assets/boring-sidebar-ergonomics/` and were captured in full three-pane desktop framing (`1440x820`, dark graphite T3 surface, calm wireframe center and right-panel placeholders, zero dev header artwork) from an isolated demo state (`dev-mac`, `project-1`, `project-2`, `project-3`) with zero private data:

| File                           | Format | Dimensions | FPS / Duration     | Size     | Upload note                                                                   |
| ------------------------------ | ------ | ---------- | ------------------ | -------- | ----------------------------------------------------------------------------- |
| `01-hero-groups-drag-undo.gif` | GIF    | `1080x616` | `20 fps` / `8.5s`  | `1.1 MB` | Full-window hero clip, seamless loop (MP4 backup: `101 KB`)                   |
| `02-sidebar-overview.png`      | PNG    | `1600x912` | Retina still       | `374 KB` | Full-window 3-pane rest state                                                 |
| `03-hover-read-collapse.gif`   | GIF    | `1080x616` | `20 fps` / `10.5s` | `1.3 MB` | Full-window hover icons, instant unread, full collapse (MP4 backup: `132 KB`) |
