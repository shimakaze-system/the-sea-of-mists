import React from "react";
import type { WeatherKind } from "@som/protocol";

export type PixelIconName =
  | "fire"
  | "plane"
  | "sun"
  | "twilight"
  | "moon"
  | "mist"
  | "fog"
  | "rain"
  | "rough"
  | "timer"
  | "warn"
  | "check"
  | "cross"
  | "star"
  | "shipMark";

export interface PixelRect {
  x: number;
  y: number;
  w?: number;
  h?: number;
}

/**
 * Pure integer-grid 12x12 pixel icon bitmaps (shape-rendering="crispEdges").
 * Kept strictly monochromatic (fill="currentColor") so every icon adapts
 * cleanly to MOD (obsidian/amber) and pure 1-bit MONO themes.
 */
export const PIXEL_ICON_RECTS: Record<PixelIconName, readonly PixelRect[]> = {
  fire: [
    { x: 5, y: 1, w: 2, h: 1 },
    { x: 4, y: 2, w: 3, h: 1 },
    { x: 6, y: 3, w: 2, h: 1 },
    { x: 3, y: 3, w: 2, h: 2 },
    { x: 7, y: 4, w: 2, h: 2 },
    { x: 2, y: 5, w: 2, h: 4 },
    { x: 8, y: 6, w: 2, h: 3 },
    { x: 4, y: 5, w: 1, h: 2 },
    { x: 3, y: 9, w: 6, h: 1 },
    { x: 4, y: 10, w: 4, h: 1 },
    { x: 5, y: 7, w: 2, h: 2 },
  ],
  plane: [
    { x: 5, y: 1, w: 2, h: 10 },
    { x: 4, y: 3, w: 4, h: 1 },
    { x: 1, y: 4, w: 10, h: 2 },
    { x: 2, y: 6, w: 2, h: 1 },
    { x: 8, y: 6, w: 2, h: 1 },
    { x: 3, y: 9, w: 6, h: 1 },
  ],
  sun: [
    { x: 5, y: 1, w: 2, h: 1 },
    { x: 5, y: 10, w: 2, h: 1 },
    { x: 1, y: 5, w: 1, h: 2 },
    { x: 10, y: 5, w: 1, h: 2 },
    { x: 2, y: 2, w: 1, h: 1 },
    { x: 9, y: 2, w: 1, h: 1 },
    { x: 2, y: 9, w: 1, h: 1 },
    { x: 9, y: 9, w: 1, h: 1 },
    { x: 4, y: 3, w: 4, h: 6 },
    { x: 3, y: 4, w: 6, h: 4 },
  ],
  twilight: [
    { x: 5, y: 2, w: 2, h: 1 },
    { x: 2, y: 4, w: 1, h: 1 },
    { x: 9, y: 4, w: 1, h: 1 },
    { x: 4, y: 4, w: 4, h: 3 },
    { x: 3, y: 5, w: 6, h: 2 },
    { x: 1, y: 7, w: 10, h: 1 },
    { x: 2, y: 9, w: 8, h: 1 },
  ],
  moon: [
    { x: 5, y: 1, w: 3, h: 1 },
    { x: 3, y: 2, w: 3, h: 1 },
    { x: 2, y: 3, w: 3, h: 2 },
    { x: 2, y: 5, w: 2, h: 3 },
    { x: 3, y: 8, w: 2, h: 1 },
    { x: 4, y: 9, w: 4, h: 1 },
    { x: 8, y: 8, w: 1, h: 1 },
    { x: 4, y: 10, w: 4, h: 1 },
    { x: 9, y: 2, w: 1, h: 1 },
  ],
  mist: [
    { x: 1, y: 3, w: 7, h: 1 },
    { x: 3, y: 5, w: 8, h: 1 },
    { x: 1, y: 7, w: 6, h: 1 },
    { x: 4, y: 9, w: 7, h: 1 },
  ],
  fog: [
    { x: 1, y: 2, w: 10, h: 1 },
    { x: 2, y: 4, w: 8, h: 1 },
    { x: 1, y: 6, w: 10, h: 1 },
    { x: 3, y: 8, w: 7, h: 1 },
    { x: 1, y: 10, w: 9, h: 1 },
  ],
  rain: [
    { x: 3, y: 1, w: 5, h: 1 },
    { x: 2, y: 2, w: 8, h: 2 },
    { x: 1, y: 4, w: 10, h: 1 },
    { x: 2, y: 6, w: 1, h: 2 },
    { x: 5, y: 7, w: 1, h: 2 },
    { x: 8, y: 6, w: 1, h: 2 },
    { x: 3, y: 9, w: 1, h: 2 },
    { x: 7, y: 9, w: 1, h: 2 },
  ],
  rough: [
    { x: 2, y: 3, w: 2, h: 1 },
    { x: 7, y: 3, w: 2, h: 1 },
    { x: 1, y: 4, w: 1, h: 1 },
    { x: 4, y: 4, w: 3, h: 1 },
    { x: 9, y: 4, w: 2, h: 1 },
    { x: 2, y: 7, w: 2, h: 1 },
    { x: 7, y: 7, w: 2, h: 1 },
    { x: 1, y: 8, w: 1, h: 1 },
    { x: 4, y: 8, w: 3, h: 1 },
    { x: 9, y: 8, w: 2, h: 1 },
  ],
  timer: [
    { x: 4, y: 1, w: 4, h: 1 },
    { x: 5, y: 2, w: 2, h: 1 },
    { x: 3, y: 3, w: 6, h: 1 },
    { x: 2, y: 4, w: 1, h: 5 },
    { x: 9, y: 4, w: 1, h: 5 },
    { x: 3, y: 9, w: 6, h: 1 },
    { x: 5, y: 5, w: 1, h: 3 },
    { x: 6, y: 7, w: 2, h: 1 },
  ],
  warn: [
    { x: 5, y: 1, w: 2, h: 2 },
    { x: 4, y: 3, w: 1, h: 2 },
    { x: 7, y: 3, w: 1, h: 2 },
    { x: 3, y: 5, w: 1, h: 2 },
    { x: 8, y: 5, w: 1, h: 2 },
    { x: 2, y: 7, w: 1, h: 2 },
    { x: 9, y: 7, w: 1, h: 2 },
    { x: 1, y: 9, w: 10, h: 2 },
    { x: 5, y: 4, w: 2, h: 3 },
    { x: 5, y: 8, w: 2, h: 1 },
  ],
  check: [
    { x: 9, y: 2, w: 2, h: 2 },
    { x: 7, y: 4, w: 2, h: 2 },
    { x: 5, y: 6, w: 2, h: 2 },
    { x: 3, y: 8, w: 2, h: 2 },
    { x: 1, y: 6, w: 2, h: 2 },
  ],
  cross: [
    { x: 2, y: 2, w: 2, h: 2 },
    { x: 8, y: 2, w: 2, h: 2 },
    { x: 4, y: 4, w: 4, h: 4 },
    { x: 2, y: 8, w: 2, h: 2 },
    { x: 8, y: 8, w: 2, h: 2 },
  ],
  star: [
    { x: 5, y: 1, w: 2, h: 2 },
    { x: 4, y: 3, w: 4, h: 1 },
    { x: 1, y: 4, w: 10, h: 2 },
    { x: 3, y: 6, w: 6, h: 2 },
    { x: 2, y: 8, w: 3, h: 2 },
    { x: 7, y: 8, w: 3, h: 2 },
    { x: 1, y: 10, w: 2, h: 1 },
    { x: 9, y: 10, w: 2, h: 1 },
  ],
  shipMark: [
    { x: 5, y: 1, w: 2, h: 2 },
    { x: 4, y: 3, w: 4, h: 2 },
    { x: 2, y: 5, w: 8, h: 1 },
    { x: 1, y: 6, w: 10, h: 2 },
    { x: 2, y: 8, w: 8, h: 1 },
    { x: 1, y: 10, w: 3, h: 1 },
    { x: 5, y: 10, w: 3, h: 1 },
    { x: 9, y: 10, w: 2, h: 1 },
  ],
};

