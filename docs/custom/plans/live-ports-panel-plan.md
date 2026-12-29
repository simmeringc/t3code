# Plan 2 · Right-Panel Live Ports & Local Servers

- **Status:** `Approved (Locked)` — 2026-12-15
- **Locked options:** `2A` (Two-tier right-hand `Servers` block: `This thread` + collapsible `Other local ports` + opt-in `API & DB TCP` discovery via two-pass batched `lsof`, deepest-checkout `cwd` attribution, HTTP/HTTPS/TCP sniffing, and PID-reuse-safe 2-stage stop) + `2C` (Star-to-pin favorite ports floating to top).
- **Owner:** Master (Neon) · Executor slices via `codex` / `gpt-6.3-astra` (`reasoningEffort: "high"`) in isolated worktrees off `custom`.
- **Target branch:** `custom` (feature worktree `custom/live-ports-panel` off `custom`)
- **Base revision:** `6c3151b922` (`custom` on top of `upstream/main` `e783df705d`)
- **Reference inspiration:**
  - [Live ports (`VladTemp27`)](https://herdr.dev/mods/VladTemp27/herdr-mods--live-ports/) — two-pass batched `lsof` (`-iTCP -sTCP:LISTEN` + `-a -d cwd`), deepest-checkout git worktree matching, folded `▸ Other processes` group.
  - [Portal (`CodeyPacker`)](https://herdr.dev/mods/CodeyPacker/herdr-mods--portal/) — PID-reuse-safe `(pid, lstart, comm)` process identity, 2-stage `SIGTERM → SIGKILL` confirmation strip reporting freed ports, 1s socket HTTP/HTTPS vs. raw TCP probe, and favorite port pinning.

---

## 1. Outcome & Problem

T3's right-hand **Thread Details** panel already ships a `Servers` block ([ThreadServersPanel.tsx](../../../apps/web/src/components/chat/ThreadServersPanel.tsx)) backed by `PortDiscovery` ([PortScanner.ts](../../../apps/server/src/preview/PortScanner.ts)), but:

1. **Thread-only blind spot:** `ThreadServersPanel` discards every server not spawned by the current thread's terminals/agent, hiding servers running in other T3 threads, worktrees, or external terminals.
2. **HTML-only blind spot:** `PortDiscovery.probeWebUrl` only keeps listeners serving `text/html` or redirects, leaving local JSON APIs (Axum, Express, FastAPI), Vite proxies, and local databases (Postgres `:5432`, Redis `:6379`) invisible.

Once shipped, the operator gets a comprehensive, calm **Servers / Live ports** block inside right-hand **Thread Details** (right under `Changes` / `Machine load`):

- **This thread** — servers spawned by the current thread (unchanged upstream actions).
- **Other local ports** (collapsible, remembers state) — starred/favorite ports pinned at top, followed by servers grouped cleanly into **Other T3 threads** (with project + thread label and 1-click jump), **Other project checkouts** (attributed by deepest `cwd` match), and a folded **`▸ Other processes`** group for external/system-adjacent listeners.
- **Opt-in `API & DB TCP` toggle** revealing non-HTML HTTP APIs (clickable URL) and raw TCP listeners (`TCP` badge, copyable `host:port`) without polluting Browser Preview's web-only list.
- **PID-reuse-safe Stop** with inline confirmation (`End node (pid 123)? Sends SIGTERM and closes 2 ports.`), 3–5s exit wait, explicit second `Force kill (SIGKILL)` only if hung, and `"Port 5173 is free"` feedback.

### Non-goals

- No left-sidebar widget or floating overlay; stays cleanly inside right-hand **Thread Details**.
- Never signals T3's own server, an agent CLI, an interactive shell, or unowned root/system daemons.
- No SQLite schema migrations; favorite ports & toggle state live in client localStorage.

---

## 2. Existing T3 Code & Rebase Footprint

| Area                                 | What T3 already has on `custom`                                                                                                                                                   | Gap to close                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Web server discovery**             | `PortDiscovery` streams all web-probed local servers (`host`, `port`, `url`, `processName`, `pid`, `terminal.threadId`, `agent.threadId`) over `subscribeDiscoveredLocalServers`. | `ThreadServersPanel` calls `useThreadDiscoveredPorts`, discarding non-thread servers. Switch to `useDiscoveredPortsState` and partition cleanly.                                                                                                                                                                                                      |
| **Non-HTML TCP & `cwd` attribution** | Not exposed (filtered out by `probeWebUrl`).                                                                                                                                      | Add isolated `LocalTcpPortsService` using `live-ports`' two-pass batched `lsof` (`-nP -iTCP -sTCP:LISTEN -F pcn` + `-a -d cwd -F n -p <pids>`), cached `git rev-parse --show-toplevel` deepest-checkout match, `ps -ww -o pid=,lstart=,comm=` process identity, and `portal`'s 1s raw-socket `HEAD` / TLS handshake sniff (`http` / `https` / `tcp`). |
| **Safe process stop**                | `PortDiscovery.stopServer` stops discovered web servers safely.                                                                                                                   | Add PID-reuse-safe `stopLocalTcpProcess` verifying `(pid, startedAt, processName)` before `SIGTERM`, waiting up to 3–5s, and requiring explicit `force: true` (`SIGKILL`) only if still alive — always refusing T3 server, agent CLIs, shells, and UID 0/unreadable PIDs.                                                                             |
| **UI & favorites**                   | `ThreadServersPanel.tsx` renders only current-thread rows.                                                                                                                        | Add `LivePortsExternalSection.tsx` with collapsible `Other local ports`, star-to-pin favorites (`2C`), Copy URL/PID, jump-to-thread, `API & DB TCP` toggle, and inline 2-stage `Stop?` confirm.                                                                                                                                                       |

### Expected file footprint (rebase-minimal design)

- **New isolated files (zero upstream conflict risk):**
  - `packages/contracts/src/localPorts.ts` — Effect/Schema contracts for `LocalTcpListener`, `LocalTcpPortsSnapshot`, `LocalTcpStopInput` (with `startedAt`, `processName`, `force`), and `LocalTcpStopResult`.
  - `apps/server/src/preview/LocalTcpPortsService.ts` (+ `.test.ts`) — read-only two-pass batched `lsof` scanner, deepest-project `cwd` attribution, 1s raw-socket HTTP/HTTPS/TCP sniffer (concurrency 4, cached), PID-reuse-safe 2-stage stop, and strict self/agent/shell/root exclusion.
  - `apps/web/src/components/chat/ThreadServersPanel.logic.ts` (+ `.test.ts`) — pure partitioning (`favorites`, `thisThread`, `otherThreads`, `projectCheckouts`, `otherProcesses`), deduping web vs. TCP listeners by `(pid, port)`, and formatting.
  - `apps/web/src/components/chat/LivePortsExternalSection.tsx` — right-panel collapsible sub-section with star-to-pin favorites, `API & DB TCP` toggle, Copy URL/PID, thread jump, and inline 2-stage `Stop?` / `Force kill?` confirmation strip.
- **Touched upstream files (thin integration hooks only):**
  - `packages/contracts/src/index.ts`, `packages/contracts/src/rpc.ts` — export `localPorts`, register `preview.listLocalTcpPorts` and `preview.stopLocalTcpProcess`.
  - `apps/server/src/ws.ts`, `apps/server/src/server.ts` — wire `LocalTcpPortsService` layer and 2 thin WS handlers.
  - `apps/web/src/components/chat/ThreadServersPanel.tsx` — consume `useDiscoveredPortsState` and render `<LivePortsExternalSection />` beneath this thread's servers.

---

## 3. Frozen Contracts & Safety Rules

- **Process identity guard (borrowed from `portal`):** Every stop request carries `{ pid, port, startedAt, processName, force?: boolean }`. Server re-reads `ps -ww -o pid=,uid=,lstart=,comm= -p <pid>` and rejects if PID disappeared, `lstart` changed (reused PID!), `comm` changed, UID mismatches current user, or process belongs to T3's server tree, an agent CLI (`codex`, `claude`, `agy`, `grok`, etc.), or an interactive shell (`zsh`, `bash`, `fish`, `sh`).
- **Polling hygiene:** Slice S1 adds **zero** extra polling (reuses existing `subscribeDiscoveredLocalServers`). Slice S2 polls `preview.listLocalTcpPorts` every **5 seconds** _only_ while `API & DB TCP` is enabled, `Other local ports` is expanded, and `useDocumentVisible()` is `true`; pauses immediately when collapsed or hidden.
- **Favorites (`2C`):** Stored in `localStorage` (`t3code:live-ports:favorites:v1`) as `number[]` of starred ports; starred live ports float to the top of `Other local ports` with a filled star toggle.

---

## 4. Implementation Slices (Disjoint Ownership for `gpt-6.3-astra` High)

| Slice                                                                                                | Scope                                                                                                                                                                                                                                                  | Owned paths                                                                                                                                                                                                                                                                    | Binary exit gate                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **S1 · All-Thread & Machine Web Servers + Favorites in Right Panel**                                 | Partition `useDiscoveredPortsState` into `thisThread` / `favorites` / `otherThreads` / `external`, render collapsible `Other local ports` in `ThreadServersPanel` with star-to-pin (`2C`), Copy URL/PID, thread jump, and 2-step `Stop?` confirmation. | `apps/web/src/components/chat/ThreadServersPanel.logic*`, `apps/web/src/components/chat/LivePortsExternalSection.tsx`, `apps/web/src/components/chat/ThreadServersPanel.tsx`                                                                                                   | Unit tests + `ThreadServersPanel.browser.test.tsx` pass + `vp run check` green + live `dev:web` verified with servers in 2 threads.                                              |
| **S2 · `LocalTcpPortsService` (Two-Pass `lsof`, `cwd` Matching, HTTP/TCP Sniff, Safe 2-Stage Stop)** | Build `packages/contracts/src/localPorts.ts`, `LocalTcpPortsService.ts` + tests, register WS RPCs, and wire the opt-in `API & DB TCP` toggle + `▸ Other processes` fold + 2-stage `SIGTERM → Force kill` UI into `LivePortsExternalSection`.           | `packages/contracts/src/localPorts.ts`, `packages/contracts/src/index.ts`, `packages/contracts/src/rpc.ts`, `apps/server/src/preview/LocalTcpPortsService*`, `apps/server/src/ws.ts`, `apps/server/src/server.ts`, `apps/web/src/components/chat/LivePortsExternalSection.tsx` | Synthetic unit tests verify `lsof` parsing, deepest-checkout matching, HTTP/HTTPS/TCP classification, PID-reuse rejection, self/agent/shell kill refusal + `vp run check` green. |
| **S3 · Review, Fold to `custom` & Build**                                                            | Fresh-context Neon review (extra scrutiny on process-kill safety), fold atomic commits onto `custom`, update `AGENTS.override.md` & `docs/custom/plans/README.md`, run `./scripts/local-rebuild.sh --build-only`.                                      | `AGENTS.override.md`, `docs/custom/plans/README.md`                                                                                                                                                                                                                            | Targeted `vp test run`, `vp run check`, `codesign --verify --deep --strict`, operator-approved `--install-built`.                                                                |

---

## 5. Rollback & Maintenance

- **Rollback:** Zero SQLite migrations. Reverting/dropping commits on `custom` cleanly restores upstream `ThreadServersPanel`.
- **Upstream retirement condition:** Drop if upstream extends `ThreadServersPanel` to show cross-thread and non-HTTP local ports.
