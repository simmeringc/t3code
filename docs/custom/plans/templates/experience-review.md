# Experience Review Worksheet

Run this walkthrough against the real UI before folding a custom upgrade into `custom` and rebuilding `/Applications/T3.app`.

## Setup

- Start frontend hot-reload only: `PATH="/opt/homebrew/bin:$PATH" vp run dev:web` (never set `VITE_HTTP_URL` or `VITE_WS_URL`; never start a second backend against `~/.t3/userdata`).
- Connect via **T3 → View → Use Custom Frontend… → `http://127.0.0.1:5733/`**.
- Record: commit SHA, window size, appearance (light & dark), sidebar mode (default & Boring sidebar).

## Walkthrough Checklist

| Check                                       | What to verify                                                                                                                                                          |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **First glance & hierarchy**                | New UI reads cleanly beside native T3 chrome, uses native tokens/primitives, and never crowds or clips adjacent controls.                                               |
| **Empty, loading, stale, and error states** | Missing credentials, zero items, offline/unavailable sources, and partial data render honestly (never fake zeros or silent freezes).                                    |
| **Light & dark themes + narrow widths**     | Check both appearances, narrow sidebar widths, and long project/branch/process names for truncation and contrast.                                                       |
| **Keyboard & focus**                        | Shortcuts work from chat, sidebar, focused terminals, HTML previews, and embedded Preview (where applicable), and appear in Settings → Keybindings and Command Palette. |
| **Performance & background hygiene**        | No continuous GPU animations, polling pauses when window is hidden, and closing/hiding the control cleans up listeners/timers.                                          |
| **Reverse state**                           | Every toggle, popover, drawer, or filter can be cleanly dismissed or turned off, returning the UI to its baseline state.                                                |

## Result Log

Record observed issues, severity, fixes applied, and any unverified paths in the owning plan's verification section and in [plans/README.md](../README.md#evidence-and-risks). Restore bundled frontend (**View → Restore Bundled Frontend**) and stop `vp run dev:web` when done.
