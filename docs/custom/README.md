# Custom Branch Documentation

Local planning, architecture notes, and verification records for this repository's `custom` branch (the operator's local `/Applications/T3.app` build).

Everything under `docs/custom/` lives **only on `custom`**. Upstream PR branches off `upstream/main` must never include files from this directory, and upstream docs (`docs/internals/`, `docs/operations/`, `docs/user/`, `docs/README.md`) remain untouched so rebases stay conflict-free.

## Contents

- [Plans and progress](plans/README.md) — active queue, priorities, decisions, evidence, and lifecycle rules.
- [Upstream discussions](discussions/README.md) — drafted community Ideas discussions and sanitized demo asset checklists for `pingdotgg/t3code`.
- [Custom architecture & change control](architecture.md) — rebase-safety boundaries, surface conventions, and recorded architectural decisions.
- [Completed plans archive](plans/archive/README.md) — closed one-time plans with verified outcomes and rollback notes.
- [Planning worksheets](plans/README.md#planning-worksheets) — reusable templates for feature plans, worktree delegation, experience reviews, and local source trials.

## Related Guides

- [AGENTS.override.md](../../AGENTS.override.md) — Active Customizations Inventory, Git stream policy, local build/sign/swap workflow, and emergency rollback runbook.
- [AGENTS.md](../../AGENTS.md) — upstream T3 Code architecture, surface checklist, and verification standards.
