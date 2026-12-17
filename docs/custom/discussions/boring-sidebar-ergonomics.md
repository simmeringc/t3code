# Draft: Boring sidebar ergonomics — in-folder groups, manual ordering, undo, and cleaner row states

- **Target repository:** `pingdotgg/t3code`
- **Category:** [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas)
- **Status:** `Ready to Review`
- **Local media folder (gitignored):** `docs/custom/discussions/assets/boring-sidebar-ergonomics/`
- **Related upstream issues / discussions:** `#51232`, `#57328`, `#45667`, `#48073`, `#56171`, `#49117`

---

## Suggested Discussion Title

```text
Boring sidebar ergonomics: in-folder thread groups, manual ordering, session undo & row-state clarity
```

---

## Ready-to-Paste Body

> _Note: Everything shown below is running on a local source fork of T3 Code (not an official release) with fictional demo projects/threads. Sharing concrete design notes and working demos from daily use for feedback—not pushing an unsolicited feature PR._

### The problem in daily use

Once you run 5–15 active projects in **Boring sidebar (group by project)**, a few small rough edges compound quickly:

- **Thread groups disappear from active project folders** (`#51232`), showing only Settled threads until you turn Boring sidebar off.
- **Projects and threads jump unexpectedly** (`#56171`, `#49117`) with no manual ordering inside or across folders (`#48073`), and collapsing a project still leaves the currently open thread peeking out underneath.
- **Sidebar switching takes a trip into Settings** (`#45667`) instead of a quick toggle for Boring sidebar or Two-line folder rows.
- **Row-state scanning gets noisy:** grouped rows drop the status word (`Working` / `Waiting` / `Done`) in 2-line mode, hovering a row ghosts the status label behind Snooze/Settle while hiding the status altogether, active selection highlights both the tinted group header and the active thread, and read/unread toggles wait on a full server roundtrip.

### What we've been daily-driving

<!-- upload: docs/custom/discussions/assets/boring-sidebar-ergonomics/01-overview-sidebar.png -->

_Caption: Boring sidebar with tinted in-folder groups (`Release 2.4`, `Auth refactor`), consistent status words (`Working` cyan, `Input`, `Done` green), single-focal-point active row highlight (hover-only group header fill), and quick header toggles for Boring sidebar and Two-line folder rows._

#### 1. Quick header toggles & bindable commands (`#45667`)

- Compact **Boring sidebar** icon toggle in the sidebar header + bindable `sidebar.toggleBoring` command in Command Palette & Keybindings.
- Compact **Two-line folder rows** icon toggle right next to it (visible when Boring sidebar is active) + bindable `sidebar.toggleBoringMultiline` command. Turning it off also collapses grouped rows inside folders to a clean 1-line layout.

#### 2. Tinted in-folder thread groups & cleaner highlighting (`#51232`, `#57328`)

- Colored thread groups render directly inside their project folder with a soft continuous tint wash behind members.
- **Project-scoped group isolation:** "Add to group" suggests only groups from the current project in Boring mode, and grouping across multiple folders creates independent per-folder group IDs instead of cross-linking projects.
- **Clear visual hierarchy:** brighter tint-colored hover/active row highlights, hover-only fill on tinted group headers (so the active child thread stays the single focal point), and immediate confirmation-free **Ungroup** (1-step `Cmd+Z` undo).

#### 3. Predictable ordering, collapse & cascading `Cmd+Z` undo (`#48073`, `#56171`, `#49117`)

- **Drag projects & interleaved folder items:** drag projects directly with a directional drop-edge indicator, drag ungrouped threads above or between groups (including between a project header and the top group), drag threads into/out of groups (including dragging out the last member), and use keyboard **Move up / Move down** in context menus.
- **Split float-to-top switches:** separate opt-in toggles under _Labs → Boring sidebar_ for floating **project-level** threads vs. **grouped** threads on state change.
- **Full project collapse:** collapsing a project hides every row—even when the currently open thread is inside—while showing the full count and live status dot on the folder header.
- **Cascading session `Cmd+Z` undo:** bounded session undo across project, thread, group, and shelf moves (focus-safe outside editors/inputs).

