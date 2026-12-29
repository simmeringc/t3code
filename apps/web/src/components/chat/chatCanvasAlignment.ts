import type { ChatAlignment } from "@t3tools/contracts/settings";

export const DETAILS_CARD_CLEARANCE = 32;

/** Coordinates in the window that owns the canvas, including a thread pop-out. */
export interface ChatCanvasViewport {
  readonly width: number;
  readonly canvasLeft: number;
}

/** Move the center by padding one side while preserving the entire measured column. */
export function resolveAlignedChatLane({
  alignment,
  containerWidth,
  normalWidth,
  padding,
  laneRight,
  detailsCardLeft,
  viewport,
}: {
  alignment: ChatAlignment;
  containerWidth: number;
  normalWidth: number;
  padding: number;
  laneRight: number;
  detailsCardLeft: number | null;
  viewport: ChatCanvasViewport | null;
}) {
  const maxLeft = Math.max(padding, laneRight - normalWidth);
  const canvasCenterLeft = (containerWidth - normalWidth) / 2;
  const laneCenterLeft =
    detailsCardLeft === null ? canvasCenterLeft : (detailsCardLeft - normalWidth) / 2;
  const windowDesiredLeft = (() => {
    if (!viewport || viewport.width <= 0) return laneCenterLeft;
    const windowCenterLeft = (viewport.width - normalWidth) / 2 - viewport.canvasLeft;
    // While a right panel animates closed, keep chat from leaning rightward into it.
    const rightEdgeGap = Math.max(0, viewport.width - (viewport.canvasLeft + containerWidth));
    return rightEdgeGap > 1 ? Math.min(canvasCenterLeft, windowCenterLeft) : windowCenterLeft;
  })();
  const desiredLeft =
    alignment === "canvas"
      ? canvasCenterLeft
      : alignment === "window"
        ? windowDesiredLeft
        : laneCenterLeft;
  const left = Math.max(padding, Math.min(desiredLeft, maxLeft));
  const delta = containerWidth - left * 2 - normalWidth;
  return {
    left,
    width: normalWidth,
    insetStart: delta < 0 ? -delta : 0,
    insetEnd: delta > 0 ? delta : 0,
  };
}

export interface LaneGeometry {
  readonly alignment: ChatAlignment;
  readonly rightPanelOpen: boolean;
  readonly width: number;
  readonly canvasLeft: number;
  readonly viewportWidth: number;
  readonly maxChatWidth: number;
  readonly padding: number;
  readonly isFullWidth: boolean;
  /** Includes the outer gap between the card and the canvas edge. */
  readonly cardTotalWidth: number;
}

const px = (n: number) => `${Math.max(0, Number.isFinite(n) ? Number(n.toFixed(3)) : 0)}px`;

function windowInset(anchorEnd: number, minLaneSpan: number) {
  return `clamp(0px, calc(${px(anchorEnd)} - 100%), max(0px, calc(100% - ${px(minLaneSpan)})))`;
}

function laneInset({ cardTotalWidth, padding, maxChatWidth }: LaneGeometry) {
  const clearance = Math.max(0, cardTotalWidth + DETAILS_CARD_CLEARANCE - padding);
  const maxInset = Math.max(cardTotalWidth, clearance);
  const minSpan = maxChatWidth + 2 * padding;
  return {
    css: `max(${px(clearance)}, min(${px(maxInset)}, calc(100% - ${px(minSpan)})))`,
    at: (width: number) => Math.max(clearance, Math.min(maxInset, width - minSpan)),
  };
}

