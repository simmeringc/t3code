# Component Assignments Worksheet

Use this when a custom upgrade is large enough to split across isolated worktrees rather than implementing sequentially in one checkout.

## Roles

| Role                          | Owner                                   | Responsibility                                                                                                                                                                           |
| ----------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Master / Lead**             | Gemini 4 Neon                           | Scope, architecture, shared contracts, [plan index](../README.md), worktree coordination, serial integration into `custom`, verification, and `./scripts/local-rebuild.sh --build-only`. |
| **Backend / Contracts slice** | Executor (scoped worktree off `custom`) | Effect services, local source readers, contracts/RPC schemas, and unit tests.                                                                                                            |
| **Frontend / UI slice**       | Executor (scoped worktree off `custom`) | React components, stores, keybindings, Settings/Command Palette hooks, and component tests against frozen contracts.                                                                     |
| **Fresh-context reviewer**    | Independent Neon review                 | Adversarial pass over the combined diff for defects, performance/polling bugs, secret leaks, UI congruence, and minimal rebase footprint.                                                |

## Execution Rules

1. **Freeze contracts first.** Agree on wire shapes, store selectors, and UI states before delegating parallel slices.
2. **One writer per checkout.** Keep `~/data/dev-local/git-upstream/t3code` on `custom`. Create task worktrees off `custom` (never off `upstream/main`) with disjoint file ownership.
3. **Never touch live state.** Workers never open `~/.t3/userdata/statev2.sqlite`, never start a server against `~/.t3/userdata`, never run `pkill -f`, and never run `--install-built`.
4. **Serial integration & cleanup.** Integrate verified slices onto `custom` as clean Conventional Commits, run targeted `vp test run` + `vp run check <paths>`, remove finished task worktrees/branches, and update [AGENTS.override.md](../../../../AGENTS.override.md) and [plans/README.md](../README.md).