<!-- upload: docs/custom/discussions/assets/boring-sidebar-ergonomics/02-groups-drag-undo.gif -->

_Caption: Dragging a thread into a tinted in-folder group, toggling Two-line folder rows on and off (including grouped rows), immediate confirmation-free Ungroup threads, and one-press `Cmd+Z` undo restoring the group._

#### 4. Row-state clarity & instant feedback

- **Consistent status words + distinct colors:** grouped rows always show the full status label (`Working` in cyan, `Waiting` in orange, `Done` in green, `Woke` in blue) alongside the icon.
- **Compact status glyph on hover:** hovering a row collapses only the status word and keeps the colored status icon beside Snooze/Settle with zero ghosted text overlap (deduping `Woke` when Snooze already renders its filled blue alarm icon).
- **Instant optimistic Read/Unread:** wraps `visit` and `markUnread` in the existing optimistic thread lifecycle layer (with an in-flight visit guard in `threadVisits.ts` so offline retry tracking stays intact), plus consistent inline sidebar rename whenever the active thread row is visible.

<!-- upload: docs/custom/discussions/assets/boring-sidebar-ergonomics/03-hover-read-collapse.gif -->

_Caption: Compact status glyph beside hover actions (no ghosting), instant optimistic Read/Unread toggle, and clean full project collapse._

### Constraints we kept

- **Zero SQLite schema migrations:** all new preferences live in device-local `ClientSettingsSchema` with opt-in defaults and Settings Search / Reset wiring.
- **Reuses upstream primitives:** builds on existing `threadGroups`, `SidebarOutline`, `createOptimisticThreadLifecycle`, and preserves drag-to-composer context drops and `t3_thread_group`.
- **No continuous GPU animations:** purely state-driven hover/focus CSS transitions.

### Open questions for maintainers & community

1. **Single-project vs. cross-project groups in Boring mode:** We strictly scope groups to their project folder so each thread appears once and never cross-links unrelated projects. In `#57328`, `@erkineren` explored promoting cross-project groups to the root above project folders. Which mental model feels right for upstream?
2. **Float-to-top granularity:** Does splitting _Float project threads_ vs. _Float grouped threads_ feel useful, or is a single toggle enough?
3. **Standalone quick wins:** Even if full in-folder ordering is out of scope right now, would smaller self-contained pieces like **compact hover status glyphs** (fixing the ghosted text behind Snooze/Settle) or **optimistic Read/Unread** be welcome?

---

## Optional Short Cross-Link Comment for `#57328`

_(Post only after creating the main Ideas discussion above, replacing `<DISCUSSION_URL>`.)_

```markdown
Great prototype `@erkineren` — keeping single-project groups nested inside their project folder (so each thread appears once) works really well in daily use too.

I've been running a similar Boring sidebar setup locally with tinted in-folder groups, strict project-scoped group suggestions, interleaved manual ordering, cascading `Cmd+Z` undo, and a few row-state polish fixes (hover status glyphs + optimistic read/unread). Shared screenshots, short clips, and trade-offs here if anyone wants to compare approaches: <DISCUSSION_URL>
```

---

## Captured Local Assets (Gitignored)

All files live in `docs/custom/discussions/assets/boring-sidebar-ergonomics/` and were captured from an isolated fictional dev state (`dev-mac`, `mobile-kit`, `acme-web`, `acme-api`) with zero private paths, credentials, or personal data:

| File                         | Format | Dimensions  | Duration | Size     | Upload note                                                            |
| ---------------------------- | ------ | ----------- | -------- | -------- | ---------------------------------------------------------------------- |
| `01-overview-sidebar.png`    | PNG    | `1280×1052` | Still    | `927 KB` | Drop directly into GitHub Discussion editor                            |
| `02-groups-drag-undo.gif`    | GIF    | `720×592`   | `10.5s`  | `1.3 MB` | Drop into GitHub editor for inline auto-loop (or use `.mp4`, `253 KB`) |
| `03-hover-read-collapse.gif` | GIF    | `720×592`   | `9.3s`   | `967 KB` | Drop into GitHub editor for inline auto-loop (or use `.mp4`, `190 KB`) |
