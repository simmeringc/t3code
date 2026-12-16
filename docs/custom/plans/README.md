# Plans and Progress

## Current work

**Plan 2 In Progress on `custom` (2026-12-15).** Plan 1 (S1–S4) is complete and integrated on `custom` (`2276834548`). Plan 2 Slice 1 (`LocalTcpPortsService`, contracts, WS RPCs, and process-kill safety hardening) is reviewed (`APPROVE`) and integrated (`361614865c`); Slice 2 (right-panel live ports UI + favorites + TCP toggle) is next. Plans 3–4 remain `Approved (Locked)` and untouched on `custom` (based on `upstream/main` `e783df705d`).

1. **[Plan 1 · Right-Panel Usage Limits & Redesigned `Cmd+U` Usage Analytics](usage-limits-and-analytics-plan.md)** · `Implemented (Awaiting Install Swap)` — Options `1A` + `1C` + `1E`: slim all-provider rows in right-hand Thread Details (`AGY · Gemini`, `AGY · Claude`, `Codex`, `Claude`) with `pace.js` active-hours forecast & 90m burst detector, sidecar `UsageAnalyticsService` + per-project attribution, and redesigned `Cmd+U` (`/usage`) Monitor Dashboard.
2. **[Plan 2 · Right-Panel Live Ports & Local Servers](live-ports-panel-plan.md)** · `In Progress (S1 Merged)` — Options `2A` + `2C`: two-tier right-hand `Servers` block (`This thread` + collapsible `Other local ports`), star-to-pin favorites, opt-in `API & DB TCP` discovery via two-pass batched `lsof` + deepest-checkout `cwd` matching, HTTP/HTTPS/TCP sniffing, and PID-reuse-safe 2-stage stop.
3. **[Plan 3 · Recap Command Center](recap-triage-drawer-plan.md)** · `Approved (Locked)` — Options `3A` + `3C`: centered `Hyper+I` overlay + sidebar attention badge, shared `triageWorkspace` lineage store, `ThreadRecapService` (`TextGeneration` 1-sentence headline + 3 highlights cached by `(threadId, turnId)`), Asks vs. Highlights cards, and full keyboard inline triage.
4. **[Plan 4 · Autopilot & Plan Progress Board](autopilot-plan-board-plan.md)** · `Approved (Locked — runs after Plan 3)` — plugs cleanly into Plan 3's `Hyper+I` Command Center as the `Plans` tab (zero duplicated chrome), joining read-only markdown plan/slice parsing + `git worktree list` with Plan 3's live Master → Executor → Reviewer lineage and Stop Cards.

## Priorities and dependencies

| Workstream & status                                                                                                        | Owner & dependency                                               | Exit criteria                                                                                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **[Plan 1 · Usage Limits & `Cmd+U` Redesign](usage-limits-and-analytics-plan.md)** · `Implemented (Awaiting Install Swap)` | Master (Neon) + `gpt-6.3-astra` (high) · no blockers             | S1–S3 merged (`fe617e448d`), `12/12` test files (`1721/1721` tests) + `vp run check` green, fresh Neon reviews `APPROVE`, `--build-only` signed; live `dev:web` walkthrough & `--install-built` deferred to operator. |
| **[Plan 2 · Live Ports Panel](live-ports-panel-plan.md)** · `In Progress (S1 Merged)`                                      | Master (Neon) + `gpt-6.3-astra` (high) · independent             | S1 merged (`361614865c`, `72/72` tests, Neon safety re-review `APPROVE`); S2 UI + S3 closeout & `--build-only` remaining.                                                                                             |
| **[Plan 3 · Recap Command Center](recap-triage-drawer-plan.md)** · `Approved (Locked)`                                     | Master (Neon) + `gpt-6.3-astra` (high) · independent             | S1–S4 verified with unit tests, `vp run check`, live `dev:web` walkthrough across keyboard surfaces, fresh-context review, folded onto `custom`, `--build-only`.                                                      |
| **[Plan 4 · Autopilot & Plan Progress Board](autopilot-plan-board-plan.md)** · `Approved (Locked)`                         | Master (Neon) + `gpt-6.3-astra` (high) · depends on Plan 3 shell | S1–S3 verified against live `docs/custom/plans/` & autopilot lineage, unit tests + `vp run check`, fresh-context review, folded onto `custom`, `--build-only`.                                                        |

