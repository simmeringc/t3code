# Plan 1 · Right-Panel Usage Limits & Redesigned `Cmd+U` Usage Analytics

- **Status:** `Approved (Locked)` — 2026-12-15
- **Locked options:** `1A` (compact all-provider rows in right-hand Thread Details), `1C` (`pace.js` active-hours forecast + 90m burst detector), `1E` (isolated sidecar `UsageAnalyticsService` + `usage.getAnalytics` RPC), plus full `Cmd+U` (`/usage`) dashboard redesign.
- **Owner:** Master (Neon) · Executor slices via `codex` / `gpt-6.3-astra` (`reasoningEffort: "high"`) in isolated worktrees off `custom`.
- **Target branch:** `custom` (feature worktree `custom/usage-limits-and-analytics` off `custom`)
- **Base revision:** `6c3151b922` (`custom` on top of `upstream/main` `e783df705d`)
- **Reference inspiration:**
  - [Agent Usage (`stefanoginella`)](https://herdr.dev/mods/stefanoginella/herdr-powertools--packages--agent-usage/) — `pace.js` active-hours forecast, 90m burst detector, hatched projection bar, bounded Antigravity bucket retention, **Burning now**, per-project & per-session breakdowns, daily calendar.
  - [Insights (`GaganSD`)](https://herdr.dev/mods/GaganSD/coding-agent-toolkit--herdr-insights/) — 5-KPI summary strip (tokens, peak day, current/longest streak, cache-hit %), 13-week clickable heatmap (`Daily / Weekly / Cumulative`), period-over-period `↑/↓` model deltas.
  - [Usage limits (`nozikov`)](https://herdr.dev/mods/nozikov/herdr-usage-limits/) — compact threshold-colored bars, pace ticks, inline reset countdowns when tight.

---

## 1. Outcome & Problem

1. **Right-hand Thread Details `Usage limits` block is too narrow in scope and bulky in presentation:** Today it shows only the active thread's single provider, hides Antigravity's separate **Claude & GPT** weekly pool behind `+1`, uses tall rows instead of tight scannable lines, and lacks background auto-refresh.
2. **The `Cmd+U` (`/usage`) page lacks rich operational analytics:** It stops at global model and day/hour tables — missing per-project attribution, active **Burning now** visibility, active-hours exhaustion forecasts, Antigravity **Gemini vs. Claude/GPT** spend separation, top sessions, and multi-week calendar/streak analytics.

Once shipped, the operator gets:

- **Right-panel multi-provider monitor (`1A` + `1C`):** Slim, tightly spaced lines inside right-hand **Thread Details** showing **every activated/authenticated provider pool in T3 at once** (`AGY · Gemini`, `AGY · Claude`, `Codex`, `Claude`, `Cursor`/others), each with a slim bar + even-pace tick + `%` + inline reset when tight, click-to-expand `5h`/`Weekly` breakdown, a 1-line active-hours forecast footer (`All pools on pace` vs. `AGY · Gemini runs out Thu 4 PM`), and hidden-window-aware auto-refresh.
- **Redesigned `Cmd+U` (`/usage`) Monitor Dashboard (`1E`):** Clean, information-dense T3-native dashboard (modularized so it stays rebase-safe and cleanly extractable for an upstream contribution later) combining:
  - **Forecast & Limits Cockpit** (side-by-side pool cards with risk-colored left border, active-hours pace ruler + hatched projection + 90m burst alert, and explicit **AGY · Gemini** vs. **AGY · Claude/GPT** cards)
  - **5-KPI Insights Strip** (`Total Cost / Tokens`, `Peak Day`, `Current Streak`, `Longest Streak`, `Cache-Hit % & Savings`)
  - **Multi-week Calendar Heatmap** (`Daily / Weekly / Cumulative` toggle + clickable day inspection card)
  - **Interactive Breakdowns (`Project` · `Model` · `Session` · `Day / Hour`)** with worktree-rolled-up T3 projects, **Burning now** live badges, click-to-filter (`Esc` clears), period-over-period `↑/↓` model deltas, and Top 25 Sessions linked directly to T3 threads.

### Non-goals

- No widgets added to the left thread sidebar footer (keeps thread list height maximal).
- No SQLite schema migrations to `~/.t3/userdata/statev2.sqlite` (caches stay disposable JSON/in-memory).
- No breaking edits to `USAGE_CONTRACT_VERSION`, `UsageBucket`, or `usageMerge.ts`.
- No regeneration of `apps/web/src/i18n/translations/*.json`.

---

## 2. Existing T3 Code & Verified Local Data Audit

| Area                                             | What T3 already has on `custom`                                                                                                                                              | Gap to close                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Right-hand Thread Details**                    | `ThreadDetailsPanel.tsx` + `threadDetailsItems.ts` already host drag-reorderable `usage`, `context`, `tasks`, `servers`, `machineLoad`.                                      | Replace single-provider bulky view (when `threadDetailsUsageShowAllProviders` is on, default `true`) with slim all-provider pool lines showing every active provider + un-hiding Antigravity `3p-*` (`Claude & GPT`) + ambient poller.                                                                                                                         |
| **Antigravity quota limits**                     | `antigravityUsageLimits.ts` already parses `agy usage --json` (`v1.5.31`) into `gemini-5h`, `gemini-weekly`, `3p-5h`, `3p-weekly` (`Claude Opus 5.5` / `Claude Sonnet 5.5`). | Render `AGY · Gemini` and `AGY · Claude` as independent pool rows; handle untouched `3p-5h` (`100%` left, no `reset_time`); bound live bucket history (max 16 live, 12 weekly peaks) following `agy-buckets.test.mjs`.                                                                                                                                         |
| **Forecast & pace math**                         | `packages/shared/src/usageLimits.ts` has basic linear `paceOf` / `paceRemainingPercent`.                                                                                     | Port `agent-usage`'s pure active-hours forecast (`USABLE_DAY_MS` Day-1 floor, DST-safe `08:00–24:00` local schedule, projected run-out timestamp, hatched projection %, and 90m burst detector `BURN_KEEP_MS=90m` / `BURN_MIN_SPAN_MS=20m` / `BURN_MIN_RISE=2%` / `BURN_HORIZON_MS=8h`).                                                                       |
| **Per-project attribution (verified read-only)** | `UsageService.ts` scans all providers' local logs but drops `cwd`/workspace paths.                                                                                           | All 4 local providers expose paths natively: **Claude** (`~/.claude/projects/*/*.jsonl` `cwd`), **Codex** (`~/.codex/sessions/*/*/*/*.jsonl` `payload.cwd`), **Antigravity** (`conversation_summaries.db` `workspace_uris` — **477/484 populated** + `parent_conversation_id` + `title`), **Grok** (`~/.grok/sessions/*.sqlite` `session_docs.cwd` + `title`). |
| **`Cmd+U` `/usage` page**                        | `UsagePage.tsx` renders Cost/Tokens/Limits tabs, provider totals, stacked daily/hourly chart, share bars, and Model/Time tables.                                             | Redesign into a structured Monitor Dashboard adding the Forecast Cockpit, 5-KPI Insights strip, clickable Calendar Heatmap, `Project` & `Session` tabs, project click-filter, `Burning now`, Antigravity Gemini vs. Claude split, and model period deltas.                                                                                                     |

### Expected file footprint (rebase-minimal design)

- **New isolated files (zero upstream conflict risk):**
  - `packages/contracts/src/usageAnalytics.ts` — Effect/Schema contracts (`UsageAnalyticsInput`, `UsageAnalyticsSummary`, project/session/family/heatmap/delta schemas).
  - `packages/shared/src/usageForecast.ts` (+ `.test.ts`) — pure DST-safe active-hours forecast, Day-1 floor, projected dry-time, hatched projection %, and 90m burst detector (adapted from `agent-usage/pace.js`).
  - `apps/server/src/usage/usageProjectAttribution.ts` (+ `.test.ts`) — read-only mtime-cached lookup maps for Antigravity `conversation_summaries.db` & Grok `session_docs`, Claude/Codex `cwd`, and git worktree → canonical T3 Project normalization.
  - `apps/server/src/usage/UsageAnalyticsService.ts` (+ `.test.ts`) — Effect service (`Effect.fn("UsageAnalyticsService.getSummary")`) aggregating projects, top 25 sessions, Antigravity Gemini vs. Claude/GPT split, 13-week/53-week daily calendar, streaks, and prior-period model deltas without mutating `UsageBucket`.
  - `apps/web/src/components/chat/ThreadDetailsAllProvidersUsage.tsx`, `ThreadDetailsAllProvidersUsage.logic.ts`, `ThreadDetailsAllProvidersUsage.logic.test.ts` — slim multi-provider right-panel block (`1A` + `1C`).
  - `apps/web/src/components/usage/useAmbientUsageLimitsPolling.ts` (+ `.test.ts`) — hidden-window-aware poller (5m idle, 2m working, paused when hidden; keeps bounded in-memory 90m sample ring for burst detection).
  - `apps/web/src/state/usageAnalytics.ts` — client query hook for `usage.getAnalytics`.
  - `apps/web/src/components/usage/UsageForecastCockpit.tsx` — side-by-side forecast cards with risk-colored left border, active-hours pace ruler, hatched projection, burst warning, and AGY Gemini vs. Claude cards.
  - `apps/web/src/components/usage/UsageActivityHeatmap.tsx` (+ `.logic.ts`, `.logic.test.ts`) — 5-KPI Insights strip + 13-week/53-week local-calendar heatmap (`Daily / Weekly / Cumulative`) + clickable day detail card.
  - `apps/web/src/components/usage/UsageAnalyticsSection.tsx` (+ `.logic.ts`, `.logic.test.ts`) — `Project` & `Session` tables, interactive project click-filter (`Esc` clears), **Burning now** badges, Antigravity pool split, and `↑/↓` model period deltas.
- **Touched upstream files (thin integration hooks only):**
  - `packages/contracts/src/index.ts`, `packages/contracts/src/rpc.ts`, `packages/contracts/src/settings.ts` — export `usageAnalytics`, register `usage.getAnalytics`, add `threadDetailsUsageShowAllProviders` (default `true`).
  - `packages/provider-core/src/server/usage.ts` — optional `readonly cwd?: string` on `UsageRecord`.
  - `apps/server/src/provider/Drivers/{claudeUsage,codexUsage}.ts` — attach `cwd` from existing parsed JSONL fields (3–5 lines each).
  - `apps/server/src/usage/UsageService.ts`, `apps/server/src/ws.ts`, `apps/server/src/server.ts` — expose cached record hook + thin `usage.getAnalytics` handler.
  - `apps/web/src/components/chat/ThreadDetailsUsage.tsx` — delegate to `ThreadDetailsAllProvidersUsage` when `threadDetailsUsageShowAllProviders` is true (with toggle back to `This thread only`).
  - `apps/web/src/components/usage/UsagePage.tsx` — mount `UsageForecastCockpit`, `UsageActivityHeatmap`, and `UsageAnalyticsSection` + wire `Project` / `Session` breakdown tabs and project filter state.

---

## 3. Frozen Contracts & UX Spec

### Right-Panel All-Provider Usage Block (`1A` + `1C`)

- **Tight vertical rhythm:** Each active pool renders as a single crisp ~22px row (matching T3's `CPU / Memory / Disk` density right below it):
  - Provider icon (14px) + short label (`AGY · Gemini`, `AGY · Claude`, `Codex`, `Claude`) + slim 3px bar with **even-pace tick** and optional **hatched projection tail** + tabular `%` (honoring `usageLimitsShowUsed`) + inline reset (`3h 48m`, `2d 21h`) once usage crosses amber (`>= 70%` used) or pace is `ahead`.
  - Subtle active-thread indicator dot on whichever pool the open thread is currently using.
  - Clicking any pool expands its individual windows (`5h`, `Weekly`, per-model) inline; hovering shows exact reset timestamp, active-hours forecast, and burst note.
  - Compact 1-line footer: tightest projection (`AGY · Gemini runs out Thu 4 PM` or `All pools on pace`) + subtle Refresh icon + click to open `Cmd+U` (`/usage`).
- **Thresholds:** Calm (`< 70%` used & projected `< 85%`), Amber (`70–89%` used or projected `>= 85%` or active 90m burst within 8h), Red (`>= 90%` used or `100%` exhausted).

### Redesigned `Cmd+U` (`/usage`) Monitor Dashboard (`1E`)

1. **Header & Controls:** Keep T3's `Cost / Tokens / Limits` & `24h / 7d / 30d / 90d` controls + active **Project filter chip** (`Project: t3code ×`, cleared by `Esc`) + Refresh.
2. **Forecast & Limits Cockpit (top of Limits tab + compact strip on Cost/Tokens):**
   - Responsive grid (2 cols `>= 900px`, 3 cols `>= 1200px`, stacked narrow) of pool cards (`AGY · Gemini`, `AGY · Claude`, `Codex`, `Claude`), each with a 3px risk-colored left border, active-hours pace ruler + hatched projection, `"Will last"` / `"Runs out <day/time>"` text, 90m burst warning when triggered, and 5h + Weekly rows.
3. **5-KPI Insights Strip:** `Total Cost / Tokens`, `Peak Day`, `Current Streak`, `Longest Streak`, `Cache-Hit % (Savings $)`.
4. **Calendar Heatmap + Selected-Day Card:** 13-week local-calendar grid (`Daily / Weekly / Cumulative` toggle); clicking any day inspects that day's tokens, cost, cache-hit %, top project, and top model.
5. **Breakdowns (`Project` · `Model` · `Session` · `Day / Hour`):**
   - **Project:** canonical T3 projects (git worktrees rolled up cleanly; unattributed stays explicit `Unattributed`), **Burning now** cyan dot for active working threads / last-10m burn, provider mix bar, Antigravity Gemini vs. Claude sub-totals, sessions, cache-hit %, cost, share %, tokens. Clicking a project filters the dashboard.
   - **Model:** T3's existing model breakdown enhanced with period-over-period `↑/↓` % trend arrows + an **Antigravity Gemini vs. Claude/GPT** split summary card.
   - **Session:** Top 25 sessions showing title, project, provider + model, cache-hit %, cost, tokens, and one-click jump to matching T3 thread.

---

## 4. Implementation Slices (Disjoint Ownership for `gpt-6.3-astra` High)

| Slice                                                          | Scope                                                                                                                                                                                                                                                                                                                | Owned paths                                                                                                                                                                                                                                                                                                                                                                                           | Binary exit gate                                                                                                                                                                              |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **S1 · Forecast Engine + Right-Panel All-Provider Block**      | Implement `packages/shared/src/usageForecast.ts` (`pace.js` active-hours + Day-1 floor + 90m burst), `useAmbientUsageLimitsPolling.ts`, `ThreadDetailsAllProvidersUsage*`, `threadDetailsUsageShowAllProviders` setting, and thin wire in `ThreadDetailsUsage.tsx`.                                                  | `packages/contracts/src/settings.ts`, `packages/shared/src/usageForecast*`, `apps/web/src/components/usage/useAmbientUsageLimitsPolling*`, `apps/web/src/components/chat/ThreadDetailsAllProvidersUsage*`, `apps/web/src/components/chat/ThreadDetailsUsage.tsx`                                                                                                                                      | `vp test run` passes on forecast, poller, and right-panel logic tests + `vp run check` green + live `dev:web` visual review confirms slim rows for all active pools including `AGY · Claude`. |
| **S2 · Sidecar Project Attribution & `UsageAnalyticsService`** | Implement `packages/contracts/src/usageAnalytics.ts`, optional `cwd` on `UsageRecord` (`claudeUsage`, `codexUsage`), read-only `usageProjectAttribution.ts` (Antigravity `conversation_summaries.db`, Grok `session_docs`, worktree → T3 Project roll-up), `UsageAnalyticsService`, and `usage.getAnalytics` WS RPC. | `packages/contracts/src/usageAnalytics.ts`, `packages/contracts/src/index.ts`, `packages/contracts/src/rpc.ts`, `packages/provider-core/src/server/usage.ts`, `apps/server/src/provider/Drivers/{claudeUsage,codexUsage}.ts`, `apps/server/src/usage/{usageProjectAttribution,UsageAnalyticsService}*`, `apps/server/src/usage/UsageService.ts`, `apps/server/src/ws.ts`, `apps/server/src/server.ts` | Synthetic unit tests cover all 4 providers, worktree roll-up, corrupt/missing DB fallback, Antigravity Gemini vs. Claude split, streaks, and deltas + `vp run check` green.                   |
| **S3 · Redesigned `Cmd+U` Monitor Dashboard UI**               | Build `apps/web/src/state/usageAnalytics.ts`, `UsageForecastCockpit.tsx`, `UsageActivityHeatmap*`, `UsageAnalyticsSection*`, and wire cleanly into `UsagePage.tsx` (with project filter + `Esc` clear).                                                                                                              | `apps/web/src/state/usageAnalytics.ts`, `apps/web/src/components/usage/{UsageForecastCockpit,UsageActivityHeatmap,UsageAnalyticsSection}*`, `apps/web/src/components/usage/UsagePage.tsx`                                                                                                                                                                                                             | Unit tests on filter/heatmap/streak/delta logic pass + `vp run check` green + live `dev:web` walkthrough across light/dark and 24h/7d/30d/90d.                                                |
| **S4 · Review, Fold to `custom` & Build**                      | Fresh-context Neon review (`clear-eyes`), fold atomic commits onto `custom`, update `AGENTS.override.md` & `docs/custom/plans/README.md`, run `./scripts/local-rebuild.sh --build-only`.                                                                                                                             | `AGENTS.override.md`, `docs/custom/plans/README.md`                                                                                                                                                                                                                                                                                                                                                   | Targeted `vp test run`, `vp run check`, `codesign --verify --deep --strict`, operator-approved `--install-built`.                                                                             |

---

## 5. Rollback & Maintenance

- **Rollback:** Zero SQLite migrations. Dropping/reverting commits on `custom` cleanly restores upstream `ThreadDetailsUsage` and `UsagePage`.
- **Upstream contribution readiness:** `UsageForecastCockpit`, `UsageActivityHeatmap`, `UsageAnalyticsSection`, and `UsageAnalyticsService` are isolated modules with clean contracts, making an upstream Ideas discussion or PR straightforward if desired later.
