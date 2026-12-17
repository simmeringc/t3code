# Draft: Boring sidebar: groups inside folders, drag to reorder, Cmd+Z to undo

- **Target repository:** `pingdotgg/t3code`
- **Category:** [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas)
- **Status:** `Ready to Review`
- **Live fork draft preview:** https://github.com/simmeringc/t3code/pull/1
- **Local media folder (gitignored):** `docs/custom/discussions/assets/boring-sidebar-ergonomics/`
- **Related upstream issues / discussions:** pingdotgg/t3code#51232, pingdotgg/t3code#57328, pingdotgg/t3code#45667, pingdotgg/t3code#48073, pingdotgg/t3code#56171, pingdotgg/t3code#49117

---

## Suggested Discussion Title

```text
Boring sidebar: groups inside folders, drag to reorder, Cmd+Z to undo
```

---

## Ready-to-Paste Body

> This runs on a local fork with made-up demo data. It isn't an official release and I'm not opening a PR. I wanted to see how these ideas feel in real use before asking whether they belong upstream.

<!-- upload: docs/custom/discussions/assets/boring-sidebar-ergonomics/01-hero-groups-drag-undo.gif -->

_Drag a thread into a violet group, turn two-line rows on and back off, press `Cmd+Z`._

I keep about a dozen projects open in Boring sidebar (group by project), and a few things kept getting in my way. Groups only appear once their threads settle. Nothing stays where I put it. Turning Boring mode on or off means a trip to Settings. And row states are hard to scan. Here's what I tried.

### Toggles in the header

The sidebar header gets two small buttons. One turns Boring sidebar on and off, the other turns two-line rows on and off. Both are commands (`sidebar.toggleBoring`, `sidebar.toggleBoringMultiline`), so you can run them from the command palette or bind them to keys. With two-line off, grouped rows drop to a single line too. (pingdotgg/t3code#45667)

### Groups live inside their folder

<!-- upload: docs/custom/discussions/assets/boring-sidebar-ergonomics/02-sidebar-overview.png -->

_Groups sit in their folders, and the thread you have open is the only highlighted row._

A colored group now sits inside its project folder, with a soft wash of its color behind the rows. Member rows brighten in the group's color on hover or when selected. The group header only lights up on hover, so the thread you have open stays the one thing that stands out.

"Add to group" only suggests groups from the same project. Grouping threads from two folders makes a separate group in each, so unrelated projects never get tied together. Ungroup happens instantly. (pingdotgg/t3code#51232, pingdotgg/t3code#57328)

### Put things where you want them

You can drag a project at any time, and a line shows where it will land. You can drag a thread above, below, or into a group, including the slot between a folder header and its first group. If you'd rather not drag, the right-click menu has **Move up** and **Move down**. Float-to-top is now two switches under _Labs > Boring sidebar_: one for project threads, one for grouped threads.

Collapsing a project now hides everything inside it, even the thread you're on. The folder keeps its count and live status dot.

`Cmd+Z` undoes recent moves this session, including moves of projects, threads, groups and shelves. It leaves text fields alone. (pingdotgg/t3code#48073, pingdotgg/t3code#56171, pingdotgg/t3code#49117)

### Rows that say what's happening

Grouped rows now show the full status word, like ungrouped rows already do. Each status has its own color: cyan **Working**, orange **Waiting**, green **Done**, blue **Woke**. On hover the word steps aside and a small colored icon sits next to Snooze and Settle, so no text shows through behind the buttons. Read and Unread change instantly instead of waiting for the server. Rename always happens inline in the sidebar.

<!-- upload: docs/custom/discussions/assets/boring-sidebar-ergonomics/03-hover-read-collapse.gif -->

_Hover a row, mark a thread unread, collapse the folder._

### Kept small

There are no SQLite migrations. Every new preference is a local client setting that defaults to off. It reuses the existing `threadGroups` and optimistic lifecycle code, and nothing animates continuously.

### Questions

1. Should groups stay inside one project folder so each thread shows up once? Or should they be able to span projects and sit at the root, as `@erkineren` suggested in pingdotgg/t3code#57328?
2. Is float-to-top worth two switches, or should it stay one?
3. If the ordering work is too much to take on, would the small fixes (the hover status icon, instant Read/Unread) be welcome on their own?

---

## Optional Cross-Link Comment for pingdotgg/t3code#57328

_(Post only after creating the main Ideas discussion above, replacing `<DISCUSSION_URL>`.)_

```markdown
Nice prototype. I ended up in the same place, keeping groups inside their project folder so each thread shows up once, and it's held up well in daily use.

I tried a similar setup on a local fork: tinted groups inside folders, group suggestions limited to the current project, drag to reorder, `Cmd+Z`, and a few row-state fixes. Clips and notes are here if you want to compare: <DISCUSSION_URL>
```

---

## Captured Local Assets (Gitignored)

All files live in `docs/custom/discussions/assets/boring-sidebar-ergonomics/` and were captured in full three-pane desktop framing (`1440x820`, dark graphite T3 surface, calm wireframe center and right-panel placeholders, zero dev header artwork) from an isolated demo state (`dev-mac`, `project-1`, `project-2`, `project-3`) with zero private data:

| File                           | Format | Dimensions | FPS / Duration     | Size     | Upload note                                                                   |
| ------------------------------ | ------ | ---------- | ------------------ | -------- | ----------------------------------------------------------------------------- |
| `01-hero-groups-drag-undo.gif` | GIF    | `1080x616` | `20 fps` / `8.5s`  | `1.1 MB` | Full-window hero clip, seamless loop (MP4 backup: `101 KB`)                   |
| `02-sidebar-overview.png`      | PNG    | `1600x912` | Retina still       | `374 KB` | Full-window 3-pane rest state                                                 |
| `03-hover-read-collapse.gif`   | GIF    | `1080x616` | `20 fps` / `10.5s` | `1.3 MB` | Full-window hover icons, instant unread, full collapse (MP4 backup: `132 KB`) |
