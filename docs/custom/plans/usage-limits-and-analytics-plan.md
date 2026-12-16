# Always-Visible Usage Limits Strip & Enhanced Agent Usage Analytics Plan

- **Status:** `Draft` (ready for operator review)
- **Owner:** Master (Neon)
- **Target branch:** `custom` (implement in isolated worktree `custom/usage-limits-and-analytics` off `custom`)
- **Base revision:** `0155ba08fb` (`custom` on top of `upstream/main` `e783df705d`)
- **Reference inspiration:**
  - [Agent Usage (`stefanoginella`)](https://herdr.dev/mods/stefanoginella/herdr-powertools--packages--agent-usage/) — sidebar urgent limits, pace/exhaustion forecast, per-project & per-session breakdown, **Burning now**, daily calendar.
  - [Insights (`GaganSD`)](https://herdr.dev/mods/GaganSD/coding-agent-toolkit--herdr-insights/) — multi-provider lifetime/window metrics (peak day, streaks, cache-hit rate) and multi-week heatmap.
  - [Usage limits (`nozikov`)](https://herdr.dev/mods/nozikov/herdr-usage-limits/) — compact always-visible bars with pace tick, green/amber/red thresholds, reset countdown when tight, and full hover popover.
  - [Over9k Usage (`herunan`)](https://herdr.dev/mods/herunan/herdr-over9k--over9k-usage/) — single-glance multi-provider 5h/weekly strip.

---

## 1. Outcome & Problem

T3 already fetches provider rate limits (including Antigravity's `agy usage --json`) and scans local transcripts for `/usage`, but two practical gaps remain:

1. **Quota pressure is invisible while working.** Limits live behind `/usage` or the `/limits` composer command. Without an always-visible fuel gauge in the sidebar footer, you only notice you are ahead of pace—or burning through Antigravity's separate **Claude & GPT** pool vs. **Gemini** pool—after hitting a limit.
2. **Usage analytics stop at global model and day/hour totals.** `/usage` cannot answer _which project_ or _which session_ is burning tokens right now, does not separate Antigravity's **Gemini** vs. **Claude/GPT** spend clearly at a glance, and lacks multi-week activity/streak visibility.

Once shipped, the operator gets:

- A quiet, collapsible **Usage Limits Strip** docked in the sidebar footer showing live quota bars, even-pace ticks, reset countdowns, projected dry-time / "all will last" status, and explicit separate rows for **Antigravity · Gemini** and **Antigravity · Claude/GPT** alongside **Codex** and **Claude**.
- An upgraded **Usage Analytics backend & `/usage` views** adding **Per-Project breakdown** (with worktrees rolled up cleanly to their parent T3 project), **Burning Now** active indicators, **Top Sessions** linked to T3 threads, **Antigravity Gemini vs. Claude/GPT** split metrics, and a **multi-week Activity Heatmap + Streak/Peak summary**.

### Non-goals

- No SQLite schema migrations to `~/.t3/userdata/statev2.sqlite` (analytics caches stay in disposable JSON cache files or in-memory bounded rings).
- No changes to upstream `USAGE_CONTRACT_VERSION` or breaking edits to `UsageBucket` / `usageMerge.ts`.
- No external cloud sync, no new network calls beyond T3's existing provider quota probes, and no regeneration of `apps/web/src/i18n/translations/*.json`.
- No custom Claude statusline hooks or third-party CLI installs; read only local files T3 and installed CLIs already write.

---

## 2. Existing T3 Code & Verified Local Data Audit

### What T3 already has vs. gaps to close

| Area                                                         | What T3 already has on `custom`                                                                                                                                                                                                                                                                     | Gap to close                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Antigravity quota limits**                                 | `apps/server/src/provider/antigravityUsageLimits.ts` runs `agy usage --json` and parses **both** `gemini-5h` / `gemini-weekly` AND `3p-5h` / `3p-weekly` (`Claude and GPT` — verified live on `agy 1.5.31`: returns Gemini Models + Claude and GPT models: `Claude Opus 5.5`, `Claude Sonnet 5.5`). | No always-visible sidebar surface; naive "1 row per provider" strips hide `3p-*` behind `gemini-*`. Must surface Gemini and Claude/GPT as **distinct pool rows** with clear labels and untouched-window handling (`3p-5h` at 100% with no `reset_time`).                                                                                                                                                                                                                                                                                                                                    |
| **Claude & Codex quota limits**                              | `claudeUsageLimits.ts`, `codexUsageLimits.ts`, `ProviderRegistry.refreshUsageLimits()` (deduplicated automatic vs. fresh probes), and shared pace math (`paceOf`, `paceRemainingPercent`, `remainingPercent`, `formatResetsIn`) in `packages/shared/src/usageLimits.ts`.                            | No lightweight ambient poller feeding the sidebar when `/usage` is closed (must pause when window is hidden via `useDocumentVisible` and adapt cadence when agents are working).                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Transcript & token scanning**                              | `UsageService.ts` + `antigravityUsageReader.ts` (protobuf reader covering Gemini + Claude models in Antigravity), `claudeUsage.ts`, `codexUsage.ts`, `grokTranscriptUsage.ts`, LiteLLM pricing + overrides.                                                                                         | `UsageRecord` and `UsageBucket` drop `cwd` / workspace attribution entirely. `/usage` only breaks down by **Model** and **Day / Hour**.                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Per-project attribution (verified read-only on this Mac)** | Not wired yet.                                                                                                                                                                                                                                                                                      | **All 4 local providers expose project paths natively:** (1) **Claude** `~/.claude/projects/*/*.jsonl` carries `cwd` on every line; (2) **Codex** `~/.codex/sessions/*/*/*/*.jsonl` carries `payload.cwd` in `session_meta`; (3) **Antigravity** `antigravity-acp/conversation_summaries.db` (and `~/.gemini/antigravity-cli/conversation_summaries.db`) has `conversation_summaries(conversation_id, workspace_uris, title, parent_conversation_id)` — **477 / 484 conversations (98.6%) populated**; (4) **Grok** `~/.grok/sessions/*.sqlite` has `session_docs(session_id, cwd, title)`. |
| **Web UI (`UsagePage.tsx`, `SidebarChrome.tsx`)**            | `/usage` renders Cost/Tokens/Limits tabs, provider totals, daily/hourly stacked chart, token/cost share bars, and Model / Time tables. `SidebarChromeFooter` hosts utility buttons + update/pressure pills.                                                                                         | No sidebar footer limits strip, no **Projects** or **Sessions** tabs, no **Burning Now** live badge, no project filter, no Antigravity Gemini vs. Claude/GPT split card, no activity heatmap / streak strip.                                                                                                                                                                                                                                                                                                                                                                                |

### Expected file footprint (rebase-minimal design)

To keep future upstream rebases painless, 90%+ of new logic lives in isolated new files while upstream files receive only thin hook-ups:

- **New isolated files (zero upstream conflict risk):**
  - `packages/contracts/src/usageAnalytics.ts` — Effect/Schema contracts for `UsageAnalyticsInput`, `UsageAnalyticsSummary` (projects, sessions, provider family splits, daily heatmap/streaks).
  - `apps/server/src/usage/usageProjectAttribution.ts` (+ `.test.ts`) — read-only mtime-cached lookup maps for Antigravity `conversation_summaries.db` (`workspace_uris`) and Grok `session_docs` (`cwd`), plus `cwd` extraction for Claude/Codex and worktree → canonical T3 Project path normalization.
  - `apps/server/src/usage/UsageAnalyticsService.ts` (+ `.test.ts`) — Effect service (`Effect.fn("UsageAnalyticsService.getSummary")`) aggregating per-project, per-session, Antigravity family-split (Gemini vs. Claude/GPT), and calendar-day totals cleanly from the existing usage scan/cache pipeline without mutating `UsageBucket`.
  - `apps/web/src/components/sidebar/SidebarUsageLimitsStrip.tsx`, `SidebarUsageLimitsStrip.logic.ts`, `SidebarUsageLimitsStrip.logic.test.ts` — compact footer fuel-gauge strip + hover popover + exhaustion forecast logic.
  - `apps/web/src/components/usage/useAmbientUsageLimitsPolling.ts` (+ `.test.ts`) — hidden-window-aware poller (5 min idle, 2 min while any thread is working; pauses immediately when hidden).
  - `apps/web/src/components/usage/UsageAnalyticsSection.tsx`, `UsageAnalyticsSection.logic.ts`, `UsageAnalyticsSection.logic.test.ts` — Projects breakdown + interactive filter, Burning Now badges, Antigravity Gemini vs. Claude/GPT breakdown card, Top Sessions list (with thread navigation), and multi-week Activity Heatmap + Streak/Peak strip.
- **Touched upstream files (thin integration hooks only):**
  - `packages/contracts/src/index.ts`, `packages/contracts/src/rpc.ts`, `packages/contracts/src/settings.ts` — export analytics schema, register `usage.getAnalytics` RPC method, add `sidebarUsageLimitsStripEnabled` device preference (default `true`).
  - `packages/provider-core/src/server/usage.ts` — optional `readonly cwd?: string` on `UsageRecord` (backward-compatible).
  - `apps/server/src/provider/Drivers/claudeUsage.ts`, `codexUsage.ts` — attach `cwd` from existing parsed JSONL fields (3–5 lines each).
  - `apps/server/src/usage/UsageService.ts` / `apps/server/src/ws.ts` / `apps/server/src/server.ts` — expose cached session/record hook + thin `usage.getAnalytics` RPC handler.
  - `apps/web/src/components/sidebar/SidebarChrome.tsx` — mount `<SidebarUsageLimitsStrip />` above `<SidebarUtilityMenu />` in `SidebarChromeFooter` (1–2 lines).
  - `apps/web/src/components/usage/UsagePage.tsx` — add `Projects` & `Sessions` breakdown options + mount `<UsageAnalyticsSection />` (minimal lines).
  - `apps/web/src/components/CommandPalette.tsx` & `apps/web/src/components/settings/AppearanceSettingsPanel.tsx` (or `SidebarNavigationSettings.tsx`) — toggle visibility of the sidebar limits strip.

- **Upstream retirement condition:** Drop the sidebar strip commit if upstream ships a native persistent sidebar/footer usage limits bar; drop the analytics commit if upstream adds per-project/session attribution and heatmap views to `UsageService` and `UsagePage`.

---

## 3. Design & Contracts

### Part A — Always-Visible Sidebar Usage Limits Strip

- **Placement:** Inside `SidebarChromeFooter` ([SidebarChrome.tsx](../../../apps/web/src/components/sidebar/SidebarChrome.tsx#L334-L351)), directly above the utility icon row (`Settings` / `PRs` / `Issues` / `Usage`). Respects sidebar collapse/narrow widths gracefully.
- **Rows displayed (1 compact line per independent quota pool, sorted by urgency):**
  - **Antigravity · Gemini** (tightest of `gemini-5h` / `gemini-weekly`)
  - **Antigravity · Claude** (tightest of `3p-5h` / `3p-weekly`, clearly labelled so Claude-via-Antigravity is never hidden behind Gemini)
  - **Codex** (tightest of `primary` / `secondary`)
  - **Claude** (direct Claude Code subscription, when enabled/authenticated — tightest of 5h / weekly / model-specific)
  - Any other authenticated provider that reports `usageLimits.windows` (e.g., Cursor / OpenCode Go).
- **Visual design (native T3 tokens, zero continuous GPU repaints):**
  - Each row shows: provider icon + short pool label (e.g. `AGY · Gemini`, `AGY · Claude`, `Codex`, `Claude`), thin progress bar with **even-pace tick** (reusing `usePaceMark` / `paceRemainingPercent` from [UsageLimits.tsx](../../../apps/web/src/components/usage/UsageLimits.tsx)), percentage (honoring `usageLimitsShowUsed` — `% left` vs. `% used`), and reset countdown (`3h 48m`, `2d 21h`) shown inline once usage crosses amber (`>= 70%` used) or pace is `ahead`.
  - Threshold tinting using semantic tokens: calm/default (`< 70%` used and not ahead of pace), amber/warning (`70–89%` used or ahead of pace), red/destructive (`>= 90%` used or exhausted at `100%`).
  - **Footer micro-line:** shows the tightest forecast (e.g., `AGY · Gemini tightest · resets 3d 21h`, or `All pools on pace` when comfortable) + subtle manual Refresh icon button.
- **Hover / click popover:**
  - Hovering (or clicking a small expand chevron) opens a native `Popover` listing **every window** of every active pool (both `5h` and `Weekly` for Antigravity Gemini, Antigravity Claude/GPT, Codex, Claude), exact reset timestamps, pace status (`Ahead` / `On pace` / `Under pace`), last checked age, and quick buttons: **Refresh** and **Open Usage (`/usage`)**.
  - Clicking the strip body navigates straight to `/usage` (switching to the `Limits` or last-used tab).
- **Ambient polling (`useAmbientUsageLimitsPolling.ts`):**
  - Triggers `refreshUsageLimits` (automatic non-forced refresh so server-side deduplication & freshness TTL apply) every **5 minutes** when idle, **2 minutes** while any thread is actively working, and **pauses completely** when `useDocumentVisible()` is `false` or when the strip is disabled.
  - Never fabricates `0%` on probe failure; displays last-good reading with subtle stale timestamp or `Unavailable` badge.

### Part B — Enhanced Agent Usage Analytics Backend & `/usage` Views

- **Per-project attribution (`usageProjectAttribution.ts`):**
  - Extracts raw working directory per record/session:
    - **Claude:** `cwd` from JSONL lines (already present on 100% of lines).
    - **Codex:** `payload.cwd` from `session_meta` line (first lines of rollout JSONL).
    - **Antigravity:** `workspace_uris` from read-only `conversation_summaries.db` (both T3's `antigravity-acp` profile and `~/.gemini/antigravity-cli`), decoding `file://` URIs and inheriting parent `workspace_uris` for subagent conversations via `parent_conversation_id` when child URI is blank.
    - **Grok:** `cwd` from read-only `~/.grok/sessions/*.sqlite` (`session_docs`).
  - **Worktree roll-up:** Normalizes git worktrees (`.t3/worktrees/<project>/...`, sibling worktrees sharing the same `.git` common dir, or paths nested inside a registered T3 Project root) back to the canonical **T3 Project** (`projectId` + display name). Paths outside registered projects roll up by repo root / directory basename; records with no discoverable path roll into an explicit **`Unattributed`** row (never guessed).
  - **Read-only & fast:** Opens provider SQLite DBs strictly read-only (`?mode=ro` / `readOnly: true`), caches lookup maps by file `mtimeMs + size`, and bounds memory.
- **Antigravity Gemini vs. Claude/GPT breakdown:**
  - Classifies Antigravity records by model family (`gemini-*` → `Antigravity · Gemini`; `claude-*` / `gpt-*` → `Antigravity · Claude & GPT`; other → `Antigravity · Other`) so `/usage` shows exact token counts, cache-hit rate, and estimated API-equivalent cost spent on **Claude inside Antigravity** vs. **Gemini inside Antigravity**, alongside direct Claude Code spend.
- **New `/usage` analytics surfaces (`UsageAnalyticsSection.tsx`):**
  1. **Breakdown toggle extended:** `Model` | `Project` | `Session` | `Day / Hour`.
     - **Project table:** ranked by Cost or Tokens (matching the page's active metric toggle), showing project name, **Burning now** live cyan dot for projects with active working threads (or spend in the last 10 min), provider mix bar, Antigravity Claude vs. Gemini chip when relevant, sessions count, cache-hit %, cost, share %, and tokens. Clicking a project row filters the page's project/model/session detail (with a dismissible filter chip + `Esc` to clear).
     - **Session table:** top 25 sessions in the selected window showing thread title (from T3 thread store or Antigravity `conversation_summaries.title` / Grok `session_docs.title`), project, provider + model, cache-hit %, cost, tokens, and one-click jump to the thread if it exists in T3.
  2. **Antigravity Pool Split card:** compact side-by-side summary on `/usage` comparing **Antigravity · Gemini** vs. **Antigravity · Claude/GPT** (quota remaining + tokens + estimated cost in the active window).
  3. **Activity & Streaks section (inspired by `Insights` & `Agent Usage`):**
     - Compact 4-stat strip: **Peak day**, **Current streak**, **Longest streak**, **Cache-hit rate**.
     - **Multi-week Activity Heatmap** (13-week / 90-day compact calendar grid using theme tokens, clickable day cells showing that day's top project, top model, tokens, and cost).

### Surface checklist

- **Entry points:** Sidebar footer strip + hover popover (`Applies`), `/usage` page (`Applies`), Settings toggle (`Applies`), Command Palette toggle (`Applies`), custom keybinding (`N/A` — `/usage` already has `usage.open`, and strip toggle fits Command Palette/Settings cleanly without consuming another Hyper chord).
- **Clients:** macOS desktop & local web (`Applies`), remote/Tailscale web (`Applies` — `usage.getAnalytics` runs over the standard environment WS RPC), mobile (`N/A` for local-only `custom` branch — degrades cleanly since `UsageSummary` is unchanged).
- **Providers:** Antigravity (Gemini + Claude/GPT pools & protobuf logs), Claude Code, Codex, Grok (`Applies`); Cursor / OpenCode / Pi / Muse (`Applies` cleanly via existing `usageLimits` + `Unattributed` fallback if no `cwd` reader is added).
- **Performance:** Ambient poller pauses when `useDocumentVisible() === false`; lookup maps cached by `mtimeMs + size`; zero continuous CSS animations; bounded session list (top 25).
- **Reverse states:** Strip can be hidden via Settings or Command Palette (cancelling its poller immediately); project filter clears via chip click or `Esc`; hover popover dismisses on blur/`Esc`.

---

## 4. Implementation Slices

| Slice                                                          | Scope                                                                                                                                                                                                                                                                                                                                       | Owned paths                                                                                                                                                                                                                                                                                                                          | Verification                                                                                                                                                    |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **S1 · Sidebar Limits Strip + Ambient Poller**                 | Build `SidebarUsageLimitsStrip` (with explicit Antigravity Gemini & Claude/GPT pool rows, pace ticks, thresholds, forecast footer, full hover popover), `useAmbientUsageLimitsPolling`, Settings + Command Palette toggle, and 1-line mount in `SidebarChromeFooter`.                                                                       | `packages/contracts/src/settings.ts`, `apps/web/src/components/sidebar/SidebarUsageLimitsStrip*`, `apps/web/src/components/usage/useAmbientUsageLimitsPolling*`, `apps/web/src/components/sidebar/SidebarChrome.tsx`, `apps/web/src/components/CommandPalette.tsx`, `apps/web/src/components/settings/SidebarNavigationSettings.tsx` | `vp test run` on strip & poller unit tests + `vp run check` + live `dev:web` visual check in light/dark & Boring/default sidebar.                               |
| **S2 · Project Attribution & Analytics Backend**               | Add `usageAnalytics.ts` contracts, optional `cwd` on `UsageRecord` (`claudeUsage`, `codexUsage`), read-only `usageProjectAttribution.ts` (Antigravity `conversation_summaries.db`, Grok `session_docs`, worktree → T3 Project roll-up), and `UsageAnalyticsService` + `usage.getAnalytics` WS RPC.                                          | `packages/contracts/src/usageAnalytics.ts`, `packages/contracts/src/rpc.ts`, `packages/provider-core/src/server/usage.ts`, `apps/server/src/provider/Drivers/{claudeUsage,codexUsage}.ts`, `apps/server/src/usage/{usageProjectAttribution,UsageAnalyticsService}*`, `apps/server/src/ws.ts`, `apps/server/src/server.ts`            | Synthetic unit tests covering all 4 providers, worktree roll-up, missing/corrupt DB graceful fallback, Antigravity Gemini vs. Claude split, and `vp run check`. |
| **S3 · `/usage` Projects, Sessions, Burning Now & Heatmap UI** | Wire client RPC query hook and build `UsageAnalyticsSection` (`Project` & `Session` breakdowns, project click-filter, `Burning now` live state, Antigravity Gemini vs. Claude/GPT card, Activity Heatmap + Streak/Peak metrics), mounted cleanly in `UsagePage.tsx`.                                                                        | `apps/web/src/state/usageAnalytics.ts`, `apps/web/src/components/usage/UsageAnalyticsSection*`, `apps/web/src/components/usage/UsagePage.tsx`                                                                                                                                                                                        | Unit tests on aggregation/filter logic + `vp run check` + live `dev:web` walkthrough across 24h / 7d / 30d / 90d windows.                                       |
| **S4 · Review, Fold to `custom` & Build**                      | Run [experience-review.md](templates/experience-review.md), run a fresh-context independent review (`clear-eyes`), fold cleanly onto `custom` (1–2 atomic commits: S1 strip + S2/S3 analytics), update [AGENTS.override.md](../../../AGENTS.override.md) & [plans/README.md](README.md), and run `./scripts/local-rebuild.sh --build-only`. | `AGENTS.override.md`, `docs/custom/plans/README.md`                                                                                                                                                                                                                                                                                  | Targeted `vp test run`, `vp run check`, `codesign --verify --deep --strict` via `--build-only`, operator-approved `--install-built` swap.                       |

---

## 5. Verification Plan

1. **Automated tests:**
   - `vp test run` on all new `.test.ts` files (`SidebarUsageLimitsStrip.logic.test.ts`, `useAmbientUsageLimitsPolling.test.ts`, `usageProjectAttribution.test.ts`, `UsageAnalyticsService.test.ts`, `UsageAnalyticsSection.logic.test.ts`) plus touched existing tests (`antigravityUsageLimits.test.ts`, `claudeUsage.test.ts`, `codexUsage.test.ts`, `UsageService.test.ts`).
   - `vp run check <all-modified-paths>` (format, oxlint, Effect rules, typecheck).
2. **Real-app review (`vp run dev:web` + Custom Frontend):**
   - Verify Antigravity shows **both** `AGY · Gemini` and `AGY · Claude` rows live with real percentages and reset timers.
   - Verify light & dark themes, narrow sidebar width, Boring sidebar vs. default sidebar, and hidden-window polling pause.
   - Verify `/usage` **Project** breakdown accurately rolls up `t3code` (including worktrees) and other active repos, **Burning now** lights up while a thread runs, and **Antigravity Gemini vs. Claude** totals reconcile with the Model table.
3. **Fresh-context review:** Independent review checking for SQLite lock hazards (strictly read-only), secret leakage, event-loop stalls on large transcript folders, and minimal upstream diff.
4. **Build & swap:** `./scripts/local-rebuild.sh --build-only`, then operator-approved `⌘Q` + `./scripts/local-rebuild.sh --install-built`.

---

## 6. Rollback & Maintenance

- **Rollback:** Zero SQLite schema migrations. Dropping or reverting the 1–2 commits on `custom` cleanly restores upstream behavior; any local cache file written under T3's state dir is purely disposable.
- **Inventory update:** Upon completion, register both entries (or one unified entry) in Section 2 of [AGENTS.override.md](../../../AGENTS.override.md#2-active-customizations-inventory-review-on-every-rebase) and archive this plan under [docs/custom/plans/archive/](archive/README.md).

---

## 7. Open Decisions Before Coding (Confirm or Override)

1. **Sidebar strip default rows:** Show **up to 4 compact rows** by default (`AGY · Gemini`, `AGY · Claude`, `Codex`, `Claude` — only for enabled/authenticated providers with limits) with a collapse-to-1-summary-line toggle, or start collapsed to a single summary pill (`Tightest: AGY Gemini 38%`) that expands on hover/click? _(Recommended: compact 2–4 rows visible by default with a 1-click collapse toggle, matching `Agent Usage`.)_
2. **Default % display:** Respect T3's existing `usageLimitsShowUsed` setting (`% left` by default, or `% used` if toggled in Settings) so the sidebar strip and `/usage` never disagree? _(Recommended: yes, share the same setting.)_
3. **Execution cadence:** Ship **S1 (Sidebar Limits Strip)** first so you can test it live immediately, then **S2 + S3 (Project/Session/Heatmap Analytics backend + UI)** right after, or build all three slices together before the first rebuild? _(Recommended: build S1 → verify live via `dev:web` → build S2+S3 → single `--build-only` swap at the end so you only restart `T3` once.)_
