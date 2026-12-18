# Upstream Discussions

Drafts and published records for community [Ideas discussions](https://github.com/pingdotgg/t3code/discussions/categories/ideas) on `pingdotgg/t3code`. Follow the shared **`t3-upstream-discussion`** skill for end-to-end research, GIF capture, privacy checks, publishing, and cleanup.

Everything under `docs/custom/discussions/` lives **only on `custom`**. Binary screenshots, GIFs, and MP4 clips belong in the gitignored `assets/<slug>/` folder so they stay beside their draft for drag-and-drop upload to GitHub without bloating Git history.

## Discussions

| Discussion                                                                                                                                              | Category | Status      | Live URL / Related upstream links                                                                                            | Local assets                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| [[Feature]: thread groups inside Boring Sidebar projects, manual ordering, and header toggles (+ working implementation)](boring-sidebar-ergonomics.md) | Ideas    | `Published` | [#58978](https://github.com/pingdotgg/t3code/discussions/58978) (`#51232`, `#57328`, `#45667`, `#48073`, `#56171`, `#49117`) | `assets/boring-sidebar-ergonomics/` |

## Publishing checklist

Before publishing any discussion on GitHub:

1. **Zero private data:** Every screenshot, GIF, and text example must come from an isolated dev state (`dev-mac`, `project-1`, `project-2`, `project-3`) with zero real hostnames, tokens, or `/Users/...` paths. Scan `custom` before linking any fork branch.
2. **Match repo norms (`CONTRIBUTING.md` & top Ideas):** Use a concrete, scannable title (`[Feature]: <what it unlocks> (+ working implementation)` when backed by a clean daily-driven branch), concise Overview bullets, one focused top-narrated single-cursor Retina GIF, tight one-sentence Design considerations, one open-ended ask, and full Markdown links to related upstream discussions/issues.
3. **Self-contained GitHub media:** Drag-and-drop GIFs and PNGs into GitHub's Discussion editor so every asset is hosted natively on `github.com/user-attachments/assets/...` (zero `raw.githubusercontent.com` links and zero dangling `draft/*` branches left on `simmeringc/t3code`).
4. **Sync local record:** Update the discussion file and this table to `Published` with the live URL and final `user-attachments` links, then push `fork/custom`.
