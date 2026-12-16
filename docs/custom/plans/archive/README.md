# Completed Plans

This archive starts empty. Keep active work and current decisions in the [plan index](../README.md).

When a one-time custom upgrade plan closes (either shipped on `custom` or retired because upstream replaced it):

1. Record its final disposition (`Shipped on custom`, `Dropped — replaced by upstream`, or `Abandoned`), completion date, commit SHA(s), verified checks, known limits, and rollback path at the top of the plan file.
2. Move the file into `docs/custom/plans/archive/`.
3. Add a one-line entry here and in [Completed work](../README.md#completed-work), and verify relative links.
4. Keep [AGENTS.override.md](../../../../AGENTS.override.md#2-active-customizations-inventory-review-on-every-rebase) as the live inventory of active patches on `custom`.
