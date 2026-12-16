# Plan 1 · Right-Panel Usage Limits & Enhanced Agent Usage Analytics

- **Status:** `Draft` (ready for operator lock-in)
- **Owner:** Master (Neon)
- **Target branch:** `custom` (implement in isolated worktree `custom/usage-limits-and-analytics` off `custom`)
- **Base revision:** `541e9acd21` (`custom` on top of `upstream/main` `e783df705d`)
- **Reference inspiration:**
  - [Agent Usage (`stefanoginella`)](https://herdr.dev/mods/stefanoginella/herdr-powertools--packages--agent-usage/) — always-visible urgent limits, pace/exhaustion forecast, per-project & per-session breakdown, **Burning now**, daily calendar.
  - [Insights (`GaganSD`)](https://herdr.dev/mods/GaganSD/coding-agent-toolkit--herdr-insights/) — multi-provider lifetime/window metrics (peak day, streaks, cache-hit rate) and multi-week heatmap.
  - [Usage limits (`nozikov`)](https://herdr.dev/mods/nozikov/herdr-usage-limits/) — compact bars with pace tick, green/amber/red thresholds, reset countdown when tight, and full detail on hover/expand.
  - [Over9k Usage (`herunan`)](https://herdr.dev/mods/herunan/herdr-over9k--over9k-usage/) — single-glance multi-provider 5h/weekly visibility.

---

## 1. Outcome & Problem

T3 already has a right-hand **Thread Details** panel (with generous open vertical space underneath `Changes`) containing a built-in `Usage limits` block ([ThreadDetailsUsage.tsx](../../../apps/web/src/components/chat/ThreadDetailsUsage.tsx)), plus a `/usage` analytics page ([UsagePage.tsx](../../../apps/web/src/components/usage/UsagePage.tsx)). However, three concrete gaps limit their daily usefulness:

1. **Right-panel Usage limits only shows the current thread's single provider and hides Antigravity's Claude/GPT pool.** When collapsed, `ThreadDetailsUsage` shows only the active thread's provider and picks only the first weekly window (`gemini-weekly`), hiding Antigravity's separate `3p-weekly` (**Claude & GPT**) pool behind `+1`. It also lacks a background ambient refresh poller while you work.
2. **Leaving the crowded left thread sidebar untouched is much cleaner.** Putting all-provider limits inside the existing, drag-reorderable right-hand **Thread Details** block uses empty screen space instead of stealing height from the thread list.
3. **`/usage` analytics stop at global model and day/hour totals.** `/usage` cannot show _which project_ or _which session_ is burning tokens right now, does not break out Antigravity's **Gemini** vs. **Claude/GPT** spend clearly side-by-side, and lacks multi-week activity/streak visibility.

Once shipped, the operator gets:

- An upgraded right-hand **Usage limits** block in **Thread Details** showing **all authenticated providers at once** (`AGY · Gemini`, `AGY · Claude`, `Codex`, `Claude` — with Antigravity Gemini and Claude/GPT always shown as separate visible rows, never hidden behind `+1`), pace ticks, tightest-reset forecast, full window details on expand/hover, and hidden-window-aware auto-refresh.
- An enhanced **Usage Analytics backend & `/usage` views** adding **Per-Project breakdown** (rolling up git worktrees to canonical T3 projects), **Burning Now** live indicators, **Top Sessions** linked to T3 threads, **Antigravity Gemini vs. Claude/GPT** split metrics, and a **multi-week Activity Heatmap + Streak/Peak strip**.

### Non-goals

- No widgets added to the left thread sidebar footer (keeps thread list height maximal).
- No SQLite schema migrations to `~/.t3/userdata/statev2.sqlite` (analytics caches stay disposable JSON/in-memory).
- No breaking changes to `USAGE_CONTRACT_VERSION`, `UsageBucket`, or `usageMerge.ts`.
- No external cloud sync, no new third-party CLI hooks, and no regeneration of `apps/web/src/i18n/translations/*.json`.

---

## 2. Existing T3 Code & Verified Local Data Audit

### What T3 already has vs. gaps to close

| Area                                                         | What T3 already has on `custom`                                                                                                                                                                                                                                          | Gap to close                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Right-hand Thread Details panel**                          | `ThreadDetailsPanel.tsx` + `threadDetailsItems.ts` already support toggleable, drag-reorderable blocks (`usage`, `context`, `tasks`, `servers`, `machineLoad`, `lineage`). `usage` is `defaultVisible: false` and can be turned on via right-click or Settings.          | `ThreadDetailsUsage` only queries the active thread's `providerInstanceId`, hides Antigravity `3p-weekly` behind `+1` when collapsed, and has no ambient background poller.                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Antigravity quota limits**                                 | `antigravityUsageLimits.ts` runs `agy usage --json` and parses **both** `gemini-5h` / `gemini-weekly` AND `3p-5h` / `3p-weekly` (`Claude and GPT` — verified live on `agy 1.5.31`: returns Gemini Models + `Claude Opus 5.5` / `Claude Sonnet 5.5`).                     | Surface **Antigravity · Gemini** and **Antigravity · Claude/GPT** as distinct visible pool rows (handling untouched `3p-5h` at `100%` with no `reset_time` cleanly).                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Claude & Codex quota limits**                              | `claudeUsageLimits.ts`, `codexUsageLimits.ts`, `ProviderRegistry.refreshUsageLimits()` (deduplicated automatic vs. fresh probes), and shared pace math (`paceOf`, `paceRemainingPercent`, `remainingPercent`, `formatResetsIn`) in `packages/shared/src/usageLimits.ts`. | Wire a lightweight ambient poller (5 min idle, 2 min while any thread is working; paused when hidden via `useDocumentVisible`).                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Per-project attribution (verified read-only on this Mac)** | `UsageService.ts` scans all providers' local files (`antigravityUsageReader.ts`, `claudeUsage.ts`, `codexUsage.ts`, `grokTranscriptUsage.ts`) but drops `cwd`/workspace paths.                                                                                           | **All 4 local providers expose project paths natively:** (1) **Claude** `~/.claude/projects/*/*.jsonl` has `cwd` on every line; (2) **Codex** `~/.codex/sessions/*/*/*/*.jsonl` has `payload.cwd` in `session_meta`; (3) **Antigravity** `antigravity-acp/conversation_summaries.db` (and `~/.gemini/antigravity-cli/conversation_summaries.db`) has `conversation_summaries(conversation_id, workspace_uris, title, parent_conversation_id)` — **477 / 484 conversations (98.6%) populated**; (4) **Grok** `~/.grok/sessions/*.sqlite` has `session_docs(session_id, cwd, title)`. |
| **`/usage` page**                                            | `UsagePage.tsx` renders Cost/Tokens/Limits tabs, provider totals, daily/hourly chart, token/cost share bars, and `Model` / `Day-Hour` breakdown tables.                                                                                                                  | Add `Project` & `Session` breakdowns, interactive project filter, **Burning now** live badges, **Antigravity Gemini vs. Claude/GPT** split card, and 13-week **Activity Heatmap + Streak/Peak** strip.                                                                                                                                                                                                                                                                                                                                                                              |

### Expected file footprint (rebase-minimal design)

- **New isolated files (zero upstream conflict risk):**
  - `packages/contracts/src/usageAnalytics.ts` — Effect/Schema contracts for `UsageAnalyticsInput`, `UsageAnalyticsSummary` (projects, sessions, Antigravity family split, daily heatmap/streaks).
  - `apps/server/src/usage/usageProjectAttribution.ts` (+ `.test.ts`) — read-only mtime-cached lookup maps for Antigravity `conversation_summaries.db` (`workspace_uris`) and Grok `session_docs` (`cwd`), plus `cwd` extraction for Claude/Codex and worktree → canonical T3 Project path normalization.
  - `apps/server/src/usage/UsageAnalyticsService.ts` (+ `.test.ts`) — Effect service (`Effect.fn("UsageAnalyticsService.getSummary")`) aggregating per-project, per-session, Antigravity Gemini vs. Claude/GPT split, and calendar-day totals without mutating `UsageBucket`.
  - `apps/web/src/components/chat/ThreadDetailsAllProvidersUsage.tsx`, `ThreadDetailsAllProvidersUsage.logic.ts`, `ThreadDetailsAllProvidersUsage.logic.test.ts` — multi-provider right-panel usage block with explicit `AGY · Gemini` + `AGY · Claude` pool rows, pace bars/ticks, tightest forecast micro-line, expand-all windows, and manual Refresh.
  - `apps/web/src/components/usage/useAmbientUsageLimitsPolling.ts` (+ `.test.ts`) — hidden-window-aware ambient poller (5 min idle, 2 min when working; paused when hidden).
  - `apps/web/src/state/usageAnalytics.ts` — client query hook for `usage.getAnalytics`.
  - `apps/web/src/components/usage/UsageAnalyticsSection.tsx`, `UsageAnalyticsSection.logic.ts`, `UsageAnalyticsSection.logic.test.ts` — Projects breakdown + click-filter, Burning Now badges, Antigravity Gemini vs. Claude/GPT card, Top Sessions list (with thread navigation), and multi-week Activity Heatmap + Streaks.
- **Touched upstream files (thin integration hooks only):**
  - `packages/contracts/src/index.ts`, `packages/contracts/src/rpc.ts`, `packages/contracts/src/settings.ts` — export analytics schema, register `usage.getAnalytics` RPC, add `threadDetailsUsageShowAllProviders` client setting (default `true`).
  - `packages/provider-core/src/server/usage.ts` — optional `readonly cwd?: string` on `UsageRecord`.
  - `apps/server/src/provider/Drivers/{claudeUsage,codexUsage}.ts` — attach `cwd` from existing parsed JSONL fields (3–5 lines each).
  - `apps/server/src/usage/UsageService.ts`, `apps/server/src/ws.ts`, `apps/server/src/server.ts` — expose cached record hook + thin `usage.getAnalytics` RPC handler.
  - `apps/web/src/components/chat/ThreadDetailsUsage.tsx` — delegate to `ThreadDetailsAllProvidersUsage` when `threadDetailsUsageShowAllProviders` is enabled (small clean branch + toggle in block menu/header).
  - `apps/web/src/components/usage/UsagePage.tsx` — add `Project` & `Session` breakdown options + mount `<UsageAnalyticsSection />`.

- **Upstream retirement condition:** Drop Part A if upstream adds all-provider display + Antigravity 3P visibility to `ThreadDetailsUsage`; drop Part B if upstream adds per-project/session attribution and heatmap views to `UsageService` and `UsagePage`.

---

## 3. Design & Contracts

### Part A — Right-Panel All-Provider Usage Limits (`ThreadDetailsAllProvidersUsage`)

- **Placement:** Inside the existing **Usage limits** block of the right-hand **Thread Details** panel ([ThreadDetailsPanel.tsx](../../../apps/web/src/components/chat/ThreadDetailsPanel.tsx#L328-L330)), so it inherits drag-reordering, collapse, and right-click visibility automatically and takes zero height from the left thread sidebar.
- **Rows displayed (1 compact row per independent quota pool, sorted by urgency):**
  - **AGY · Gemini** (tightest of `gemini-5h` / `gemini-weekly`, with active-thread highlight dot when current thread uses Gemini on Antigravity)
  - **AGY · Claude** (tightest of `3p-5h` / `3p-weekly`, always shown separately so Claude-via-Antigravity is never hidden behind `+1`)
  - **Codex** (tightest of `primary` / `secondary`)
  - **Claude** (direct Claude Code subscription when enabled/authenticated)
  - Any other authenticated provider reporting `usageLimits.windows`.
- **Visual design (reusing T3's `UsageRow` / `usePaceMark` tokens, zero continuous animations):**
  - Each row shows: provider icon + short pool label, compact progress bar with **even-pace tick**, percentage (respecting `usageLimitsShowUsed` — `% left` vs. `% used`), and inline reset countdown (`3h 48m`, `2d 21h`) once usage enters amber (`>= 70%` used) or pace is `ahead`.
  - Clicking a pool row expands its individual windows (`5h`, `Weekly`, per-model) inline — or hovering shows full reset timestamp, pace explanation, and last-checked age.
  - Compact footer micro-line shows the tightest forecast (`AGY · Gemini tightest · resets 3d 21h` or `All pools on pace`) + manual **Refresh** button + link to `/usage`.
  - Header/menu switch lets you toggle between **All providers** (default) and **This thread only** (upstream behavior).
- **Ambient polling (`useAmbientUsageLimitsPolling.ts`):**
  - Calls `refreshUsageLimits` (automatic non-forced refresh) every **5 minutes** when idle, **2 minutes** while any thread is working, and **pauses completely** when `useDocumentVisible()` is `false` or when the `usage` block is hidden in Thread Details.

### Part B — Enhanced Agent Usage Analytics Backend & `/usage` Views

- **Per-project attribution (`usageProjectAttribution.ts`):**
  - Extracts raw working directory per session/record across Claude (`cwd`), Codex (`payload.cwd`), Antigravity (`conversation_summaries.db` `workspace_uris` with `parent_conversation_id` fallback for subagents), and Grok (`session_docs.cwd`).
  - **Worktree roll-up:** Maps git worktrees (`.t3/worktrees/<project>/...`, sibling worktrees sharing `.git` common dir, or subdirectories of registered T3 projects) to the canonical **T3 Project** (`projectId` + display name). Paths outside registered projects group by repo root / basename; records with no path land in **`Unattributed`** (never fabricated).
  - Strictly read-only SQLite access (`?mode=ro`), cached by file `mtimeMs + size`.
- **Antigravity Gemini vs. Claude/GPT breakdown:**
  - Classifies Antigravity records by model family (`gemini-*` vs. `claude-*`/`gpt-*`) so `/usage` shows exact token counts, cache-hit rate, and API-equivalent cost for **Claude inside Antigravity** vs. **Gemini inside Antigravity**, alongside direct Claude Code spend.
- **New `/usage` surfaces (`UsageAnalyticsSection.tsx`):**
  1. **Breakdown toggle extended:** `Model` | `Project` | `Session` | `Day / Hour`.
     - **Project table:** ranked by active metric (Cost / Tokens), showing project name, **Burning now** cyan dot for projects with active working threads (or spend in the last 10 min), provider share bar, sessions count, cache-hit %, cost, share %, and tokens. Clicking a project filters models/sessions/totals (dismissible chip + `Esc`).
     - **Session table:** top 25 sessions in window with thread title (T3 thread store, Antigravity `conversation_summaries.title`, or Grok `session_docs.title`), project, provider + model, cache-hit %, cost, tokens, and one-click jump to matching T3 thread.
  2. **Antigravity Pool Split card:** side-by-side comparison of **Antigravity · Gemini** vs. **Antigravity · Claude/GPT** (live quota + tokens + estimated cost in window).
  3. **Activity & Streaks section:** 4-stat summary (**Peak day**, **Current streak**, **Longest streak**, **Cache-hit rate**) + **13-week Activity Heatmap** (clickable day cells showing that day's top project, top model, tokens, and cost).

### Surface checklist

- **Entry points:** Right-hand Thread Details `Usage limits` block (`Applies`), `/usage` page (`Applies`), Thread Details right-click menu & Settings (`Applies`).
- **Clients:** macOS desktop & local/Tailscale web (`Applies`); mobile (`N/A` on `custom`, degrades cleanly since `UsageSummary` is untouched).
- **Providers:** Antigravity (Gemini + Claude/GPT), Claude Code, Codex, Grok (`Applies`); others degrade cleanly to `Unattributed` when no `cwd` exists.
- **Performance:** Hidden-window polling pause, mtime-cached read-only SQLite lookups, bounded session list (top 25), zero continuous GPU repaints.
- **Reverse states:** Toggle `All providers` back to `This thread only`, hide `Usage limits` via Thread Details right-click menu (cancels poller), clear project filter with `Esc`.

---

## 4. Implementation Slices

| Slice                                                          | Scope                                                                                                                                                                                                                                                                                              | Owned paths                                                                                                                                                                                                                                                                                                               | Verification                                                                                                                                      |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **S1 · Right-Panel All-Provider Limits + Ambient Poller**      | Build `ThreadDetailsAllProvidersUsage` (explicit `AGY · Gemini` + `AGY · Claude`, Codex, Claude, pace ticks, forecast footer, expand/hover), `useAmbientUsageLimitsPolling`, `threadDetailsUsageShowAllProviders` setting, and thin mount in `ThreadDetailsUsage.tsx`.                             | `packages/contracts/src/settings.ts`, `apps/web/src/components/chat/ThreadDetailsAllProvidersUsage*`, `apps/web/src/components/chat/ThreadDetailsUsage.tsx`, `apps/web/src/components/usage/useAmbientUsageLimitsPolling*`                                                                                                | Unit tests on pool grouping/sorting/forecast & poller pause + `vp run check` + live `dev:web` check in light/dark.                                |
| **S2 · Project Attribution & Analytics Backend**               | Add `usageAnalytics.ts` contracts, optional `cwd` on `UsageRecord` (`claudeUsage`, `codexUsage`), read-only `usageProjectAttribution.ts` (Antigravity `conversation_summaries.db`, Grok `session_docs`, worktree → T3 Project roll-up), and `UsageAnalyticsService` + `usage.getAnalytics` WS RPC. | `packages/contracts/src/usageAnalytics.ts`, `packages/contracts/src/rpc.ts`, `packages/provider-core/src/server/usage.ts`, `apps/server/src/provider/Drivers/{claudeUsage,codexUsage}.ts`, `apps/server/src/usage/{usageProjectAttribution,UsageAnalyticsService}*`, `apps/server/src/ws.ts`, `apps/server/src/server.ts` | Synthetic unit tests for all 4 providers, worktree roll-up, missing/corrupt DB fallback, Antigravity Gemini vs. Claude split, and `vp run check`. |
| **S3 · `/usage` Projects, Sessions, Burning Now & Heatmap UI** | Add client query hook and `UsageAnalyticsSection` (`Project` & `Session` tables, project filter, `Burning now`, Antigravity Gemini vs. Claude/GPT card, 13-week Heatmap + Streaks), mounted cleanly in `UsagePage.tsx`.                                                                            | `apps/web/src/state/usageAnalytics.ts`, `apps/web/src/components/usage/UsageAnalyticsSection*`, `apps/web/src/components/usage/UsagePage.tsx`                                                                                                                                                                             | Unit tests on filter/streak/heatmap logic + `vp run check` + live `dev:web` walkthrough across 24h / 7d / 30d / 90d windows.                      |
| **S4 · Review, Fold to `custom` & Build**                      | Run [experience-review.md](templates/experience-review.md), independent fresh-context review (`clear-eyes`), fold cleanly onto `custom`, update [AGENTS.override.md](../../../AGENTS.override.md) & [plans/README.md](README.md), and run `./scripts/local-rebuild.sh --build-only`.               | `AGENTS.override.md`, `docs/custom/plans/README.md`                                                                                                                                                                                                                                                                       | Targeted `vp test run`, `vp run check`, signed `--build-only`, operator-approved `--install-built`.                                               |

---

## 5. Verification Plan

1. **Automated tests:** Run `vp test run` on all new `.test.ts` files plus `antigravityUsageLimits.test.ts`, `claudeUsage.test.ts`, `codexUsage.test.ts`, `ThreadDetailsUsage.logic.test.ts`, `UsageService.test.ts`, and `vp run check <modified-paths>`.
2. **Real-app review (`vp run dev:web` + Custom Frontend):** Verify `AGY · Gemini`, `AGY · Claude`, `Codex`, and `Claude` render together in right-hand Thread Details with real percentages, pace ticks, and reset timers; verify `/usage` Project attribution rolls up worktrees cleanly and Antigravity Gemini vs. Claude totals reconcile with the Model table.
3. **Fresh-context review:** Audit read-only SQLite handling, hidden-window polling pause, bounded memory, zero secret leaks, and minimal rebase diff.

## 6. Rollback & Maintenance

- **Rollback:** Zero SQLite migrations. Reverting or dropping the commits on `custom` cleanly restores upstream `ThreadDetailsUsage` and `UsagePage`.
- **Inventory update:** Register in Section 2 of [AGENTS.override.md](../../../AGENTS.override.md#2-active-customizations-inventory-review-on-every-rebase) and archive this plan on completion.
