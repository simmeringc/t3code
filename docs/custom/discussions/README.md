# Upstream Discussions

Drafts and supporting asset checklists for community [Ideas discussions](https://github.com/pingdotgg/t3code/discussions/categories/ideas) on `pingdotgg/t3code`.

Everything under `docs/custom/discussions/` lives **only on `custom`**. Binary screenshots, GIFs, and MP4 clips belong in the gitignored `assets/<slug>/` folder so they stay beside their draft for drag-and-drop upload to GitHub without bloating Git history.

## Active drafts

| Discussion                                                                                                                        | Category | Status             | Related upstream links                                     | Local assets                        |
| --------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------ | ---------------------------------------------------------- | ----------------------------------- |
| [Boring sidebar: in-folder thread groups, manual ordering, session undo, and consistent row states](boring-sidebar-ergonomics.md) | Ideas    | `Ready to Publish` | `#51232`, `#57328`, `#45667`, `#48073`, `#56171`, `#49117` | `assets/boring-sidebar-ergonomics/` |

## Publishing checklist

Before posting any draft on GitHub:

1. **Zero private data:** Every screenshot, GIF, and text example must come from an isolated dev state with fictional projects and threads (never `~/.t3/userdata`, personal repos, tokens, or local `/Users/...` paths).
2. **Respect `CONTRIBUTING.md` & `TRADEMARK.md`:** State clearly that demos run on a local source fork for daily-driver validation, not an official T3 Code release or an unsolicited feature PR.
3. **Keep it short and clear:** Lead with real friction, show tight visuals (< 12s, < 1.5 MB each), note constraints kept (no DB migrations, opt-in settings), and end with 2 or 3 genuine design questions.
4. **Upload media directly to GitHub:** Drag-and-drop PNGs/GIFs from `assets/<slug>/` into the GitHub Discussion editor; replace the `<!-- upload: ... -->` placeholders in the pasted body.
