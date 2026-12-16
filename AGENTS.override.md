# T3 — Operations & Customization Playbook

This repository (`~/data/dev-local/git-upstream/t3code`) builds Conner's single local macOS engineering cockpit: **`/Applications/T3.app`**.

Keep all local rules and notes in this file (`AGENTS.override.md`) rather than editing upstream `AGENTS.md`, so rebases stay conflict-free.

---

## 1. Git Streams, Remotes & Release Policy

- **Remotes:** `upstream` → `https://github.com/pingdotgg/t3code.git` (fetch-only; push URL is locked to `DISABLED` so no command can push to `upstream`); `fork` → `https://github.com/simmeringc/t3code.git` (push target for upstream PR branches only).
- **Main checkout stays on `custom`:** Keep `~/data/dev-local/git-upstream/t3code` permanently on **`custom`** (no local `main` branch — reference `upstream/main` and `v0.1.x` tags directly). Never switch this checkout to another branch for upstream PRs.
- **Base stream (stable tags by default; interim `upstream/main` snapshots on approval):** Normally base `custom` on official **stable release tags** (`v0.1.16`, `v0.1.17`, … — currently shipping every ~4–5 days). When Conner explicitly approves pulling an interim pinned `upstream/main` snapshot (currently pinned to **`e783df705d`** as of 2026-12-15, keeping `--build-version 0.1.16` so `productName` stays `T3`), return cleanly to the next stable tag (`v0.1.17+`) once it ships. Use the shared **`update-t3`** skill for upstream rebases, migration rehearsals, and branch/worktree cleanup.
- **Explicit 14-day rule exception for T3:** Conner explicitly authorizes upgrading **`T3`** on **every stable release** (`v0.1.x`) once reviewed and approved (protected by automatic pre-upgrade DB snapshots + Git tags), rather than waiting 14 days.
- **Cherry-picks from unstable (`upstream/main`):** If the daily monitor surfaces a specific high-value fix on `upstream/main` before the next stable tag, cherry-pick only that focused commit onto `custom` on Conner's approval — and drop it cleanly on the next stable rebase.
- **Linear patch stack (rebase, never merge):** Keep each customization as a small, focused Conventional Commit on `custom`. Never merge `upstream/main` into `custom`.
- **Feature branches & folding back into `custom`:** For non-trivial custom features or experiments, track the plan under [`docs/custom/plans/`](docs/custom/plans/README.md) (staying strictly on `custom` — never in upstream PRs), branch or create a worktree off **`custom`** (e.g., `custom/<feature>` — never off `upstream/main`), preview live with `vp run dev:web`, and fold it back onto **`custom`** via squash/fast-forward rebase (keeping 1 clean commit per customization so future upstream rebases stay simple). Also add any permanent customization to Section 2 below.
- **Upstream PRs to `pingdotgg/t3code`:** Use the shared **`t3-upstream-pr`** skill — run `./scripts/custom-boundaries.sh <suspected-files...>` **first** to confirm the bug is not in our `CUSTOM-ONLY` code or `CUSTOM-SEAM` hunks, check `upstream/main:CONTRIBUTING.md` and `.github/VOUCHED.td` (bug/perf fixes only while unvouched; Ideas discussions for features), audit duplicates and upstream design patterns, work only in a sibling worktree off `upstream/main` (`../t3code-pr-<slug>`), push only to `fork`, run `vp run check:changed` + real before/after proof, and remove the sibling worktree cleanly when done.
- **Custom-vs-Upstream Seam & Provenance Boundaries:** Every path on `custom` falls into one of three Git-verified classes (inspected via `./scripts/custom-boundaries.sh`):
  - **`CUSTOM-ONLY`** (added on `custom`, absent from `upstream/main`) — 100% local code. Never submit bugs/issues found here to `pingdotgg/t3code`; zero rebase conflict risk unless upstream adds the exact same path.
  - **`CUSTOM-SEAM`** (upstream file modified on `custom`) — keep edits to minimal thin wire-ups calling isolated `CUSTOM-ONLY` modules, register every touched path in Section 2 below, and verify with `./scripts/custom-boundaries.sh --verify-inventory` before committing. Do **not** sprinkle `// CUSTOM` comment banners everywhere (upstream's `t3code/no-low-value-comments` rule rejects low-value comments, and Git provenance never drifts); use `./scripts/custom-boundaries.sh <path>` instead. Before filing an upstream PR on a `CUSTOM-SEAM` file, inspect `git show upstream/main:<path>` to prove the bug exists outside our hunks; during `update-t3`, run `--overlap` before rebasing and `--verify-preserved <backup-tag>` afterward so no custom code is silently clobbered.
  - **`PURE-UPSTREAM`** (untouched on `custom`) — safe candidate for upstream bug reproduction on `upstream/main`.

---

## 2. Active Customizations Inventory (Review on Every Rebase)

Keep the diff against upstream as small as possible. On every stable rebase, check whether upstream has replaced any item below — if so, drop our commit:

1. **Auto-updater locked off** (`apps/desktop/src/updates/DesktopUpdatePolicy.ts`) — Defaults live builds to `mode: "off"` (`Updates are managed by local custom builds.`) while keeping `unmanagedUpdatePolicy` intact for unit tests. Prevents upstream from overwriting our custom `.app`.
2. **Custom app branding** (`apps/desktop/package.json`, `apps/desktop/src/app/DesktopEnvironment.ts`, `apps/desktop/src/app/DesktopAppIdentity.ts`, `apps/web/src/branding.ts`, `apps/web/vite.config.ts`) — Sets `productName`, packaged macOS window/menu/runtime `displayName`, and web title to `T3` so Finder, Spotlight, the Dock, DockDoor, menu bar, and browser tabs all show `T3` while keeping `~/.t3/userdata` and `~/Library/Application Support/t3code-v2` intact.
3. **Pushover local mobile alerts** (`apps/server/src/relay/PushoverAwarenessNotifier.ts`, `PushoverAwarenessNotifier.test.ts`, + 6-line layer wire in `apps/server/src/server.ts`) — Watches T3's `projectThreadAwarenessV2` state machine locally and sends direct outbound Pushover HTTPS notifications (`waiting_for_approval`, `waiting_for_input`, `failed`, `completed` / `Plan ready`) with `t3code://threads/<envId>/<threadId>` deep links, 5-second completion debounce, subagent wait bubbling, deduplication, macOS idle gating (`onlyWhenMacIdleSeconds`), configurable metadata redaction (`redactMode: "strict" | "project_only" | "off"` — `"strict"` strips project names, thread titles, and model names before hitting Pushover/Cloudflare), Pushover Emergency priority (`priority: 2` with `retry`/`expire`), and local quiet hours (`quietHours`). Reads hot-reloaded config from `~/.t3/userdata/pushover.json` (`0600`, outside Git). No T3 cloud relay and no `cloudflared` tunnel.
4. **Hyper+O local project picker (`project.addLocal`)** (`packages/contracts/src/keybindings.ts`, `packages/shared/src/keybindings.ts`, `apps/web/src/components/settings/KeybindingsSettings.logic.ts`, `apps/web/src/components/desktop/DesktopAppActivationCoordinator.tsx`, `apps/web/src/components/ReopenClosedViewShortcut.tsx`, `apps/web/src/components/CommandPalette.tsx`, `apps/web/src/components/ThreadPopoutHost.tsx`, `apps/desktop/src/window/DesktopApplicationMenu.ts`) — Registers canonical `project.addLocal` keybinding defaulting to `cmd+ctrl+alt+shift+o` (`⌃⌥⇧⌘O`, Karabiner Hyper+O) on macOS desktop, visible and rebindable in **Settings → Keybindings**, exposed in **Command Palette**, **File → Add Local Project…**, and pop-out windows, forwarded from the embedded Preview browser, and handled in capture phase so it works inside focused terminals. Opens Finder's native folder picker (starting in `addProjectBaseDirectory` when set) and adds/opens the selected folder via `useOpenLocalWorkspace`.
5. **Hyper+R thread rename (`thread.rename`)** (`packages/contracts/src/keybindings.ts`, `packages/shared/src/keybindings.ts`, `apps/web/src/components/settings/KeybindingsSettings.logic.ts`, `apps/web/src/components/threadActionMenu.logic.ts`, `apps/web/src/components/ReopenClosedViewShortcut.tsx`, `apps/desktop/src/preview/Manager.ts`, `apps/web/src/shortcuts/sidebarThreadShortcutBridge.ts`, `apps/web/src/components/Sidebar.tsx`, `apps/web/src/components/ChatView.tsx`, `apps/web/src/components/chat/ChatHeader.tsx`, `apps/web/src/components/chat/useThreadLifecycle.tsx`) — Registers canonical `thread.rename` keybinding defaulting to `cmd+ctrl+alt+shift+r` (`⌃⌥⇧⌘R`, Karabiner Hyper+R) on macOS, visible and rebindable in **Settings → Keybindings** and shown in thread context menus and Command Palette actions. Renames a single selected/focused sidebar thread inline or opens `ChatHeader`'s inline rename input for the active thread (including from focused terminals, pop-out windows, and embedded Preview with host focus restore).
6. **Hyper+U toggle thread read/unread (`thread.toggleRead`)** (`packages/shared/src/keybindings.ts`, `apps/web/src/components/threadActionMenu.logic.ts`, `apps/web/src/components/ReopenClosedViewShortcut.tsx`, `apps/web/src/shortcuts/sidebarThreadShortcutBridge.ts`, `apps/web/src/components/chat/useChatShortcuts.ts`, `apps/web/src/components/Sidebar.tsx`, `apps/web/src/components/ChatView.tsx`, `apps/web/src/components/chat/useThreadLifecycle.tsx`) — Binds macOS `cmd+ctrl+alt+shift+u` (`⌃⌥⇧⌘U`, Karabiner Hyper+U) directly to upstream's `thread.toggleRead` command, shows the shortcut hint on the open-thread `Mark unread` action, and wires focused/multi-selected sidebar rows, focused terminals, pop-out windows, side chats, and embedded Preview into toggling read/unread (respecting `latestRunQuiet` and operate scope).
7. **Hyper+V archive thread (`thread.archive`)** (`packages/contracts/src/keybindings.ts`, `packages/shared/src/keybindings.ts`, `apps/web/src/components/settings/KeybindingsSettings.logic.ts`, `apps/web/src/components/threadActionMenu.logic.ts`, `apps/web/src/components/ReopenClosedViewShortcut.tsx`, `apps/desktop/src/preview/Manager.ts`, `apps/web/src/components/Sidebar.tsx`, `apps/web/src/components/ChatView.tsx`, `apps/web/src/components/chat/useThreadLifecycle.tsx`) — Registers canonical `thread.archive` keybinding defaulting to `cmd+ctrl+alt+shift+v` (`⌃⌥⇧⌘V`, Karabiner Hyper+V) on macOS, visible and rebindable in **Settings → Keybindings** and shown in thread context menus and Command Palette actions. Archives eligible selected/focused sidebar thread(s) or the active thread (honoring `confirmThreadArchive`, including from focused terminals, pop-out windows, and embedded Preview).
8. **Boring sidebar header toggle & Hyper+B (`sidebar.toggleBoring`)** (`packages/contracts/src/keybindings.ts`, `packages/shared/src/keybindings.ts`, `apps/web/src/keybindings.ts`, `apps/web/src/components/settings/KeybindingsSettings.logic.ts`, `apps/web/src/components/sidebar/SidebarThreadHeader.tsx`, `apps/web/src/components/Sidebar.tsx`, `apps/web/src/components/AppSidebarLayout.tsx`, `apps/web/src/components/ThreadTerminalDrawer.tsx`, `apps/web/src/components/ReopenClosedViewShortcut.tsx`, `apps/web/src/components/files/BrowserDocumentFrame.tsx`, `apps/web/src/components/CommandPalette.tsx`) — Adds a quick **Boring sidebar (group by project)** icon toggle button to the left of the project folder icon in the sidebar header (hidden when there are zero projects and Boring sidebar is off, with state-aware tooltips and stable `aria-label` + `aria-pressed`) and registers canonical `sidebar.toggleBoring` defaulting to `cmd+ctrl+alt+shift+b` (`⌃⌥⇧⌘B`, Karabiner Hyper+B) on macOS, integrated into upstream's `action:toggle-boring-sidebar` Command Palette entry and exposed in Settings → Keybindings, focused terminals, HTML previews, and embedded Preview forwarding.
9. **Done thread cycling (`thread.previousDone`, `thread.nextDone`)** — On macOS, `Hyper+[` and `Hyper+]` cycle backward and forward through open conversations with an unread green **Done** badge in the current project scope, including collapsed folders. From outside the list, `Hyper+]` starts at the newest completion and `Hyper+[` at the oldest. Both wrap and work from focused terminals, HTML previews, embedded Preview, and the Command Palette. A brief info toast says “No [Done] conversations” when the list is empty or “No other [Done] conversations” when the only match is already open, rendering `Done` inline with the sidebar's `CircleCheckIcon` glyph and `text-success-foreground` style (`SidebarDoneStatusInline`).
10. **Immediate drag preview in Boring sidebar & Working shelf** (`apps/web/src/components/Sidebar.tsx`) — Shows the floating thread context drag pill immediately when dragging a thread in Boring sidebar mode (`projectFolders !== null`) or from the Working shelf (where list reordering is disabled), instead of hiding visual feedback until the pointer exits the sidebar border, while preserving drag-onto-project-folder moves and upstream `flushSync` scroll restoration.
11. **Custom sidebar `Working` (light cyan) & `Waiting` (orange) status colors** (`apps/web/src/index.css`, `apps/web/src/components/sidebar/SidebarThreadRow.tsx`, `apps/web/src/components/sidebar/SidebarProjectFolderHeader.tsx`, `apps/web/src/components/sidebar/SidebarThreadGroup.tsx`, `apps/web/src/components/Sidebar.logic.ts`, `apps/web/src/components/Sidebar.logic.test.ts`) — Declares `--working` / `--working-foreground` theme tokens (`cyan-500`/`cyan-600` light, `cyan-300` dark) for sidebar `Working`/`Goal`/`Setting up` rows, collapsed folder/group indicators, and Command Palette working/connecting pills, and renders `Waiting` in orange (`text-orange-600 dark:text-orange-400`, `bg-orange-500 dark:bg-orange-400` dot) across rows, collapsed thread groups, and Command Palette while preserving upstream's filled `Done` and blue `Woke` status styles.
12. **Ported open upstream perf PRs (2 commits; 4 earlier PRs `#55557`, `#56361`, `#56362`, `#56436` landed upstream and were dropped):**
    - **Pause hidden Diagnostics telemetry polling** (`apps/web/src/hooks/useDocumentVisible.ts`, `apps/web/src/lib/resourceTelemetryState.ts`, `apps/web/src/components/settings/DiagnosticsSettings.tsx`, `apps/web/src/lib/resourceTelemetryState.browser.test.tsx`) — _(Upstream PR `pingdotgg/t3code#56363` — drop once merged and included in base.)_
    - **Use existing 32px PNG browser favicon** (`apps/web/index.html`) — _(Upstream PR `pingdotgg/t3code#56459` — drop once merged and included in base.)_
13. **Local build/sign/install & boundary scripts** (`scripts/local-rebuild.sh`, `scripts/custom-boundaries.sh`) — `local-rebuild.sh` supports full rebuild, `--build-only` (while app runs), instant APFS `--install-built` swap (after `⌘Q`, <1s) that auto-launches `/Applications/T3.app` (pass `--no-open` to skip launching), and optional `--backup-db` (DB snapshots also run automatically when crossing an upstream version bump; no `.zip` app backups since Git tracks every commit). `custom-boundaries.sh` computes authoritative Git provenance (`CUSTOM-ONLY` / `CUSTOM-SEAM` / `PURE-UPSTREAM`), pre-rebase `--overlap` radar, post-rebase `--verify-preserved` zero-clobber checks, and `--verify-inventory` drift checks against this section.
14. **Local playbook** (`AGENTS.override.md`) — This file.
15. **Custom planning & architecture docs** (`docs/custom/`) — Isolated local planning index (`docs/custom/plans/README.md`), architecture & change-control guardrails (`docs/custom/architecture.md`), completed plans archive (`docs/custom/plans/archive/`), and reusable worksheets (`docs/custom/plans/templates/`), modeled on `~/data/dev-local/templates/` with zero overlap against upstream `docs/`.
16. **Right-panel all-provider usage limits, dedicated `Settings → Usage`, & redesigned `Cmd+U` (`/usage`) monitor dashboard** (`packages/contracts/src/settings.ts`, `packages/contracts/src/usageAnalytics.ts`, `packages/contracts/src/index.ts`, `packages/contracts/src/rpc.ts`, `packages/shared/package.json`, `packages/shared/src/usageForecast*`, `packages/provider-core/src/server/usage.ts`, `apps/server/src/provider/Drivers/{claudeUsage,codexUsage}*`, `apps/server/src/usage/{usageProjectAttribution,UsageAnalyticsService}*`, `apps/server/src/usage/UsageService.ts`, `apps/server/src/auth/RpcAuthorization.ts`, `apps/server/src/observability/RpcInstrumentation.ts`, `apps/server/src/ws.ts`, `apps/server/src/server.ts`, `apps/web/src/state/usageAnalytics.ts`, `apps/web/src/routes/_chat.settings.usage.tsx`, `apps/web/src/routeTree.gen.ts`, `apps/web/src/components/settings/{UsageSettingsPanel.tsx,SettingsPanels.tsx,SettingsSidebarNav.tsx,settingsSearch*}`, `apps/web/src/components/usage/{useAmbientUsageLimitsPolling,UsageForecastFill,UsageLimits,UsageLimitsPooled,UsageActivityHeatmap,UsageAnalyticsSection}*`, `apps/web/src/components/usage/{UsagePage.tsx,usageBreakdown.ts,usageProviders.ts}`, `apps/web/src/components/chat/{ThreadDetailsAllProvidersUsage*,ThreadDetailsUsage.tsx}`) — Adds slim right-hand Thread Details rows showing every authenticated provider alphabetically with concise sidebar names (`AGY`, `Codex`, `Grok`), uniform subgrid-aligned tracks (`UsageForecastFill`: distinct brand identity colors — blue-teal `#22d3ee` Codex, xAI crisp white/silver Grok & Grok Build, purple Antigravity, terracotta Claude — bright when under the white active-hours pace line, dark/muted when over it, red only at `≥90%` critical depletion — solid leftover + striped projected burn, and haloed `1.5px` white pace ticks across sidebar, `Cmd+U`, and composer `/usage` banner), consistent reset countdowns, Day-1 floor, 90m burst detection, hidden-window-aware adaptive polling (`5m` idle / `2m` working), and a dedicated **Settings → Usage** (`/settings/usage`) page (linked 2-way with `Cmd+U`'s header settings button) wiring first-class `ClientSettings` (`usageLimitsShowUsed`, `threadDetailsUsageShowAllProviders`, `threadDetailsUsageShowSubPools`, `usageActiveHoursStart`, `usageActiveHoursEnd`, `usageHeatmapRange`) + server-backed `usageHistoryRetentionDays` and `usageLimitSources` link into Settings Search and Reset All; adds read-only WAL-aware project/session attribution via sidecar `UsageAnalyticsService` (`usage.getAnalytics` WS RPC, zero SQLite migrations, `USAGE_CONTRACT_VERSION` & `UsageBucket` untouched); and upgrades `Cmd+U` (`/usage`) with alphabetical providers/filter/Day-table order, full-width `Cost`/`Tokens by type` bars when `Cost by speed` is absent, unified `UsageForecastFill` solid + striped bars, quota freshness timestamps (`Updated …`), active-hours pace ticks/icons/forecasts on compact native `UsageLimitsPooled` cards/popovers (`Limits` tab with full `Claude & GPT` + `Gemini` sub-pool breakdowns), 5-KPI Insights strip with daily burn rate & 30-day run-rate + colored token composition tooltips (`TOKEN_TYPE_COLORS`), 13w/53w clickable calendar heatmap (`Daily`/`Weekly`/`Cumulative`), All-Providers breakdown card (`Cost`/`Tokens by provider` hiding 0-usage 3P footnotes), alphabetically ordered `Provider mix` project bars with dot+label captions, `Project`/`Model`/`Session`/`Day·Hour` tabs, `Burning now` indicators, period-over-period model deltas, one-click thread jumps, and Esc-clearable project filter chip.
17. **Right-panel two-tier Live Ports & Local Servers (`2A` + `2C`)** (`packages/contracts/src/settings.ts`, `packages/contracts/src/localPorts.ts`, `packages/contracts/src/index.ts`, `packages/contracts/src/rpc.ts`, `packages/contracts/src/clientRpcPermissions.ts`, `packages/client-runtime/src/state/preview.ts`, `apps/server/src/preview/LocalTcpPortsService*`, `apps/server/src/auth/RpcAuthorization*`, `apps/server/src/observability/RpcInstrumentation.ts`, `apps/server/src/ws.ts`, `apps/server/src/server.ts`, `apps/web/src/components/settings/{AppearanceSettingsPanel.tsx,SettingsPanels.tsx,settingsSearch*}`, `apps/web/src/components/chat/{ThreadServersPanel*,LivePortsExternalSection.tsx}`) — Upgrades right-hand Thread Details `Servers` into two tiers (`This thread` + collapsible `Other local ports`), persists star-to-pin favorites (`livePortsFavoritePorts`) and opt-in TCP discovery (`livePortsTcpDiscoveryEnabled`) in first-class `ClientSettings` surfaced under **Settings → Appearance** (with Settings Search + Reset All + 2-way sync), partitions servers into `Pinned`, `Other threads` (with project + thread label and pop-out-aware 1-click thread jump), `Other checkouts` (deepest `cwd`/worktree attribution via cached `git rev-parse --show-toplevel`), and folded `Other processes`, adds opt-in `API & DB TCP` discovery (`preview.listLocalTcpPorts`, polled every 5s strictly while enabled, expanded, visible, and connected via `idleTtlMs: 0`) backed by two-pass batched `lsof` + cached 1s HTTP/HTTPS/TCP raw-socket sniffing (skipping known DB/broker ports), and adds PID-reuse-safe 2-stage stop (`preview.stopLocalTcpProcess` under `AuthTerminalOperateScope`, inline `SIGTERM → Force kill (SIGKILL)` confirmation, single-PID signaling only, strict live `(pid, uid, lstart, comm)` verification, and fail-closed exclusion of T3 server/ancestors/direct children/shared PGIDs, interactive shells, agent CLIs, and macOS OS system daemons; zero SQLite migrations).
18. **Recap Command Center (`Plan 3 · Seams 3A + 3B`, `Hyper+I`)** (`packages/provider-core/src/server/{textGeneration,textGenerationOperations,textGenerationPrompts,textGenerationUtils}.ts`, `apps/server/src/textGeneration/{TextGeneration,CodexTextGeneration}.ts`, `apps/server/src/provider/Drivers/CodexManagedProvider.ts`, `packages/provider-fx/src/server/driver.ts`, `packages/provider-kiro/src/server/driver.ts`, `packages/provider-muse/src/server/textGeneration.ts`, `packages/provider-opencode/src/server/{driver,textGeneration}.ts`, `packages/contracts/src/{recap.ts,index.ts,rpc.ts,clientRpcPermissions.ts,settings.ts,keybindings.ts}`, `packages/shared/src/keybindings.ts`, `apps/server/src/recap/ThreadRecapService.ts`, `apps/server/src/auth/RpcAuthorization.ts`, `apps/server/src/observability/RpcInstrumentation.ts`, `apps/server/src/{ws,server}.ts`, `packages/client-runtime/src/state/recap.ts`, `packages/client-runtime/package.json`, `apps/web/src/state/{recap,recapOverlayStore,triageWorkspace}.ts`, `apps/web/src/components/recap/{CommandCenterOverlay.tsx,RecapSidebarHeaderButton.tsx,RecapTriageView.logic.ts,RecapTriageView.tsx,recapShortcuts.ts}`, `apps/web/src/components/settings/{SettingsPanels.tsx,settingsSearch.ts,KeybindingsSettings.logic.ts}`, `apps/web/src/keybindings.ts`, `apps/web/src/components/sidebar/SidebarThreadHeader.tsx`, `apps/web/src/components/{AppSidebarLayout,ReopenClosedViewShortcut,ThreadTerminalDrawer,CommandPalette,ThreadPopoutHost}.tsx`, `apps/web/src/components/files/BrowserDocumentFrame.tsx`, `apps/desktop/src/preview/Manager.ts`) — Adds dedicated 7th `ProviderTextGeneration` operation `generateThreadRecap` with prompt-injection hardening, strict JSON schema output, Unicode-safe bounds, and recap-specific tool restrictions; implements `ThreadRecapService` (bounded `getThreadRecords` finalized-assistant reads, `<= 240`-char zero-LLM excerpt boundary, stale-run & post-generation revision verification, single-flight dedupe, concurrency cap 2, 15s timeout, atomic `0600` LRU cache `recap-cache-v1.json` with corrupt recovery and archive/delete eviction); registers exhaustive 4-place WS RPCs (`recap.get` under `AuthOrchestrationReadScope`, `recap.refresh` under `AuthOrchestrationOperateScope` + `CLIENT_GUARDED_RPC_SCOPES`); exports `packages/client-runtime/src/state/recap.ts` (`idleTtlMs: 0`, `permissionAtom`) + web adapter `apps/web/src/state/recap.ts`; adds shared `TriageWorkspaceSnapshotV1` (`triageWorkspace.ts`), `recapOverlayStore.ts` (`CommandCenterTabExtension` + tab reconciliation), `CommandCenterOverlay.tsx` (top-anchored modal with focus trap/restore, Escape precedence, 2-way Settings nav, and Plan 4 extension slot), `RecapTriageView.tsx` (4 mutually exclusive triage tabs, separated Asks vs. Highlights, draft-preserving inline `startTurn` replies, permission-gated settle/snooze/title/read actions, server-delta-aware safe undo, quiet 30s pre-warm), quiet sidebar header attention badge (`RecapSidebarHeaderButton.tsx`), first-class `ClientSettings` (`recapSidebarBadgeEnabled`, `recapAiHighlightsEnabled`, `recapPrewarmEnabled`) wired into Settings UI, `useSettingsRestore`, and `settingsSearch.ts`, and `recap.toggle` (`Hyper+I` on macOS) across shell, terminals, HTML previews, embedded Preview (`host.focus()`), Command Palette, and pop-out windows.
19. **Autopilot & Plan Progress Board (`Plan 4 · Seams 4A + 4B`)** (`packages/contracts/src/{planBoard.ts,settings.ts,index.ts,rpc.ts}`, `apps/server/src/plans/{planMarkdownParser.ts,PlanBoardService.ts}`, `apps/server/src/auth/RpcAuthorization.ts`, `apps/server/src/observability/RpcInstrumentation.ts`, `apps/server/src/{ws,server}.ts`, `packages/client-runtime/src/state/planBoard.ts`, `packages/client-runtime/package.json`, `apps/web/src/state/planBoard.ts`, `apps/web/src/components/recap/{AutopilotPlanBoardView.logic.ts,AutopilotPlanBoardView.tsx,CommandCenterOverlay.tsx}`, `apps/web/src/components/chat/{ThreadDetailsProjectPlan.tsx,threadDetailsItems.ts,ThreadDetailsPanel.tsx}`, `apps/web/src/components/settings/{SettingsPanels.tsx,settingsSearch.ts}`) — Adds strictly read-only root-safe plan discovery (`ProjectService` active project lookup with duplicate deduplication and unknown/inactive rejection, `docs/custom/plans/README.md` → `docs/plans/README.md` → `PLAN.md` → `.context/plans/*.md` precedence with `ENOTDIR` fallback, `realpath` + `O_NOFOLLOW`/`O_NONBLOCK` + post-open `fstat` identity verification, `<= 256 KB` / `<= 32` files / `<= 2 MB` aggregate / depth 1 / concurrency 3 / 3s timeout bounds, bounded 256-entry mtime cache with project-removal eviction, distinct `plan`/`inferred`/`missing`/`inaccessible`/`unsupported`/`malformed` states), deterministic markdown parser (`normalizePlanStatus`, fenced-block-safe checkboxes, explicit-status slice tables vs. `done: null` for statusless tables, `<= 128` wire slice cap, `archive/` & `templates/` exclusion), read-only `GitVcsDriver` worktree & `--no-optional-locks` status mapper (zero git calls when `inferWorktrees: false`, safe truncated-output dirty/branch preservation), exhaustive WS RPC wiring (`plans.getBoard` under `AuthFilesystemReadScope` and `"filesystem"` instrumentation), `packages/client-runtime/src/state/planBoard.ts` (`./state/plan-board`, `idleTtlMs: 0`, `AuthFilesystemReadScope` permission atom, manual `refreshTokenAtom` refresh, zero polling timers) + web adapter `apps/web/src/state/planBoard.ts`, `AutopilotPlanBoardView` (`Plans` tab extension in `CommandCenterOverlay.tsx` with lineage join over `TriageWorkspaceSnapshotV1`, honest `master`/`executor`/`reviewer`/`subagent`/`thread` roles excluding `"fork"` threads, preserved peeked Stop Cards & cached Master headlines without triggering `recap.get`, honest `done: null` slice rendering, `lane.isMain` symlink support, and strict checkout-aware File Viewer targeting that refuses cross-checkout opens), optional right-panel `Project plan` row (`ThreadDetailsProjectPlan.tsx`, `projectPlan` placed after `automations` with `defaultVisible: false` and hidden without mutating visibility preference when `planBoardEnabled` is off), and first-class `ClientSettings` (`planBoardEnabled`, `planBoardInferWorktrees`) wired into **Settings → Threads → Recap & plans** (with `Open Plans` header button, dedicated per-row resets, `useSettingsRestore`, and `settingsSearch.ts`).

---

## 3. DevOps, Toolchain & Harness Boundaries

- **Homebrew (`/opt/homebrew`) owns build/DevOps runtimes:** `vp` (`vite-plus`), `node`, `pnpm`, `rust`/`cargo`, `herdr`. Always prepend `PATH="/opt/homebrew/bin:$PATH"` when invoking `vp` / `node` / `pnpm` in non-login shells.
- **Official vendor installers own AI harnesses/CLIs:** `codex` (ChatGPT.app), `agy` (`~/.local/bin/agy`), `grok` (`~/.grok/bin/grok`), and `claude` (official installer if reinstalled). Never duplicate them in Homebrew.
- **Rules & skills stay external in `~/data/ai/` (`harness-sync`):** T3 inherits directly from each native harness (`~/.codex`, `~/.gemini`, `~/.grok`, `~/.claude`). Do not create a separate rule/skill store inside T3.

---

## 4. Day-to-Day Workflows & Caveats

### A. Live UI Hot-Reload (Instant, Zero Restart)

1. Start Vite only (never start a second backend against `~/.t3/userdata`, never set `VITE_HTTP_URL` or `VITE_WS_URL`):
   ```sh
   PATH="/opt/homebrew/bin:$PATH" vp run dev:web
   ```
2. In **`T3`** (desktop menu bar, not Chrome): **View → Use Custom Frontend…** → paste **`http://127.0.0.1:5733/`** → **Trust and Use**.
3. When done: stop `vp run dev:web` and click **View → Restore Bundled Frontend**.

### B. Self-Hosting Rebuild (When Editing `t3code` _From Inside_ `T3`)

Never replace `/Applications/T3.app` or touch `~/.t3/userdata/statev2.sqlite` while the app is running. Use the fast two-stage handoff:

1. **While `T3` is open:** Run tests (`vp test run <files>`), commit on `custom`, then pre-build and sign:
   ```sh
   ./scripts/local-rebuild.sh --build-only
   ```
2. **When ready to swap (<1 second):** Quit `T3` (`⌘Q`), then run from a terminal:
   ```sh
   ./scripts/local-rebuild.sh --install-built
   ```
   `local-rebuild.sh` swaps `/Applications/T3.app`, cleans `release/`, and automatically reopens **`T3`** (pass `--no-open` if you want to skip relaunching). Your Dock pin, Mac permissions, settings, logins, and conversations stay intact.

_(If `T3` is already quit, plain `./scripts/local-rebuild.sh` runs both stages in one step.)_

### C. Key macOS Caveats

- **Signing:** [local-rebuild.sh](scripts/local-rebuild.sh) auto-selects a valid Apple-issued Keychain identity (`Developer ID Application`, then `Apple Development` from Xcode's free Personal Team — override via `T3_LOCAL_SIGN_IDENTITY`) and signs with `identityValidation: false` and `optionsForFile: () => ({ hardenedRuntime: false })`. Using an Apple-issued cert embeds a real `TeamIdentifier` so macOS Keychain binds `"t3code Safe Storage"` to a stable `teamid:` partition across rebuilds instead of a per-build `cdhash:`. Keep Apple's WWDR G3 intermediate (`AppleWWDRCA-2030.cer`, bundled in Xcode) in `login.keychain-db` so `security find-identity -v -p codesigning` validates the chain. Leave `hardenedRuntime: false` so local builds require no provisioning profile or extra entitlements. (Self-signed `T3 Custom Local` remains only as a fallback and prompts Keychain on every rebuild.)
- **Spotlight cleanliness:** `local-rebuild.sh` moves `release/mac-arm64/T3.app` straight into `/Applications/T3.app` via APFS `mv` and deletes `release/` immediately so Spotlight only ever indexes `/Applications/T3.app`. Pre-upgrade SQLite snapshots (only created on version bumps or `--backup-db`, capped at 2) live in `~/.t3/local-backups/`.
- **Single-instance DB rule:** Never run two T3 desktop apps or servers against `~/.t3/userdata`.
- **Tailscale HTTPS remote access:** Mobile (`crsc-orb`) pairs directly over **Tailscale Serve port `8443`** (`tailnet only` → `127.0.0.1:3773`, persists across reboots) with no T3 cloud account required (local builds omit T3 Connect's cloud deployment keys). Never turn on default `Tailscale HTTPS` on port `443` (reserved for the existing local service on `127.0.0.1:8765`). Pair new devices with `t3 pair --tailscale --tailscale-serve-port 8443`; keep **Network access** off when only using Tailscale Serve so port `3773` stays loopback-only. Use **Termius** (SSH over Tailscale, port `22`) as the mobile DevOps/recovery fallback for remote restarts, `--install-built` swaps, rollbacks, or OS checks.

---

## 5. Pulling Official Stable Releases (Rebase & Rollback Runbook)

Only run after Conner reviews the daily patch notes and approves upgrading (full runbook lives in the shared `update-t3` skill):

```sh
STAMP=$(date +%Y%m%d-%H%M)
TARGET=<NEW_TAG_OR_MAIN_LABEL>   # e.g. v0.1.17 or main

# 1. Bookmark current custom branch with a non-overwriting timestamped tag
git tag "backup/custom-before-${TARGET}-${STAMP}" custom

# 2. Fetch and rebase onto the pinned target (drop patches upstream replaced)
git fetch upstream --tags
git rebase --onto <TARGET_REF_OR_SHA> <OLD_BASE_REF> custom

# 3. Refresh deps, run tests + vp run check, and rehearse migrations on a /tmp copy
PATH="/opt/homebrew/bin:$PATH" vp i
PATH="/opt/homebrew/bin:$PATH" vp test run \
  apps/desktop/src/updates/DesktopUpdates.test.ts \
  apps/desktop/src/app/DesktopAppIdentity.test.ts \
  apps/desktop/src/window/DesktopApplicationMenu.test.ts \
  apps/web/src/keybindings.test.ts \
  apps/web/src/reactCompilerCoverage.test.ts \
  apps/server/src/provider/antigravityAuthSupport.test.ts \
  apps/server/src/relay/PushoverAwarenessNotifier.test.ts \
  apps/server/src/persistence/Migrations.test.ts

# 4. Pre-build & sign while app is still open
./scripts/local-rebuild.sh --build-only
```

Then quit `T3` (`⌘Q`), verify no T3 processes remain, create a pinned standalone SQLite `.backup` (required whenever migrations run, especially on same-version `upstream/main` snapshots where `local-rebuild.sh` does not see a version bump), and run `--install-built --backup-db` (which swaps `/Applications/T3.app` and automatically reopens **`T3`**):

```sh
pgrep -lf '/Applications/T3\.app|statev2\.sqlite' || true
mkdir -p ~/.t3/local-backups/pinned
BACKUP="$HOME/.t3/local-backups/pinned/statev2-before-${TARGET}-${STAMP}.sqlite"
sqlite3 ~/.t3/userdata/statev2.sqlite ".backup '$BACKUP'"
sqlite3 "$BACKUP" "PRAGMA integrity_check; SELECT MAX(migration_id) FROM effect_sql_migrations;"
./scripts/local-rebuild.sh --install-built --backup-db
```

### Emergency Rollback (if a new release breaks)

1. Quit `T3` (`⌘Q`) and confirm no T3 server/app processes remain (`pgrep -lf '/Applications/T3\.app|statev2\.sqlite' || true`).
2. Run the rollback inside a fail-fast subshell (`set -eu`) that verifies the rollback Git tag exists and the pinned backup exists, passes `integrity_check`, and contains `effect_sql_migrations` **before** running `git reset --hard`, quarantining `statev2.sqlite*` (including `-wal` and `-shm`), or restoring:
   ```sh
   (
     set -eu
     TARGET="<TARGET>"
     STAMP="<STAMP>"
     TAG="backup/custom-before-${TARGET}-${STAMP}"
     BACKUP="$HOME/.t3/local-backups/pinned/statev2-before-${TARGET}-${STAMP}.sqlite"
     git rev-parse --verify --quiet "refs/tags/${TAG}" >/dev/null
     test -s "$BACKUP"
     test "$(sqlite3 "$BACKUP" "PRAGMA integrity_check;")" = "ok"
     test -n "$(sqlite3 "$BACKUP" "SELECT MAX(migration_id) FROM effect_sql_migrations;")"
     git reset --hard "$TAG"
     QUAR="$HOME/.t3/local-backups/quarantine-$(date +%Y%m%d-%H%M%S)"
     mkdir -p "$QUAR"
     mv ~/.t3/userdata/statev2.sqlite* "$QUAR/"
     cp "$BACKUP" ~/.t3/userdata/statev2.sqlite
     sqlite3 ~/.t3/userdata/statev2.sqlite "PRAGMA integrity_check; SELECT MAX(migration_id) FROM effect_sql_migrations;"
   )
   ```
3. Rebuild and install the previous commit: `./scripts/local-rebuild.sh`.

---

## 6. Daily Upstream Monitor Rules (Strictly Read-Only)

Active T3 schedule configuration:

- **Schedule ID:** `scheduled-task:6622292b-e6fe-48bc-b44c-cc0e2e3beb2e` (`T3 Daily Upstream Monitor`)
- **Destination & workspace:** Continuing thread `Daily Upstream Monitor` (`mcp:b0d4c93e-d9bd-412f-bb60-74f6d18a8b23`) using **`Use the project checkout`** (do not spawn daily worktrees for read-only checks).
- **Cadence & model:** Daily at **09:00 AM America/Denver** on **Grok 4.7 High** (`cursor` / `grok-4.7`, `reasoning_effort: high`). _(Note: T3's `schedule_task` MCP tool inherits the creating thread's model/options at creation time, so configure the thread model first if ever recreating a schedule.)_

When running as a daily scheduled monitor inside `T3`:

- **Read-only only:** Run `git fetch upstream --tags` and inspect commits/tags. Never rebase, edit files, rebuild, or restart the app automatically.
- **Compare against current base tag** (`git describe --tags --abbrev=0 custom` / merge-base with latest stable tag).
- **Report in plain, clear English:**
  1. **New stable releases (`v0.1.x`):** Plain-English patch notes grouped by what matters to Conner (Antigravity, Codex, Grok, Claude, Desktop/macOS, Worktrees, SQLite/DB migrations, Remote/Mobile).
  2. **Patch impact:** Note whether any of our custom files changed upstream (conflict risk) or if upstream replaced one of our patches so we can drop it.
  3. **Notable unstable (`upstream/main`) highlights:** Only flag high-impact fixes worth considering for a cherry-pick (ignore routine churn).
- **Stay quiet when nothing notable changed** (a brief one-line "No new stable release; no urgent upstream fixes" is enough).
