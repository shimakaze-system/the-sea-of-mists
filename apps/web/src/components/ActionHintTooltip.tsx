import React, { useEffect, useLayoutEffect, useRef, useState } from "react";

export type HintPlacement = "top" | "bottom" | "left" | "right";

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export function computeActionHintPosition(
  anchor: RectLike,
  tip: { width: number; height: number },
  viewport: { width: number; height: number },
  preferred: HintPlacement = "top",
  gap = 8,
  margin = 8,
): { left: number; top: number } {
  const clamp = (val: number, min: number, max: number) =>
    max < min ? min : Math.min(max, Math.max(min, val));

  let placement: HintPlacement = preferred;
  const fitsTop = anchor.top - gap - tip.height >= margin;
  const fitsBottom = anchor.bottom + gap + tip.height <= viewport.height - margin;
  const fitsLeft = anchor.left - gap - tip.width >= margin;
  const fitsRight = anchor.right + gap + tip.width <= viewport.width - margin;

  if (placement === "top" && !fitsTop && fitsBottom) placement = "bottom";
  else if (placement === "bottom" && !fitsBottom && fitsTop) placement = "top";
  else if (placement === "left" && !fitsLeft && fitsRight) placement = "right";
  else if (placement === "right" && !fitsRight && fitsLeft) placement = "left";

  let left: number;
  let top: number;

  if (placement === "top") {
    left = anchor.left + anchor.width / 2 - tip.width / 2;
    top = anchor.top - gap - tip.height;
  } else if (placement === "bottom") {
    left = anchor.left + anchor.width / 2 - tip.width / 2;
    top = anchor.bottom + gap;
  } else if (placement === "left") {
    left = anchor.left - gap - tip.width;
    top = anchor.top + anchor.height / 2 - tip.height / 2;
  } else {
    left = anchor.right + gap;
    top = anchor.top + anchor.height / 2 - tip.height / 2;
  }

  return {
    left: clamp(left, margin, viewport.width - tip.width - margin),
    top: clamp(top, margin, viewport.height - tip.height - margin),
  };
}

export function buildSelectHint<K extends string>(
  header: string,
  keys: readonly K[],
  current: K,
  labels: Record<string, string>,
  descriptions: Record<K, string>,
): string {
  const lines = [header];
  for (const key of keys) {
    const marker = key === current ? "▶" : "•";
    const label = labels[key] ?? key;
    lines.push(`${marker} ${label}：${descriptions[key]}`);
  }
  return lines.join("\n");
}

interface ActiveHint {
  el: HTMLElement;
  body: string;
  title?: string;
  tag?: string;
  placement: HintPlacement;
}

const VALID_PLACEMENTS = new Set<HintPlacement>(["top", "bottom", "left", "right"]);

function readHintFromElement(el: HTMLElement): ActiveHint | null {
  const body = el.getAttribute("data-hint")?.trim();
  if (!body) return null;
  const rawPos = el.getAttribute("data-hint-pos") as HintPlacement | null;
  const placement: HintPlacement = rawPos && VALID_PLACEMENTS.has(rawPos) ? rawPos : "top";
  const title = el.getAttribute("data-hint-title")?.trim() || undefined;
  const tag = el.getAttribute("data-hint-tag")?.trim() || undefined;
  return { el, body, title, tag, placement };
}

export const ActionHintTooltip: React.FC = () => {
  const [active, setActive] = useState<ActiveHint | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const activeElRef = useRef<HTMLElement | null>(null);
  const openTimerRef = useRef<number | null>(null);
  const suppressedHostRef = useRef<HTMLElement | null>(null);

  const clearTimer = () => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
  };

  const hideNow = () => {
    clearTimer();
    activeElRef.current = null;
    setActive(null);
    setCoords(null);
  };

  useEffect(() => {
    const resolveHost = (clientX: number, clientY: number, fallback: EventTarget | null): HTMLElement | null => {
      const topEl = document.elementFromPoint(clientX, clientY);
      const node = topEl instanceof Element ? topEl : fallback instanceof Element ? fallback : null;
      return node?.closest<HTMLElement>("[data-hint]") ?? null;
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const host = resolveHost(e.clientX, e.clientY, e.target);

      if (suppressedHostRef.current && host !== suppressedHostRef.current) {
        suppressedHostRef.current = null;
      }
      if (!host || host === suppressedHostRef.current) {
        if (activeElRef.current !== null || openTimerRef.current !== null) {
          hideNow();
        }
        return;
      }

      const next = readHintFromElement(host);
      if (!next) {
        hideNow();
        return;
      }

      if (activeElRef.current === host) {
        setActive((prev) =>
          prev &&
          prev.body === next.body &&
          prev.title === next.title &&
          prev.tag === next.tag &&
          prev.placement === next.placement
            ? prev
            : next,
        );
        return;
      }

      const isSwitch = activeElRef.current !== null;
      clearTimer();
      if (isSwitch) {
        activeElRef.current = host;
        setActive(next);
      } else {
        openTimerRef.current = window.setTimeout(() => {
          openTimerRef.current = null;
          activeElRef.current = host;
          setActive(next);
        }, 90);
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      const selectEl = target?.closest("select");
      if (selectEl) {
        const host = selectEl.closest<HTMLElement>("[data-hint]");
        if (host) suppressedHostRef.current = host;
      }
      hideNow();
    };

    const onChange = (e: Event) => {
      if (suppressedHostRef.current && e.target instanceof Node && suppressedHostRef.current.contains(e.target)) {
        suppressedHostRef.current = null;
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (suppressedHostRef.current) {
        suppressedHostRef.current = null;
      }
      if (e.key === "Escape") {
        hideNow();
      }
    };

    const onPointerOutWindow = (e: PointerEvent) => {
      if (!e.relatedTarget) {
        suppressedHostRef.current = null;
        hideNow();
      }
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("change", onChange, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("wheel", hideNow, { passive: true, capture: true });
    window.addEventListener("scroll", hideNow, { passive: true, capture: true });
    window.addEventListener("blur", hideNow);
    window.addEventListener("pointerout", onPointerOutWindow);

    return () => {
      clearTimer();
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("change", onChange, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("wheel", hideNow, true);
      window.removeEventListener("scroll", hideNow, true);
      window.removeEventListener("blur", hideNow);
      window.removeEventListener("pointerout", onPointerOutWindow);
    };
  }, []);

  useLayoutEffect(() => {
    if (!active || !tipRef.current) return;
    if (!active.el.isConnected) {
      hideNow();
      return;
    }
    const anchor = active.el.getBoundingClientRect();
    const tipRect = tipRef.current.getBoundingClientRect();
    const nextPos = computeActionHintPosition(
      anchor,
      { width: tipRect.width, height: tipRect.height },
      { width: window.innerWidth, height: window.innerHeight },
      active.placement,
      8,
      8,
    );
    setCoords(nextPos);
  }, [active]);

  if (!active) return null;

  return (
    <div
      ref={tipRef}
      role="tooltip"
      className="action-hint-tooltip"
      style={
        coords
          ? { left: coords.left, top: coords.top, visibility: "visible" }
          : { left: 0, top: 0, visibility: "hidden" }
      }
    >
      {(active.title || active.tag) && (
        <div className="action-hint-tooltip-header">
          {active.title && <span className="action-hint-tooltip-title">{active.title}</span>}
          {active.tag && <span className="action-hint-tooltip-tag">{active.tag}</span>}
        </div>
      )}
      <div className="action-hint-tooltip-body">{active.body}</div>
    </div>
  );
};