/** Percentages follow the live sidebar width between resize observer deliveries. */
export function resolveChatLaneInsetEndCss(
  geometry: LaneGeometry,
  { insetStart, insetEnd }: { insetStart: number; insetEnd: number },
  hasPreview: boolean,
  hasDetailsCard: boolean,
) {
  const {
    alignment,
    rightPanelOpen,
    width,
    canvasLeft,
    viewportWidth,
    maxChatWidth,
    padding,
    isFullWidth,
    cardTotalWidth,
  } = geometry;
  if (hasPreview || insetStart > 0 || isFullWidth || maxChatWidth <= 0) return px(insetEnd);
  if (alignment === "window" && !rightPanelOpen && viewportWidth > 0) {
    const cardRightZone = cardTotalWidth + DETAILS_CARD_CLEARANCE;
    const cardClearanceInset = Math.max(0, cardRightZone - padding);
    const clearanceTriggerWidth = maxChatWidth + 2 * cardRightZone;
    const targetWindowLeft = hasDetailsCard
      ? Math.min((viewportWidth - maxChatWidth) / 2, viewportWidth - cardRightZone - maxChatWidth)
      : (viewportWidth - maxChatWidth) / 2;
    const rightEdgeGap = Math.max(0, viewportWidth - (canvasLeft + width));
    if (rightEdgeGap > 1) {
      // Right panel is closing while canvasLeft is fixed; grow insetEnd with 100%.
      const settledLeftInCanvas = Math.max(padding, targetWindowLeft - canvasLeft);
      const laneEnd = settledLeftInCanvas * 2 + maxChatWidth;
      const closingInset = `max(0px, calc(100% - ${px(laneEnd)}))`;
      if (!hasDetailsCard) return closingInset;
      return `max(min(${px(cardClearanceInset)}, max(0px, calc(${px(clearanceTriggerWidth)} - 100%))), ${closingInset})`;
    }
    const minLaneSpan = maxChatWidth + 2 * padding;
    if (!hasDetailsCard) return windowInset(viewportWidth, minLaneSpan);
    const anchorEnd = Math.max(0, 2 * (viewportWidth - targetWindowLeft) - maxChatWidth);
    return `max(min(${px(cardClearanceInset)}, max(0px, calc(${px(clearanceTriggerWidth)} - 100%))), ${windowInset(anchorEnd, minLaneSpan)})`;
  }
  if (hasDetailsCard && (alignment === "lane" || (alignment === "window" && rightPanelOpen))) {
    return laneInset(geometry).css;
  }
  return px(insetEnd);
}

interface SettledTransition {
  readonly width: number;
  readonly canvasLeft: number;
  readonly widestCanvasLeft: number;
  readonly settledLeft: number;
  readonly chatWidth: number;
}

/** Keep the numeric model and CSS on the same anchor until the card can appear inline. */
export function resolveSettledTransitionInsetEndCss(
  geometry: LaneGeometry,
  { width, canvasLeft, widestCanvasLeft, settledLeft, chatWidth }: SettledTransition,
) {
  const {
    alignment,
    viewportWidth,
    rightPanelOpen,
    isFullWidth,
    maxChatWidth,
    padding,
    cardTotalWidth,
  } = geometry;
  const sidebarClosing = !rightPanelOpen && widestCanvasLeft < canvasLeft - 1;
  if (sidebarClosing && !isFullWidth && maxChatWidth > 0) {
    if (alignment === "window" && viewportWidth > 0) {
      const settledWindowLeft = widestCanvasLeft + settledLeft;
      const anchorEnd = Math.max(0, 2 * (viewportWidth - settledWindowLeft) - chatWidth);
      const minLaneSpan = chatWidth + 2 * padding;
      return {
        css: windowInset(anchorEnd, minLaneSpan),
        insetEnd: Math.max(0, Math.min(anchorEnd - width, width - minLaneSpan)),
      };
    }
    if (alignment === "lane") {
      // Card is not mounted yet, so cap its reserved inset at available slack above chatWidth.
      const maxInset = Math.max(
        cardTotalWidth,
        Math.max(0, cardTotalWidth + DETAILS_CARD_CLEARANCE - padding),
      );
      const minLaneSpan = chatWidth + 2 * padding;
      return {
        css: `min(${px(maxInset)}, max(0px, calc(100% - ${px(minLaneSpan)})))`,
        insetEnd: Math.min(maxInset, Math.max(0, width - minLaneSpan)),
      };
    }
  }
  const laneEnd = settledLeft * 2 + chatWidth;
  return {
    css: `max(0px, calc(100% - ${px(laneEnd)}))`,
    insetEnd: Math.max(0, width - laneEnd),
  };
}

/** A pending card can leave less room than the normal column, even before it mounts. */
export function resolveSettledTransitionLane(
  geometry: LaneGeometry,
  transition: SettledTransition & { readonly htmlPreviewWidth: number },
) {
  const { padding } = geometry;
  const { width, chatWidth, htmlPreviewWidth } = transition;
  const { css, insetEnd } = resolveSettledTransitionInsetEndCss(geometry, transition);
  const laneWidth = Math.max(0, Math.min(chatWidth, width - insetEnd - 2 * padding));
  const left = Math.max(padding, (width - insetEnd - laneWidth) / 2);
  const previewWidth = htmlPreviewWidth === chatWidth ? laneWidth : htmlPreviewWidth;
  const previewLeft = Math.min(
    width - padding - previewWidth,
    left + (laneWidth - previewWidth) / 2,
  );
  return {
    chat: { left, width: laneWidth, insetStart: 0, insetEnd },
    htmlPreview: { left: Math.max(padding, previewLeft), width: previewWidth },
    chatLaneInsetEnd: css,
  };
}
