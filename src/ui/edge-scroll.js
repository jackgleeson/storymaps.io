// Storymaps.io — AGPL-3.0 — see LICENCE for details
// How fast the story map scrolls when the pointer nears an edge of it, while dragging cards or
// steps and while drawing a selection range. The closer to the edge, the faster.

const ZONE = 80;
const MAX_SPEED = 30; // px per frame at (or past) the edge

const edgeSpeed = (distance) => distance >= ZONE
    ? 0
    : Math.ceil(MAX_SPEED * Math.min(1, 1 - distance / ZONE));

// How far to scroll this frame, for a pointer at x, y and the rectangle of the story map area
export const edgeScroll = (rect, x, y) => ({
    dx: edgeSpeed(rect.right - x) - edgeSpeed(x - rect.left),
    dy: edgeSpeed(rect.bottom - y) - edgeSpeed(y - rect.top),
});
