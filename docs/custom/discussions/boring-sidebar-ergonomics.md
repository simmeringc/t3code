# [Feature]: thread groups inside Boring Sidebar projects, manual ordering, and header toggles (+ working implementation)

- **Target repository:** `pingdotgg/t3code`
- **Category:** [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas)
- **Status:** `Published`
- **Live Discussion:** https://github.com/pingdotgg/t3code/discussions/58978
- **Working branch:** https://github.com/simmeringc/t3code/tree/feat/boring-sidebar-upgrades
- **Fork preview PR (closed):** https://github.com/simmeringc/t3code/pull/1
- **Local media folder (gitignored):** `docs/custom/discussions/assets/boring-sidebar-ergonomics/`

---

## Suggested Discussion Title

```text
[Feature]: thread groups inside Boring Sidebar projects, manual ordering, and header toggles (+ working implementation)
```

---

## Ready-to-Paste Body

### Overview

Boring sidebar (group by project) keeps multi-repo workspaces organized, but thread groups disappear inside active projects, projects and threads jump around on activity, and switching modes means opening Settings. Here is a [working implementation](https://github.com/simmeringc/t3code/tree/feat/boring-sidebar-upgrades) of opt-in upgrades I've been using daily:

- **Header toggles:** Switch Boring sidebar and two-line/one-line rows directly from the sidebar header
- **Tinted thread groups inside project folders:** Keep active groups inside their project; drag threads in or out, and ungroup or settle whole groups from the context menu
- **Manual ordering:** Drag projects, thread groups, and threads into any order without rows jumping on activity
- **Full project collapse and consistent row states:** Collapse a project completely (including the open thread), keep compact colored status icons visible on hover, and update `Mark unread` instantly

<p align="center">
  <img src="https://github.com/user-attachments/assets/b08549e4-fec3-4cf1-98fa-f1912cc11f24" width="380" alt="Boring sidebar demo with live top commentary: tinted in-folder groups, header toggles, dragging threads in and out of groups, reordering groups and projects, compact hover status icons, instant Mark unread, ungrouping and settling groups via context menu, and full project collapse" />
</p>

<p align="center">
  <strong>Also great for grouping any looping or "autopilot" activity:</strong>
</p>

<p align="center">
  <img src="https://github.com/user-attachments/assets/f8fef5fc-e85a-42ef-8600-1649025738b3" width="440" alt="Grouped Autopilot threads nested inside project folders in Boring sidebar" />
</p>

### Design considerations

- **Single-project groups:** Active thread groups stay inside their own project folder with a soft tint wash; "Add to group" only suggests groups in the current project so unrelated repos never link together.
- **One focal point:** Only the open thread row carries the full active fill; tinted group headers highlight on hover only.
- **Manual order with opt-in floating:** Projects, groups, and threads drag into any interleaved order (with Move up/down menu fallbacks); separate opt-in Labs switches re-enable float-to-top for project threads and grouped threads.
- **Full project collapse:** Collapsing a project hides every row inside it, including the open thread, while keeping the hidden count and live status dot on the folder header.
- **Low-friction triage and undo:** Groups ungroup in place or settle as a unit without confirmation modals, and recent sidebar and shelf moves undo step-by-step via `Cmd+Z` / `Ctrl+Z` (ignoring text inputs).
- **Header toggles and consistent states:** Compact header icons (plus Command Palette and keybinding commands) toggle Boring mode and two-line rows across grouped and ungrouped rows; grouped rows show full status words, keep compact colored icons beside Snooze/Settle on hover, update read/unread optimistically, and rename inline in the sidebar.
- **Lightweight architecture:** No SQLite migrations or new WebSocket RPCs. New toggles and device-local project order live in client settings, while groups and thread order reuse existing synced fields, with paired light/dark tint alphas, i18n copy, and CSS-only transitions.

Curious whether any of these pieces fit where Boring sidebar is headed, or if anything here conflicts with how others organize multi-project workspaces.

### Related discussions and issues

- [Toggling Boring sidebar from the Command Palette](https://github.com/pingdotgg/t3code/discussions/45667)
- [Missing active thread groups in project view](https://github.com/pingdotgg/t3code/issues/51232)
- [Showing thread groups alongside project folders](https://github.com/pingdotgg/t3code/discussions/57328)
- [Nested folders, thread priority and manual ordering](https://github.com/pingdotgg/t3code/discussions/48073)
- [Projects jumping after sending a message](https://github.com/pingdotgg/t3code/issues/56171)
- [Working threads jumping to the top of a project](https://github.com/pingdotgg/t3code/issues/49117)

---

## Optional Cross-Link Comment for #57328

_(Post only after creating the main Ideas discussion above, replacing `<DISCUSSION_URL>`.)_

```markdown
We prototyped a similar approach where each thread stays inside its own project folder so it appears once, with tinted in-folder groups, manual ordering, header toggles, and consistent row states. Overview and demo here if useful to compare approaches: <DISCUSSION_URL>
```

---

## Captured Local Assets (Gitignored)

All files live in `docs/custom/discussions/assets/boring-sidebar-ergonomics/` and were captured in native 2x Retina zoomed-in pure sidebar framing (`688x1720` unscaled, `dither=none`, single macOS-style cursor, `#1c1c1e` dark graphite surface, live top commentary bar, contrasting Violet/Emerald/Rose group tints, zero dev header artwork, zero tooltip pop-outs, zero clipped footer toasts, zero focus rings) from an isolated demo state (`dev-mac`, `project-1`, `project-2`, `project-3`) with zero private data:

| File                      | Format | Dimensions | FPS / Duration       | Size     | Upload note                                                                                             |
| ------------------------- | ------ | ---------- | -------------------- | -------- | ------------------------------------------------------------------------------------------------------- |
| `boring-sidebar-demo.gif` | GIF    | `688x1720` | `14.3 fps` / `30.4s` | `8.7 MB` | Native unscaled 2x Retina zero-dither single-cursor walkthrough with top commentary bar (MP4: `2.3 MB`) |
