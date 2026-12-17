# Draft: Boring sidebar: in-folder thread groups, manual ordering, header toggles, and consistent row states

- **Target repository:** `pingdotgg/t3code`
- **Category:** [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas)
- **Status:** `Ready to Publish`
- **Live fork draft preview:** https://github.com/simmeringc/t3code/pull/1
- **Local media folder (gitignored):** `docs/custom/discussions/assets/boring-sidebar-ergonomics/`

---

## Suggested Discussion Title

```text
Boring sidebar: in-folder thread groups, manual ordering, header toggles, and consistent row states
```

---

## Ready-to-Paste Body

### Overview

Boring sidebar (group by project) keeps multi-repo workspaces calm, but thread groups disappear inside active projects, projects and threads jump around on activity, and switching sidebar modes requires a trip to Settings. Below is a set of opt-in upgrades tested on a local fork: tinted thread groups inside project folders, manual ordering for projects/groups/threads, header toggles, and consistent row states, with no database migrations or new WebSocket RPCs.

<!-- upload: docs/custom/discussions/assets/boring-sidebar-ergonomics/boring-sidebar-demo.gif -->

_Header toggles (Boring sidebar and two-line rows), dragging threads into groups, reordering groups and projects, compact hover status icons, instant Mark unread, settling a whole group via context menu, and full project collapse._

### Design considerations

- **One thread, one place:** Active thread groups render inside their own project folder with a soft tint wash (`project-1` with two groups, `project-2` with one, `project-3` with none). "Add to group" suggests only groups in the current project, and multi-project selections split into independent per-folder groups so unrelated repos never link together.
- **Single focal point:** Member rows brighten in their group tint on hover and selection, while group headers highlight on hover only so the open thread remains the single active row.
- **Manual ordering with safe defaults:** Projects, thread groups, and ungrouped threads can be dragged into any interleaved order (including dropping ungrouped threads above the first group), with **Move up** and **Move down** context-menu equivalents for every drag. Two separate opt-in Labs switches let users re-enable float-to-top independently for ungrouped project threads and grouped threads.
- **Full project collapse:** Collapsing a project hides every row inside it, including the currently open thread, while keeping the hidden thread count and live status dot visible on the folder header.
- **Whole-group triage and session undo:** Project thread groups can be settled together into the Settled shelf or ungrouped immediately without confirmation modals. Recent project, thread, group, and shelf moves undo step-by-step via `Cmd+Z` / `Ctrl+Z` (without intercepting undo inside text inputs or editors) with a brief footer notice.
- **Header toggles and shortcuts:** Compact icon buttons in the sidebar header toggle **Boring sidebar** and **Two-line folder rows** (the second appears while Boring mode is active and also collapses grouped rows to one line). Both register as commands (`sidebar.toggleBoring`, `sidebar.toggleBoringMultiline`) for the Command Palette and Keybindings.
- **Consistent row states and instant feedback:** Grouped rows always show the full status word alongside their icon in both one-line and two-line layouts (**Working**, **Input**, **Waiting**, **Done**, **Woke**). On hover, only the text hides while the colored icon stays beside Snooze and Settle with zero overlap. **Mark read** and **Mark unread** update optimistically with offline retry, and **Rename** edits inline in the sidebar whenever the row is visible.
- **Upstream-friendly boundaries:** No SQLite migrations or new WebSocket RPCs. New toggles and device-local project order live in `ClientSettingsSchema` (wired into Labs, Settings Search, and Reset), while groups and thread order reuse upstream `threadGroups` and `activeOrderKey` for cross-device sync. Tints use paired light/dark alpha scales, copy routes through i18n, and motion stays CSS-only with no continuously repainting animations.

### Related discussions and issues

- [Toggling Boring sidebar from the Command Palette](https://github.com/pingdotgg/t3code/discussions/45667)
- [Missing active thread groups in project view](https://github.com/pingdotgg/t3code/issues/51232)
- [Showing thread groups alongside project folders](https://github.com/pingdotgg/t3code/discussions/57328)
- [Nested folders, thread priority and manual ordering](https://github.com/pingdotgg/t3code/discussions/48073)
- [Projects jumping after sending a message](https://github.com/pingdotgg/t3code/issues/56171)
- [Working threads jumping to the top of a project](https://github.com/pingdotgg/t3code/issues/49117)

---

_Recorded on an unofficial local fork using sample data (`dev-mac`, `project-1`, `project-2`, `project-3`). Shared for design feedback; no PR will be opened unless maintainers want one._

---

## Optional Cross-Link Comment for #57328

_(Post only after creating the main Ideas discussion above, replacing `<DISCUSSION_URL>`.)_

```markdown
We tested a similar approach on a local fork where each thread stays inside its own project folder so it appears once, with tinted in-folder groups, manual ordering, header toggles, and consistent row states. Full overview and demo here if useful to compare approaches: <DISCUSSION_URL>
```

---

## Captured Local Assets (Gitignored)

All files live in `docs/custom/discussions/assets/boring-sidebar-ergonomics/` and were captured in zoomed-in pure sidebar framing (`344x860` logical / `690x1720` Retina cropped to `420x1046`, `#1c1c1e` dark graphite surface, zero dev header artwork, zero tooltip pop-outs, zero clipped footer toasts, zero focus rings) from an isolated demo state (`dev-mac`, `project-1`, `project-2`, `project-3`) with zero private data:

| File                      | Format | Dimensions | FPS / Duration     | Size     | Upload note                                                                                            |
| ------------------------- | ------ | ---------- | ------------------ | -------- | ------------------------------------------------------------------------------------------------------ |
| `boring-sidebar-demo.gif` | GIF    | `420x1046` | `25 fps` / `27.2s` | `7.0 MB` | Single zoomed-in sidebar walkthrough covering all 10 visible cursor/context-menu flows (MP4: `932 KB`) |
