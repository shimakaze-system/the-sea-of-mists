import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface DragOffset {
  x: number;
  y: number;
}

const INTERACTIVE_SELECTOR =
  'button, input, select, textarea, a, label, [role="button"], [data-no-drag="true"]';

export function isInteractiveDragTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { closest?: (selector: string) => unknown };
  if (typeof el.closest !== "function") return false;
  return el.closest(INTERACTIVE_SELECTOR) !== null;
}

export function clampDragDelta(
  startRect: RectLike,
  boundsRect: RectLike,
  dx: number,
  dy: number,
  margin = 4,
): DragOffset {
  let clampedX = dx;
  if (startRect.width <= boundsRect.width - margin * 2) {
    const minDx = boundsRect.left + margin - startRect.left;
    const maxDx = boundsRect.right - margin - startRect.right;
    clampedX = Math.max(minDx, Math.min(maxDx, dx));
  } else {
    const keepVisible = Math.min(64, startRect.width);
    const minDx = boundsRect.left + keepVisible - startRect.right;
    const maxDx = boundsRect.right - keepVisible - startRect.left;
    clampedX = Math.max(minDx, Math.min(maxDx, dx));
  }

  let clampedY = dy;
  if (startRect.height <= boundsRect.height - margin * 2) {
    const minDy = boundsRect.top + margin - startRect.top;
    const maxDy = boundsRect.bottom - margin - startRect.bottom;
    clampedY = Math.max(minDy, Math.min(maxDy, dy));
  } else {
    const keepVisible = Math.min(56, startRect.height);
    const minDy = boundsRect.top + keepVisible - startRect.bottom;
    const maxDy = boundsRect.bottom - keepVisible - startRect.top;
    clampedY = Math.max(minDy, Math.min(maxDy, dy));
  }

  return { x: Math.round(clampedX), y: Math.round(clampedY) };
}

export interface UseDraggableOptions {
  boundsRef?: React.RefObject<HTMLElement | null>;
  resetKey?: unknown;
  baseTransform?: string;
  margin?: number;
}

export function useDraggable<T extends HTMLElement = HTMLDivElement>(
  options?: UseDraggableOptions,
) {
  const boundsRef = options?.boundsRef;
  const resetKey = options?.resetKey;
  const baseTransform = options?.baseTransform;
  const margin = options?.margin ?? 4;

  const elementRef = useRef<T | null>(null);
  const [offset, setOffset] = useState<DragOffset>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const offsetRef = useRef<DragOffset>({ x: 0, y: 0 });
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    offsetRef.current = offset;
  }, [offset]);

  useEffect(() => {
    setOffset({ x: 0, y: 0 });
    offsetRef.current = { x: 0, y: 0 };
  }, [resetKey]);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  const reset = useCallback(() => {
    setOffset({ x: 0, y: 0 });
    offsetRef.current = { x: 0, y: 0 };
  }, []);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      if (isInteractiveDragTarget(e.target)) return;
      const el = elementRef.current;
      if (!el) return;

      e.stopPropagation();
      e.preventDefault();

      cleanupRef.current?.();

      const startX = e.clientX;
      const startY = e.clientY;
      const originOffset = offsetRef.current;
      const startRect = el.getBoundingClientRect();
      const boundsRect: RectLike = boundsRef?.current
        ? boundsRef.current.getBoundingClientRect()
        : {
            left: 0,
            top: 0,
            right: window.innerWidth,
            bottom: window.innerHeight,
            width: window.innerWidth,
            height: window.innerHeight,
          };

      setIsDragging(true);

      const handleMove = (moveEvent: PointerEvent) => {
        const rawDx = moveEvent.clientX - startX;
        const rawDy = moveEvent.clientY - startY;
        const delta = clampDragDelta(startRect, boundsRect, rawDx, rawDy, margin);
        const next = { x: originOffset.x + delta.x, y: originOffset.y + delta.y };
        offsetRef.current = next;
        setOffset(next);
      };

      const finish = () => {
        window.removeEventListener("pointermove", handleMove);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        cleanupRef.current = null;
        setIsDragging(false);
      };

      cleanupRef.current = finish;
      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
    },
    [boundsRef, margin],
  );

  const hasOffset = offset.x !== 0 || offset.y !== 0;
  const transform = baseTransform
    ? `${baseTransform} translate3d(${offset.x}px, ${offset.y}px, 0)`
    : hasOffset
      ? `translate3d(${offset.x}px, ${offset.y}px, 0)`
      : undefined;

  const style: React.CSSProperties = transform
    ? { transform, userSelect: isDragging ? "none" : undefined }
    : isDragging
      ? { userSelect: "none" }
      : {};

  return {
    elementRef,
    offset,
    isDragging,
    reset,
    style,
    handleProps: { onPointerDown },
  };
}
