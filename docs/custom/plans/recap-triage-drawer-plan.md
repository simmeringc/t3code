# Plan 3 · Recap Command Center (Cross-Thread Triage & Reply Highlights)

- **Status:** `Approved (Locked)` — 2026-12-15 _(designed jointly with [Plan 4 · Autopilot & Plan Progress Board](autopilot-plan-board-plan.md) to share one overlay shell and lineage/triage data layer without duplication)_
- **Locked options:** `3A` (Centered top-anchored overlay via `Hyper+I` + sidebar header attention badge), `3C` (Instant zero-latency plain-text excerpts on open + lazy `TextGeneration` highlights cached by `(threadId, latestTurnId)` + optional 30s quiet pre-warm toggle).
- **Owner:** Master (Neon) · Executor slices via `codex` / `gpt-6.3-astra` (`reasoningEffort: "high"`) in isolated worktrees off `custom`.
- **Target branch:** `custom` (feature worktree `custom/recap-command-center` off `custom`)
- **Base revision:** `6c3151b922` (`custom` on top of `upstream/main` `e783df705d`)
- **Reference inspiration:**
  - [Recap (`mrolafsson`)](https://herdr.dev/mods/mrolafsson/herdr-recap--app/) — centered 80%-width overlay, stage tabs by whose move it is, background cached recaps, git/PR context per card, one-key better title, inline reply.
  - [Inbox (`petekp`)](https://herdr.dev/mods/petekp/inbox--herdr/) — clear separation of **Asks** (decisions/questions waiting on you) vs. **Finds** (highlights/discoveries) + instant undo.
  - [Huntaway Inbox (`Hon-Lu`)](https://herdr.dev/mods/Hon-Lu/herdr-threads--herdr-huntaway--huntaway-inbox/) — quiet attention count pill.

---

## 1. Outcome & Problem

Coming back to 6–12 active threads across projects creates two frictions:

1. **Huge agent replies hide the actual takeaway.** Reading 200–400 lines per unread `Done` thread just to discover _what shipped, what passed, and whether you need to make a call_ wastes minutes of context-switching.
2. **Triage actions are fragmented.** Pending approvals, unanswered questions, unread completions, unsent drafts, queued follow-ups, and running work all require jumping into threads one by one.

Once shipped, the operator gets a single **`Hyper+I` Command Center Overlay** that:

- Groups every active thread cleanly by **whose move it is**: `Needs You` · `Unread Done` · `Drafts & Queued` · `Working` _(plus a clean tab slot reserved for **Plan 4 · `Autopilot / Plans`** so Plans 3 & 4 share one keyboard-driven shell!)_.
- Separates **Asks** (pending approvals, explicit questions, Stop Cards) from **Finds / Highlights** (cached 1-sentence headline + up to 3 crisp bullets via T3's existing `TextGeneration` service; short replies `< 240` chars excerpt directly with zero model calls).
- Lets you triage completely from the keyboard: reply inline (`r`), mark read (`u`), settle (`e`), snooze (`s`), regenerate weak title (`t`), undo last triage action (`z`), filter by typing (`/`), or open the full thread (`Enter`).

### Shared Boundary with Plan 4 (Zero Duplication)

Plans 3 and 4 are designed together around one shared shell and lineage store:

- **Plan 3 owns:** the `Hyper+I` overlay shell (`CommandCenterOverlay.tsx`), tab bar + keyboard navigation framework, `ThreadRecapService` (out-of-band `TextGeneration` summarization + `0600` JSON cache), shared triage/lineage selector (`useTriageWorkspaceSnapshot`), and the 4 thread-triage tabs (`Needs You`, `Unread Done`, `Drafts & Queued`, `Working`).
- **Plan 4 plugs into:** the **5th tab (`Autopilot / Plans`)** inside the exact same `Hyper+I` overlay (plus an optional compact right-panel summary block in Thread Details), reusing Plan 3's thread-jump, Stop-Card highlight, and live `delegate_task` lineage selectors without duplicating any overlay chrome or awareness code.

### Non-goals

- Never injects prompts into or mutates live agent conversations.
- No SQLite schema migrations to `~/.t3/userdata/statev2.sqlite` (recaps live in disposable `~/.t3/userdata/recap-cache-v1.json`, `0600`, max 300 entries).
- Never auto-approves tool permissions.

---

## 2. Existing T3 Code & Rebase Footprint

| Area                     | What T3 already has on `custom`                                                                                                                                    | Gap to close                                                                                                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Awareness & lineage**  | `projectThreadAwarenessV2` classifies `waiting_for_approval`, `waiting_for_input`, `completed`, `failed`, `working`, `snoozed`, and subagent wait bubbling.        | Build shared selector `useTriageWorkspaceSnapshot` combining awareness phases, parent→child lineage, composer drafts, queued runs, branch/PR badges, and wait ages (shared by Plans 3 & 4).                                    |
| **Summarization engine** | `apps/server/src/textGeneration/TextGeneration.ts` resolves the operator's fast/cheap configured model with automatic quota/availability fallback.                 | Add isolated `ThreadRecapService` distilling long replies (`> 240` chars) into `{ headline, highlights, askSummary, needsDecision }` cached by `(threadId, latestTurnId)` with concurrency cap 2 and instant excerpt fallback. |
| **Keyboard surfaces**    | Custom Hyper chords (`O, R, U, V, B, [, ]`) are wired across contracts, Settings → Keybindings, Command Palette, terminals, HTML previews, and Preview forwarding. | Claim unclaimed `Hyper+I` (`recap.toggle`) across all keyboard surfaces and add a quiet attention-count badge button to `SidebarThreadHeader.tsx`.                                                                             |

### Expected file footprint (rebase-minimal design)

- **New isolated files (zero upstream conflict risk):**
  - `packages/contracts/src/recap.ts` — Effect/Schema contracts (`ThreadRecapEntry`, `RecapGetBatchInput`, `RecapGetBatchResult`, `RecapRefreshInput`).
  - `apps/server/src/recap/ThreadRecapService.ts` (+ `.test.ts`) — Effect service (`Effect.fn("ThreadRecapService.getRecaps")`), zero-LLM short-reply excerpting, bounded LRU + `0600` JSON disk cache, `TextGeneration` structured JSON highlight extraction (max concurrency 2, 4,000-char bounded input, 15s timeout, excerpt fallback).
  - `apps/web/src/state/triageWorkspace.ts` (+ `.test.ts`) — **shared client store/selector for Plans 3 & 4** combining thread awareness phases, parent→child lineage trees, drafts, queued follow-ups, branch/PR metadata, and cached recaps.
  - `apps/web/src/components/recap/CommandCenterOverlay.tsx` — shared `Hyper+I` top-anchored centered overlay shell (80% width, max 1080px, tabbed header, search filter bar, keyboard legend, undo toast) hosting Plan 3 tabs and Plan 4's pluggable `Plans` tab.
  - `apps/web/src/components/recap/RecapTriageView.tsx`, `RecapTriageView.logic.ts`, `RecapTriageView.logic.test.ts` — cards for `Needs You` / `Unread Done` / `Drafts & Queued` / `Working`, Asks vs. Highlights layout, inline Reply composer, quick actions (`r/u/e/s/t/z/Enter`).
- **Touched upstream files (thin integration hooks only):**
  - `packages/contracts/src/index.ts`, `packages/contracts/src/rpc.ts`, `packages/contracts/src/keybindings.ts`, `packages/contracts/src/settings.ts`, `packages/shared/src/keybindings.ts` — export `recap`, register `recap.get` / `recap.refresh` RPCs, register `recap.toggle` (`cmd+ctrl+alt+shift+i`, `isMac`), and add `recapSidebarBadgeEnabled` (default `true`), `recapAiHighlightsEnabled` (default `true`), and `recapPrewarmEnabled` (default `false`) to `ClientSettingsSchema` (`Schema.withDecodingDefault`).
  - `apps/server/src/ws.ts`, `apps/server/src/server.ts` — mount `ThreadRecapService` layer and 2 thin WS handlers.
  - `apps/web/src/components/settings/SettingsPanels.tsx`, `apps/web/src/components/settings/settingsSearch.ts` — add first-class searchable rows with `SettingResetButton`s: `Recap button in sidebar header` in **Settings → General → Sidebar**, and `Recap reply highlights` + `Pre-warm unread recaps` in **Settings → Threads → Recap & plans** (right beside `Text generation`, reusing `textGenerationModelSelection`).
  - `apps/web/src/keybindings.ts`, `apps/web/src/components/settings/KeybindingsSettings.logic.ts`, `apps/web/src/components/AppSidebarLayout.tsx`, `apps/web/src/components/ReopenClosedViewShortcut.tsx`, `apps/web/src/components/ThreadTerminalDrawer.tsx`, `apps/web/src/components/files/BrowserDocumentFrame.tsx`, `apps/web/src/components/CommandPalette.tsx`, `apps/desktop/src/preview/Manager.ts` — wire `recap.toggle` across all keyboard surfaces and mount `<CommandCenterOverlay />`.
  - `apps/web/src/components/sidebar/SidebarThreadHeader.tsx` — add compact inbox count button beside the Boring sidebar toggle (gated by `recapSidebarBadgeEnabled`).

---

## 3. Frozen Contracts & UX Spec

- **Card anatomy (clean, high-signal, zero visual noise):**
  - **Top row:** Project chip + Thread title + wait age (`14m`) + branch / PR badge + model icon.
  - **Asks strip (only when `waiting_for_approval`, `waiting_for_input`, or `needsDecision`):** highlighted amber callout quoting the pending question, Stop Card reason, or approval summary.
  - **Highlights block (`Unread Done`):** 1 bold sentence `headline` (<= 110 chars) + up to 3 compact `highlights` bullets (<= 90 chars each). Immediately shows a clean plain-text excerpt while generating (`< 50ms` open time).
  - **Action footer:** `Reply (r)` · `Mark read (u)` · `Settle (e)` · `Snooze (s)` · `Better title (t)` · `Open (Enter)`, with inline undo banner (`Undo · z`) for 6s after settling/marking read.
- **Inline Reply (`r`):** Expands a compact input directly inside the selected card. `⌘+Enter` (or `Enter`) sends via T3's standard send RPC and advances selection to the next card.
- **First-class Settings integration (zero ad-hoc `localStorage` preferences):**
  - **Settings → General → Sidebar:** `Recap button in sidebar header` (`recapSidebarBadgeEnabled`, Switch, default `true`, searchable via `settingsSearch.ts` with `SettingResetButton`).
  - **Settings → Threads → Recap & plans:**
    - `Recap reply highlights` (`recapAiHighlightsEnabled`, Switch, default `true`) — summarizes long unread replies (`> 240` chars) via T3's existing **Text generation** model (`textGenerationModelSelection`); turning off uses instant zero-LLM plain-text excerpts only.
    - `Pre-warm unread recaps` (`recapPrewarmEnabled`, Switch, default `false`, disabled when highlights are off) — quietly pre-warms highlights 30s after a thread finishes while the window is visible (paused when hidden).
  - **Settings → Keybindings:** `recap.toggle` (`Hyper+I` on macOS, searchable and rebindable).
  - The overlay header links straight to **Settings → Threads → Recap & plans** (and reflects live `recapPrewarmEnabled` state) rather than storing separate local toggles.

---

## 4. Implementation Slices (Disjoint Ownership for `gpt-6.3-astra` High)

| Slice                                                                                           | Scope                                                                                                                                                                                                                                                                                                                                         | Owned paths                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Binary exit gate                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **S1 · Recap Contracts & `ThreadRecapService` Backend**                                         | Implement `packages/contracts/src/recap.ts`, `ThreadRecapService.ts` (short-reply zero-LLM excerpting, structured `TextGeneration` JSON highlights, `(threadId, turnId)` bounded LRU + `0600` JSON cache, concurrency 2, fallback), and WS RPCs `recap.get` / `recap.refresh`.                                                                | `packages/contracts/src/recap.ts`, `packages/contracts/src/index.ts`, `packages/contracts/src/rpc.ts`, `apps/server/src/recap/ThreadRecapService*`, `apps/server/src/ws.ts`, `apps/server/src/server.ts`                                                                                                                                                                                                                                                                                            | Unit tests pass for short-reply path, generation + cache hit, turnId invalidation, failure fallback, `0600` permissions + `vp run check` green.                  |
| **S2 · Shared `triageWorkspace` Store + `CommandCenterOverlay` + `RecapTriageView` + Settings** | Build shared `triageWorkspace.ts` (consumed by Plans 3 & 4), `CommandCenterOverlay.tsx` shell (with clean pluggable tab interface for Plan 4), `RecapTriageView*` (4 tabs, Asks vs. Highlights, inline Reply, undo, type-to-filter, keyboard navigation), and first-class `ClientSettingsSchema` + Settings UI + `settingsSearch.ts` entries. | `packages/contracts/src/settings.ts`, `apps/web/src/state/triageWorkspace*`, `apps/web/src/components/recap/{CommandCenterOverlay,RecapTriageView}*`, `apps/web/src/components/AppSidebarLayout.tsx`, `apps/web/src/components/settings/{SettingsPanels,settingsSearch}.*`                                                                                                                                                                                                                          | Unit tests on grouping, filtering, undo, settings defaults/search, and keyboard transitions + `vp run check` green + live `dev:web` test on real unread threads. |
| **S3 · `Hyper+I` Keybinding Across All Surfaces + Sidebar Badge**                               | Register `recap.toggle` (`Hyper+I` on macOS) across contracts, defaults, Settings → Keybindings, Command Palette, terminals, HTML previews, embedded Preview forwarding + host focus restore, and add compact attention-count button in `SidebarThreadHeader.tsx`.                                                                            | `packages/contracts/src/keybindings.ts`, `packages/shared/src/keybindings.ts`, `apps/web/src/keybindings.ts`, `apps/web/src/components/settings/KeybindingsSettings.logic.ts`, `apps/web/src/components/sidebar/SidebarThreadHeader.tsx`, `apps/web/src/components/ReopenClosedViewShortcut.tsx`, `apps/web/src/components/ThreadTerminalDrawer.tsx`, `apps/web/src/components/files/BrowserDocumentFrame.tsx`, `apps/web/src/components/CommandPalette.tsx`, `apps/desktop/src/preview/Manager.ts` | `vp test run` on all keybinding test suites + `vp run check` green + live shortcut test from chat, terminal, and Preview.                                        |
| **S4 · Review, Fold to `custom` & Build**                                                       | Fresh-context Neon review (`clear-eyes`), fold atomic commits onto `custom`, update `AGENTS.override.md` & `docs/custom/plans/README.md`, run `./scripts/local-rebuild.sh --build-only`.                                                                                                                                                      | `AGENTS.override.md`, `docs/custom/plans/README.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Targeted `vp test run`, `vp run check`, `codesign --verify --deep --strict`, operator-approved `--install-built`.                                                |

---

## 5. Rollback & Maintenance

- **Rollback:** Zero SQLite migrations; reverting/dropping commits restores upstream cleanly (`recap-cache-v1.json` is disposable).
- **Upstream retirement condition:** Drop if upstream ships a native cross-thread Recap / AI-highlighted triage inbox.
