# Plan 2 · Right-Panel Live Ports & Local Servers

- **Status:** `Draft` (ready for operator lock-in)
- **Owner:** Master (Neon)
- **Target branch:** `custom` (implement in isolated worktree `custom/live-ports-panel` off `custom`)
- **Base revision:** `541e9acd21` (`custom` on top of `upstream/main` `e783df705d`)
- **Reference inspiration:**
  - [Live ports (`VladTemp27`)](https://herdr.dev/mods/VladTemp27/herdr-mods--live-ports/) — listening TCP ports grouped by repo/space with Open and Stop actions.
  - [Portal (`CodeyPacker`)](https://herdr.dev/mods/CodeyPacker/herdr-mods--portal/) — all local listeners grouped by process, favorite ports, open in browser, copy URL/PID, and end process.

---

## 1. Outcome & Problem

T3's right-hand **Thread Details** panel already includes a `Servers` block ([ThreadServersPanel.tsx](../../../apps/web/src/components/chat/ThreadServersPanel.tsx)) powered by a full background `PortDiscovery` service ([PortScanner.ts](../../../apps/server/src/preview/PortScanner.ts)) and a safe `preview.stopLocalServer` RPC. However, two limits make it easy to miss running local servers:

1. **Thread-only blind spot:** `ThreadServersPanel` filters `PortDiscovery` down to only servers spawned by the **current thread's** terminals/agent (`useThreadDiscoveredPorts`). Servers started in other threads, worktrees, or external terminals (Herdr, Terminal, VS Code) disappear — and the entire `Servers` block hides itself (`return null`).
2. **Web-HTML-only blind spot (optional Phase 2):** `PortDiscovery.probeWebUrl` currently keeps only listeners returning `text/html` or HTTP redirects, so local JSON APIs (Axum, Express, FastAPI), Vite proxy backends, or local databases (Postgres, Redis) are invisible even when they hold a port you need to inspect or free.

Once shipped, the operator gets:

- An upgraded right-hand **Servers / Live ports** block in **Thread Details** (sitting naturally in that open right column under `Changes`) that shows:
  1. **This thread** — servers spawned by the current thread (exact existing behavior).
  2. **Other local ports** (collapsible, remembers state) — servers running in _other_ T3 threads (labelled with project + thread name and one-click jump) plus unowned local servers on the machine, with **Open in Preview**, **`⌘-click` external browser**, **Copy URL / PID**, **Pin/Favorite port**, and **Stop** (guarded with inline confirmation for processes outside the current thread).
- An optional opt-in toggle (**Include API & non-HTTP ports**) in Slice S2 so non-HTML TCP listeners (APIs, databases) appear cleanly in the right-panel list (with `cwd` → project attribution) without polluting T3's Browser Preview picker.

### Non-goals

- No new floating window or left-sidebar widget; reuses the existing drag-reorderable `Servers` block in right-hand **Thread Details**.
- Never bypass `PortDiscovery.stopServer`'s safety rules (never signal T3's own server, an agent CLI, or an interactive shell).
- No SQLite schema migrations; pinned/favorite ports and collapse state live in lightweight client settings/localStorage.
- No Docker container management (out of scope for this plan).

---

## 2. Existing T3 Code & Rebase Footprint

### What T3 already has vs. gaps to close

| Area                     | What T3 already has on `custom`                                                                                                                                                                                                               | Gap to close                                                                                                                                                                                                                                                                                               |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Port scanner backend** | `apps/server/src/preview/PortScanner.ts` (`PortDiscovery`) polls `lsof` every 3s, tracks terminal & agent PIDs (`T3CODE_THREAD_ID`), probes HTTP web servers, and streams `DiscoveredLocalServer[]` over `subscribeDiscoveredLocalServers`.   | Already streams **all** web-probed local servers across the machine (`host`, `port`, `url`, `processName`, `pid`, `terminal.threadId`, `agent.threadId`). Optional S2 adds a read-only `includeNonHttp` / `cwd` enrichment path for API/DB TCP listeners without altering Browser Preview's web-only list. |
| **Safe server stop**     | `PortDiscovery.stopServer` (`preview.stopLocalServer`) validates PID/port and signals process groups with a 3s grace period while refusing to stop T3 server, agent CLIs, or shells.                                                          | Works out of the box for discovered servers; add a 2-step inline `Stop?` confirm in the UI when stopping a server owned by _another_ thread or an external process so accidental clicks cannot kill an unrelated service.                                                                                  |
| **Web state & UI**       | `apps/web/src/portDiscoveryState.ts` exposes `useDiscoveredPortsState` (all servers) and `useThreadDiscoveredPorts` (filtered to one thread). `ThreadServersPanel.tsx` renders only `useThreadDiscoveredPorts` and returns `null` when empty. | Show **This thread** + collapsible **Other local ports** grouped by T3 thread/project vs. external process, add Copy URL/PID + Favorite/Pin port, and keep the block visible (collapsed summary pill like `Servers · 3`) when other local ports are running even if the current thread has none.           |

### Expected file footprint (rebase-minimal design)

- **New isolated files (zero upstream conflict risk):**
  - `apps/web/src/components/chat/ThreadServersPanel.logic.ts` (+ `.test.ts`) — pure partitioning (`thisThread`, `otherThreads`, `external`), project/thread resolution, favorite-port sorting, and label formatting.
  - `apps/web/src/components/chat/LivePortsExternalSection.tsx` — collapsible sub-section inside `ThreadServersPanel` for other threads' servers + external machine ports, with favorite pin, Copy URL/PID, thread jump, and 2-step `Stop?` confirmation.
  - _(S2 only)_ `apps/server/src/preview/LocalTcpPortsService.ts` (+ `.test.ts`) & `packages/contracts/src/localPorts.ts` — read-only non-HTML TCP listener inspection (`lsof` + `cwd` project attribution, paused when no subscriber is active) behind a dedicated RPC `preview.listLocalTcpPorts`.
- **Touched upstream files (thin integration hooks only):**
  - `apps/web/src/components/chat/ThreadServersPanel.tsx` — read `useDiscoveredPortsState` instead of discarding non-thread ports, render `<LivePortsExternalSection />` underneath this thread's servers.
  - _(S2 only)_ `packages/contracts/src/rpc.ts`, `apps/server/src/ws.ts`, `apps/server/src/server.ts` — register `preview.listLocalTcpPorts` RPC.

- **Upstream retirement condition:** Drop if upstream extends `ThreadServersPanel` to display machine-wide/other-thread listening ports and non-HTTP listeners.

---

## 3. Design & Contracts

### User experience & visual hierarchy

- **Placement:** Inside the existing **Servers** block of right-hand **Thread Details** ([ThreadDetailsPanel.tsx](../../../apps/web/src/components/chat/ThreadDetailsPanel.tsx#L304-L307)).
- **When the current thread owns servers:** Renders **This thread** rows immediately (unchanged upstream UX: click opens Preview, `⌘-click` opens external browser, Stop button).
- **When other threads or external processes have listening ports:**
  - Renders a compact collapsible row: **`Other local ports (N)`** (remembers expanded/collapsed state; pinned/favorite ports float to the top).
  - Each row displays:
    - Port (`:5173`, `:3000`, `:8080`) in tabular mono + process name (`node`, `vite`, `python3`, `postgres`).
    - Attribution chip: **Project / Thread name** (clickable to jump to that thread when owned by another T3 thread) or **External** (plus inferred project basename in S2 when `cwd` matches a tracked project).
    - Compact action icons on hover/focus: **Open in Preview** (for HTTP servers), **Copy URL** (or `host:port` for non-HTTP), **Pin/Favorite**, and **Stop** (single click turns into `Stop?` for 3 seconds before signalling `preview.stopLocalServer` for non-thread servers).
- **Zero noise when nothing runs:** If zero ports are discovered across the entire machine, the block stays hidden (`return null`).

### Surface checklist

- **Entry points:** Right-hand Thread Details `Servers` block (`Applies`); existing `CommandPalettePortForwardItems` (`N/A` — keep untouched).
- **Clients:** macOS desktop & local/remote web (`Applies` — respects existing remote port forwarding in `ThreadServersPanel` for linked machines).
- **Providers:** Provider-independent (`N/A`).
- **Performance:** Slice S1 adds **zero** extra server polling (reuses the already-open `subscribeDiscoveredLocalServers` stream). Slice S2 polls only while `Include API & non-HTTP ports` is toggled on and window is visible (5s cadence, bounded `lsof` timeout).
- **Reverse states:** Collapse `Other local ports`, toggle off `Include API & non-HTTP ports`, unpin favorite ports, or hide `Servers` entirely via Thread Details right-click menu.

---

## 4. Implementation Slices

| Slice                                                                         | Scope                                                                                                                                                                                                                                                                 | Owned paths                                                                                                                                                                                                                                 | Verification                                                                                                                                                       |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **S1 · All-Thread & External Web Servers in Right Panel**                     | Partition `useDiscoveredPortsState` into `thisThread` / `otherThreads` / `external`, render collapsible `Other local ports` with project/thread attribution, thread jump, Copy URL/PID, favorite pinning, and 2-step `Stop?` confirmation. Zero backend changes.      | `apps/web/src/components/chat/ThreadServersPanel.logic*`, `apps/web/src/components/chat/LivePortsExternalSection.tsx`, `apps/web/src/components/chat/ThreadServersPanel.tsx`                                                                | Unit tests on partitioning/sorting/confirmation + existing `ThreadServersPanel.browser.test.tsx` + `vp run check` + live `dev:web` test with multiple dev servers. |
| **S2 · Opt-In Non-HTTP (API / DB) TCP Listeners + `cwd` Project Attribution** | Add read-only `LocalTcpPortsService` (`lsof` TCP LISTEN + `cwd` → T3 project match, excluding T3's own server and system daemons by default) + `Include API & non-HTTP ports` toggle inside `LivePortsExternalSection`.                                               | `packages/contracts/src/localPorts.ts`, `packages/contracts/src/rpc.ts`, `apps/server/src/preview/LocalTcpPortsService*`, `apps/server/src/ws.ts`, `apps/server/src/server.ts`, `apps/web/src/components/chat/LivePortsExternalSection.tsx` | Synthetic unit tests for `lsof` parsing, T3 self-exclusion, safety guards, and `cwd` matching + `vp run check` + live verification with an API/DB listener.        |
| **S3 · Review, Fold to `custom` & Build**                                     | Run [experience-review.md](templates/experience-review.md), independent fresh-context review, fold cleanly onto `custom`, update [AGENTS.override.md](../../../AGENTS.override.md) & [plans/README.md](README.md), and run `./scripts/local-rebuild.sh --build-only`. | `AGENTS.override.md`, `docs/custom/plans/README.md`                                                                                                                                                                                         | Targeted `vp test run`, `vp run check`, signed `--build-only`, operator-approved `--install-built`.                                                                |

---

## 5. Verification Plan

1. **Automated tests:** `vp test run` on `ThreadServersPanel.logic.test.ts`, `ThreadServersPanel.browser.test.tsx`, `PortScanner.test.ts`, and (for S2) `LocalTcpPortsService.test.ts`, plus `vp run check <modified-paths>`.
2. **Real-app review (`vp run dev:web` + Custom Frontend):** Verify servers from another thread and an external terminal appear under `Other local ports`, jumping to the owning thread works, Copy URL works, and 2-step `Stop?` safely stops a test server without touching T3's own server or shells.
3. **Fresh-context review:** Audit process-kill safety boundaries (confirm T3 server / agent CLIs / shells / system daemons can never be killed) and zero polling leak when collapsed/hidden.

## 6. Rollback & Maintenance

- **Rollback:** Zero SQLite migrations; reverting or dropping the commits cleanly restores upstream `ThreadServersPanel`.
- **Inventory update:** Register in Section 2 of [AGENTS.override.md](../../../AGENTS.override.md#2-active-customizations-inventory-review-on-every-rebase) and archive this plan on completion.
