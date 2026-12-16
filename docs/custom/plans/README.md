# Plans and Progress

## Current work

**Planning · Plan #1 drafted for review (2026-12-15).** Branch `custom` is updated on top of `upstream/main` (`e783df705d`).

1. **[Always-Visible Usage Limits Strip & Enhanced Agent Usage Analytics](usage-limits-and-analytics-plan.md)** · `Draft (ready for review)` — persistent sidebar quota/pace strip (splitting Antigravity Gemini vs. Claude/GPT) + per-project/session/heatmap analytics backend and `/usage` views.
2. **Live Ports & Local Servers Popover** · `Queued (Plan #2)` — quick visibility and control over listening local dev ports grouped by project/worktree, building on T3's existing port scanner.

## Priorities and dependencies

| Workstream & status                                                                          | Owner & dependency                          | Exit criteria                                                                                                                                           |
| -------------------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **[Usage Limits Strip & Analytics](usage-limits-and-analytics-plan.md)** · `Draft (Plan #1)` | Master (Neon) + scoped slices · no blockers | Operator approves open decisions; S1–S4 verified with unit tests, `vp run check`, live `dev:web` walkthrough, fresh-context review, and `--build-only`. |
| **Live Ports Popover** · `Queued (Plan #2)`                                                  | Master (Neon) + scoped slices · independent | Approved plan reusing T3's local port discovery + safe process inspection/stop, targeted tests, live `dev:web` review, and clean `custom` commit.       |

## Active decisions

Record active cross-cutting choices, owners, dates, risks, and open evidence here. Keep durable rationale in [architecture.md](../architecture.md#change-control).

| Decision               | Scope                                        | Status & notes                                                                                                         |
| ---------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Planning namespace     | `docs/custom/plans/` on branch `custom` only | Adopted 2026-12-15; never included in upstream PRs (`upstream/main`).                                                  |
| Upstream overlap check | Every new plan                               | Verify against current `custom` base before designing so we extend existing T3 services rather than duplicating them.  |
| Rebase budget          | Every custom feature                         | Prefer new isolated files + thin integration points; avoid SQLite migrations unless explicitly approved and rehearsed. |

## Planning worksheets

Use these reusable templates when scoping, delegating, or verifying a custom upgrade. Copy into `docs/custom/plans/<slug>-plan.md` when promoted to active work; leave unused worksheets out of the active queue.

| Worksheet                                           | When to use it                                                                                                                              |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| [Feature plan](templates/feature-plan.md)           | Standard blueprint for every new custom upgrade (scope, rebase footprint, contracts, slices, verification, rollback).                       |
| [Component assignments](templates/agent-plan.md)    | When splitting a multi-slice upgrade across Master (Neon), isolated worktree executor(s) (Astra), and fresh-context reviewer.               |
| [Experience review](templates/experience-review.md) | Before merging a UI upgrade into `custom` — real-app walkthrough via `vp run dev:web` + Custom Frontend.                                    |
| [Integration trial](templates/integration-trial.md) | Before reading an external local data source (provider logs/quotas, OS socket tables) to validate accuracy, permissions, and failure modes. |

## Evidence and risks

Track the active verification status, blockers, next owner, and next action here. Link each entry to its owning plan for commit SHAs, checks run, observed results, known limits, and rollback path. Mark unrun checks explicitly as unverified.

- **Current state (2026-12-15):** [Plan #1](usage-limits-and-analytics-plan.md) drafted with verified local data-source audit (`agy usage --json` Gemini + `3p-*` Claude/GPT pools; per-project `cwd`/`workspace_uris` verified across Antigravity 477/484, Claude, Codex, and Grok). Waiting on operator approval of the 3 open decisions before starting Slice S1.

## Completed work

No completed plans archived yet. Completed historical customizations prior to this structure are cataloged in [AGENTS.override.md](../../../AGENTS.override.md#2-active-customizations-inventory-review-on-every-rebase). See [archive/README.md](archive/README.md) for archival rules.

## Plan lifecycle

1. **Propose & register.** Add multi-step work to [Priorities and dependencies](#priorities-and-dependencies) and create a focused `<topic>-plan.md` from [templates/feature-plan.md](templates/feature-plan.md).
2. **Ground against upstream.** Audit existing T3 code on `custom` first so the plan reuses existing services, stores, and UI primitives and states its exact rebase footprint.
3. **Approve & execute in slices.** Update [Current work](#current-work) and [Evidence and risks](#evidence-and-risks) at kickoff and each milestone. Verify with targeted `vp test run`, `vp run check <paths>`, and live `vp run dev:web` walkthrough before rebuilding `/Applications/T3.app`.
4. **Close & archive.** Once merged onto `custom` and registered in [AGENTS.override.md](../../../AGENTS.override.md#2-active-customizations-inventory-review-on-every-rebase), move the finished one-time plan to [archive/](archive/README.md) with its completion date, commit SHA, verified checks, and rollback note, and update [Completed work](#completed-work).
