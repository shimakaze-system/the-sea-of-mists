import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  AirFlight,
  ContactCueView,
  CoverDensity,
  Hex,
  ShipState,
  SpottedEnemyView,
  TorpedoDef,
  TorpedoSpread,
  TorpedoSpreadMode,
} from "@som/protocol";
import {
  dirToRadians,
  hexCorners,
  hexDistance,
  hexToWorld,
  inMapBounds,
  offsetToHex,
  relativeArc,
  stepHex,
  vectorToFacing,
  worldToHex,
} from "./hexMath";
import { PALETTE } from "./palette";
import { defaultPixelAtlas, type SpriteAtlasProvider } from "./pixelAtlas";
import {
  computeTorpedoPreview,
  pickClosestReachableMove,
  type EmergencyMapPreview,
  type ReachableMoveOption,
  type TorpedoPreview,
} from "./tacticalPreview";

export type CanvasInteractionMode =
  | "move"
  | "torpedo"
  | "interrupt"
  | "interrupt_torpedo"
  | "interrupt_shift_fire"
  | "view";

export type CursorTooltipContext =
  | { kind: "move"; option: ReachableMoveOption }
  | { kind: "torpedo"; preview: TorpedoPreview };

export interface CommittedMovePath {
  shipId: number;
  path: Hex[];
  endFacing: number;
  isSelected: boolean;
}

export interface CommittedTorpedoPreview {
  shipId: number;
  preview: TorpedoPreview;
}

export interface TorpedoAimOrigin {
  pos: Hex;
  facing: number;
  torpedoDef: TorpedoDef;
  tubes: number;
  mode: TorpedoSpreadMode;
  pulse?: number;
}

export interface HexCanvasProps {
  mapWidth: number;
  mapHeight: number;
  mySide: number;
  objectiveHexes: Hex[];
  friendlyShips: ShipState[];
  enemyShips: Array<ShipState | SpottedEnemyView>;
  contactCues: ContactCueView[];
  torpedoes: Array<TorpedoSpread | [number, Hex, number]>;
  flights: AirFlight[];
  smokeCells: Array<[Hex, CoverDensity]>;
  selectedShipId: number | null;
  targetShipId?: number | null;
  selectedShipRangeHex?: number;
  weather: string;
  windDir: number;
  atlas?: SpriteAtlasProvider;
  interactionMode?: CanvasInteractionMode;
  reachableMoves?: ReachableMoveOption[];
  committedMovePaths?: CommittedMovePath[];
  committedTorpedoPreviews?: CommittedTorpedoPreview[];
  torpedoAimOrigin?: TorpedoAimOrigin | null;
  emergencyPreviews?: EmergencyMapPreview[];
  anchoredShipPopover?: { shipId: number; content: React.ReactNode } | null;
  zoomResetLabel?: string;
  renderCursorTooltip?: (ctx: CursorTooltipContext) => React.ReactNode;
  onSelectShip?: (shipId: number) => void;
  onSelectEnemy?: (enemyId: number) => void;
  onSelectMoveOption?: (opt: ReachableMoveOption) => void;
  onConfirmTorpedoDir?: (dir: number) => void;
  onCancelAimMode?: () => void;
  onClickHex?: (hex: Hex) => void;
}

function isFullShip(s: ShipState | SpottedEnemyView): s is ShipState {
  return "design" in s;
}

