# Plan 7 — Chat Transcript Alignment

- **Status:** `Verified`
- **Owner:** Master (Neon)
- **Target branch:** `custom` via `t3/chat-transcript-alignment`
- **Base revision:** `d8f58deac2` (developed on `24524a7bd7`, folded onto `custom`)
- **Reference:** [chatCanvasLayout.ts](../../../apps/web/src/components/chat/chatCanvasLayout.ts) and [architecture.md](../architecture.md)

## 1. Outcome & Problem

Centering on the changing canvas moves the transcript and composer when the sidebar opens. Window alignment keeps both columns at the same screen position while space permits. Open lane balances the gaps beside inline Thread Details. Canvas preserves the existing behavior.

### Non-goals

Keep panel eligibility, floating preview collision handling, HTML preview sizing, keyboard commands and native mobile layouts unchanged. No server settings, database changes or new persistence layer.

## 2. Existing T3 Code & Rebase Footprint

| Area               | Existing behavior                                          | Change                                                                               |
| ------------------ | ---------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Data and contracts | Client preferences include chat width                      | Decode a separate alignment preference                                               |
| Web UI             | Canvas measures the width probes and publishes lane insets | Measure the owner window and canvas origin, including the widest transition endpoint |
| Desktop            | Pop-outs share React state with the main window            | Use each canvas's own document for resize and effective width changes                |

### Expected file footprint

- **CUSTOM-ONLY** under `apps/web/src/components/chat/` — `chatCanvasAlignment.ts`, `chatCanvasAlignment.test.ts` and `ChatCanvasAlignment.browser.test.tsx`, plus this plan.
- **CUSTOM-SEAM** under `packages/contracts/src/` — `settings.ts` and `settings.test.ts`.
- **CUSTOM-SEAM** under `apps/web/src/components/` — `ChatView.tsx`, `chat/ChatCanvas.tsx`, `chat/chatCanvasLayout.ts`, `chat/canvasStore.ts`, `settings/AppearanceSettingsPanel.tsx`, `settings/SettingsPanels.tsx`, `settings/settingsSearch.ts` and `settings/settingsSearch.test.ts`.
- Retire the patch when upstream offers equivalent alignment, clearance and transition behavior.

## 3. Design & Contracts

### Settings and measurements

`ClientSettingsSchema.chatAlignment` accepts `window`, `lane` and `canvas`. Missing values decode to `window`. The existing client settings store persists the choice. Appearance → Interface places Chat alignment below Chat width. Search, row reset and Reset to defaults cover the setting. The row reset leaves width unchanged.

Use the existing select, theme tokens and translation helpers. The owner window supplies viewport width. The canvas and probes supply positions, padding and effective maximum widths. No transcript or provider data enters the alignment engine.

### Geometry matrix

| Mode      | No inline card         | Inline Thread Details                                              | Split right panel             |
| --------- | ---------------------- | ------------------------------------------------------------------ | ----------------------------- |
| Window    | Center in owner window | Keep window center while clearance permits                         | Use Open lane                 |
| Open lane | Center in chat pane    | Equal gaps between the pane edge, chat and card when space permits | Use the remaining pane        |
| Canvas    | Center in canvas       | Clamp against the card                                             | Center in chat pane and clamp |

Missing viewport measurements fall back to Open lane. Respect measured padding (48px on desktop at the default scale) and 32px card clearance before centering. Comfortable and Wide cap at 46rem and 72rem. Full fills the available space. Keep static insets for floating previews and Full. For moving sidebars use live percentage expressions. When a card only fits at the wide endpoint, anchor to the settled geometry until it appears.

### Surface checklist

- **Applies** — Desktop, standalone web, remote and tunnel sessions use the same renderer. Check pop-outs independently, narrow mobile web, split panes, light and dark themes and Zen width overrides.
- **Applies** — Toggle the sidebar and Details both ways, drag across the padding boundary, change widths, reset one setting and restore all defaults.
- **Applies** — Reuse resize observations, disconnect listeners on unmount and avoid polling or continuous animation.
- **N/A** — Native mobile clients have separate layouts. All providers share this presentation. There are no new provider operations, agent tools, shortcuts or palette actions.

## 4. Implementation Slices

| Slice | Scope and owned paths                         | Verification                                            |
| ----- | --------------------------------------------- | ------------------------------------------------------- |
| S1    | Contracts and Settings files above            | Default, round trips, invalid value, search and resets  |
| S2    | Alignment module, canvas, store and chat view | Numeric invariants, previews and settled transitions    |
| S3    | Browser fixture and review                    | Actual transcript, composer and card bounds in Chromium |

## 5. Verification Plan

Exercise 1440, 1512, 1640, 1728 and 2560px windows with 0, 256, 360 and 440px sidebars, each chat width and both states of each panel. Include the 420px drag boundary and 390px mobile web. Check zero shift for Comfortable at 0 and 256px, card clearance, split centering and the equal-probe Wide to Full change.

```sh
PATH="/opt/homebrew/bin:$PATH" vp test run packages/contracts/src/settings.test.ts apps/web/src/components/chat/{chatCanvasAlignment,chatCanvasLayout,canvasStore}.test.ts apps/web/src/components/settings/settingsSearch.test.ts apps/web/src/reactCompilerCoverage.test.ts
PATH="/opt/homebrew/bin:$PATH" vp test run apps/web/src/components/chat/{ChatCanvasAlignment,ThreadDetailsCard}.browser.test.tsx
PATH="/opt/homebrew/bin:$PATH" vp run check <changed-paths>
./scripts/custom-boundaries.sh --verify-inventory
```

The coordinator reviews the combined diff, registers the inventory and plan index, and repeats the checks after integration. Walk the [experience-review.md](templates/experience-review.md) checklist with `PATH="/opt/homebrew/bin:$PATH" vp run dev:web` and the custom frontend. Verify the settings flow and panel motion before a signed build with `PATH="/opt/homebrew/bin:$PATH" ./scripts/local-rebuild.sh --build-only`. Leave the install swap for an approved quit.

## 6. Rollback & Maintenance

Select Canvas for the previous behavior. To remove the feature, revert its single commit, update the inventory in [AGENTS.override.md](../../../AGENTS.override.md) and archive the plan. Older clients ignore the extra preference. No database rollback is needed.
