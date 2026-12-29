import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatAlignment } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";
import { resolveChatCanvasModel, type ChatCanvasMeasurements } from "./canvasStore";
import { resolveAlignedChatLane, resolveChatLaneInsetEndCss } from "./chatCanvasAlignment";

const threadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("alignment"),
};
const anchors = ["window", "lane", "canvas"] as const;
const windows = [1440, 1512, 1640, 1728, 2560];

function model(
  chatAlignment: ChatAlignment,
  overrides: Partial<ChatCanvasMeasurements>,
  detailsCardInlineOpen = true,
  rightPanelOpen = false,
) {
  return resolveChatCanvasModel({
    chatAlignment,
    rightPanelOpen,
    detailsCardInlineOpen,
    threadRef,
    preview: null,
    detailsCardMeasurement: null,
    measurements: {
      width: 1440,
      height: 900,
      padding: 48,
      maxChatWidth: 736,
      maxHtmlPreviewWidth: 736,
      minChatWidth: 640,
      detailsCardWidth: 280,
      composerHeight: 180,
      timelineGutter: 0,
      findBar: null,
      ...overrides,
    },
  });
}

it.each(windows)(
  "preserves the comfortable window anchor across both toggles at %ipx",
  (viewportWidth) => {
    for (const canvasLeft of [0, 256]) {
      for (const details of [false, true]) {
        const { layout } = model(
          "window",
          { viewportWidth, canvasLeft, width: viewportWidth - canvasLeft },
          details,
        );
        expect(canvasLeft + layout.chat.left).toBe((viewportWidth - 736) / 2);
        expect(layout.chat.width).toBe(736);
      }
    }
  },
);

it.each(anchors)("keeps %s aligned at every supported width and panel combination", (alignment) => {
  for (const viewportWidth of windows) {
    for (const canvasLeft of [0, 256, 360, 440]) {
      for (const split of [false, true]) {
        const width = viewportWidth - canvasLeft - (split ? 360 : 0);
        for (const details of [false, true]) {
          for (const max of [736, 1152, "full"] as const) {
            const maxChatWidth = max === "full" ? width : max;
            const { layout, detailsCardPlacement } = model(
              alignment,
              {
                viewportWidth,
                canvasLeft,
                width,
                maxChatWidth,
                isFullWidth: max === "full",
              },
              details,
              split,
            );
            const { chat } = layout;
            const cardLeft = details && detailsCardPlacement ? detailsCardPlacement.x : null;
            const end = cardLeft === null ? width - 48 : cardLeft - 32;
            const expectedWidth = Math.min(maxChatWidth, end - 48);
            expect(chat.width).toBe(expectedWidth);
            expect(chat.left).toBeGreaterThanOrEqual(48);
            expect(chat.left + chat.width).toBeLessThanOrEqual(end);
            if (alignment === "canvas") {
              const left = Math.max(48, Math.min((width - expectedWidth) / 2, end - expectedWidth));
              expect(chat).toEqual({
                left,
                width: expectedWidth,
                insetStart: 0,
                insetEnd: Math.max(0, width - 2 * left - expectedWidth),
              });
            } else if (alignment === "lane" || split) {
              const rightGap = (cardLeft ?? width) - chat.left - chat.width;
              if (rightGap >= 48) expect(chat.left).toBe(rightGap);
              else expect(chat.left).toBe(48);
            } else {
              const center = (viewportWidth - chat.width) / 2 - canvasLeft;
              expect(chat.left).toBe(Math.max(48, Math.min(center, end - chat.width)));
            }
          }
        }
      }
    }
  }
});

it("caps window alignment to canvas center while a closing right panel leaves a right-edge gap", () => {
  expect(
    resolveAlignedChatLane({
      alignment: "window",
      containerWidth: 1200,
      normalWidth: 736,
      padding: 48,
      laneRight: 1152,
      detailsCardLeft: null,
      viewport: { width: 1440, canvasLeft: 0 },
    }),
  ).toEqual({ left: 232, width: 736, insetStart: 0, insetEnd: 0 });
  // A negative canvasLeft with no right-edge gap still preserves width via insetStart.
  expect(
    resolveAlignedChatLane({
      alignment: "window",
      containerWidth: 1200,
      normalWidth: 736,
      padding: 48,
      laneRight: 1152,
      detailsCardLeft: null,
      viewport: { width: 1100, canvasLeft: -100 },
    }),
  ).toEqual({ left: 282, width: 736, insetStart: 100, insetEnd: 0 });
});

it("does not jump left in window mode while a right panel animates closed without pending details", () => {
  for (const details of [false, true]) {
    for (const panelWidth of [600, 400, 256, 200, 56, 0]) {
      const width = 1728 - 256 - panelWidth;
      const { layout, chatLaneInsetEnd } = model(
        "window",
        { viewportWidth: 1728, canvasLeft: 256, width },
        details,
        false,
      );
      expect(layout.chat.insetStart).toBe(0);
      if (panelWidth === 200 && !details) {
        expect(layout.chat.left).toBe(240);
        expect(layout.chat.insetEnd).toBe(56);
        expect(chatLaneInsetEnd).toBe("max(0px, calc(100% - 1216px))");
      }
      if (panelWidth === 0) {
        expect(layout.chat.left).toBe(240);
        expect(layout.chat.insetEnd).toBe(256);
      }
    }
  }
});

