import { describe, expect, it } from "vitest";
import { clampDragDelta, isInteractiveDragTarget, type RectLike } from "./useDraggable";

const BOUNDS: RectLike = {
  left: 0,
  top: 0,
  right: 800,
  bottom: 600,
  width: 800,
  height: 600,
};

function makeRect(left: number, top: number, width: number, height: number): RectLike {
  return { left, top, right: left + width, bottom: top + height, width, height };
}

describe("useDraggable helpers", () => {
  it("allows movement within bounds", () => {
    const start = makeRect(200, 150, 200, 120);
    expect(clampDragDelta(start, BOUNDS, 45, -30, 8)).toEqual({ x: 45, y: -30 });
  });

  it("clamps movement at all four edges respecting margin", () => {
    const start = makeRect(200, 150, 200, 120);
    expect(clampDragDelta(start, BOUNDS, -500, -500, 8)).toEqual({ x: -192, y: -142 });
    expect(clampDragDelta(start, BOUNDS, 600, 600, 8)).toEqual({ x: 392, y: 322 });
  });

  it("keeps a visible handle strip when element exceeds bounds", () => {
    const tall = makeRect(50, 20, 900, 700);
    // width 900 > 800: keepVisible=64 => minDx = 0+64-950=-886, maxDx = 800-64-50=686
    // height 700 > 600: keepVisible=56 => minDy = 0+56-720=-664, maxDy = 600-56-20=524
    expect(clampDragDelta(tall, BOUNDS, -1200, -1000, 8)).toEqual({ x: -886, y: -664 });
    expect(clampDragDelta(tall, BOUNDS, 1200, 1000, 8)).toEqual({ x: 686, y: 524 });
  });

  it("detects interactive targets via closest()", () => {
    expect(isInteractiveDragTarget(null)).toBe(false);
    expect(isInteractiveDragTarget({ closest: () => ({}) } as unknown as EventTarget)).toBe(true);
    expect(isInteractiveDragTarget({ closest: () => null } as unknown as EventTarget)).toBe(false);
  });
});
