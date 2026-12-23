type Point = { x: number; y: number };

const EDGE_ZONE = 48;
const EDGE_SPEED = 600;

/**
 * Scrolls a list while a drag is held near or past its top or bottom edge. `onScroll` runs after each
 * step, because the rows move under a still pointer.
 */
export function createSidebarEdgeScroll(viewport: Element, startY: number, onScroll?: () => void) {
  let point: Point = { x: 0, y: startY };
  // A row picked up near an edge must not scroll until the pointer heads for that edge.
  let headedUp = false;
  let headedDown = false;
  let frame: number | null = null;
  let previousTime: number | null = null;
  let position = 0;

  const velocity = () => {
    const bounds = viewport.getBoundingClientRect();
    const zone = Math.min(EDGE_ZONE, bounds.height / 4);
    const up = headedUp ? bounds.top + zone - point.y : 0;
    const down = headedDown ? point.y - (bounds.bottom - zone) : 0;
    const depth = up > 0 ? -up : Math.max(0, down);
    return EDGE_SPEED * Math.max(-2, Math.min(2, depth / zone));
  };
  const stop = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    previousTime = null;
  };
  const step = (time: number) => {
    frame = null;
    const speed = velocity();
    const limit = speed < 0 ? 0 : viewport.scrollHeight - viewport.clientHeight;
    const remaining = Math.abs(limit - viewport.scrollTop);
    if (speed === 0 || remaining < 1) return stop();
    const distance = (speed * Math.min(50, time - (previousTime ?? time))) / 1000;
    previousTime = time;
    // The browser also scrolls near the edges of a native drag. Keep the farther of the two.
    position =
      speed < 0
        ? Math.max(limit, Math.min(position + distance, viewport.scrollTop))
        : Math.min(limit, Math.max(position + distance, viewport.scrollTop));
    viewport.scrollTop = position;
    frame = requestAnimationFrame(step);
    onScroll?.();
  };
  return {
    move(next: Point) {
      headedUp ||= next.y < point.y;
      headedDown ||= next.y > point.y;
      point = next;
      if (frame !== null || velocity() === 0) return;
      position = viewport.scrollTop;
      frame = requestAnimationFrame(step);
    },
    stop,
  };
}

/** Runs edge scrolling for one native drag of a row, until that drag ends. */
export function edgeScrollNativeDrag(row: Element, startY: number) {
  const viewport = row.closest('[data-slot="scroll-area-viewport"]');
  if (!viewport) return;
  const { ownerDocument } = row;
  const scroll = createSidebarEdgeScroll(viewport, startY);
  const over = ({ clientX: x, clientY: y }: DragEvent) => {
    const bounds = viewport.getBoundingClientRect();
    if (x < bounds.left || x > bounds.right) scroll.stop();
    else scroll.move({ x, y });
  };
  // Moving onto a new element fires dragenter in place of that move's dragover.
  const moves = ["dragenter", "dragover"] as const;
  // A row removed mid-drag fires its dragend outside the document. Pointer events resume after a drag.
  const ends = ["dragend", "drop", "pointermove", "pointerdown"] as const;
  const end = () => {
    scroll.stop();
    for (const type of moves) ownerDocument.removeEventListener(type, over, true);
    for (const type of ends) ownerDocument.removeEventListener(type, end, true);
  };
  for (const type of moves) ownerDocument.addEventListener(type, over, true);
  for (const type of ends) ownerDocument.addEventListener(type, end, true);
}
