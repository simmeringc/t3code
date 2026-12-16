# Plan 4 · Autopilot & Plan Progress Board (Unified with Plan 3 Command Center)

- **Status:** `Approved (Locked — executes after Plan 3)` — 2026-12-15
- **Owner:** Master (Neon) · Executor slices via `codex` / `gpt-6.3-astra` (`reasoningEffort: "high"`) in isolated worktrees off `custom`.
- **Target branch:** `custom` (feature worktree `custom/autopilot-plan-board` off `custom`, branched after Plan 3 merges)
- **Dependency:** Builds directly on **Plan 3's** `CommandCenterOverlay.tsx` shell and `triageWorkspace.ts` store so Plans 3 & 4 share one keyboard shortcut (`Hyper+I`), one lineage model, and zero duplicated chrome.
- **Reference inspiration:**
  - [Agenttrail (`sodiumsun`)](https://herdr.dev/mods/sodiumsun/agenttrail--herdr--agenttrail/) — read-only project plan cards with slice progress, live agent badges (`Building`, `Reviewing`, `Blocked`), and git worktree fallback when no plan file exists.
  - [Spec Board (`dougcunha`)](https://herdr.dev/mods/dougcunha/herdr-mods--spec-board-app/) — repo plan/spec index with phase progress bar, status chips, and quick jump to worktree/agent.
  - [Agent Flow (`MarcozVD`)](https://herdr.dev/mods/MarcozVD/herdr-agent-flow/) — Master → Executor → Reviewer delegation hierarchy with live status lighting.

---

## 1. Outcome & Problem

Inside a single thread, T3's built-in **Agent tasks** (`ThreadDetailsTasks`) and **Lineage** (`ThreadRelationshipsPanel`) already work well. The real blind spot only appears during **multi-hop `autopilot` runs** and **multi-plan repos**:

- One `autopilot` initiative spans multiple relay hops (`hop 1` → `hop 2` via `t3_thread_launch`), parallel `codex` Executor worktrees, fresh `antigravity` Reviewer threads, and a living tracker file (`docs/plans/README.md`, `docs/custom/plans/README.md`, or `.context/plans/`).
- Checking where an autopilot run actually stands requires mentally stitching together the plan markdown, the Master thread, active child threads, and `git worktree list`.

Once shipped (plugging straight into **Plan 3's `Hyper+I` Command Center** as the **`Plans / Autopilot` tab**, plus an optional compact right-panel `Plan` summary row when a repo has an active plan), the operator gets a **strictly read-only Mission Board**:

- **Plan & Slice Cards:** Auto-discovers `docs/plans/README.md`, `docs/custom/plans/README.md`, `PLAN.md`, or `.context/plans/*.md` in tracked T3 projects, parsing status tables & slice lists (`S1` → `S2` → `S3`) into clean phase/progress cards (`Approved`, `In Progress`, `Blocked`, `Done`).
- **Live Autopilot Lineage Overlay:** Attaches live T3 Master threads (`Autopilot: ...` / `relay hop K of N`), child `delegate_task` Executors (Codex worktree + branch + dirty/clean status), and fresh Reviewers (Neon) right onto the matching project/plan card — lighting up **Stop Cards** or **Waiting** children in amber/red using Plan 3's shared `triageWorkspace` state.
- **Git Worktree Fallback:** For repos with no plan markdown file, cleanly renders an `Inferred from git` view of active worktrees + the threads running inside each worktree (borrowed from `Agenttrail`).
- **One-Click Navigation:** Click any slice doc to open the markdown in T3's right-panel File Viewer; click any Master, Executor, or Reviewer chip to jump straight to that thread!

### Clean Separation from Plan 3 (Zero Overlap)

| Concern                                | Owned by Plan 3 (Recap)                                | Owned by Plan 4 (Autopilot & Plan Board)                                                                             |
| -------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Overlay shell & `Hyper+I` shortcut     | Owns `CommandCenterOverlay.tsx` + `Hyper+I`            | Plugs in as the `Plans` tab inside `CommandCenterOverlay.tsx`                                                        |
| Thread awareness, lineage & Stop Cards | Owns shared `triageWorkspace.ts` selector              | Consumes `triageWorkspace.ts` to attach live agents/Stop Cards to plan cards                                         |
| Reply highlights & inline triage       | Owns `ThreadRecapService` + inline Reply/Settle/Snooze | Reuses cached recap headline on blocked/Stop-Card Master hops                                                        |
| Plan doc parsing & worktree board      | None                                                   | Owns read-only `PlanBoardService` (markdown plan parser + `git worktree list` mapper) + `AutopilotPlanBoardView.tsx` |

### Non-goals

- **Strictly read-only:** Never writes to plan markdown, never auto-launches autopilot hops, never mutates worktrees or git branches, and never duplicates T3's built-in per-thread `Agent tasks` checklist.
- No manual drag-and-drop Kanban database (your git-tracked markdown plans + live T3 threads remain the single source of truth).
- No SQLite schema migrations.

---

## 2. Existing T3 Code & Rebase Footprint

| Area                                    | What T3 + Plan 3 already provide                                                                                                                                                  | Gap Plan 4 closes                                                                                                                                                                                                              |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Overlay & thread state**              | Plan 3's `CommandCenterOverlay.tsx` + `triageWorkspace.ts` provide live thread statuses, parent→child `delegate_task` trees, Stop-Card/waiting flags, and cached recap headlines. | Add the `Plans` tab view (`AutopilotPlanBoardView.tsx`) grouping active repos by plan/slice status + live Master/Executor/Reviewer chips.                                                                                      |
| **Plan markdown discovery**             | T3 projects already expose `workspaceRoot` paths on the server.                                                                                                                   | Add read-only `PlanBoardService` scanning only well-known plan entrypoints (`docs/plans/README.md`, `docs/custom/plans/README.md`, `PLAN.md`, `.context/plans/`) with mtime caching + `git worktree list --porcelain` mapping. |
| **Right-panel quick glance (optional)** | `ThreadDetailsPanel` hosts toggleable blocks.                                                                                                                                     | Optional compact `Project plan` row (off by default, toggleable via right-click) showing the current repo's active plan progress (`2/4 slices`) with click-to-open the `Plans` tab in `Hyper+I`.                               |

### Expected file footprint (rebase-minimal design)

- **New isolated files (zero upstream conflict risk):**
  - `packages/contracts/src/planBoard.ts` — Effect/Schema contracts (`ProjectPlanBoardSnapshot`, `PlanDocumentSummary`, `PlanSliceItem`, `WorktreeLane`, `PlanBoardMode: "plan" | "inferred"`).
  - `apps/server/src/plans/PlanBoardService.ts` (+ `.test.ts`) — read-only Effect service (`Effect.fn("PlanBoardService.getBoard")`) parsing markdown plan indexes/slice tables (bounded file size 256 KB, mtime-cached), extracting status chips (`Draft`, `Approved`, `In Progress`, `Done`, `Parked`), and joining `git worktree list --porcelain` per tracked T3 project.
  - `apps/web/src/state/planBoard.ts` — client query hook for `plans.getBoard` (fetched only while the `Plans` tab or right-panel row is visible).
  - `apps/web/src/components/recap/AutopilotPlanBoardView.tsx`, `AutopilotPlanBoardView.logic.ts`, `AutopilotPlanBoardView.logic.test.ts` — project/plan cards, slice progress bars, live Master (`hop K/N`) → Executor (`codex` worktree) → Reviewer (`neon`) chips, Stop-Card callouts, `Inferred from git` fallback, and one-click file/thread navigation.
- **Touched upstream / Plan 3 files (minimal hooks only):**
  - `packages/contracts/src/index.ts`, `packages/contracts/src/rpc.ts`, `packages/contracts/src/settings.ts` — export `planBoard`, register `plans.getBoard`, and add `planBoardEnabled` (default `true`) + `planBoardInferWorktrees` (default `true`) to `ClientSettingsSchema` (`Schema.withDecodingDefault`).
  - `apps/server/src/ws.ts`, `apps/server/src/server.ts` — mount `PlanBoardService` layer and 1 thin WS handler.
  - `apps/web/src/components/settings/SettingsPanels.tsx`, `apps/web/src/components/settings/settingsSearch.ts` — add first-class searchable switches with `SettingResetButton`s (`Plans tab in Recap`, `Infer git worktrees when no plan file exists`) in **Settings → Threads → Recap & plans**.
  - `apps/web/src/components/chat/threadDetailsItems.ts`, `apps/web/src/components/chat/ThreadDetailsPanel.tsx` — register optional `projectPlan` block (`defaultVisible: false`, drag-reorderable and toggleable via **Settings → Appearance → Interface → Thread details** and right-click on the card).
  - `apps/web/src/components/recap/CommandCenterOverlay.tsx` _(Plan 3 file)_ — mount `AutopilotPlanBoardView` in the `Plans` tab slot (gated by `planBoardEnabled`).

---

## 3. Frozen Contracts & UX Spec

- **Markdown parsing rules (resilient & zero-config):**
  - Recognizes standard markdown plan indexes (`docs/plans/README.md`, `docs/custom/plans/README.md`) and individual `*-plan.md` slice tables (`| Slice | Scope | ... |`), plus checkbox task lists (`- [x]` / `- [ ]`) and `PLAN.md` headings.
  - Extracts `Status` badges (`Draft`, `Approved`, `In Progress`, `Blocked`, `Done`, `Parked`), slice counts (`done / total`), and relative doc paths so clicking any plan opens it directly in T3's File Viewer.
  - If a tracked project has no recognized plan file, falls back cleanly to `Inferred from git` listing its main checkout + active worktrees and any T3 threads bound to each checkout.
- **Autopilot live overlay (joining Plan 3's `triageWorkspace`):**
  - Matches Master threads (`Autopilot:` prefix or threads with active `delegate_task` children) to their project and displays a compact lineage strip on the project card:
    - `Master (hop 2/8)` → `[Codex · S2 · Working]` · `[Neon · S1 Review · Done]`
    - If any Master or child is `waiting_for_approval`, `waiting_for_input`, or `failed` (Stop Card), pins an amber/red callout with its recap headline and 1-click jump.
- **First-class Settings integration (zero ad-hoc `localStorage` preferences):**
  - **Settings → Threads → Recap & plans:**
    - `Plans tab in Recap` (`planBoardEnabled`, Switch, default `true`, searchable via `settingsSearch.ts` with `SettingResetButton`) — shows or hides the `Plans` tab inside `Hyper+I`.
    - `Infer git worktrees` (`planBoardInferWorktrees`, Switch, default `true`, disabled when `planBoardEnabled` is off) — shows `Inferred from git` worktree lanes for repos without a recognized plan markdown file.
  - **Settings → Appearance → Interface → Thread details** (and right-click on the Thread Details card):
    - `Project plan` (`projectPlan` in `THREAD_DETAILS_ITEMS` & `THREAD_DETAILS_BLOCKS`, `defaultVisible: false`) — optional compact right-panel summary row showing the current repo's active plan progress (`2/4 slices`) with 1-click jump to the `Plans` tab in `Hyper+I`.

---

## 4. Implementation Slices (Disjoint Ownership for `gpt-6.3-astra` High)

| Slice                                                                             | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Owned paths                                                                                                                                                                                                                                                                                                 | Binary exit gate                                                                                                                                                                                        |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **S1 · `PlanBoardService` Read-Only Parser & Worktree Mapper**                    | Implement `packages/contracts/src/planBoard.ts`, `apps/server/src/plans/PlanBoardService*` (mtime-cached markdown plan/slice/checkbox parser + `git worktree list --porcelain` mapper + `inferred` fallback), and `plans.getBoard` WS RPC.                                                                                                                                                                                                                                                                           | `packages/contracts/src/planBoard.ts`, `packages/contracts/src/index.ts`, `packages/contracts/src/rpc.ts`, `apps/server/src/plans/PlanBoardService*`, `apps/server/src/ws.ts`, `apps/server/src/server.ts`                                                                                                  | Synthetic unit tests cover `docs/custom/plans/` parsing, `docs/plans/README.md`, checkbox `PLAN.md`, missing-plan git worktree fallback, and 256 KB size cap + `vp run check` green.                    |
| **S2 · `AutopilotPlanBoardView` Tab + First-Class Settings & Thread Details Row** | Build `apps/web/src/state/planBoard.ts`, `AutopilotPlanBoardView*` joining `plans.getBoard` with Plan 3's `triageWorkspace` (Master → Executor → Reviewer chips, Stop Cards, slice progress bars, open-doc & jump-to-thread actions), plug into `CommandCenterOverlay.tsx`, register optional `projectPlan` in `threadDetailsItems.ts` / `ThreadDetailsPanel.tsx`, and wire `planBoardEnabled` / `planBoardInferWorktrees` in `ClientSettingsSchema` + **Settings → Threads → Recap & plans** + `settingsSearch.ts`. | `packages/contracts/src/settings.ts`, `apps/web/src/state/planBoard.ts`, `apps/web/src/components/recap/{AutopilotPlanBoardView*,CommandCenterOverlay.tsx}`, `apps/web/src/components/chat/{threadDetailsItems,ThreadDetailsPanel}.*`, `apps/web/src/components/settings/{SettingsPanels,settingsSearch}.*` | Unit tests on lineage-to-project matching, progress roll-up, `inferred` fallback, and Settings search/reset + `vp run check` green + live `dev:web` test rendering `t3code`'s own `docs/custom/plans/`! |
| **S3 · Review, Fold to `custom` & Build**                                         | Fresh-context Neon review (`clear-eyes`), fold atomic commits onto `custom`, update `AGENTS.override.md` & `docs/custom/plans/README.md`, run `./scripts/local-rebuild.sh --build-only`.                                                                                                                                                                                                                                                                                                                             | `AGENTS.override.md`, `docs/custom/plans/README.md`                                                                                                                                                                                                                                                         | Targeted `vp test run`, `vp run check`, `codesign --verify --deep --strict`, operator-approved `--install-built`.                                                                                       |

---

## 5. Rollback & Maintenance

- **Rollback:** Zero SQLite migrations, strictly read-only. Dropping/reverting commits removes the `Plans` tab cleanly while leaving Plan 3's Recap tabs intact.
- **Dogfooding test:** `t3code`'s own `docs/custom/plans/README.md` + Plans 1–4 serve as the live real-world fixture when verifying Plan 4!
