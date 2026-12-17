# Draft: Boring sidebar: thread groups inside projects, manual ordering, and header toggles (+ working prototype)

- **Target repository:** `pingdotgg/t3code`
- **Category:** [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas)
- **Status:** `Ready to Publish`
- **Live fork draft preview:** https://github.com/simmeringc/t3code/pull/1
- **Local media folder (gitignored):** `docs/custom/discussions/assets/boring-sidebar-ergonomics/`

---

## Suggested Discussion Title

```text
Boring sidebar: thread groups inside projects, manual ordering, and header toggles (+ working prototype)
```

---

## Ready-to-Paste Body

### Overview

Boring sidebar (group by project) keeps multi-repo workspaces calm, but thread groups disappear inside active projects, projects and threads jump around on activity, and switching modes means opening Settings. Here is a working local prototype of opt-in upgrades (tinted thread groups inside project folders, manual project/group/thread ordering, header toggles, and consistent row states), and I am happy to push a clean branch if anyone wants to try it out.

<!-- upload: docs/custom/discussions/assets/boring-sidebar-ergonomics/boring-sidebar-demo.gif -->

_Walkthrough: tinted groups inside project folders, header toggles (Boring sidebar and two-line rows), dragging threads in and out of groups, reordering groups and projects, compact hover status icons, instant Mark unread, ungrouping and settling groups from the context menu, and full project collapse._

### Design considerations

- **Single-project groups:** Active groups stay inside their own project folder with a soft tint wash; "Add to group" only suggests groups in the current project so unrelated repos never link together.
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

All files live in `docs/custom/discussions/assets/boring-sidebar-ergonomics/` and were captured in zoomed-in pure sidebar framing (`344x860` logical / `690x1720` Retina cropped to `400x998`, `#1c1c1e` dark graphite surface, live bottom commentary bar, contrasting Violet/Emerald/Rose group tints, zero dev header artwork, zero tooltip pop-outs, zero clipped footer toasts, zero focus rings) from an isolated demo state (`dev-mac`, `project-1`, `project-2`, `project-3`) with zero private data:

| File                      | Format | Dimensions | FPS / Duration     | Size     | Upload note                                                                                             |
| ------------------------- | ------ | ---------- | ------------------ | -------- | ------------------------------------------------------------------------------------------------------- |
| `boring-sidebar-demo.gif` | GIF    | `400x998`  | `25 fps` / `29.6s` | `6.7 MB` | Single zoomed-in sidebar walkthrough covering all 12 narrated cursor/context-menu flows (MP4: `884 KB`) |
