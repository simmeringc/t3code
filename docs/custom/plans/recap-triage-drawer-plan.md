# Plan 3 · Recap Drawer (Cross-Thread Triage & Reply Highlights)

- **Status:** `Draft` (ready for operator lock-in)
- **Owner:** Master (Neon)
- **Target branch:** `custom` (implement in isolated worktree `custom/recap-triage-drawer` off `custom`)
- **Base revision:** `541e9acd21` (`custom` on top of `upstream/main` `e783df705d`)
- **Reference inspiration:**
  - [Recap (`mrolafsson`)](https://herdr.dev/mods/mrolafsson/herdr-recap--app/) — grouped by whose move it is, background one-line recaps, pending question + inline reply box, type-to-filter, jump on Enter.
  - [Inbox (`petekp`)](https://herdr.dev/mods/petekp/inbox--herdr/) — waiting-on-you items with direct inline answers sent back to the agent.
  - [Huntaway Inbox (`Hon-Lu`)](https://herdr.dev/mods/Hon-Lu/herdr-threads--herdr-huntaway--huntaway-inbox/) — quiet attention badge showing blocked/finished count.

---

## 1. Outcome & Problem

When running multiple coding agents across projects, returning after 20–60 minutes creates two compounding frictions:

1. **Large replies bury the takeaway.** Agents frequently finish with 200–400 line summaries, tables, and logs. Opening each unread `Done` thread one by one just to figure out _what changed and whether a decision is needed_ takes minutes of context-switching.
2. **Triage actions are scattered.** Pending approvals, unanswered questions, unread completions, unsent drafts, and queued follow-ups all require clicking into individual threads to inspect and respond.

Once shipped, the operator gets:

- A single **Recap Drawer** opened with **`Hyper+I`** (`⌃⌥⇧⌘I`, unclaimed on macOS) or a quiet attention count pill in the sidebar header.
- Threads grouped cleanly by **whose move it is**:
  1. **Needs You** — pending approvals and questions, displaying the exact prompt/action inline.
  2. **Unread Done** — finished unread threads paired with a **cached 1–2 sentence TL;DR headline + up to 3 tight highlight bullets** distilled from long replies (short replies `< 240` chars excerpt directly with zero model calls).
  3. **Drafts & Queued** — threads where you left an unsent composer draft or queued follow-ups.
  4. **Working** — quick live pulse of active threads.
- **Inline triage without losing place:** Reply straight from the card, mark read (`u`), settle (`e`), snooze (`s`), or hit `Enter` to open the full thread — plus instant type-to-filter across titles, highlights, projects, and branches.

### Non-goals

- No modifications to live agent conversations (recap generation is strictly out-of-band via T3's `TextGeneration` service — never injects prompts into threads).
- No SQLite schema migrations to `~/.t3/userdata/statev2.sqlite` (recaps cache in a bounded JSON file under `~/.t3/userdata/recap-cache-v1.json` keyed by `(threadId, latestTurnId)`).
- No separate per-thread to-do/checklist board (explicitly separated; see parked **Autopilot / Plan Progress Board** idea in [plans/README.md](README.md)).
- No auto-approval of tool permissions (approvals stay explicit human actions).

---

## 2. Existing T3 Code & Rebase Footprint

### What T3 already has vs. gaps to close

| Area                               | What T3 already has on `custom`                                                                                                                                                                                                                                            | Gap to close                                                                                                                                                                                                                                                      |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Thread awareness state**         | `projectThreadAwarenessV2` (shared with `Sidebar.logic.ts` and our custom `PushoverAwarenessNotifier.ts`) already classifies `waiting_for_approval`, `waiting_for_input`, `completed` (unread Done), `failed`, `working`, and `snoozed`, including subagent wait bubbling. | No aggregated cross-thread triage view combining awareness phases, drafts/queued messages, and reply excerpts/highlights.                                                                                                                                         |
| **Background summarization model** | `apps/server/src/textGeneration/TextGeneration.ts` already resolves the operator's fast/cheap configured text-generation model with automatic fallback when a provider is disabled or quota-exhausted.                                                                     | Add a small `generateThreadRecap` prompt/helper (or call the existing text-generation runner from an isolated `ThreadRecapService`) that distills long assistant replies into `{ headline, highlights, needsDecision }` and caches by `(threadId, latestTurnId)`. |
| **Thread actions & messaging**     | Client RPCs already exist to send a message to a thread, mark read/unread (`thread.toggleRead`), settle, snooze, and answer pending user input / approvals.                                                                                                                | Expose inline Reply, Mark Read, Settle, Snooze, and Open Thread actions directly inside each Recap card.                                                                                                                                                          |
| **Keybindings & surfaces**         | Custom Hyper chord plumbing (`Hyper+O/R/U/V/B/[/]`) is established across contracts, Settings → Keybindings, Command Palette, focused terminals, HTML previews, and embedded Preview forwarding.                                                                           | Claim `Hyper+I` (`recap.toggle`) across all keyboard surfaces and add a compact attention-count button in `SidebarThreadHeader.tsx`.                                                                                                                              |

### Expected file footprint (rebase-minimal design)

- **New isolated files (zero upstream conflict risk):**
  - `packages/contracts/src/recap.ts` — Effect/Schema contracts for `ThreadRecapEntry` (`threadId`, `turnId`, `headline`, `highlights`, `needsDecision`, `source: "excerpt" | "generated"`, `generatedAt`) and `RecapGetBatchInput/Result`.
  - `apps/server/src/recap/ThreadRecapService.ts` (+ `.test.ts`) — Effect service (`Effect.fn("ThreadRecapService.getRecaps")`) with bounded LRU + debounced JSON cache (`~/.t3/userdata/recap-cache-v1.json`, max 300 entries), zero-LLM direct excerpting for short replies (`< 240` chars), and serialized background `TextGeneration` calls (max concurrency 2, strict input truncation to last ~4,000 chars of the turn, 15s timeout, graceful fallback to clean excerpt on failure).
  - `apps/web/src/components/recap/RecapDrawer.tsx`, `RecapDrawer.logic.ts`, `RecapDrawer.logic.test.ts` — modal/slide-over triage UI with tabs (`Needs You`, `Unread Done`, `Drafts & Queued`, `Working`), type-to-filter, keyboard navigation (`↑`/`↓`, `Enter`, `r`, `u`, `e`, `Esc`), inline reply box, and card actions.
  - `apps/web/src/state/recap.ts` — lightweight client store/hook fetching cached recaps for visible unread/waiting threads on drawer open (and optionally pre-warming on unread completion).
- **Touched upstream files (thin integration hooks only):**
  - `packages/contracts/src/index.ts`, `packages/contracts/src/rpc.ts`, `packages/contracts/src/keybindings.ts`, `packages/shared/src/keybindings.ts` — export recap contract, register `recap.get` / `recap.refresh` RPCs, register `recap.toggle` (`cmd+ctrl+alt+shift+i`, `isMac`).
  - `apps/server/src/ws.ts`, `apps/server/src/server.ts` — mount `ThreadRecapService` layer and 2 thin WS handlers.
  - `apps/web/src/components/settings/KeybindingsSettings.logic.ts`, `apps/web/src/keybindings.ts`, `apps/web/src/components/AppSidebarLayout.tsx`, `apps/web/src/components/ReopenClosedViewShortcut.tsx`, `apps/web/src/components/ThreadTerminalDrawer.tsx`, `apps/web/src/components/files/BrowserDocumentFrame.tsx`, `apps/web/src/components/CommandPalette.tsx`, `apps/desktop/src/preview/Manager.ts` — wire `recap.toggle` across all keyboard surfaces and mount `<RecapDrawer />`.
  - `apps/web/src/components/sidebar/SidebarThreadHeader.tsx` — add compact Recap inbox button with unread/waiting count badge beside the Boring sidebar toggle.

- **Upstream retirement condition:** Drop if upstream ships a built-in cross-thread Recap / AI-summarized Triage Inbox drawer.

---

## 3. Design & Contracts

### Recap generation rules (fast, cheap, trustworthy)

1. **Zero LLM waste on short turns:** If the latest assistant reply (stripped of code fences) is `<= 240` characters, display it directly (`source: "excerpt"`) without calling any model.
2. **Bounded, accurate highlights for long turns:** Pass the thread title, user's last prompt (truncated to 500 chars), and the assistant's final reply (head + tail up to 4,000 chars) to `TextGeneration` asking strictly for JSON:
   - `headline`: 1 crisp sentence (max 110 chars) stating the concrete outcome or ask.
   - `highlights`: 0–3 short bullets (max 90 chars each) covering key changes, checks/results, or blockers.
   - `needsDecision`: boolean — highlights cards that end with an explicit question or approval choice.
3. **Strict caching & fallback:** Cache permanently by `(threadId, latestTurnId)` (bounded at 300 entries). While generating, immediately show a clean plain-text excerpt so the drawer opens instantaneously (`< 50ms`) with zero blank spinners. If `TextGeneration` fails or all models are unavailable/exhausted, keep the clean excerpt with a subtle `Refresh recap` retry icon.
4. **Never leak secrets or mutate threads:** Never write to provider sessions; strip/redact nothing destructive in the thread itself; cache file created `0600` under `~/.t3/userdata/`.

### User experience & keyboard ergonomics

- **Open / close:** `Hyper+I` (macOS) or click the sidebar header inbox icon; `Esc` closes (clearing active search filter or inline reply box first).
- **Tabs with live counts:**
  - `Needs You (N)` — default tab whenever `N > 0`; shows pending approval summary or question text directly on the card + jump/approve/reply controls.
  - `Unread Done (N)` — default tab when `Needs You === 0`; shows project pill, thread title, wait age (`14m`), branch/PR chip, **headline + bullets**, and hover/keyboard actions: **Reply (`r`)**, **Mark read (`u`)**, **Settle (`e`)**, **Snooze**, **Open (`Enter`)**.
  - `Drafts & Queued (N)` — threads with local unsent drafts or queued follow-ups, showing draft preview + `Enter` to resume.
  - `Working (N)` — currently running threads with elapsed time and project badge.
- **Inline Reply:** Pressing `r` (or clicking Reply) expands a compact single-line/auto-grow composer right inside the card. `⌘+Enter` (or `Enter`) sends the message to that thread via T3's standard send RPC, marks the thread active, and advances focus to the next card so you can clear 5 threads in 20 seconds.

### Surface checklist

- **Entry points:** `Hyper+I` global shortcut, sidebar header badge button, Command Palette (`Open Recap`), Settings → Keybindings (`Applies`).
- **Clients:** macOS desktop & local/Tailscale web (`Applies`); mobile (`N/A` on `custom`).
- **Providers:** Works uniformly across Antigravity, Claude, Codex, Grok, and every T3 provider because it reads T3's normalized orchestration turns (`Applies`).
- **Performance:** Instant open from existing client thread state + cached excerpts; generation capped at concurrency 2; zero background polling when drawer is closed unless optional background pre-warm on unread completion is enabled.
- **Reverse states:** Close drawer (`Esc` / `Hyper+I`), cancel inline reply (`Esc`), undo Mark Read / Settle via existing T3 undo/toggle actions.

---

## 4. Implementation Slices

| Slice                                                                   | Scope                                                                                                                                                                                                                                                                                | Owned paths                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Verification                                                                                                                                                  |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **S1 · Recap Contracts & `ThreadRecapService` Backend**                 | Add `recap.ts` contracts, `ThreadRecapService` (short-reply excerpting, `TextGeneration` structured JSON highlight generation, `(threadId, turnId)` bounded LRU + `0600` JSON disk cache, concurrency cap 2, graceful fallback), and WS RPCs `recap.get` / `recap.refresh`.          | `packages/contracts/src/recap.ts`, `packages/contracts/src/rpc.ts`, `apps/server/src/recap/ThreadRecapService*`, `apps/server/src/ws.ts`, `apps/server/src/server.ts`                                                                                                                                                                                                                                                                                                                               | Unit tests covering short-reply zero-LLM path, long-reply generation + cache hit, turnId invalidation, `TextGeneration` failure fallback, and `vp run check`. |
| **S2 · `RecapDrawer` UI, Inline Reply & Triage Actions**                | Build `RecapDrawer.logic.ts` (grouping into Needs You / Unread Done / Drafts & Queued / Working, sorting, filtering), `RecapDrawer.tsx`, `apps/web/src/state/recap.ts`, inline reply + mark-read/settle/snooze/open actions, and mount in `AppSidebarLayout.tsx`.                    | `apps/web/src/components/recap/RecapDrawer*`, `apps/web/src/state/recap.ts`, `apps/web/src/components/AppSidebarLayout.tsx`                                                                                                                                                                                                                                                                                                                                                                         | Unit tests on grouping/filtering/keyboard transitions + `vp run check` + live `dev:web` test against real unread threads.                                     |
| **S3 · `Hyper+I` Keybinding, Sidebar Header Badge & Keyboard Surfaces** | Register `recap.toggle` (`Hyper+I` on macOS) across contracts, defaults, Settings → Keybindings, Command Palette, focused terminals, HTML previews, embedded Preview forwarding + host focus restore, and add compact inbox count badge to `SidebarThreadHeader.tsx`.                | `packages/contracts/src/keybindings.ts`, `packages/shared/src/keybindings.ts`, `apps/web/src/keybindings.ts`, `apps/web/src/components/settings/KeybindingsSettings.logic.ts`, `apps/web/src/components/sidebar/SidebarThreadHeader.tsx`, `apps/web/src/components/ReopenClosedViewShortcut.tsx`, `apps/web/src/components/ThreadTerminalDrawer.tsx`, `apps/web/src/components/files/BrowserDocumentFrame.tsx`, `apps/web/src/components/CommandPalette.tsx`, `apps/desktop/src/preview/Manager.ts` | `vp test run` on `keybindings.test.ts` + `KeybindingsSettings.logic.test.ts` + `vp run check` + live shortcut check from chat, terminal, and Preview.         |
| **S4 · Review, Fold to `custom` & Build**                               | Run [experience-review.md](templates/experience-review.md), independent fresh-context review (`clear-eyes`), fold cleanly onto `custom`, update [AGENTS.override.md](../../../AGENTS.override.md) & [plans/README.md](README.md), and run `./scripts/local-rebuild.sh --build-only`. | `AGENTS.override.md`, `docs/custom/plans/README.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Targeted `vp test run`, `vp run check`, signed `--build-only`, operator-approved `--install-built`.                                                           |

---

## 5. Verification Plan

1. **Automated tests:** `vp test run` on `ThreadRecapService.test.ts`, `RecapDrawer.logic.test.ts`, `packages/contracts/src/keybindings.test.ts`, `packages/shared/src/keybindings.test.ts`, `apps/web/src/keybindings.test.ts`, `apps/web/src/components/settings/KeybindingsSettings.logic.test.ts`, plus `vp run check <modified-paths>`.
2. **Real-app review (`vp run dev:web` + Custom Frontend):** Open Recap via `Hyper+I` from chat, focused terminal, and embedded Preview; verify large unread replies render crisp 1-sentence headlines + bullets within seconds, short replies show zero-latency excerpts, inline Reply delivers to the right thread, and Mark Read / Settle update sidebar state immediately.
3. **Fresh-context review:** Verify zero mutations to live agent sessions, bounded cache growth, `0600` cache file permissions, no accidental approvals, and minimal upstream diff.

## 6. Rollback & Maintenance

- **Rollback:** Zero SQLite migrations. Reverting/dropping the commits restores upstream cleanly; `~/.t3/userdata/recap-cache-v1.json` is purely disposable.
- **Inventory update:** Register `Hyper+I` (`recap.toggle`) + `RecapDrawer` in Section 2 of [AGENTS.override.md](../../../AGENTS.override.md#2-active-customizations-inventory-review-on-every-rebase) and archive this plan on completion.