// Carve out inner exclamation mark from warn triangle so it reads sharply at 12px
const WARN_CUTOUTS: readonly PixelRect[] = [
  { x: 5, y: 4, w: 2, h: 3 },
  { x: 5, y: 8, w: 2, h: 1 },
];

export const PIXEL_ICON_NAMES = Object.keys(PIXEL_ICON_RECTS) as PixelIconName[];

export function weatherToPixelIcon(
  weather: WeatherKind | string,
  timeOfDay: "Day" | "Twilight" | "Night" | string = "Day",
): PixelIconName {
  if (timeOfDay === "Night" || weather === "Night") return "moon";
  switch (weather) {
    case "Clear":
      return timeOfDay === "Twilight" ? "twilight" : "sun";
    case "LightMist":
      return "mist";
    case "DenseFog":
      return "fog";
    case "Rain":
      return "rain";
    case "Rough":
      return "rough";
    default:
      return timeOfDay === "Twilight" ? "twilight" : "sun";
  }
}

interface PixelIconProps {
  name: PixelIconName;
  size?: number;
  className?: string;
  title?: string;
  style?: React.CSSProperties;
}

export const PixelIcon: React.FC<PixelIconProps> = ({
  name,
  size = 12,
  className = "",
  title,
  style,
}) => {
  const rects = PIXEL_ICON_RECTS[name];
  const isWarn = name === "warn";
  const bodyRects = isWarn
    ? [
        { x: 5, y: 1, w: 2, h: 2 },
        { x: 4, y: 3, w: 4, h: 1 },
        { x: 3, y: 4, w: 2, h: 3 },
        { x: 7, y: 4, w: 2, h: 3 },
        { x: 2, y: 7, w: 8, h: 1 },
        { x: 1, y: 8, w: 4, h: 1 },
        { x: 7, y: 8, w: 4, h: 1 },
        { x: 1, y: 9, w: 10, h: 2 },
      ]
    : rects;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 12 12"
      shapeRendering="crispEdges"
      fill="currentColor"
      className={className ? `pixel-icon ${className}` : "pixel-icon"}
      aria-hidden={title ? undefined : true}
      role={title ? "img" : undefined}
      style={style}
    >
      {title && <title>{title}</title>}
      {bodyRects.map((r, i) => (
        <rect key={i} x={r.x} y={r.y} width={r.w ?? 1} height={r.h ?? 1} />
      ))}
    </svg>
  );
};

export { WARN_CUTOUTS };
