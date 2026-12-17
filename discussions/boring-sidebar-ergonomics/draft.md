> *Note: Everything below runs on a local fork with fictional demo data so I could test how it feels in real use. Sharing clips and notes here for feedback, not pushing an unsolicited PR.*

### Problem

When you run a dozen active projects in **Boring sidebar (group by project)**, a few rough edges get in the way fast:

- Thread groups disappear from active project folders (pingdotgg/t3code#51232), showing up only once threads are settled.
- Projects and threads jump around with no manual order (pingdotgg/t3code#48073, pingdotgg/t3code#56171, pingdotgg/t3code#49117), and collapsing a project still leaves the active thread peeking out underneath.
- Turning Boring sidebar or two-line rows on and off still takes a trip into Settings (pingdotgg/t3code#45667).
- Row states are harder to scan than they need to be: grouped rows drop the status word in two-line mode, hovering a row ghosts the status label behind Snooze and Settle, active selection lights up both the tinted group header and the active thread, and toggling Read or Unread waits on a server roundtrip.

### What I tested

![Boring sidebar with tinted in-folder groups, full status words, hover-only group header highlight, and quick header toggles](https://raw.githubusercontent.com/simmeringc/t3code/draft/boring-sidebar-discussion/discussions/boring-sidebar-ergonomics/assets/01-overview-sidebar.png)

*Boring sidebar with tinted in-folder groups (`Release 2.4`, `Auth refactor`), full status words (`Working`, `Input`, `Done`), hover-only group header fill so the active thread stays the clear focus, and quick header toggles.*

#### 1. Quick header toggles and keybindings (pingdotgg/t3code#45667)
- Added a **Boring sidebar** icon toggle to the sidebar header, plus a bindable `sidebar.toggleBoring` command in the Command Palette and Keybindings.
- Added a **Two-line folder rows** toggle right beside it when Boring mode is on (`sidebar.toggleBoringMultiline`). Turning it off also collapses grouped rows to one clean line.

#### 2. Tinted in-folder groups and cleaner highlights (pingdotgg/t3code#51232, pingdotgg/t3code#57328)
- Colored thread groups render inside their project folder with a soft tint behind their rows.
- "Add to group" suggests only groups from the current project, and grouping across multiple folders creates separate per-folder groups instead of linking unrelated projects.
- Member rows get brighter group-tinted hover and active fills, tinted group headers highlight only on hover (so the active child stays the clear focus), and **Ungroup threads** runs right away with one-press `Cmd+Z` undo.

#### 3. Manual ordering, full collapse, and session undo (pingdotgg/t3code#48073, pingdotgg/t3code#56171, pingdotgg/t3code#49117)
- Drag projects directly with a drop-edge indicator, and drag ungrouped threads above, below, or into groups (including between a project header and its first group). Context menus also include **Move up** and **Move down**.
- Split float-to-top under *Labs > Boring sidebar* into two switches: project threads vs. grouped threads.
- Collapsing a project hides every row inside it, even the active thread, while keeping the count and live status dot on the folder header.
- `Cmd+Z` undoes recent moves across projects, threads, groups, and shelves without intercepting text inputs.

![Dragging into a tinted group, toggling two-line folder rows, instant Ungroup, and Cmd+Z undo](https://raw.githubusercontent.com/simmeringc/t3code/draft/boring-sidebar-discussion/discussions/boring-sidebar-ergonomics/assets/02-groups-drag-undo.gif)

*Dragging a thread into a tinted group, toggling two-line folder rows on and off (including grouped rows), instant Ungroup, and one-press `Cmd+Z` undo.*

#### 4. Readable row states and instant feedback
- Grouped rows always show the full status word alongside the icon (`Working` in cyan, `Waiting` in orange, `Done` in green, `Woke` in blue), matching ungrouped rows.
- Hovering a row hides only the status word and keeps the colored icon next to Snooze and Settle, with no ghosted text behind the buttons.
- Read and Unread update right away using the optimistic thread lifecycle layer, and inline rename stays in the sidebar whenever the active thread row is visible.

![Compact hover status icon beside actions, instant Mark unread, and full project collapse](https://raw.githubusercontent.com/simmeringc/t3code/draft/boring-sidebar-discussion/discussions/boring-sidebar-ergonomics/assets/03-hover-read-collapse.gif)

*Compact status icon beside hover actions (no ghosting), instant optimistic Mark unread, and full project collapse hiding the active thread.*

### Keeping it light

No SQLite migrations (new preferences live in local `ClientSettingsSchema` and default off), reuses `threadGroups` and optimistic lifecycle helpers, and adds no continuous GPU animations.

### Open questions

1. **Single-project vs. cross-project groups:** Keeping groups inside one project folder means every thread appears once. In pingdotgg/t3code#57328, `@erkineren` floated cross-project groups to the root. Which feels right for upstream?
2. **Float-to-top:** Is splitting project threads and grouped threads worth two toggles, or is one toggle cleaner?
3. **Small wins first:** Even if full in-folder ordering waits, would smaller pieces like the hover status icon fix or optimistic Read/Unread be worth splitting out on their own?
