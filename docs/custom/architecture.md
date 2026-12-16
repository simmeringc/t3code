# Custom Branch Architecture & Change Control

This guide defines the engineering boundaries for local customizations maintained on branch `custom` and records material architectural decisions that span multiple upgrades.

## Core Principles

1. **Minimal rebase surface.** Branch `custom` is rebased onto upstream stable releases (`v0.1.x`) or explicitly approved `upstream/main` snapshots every few days. Prefer new self-contained modules (for example, a dedicated component or server service with a 5-line wire-up) over deep edits to fast-moving upstream files (`Sidebar.tsx`, `ChatView.tsx`, `CommandPalette.tsx`).
2. **Upstream-first data & patterns.** Reuse existing T3 contracts, Effect services, reactive stores, and `apps/web/src/components/ui/*` primitives (`shadcn/no-restyle`) rather than duplicating state or polling loops.
3. **Skip i18n JSON churn on local-only patches.** Wrap user-facing copy with `gt` / `msg` / `<T>` so `no-untranslated-copy` passes, but skip regenerating `apps/web/src/i18n/translations/*.json` for local-only features to avoid 11-file merge conflicts on every rebase.
4. **Read-only local telemetry & zero live-DB corruption.** Never mutate external provider state files (Antigravity, Claude, Codex, Grok) or open `~/.t3/userdata/statev2.sqlite` from test runs or secondary server instances. Keep local secret/config files outside Git under `~/.t3/userdata/` (`0600`).
5. **One atomic commit per customization.** Develop non-trivial upgrades on a branch/worktree off `custom` (e.g., `custom/<slug>`), verify live with `vp run dev:web` (**View → Use Custom Frontend…**) plus targeted tests and `vp run check`, then fold back onto `custom` cleanly and update [AGENTS.override.md](../../AGENTS.override.md).
6. **Clean retirement on upstream parity.** Whenever upstream ships an equivalent or better capability, drop our custom commit on the next rebase and archive its plan in [plans/archive/](plans/archive/README.md).

## Custom-vs-Upstream Boundary Enforcement

As `custom` grows, every path is classified from Git history (`merge-base custom upstream/main..HEAD`) via [`scripts/custom-boundaries.sh`](../../scripts/custom-boundaries.sh) rather than fragile comment banners (which conflict with upstream's `t3code/no-low-value-comments` rule and drift over time):

- **`CUSTOM-ONLY`** — Files added on `custom` and absent from `upstream/main`. 100% local ownership: fix defects on `custom`, **never** open upstream issues/PRs for bugs in these files, and check only for path collisions on upstream syncs.
- **`CUSTOM-SEAM`** — Upstream files carrying thin local wire-ups. Keep edits minimal and localized to module call sites; register every seam in [AGENTS.override.md §2](../../AGENTS.override.md#2-active-customizations-inventory-review-on-every-rebase). Before reporting or fixing an upstream bug in a `CUSTOM-SEAM` file, run `./scripts/custom-boundaries.sh <path>` and inspect `git show upstream/main:<path>` to verify the bug exists independently of our custom hunks.
- **`PURE-UPSTREAM`** — Files untouched on `custom`; safe candidates for direct `upstream/main` reproduction.

Standard boundary commands:

- `./scripts/custom-boundaries.sh <path...>` (or `--strict-upstream <path...>`) — Prove ownership before triaging a bug toward `t3-custom-upgrades` vs. `t3-upstream-pr`.
- `./scripts/custom-boundaries.sh --verify-inventory` — Confirm every `CUSTOM-ONLY` and `CUSTOM-SEAM` source file is recorded in `AGENTS.override.md` §2 before committing.
- `./scripts/custom-boundaries.sh --overlap <target-ref>` — Inspect exact `CUSTOM-SEAM` and `CUSTOM-ONLY` collisions prior to an `update-t3` rebase.
- `./scripts/custom-boundaries.sh --verify-preserved <backup-tag>` — Post-rebase zero-clobber gate verifying no custom module or seam was accidentally dropped during conflict resolution.

## Surface & Performance Guardrails

Before calling any custom upgrade ready to merge into `custom`, verify:

- **Rebase footprint & provenance:** exact `CUSTOM-ONLY` new files vs. `CUSTOM-SEAM` upstream files modified, verified clean with `./scripts/custom-boundaries.sh --verify-inventory`.
- **Performance:** no continuous repaint animations, no background polling when the document/window is hidden, and bounded in-memory caches/history.
- **Keyboard & focus:** custom shortcuts follow [t3-custom-upgrades](../../AGENTS.override.md#2-active-customizations-inventory-review-on-every-rebase) (contracts, defaults, Settings → Keybindings, Command Palette, focused terminals, embedded Preview forwarding, and pop-out windows where applicable).
- **Multi-surface honesty:** state clearly whether a feature is desktop-only, desktop+web, or remote/Tailscale-aware, and degrade cleanly where unsupported.
- **Rollback:** confirm the change is purely reversible by dropping its commit (no irreversible SQLite schema migrations unless explicitly approved and rehearsed).

## Change Control

Record consequential architectural decisions for `custom` here with date, decision, rationale, and revisit trigger.

| Date       | Decision                                                               | Rationale                                                                                                                                                                         | Revisit when                                                                   |
| ---------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 2026-12-15 | Isolate local planning and architecture docs under `docs/custom/`      | Mirrors the operator's `dev-local` planning workflow while keeping zero conflict surface with upstream `docs/` and zero leakage into upstream PRs branched off `upstream/main`.   | Upstream introduces a first-class plugin/extension system or a colliding path. |
| 2026-12-16 | Enforce Git-backed `CUSTOM-ONLY` / `CUSTOM-SEAM` boundaries via script | Prevents filing bugs in local custom code as upstream PRs and catches accidental clobbers during `update-t3` rebases without violating `t3code/no-low-value-comments` lint rules. | Upstream adds a native extension boundary that eliminates upstream seam edits. |
