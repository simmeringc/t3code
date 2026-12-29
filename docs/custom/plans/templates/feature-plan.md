# `<Feature Name>` Plan

- **Status:** `Draft` | `Approved` | `In Progress` | `Verified` | `Archived`
- **Owner:** Master (Neon)
- **Target branch:** `custom` (developed on `custom/<slug>` worktree off `custom`)
- **Base revision:** `<commit-sha / tag>`
- **Reference inspiration:** `<links to Herdr mods, upstream issues, or prior art>`

## 1. Outcome & Problem

Write 2–4 plain-language sentences: what friction exists today, what the operator gets once this ships, and what observable result proves it worked.

### Non-goals

- Explicitly list what stays out of scope so rebase complexity stays bounded.

## 2. Existing T3 Code & Rebase Footprint

Audit what T3 already ships on `custom` before designing anything new.

| Area               | What T3 already has | Gap to close |
| ------------------ | ------------------- | ------------ |
| Backend / data     |                     |              |
| Contracts / RPC    |                     |              |
| Web UI / state     |                     |              |
| Desktop / keyboard |                     |              |

### Expected file footprint

- **`CUSTOM-ONLY` new isolated files (zero upstream conflict risk; never file upstream bugs here):**
  - `...`
- **`CUSTOM-SEAM` touched upstream files (keep edits to thin wire-ups; register in `AGENTS.override.md` §2):**
  - `...`
- **Upstream retirement condition:** What upstream change would let us drop this patch cleanly on a future rebase?

## 3. Design & Contracts

### Data sources & trust boundaries

- What local files, OS commands, or RPCs are read? Confirm read-only boundaries, redaction/privacy rules, error/empty states, and graceful fallback when a provider or source is unavailable.

### User experience & visual hierarchy

- Placement, density, states (loading, empty, stale, error, warning/threshold, hover/popover detail, click action), and light/dark parity.
- Note whether a throwaway HTML preview (`html_preview` / `html_render`) or `dev:web` prototype will validate layout before finalizing.

### Surface checklist

Mark each surface as `Applies` (with plan) or `N/A` (with reason):

- Entry points (sidebar, header, Command Palette, Settings, keybindings):
- Clients (macOS desktop, web, remote/Tailscale, mobile):
- Providers (Antigravity, Claude, Codex, Grok, others):
- Performance (hidden-window pause, polling cadence, bounded caches, no continuous GPU repaints):
- Reverse states (hide/disable toggle, dismiss, restore defaults):

## 4. Implementation Slices

Break work into small, verifiable vertical slices with disjoint file ownership where possible.

| Slice | Scope | Owned paths | Verification |
| ----- | ----- | ----------- | ------------ |
| S1    |       |             |              |
| S2    |       |             |              |
| S3    |       |             |              |

## 5. Verification Plan

1. **Automated tests & boundary check:** Exact `vp test run <files>` targets, `vp run check <paths>`, and `./scripts/custom-boundaries.sh --verify-inventory`.
2. **Real-app review:** Walkthrough using [experience-review.md](experience-review.md) over `vp run dev:web` (**View → Use Custom Frontend…**) without restarting live `T3.app`.
3. **Fresh-context review:** Independent review of the diff for edge cases, leaks, performance regressions, and rebase hygiene before folding into `custom`.
4. **Build & swap:** `./scripts/local-rebuild.sh --build-only`, then operator-approved `⌘Q` + `./scripts/local-rebuild.sh --install-built`.

## 6. Rollback & Maintenance

- How to revert cleanly (`git revert` / drop commit on `custom`; confirm zero irreversible DB changes).
- Inventory entry to add to [AGENTS.override.md](../../../../AGENTS.override.md#2-active-customizations-inventory-review-on-every-rebase).