it.each(anchors)("keeps a dragged floating preview clear of the %s column", (chatAlignment) => {
  for (const x of [12, 880, 1176]) {
    const { layout, chatLaneInsetEnd } = resolveChatCanvasModel({
      threadRef,
      chatAlignment,
      detailsCardInlineOpen: true,
      detailsCardMeasurement: { threadRef, width: 280, fullContentHeight: 300 },
      measurements: {
        width: 1512,
        height: 900,
        viewportWidth: 1768,
        canvasLeft: 256,
        padding: 48,
        maxChatWidth: 736,
        maxHtmlPreviewWidth: 1152,
        minChatWidth: 640,
        detailsCardWidth: 280,
        composerHeight: 180,
        timelineGutter: 0,
        findBar: null,
      },
      preview: {
        key: "browser:one",
        position: { x, y: 480 },
        width: 320,
        source: { width: 1600, height: 1000 },
      },
    });
    const { frame, chat } = layout;
    expect(chatLaneInsetEnd).toBe(`${chat.insetEnd}px`);
    expect(frame).not.toBeNull();
    expect(
      frame!.x + frame!.width + 12 <= chat.left || chat.left + chat.width + 12 <= frame!.x,
    ).toBe(true);
    expect(chat.left + chat.width).toBeLessThanOrEqual(1512 - 324);
  }
});

it("tracks the moving canvas origin until a sidebar collapse reveals the inline card", () => {
  for (const canvasLeft of [256, 128, 32]) {
    const measurements = {
      viewportWidth: 1440,
      canvasLeft,
      width: 1440 - canvasLeft,
      widestCanvasLeft: 0,
      widestWidth: 1440,
      narrowestWidth: 960,
    };
    const anchored = model("window", measurements);
    expect(anchored.detailsCardMode).toBe("popover");
    expect(anchored.chatLaneInsetEnd).toContain("calc(1440px - 100%)");
    expect(canvasLeft + anchored.layout.chat.left).toBe(352);
    expect(anchored.layout.chat.insetEnd).toBe(canvasLeft);
    const lane = model("lane", measurements);
    expect(lane.chatLaneInsetEnd).toBe("min(292px, max(0px, calc(100% - 832px)))");
    expect(lane.layout.chat.insetEnd).toBe(292);
    expect(lane.layout.chat.left).toBe((measurements.width - 292 - 736) / 2);
    expect(model("canvas", measurements).layout.chat.left).toBe((measurements.width - 736) / 2);
  }
});

it("never crushes chat width below minChatWidth when collapsing the sidebar in Open lane mode", () => {
  const compact = model("lane", {
    viewportWidth: 1200,
    canvasLeft: 256,
    width: 944,
    widestCanvasLeft: 0,
    widestWidth: 1200,
    narrowestWidth: 944,
  });
  expect(compact.detailsCardMode).toBe("popover");
  expect(compact.layout.chat.width).toBe(736);
  expect(compact.layout.chat.left).toBe(48);
  expect(compact.layout.chat.insetEnd).toBe(112);
  expect(compact.chatLaneInsetEnd).toBe("min(292px, max(0px, calc(100% - 832px)))");

  const wide = model("lane", {
    viewportWidth: 1440,
    canvasLeft: 540,
    width: 900,
    widestCanvasLeft: 0,
    widestWidth: 1440,
    narrowestWidth: 900,
    maxChatWidth: 1152,
  });
  expect(wide.layout.chat.width).toBe(804);
  expect(wide.layout.chat.left).toBe(48);
  expect(wide.layout.chat.insetEnd).toBe(0);
  expect(wide.chatLaneInsetEnd).toBe("min(292px, max(0px, calc(100% - 900px)))");
});

it.each(anchors)("pins %s to the settled lane as a right panel closes", (alignment) => {
  const dimensions = {
    viewportWidth: 1728,
    canvasLeft: 256,
    widestCanvasLeft: 256,
    widestWidth: 1472,
    narrowestWidth: 960,
  };
  for (const width of [1040, 1300, 1472]) {
    const { layout, chatLaneInsetEnd } = model(alignment, { ...dimensions, width });
    const settled = { window: 240, lane: 222, canvas: 368 }[alignment];
    const end = settled * 2 + 736;
    expect(layout.chat.left).toBe(Math.min((width - 736) / 2, settled));
    expect(layout.chat.insetEnd).toBe(Math.max(0, width - end));
    expect(chatLaneInsetEnd).toBe(`max(0px, calc(100% - ${end}px))`);
  }
});

it("emits finite unsigned CSS lengths for invalid or rounded measurements", () => {
  for (const insetEnd of [-0.0001, Infinity, NaN]) {
    expect(
      resolveChatLaneInsetEndCss(
        {
          alignment: "window",
          width: 1184,
          canvasLeft: 256,
          viewportWidth: 1440,
          rightPanelOpen: false,
          padding: 48,
          maxChatWidth: 736,
          isFullWidth: true,
          cardTotalWidth: 292,
        },
        { insetStart: 0, insetEnd },
        false,
        true,
      ),
    ).toBe("0px");
  }
});