## Active decisions

Record active cross-cutting choices, owners, dates, risks, and open evidence here. Keep durable rationale in [architecture.md](../architecture.md#change-control).

| Decision                  | Scope                                    | Status & notes                                                                                                                                                               |
| ------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Planning namespace        | `docs/custom/plans/` on branch `custom`  | Adopted 2026-12-15; never included in upstream PRs (`upstream/main`).                                                                                                        |
| Right-panel placement     | Plans 1 & 2 (`Usage limits` & `Servers`) | Locked 2026-12-15; dock inside right-hand **Thread Details** (slim, tight native density) instead of crowding the left thread sidebar.                                       |
| Unified Plans 3 & 4 shell | Plans 3 & 4 (`Hyper+I` Command Center)   | Locked 2026-12-15; Plan 3 builds `CommandCenterOverlay` + shared `triageWorkspace` store; Plan 4 plugs into its `Plans` tab with zero duplicated overlay or awareness code.  |
| Rebase & DB safety budget | All 4 plans                              | Isolated new modules + thin upstream hooks; **zero SQLite schema migrations** across all 4 plans; all local caches (`recap-cache-v1.json`, etc.) are disposable.             |
| Execution harness         | All 4 plans                              | Master (Neon) orchestrates; isolated-worktree executors run on `codex` / `gpt-6.3-astra` (`reasoningEffort: "high"`); fresh-context Neon reviews before folding to `custom`. |

## Planning worksheets

Use these reusable templates when scoping, delegating, or verifying a custom upgrade. Copy into `docs/custom/plans/<slug>-plan.md` when promoted to active work; leave unused worksheets out of the active queue.

| Worksheet                                           | When to use it                                                                                                                          |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| [Feature plan](templates/feature-plan.md)           | Standard blueprint for every new custom upgrade (scope, rebase footprint, contracts, slices, verification, rollback).                   |
| [Component assignments](templates/agent-plan.md)    | When splitting a multi-slice upgrade across Master (Neon), isolated worktree executor(s) (Astra), and fresh-context reviewer.           |
| [Experience review](templates/experience-review.md) | Before merging a UI upgrade into `custom` — real-app walkthrough via `vp run dev:web` + Custom Frontend.                                |
| [Integration trial](templates/integration-trial.md) | Before reading an external local data source (provider logs/quotas, OS socket tables) to validate accuracy, permissions, and fallbacks. |

## Evidence and risks

Track the active verification status, blockers, next owner, and next action here. Link each entry to its owning plan for commit SHAs, checks run, observed results, known limits, and rollback path. Mark unrun checks explicitly as unverified.

- **Current state (2026-12-15):** **Plan 1** is complete and integrated on `custom` (`fe617e448d`):
  - **S1 merged (`f8fe7d5f5a`):** Forecast engine (`packages/shared/src/usageForecast.ts`), hidden-window-aware ambient poller (`useAmbientUsageLimitsPolling.ts`), and slim right-panel all-provider limits (`ThreadDetailsAllProvidersUsage*`, `AGY · Gemini` + `AGY · Claude` + all active pools). Verified: `1656/1656` tests (including `reactCompilerCoverage`), `vp run check` green, fresh Neon review + re-review `APPROVE`, secrets scan `PASS`, worktree/branch cleaned up.
  - **S2 merged (`447dc52e78`):** `packages/contracts/src/usageAnalytics.ts`, `usage.getAnalytics` WS RPC (`AuthDiagnosticsReadScope`), optional `cwd` on `UsageRecord` (`claudeUsage`/`codexUsage`), read-only WAL-aware `usageProjectAttribution.ts` (Antigravity `conversation_summaries.db`, Grok `session_docs`, Claude/Codex JSONL prefix fallback, worktree → T3 Project roll-up), and sidecar `UsageAnalyticsService`. Verified: `59/59` combined S1+S2 unit tests, `vp run check` green, fresh Neon review + re-review `APPROVE`, secrets scan `PASS`, worktree/branch cleaned up.
  - **S3 merged (`fe617e448d`):** `apps/web/src/state/usageAnalytics.ts`, `UsageForecastCockpit.tsx`, `UsageActivityHeatmap*` (5-KPI strip + 13w/53w `Daily`/`Weekly`/`Cumulative` clickable heatmap), `UsageAnalyticsSection*` (`Project` with `Burning now`, `Model` with AGY split + period deltas, Top 25 `Session` thread jumps), and `UsagePage.tsx` integration (Esc-clearable project filter chip). Verified: `12/12` combined Plan 1 test files (`1721/1721` tests including `1650/1650` React Compiler coverage), `vp run check` green, fresh Neon review `APPROVE`, secrets scan `PASS`, worktree/branch cleaned up.
  - **S4 closeout:** `AGENTS.override.md` and `docs/custom/plans/README.md` updated; `./scripts/local-rebuild.sh --build-only` signed build ready for operator interactive check and `--install-built` swap (archive `usage-limits-and-analytics-plan.md` to `archive/` after operator confirms live install).
- **Plan 2 progress (2026-12-15):**
  - **2-S1 merged (`361614865c`):** `packages/contracts/src/localPorts.ts`, `LocalTcpPortsService` (two-pass batched `lsof`, deepest-checkout `cwd` matching, cached 1s HTTP/HTTPS/TCP socket sniffing, PID-reuse-safe 2-stage `SIGTERM → SIGKILL` stop with strict self/ancestor/child/pgid/shell/agent/OS-daemon/UID exclusion), WS RPCs (`preview.listLocalTcpPorts`, `preview.stopLocalTcpProcess`), `CLIENT_GUARDED_RPC_SCOPES` (`AuthTerminalOperateScope`), `RpcAuthorization`, `RpcInstrumentation`, and `client-runtime` preview atoms (`idleTtlMs: 0`, `refreshIntervalMs: 5_000`). Verified: `72/72` unit tests (`LocalTcpPortsService`, `PortScanner`, `RpcAuthorization`), `vp run check` green on all 12 files, fresh Neon review + safety re-review `APPROVE` (6 findings hardened in `361614865c`), secrets scan `PASS`, worktree/branch cleaned up.
  - **Next:** Slice 2-S2 (right-panel live ports UI + partitioning + favorites `2C` + opt-in `API & DB TCP` + 2-stage stop UX), review, merge, docs, and `--build-only`. Plans 3–4 remain `Approved (Locked)` and untouched.

## Completed work

No completed plans archived yet. Completed historical customizations prior to this structure are cataloged in [AGENTS.override.md](../../../AGENTS.override.md#2-active-customizations-inventory-review-on-every-rebase). See [archive/README.md](archive/README.md) for archival rules.

## Plan lifecycle

1. **Propose & register.** Add multi-step work to [Priorities and dependencies](#priorities-and-dependencies) and create a focused `<topic>-plan.md` from [templates/feature-plan.md](templates/feature-plan.md).
2. **Ground against upstream.** Audit existing T3 code on `custom` first so the plan reuses existing services, stores, and UI primitives and states its exact rebase footprint.
3. **Approve & execute in slices.** Update [Current work](#current-work) and [Evidence and risks](#evidence-and-risks) at kickoff and each milestone. Verify with targeted `vp test run`, `vp run check <paths>`, and live `vp run dev:web` walkthrough before rebuilding `/Applications/T3.app`.
4. **Close & archive.** Once merged onto `custom` and registered in [AGENTS.override.md](../../../AGENTS.override.md#2-active-customizations-inventory-review-on-every-rebase), move the finished one-time plan to [archive/](archive/README.md) with its completion date, commit SHA, verified checks, and rollback note, and update [Completed work](#completed-work).
