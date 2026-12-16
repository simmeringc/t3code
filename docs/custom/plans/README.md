# Plans and Progress

## Current work

**Planning · All 3 plans drafted for operator lock-in (2026-12-15).** Branch `custom` is updated on top of `upstream/main` (`e783df705d`). No application code has been modified yet; review and lock the three plans below before starting implementation.

1. **[Plan 1 · Right-Panel Usage Limits & Enhanced Agent Usage Analytics](usage-limits-and-analytics-plan.md)** · `Draft (ready for lock-in)` — extends right-hand Thread Details `Usage limits` to show all authenticated providers at once (splitting Antigravity Gemini vs. Claude/GPT with no `+1` hiding) + ambient poller + `/usage` per-project, session, Burning Now, Antigravity split, and heatmap analytics.
2. **[Plan 2 · Right-Panel Live Ports & Local Servers](live-ports-panel-plan.md)** · `Draft (ready for lock-in)` — extends right-hand Thread Details `Servers` to show other T3 threads' servers and external machine ports (with Copy URL/PID, favorite pinning, thread jump, and 2-step `Stop?`), plus optional non-HTTP API/DB TCP listener discovery.
3. **[Plan 3 · Recap Drawer (Cross-Thread Triage & Reply Highlights)](recap-triage-drawer-plan.md)** · `Draft (ready for lock-in)` — `Hyper+I` + sidebar badge triage drawer grouping Needs You, Unread Done (with cached 1–2 sentence `TextGeneration` highlights of large replies), Drafts & Queued, and Working, with inline reply/mark-read/settle/jump.

## Priorities and dependencies

| Workstream & status                                                                   | Owner & dependency                          | Exit criteria                                                                                                                                                       |
| ------------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **[Plan 1 · Usage Limits & Analytics](usage-limits-and-analytics-plan.md)** · `Draft` | Master (Neon) + scoped slices · no blockers | Operator locks plan; S1–S4 verified with unit tests, `vp run check`, live `dev:web` walkthrough, fresh-context review, and `--build-only`.                          |
| **[Plan 2 · Live Ports Panel](live-ports-panel-plan.md)** · `Draft`                   | Master (Neon) + scoped slices · independent | Operator locks plan; S1–S3 verified with unit tests, `vp run check`, live `dev:web` walkthrough, process-kill safety review, and `--build-only`.                    |
| **[Plan 3 · Recap Triage Drawer](recap-triage-drawer-plan.md)** · `Draft`             | Master (Neon) + scoped slices · independent | Operator locks plan; S1–S4 verified with unit tests, `vp run check`, live `dev:web` walkthrough across keyboard surfaces, fresh-context review, and `--build-only`. |
| **Autopilot / Plan Progress Board** · `Parked (Exploratory)`                          | Unassigned · revisit after Plan 3           | Separate from Recap. Only promote if multi-hop autopilot runs still feel hard to track after Recap + T3's built-in `Agent tasks`, `Lineage`, and Thread Groups.     |

## Active decisions

Record active cross-cutting choices, owners, dates, risks, and open evidence here. Keep durable rationale in [architecture.md](../architecture.md#change-control).

| Decision               | Scope                                        | Status & notes                                                                                                                                          |
| ---------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Planning namespace     | `docs/custom/plans/` on branch `custom` only | Adopted 2026-12-15; never included in upstream PRs (`upstream/main`).                                                                                   |
| Right-panel placement  | Plans 1 & 2 (`Usage limits` & `Servers`)     | Adopted 2026-12-15; dock inside right-hand **Thread Details** (extending existing drag-reorderable blocks) instead of crowding the left thread sidebar. |
| Upstream overlap check | Every new plan                               | Audited against `e783df705d`: reuse `PortDiscovery`, `ThreadDetailsPanel`, `antigravityUsageLimits`, `TextGeneration`, and `projectThreadAwarenessV2`.  |
| Rebase budget          | Every custom feature                         | Prefer new isolated files + thin integration hooks; zero SQLite schema migrations across Plans 1–3.                                                     |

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

- **Current state (2026-12-15):** All 3 plans drafted and grounded in live codebase + read-only local data audits (`agy usage --json` Gemini + `3p-*` Claude/GPT pools; per-project `cwd`/`workspace_uris` verified across Antigravity 477/484, Claude, Codex, and Grok; `PortDiscovery` & `TextGeneration` audited). Ready for operator review and lock-in before starting execution.

## Completed work

No completed plans archived yet. Completed historical customizations prior to this structure are cataloged in [AGENTS.override.md](../../../AGENTS.override.md#2-active-customizations-inventory-review-on-every-rebase). See [archive/README.md](archive/README.md) for archival rules.

## Plan lifecycle

1. **Propose & register.** Add multi-step work to [Priorities and dependencies](#priorities-and-dependencies) and create a focused `<topic>-plan.md` from [templates/feature-plan.md](templates/feature-plan.md).
2. **Ground against upstream.** Audit existing T3 code on `custom` first so the plan reuses existing services, stores, and UI primitives and states its exact rebase footprint.
3. **Approve & execute in slices.** Update [Current work](#current-work) and [Evidence and risks](#evidence-and-risks) at kickoff and each milestone. Verify with targeted `vp test run`, `vp run check <paths>`, and live `vp run dev:web` walkthrough before rebuilding `/Applications/T3.app`.
4. **Close & archive.** Once merged onto `custom` and registered in [AGENTS.override.md](../../../AGENTS.override.md#2-active-customizations-inventory-review-on-every-rebase), move the finished one-time plan to [archive/](archive/README.md) with its completion date, commit SHA, verified checks, and rollback note, and update [Completed work](#completed-work).
