# [Feature]: Reopen the last conversation when the desktop app starts (+ working implementation)

- **Target repository:** `pingdotgg/t3code`
- **Category:** [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas)
- **Status:** `Draft`
- **Working branch:** https://github.com/simmeringc/t3code/tree/feat/reopen-last-conversation
- **Local media folder (gitignored):** `docs/custom/discussions/assets/reopen-last-conversation/`

---

## Suggested Discussion Title

```text
[Feature]: Reopen the last conversation when the desktop app starts (+ working implementation)
```

---

## Ready-to-Paste Body

### Overview

Every time I quit and reopen the desktop app, it starts on a new thread and I have to find the conversation I was in. Here is a small [working implementation](https://github.com/simmeringc/t3code/tree/feat/reopen-last-conversation) that brings me back to it:

- **Same place after a restart:** Reopens the thread, linked thread, or unsent draft that was open last
- **Works from Settings and Usage:** Quitting from either one reopens the conversation underneath
- **Safe fallback:** A deleted, archived, or hidden thread opens a new thread, as today

<p align="center">
  <img src="ASSET_URL" width="860" alt="Relaunching the desktop app today opens a new thread; with this change it returns to the thread that was open" />
</p>

### Design considerations

- **Desktop launches only:** The desktop app always starts at a bare address, while a browser tab already keeps its thread in the URL, so web behavior is unchanged.
- **Explicit links win:** Pairing, sign-in, and thread links open where they point.
- **No crash loops:** The saved place is used once, then saved again after ten seconds or a normal close, so a thread that crashes the window is not reopened over and over.
- **Small footprint:** One new module and three lines at startup, with a device-local value and no migrations, RPCs, or settings.
- **Complements #57640:** That PR restores the exact reading position and cursor after an update. This covers every other launch and restores only which conversation was open.

I left out a setting because a new thread is one shortcut away. Would you want this as the default, or does anyone rely on starting fresh each time?

### Related discussions and issues

- [Restore the active view after installing an update](https://github.com/pingdotgg/t3code/pull/57640)
- [Reopen the current thread after an app update (closed for missing verification)](https://github.com/pingdotgg/t3code/pull/10624)
- [Reopen Settings on the section you last had open](https://github.com/pingdotgg/t3code/discussions/34466)
- [Reopen in-app browser tabs after restarting T3 Code](https://github.com/pingdotgg/t3code/discussions/38538)