const HEX_RADIUS = 22;

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  tx: number,
  ty: number,
  angle: number,
  size: number,
  color: string,
  outline?: string,
) {
  ctx.save();
  ctx.translate(tx, ty);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.moveTo(size * 0.75, 0);
  ctx.lineTo(-size * 0.65, -size * 0.55);
  ctx.lineTo(-size * 0.35, 0);
  ctx.lineTo(-size * 0.65, size * 0.55);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  if (outline) {
    ctx.strokeStyle = outline;
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
  ctx.restore();
}

export const HexCanvas: React.FC<HexCanvasProps> = ({
  mapWidth,
  mapHeight,
  mySide,
  objectiveHexes,
  friendlyShips,
  enemyShips,
  contactCues,
  torpedoes,
  flights,
  smokeCells,
  selectedShipId,
  targetShipId,
  selectedShipRangeHex = 14,
  weather,
  atlas = defaultPixelAtlas,
  interactionMode = "view",
  reachableMoves = [],
  committedMovePaths = [],
  committedTorpedoPreviews = [],
  torpedoAimOrigin = null,
  emergencyPreviews = [],
  anchoredShipPopover = null,
  zoomResetLabel = "Fit",
  renderCursorTooltip,
  onSelectShip,
  onSelectEnemy,
  onSelectMoveOption,
  onConfirmTorpedoDir,
  onCancelAimMode,
  onClickHex,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 820, height: 540 });
  const [hasMeasured, setHasMeasured] = useState(false);
  const [zoom, setZoom] = useState(1.0);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number } | null>(null);
  const autoFitKeyRef = useRef<string>("");

  const dragRef = useRef<{
    dragging: boolean;
    sx: number;
    sy: number;
    px: number;
    py: number;
    moved: boolean;
  }>({
    dragging: false,
    sx: 0,
    sy: 0,
    px: 0,
    py: 0,
    moved: false,
  });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      setSize({
        width: Math.max(320, Math.floor(r.width)),
        height: Math.max(400, Math.floor(r.height)),
      });
      setHasMeasured(true);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Compute exact flat-top map world bounds from all 4 corners.
  const mapBounds = useMemo(() => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let col = 0; col < mapWidth; col++) {
      for (const row of [0, Math.max(0, mapHeight - 1)]) {
        const w = hexToWorld(offsetToHex(col, row), HEX_RADIUS);
        if (w.x < minX) minX = w.x;
        if (w.x > maxX) maxX = w.x;
        if (w.y < minY) minY = w.y;
        if (w.y > maxY) maxY = w.y;
      }
    }
    minX -= HEX_RADIUS * 1.15;
    maxX += HEX_RADIUS * 1.15;
    minY -= HEX_RADIUS * 1.15;
    maxY += HEX_RADIUS * 1.15;
    return {
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2,
      width: Math.max(100, maxX - minX),
      height: Math.max(100, maxY - minY),
    };
  }, [mapWidth, mapHeight]);

  const computeFitZoom = () => {
    const zx = (size.width - 28) / mapBounds.width;
    const zy = (size.height - 28) / mapBounds.height;
    return Math.max(0.65, Math.min(1.05, Number(Math.min(zx, zy).toFixed(2))));
  };

  useEffect(() => {
    if (!hasMeasured) return;
    const key = `${mapWidth}x${mapHeight}`;
    if (autoFitKeyRef.current === key) return;
    autoFitKeyRef.current = key;
    setZoom(computeFitZoom());
    setPan({ x: 0, y: 0 });
  }, [hasMeasured, mapWidth, mapHeight, size.width, size.height, mapBounds.width, mapBounds.height]);

  const toScreen = (wx: number, wy: number): [number, number] => {
    const sx = (wx - mapBounds.cx) * zoom + size.width / 2 + pan.x;
    const sy = (wy - mapBounds.cy) * zoom + size.height / 2 + pan.y;
    return [Math.round(sx), Math.round(sy)];
  };

  const fromScreen = (sx: number, sy: number): { wx: number; wy: number } => {
    return {
      wx: (sx - size.width / 2 - pan.x) / zoom + mapBounds.cx,
      wy: (sy - size.height / 2 - pan.y) / zoom + mapBounds.cy,
    };
  };

  const selectedShip = useMemo(
    () => friendlyShips.find((s) => s.id === selectedShipId && s.alive && !s.disengaged) ?? null,
    [friendlyShips, selectedShipId],
  );

  // Live hover calculations for movement / torpedo preview modes.
  const hoveredMove = useMemo((): ReachableMoveOption | null => {
    if (interactionMode !== "move" || !cursorPos || !selectedShip || reachableMoves.length === 0) {
      return null;
    }
    const { wx, wy } = fromScreen(cursorPos.x, cursorPos.y);
    const hoveredHex = worldToHex(wx, wy, HEX_RADIUS);
    const shipW = hexToWorld(selectedShip.pos, HEX_RADIUS);
    return pickClosestReachableMove(reachableMoves, { x: wx, y: wy }, hoveredHex, shipW, HEX_RADIUS);
  }, [interactionMode, cursorPos, selectedShip, reachableMoves, zoom, pan, size, mapBounds]);

  const hoveredTorpedo = useMemo((): TorpedoPreview | null => {
    if (
      (interactionMode !== "torpedo" && interactionMode !== "interrupt_torpedo") ||
      !cursorPos ||
      !torpedoAimOrigin
    ) {
      return null;
    }
    const { wx, wy } = fromScreen(cursorPos.x, cursorPos.y);
    const originW = hexToWorld(torpedoAimOrigin.pos, HEX_RADIUS);
    const dx = wx - originW.x;
    const dy = wy - originW.y;
    if (Math.hypot(dx, dy) < 6) return null;
    const aimDir = vectorToFacing(dx, dy);
    return computeTorpedoPreview(
      torpedoAimOrigin.pos,
      torpedoAimOrigin.facing,
      aimDir,
      torpedoAimOrigin.mode,
      torpedoAimOrigin.torpedoDef,
      torpedoAimOrigin.tubes,
      mapWidth,
      mapHeight,
      torpedoAimOrigin.pulse,
    );
  }, [interactionMode, cursorPos, torpedoAimOrigin, zoom, pan, size, mapBounds, mapWidth, mapHeight]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    canvas.width = size.width;
    canvas.height = size.height;
    ctx.imageSmoothingEnabled = false;

    // Background sea tint based on weather
    ctx.fillStyle = weather === "Night" ? "#0C1824" : weather === "DenseFog" ? "#263F52" : PALETTE.seaDeep;
    ctx.fillRect(0, 0, size.width, size.height);

    const effR = HEX_RADIUS * zoom;
    const objectiveSet = new Set(objectiveHexes.map((h) => `${h.q},${h.r}`));
    const smokeMap = new Map<string, CoverDensity>();
    for (const [h, d] of smokeCells) {
      smokeMap.set(`${h.q},${h.r}`, d);
    }

    const reachableDestSet = new Set<string>();
    if (interactionMode === "move") {
      for (const opt of reachableMoves) {
        reachableDestSet.add(`${opt.endHex.q},${opt.endHex.r}`);
      }
    }
    const hoveredDestKey = hoveredMove ? `${hoveredMove.endHex.q},${hoveredMove.endHex.r}` : null;

    // Draw flat-top odd-q hex grid
    for (let row = 0; row < mapHeight; row++) {
      for (let col = 0; col < mapWidth; col++) {
        const h = offsetToHex(col, row);
        const w = hexToWorld(h, HEX_RADIUS);
        const [cx, cy] = toScreen(w.x, w.y);
        if (cx < -effR * 2 || cx > size.width + effR * 2 || cy < -effR * 2 || cy > size.height + effR * 2) {
          continue;
        }
        const key = `${h.q},${h.r}`;
        const corners = hexCorners(cx, cy, effR - 0.5);
        ctx.beginPath();
        corners.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
        ctx.closePath();

        // Subtle checkerboard sea variance
        ctx.fillStyle = (col + row) % 2 === 0 ? "rgba(27,52,75,0.45)" : "rgba(20,39,56,0.45)";
        ctx.fill();

        if (objectiveSet.has(key)) {
          ctx.fillStyle = "rgba(166, 124, 46, 0.25)";
          ctx.fill();
          ctx.strokeStyle = PALETTE.brassLight;
          ctx.lineWidth = 2;
          ctx.stroke();
        } else {
          ctx.strokeStyle = "rgba(74, 101, 114, 0.4)";
          ctx.lineWidth = 1;
          ctx.stroke();
        }

        // Selected ship firing range hint
        if (
          selectedShip &&
          interactionMode !== "torpedo" &&
          interactionMode !== "interrupt_torpedo" &&
          hexDistance(selectedShip.pos, h) <= selectedShipRangeHex &&
          hexDistance(selectedShip.pos, h) > 0
        ) {
          ctx.fillStyle = "rgba(77, 140, 196, 0.08)";
          ctx.fill();
        }

        // Reachable movement area ahead of selected ship
        if (interactionMode === "move" && reachableDestSet.has(key)) {
          const isHot = key === hoveredDestKey;
          ctx.fillStyle = isHot ? "rgba(201, 161, 74, 0.42)" : "rgba(63, 180, 145, 0.26)";
          ctx.fill();
          ctx.strokeStyle = isHot ? "#FFE28A" : "#62E0B6";
          ctx.lineWidth = isHot ? 2.5 : 1.6;
          ctx.stroke();
        }

        // Smoke / natural mist Bayer dithered overlay
        const smoke = smokeMap.get(key);
        if (smoke) {
          const pat = atlas.getMistPattern(smoke);
          if (pat) {
            ctx.fillStyle = pat;
            ctx.fill();
          }
        }
      }
    }

    // Objective crosshairs
    for (const obj of objectiveHexes) {
      const w = hexToWorld(obj, HEX_RADIUS);
      const [cx, cy] = toScreen(w.x, w.y);
      ctx.strokeStyle = PALETTE.brassLight;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx - 8, cy);
      ctx.lineTo(cx + 8, cy);
      ctx.moveTo(cx, cy - 8);
      ctx.lineTo(cx, cy + 8);
      ctx.stroke();
    }

    // Subtle torpedo broadside arc wedges when aiming torpedoes
    if ((interactionMode === "torpedo" || interactionMode === "interrupt_torpedo") && torpedoAimOrigin) {
      const ow = hexToWorld(torpedoAimOrigin.pos, HEX_RADIUS);
      const [ox, oy] = toScreen(ow.x, ow.y);
      for (let d = 0; d < 6; d++) {
        const arc = relativeArc(torpedoAimOrigin.facing, d);
        const valid = arc === "Port" || arc === "Starboard";
        const ang = dirToRadians(d);
        const inner = effR * 0.7;
        const outer = effR * Math.min(4.2, torpedoAimOrigin.torpedoDef.range_hex * 0.8 + 1);
        ctx.save();
        ctx.beginPath();
        ctx.arc(ox, oy, outer, ang - Math.PI / 6 + 0.04, ang + Math.PI / 6 - 0.04);
        ctx.arc(ox, oy, inner, ang + Math.PI / 6 - 0.04, ang - Math.PI / 6 + 0.04, true);
        ctx.closePath();
        ctx.fillStyle = valid ? "rgba(74, 212, 186, 0.14)" : "rgba(185, 60, 60, 0.12)";
        ctx.fill();
        ctx.strokeStyle = valid ? "rgba(74, 212, 186, 0.35)" : "rgba(185, 60, 60, 0.28)";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }
      // Show predicted launch origin ring if different from ship current pos
      const predictedHex = torpedoAimOrigin.pos;
      const pw = hexToWorld(predictedHex, HEX_RADIUS);
      const [px, py] = toScreen(pw.x, pw.y);
      ctx.save();
      ctx.strokeStyle = "#5CE8CE";
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(px, py, effR * 0.78, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Helper: draw a torpedo fan preview
    const drawTorpedoPreview = (preview: TorpedoPreview, color: string, isLive: boolean) => {
      const ow = hexToWorld(preview.origin, HEX_RADIUS);
      const [ox, oy] = toScreen(ow.x, ow.y);
      if (!preview.valid) {
        const nextHex = stepHex(preview.origin, preview.dir);
        const nw = hexToWorld(nextHex, HEX_RADIUS);
        const [nx, ny] = toScreen(nw.x, nw.y);
        ctx.save();
        ctx.strokeStyle = "#E05555";
        ctx.lineWidth = 2.5;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(nx, ny);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(nx - 6, ny - 6);
        ctx.lineTo(nx + 6, ny + 6);
        ctx.moveTo(nx + 6, ny - 6);
        ctx.lineTo(nx - 6, ny + 6);
        ctx.stroke();
        ctx.restore();
        return;
      }

      // Highlight Wide flank hexes
      if (preview.flankHexes.length > 0) {
        for (const fh of preview.flankHexes) {
          if (!inMapBounds(fh, mapWidth, mapHeight)) continue;
          const fw = hexToWorld(fh, HEX_RADIUS);
          const [fx, fy] = toScreen(fw.x, fw.y);
          const corners = hexCorners(fx, fy, effR - 2);
          ctx.save();
          ctx.beginPath();
          corners.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
          ctx.closePath();
          ctx.fillStyle = isLive ? "rgba(74, 212, 186, 0.22)" : "rgba(74, 212, 186, 0.12)";
          ctx.fill();
          ctx.restore();
        }
      }

      // Highlight center ray hexes
      if (preview.centerRay.length === 0) return;
      for (const ch of preview.centerRay) {
        const cw = hexToWorld(ch, HEX_RADIUS);
        const [cx, cy] = toScreen(cw.x, cw.y);
        const corners = hexCorners(cx, cy, effR - 2);
        ctx.save();
        ctx.beginPath();
        corners.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
        ctx.closePath();
        ctx.fillStyle = isLive ? "rgba(92, 232, 206, 0.24)" : "rgba(92, 232, 206, 0.14)";
        ctx.fill();
        ctx.restore();
      }

      const endHex = preview.centerRay[preview.centerRay.length - 1];
      const ew = hexToWorld(endHex, HEX_RADIUS);
      const [ex, ey] = toScreen(ew.x, ew.y);

      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = isLive ? 3 : 2;
      ctx.setLineDash(isLive ? [7, 4] : [5, 5]);
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      ctx.setLineDash([]);
      drawArrowHead(ctx, ex, ey, dirToRadians(preview.dir), isLive ? 10 : 8, color, PALETTE.ink);
      ctx.restore();
    };

    // Helper: draw a movement path arrow
    const drawMovePath = (
      path: Hex[],
      endFacing: number,
      strokeColor: string,
      width: number,
      dashed: boolean,
      showDots: boolean,
    ) => {
      if (path.length < 2) {
        // Stationary / rotate-in-place indicator
        const pw = hexToWorld(path[0], HEX_RADIUS);
        const [px, py] = toScreen(pw.x, pw.y);
        ctx.save();
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = Math.max(1.5, width - 0.5);
        ctx.beginPath();
        ctx.arc(px, py, effR * 0.56, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        return;
      }
      ctx.save();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = width;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      if (dashed) ctx.setLineDash([5, 4]);
      ctx.beginPath();
      path.forEach((p, idx) => {
        const w = hexToWorld(p, HEX_RADIUS);
        const [sx, sy] = toScreen(w.x, w.y);
        if (idx === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.stroke();
      ctx.setLineDash([]);

      if (showDots) {
        for (let i = 1; i < path.length - 1; i++) {
          const w = hexToWorld(path[i], HEX_RADIUS);
          const [sx, sy] = toScreen(w.x, w.y);
          ctx.fillStyle = PALETTE.cream;
          ctx.beginPath();
          ctx.arc(sx, sy, 2.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      const lastW = hexToWorld(path[path.length - 1], HEX_RADIUS);
      const [lx, ly] = toScreen(lastW.x, lastW.y);
      drawArrowHead(ctx, lx, ly, dirToRadians(endFacing), Math.max(8, width * 3.1), strokeColor, PALETTE.ink);
      ctx.restore();
    };

    // Committed friendly movement paths (Planning)
    for (const cm of committedMovePaths) {
      drawMovePath(
        cm.path,
        cm.endFacing,
        cm.isSelected ? "rgba(255, 226, 138, 0.85)" : "rgba(201, 161, 74, 0.55)",
        cm.isSelected ? 2.5 : 1.8,
        !cm.isSelected,
        cm.isSelected,
      );
    }

    // Committed friendly torpedo previews
    for (const ct of committedTorpedoPreviews) {
      drawTorpedoPreview(ct.preview, "#4AD4BA", false);
    }

    // Faint preview paths for hovered option in Move mode
    if (interactionMode === "move" && hoveredMove) {
      drawMovePath(hoveredMove.path, hoveredMove.endFacing, "#FFE28A", 3.6, false, true);
    }

    // Live hovered torpedo fan preview
    if (hoveredTorpedo) {
      drawTorpedoPreview(
        hoveredTorpedo,
        hoveredTorpedo.valid ? "#5CE8CE" : "#E05555",
        true,
      );
    }

    // Emergency map previews (queued + hovered)
    for (const ep of emergencyPreviews) {
      if (ep.kind === "path" && ep.path) {
        if (ep.ghostPath && ep.ghostPath.length >= 2) {
          drawMovePath(ep.ghostPath, ep.endFacing ?? 0, "rgba(183, 203, 216, 0.55)", 1.6, true, false);
        }
        drawMovePath(
          ep.path,
          ep.endFacing ?? 0,
          ep.isHovered ? "#FFAE42" : "#F59E0B",
          ep.isHovered ? 3.8 : 2.6,
          false,
          true,
        );
      } else if (ep.kind === "smoke" && ep.smokeHexes) {
        for (const sh of ep.smokeHexes) {
          const sw = hexToWorld(sh, HEX_RADIUS);
          const [sx, sy] = toScreen(sw.x, sw.y);
          const corners = hexCorners(sx, sy, effR - 1.5);
          ctx.save();
          ctx.beginPath();
          corners.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
          ctx.closePath();
          ctx.fillStyle = ep.isHovered ? "rgba(229, 246, 255, 0.42)" : "rgba(229, 246, 255, 0.28)";
          ctx.fill();
          ctx.strokeStyle = ep.isHovered ? "#FFFFFF" : "#B8E6FF";
          ctx.lineWidth = ep.isHovered ? 2.2 : 1.5;
          ctx.setLineDash([4, 3]);
          ctx.stroke();
          ctx.restore();
        }
      } else if (ep.kind === "shift_fire" && ep.originHex) {
        const ow = hexToWorld(ep.originHex, HEX_RADIUS);
        const [ox, oy] = toScreen(ow.x, ow.y);
        if (ep.targetHex) {
          const tw = hexToWorld(ep.targetHex, HEX_RADIUS);
          const [tx, ty] = toScreen(tw.x, tw.y);
          ctx.save();
          ctx.strokeStyle = ep.isHovered ? "#FF6B6B" : "#F59E0B";
          ctx.lineWidth = ep.isHovered ? 3 : 2;
          ctx.setLineDash([6, 4]);
          ctx.beginPath();
          ctx.moveTo(ox, oy);
          ctx.lineTo(tx, ty);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.arc(tx, ty, effR * 0.72, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        } else {
          ctx.save();
          ctx.strokeStyle = "#9FB3C2";
          ctx.lineWidth = 2;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.arc(ox, oy, effR * 0.85, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      } else if (ep.kind === "torpedo" && ep.torpedo) {
        drawTorpedoPreview(
          ep.torpedo,
          ep.torpedo.valid ? (ep.isHovered ? "#FFBE55" : "#4AD4BA") : "#E05555",
          ep.isHovered,
        );
      }
    }

    // Contact cues (fuzzy enemy sonar/horizon rings)
    for (const cue of contactCues) {
      const w = hexToWorld(cue.cue_center, HEX_RADIUS);
      const [cx, cy] = toScreen(w.x, w.y);
      const rr = Math.max(effR * 0.9, cue.radius_hex * effR * 1.45);
      ctx.save();
      ctx.strokeStyle = PALETTE.crimsonLight;
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.arc(cx, cy, rr, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "rgba(142,42,42,0.12)";
      ctx.fill();
      ctx.fillStyle = PALETTE.cream;
      ctx.font = "bold 10px monospace";
      ctx.textAlign = "center";
      ctx.fillText("?", cx, cy + 3);
      ctx.restore();
    }

    // Wakes for friendly ships
    for (const s of friendlyShips) {
      if (!s.alive || s.disengaged || !s.last_positions?.length) continue;
      ctx.strokeStyle = "rgba(142, 184, 212, 0.35)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      s.last_positions.forEach((p, idx) => {
        const w = hexToWorld(p, HEX_RADIUS);
        const [sx, sy] = toScreen(w.x, w.y);
        if (idx === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      const cw = hexToWorld(s.pos, HEX_RADIUS);
      const [scx, scy] = toScreen(cw.x, cw.y);
      ctx.lineTo(scx, scy);
      ctx.stroke();
    }

    // Firing lines for friendly ships with assigned targets
    for (const s of friendlyShips) {
      if (!s.alive || s.disengaged || s.primary_target == null) continue;
      const tgt = enemyShips.find((e) => e.id === s.primary_target);
      if (!tgt) continue;
      const sw = hexToWorld(s.pos, HEX_RADIUS);
      const tw = hexToWorld(tgt.pos, HEX_RADIUS);
      const [sx, sy] = toScreen(sw.x, sw.y);
      const [tx, ty] = toScreen(tw.x, tw.y);
      ctx.save();
      ctx.strokeStyle = s.id === selectedShipId ? PALETTE.brassLight : "rgba(201,161,74,0.45)";
      ctx.lineWidth = s.id === selectedShipId ? 2 : 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      ctx.restore();
    }

    // Active torpedoes
    for (const t of torpedoes) {
      const pos = Array.isArray(t) ? t[1] : t.pos;
      const isMine = Array.isArray(t) ? false : t.owner_side === mySide;
      const w = hexToWorld(pos, HEX_RADIUS);
      const [sx, sy] = toScreen(w.x, w.y);
      ctx.fillStyle = isMine ? PALETTE.greenLight : PALETTE.crimsonLight;
      ctx.fillRect(sx - 3, sy - 3, 6, 6);
      ctx.strokeStyle = PALETTE.cream;
      ctx.lineWidth = 1;
      ctx.strokeRect(sx - 3, sy - 3, 6, 6);
    }

    // Air flights
    for (const fl of flights) {
      if (!fl.active) continue;
      const w = hexToWorld(fl.pos, HEX_RADIUS);
      const [sx, sy] = toScreen(w.x, w.y);
      ctx.fillStyle = fl.owner_side === mySide ? PALETTE.brassLight : PALETTE.crimsonLight;
      ctx.beginPath();
      ctx.moveTo(sx, sy - 7);
      ctx.lineTo(sx + 6, sy + 5);
      ctx.lineTo(sx - 6, sy + 5);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = PALETTE.ink;
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Helper to draw a ship token
    const drawShipToken = (
      id: number,
      shipClass: ShipState["design"]["hull"]["ship_class"],
      pos: Hex,
      facing: number,
      faction: "blue" | "red" | "merchant",
      label: string,
      hpFrac: number | null,
      isSelected: boolean,
      isTarget: boolean,
      onFire: boolean,
      isFlagship: boolean,
    ) => {
      const w = hexToWorld(pos, HEX_RADIUS);
      const [sx, sy] = toScreen(w.x, w.y);
      const spriteSize = Math.max(24, Math.round(32 * zoom));
      const sprite = atlas.getShipSprite(shipClass, facing, faction);

      if (isSelected) {
        ctx.strokeStyle = PALETTE.brassLight;
        ctx.lineWidth = 2;
        ctx.strokeRect(sx - spriteSize / 2 - 2, sy - spriteSize / 2 - 2, spriteSize + 4, spriteSize + 4);
      } else if (isTarget) {
        ctx.strokeStyle = PALETTE.crimsonLight;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(sx, sy, spriteSize / 2 + 2, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.drawImage(sprite, Math.round(sx - spriteSize / 2), Math.round(sy - spriteSize / 2), spriteSize, spriteSize);

      if (isFlagship) {
        ctx.fillStyle = PALETTE.brassLight;
        ctx.fillRect(sx - 2, sy - spriteSize / 2 - 7, 4, 4);
      }

      if (onFire) {
        ctx.fillStyle = "#FF8C42";
        ctx.fillRect(sx + spriteSize / 2 - 6, sy - spriteSize / 2 + 2, 5, 5);
        ctx.fillStyle = "#FFE066";
        ctx.fillRect(sx + spriteSize / 2 - 5, sy - spriteSize / 2 + 3, 3, 3);
      }

      if (hpFrac !== null) {
        const bw = 26;
        ctx.fillStyle = PALETTE.ink;
        ctx.fillRect(sx - bw / 2, sy + spriteSize / 2 - 1, bw, 4);
        ctx.fillStyle = hpFrac > 0.5 ? PALETTE.greenLight : hpFrac > 0.25 ? PALETTE.brassLight : PALETTE.crimsonLight;
        ctx.fillRect(sx - bw / 2 + 1, sy + spriteSize / 2, Math.max(0, Math.round((bw - 2) * hpFrac)), 2);
      }

      ctx.font = "bold 10px monospace";
      ctx.textAlign = "center";
      ctx.fillStyle = "rgba(17,35,51,0.85)";
      const tw = ctx.measureText(label).width + 4;
      ctx.fillRect(sx - tw / 2, sy + spriteSize / 2 + 5, tw, 12);
      ctx.fillStyle = faction === "blue" ? PALETTE.fog : faction === "red" ? "#FFD6D6" : PALETTE.cream;
      ctx.fillText(label, sx, sy + spriteSize / 2 + 14);
      void id;
    };

    // Draw enemy ships
    for (const e of enemyShips) {
      if (isFullShip(e)) {
        if (!e.alive || e.disengaged) continue;
        drawShipToken(
          e.id,
          e.design.hull.ship_class,
          e.pos,
          e.facing,
          e.is_merchant ? "merchant" : e.side === 0 ? "blue" : "red",
          e.design.name.slice(0, 8),
          e.structure / Math.max(1, e.max_structure),
          e.id === selectedShipId,
          e.id === targetShipId,
          e.fire_stacks > 0,
          e.is_flagship,
        );
      } else {
        drawShipToken(
          e.id,
          e.ship_class,
          e.pos,
          e.facing,
          mySide === 0 ? "red" : "blue",
          `${e.ship_class}#${e.id}`,
          null,
          false,
          e.id === targetShipId,
          e.visible_fire,
          false,
        );
      }
    }

    // Draw friendly ships
    for (const s of friendlyShips) {
      if (!s.alive || s.disengaged) continue;
      drawShipToken(
        s.id,
        s.design.hull.ship_class,
        s.pos,
        s.facing,
        s.is_merchant ? "merchant" : s.side === 0 ? "blue" : "red",
        s.design.name.slice(0, 8),
        s.structure / Math.max(1, s.max_structure),
        s.id === selectedShipId,
        s.id === targetShipId,
        s.fire_stacks > 0,
        s.is_flagship,
      );
    }

    // Weather vignette badge
    if (weather === "DenseFog" || weather === "LightMist") {
      ctx.fillStyle = weather === "DenseFog" ? "rgba(242,246,248,0.14)" : "rgba(242,246,248,0.06)";
      ctx.fillRect(0, 0, size.width, size.height);
    }
  }, [
    size,
    zoom,
    pan,
    mapWidth,
    mapHeight,
    mySide,
    objectiveHexes,
    friendlyShips,
    enemyShips,
    contactCues,
    torpedoes,
    flights,
    smokeCells,
    selectedShip,
    selectedShipId,
    targetShipId,
    selectedShipRangeHex,
    weather,
    atlas,
    mapBounds.cx,
    mapBounds.cy,
    interactionMode,
    reachableMoves,
    committedMovePaths,
    committedTorpedoPreviews,
    torpedoAimOrigin,
    hoveredMove,
    hoveredTorpedo,
    emergencyPreviews,
  ]);

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (e.button === 2) return;
    dragRef.current = {
      dragging: true,
      sx: e.clientX,
      sy: e.clientY,
      px: pan.x,
      py: pan.y,
      moved: false,
    };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setCursorPos({ x: e.clientX - rect.left, y: e.clientY - rect.top });

    if (!dragRef.current.dragging) return;
    const dx = e.clientX - dragRef.current.sx;
    const dy = e.clientY - dragRef.current.sy;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      dragRef.current.moved = true;
    }
    setPan({ x: dragRef.current.px + dx, y: dragRef.current.py + dy });
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (e.button === 2) return;
    const moved = dragRef.current.moved;
    dragRef.current.dragging = false;
    if (moved) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const lx = e.clientX - rect.left;
    const ly = e.clientY - rect.top;
    const { wx, wy } = fromScreen(lx, ly);
    const hex = worldToHex(wx, wy, HEX_RADIUS);

    // Torpedo aiming click locks valid broadside bearing.
    if (interactionMode === "torpedo" || interactionMode === "interrupt_torpedo") {
      if (torpedoAimOrigin) {
        const ow = hexToWorld(torpedoAimOrigin.pos, HEX_RADIUS);
        const dir = vectorToFacing(wx - ow.x, wy - ow.y);
        const preview = computeTorpedoPreview(
          torpedoAimOrigin.pos,
          torpedoAimOrigin.facing,
          dir,
          torpedoAimOrigin.mode,
          torpedoAimOrigin.torpedoDef,
          torpedoAimOrigin.tubes,
          mapWidth,
          mapHeight,
          torpedoAimOrigin.pulse,
        );
        if (preview.valid) {
          onConfirmTorpedoDir?.(preview.dir);
        }
      }
      return;
    }

    const hitFriendly = friendlyShips.find(
      (s) => s.alive && !s.disengaged && s.pos.q === hex.q && s.pos.r === hex.r,
    );
    const hitEnemy = enemyShips.find((en) => {
      if (isFullShip(en) && (!en.alive || en.disengaged)) return false;
      return en.pos.q === hex.q && en.pos.r === hex.r;
    });

    if (interactionMode === "interrupt_shift_fire") {
      if (hitEnemy && onSelectEnemy) {
        onSelectEnemy(hitEnemy.id);
        return;
      }
      if (hitFriendly && onSelectShip) {
        onSelectShip(hitFriendly.id);
        return;
      }
      onClickHex?.(hex);
      return;
    }

    if (interactionMode === "interrupt") {
      if (hitFriendly && onSelectShip) {
        onSelectShip(hitFriendly.id);
        return;
      }
      onClickHex?.(hex);
      return;
    }

    // Move / View mode: clicking another friendly switches selection.
    if (hitFriendly && hitFriendly.id !== selectedShipId && onSelectShip) {
      onSelectShip(hitFriendly.id);
      return;
    }
    if (hitEnemy && onSelectEnemy) {
      onSelectEnemy(hitEnemy.id);
      return;
    }

    // Commit hovered movement option when clicking inside reachable area.
    if (interactionMode === "move" && selectedShip && onSelectMoveOption && hoveredMove) {
      onSelectMoveOption(hoveredMove);
      return;
    }

    if (hitFriendly && onSelectShip) {
      onSelectShip(hitFriendly.id);
      return;
    }
    onClickHex?.(hex);
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    setZoom((z) => Math.max(0.55, Math.min(2.2, +(z + (e.deltaY < 0 ? 0.12 : -0.12)).toFixed(2))));
  };

  const tooltipCtx: CursorTooltipContext | null =
    interactionMode === "move" && hoveredMove
      ? { kind: "move", option: hoveredMove }
      : (interactionMode === "torpedo" || interactionMode === "interrupt_torpedo") && hoveredTorpedo
        ? { kind: "torpedo", preview: hoveredTorpedo }
        : null;

  const popoverStyle = (() => {
    if (!anchoredShipPopover) return null;
    const ship = friendlyShips.find((s) => s.id === anchoredShipPopover.shipId && s.alive && !s.disengaged);
    if (!ship) return null;
    const w = hexToWorld(ship.pos, HEX_RADIUS);
    const [sx, sy] = toScreen(w.x, w.y);
    const popW = 248;
    const preferRight = sx + 28 + popW <= size.width - 8;
    const left = preferRight ? Math.max(8, sx + 26) : Math.max(8, sx - popW - 26);
    const top = Math.max(10, Math.min(size.height - 290, sy - 64));
    return { left, top, width: popW };
  })();

  return (
    <div ref={containerRef} style={{ position: "relative", flex: 1, minHeight: 500 }}>
      <canvas
        ref={canvasRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onContextMenu={(e) => {
          if (interactionMode === "torpedo" || interactionMode === "interrupt_torpedo" || interactionMode === "interrupt_shift_fire") {
            e.preventDefault();
            onCancelAimMode?.();
          }
        }}
        onMouseLeave={() => {
          dragRef.current.dragging = false;
          setCursorPos(null);
        }}
        onWheel={handleWheel}
        style={{ display: "block", width: "100%", height: "100%", cursor: "crosshair" }}
      />

      {/* Floating mouse-edge tooltip for movement / torpedo previews */}
      {tooltipCtx && cursorPos && renderCursorTooltip && (
        <div
          className="cursor-tactical-tooltip"
          style={{
            left: Math.min(size.width - 190, Math.max(8, cursorPos.x + 16)),
            top: Math.max(8, cursorPos.y - 44),
          }}
        >
          {renderCursorTooltip(tooltipCtx)}
        </div>
      )}

      {/* Ship-anchored emergency command popover */}
      {anchoredShipPopover && popoverStyle && (
        <div
          className="ship-popover"
          style={{
            left: popoverStyle.left,
            top: popoverStyle.top,
            width: popoverStyle.width,
          }}
          onMouseDown={(e) => e.stopPropagation()}
          onMouseUp={(e) => e.stopPropagation()}
        >
          {anchoredShipPopover.content}
        </div>
      )}

      {/* Zoom controls moved to bottom-right so bottom-left stays free for Interrupt dock */}
      <div
        style={{
          position: "absolute",
          bottom: 10,
          right: 10,
          display: "flex",
          gap: 4,
          zIndex: 10,
        }}
      >
        <button className="btn btn-sm" onClick={() => setZoom((z) => Math.min(2.2, +(z + 0.15).toFixed(2)))}>
          +
        </button>
        <button className="btn btn-sm" onClick={() => setZoom((z) => Math.max(0.55, +(z - 0.15).toFixed(2)))}>
          -
        </button>
        <button
          className="btn btn-sm"
          onClick={() => {
            setZoom(computeFitZoom());
            setPan({ x: 0, y: 0 });
          }}
        >
          {zoomResetLabel}
        </button>
      </div>
    </div>
  );
};
