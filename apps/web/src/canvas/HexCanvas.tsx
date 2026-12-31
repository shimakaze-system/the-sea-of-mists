import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  AirFlight,
  AirKind,
  ContactCueView,
  CoverDensity,
  Hex,
  IncomingWeatherWarning,
  SearchlightBeamView,
  SecondaryStance,
  ShipState,
  SpottedEnemyFlightView,
  SpottedEnemyView,
  StarShellZone,
  TerrainKind,
  TimeOfDay,
  TorpedoMountState,
  TorpedoSalvoMode,
  TorpedoSpeedSetting,
  TorpedoSpread,
  TorpedoSpreadMode,
} from "@som/protocol";
import { getAirSpriteCanvas } from "./airSprites";
import {
  dir12ToRadians,
  dirToRadians,
  hexCorners,
  hexDistance,
  hexToWorld,
  inMapBounds,
  normalizeDir12,
  offsetToHex,
  stepHex,
  stepHexDir12,
  vectorToDir12,
  worldToHex,
} from "./hexMath";
import { PALETTE } from "./palette";
import { defaultPixelAtlas, type SpriteAtlasProvider } from "./pixelAtlas";
import { EVA_CANVAS_SKINS, type EvaTheme } from "../lib/evaTheme";
import { useDraggable } from "../lib/useDraggable";
import {
  canMountFireDir12,
  computeAirPreviewPath,
  computeSearchlightConeHexes,
  computeTorpedoPreview,
  pickClosestReachableMove,
  type AirPreviewPath,
  type CanvasTorpedo,
  type EmergencyMapPreview,
  type GunneryHitEstimate,
  type CoordTorpedoWallShipPreview,
  type PredictedTrack,
  type ReachableMoveOption,
  type TorpedoPredictionAnim,
  type TorpedoPreview,
} from "./tacticalPreview";

export type CanvasInteractionMode =
  | "move"
  | "torpedo"
  | "secondary_target"
  | "air_hex"
  | "air_enemy"
  | "star_shell"
  | "searchlight"
  | "coord_conc_fire"
  | "coord_torp_wall"
  | "interrupt"
  | "interrupt_torpedo"
  | "interrupt_shift_fire"
  | "interrupt_searchlight"
  | "view";

export interface AirCommittedPreview {
  shipId: number;
  origin: Hex;
  dest: Hex;
  path: Hex[];
  tag: string;
  radius: number;
  isStrike: boolean;
  isCap?: boolean;
  targetEnemyId?: number | null;
  spotForShipId?: number | null;
  escortShipId?: number | null;
}

export interface AirAimDraft {
  shipId: number;
  origin: Hex;
  mode: "hex" | "enemy";
  missionLabel: string;
  tag: string;
  radius: number;
  isStrike: boolean;
  isSpotting: boolean;
  spotForShipId?: number | null;
  allowFriendlyEscort?: boolean;
}

export interface AirTagLabels {
  recon: string;
  spot: string;
  cap: string;
  strike: string;
  rtb: string;
}

export interface CoordDraftOverlay {
  kind: "conc_fire" | "torp_wall";
  selectedShipIds: number[];
  reachableShipIds: number[];
  targetEnemyId: number | null;
  targetHex: Hex | null;
  wallPreviews: CoordTorpedoWallShipPreview[];
}

export interface CommittedCoordOverlay {
  kind: "dc_push" | "conc_fire" | "torp_wall";
  shipIds: number[];
  targetEnemyId: number | null;
  targetHex: Hex | null;
  wallPreviews?: CoordTorpedoWallShipPreview[];
}

export type CursorTooltipContext =
  | { kind: "move"; option: ReachableMoveOption }
  | { kind: "torpedo"; preview: TorpedoPreview }
  | {
      kind: "air";
      missionLabel: string;
      targetHex: Hex;
      validEnemy: boolean;
      entersInnerAa: boolean;
      entersOuterAa: boolean;
    }
  | {
      kind: "flight";
      isEnemy: boolean;
      flightId: number;
      aircraftKind: AirKind;
      isFloatplane: boolean;
      missionTag?: string;
      strength: number;
      maxStrength: number;
      enduranceTurns?: number;
      reconRadius?: number;
    }
  | {
      kind: "terrain";
      hex: Hex;
      terrain: TerrainKind;
      inSquall: boolean;
      smokeDensity: CoverDensity | null;
    }
  | {
      kind: "star_shell_aim";
      targetHex: Hex;
      dist: number;
      range: number;
      radius: number;
      inRange: boolean;
    }
  | {
      kind: "searchlight_aim";
      dir12: number;
      range: number;
    }
  | {
      kind: "illumination_zone";
      zone: StarShellZone;
    }
  | {
      kind: "searchlight_beam";
      beam: SearchlightBeamView;
    };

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
  torpedoDef: { range_hex: number; speed_hex_per_turn?: number };
  tubes: number;
  mode: TorpedoSpreadMode;
  speedSetting?: TorpedoSpeedSetting;
  salvoMode?: TorpedoSalvoMode;
  mountId?: number | null;
  mounts?: TorpedoMountState[];
  enemyTracks?: PredictedTrack[];
  friendlyTracks?: PredictedTrack[];
  pulse?: number;
}

export interface HighlightedTarget {
  kind: "ship" | "enemy" | "torpedo";
  id: number;
  hex: Hex;
}

export interface GunSalvoVfx {
  id: string;
  attackerId: number;
  targetId: number;
  attackerPos: Hex | null;
  targetPos: Hex;
  shots: number;
  hits: number;
  isSecondary: boolean;
  caliberMm: number;
  shellType?: "AP" | "HE" | null;
  citadels?: number;
  bounces?: number;
  overpens?: number;
  attackerIsMine: boolean;
  spawnTimeMs: number;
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
  visibleTorpedoes?: CanvasTorpedo[];
  flights: AirFlight[];
  enemyFlights?: SpottedEnemyFlightView[];
  airTagLabels?: AirTagLabels;
  committedAirPreviews?: AirCommittedPreview[];
  airAimDraft?: AirAimDraft | null;
  smokeCells: Array<[Hex, CoverDensity]>;
  starShellZones?: ReadonlyArray<StarShellZone>;
  searchlightBeams?: ReadonlyArray<SearchlightBeamView>;
  starShellAimDraft?: { shipId: number; range: number; radius: number } | null;
  searchlightAimDraft?: { shipId: number; range: number; isEmergency?: boolean } | null;
  plannedStarShells?: ReadonlyArray<{ shipId: number; target: Hex; radius: number }>;
  plannedSearchlights?: ReadonlyArray<{ shipId: number; origin: Hex; dir: number; range: number }>;
  selectedShipId: number | null;
  inspectedEnemyId?: number | null;
  targetShipId?: number | null;
  plannedTargetsByShip?: Record<number, { primary: number | null }>;
  plannedSecondaryTargetsByShip?: Record<number, { stance: SecondaryStance; priorityTarget: number | null }>;
  targetLockLabel?: string;
  secondaryLockLabel?: string;
  selectedShipRangeHex?: number;
  selectedShipSecondaryRangeHex?: number;
  weather: string;
  windDir: number;
  windStrength?: number;
  timeOfDay?: TimeOfDay;
  terrainCells?: ReadonlyArray<[Hex, TerrainKind]>;
  squallCells?: ReadonlyArray<Hex>;
  scenarioMode?: string;
  incomingWeatherWarnings?: ReadonlyArray<IncomingWeatherWarning>;
  minimapLabel?: string;
  windCompassLabel?: string;
  minimapHint?: string;
  zoomInHint?: string;
  zoomOutHint?: string;
  zoomFitHint?: string;
  evaTheme?: EvaTheme;
  atlas?: SpriteAtlasProvider;
  interactionMode?: CanvasInteractionMode;
  reachableMoves?: ReachableMoveOption[];
  committedMovePaths?: CommittedMovePath[];
  committedTorpedoPreviews?: CommittedTorpedoPreview[];
  torpedoAimOrigin?: TorpedoAimOrigin | null;
  emergencyPreviews?: EmergencyMapPreview[];
  coordDraftOverlay?: CoordDraftOverlay | null;
  committedCoordOverlays?: CommittedCoordOverlay[];
  shipLockBadges?: Record<number, string[]>;
  highlightedTarget?: HighlightedTarget | null;
  focusHex?: { hex: Hex; nonce: number } | null;
  torpedoPrediction?: TorpedoPredictionAnim | null;
  torpedoPredictionBanner?: React.ReactNode;
  salvoVfx?: GunSalvoVfx[];
  hoveredEnemyEstimate?: (enemy: ShipState | SpottedEnemyView) => GunneryHitEstimate | null;
  renderEnemyHoverTooltip?: (enemy: ShipState | SpottedEnemyView, est: GunneryHitEstimate) => React.ReactNode;
  anchoredShipPopover?: { shipId: number; content: React.ReactNode } | null;
  zoomResetLabel?: string;
  renderCursorTooltip?: (ctx: CursorTooltipContext) => React.ReactNode;
  onSelectShip?: (shipId: number) => void;
  onSelectEnemy?: (enemyId: number) => void;
  onSelectSecondaryEnemy?: (enemyId: number) => void;
  onSelectAirHex?: (hex: Hex, escortShipId?: number | null) => void;
  onSelectAirEnemy?: (enemyId: number) => void;
  onSelectStarShellHex?: (hex: Hex) => void;
  onSelectSearchlightDir?: (dir12: number) => void;
  onToggleCoordShip?: (shipId: number) => void;
  onSelectCoordEnemy?: (enemyId: number) => void;
  onSelectCoordHex?: (hex: Hex) => void;
  onSelectTorpedo?: (torpedoId: number) => void;
  onSelectMoveOption?: (opt: ReachableMoveOption) => void;
  onConfirmTorpedoDir?: (dir12: number) => void;
  onCancelAimMode?: () => void;
  onClickHex?: (hex: Hex) => void;
}

function isFullShip(s: ShipState | SpottedEnemyView): s is ShipState {
  return "design" in s;
}

const HEX_RADIUS = 22;
const PRED_STEP_MS = 420;
const PRED_HOLD_MS = 1100;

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

function drawTorpedoIcon(
  ctx: CanvasRenderingContext2D,
  atlas: SpriteAtlasProvider,
  sx: number,
  sy: number,
  dir12: number,
  isMine: boolean,
  zoom: number,
  pulsePhase: number,
  label?: string,
  ghost = false,
  armed = true,
) {
  const scale = Math.max(0.85, Math.min(1.5, zoom));
  const accent = ghost ? "#FFE28A" : !armed ? "#94A3B8" : isMine ? "#4AF2D0" : "#FF5A52";
  const haloRgb = ghost ? "255, 226, 138" : !armed ? "148, 163, 184" : isMine ? "74, 242, 208" : "255, 90, 82";
  const cx = Math.round(sx);
  const cy = Math.round(sy);
  const spriteSize = Math.max(22, Math.round(28 * zoom));
  const half = Math.round(spriteSize / 2);

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  if (ghost) ctx.globalAlpha = 0.88;
  else if (!armed) ctx.globalAlpha = 0.72;

  // Pixel-snapped pulsing diamond fill & corner bracket halo
  const pulse = Math.sin(pulsePhase);
  const r = Math.round((half + 1 + pulse * 1.6));
  const p = 2; // 2px pixel step unit

  // Stepped pixel diamond outline (crisp axis-aligned rects)
  ctx.fillStyle = `rgba(${haloRgb}, ${ghost ? 0.24 : 0.2})`;
  for (let dy = -r; dy <= r; dy += p) {
    const span = Math.max(0, r - Math.abs(dy));
    const snapped = Math.floor(span / p) * p;
    if (snapped > 0) {
      ctx.fillRect(cx - snapped, cy + dy, snapped * 2, p);
    }
  }

  // Crisp 2px pixel corner brackets pulsing around the torpedo sprite
  const br = Math.round(half + (pulse > 0 ? 3 : 1));
  const arm = Math.max(4, Math.round(5 * scale));
  ctx.fillStyle = accent;
  // Top-left
  ctx.fillRect(cx - br, cy - br, arm, p);
  ctx.fillRect(cx - br, cy - br, p, arm);
  // Top-right
  ctx.fillRect(cx + br - arm, cy - br, arm, p);
  ctx.fillRect(cx + br - p, cy - br, p, arm);
  // Bottom-left
  ctx.fillRect(cx - br, cy + br - p, arm, p);
  ctx.fillRect(cx - br, cy + br - arm, p, arm);
  // Bottom-right
  ctx.fillRect(cx + br - arm, cy + br - p, arm, p);
  ctx.fillRect(cx + br - p, cy + br - arm, p, arm);

  // Pixel-art 24x24 torpedo sprite (12 directions)
  const sprite = atlas.getTorpedoSprite(dir12, ghost ? "ghost" : isMine ? "friendly" : "enemy");
  ctx.drawImage(sprite, cx - half, cy - half, spriteSize, spriteSize);

  ctx.restore();

  if (label) {
    ctx.save();
    ctx.font = "bold 9.5px monospace";
    const tw = Math.ceil(ctx.measureText(label).width) + 6;
    const lx = Math.round(cx - tw / 2);
    const ly = Math.round(cy - half - 14);
    ctx.fillStyle = isMine ? "rgba(15, 52, 48, 0.92)" : "rgba(74, 18, 18, 0.92)";
    ctx.fillRect(lx, ly, tw, 12);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1;
    ctx.strokeRect(lx + 0.5, ly + 0.5, tw - 1, 11);
    ctx.fillStyle = "#FFFFFF";
    ctx.textAlign = "center";
    ctx.fillText(label, cx, ly + 9);
    ctx.restore();
  }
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
  visibleTorpedoes,
  flights,
  enemyFlights = [],
  airTagLabels = { recon: "REC", spot: "SPT", cap: "CAP", strike: "TRP", rtb: "RTB" },
  committedAirPreviews = [],
  airAimDraft = null,
  smokeCells,
  starShellZones = [],
  searchlightBeams = [],
  starShellAimDraft = null,
  searchlightAimDraft = null,
  plannedStarShells = [],
  plannedSearchlights = [],
  selectedShipId,
  inspectedEnemyId = null,
  targetShipId,
  plannedTargetsByShip,
  plannedSecondaryTargetsByShip,
  targetLockLabel = "TARGET",
  secondaryLockLabel = "SEC",
  selectedShipRangeHex = 14,
  selectedShipSecondaryRangeHex = 0,
  weather,
  windDir,
  windStrength = 1,
  timeOfDay = "Day",
  terrainCells = [],
  squallCells = [],
  scenarioMode,
  incomingWeatherWarnings = [],
  minimapLabel = "MAP",
  windCompassLabel = "WIND",
  minimapHint,
  zoomInHint,
  zoomOutHint,
  zoomFitHint,
  evaTheme = "modern",
  atlas = defaultPixelAtlas,
  interactionMode = "view",
  reachableMoves = [],
  committedMovePaths = [],
  committedTorpedoPreviews = [],
  torpedoAimOrigin = null,
  emergencyPreviews = [],
  coordDraftOverlay = null,
  committedCoordOverlays = [],
  shipLockBadges,
  highlightedTarget = null,
  focusHex = null,
  torpedoPrediction = null,
  torpedoPredictionBanner = null,
  salvoVfx = [],
  hoveredEnemyEstimate,
  renderEnemyHoverTooltip,
  anchoredShipPopover = null,
  zoomResetLabel = "Fit",
  renderCursorTooltip,
  onSelectShip,
  onSelectEnemy,
  onSelectSecondaryEnemy,
  onSelectAirHex,
  onSelectAirEnemy,
  onSelectStarShellHex,
  onSelectSearchlightDir,
  onToggleCoordShip,
  onSelectCoordEnemy,
  onSelectCoordHex,
  onSelectTorpedo,
  onSelectMoveOption,
  onConfirmTorpedoDir,
  onCancelAimMode,
  onClickHex,
}) => {
  const skin = EVA_CANVAS_SKINS[evaTheme];
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const minimapCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const minimapDragRef = useRef(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const popoverDrag = useDraggable<HTMLDivElement>({
    boundsRef: containerRef,
    resetKey: anchoredShipPopover?.shipId ?? null,
    margin: 6,
  });
  const predBannerDrag = useDraggable<HTMLDivElement>({
    boundsRef: containerRef,
    resetKey: Boolean(torpedoPrediction),
    baseTransform: "translateX(-50%)",
    margin: 6,
  });
  const [size, setSize] = useState({ width: 820, height: 540 });
  const [hasMeasured, setHasMeasured] = useState(false);
  const [minimapOpen, setMinimapOpen] = useState(true);
  const [zoom, setZoom] = useState(1.0);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number } | null>(null);
  const [animTimeMs, setAnimTimeMs] = useState(0);
  const [nowPerfMs, setNowPerfMs] = useState(() => (typeof performance !== "undefined" ? performance.now() : 0));
  const autoFitKeyRef = useRef<string>("");
  const lastFocusNonceRef = useRef<number>(-1);

  const terrainMap = useMemo(() => {
    const m = new Map<string, TerrainKind>();
    for (const [h, k] of terrainCells) {
      m.set(`${h.q},${h.r}`, k);
    }
    return m;
  }, [terrainCells]);

  const squallSet = useMemo(() => {
    const s = new Set<string>();
    for (const h of squallCells) {
      s.add(`${h.q},${h.r}`);
    }
    return s;
  }, [squallCells]);

  const smokeMap = useMemo(() => {
    const m = new Map<string, CoverDensity>();
    for (const [h, d] of smokeCells) {
      const key = `${h.q},${h.r}`;
      const prev = m.get(key);
      if (!prev || d === "Dense") {
        m.set(key, d);
      }
    }
    return m;
  }, [smokeCells]);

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

  // Normalize torpedoes for rendering & hit testing
  const renderTorpedoes = useMemo((): CanvasTorpedo[] => {
    if (visibleTorpedoes) return visibleTorpedoes;
    return torpedoes.map((t) => {
      if (Array.isArray(t)) {
        return {
          id: t[0],
          salvoId: t[0],
          ownerSide: 1 - mySide,
          isMine: false,
          pos: t[1],
          dir: normalizeDir12(t[2]),
          stepParity: 0,
          mode: "Narrow" as const,
          speedSetting: "Standard" as const,
          speedHexPerTurn: 4,
          armed: true,
          isOxygen: false,
          distanceTraveled: 2,
          isWall: false,
          count: 1,
          rangeRemaining: null,
          trail: [t[1]],
        };
      }
      return {
        id: t.id,
        salvoId: t.salvo_id ?? t.id,
        ownerSide: t.owner_side,
        isMine: t.owner_side === mySide,
        pos: t.pos,
        dir: normalizeDir12(t.dir),
        stepParity: t.step_parity ?? 0,
        mode: t.mode,
        speedSetting: t.speed_setting ?? "Standard",
        speedHexPerTurn: t.speed_hex_per_turn,
        armed: t.armed ?? (t.distance_traveled ?? 0) >= 2,
        isOxygen: Boolean(t.is_oxygen),
        distanceTraveled: t.distance_traveled ?? 0,
        isWall: t.is_wall ?? false,
        count: t.count,
        rangeRemaining: t.range_remaining,
        trail: t.trail && t.trail.length > 0 ? t.trail : [t.pos],
      };
    });
  }, [visibleTorpedoes, torpedoes, mySide]);

  const hasActiveVfx = salvoVfx.some((v) => nowPerfMs - v.spawnTimeMs < 1100);
  const hasSelectedTargetLine = Boolean(
    selectedShipId !== null || inspectedEnemyId !== null,
  );
  // Run animation loop when highlight beacon, torpedo prediction, torpedoes, target sightline, or firing VFX need frames.
  const needsAnimation = Boolean(
    highlightedTarget ||
      torpedoPrediction ||
      renderTorpedoes.length > 0 ||
      salvoVfx.length > 0 ||
      hasActiveVfx ||
      hasSelectedTargetLine ||
      weather === "Rain" ||
      weather === "Rough" ||
      squallCells.length > 0 ||
      incomingWeatherWarnings.length > 0 ||
      terrainCells.length > 0,
  );
  useEffect(() => {
    if (!needsAnimation) return;
    let rafId = 0;
    const start = performance.now();
    const tick = (now: number) => {
      setAnimTimeMs(now - start);
      setNowPerfMs(now);
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [needsAnimation]);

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

  // Smoothly focus/center camera on requested hex when interrupt trigger is clicked.
  useEffect(() => {
    if (!focusHex || focusHex.nonce === lastFocusNonceRef.current) return;
    lastFocusNonceRef.current = focusHex.nonce;
    const w = hexToWorld(focusHex.hex, HEX_RADIUS);
    setPan({
      x: Math.round(-(w.x - mapBounds.cx) * zoom),
      y: Math.round(-(w.y - mapBounds.cy) * zoom),
    });
  }, [focusHex, mapBounds.cx, mapBounds.cy, zoom]);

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

  // Detect hovered spotted enemy ship for distance & hit-rate readout
  const hoveredEnemy = useMemo((): { enemy: ShipState | SpottedEnemyView; est: GunneryHitEstimate } | null => {
    if (!selectedShip || !cursorPos || !hoveredEnemyEstimate) return null;
    if (
      interactionMode === "torpedo" ||
      interactionMode === "interrupt_torpedo" ||
      interactionMode === "air_hex" ||
      interactionMode === "air_enemy" ||
      interactionMode === "star_shell" ||
      interactionMode === "searchlight" ||
      interactionMode === "interrupt_searchlight"
    ) {
      return null;
    }
    const { wx, wy } = fromScreen(cursorPos.x, cursorPos.y);
    const h = worldToHex(wx, wy, HEX_RADIUS);
    const enemy = enemyShips.find((e) => {
      if (isFullShip(e) && (!e.alive || e.disengaged)) return false;
      return e.pos.q === h.q && e.pos.r === h.r;
    });
    if (!enemy) return null;
    const est = hoveredEnemyEstimate(enemy);
    if (!est) return null;
    return { enemy, est };
  }, [selectedShip, cursorPos, hoveredEnemyEstimate, interactionMode, enemyShips, zoom, pan, size, mapBounds]);

  // Live hover calculations for movement / torpedo preview modes.
  const hoveredMove = useMemo((): ReachableMoveOption | null => {
    if (interactionMode !== "move" || !cursorPos || !selectedShip || reachableMoves.length === 0) {
      return null;
    }
    if (hoveredEnemy) return null;
    const { wx, wy } = fromScreen(cursorPos.x, cursorPos.y);
    const hoveredHex = worldToHex(wx, wy, HEX_RADIUS);
    const shipW = hexToWorld(selectedShip.pos, HEX_RADIUS);
    return pickClosestReachableMove(reachableMoves, { x: wx, y: wy }, hoveredHex, shipW, HEX_RADIUS);
  }, [interactionMode, cursorPos, selectedShip, reachableMoves, hoveredEnemy, zoom, pan, size, mapBounds]);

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
    const aimDir12 = vectorToDir12(dx, dy);
    return computeTorpedoPreview(
      torpedoAimOrigin.pos,
      torpedoAimOrigin.facing,
      aimDir12,
      torpedoAimOrigin.mode,
      torpedoAimOrigin.torpedoDef as unknown as import("@som/protocol").TorpedoDef,
      torpedoAimOrigin.tubes,
      mapWidth,
      mapHeight,
      torpedoAimOrigin.pulse,
      {
        speedSetting: torpedoAimOrigin.speedSetting ?? "Standard",
        salvoMode: torpedoAimOrigin.salvoMode ?? "FullBroadside",
        mountId: torpedoAimOrigin.mountId,
        mounts: torpedoAimOrigin.mounts,
        enemyTracks: torpedoAimOrigin.enemyTracks,
        friendlyTracks: torpedoAimOrigin.friendlyTracks,
        terrainCells,
      },
    );
  }, [interactionMode, cursorPos, torpedoAimOrigin, zoom, pan, size, mapBounds, mapWidth, mapHeight, terrainCells]);

  const hoveredAirPreview = useMemo((): {
    targetHex: Hex;
    validEnemy: boolean;
    escortShipId: number | null;
    preview: AirPreviewPath;
  } | null => {
    if (
      (interactionMode !== "air_hex" && interactionMode !== "air_enemy") ||
      !airAimDraft ||
      !cursorPos
    ) {
      return null;
    }
    const { wx, wy } = fromScreen(cursorPos.x, cursorPos.y);
    const hex = worldToHex(wx, wy, HEX_RADIUS);
    if (!inMapBounds(hex, mapWidth, mapHeight)) return null;
    const activeEnemies = enemyShips.filter((e) => !isFullShip(e) || (e.alive && !e.disengaged));
    const hitEnemy = activeEnemies.find((e) => e.pos.q === hex.q && e.pos.r === hex.r);
    const hitFriendly = airAimDraft.allowFriendlyEscort
      ? friendlyShips.find(
          (s) => s.alive && !s.disengaged && s.pos.q === hex.q && s.pos.r === hex.r,
        )
      : undefined;
    const validEnemy = airAimDraft.mode === "hex" ? true : Boolean(hitEnemy);
    const destHex =
      airAimDraft.mode === "enemy" && hitEnemy
        ? hitEnemy.pos
        : hitFriendly
          ? hitFriendly.pos
          : hex;
    const preview = computeAirPreviewPath(
      airAimDraft.origin,
      destHex,
      activeEnemies.map((e) => e.pos),
      mapWidth,
      mapHeight,
      airAimDraft.isStrike ? "strike" : airAimDraft.isSpotting ? "spot3" : "avoid",
    );
    return { targetHex: destHex, validEnemy, escortShipId: hitFriendly?.id ?? null, preview };
  }, [interactionMode, airAimDraft, cursorPos, enemyShips, friendlyShips, zoom, pan, size, mapBounds, mapWidth, mapHeight]);

  // Aircraft hover inspection (friendly & spotted enemy flights, matching rendered stacked offsets)
  const hoveredFlight = useMemo((): Extract<CursorTooltipContext, { kind: "flight" }> | null => {
    if (!cursorPos || dragRef.current.dragging) return null;
    if (
      interactionMode === "torpedo" ||
      interactionMode === "interrupt_torpedo" ||
      interactionMode === "air_hex" ||
      interactionMode === "air_enemy" ||
      interactionMode === "star_shell" ||
      interactionMode === "searchlight" ||
      interactionMode === "interrupt_searchlight"
    ) {
      return null;
    }
    const { wx, wy } = fromScreen(cursorPos.x, cursorPos.y);
    const hoveredHex = worldToHex(wx, wy, HEX_RADIUS);
    const hitRadius = Math.max(18, 22 * zoom * 0.85);
    const labels = airTagLabels ?? {
      recon: "R",
      spot: "S",
      cap: "F",
      strike: "T",
      rtb: "RTB",
    };

    const activeFlights = flights.filter((f) => f.active);
    const flightCountByHex = new Map<string, number>();
    const flightIdxByHex = new Map<string, number>();
    for (const fl of activeFlights) {
      const key = `${fl.pos.q},${fl.pos.r}`;
      flightCountByHex.set(key, (flightCountByHex.get(key) ?? 0) + 1);
    }

    let best: { dist: number; ctx: Extract<CursorTooltipContext, { kind: "flight" }> } | null = null;
    for (const fl of activeFlights) {
      const key = `${fl.pos.q},${fl.pos.r}`;
      const stackIdx = flightIdxByHex.get(key) ?? 0;
      flightIdxByHex.set(key, stackIdx + 1);
      const stackTotal = flightCountByHex.get(key) ?? 1;
      const offsetX = stackTotal > 1 ? (stackIdx - (stackTotal - 1) / 2) * 18 : 0;
      const offsetY = stackTotal > 1 ? (stackIdx % 2 === 0 ? -5 : 5) : 0;
      const w = hexToWorld(fl.pos, HEX_RADIUS);
      const [baseSx, baseSy] = toScreen(w.x, w.y);
      const dist = Math.hypot(cursorPos.x - (baseSx + offsetX), cursorPos.y - (baseSy + offsetY));
      const sameHex = fl.pos.q === hoveredHex.q && fl.pos.r === hoveredHex.r;
      if (dist <= hitRadius || (sameHex && dist <= hitRadius * 1.5)) {
        const missionTag =
          fl.mission === "ReturnToCarrier"
            ? labels.rtb
            : typeof fl.mission === "object" && "ArtillerySpotting" in fl.mission
              ? labels.spot
              : typeof fl.mission === "object" && "FighterIntercept" in fl.mission
                ? labels.cap
                : typeof fl.mission === "object" && "TorpedoHarassment" in fl.mission
                  ? labels.strike
                  : labels.recon;
        if (!best || dist < best.dist) {
          best = {
            dist,
            ctx: {
              kind: "flight",
              isEnemy: fl.owner_side !== mySide,
              flightId: fl.id,
              aircraftKind: fl.kind,
              isFloatplane: fl.is_floatplane,
              missionTag,
              strength: fl.strength,
              maxStrength: fl.max_strength ?? (fl.is_floatplane ? 2 : 3),
              enduranceTurns: fl.endurance_turns,
              reconRadius: fl.recon_radius,
            },
          };
        }
      }
    }

    for (const ef of enemyFlights) {
      const w = hexToWorld(ef.pos, HEX_RADIUS);
      const [sx, sy] = toScreen(w.x, w.y);
      const dist = Math.hypot(cursorPos.x - sx, cursorPos.y - sy);
      const sameHex = ef.pos.q === hoveredHex.q && ef.pos.r === hoveredHex.r;
      if (dist <= hitRadius || (sameHex && dist <= hitRadius * 1.5)) {
        if (!best || dist < best.dist) {
          best = {
            dist,
            ctx: {
              kind: "flight",
              isEnemy: true,
              flightId: ef.id,
              aircraftKind: ef.kind,
              isFloatplane: ef.is_floatplane,
              strength: ef.strength,
              maxStrength: Math.max(1, ef.max_strength),
            },
          };
        }
      }
    }
    return best?.ctx ?? null;
  }, [cursorPos, interactionMode, flights, enemyFlights, airTagLabels, mySide, zoom, pan, size, mapBounds]);

  // Terrain hex hover readout (type + tactical effects + squall/smoke overlays)
  const hoveredTerrain = useMemo((): Extract<CursorTooltipContext, { kind: "terrain" }> | null => {
    if (!cursorPos || dragRef.current.dragging) return null;
    if (
      interactionMode === "torpedo" ||
      interactionMode === "interrupt_torpedo" ||
      interactionMode === "air_hex" ||
      interactionMode === "air_enemy" ||
      interactionMode === "star_shell" ||
      interactionMode === "searchlight" ||
      interactionMode === "interrupt_searchlight"
    ) {
      return null;
    }
    const { wx, wy } = fromScreen(cursorPos.x, cursorPos.y);
    const hex = worldToHex(wx, wy, HEX_RADIUS);
    if (!inMapBounds(hex, mapWidth, mapHeight)) return null;
    const key = `${hex.q},${hex.r}`;
    return {
      kind: "terrain",
      hex,
      terrain: terrainMap.get(key) ?? "DeepWater",
      inSquall: squallSet.has(key),
      smokeDensity: smokeMap.get(key) ?? null,
    };
  }, [cursorPos, interactionMode, mapWidth, mapHeight, terrainMap, squallSet, smokeMap, zoom, pan, size, mapBounds]);

  const hoveredStarShellAim = useMemo((): Extract<CursorTooltipContext, { kind: "star_shell_aim" }> | null => {
    if (interactionMode !== "star_shell" || !starShellAimDraft || !cursorPos || dragRef.current.dragging) {
      return null;
    }
    const ship = friendlyShips.find((s) => s.id === starShellAimDraft.shipId && s.alive && !s.disengaged);
    if (!ship) return null;
    const { wx, wy } = fromScreen(cursorPos.x, cursorPos.y);
    const targetHex = worldToHex(wx, wy, HEX_RADIUS);
    if (!inMapBounds(targetHex, mapWidth, mapHeight)) return null;
    const dist = hexDistance(ship.pos, targetHex);
    return {
      kind: "star_shell_aim",
      targetHex,
      dist,
      range: starShellAimDraft.range,
      radius: starShellAimDraft.radius,
      inRange: dist <= starShellAimDraft.range,
    };
  }, [interactionMode, starShellAimDraft, cursorPos, friendlyShips, mapWidth, mapHeight, zoom, pan, size, mapBounds]);

  const hoveredSearchlightAim = useMemo((): Extract<CursorTooltipContext, { kind: "searchlight_aim" }> | null => {
    if (
      (interactionMode !== "searchlight" && interactionMode !== "interrupt_searchlight") ||
      !searchlightAimDraft ||
      !cursorPos ||
      dragRef.current.dragging
    ) {
      return null;
    }
    const ship = friendlyShips.find((s) => s.id === searchlightAimDraft.shipId && s.alive && !s.disengaged);
    if (!ship) return null;
    const ow = hexToWorld(ship.pos, HEX_RADIUS);
    const { wx, wy } = fromScreen(cursorPos.x, cursorPos.y);
    const dx = wx - ow.x;
    const dy = wy - ow.y;
    if (Math.hypot(dx, dy) < 1) return null;
    const dir12 = vectorToDir12(dx, dy);
    return {
      kind: "searchlight_aim",
      dir12,
      range: searchlightAimDraft.range,
    };
  }, [interactionMode, searchlightAimDraft, cursorPos, friendlyShips, zoom, pan, size, mapBounds]);

  const hoveredIlluminationInfo = useMemo(():
    | Extract<CursorTooltipContext, { kind: "illumination_zone" }>
    | Extract<CursorTooltipContext, { kind: "searchlight_beam" }>
    | null => {
    if (!cursorPos || dragRef.current.dragging) return null;
    if (starShellZones.length === 0 && searchlightBeams.length === 0) return null;
    if (
      interactionMode === "torpedo" ||
      interactionMode === "interrupt_torpedo" ||
      interactionMode === "air_hex" ||
      interactionMode === "air_enemy" ||
      interactionMode === "star_shell" ||
      interactionMode === "searchlight" ||
      interactionMode === "interrupt_searchlight"
    ) {
      return null;
    }
    const { wx, wy } = fromScreen(cursorPos.x, cursorPos.y);
    const hex = worldToHex(wx, wy, HEX_RADIUS);
    if (!inMapBounds(hex, mapWidth, mapHeight)) return null;
    for (const z of starShellZones) {
      if (hexDistance(z.center, hex) <= z.radius) {
        return { kind: "illumination_zone", zone: z };
      }
    }
    for (const b of searchlightBeams) {
      const cone = computeSearchlightConeHexes(b.origin, b.dir, b.range_hex, mapWidth, mapHeight, terrainMap, smokeMap);
      if (cone.some((h) => h.q === hex.q && h.r === hex.r)) {
        return { kind: "searchlight_beam", beam: b };
      }
    }
    return null;
  }, [cursorPos, interactionMode, starShellZones, searchlightBeams, mapWidth, mapHeight, terrainMap, smokeMap, zoom, pan, size, mapBounds]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    canvas.width = size.width;
    canvas.height = size.height;
    ctx.imageSmoothingEnabled = false;

    const pulsePhase = animTimeMs * 0.0055;

    // Background sea tint based on weather and time of day
    const isNightView = weather === "Night" || timeOfDay === "Night";
    const isTwilightView = !isNightView && timeOfDay === "Twilight";
    ctx.fillStyle = isNightView
      ? skin.seaNight
      : isTwilightView
        ? skin.seaTwilight
        : weather === "DenseFog"
          ? skin.seaFog
          : skin.seaDay;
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

    // Precompute bathymetry halo set (deep water hexes bordering any island or shoal)
    const shelfSet = new Set<string>();
    if (terrainMap.size > 0) {
      for (const [h] of terrainCells) {
        for (let f = 0; f < 6; f++) {
          const nb = stepHex(h, f);
          const nk = `${nb.q},${nb.r}`;
          if (!terrainMap.has(nk)) shelfSet.add(nk);
        }
      }
    }

    const colAxisLabel = (col: number): string => {
      let n = col;
      let out = "";
      do {
        out = String.fromCharCode(65 + (n % 26)) + out;
        n = Math.floor(n / 26) - 1;
      } while (n >= 0);
      return out;
    };

    // Precompute objective 4-hex control tint
    const objControlColor = (obj: Hex): { fill: string; stroke: string } => {
      const hasBlue = friendlyShips.some(
        (s) => s.alive && !s.disengaged && hexDistance(s.pos, obj) <= 4,
      );
      const hasRed = enemyShips.some(
        (e) => (!isFullShip(e) || (e.alive && !e.disengaged)) && hexDistance(e.pos, obj) <= 4,
      );
      if (hasBlue && !hasRed) {
        return { fill: "rgba(94, 227, 155, 0.06)", stroke: skin.mint };
      }
      if (hasRed && !hasBlue) {
        return { fill: "rgba(227, 28, 24, 0.08)", stroke: skin.alert };
      }
      if (hasBlue && hasRed) {
        return { fill: "rgba(240, 135, 36, 0.08)", stroke: skin.accentBright };
      }
      return { fill: "rgba(240, 135, 36, 0.03)", stroke: skin.accent };
    };

    const isExtractionMode =
      scenarioMode === "ConvoyEscort" || scenarioMode === "Breakthrough";
    const friendlyEdgeCol = mySide === 0 ? 0 : mapWidth - 1;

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
        const terrainKind = terrainMap.get(key) ?? "DeepWater";
        const corners = hexCorners(cx, cy, effR - 0.5);
        ctx.beginPath();
        corners.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
        ctx.closePath();

        if (terrainKind === "DeepWater") {
          ctx.fillStyle = (col + row) % 2 === 0 ? skin.cellEven : skin.cellOdd;
          ctx.fill();
          if (shelfSet.has(key)) {
            ctx.fillStyle = skin.shelfFill;
            ctx.fill();
          }
        } else {
          const tPat = atlas.getTerrainPattern(terrainKind);
          ctx.fillStyle =
            tPat ??
            (terrainKind === "Shoal"
              ? "#4c9e9a"
              : terrainKind === "LowIsland"
                ? "#8a9972"
                : "#5c6055");
          ctx.fill();
        }

        // Scenario extraction zone highlight (eastern column) & friendly disengagement band
        if (isExtractionMode && col === mapWidth - 1) {
          ctx.fillStyle = "rgba(232, 182, 74, 0.16)";
          ctx.fill();
        } else if (col === friendlyEdgeCol) {
          ctx.fillStyle = "rgba(92, 206, 244, 0.08)";
          ctx.fill();
        }

        if (objectiveSet.has(key)) {
          ctx.fillStyle = "rgba(240, 135, 36, 0.18)";
          ctx.fill();
          ctx.strokeStyle = skin.accent;
          ctx.lineWidth = 2;
          ctx.stroke();
        } else if (terrainKind === "Shoal") {
          ctx.save();
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = "rgba(162, 232, 224, 0.82)";
          ctx.lineWidth = 1.4;
          ctx.stroke();
          ctx.restore();
        } else if (terrainKind === "LowIsland") {
          ctx.strokeStyle = "#d9c89a";
          ctx.lineWidth = 2.0;
          ctx.stroke();
        } else if (terrainKind === "HighIsland") {
          ctx.strokeStyle = "#2b3027";
          ctx.lineWidth = 2.4;
          ctx.stroke();
          // Inner elevation contour ridge
          const inner = hexCorners(cx, cy, effR * 0.56);
          ctx.beginPath();
          inner.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
          ctx.closePath();
          ctx.fillStyle = "rgba(148, 152, 134, 0.42)";
          ctx.fill();
          ctx.strokeStyle = "rgba(42, 46, 38, 0.7)";
          ctx.lineWidth = 1.2;
          ctx.stroke();
        } else {
          ctx.strokeStyle = skin.gridStroke;
          ctx.lineWidth = 1;
          ctx.stroke();
        }

        // Animated white shoreline surf pixels on water-facing island edges
        if ((terrainKind === "LowIsland" || terrainKind === "HighIsland") && effR >= 10) {
          const surfPhase = Math.sin(animTimeMs * 0.004 + col * 1.1 + row * 0.7);
          const surfAlpha = (0.35 + (surfPhase * 0.5 + 0.5) * 0.48).toFixed(2);
          ctx.fillStyle = `rgba(240, 252, 255, ${surfAlpha})`;
          for (let f = 0; f < 6; f++) {
            const nb = stepHex(h, f);
            const nKey = `${nb.q},${nb.r}`;
            const nk = terrainMap.get(nKey);
            if (!nk || nk === "Shoal") {
              const nw = hexToWorld(nb, HEX_RADIUS);
              const [nx, ny] = toScreen(nw.x, nw.y);
              const mx = cx + (nx - cx) * (0.48 + surfPhase * 0.03);
              const my = cy + (ny - cy) * (0.48 + surfPhase * 0.03);
              ctx.fillRect(Math.round(mx - 1), Math.round(my - 1), 3, 2);
            }
          }
        }

        if (
          selectedShip &&
          interactionMode !== "torpedo" &&
          interactionMode !== "interrupt_torpedo" &&
          hexDistance(selectedShip.pos, h) <= selectedShipRangeHex &&
          hexDistance(selectedShip.pos, h) > 0
        ) {
          const d = hexDistance(selectedShip.pos, h);
          ctx.fillStyle = "rgba(77, 140, 196, 0.08)";
          ctx.fill();
          if (selectedShipSecondaryRangeHex > 0 && d <= selectedShipSecondaryRangeHex) {
            ctx.fillStyle = "rgba(244, 194, 89, 0.08)";
            ctx.fill();
            if (d === selectedShipSecondaryRangeHex) {
              ctx.strokeStyle = "rgba(244, 194, 89, 0.38)";
              ctx.lineWidth = 1.2;
              ctx.stroke();
            }
          }
        }

        if (interactionMode === "move" && reachableDestSet.has(key)) {
          const isHot = key === hoveredDestKey;
          ctx.fillStyle = isHot ? "rgba(240, 135, 36, 0.34)" : "rgba(94, 227, 155, 0.22)";
          ctx.fill();
          ctx.strokeStyle = isHot ? skin.accentBright : skin.mint;
          ctx.lineWidth = isHot ? 2.5 : 1.6;
          ctx.stroke();
        }

        const smoke = smokeMap.get(key);
        if (smoke) {
          const pat = atlas.getMistPattern(smoke);
          if (pat) {
            ctx.fillStyle = pat;
            ctx.fill();
          }
        }

        if (squallSet.has(key)) {
          const sqPat = atlas.getSquallPattern();
          if (sqPat) {
            ctx.fillStyle = sqPat;
            ctx.fill();
          } else {
            ctx.fillStyle = "rgba(38, 72, 108, 0.36)";
            ctx.fill();
          }
          ctx.strokeStyle = "rgba(130, 196, 240, 0.58)";
          ctx.lineWidth = 1.3;
          ctx.stroke();
        }
      }
    }

    // Objective 4-hex control radius rings (matches engine.rs distance <= 4)
    for (const obj of objectiveHexes) {
      const ctrl = objControlColor(obj);
      const w = hexToWorld(obj, HEX_RADIUS);
      const [cx, cy] = toScreen(w.x, w.y);
      const ringR = effR * (4 * Math.sqrt(3) * 0.96);
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
      ctx.fillStyle = ctrl.fill;
      ctx.fill();
      ctx.setLineDash([7, 5]);
      ctx.strokeStyle = ctrl.stroke;
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.restore();

      // Pixelated objective center crosshair reticle
      const ix = Math.round(cx);
      const iy = Math.round(cy);
      ctx.fillStyle = skin.accent;
      ctx.fillRect(ix - 8, iy - 1, 5, 2);
      ctx.fillRect(ix + 3, iy - 1, 5, 2);
      ctx.fillRect(ix - 1, iy - 8, 2, 5);
      ctx.fillRect(ix - 1, iy + 3, 2, 5);
      ctx.fillStyle = skin.accentBright;
      ctx.fillRect(ix - 1, iy - 1, 2, 2);
    }

    // Friendly disengagement dashed boundary line
    {
      const edgeH0 = offsetToHex(friendlyEdgeCol, 0);
      const edgeH1 = offsetToHex(friendlyEdgeCol, mapHeight - 1);
      const w0 = hexToWorld(edgeH0, HEX_RADIUS);
      const w1 = hexToWorld(edgeH1, HEX_RADIUS);
      const [x0, y0] = toScreen(w0.x, w0.y);
      const [, y1] = toScreen(w1.x, w1.y);
      const edgeX = mySide === 0 ? x0 - effR : x0 + effR;
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = "rgba(116, 206, 240, 0.52)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(edgeX, y0 - effR);
      ctx.lineTo(edgeX, y1 + effR);
      ctx.stroke();
      ctx.restore();
    }

    // Tier-2 incoming weather arrival forecast zones (pulsing dashed hexes)
    if (incomingWeatherWarnings.length > 0) {
      const warnPulse = 0.45 + (Math.sin(animTimeMs * 0.005) * 0.5 + 0.5) * 0.45;
      for (const warn of incomingWeatherWarnings) {
        if (!warn.hexes || warn.hexes.length === 0) continue;
        const isSq = warn.kind === "Squall";
        const strokeCol = isSq
          ? `rgba(110, 198, 255, ${warnPulse.toFixed(2)})`
          : `rgba(255, 224, 140, ${warnPulse.toFixed(2)})`;
        const fillCol = isSq ? "rgba(64, 146, 224, 0.14)" : "rgba(235, 202, 120, 0.12)";
        let sumX = 0;
        let sumY = 0;
        for (const h of warn.hexes) {
          const hw = hexToWorld(h, HEX_RADIUS);
          const [hx, hy] = toScreen(hw.x, hw.y);
          sumX += hx;
          sumY += hy;
          const corners = hexCorners(hx, hy, effR - 2);
          ctx.save();
          ctx.beginPath();
          corners.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
          ctx.closePath();
          ctx.fillStyle = fillCol;
          ctx.fill();
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = strokeCol;
          ctx.lineWidth = 1.8;
          ctx.stroke();
          ctx.restore();
        }
        const ax = sumX / warn.hexes.length;
        const ay = sumY / warn.hexes.length;
        ctx.save();
        ctx.font = "bold 10px monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const badge = `T${warn.arrival_turn} ${isSq ? "SQ" : "FG"}`;
        const tw = ctx.measureText(badge).width + 6;
        ctx.fillStyle = "rgba(12, 26, 39, 0.84)";
        ctx.fillRect(Math.round(ax - tw / 2), Math.round(ay - 7), Math.round(tw), 14);
        ctx.strokeStyle = isSq ? "#6ec6ff" : "#ffe08c";
        ctx.lineWidth = 1;
        ctx.strokeRect(Math.round(ax - tw / 2), Math.round(ay - 7), Math.round(tw), 14);
        ctx.fillStyle = isSq ? "#bfe4ff" : "#fff2c2";
        ctx.fillText(badge, ax, ay);
        ctx.restore();
      }
    }

    // 4-edge naval chart coordinate axes (A.. across top/bottom, 01.. along left/right)
    if (effR >= 8) {
      ctx.save();
      ctx.font = `bold ${effR >= 16 ? 10 : 8}px "Share Tech Mono", monospace`;
      ctx.fillStyle = skin.axisText;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const colStep = effR < 12 ? 2 : 1;
      for (let col = 0; col < mapWidth; col += colStep) {
        const lbl = colAxisLabel(col);
        const topW = hexToWorld(offsetToHex(col, 0), HEX_RADIUS);
        const botW = hexToWorld(offsetToHex(col, mapHeight - 1), HEX_RADIUS);
        const [tx, ty] = toScreen(topW.x, topW.y);
        const [bx, by] = toScreen(botW.x, botW.y);
        if (tx >= 12 && tx <= size.width - 12) {
          ctx.fillText(lbl, tx, Math.max(10, ty - effR - 8));
          ctx.fillText(lbl, bx, Math.min(size.height - 10, by + effR + 10));
        }
      }
      const rowStep = effR < 12 ? 2 : 1;
      for (let row = 0; row < mapHeight; row += rowStep) {
        const lbl = String(row + 1).padStart(2, "0");
        const lW = hexToWorld(offsetToHex(0, row), HEX_RADIUS);
        const rW = hexToWorld(offsetToHex(mapWidth - 1, row), HEX_RADIUS);
        const [lx, ly] = toScreen(lW.x, lW.y);
        const [rx, ry] = toScreen(rW.x, rW.y);
        if (ly >= 12 && ly <= size.height - 12) {
          ctx.fillText(lbl, Math.max(12, lx - effR - 10), ly);
          ctx.fillText(lbl, Math.min(size.width - 12, rx + effR + 10), ry);
        }
      }
      ctx.restore();
    }

    // 12-direction torpedo fan wedges, 1-hex arming ring, and BOTH enemy & friendly predicted tracks
    if ((interactionMode === "torpedo" || interactionMode === "interrupt_torpedo") && torpedoAimOrigin) {
      const ow = hexToWorld(torpedoAimOrigin.pos, HEX_RADIUS);
      const [ox, oy] = toScreen(ow.x, ow.y);
      const mounts = torpedoAimOrigin.mounts ?? [];
      const scopedMounts =
        torpedoAimOrigin.salvoMode === "SingleMount" &&
        torpedoAimOrigin.mountId !== undefined &&
        torpedoAimOrigin.mountId !== null
          ? mounts.filter((m) => m.id === torpedoAimOrigin.mountId)
          : mounts;
      for (let d12 = 0; d12 < 12; d12++) {
        const valid =
          scopedMounts.length > 0
            ? scopedMounts.some((m) => m.loaded && canMountFireDir12(m.kind, torpedoAimOrigin.facing, d12))
            : mounts.length > 0
              ? false
              : (() => {
                  const rel = (d12 + 12 - ((torpedoAimOrigin.facing * 2) % 12)) % 12;
                  return (rel >= 2 && rel <= 4) || (rel >= 8 && rel <= 10);
                })();
        const ang = dir12ToRadians(d12);
        const inner = effR * 0.92;
        const outer = effR * Math.min(4.6, torpedoAimOrigin.torpedoDef.range_hex * 0.72 + 1.1);
        ctx.save();
        ctx.beginPath();
        ctx.arc(ox, oy, outer, ang - Math.PI / 12 + 0.025, ang + Math.PI / 12 - 0.025);
        ctx.arc(ox, oy, inner, ang + Math.PI / 12 - 0.025, ang - Math.PI / 12 + 0.025, true);
        ctx.closePath();
        ctx.fillStyle = valid ? "rgba(74, 212, 186, 0.13)" : "rgba(185, 60, 60, 0.09)";
        ctx.fill();
        ctx.strokeStyle = valid ? "rgba(74, 212, 186, 0.34)" : "rgba(185, 60, 60, 0.22)";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }
      // 1-hex minimum arming safety ring (dashed white)
      ctx.save();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
      ctx.lineWidth = 1.8;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(ox, oy, effR * 1.48, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // Draw BOTH enemy predicted tracks (crimson-orange) and friendly predicted tracks (cyan-blue)
      const drawPredictedTrackList = (
        tracks: ReadonlyArray<PredictedTrack> | undefined,
        stroke: string,
        dotFill: string,
      ) => {
        if (!tracks) return;
        for (const tr of tracks) {
          if (tr.steps.length === 0) continue;
          const pts = [tr.startPos, ...tr.steps];
          ctx.save();
          ctx.strokeStyle = stroke;
          ctx.lineWidth = 2;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          pts.forEach((p, idx) => {
            const pw = hexToWorld(p, HEX_RADIUS);
            const [px, py] = toScreen(pw.x, pw.y);
            if (idx === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          });
          ctx.stroke();
          ctx.setLineDash([]);
          for (let i = 1; i < pts.length; i++) {
            const pw = hexToWorld(pts[i], HEX_RADIUS);
            const [px, py] = toScreen(pw.x, pw.y);
            ctx.fillStyle = dotFill;
            ctx.beginPath();
            ctx.arc(px, py, i === pts.length - 1 ? 3.5 : 2.1, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }
      };
      drawPredictedTrackList(torpedoAimOrigin.enemyTracks, "rgba(255, 118, 92, 0.78)", "#FF9478");
      drawPredictedTrackList(torpedoAimOrigin.friendlyTracks, "rgba(96, 198, 255, 0.72)", "#85D4FF");
    }

    const drawTorpedoPreview = (preview: TorpedoPreview, color: string, isLive: boolean) => {
      const ow = hexToWorld(preview.origin, HEX_RADIUS);
      const [ox, oy] = toScreen(ow.x, ow.y);
      if (!preview.valid) {
        const nextHex = stepHexDir12(preview.origin, preview.dir, 0);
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

      // Unarmed step-1 hexes (minimum arming distance safety zone)
      for (const uh of preview.unarmedHexes) {
        const uw = hexToWorld(uh, HEX_RADIUS);
        const [ux, uy] = toScreen(uw.x, uw.y);
        const corners = hexCorners(ux, uy, effR - 2.5);
        ctx.save();
        ctx.beginPath();
        corners.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
        ctx.closePath();
        ctx.fillStyle = "rgba(255, 255, 255, 0.14)";
        ctx.fill();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.72)";
        ctx.lineWidth = 1.4;
        ctx.setLineDash([3, 3]);
        ctx.stroke();
        ctx.restore();
      }

      // Armed hexes across all active lanes
      for (const ah of preview.armedHexes) {
        const aw = hexToWorld(ah, HEX_RADIUS);
        const [ax, ay] = toScreen(aw.x, aw.y);
        const corners = hexCorners(ax, ay, effR - 2);
        ctx.save();
        ctx.beginPath();
        corners.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
        ctx.closePath();
        ctx.fillStyle = isLive ? "rgba(74, 242, 208, 0.22)" : "rgba(74, 242, 208, 0.11)";
        ctx.fill();
        ctx.restore();
      }

      // Centerline & flanking 30° lane arrows
      for (const lane of preview.lanes) {
        const lastHex =
          lane.armedHexes[lane.armedHexes.length - 1] ?? lane.unarmedHex ?? null;
        if (!lastHex) continue;
        const ew = hexToWorld(lastHex, HEX_RADIUS);
        const [ex, ey] = toScreen(ew.x, ew.y);
        const isCenter = lane.dir12 === preview.dir;
        ctx.save();
        ctx.strokeStyle = isCenter ? color : "rgba(92, 232, 206, 0.72)";
        ctx.lineWidth = isLive ? (isCenter ? 3 : 2) : isCenter ? 2 : 1.4;
        ctx.setLineDash(isLive ? [7, 4] : [5, 5]);
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(ex, ey);
        ctx.stroke();
        ctx.setLineDash([]);
        drawArrowHead(
          ctx,
          ex,
          ey,
          dir12ToRadians(lane.dir12),
          isLive ? (isCenter ? 10 : 8) : 7,
          isCenter ? color : "#7AF0DA",
          PALETTE.ink,
        );
        ctx.restore();
      }

      // Enemy intercept markers (gold-teal diamond)
      for (const ei of preview.enemyIntercepts) {
        const iw = hexToWorld(ei.hex, HEX_RADIUS);
        const [ix, iy] = toScreen(iw.x, iw.y);
        ctx.save();
        ctx.strokeStyle = "#FFE28A";
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(ix, iy, effR * 0.52, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Friendly-fire hazard markers (pulsing amber-crimson X warning!)
      for (const fh of preview.friendlyHazards) {
        const hw = hexToWorld(fh.hex, HEX_RADIUS);
        const [hx, hy] = toScreen(hw.x, hw.y);
        const s = Math.max(7, effR * 0.42);
        ctx.save();
        ctx.fillStyle = "rgba(255, 82, 66, 0.34)";
        ctx.beginPath();
        ctx.moveTo(hx, hy - s - 4);
        ctx.lineTo(hx + s + 4, hy);
        ctx.lineTo(hx, hy + s + 4);
        ctx.lineTo(hx - s - 4, hy);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = "#FF5A52";
        ctx.lineWidth = 2.4;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(hx - s * 0.55, hy - s * 0.55);
        ctx.lineTo(hx + s * 0.55, hy + s * 0.55);
        ctx.moveTo(hx + s * 0.55, hy - s * 0.55);
        ctx.lineTo(hx - s * 0.55, hy + s * 0.55);
        ctx.strokeStyle = "#FFE28A";
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
      }
    };

    const drawMovePath = (
      path: Hex[],
      endFacing: number,
      strokeColor: string,
      width: number,
      dashed: boolean,
      showDots: boolean,
    ) => {
      if (path.length < 2) {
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

    for (const ct of committedTorpedoPreviews) {
      drawTorpedoPreview(ct.preview, "#4AD4BA", false);
    }

    if (interactionMode === "move" && hoveredMove) {
      drawMovePath(hoveredMove.path, hoveredMove.endFacing, "#FFE28A", 3.6, false, true);
    }

    if (hoveredTorpedo) {
      drawTorpedoPreview(hoveredTorpedo, hoveredTorpedo.valid ? "#5CE8CE" : "#E05555", true);
    }

    // Emergency map previews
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

    // Helper: draw chain-connectivity links (<= 4 hexes) between participating friendly ships
    const drawChainLinks = (shipIds: number[], stroke: string, dashed: boolean) => {
      const ships = shipIds
        .map((id) => friendlyShips.find((s) => s.id === id && s.alive && !s.disengaged))
        .filter((s): s is ShipState => Boolean(s));
      ctx.save();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2;
      if (dashed) ctx.setLineDash([5, 4]);
      for (let i = 0; i < ships.length; i++) {
        for (let j = i + 1; j < ships.length; j++) {
          if (hexDistance(ships[i].pos, ships[j].pos) <= 4) {
            const p1 = hexToWorld(ships[i].pos, HEX_RADIUS);
            const p2 = hexToWorld(ships[j].pos, HEX_RADIUS);
            const [x1, y1] = toScreen(p1.x, p1.y);
            const [x2, y2] = toScreen(p2.x, p2.y);
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    };

    const drawConvergingLines = (shipIds: number[], targetHex: Hex, stroke: string, dashed: boolean) => {
      const tw = hexToWorld(targetHex, HEX_RADIUS);
      const [tx, ty] = toScreen(tw.x, tw.y);
      ctx.save();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = dashed ? 2.2 : 2.6;
      if (dashed) ctx.setLineDash([6, 4]);
      for (const id of shipIds) {
        const s = friendlyShips.find((f) => f.id === id && f.alive && !f.disengaged);
        if (!s) continue;
        const sw = hexToWorld(s.pos, HEX_RADIUS);
        const [sx, sy] = toScreen(sw.x, sw.y);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(tx, ty);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(tx, ty, effR * 0.85, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    };

    const drawWallOverlay = (
      wallPreviews: CoordTorpedoWallShipPreview[] | undefined,
      targetHex: Hex | null,
      isDraft: boolean,
    ) => {
      if (targetHex) {
        const tw = hexToWorld(targetHex, HEX_RADIUS);
        const [tx, ty] = toScreen(tw.x, tw.y);
        ctx.save();
        ctx.strokeStyle = isDraft ? "#5CE8CE" : "rgba(92, 232, 206, 0.72)";
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.arc(tx, ty, effR * 0.9, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      for (const wp of wallPreviews ?? []) {
        const ow = hexToWorld(wp.originPos, HEX_RADIUS);
        const [ox, oy] = toScreen(ow.x, ow.y);
        if (wp.inArc && wp.preview) {
          drawTorpedoPreview(wp.preview, isDraft ? "#5CE8CE" : "rgba(74, 212, 186, 0.85)", isDraft);
        } else {
          // Out-of-arc warning marker (crimson X ring)
          ctx.save();
          ctx.strokeStyle = "#FF5A52";
          ctx.lineWidth = 2.4;
          ctx.beginPath();
          ctx.arc(ox, oy, effR * 0.78, 0, Math.PI * 2);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(ox - 6, oy - 6);
          ctx.lineTo(ox + 6, oy + 6);
          ctx.moveTo(ox + 6, oy - 6);
          ctx.lineTo(ox - 6, oy + 6);
          ctx.stroke();
          ctx.restore();
        }
      }
    };

    // Committed coordinated overlays
    for (const co of committedCoordOverlays) {
      if (co.kind === "conc_fire") {
        drawChainLinks(co.shipIds, "rgba(255, 198, 92, 0.65)", true);
        const tgt = co.targetEnemyId
          ? enemyShips.find((e) => e.id === co.targetEnemyId)?.pos ?? co.targetHex
          : co.targetHex;
        if (tgt) drawConvergingLines(co.shipIds, tgt, "rgba(255, 190, 85, 0.85)", false);
      } else if (co.kind === "torp_wall") {
        drawChainLinks(co.shipIds, "rgba(92, 232, 206, 0.55)", true);
        const tgt = co.targetEnemyId
          ? enemyShips.find((e) => e.id === co.targetEnemyId)?.pos ?? co.targetHex
          : co.targetHex;
        drawWallOverlay(co.wallPreviews, tgt, false);
      }
    }

    // Active coordinated draft overlay
    if (coordDraftOverlay) {
      const accent = coordDraftOverlay.kind === "conc_fire" ? "#FFD166" : "#5CE8CE";
      drawChainLinks(coordDraftOverlay.selectedShipIds, accent, false);

      // Highlight selected participants & reachable chain candidates
      for (const sid of coordDraftOverlay.selectedShipIds) {
        const s = friendlyShips.find((f) => f.id === sid && f.alive && !f.disengaged);
        if (!s) continue;
        const sw = hexToWorld(s.pos, HEX_RADIUS);
        const [sx, sy] = toScreen(sw.x, sw.y);
        ctx.save();
        ctx.strokeStyle = accent;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(sx, sy, effR * 0.92, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      for (const rid of coordDraftOverlay.reachableShipIds) {
        const s = friendlyShips.find((f) => f.id === rid && f.alive && !f.disengaged);
        if (!s) continue;
        const sw = hexToWorld(s.pos, HEX_RADIUS);
        const [sx, sy] = toScreen(sw.x, sw.y);
        ctx.save();
        ctx.strokeStyle = coordDraftOverlay.kind === "conc_fire" ? "rgba(255, 209, 102, 0.72)" : "rgba(92, 232, 206, 0.72)";
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.arc(sx, sy, effR * 0.88, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      if (coordDraftOverlay.kind === "conc_fire") {
        const tgt = coordDraftOverlay.targetEnemyId
          ? enemyShips.find((e) => e.id === coordDraftOverlay.targetEnemyId)?.pos ?? coordDraftOverlay.targetHex
          : coordDraftOverlay.targetHex;
        if (tgt) drawConvergingLines(coordDraftOverlay.selectedShipIds, tgt, "#FFD166", true);
      } else {
        const tgt = coordDraftOverlay.targetEnemyId
          ? enemyShips.find((e) => e.id === coordDraftOverlay.targetEnemyId)?.pos ?? coordDraftOverlay.targetHex
          : coordDraftOverlay.targetHex;
        drawWallOverlay(coordDraftOverlay.wallPreviews, tgt, true);
      }
    }

    // Compact ship lock badges (DC / 集 / 雷) next to locked friendly ships
    if (shipLockBadges) {
      for (const [sidStr, badges] of Object.entries(shipLockBadges)) {
        if (!badges || badges.length === 0) continue;
        const s = friendlyShips.find((f) => f.id === Number(sidStr) && f.alive && !f.disengaged);
        if (!s) continue;
        const sw = hexToWorld(s.pos, HEX_RADIUS);
        const [sx, sy] = toScreen(sw.x, sw.y);
        const text = badges.join("·");
        ctx.save();
        ctx.font = "bold 9px sans-serif";
        const tw = ctx.measureText(text).width + 6;
        const bx = sx + effR * 0.45;
        const by = sy - effR * 0.85;
        ctx.fillStyle = "rgba(16, 35, 52, 0.9)";
        ctx.strokeStyle = "#E9D295";
        ctx.lineWidth = 1;
        ctx.fillRect(bx, by, tw, 13);
        ctx.strokeRect(bx, by, tw, 13);
        ctx.fillStyle = "#FFE28A";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(text, bx + 3, by + 6.5);
        ctx.restore();
      }
    }

    // Helper to fill a hex cell softly for illumination cones/zones
    const drawIllumHexFill = (h: Hex, fill: string, stroke?: string) => {
      const w = hexToWorld(h, HEX_RADIUS);
      const [sx, sy] = toScreen(w.x, w.y);
      const corners = hexCorners(sx, sy, effR - 1);
      ctx.beginPath();
      ctx.moveTo(corners[0][0], corners[0][1]);
      for (let i = 1; i < corners.length; i += 1) ctx.lineTo(corners[i][0], corners[i][1]);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    };

    // Active star shell illumination zones (visible to both sides)
    for (const z of starShellZones) {
      const w = hexToWorld(z.center, HEX_RADIUS);
      const [cx, cy] = toScreen(w.x, w.y);
      const rr = (z.radius + 0.45) * effR * 1.55;
      ctx.save();
      const grad = ctx.createRadialGradient(cx, cy, Math.max(4, effR * 0.25), cx, cy, rr);
      grad.addColorStop(0, "rgba(255, 240, 170, 0.34)");
      grad.addColorStop(0.6, "rgba(255, 209, 102, 0.16)");
      grad.addColorStop(1, "rgba(255, 190, 70, 0.0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, rr, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = "rgba(255, 224, 122, 0.85)";
      ctx.lineWidth = 1.8;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.arc(cx, cy, rr * 0.92, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Turns-left badge
      const badge = `☀ ${z.turns_left}T`;
      ctx.font = "bold 10px monospace";
      const tw = ctx.measureText(badge).width + 8;
      ctx.fillStyle = "rgba(20, 26, 36, 0.86)";
      ctx.fillRect(cx - tw / 2, cy - rr * 0.92 - 7, tw, 14);
      ctx.strokeStyle = "rgba(255, 224, 122, 0.85)";
      ctx.lineWidth = 1;
      ctx.strokeRect(cx - tw / 2, cy - rr * 0.92 - 7, tw, 14);
      ctx.fillStyle = "#FFE89A";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(badge, cx, cy - rr * 0.92);
      ctx.restore();
    }

    // Active searchlight cones (LOS-clipped 60° warm gold beams)
    for (const b of searchlightBeams) {
      const coneHexes = computeSearchlightConeHexes(
        b.origin,
        b.dir,
        b.range_hex,
        mapWidth,
        mapHeight,
        terrainMap,
        smokeMap,
      );
      const isMine = b.owner_side === mySide;
      const fill = isMine ? "rgba(255, 232, 130, 0.23)" : "rgba(255, 198, 102, 0.22)";
      const stroke = isMine ? "rgba(255, 238, 160, 0.35)" : "rgba(255, 175, 92, 0.38)";
      ctx.save();
      for (const h of coneHexes) {
        drawIllumHexFill(h, fill, stroke);
      }
      const ow = hexToWorld(b.origin, HEX_RADIUS);
      const [ox, oy] = toScreen(ow.x, ow.y);
      const angle = dir12ToRadians(b.dir);
      const beamLen = (b.range_hex + 0.3) * effR * 1.68;
      ctx.strokeStyle = isMine ? "rgba(255, 244, 184, 0.7)" : "rgba(255, 186, 106, 0.7)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.lineTo(ox + Math.cos(angle - Math.PI / 6) * beamLen, oy + Math.sin(angle - Math.PI / 6) * beamLen);
      ctx.moveTo(ox, oy);
      ctx.lineTo(ox + Math.cos(angle + Math.PI / 6) * beamLen, oy + Math.sin(angle + Math.PI / 6) * beamLen);
      ctx.stroke();
      ctx.restore();
    }

    // Planned star shells (dashed preview)
    for (const ps of plannedStarShells) {
      const w = hexToWorld(ps.target, HEX_RADIUS);
      const [cx, cy] = toScreen(w.x, w.y);
      const rr = (ps.radius + 0.4) * effR * 1.55;
      ctx.save();
      ctx.strokeStyle = "rgba(255, 232, 130, 0.85)";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.arc(cx, cy, rr * 0.92, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = "rgba(255, 232, 130, 0.08)";
      ctx.fill();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Planned searchlights
    for (const pl of plannedSearchlights) {
      const coneHexes = computeSearchlightConeHexes(
        pl.origin,
        pl.dir,
        pl.range,
        mapWidth,
        mapHeight,
        terrainMap,
        smokeMap,
      );
      ctx.save();
      for (const h of coneHexes) {
        drawIllumHexFill(h, "rgba(255, 240, 160, 0.14)", "rgba(255, 232, 130, 0.25)");
      }
      ctx.restore();
    }

    // Live Star Shell aiming range ring + hover burst preview
    if (interactionMode === "star_shell" && starShellAimDraft) {
      const caster = friendlyShips.find((s) => s.id === starShellAimDraft.shipId && s.alive && !s.disengaged);
      if (caster) {
        const cw = hexToWorld(caster.pos, HEX_RADIUS);
        const [cx, cy] = toScreen(cw.x, cw.y);
        const maxPx = starShellAimDraft.range * effR * 1.68;
        ctx.save();
        ctx.strokeStyle = "rgba(255, 224, 122, 0.55)";
        ctx.lineWidth = 1.5;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.arc(cx, cy, maxPx, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        if (hoveredStarShellAim) {
          const tw = hexToWorld(hoveredStarShellAim.targetHex, HEX_RADIUS);
          const [tx, ty] = toScreen(tw.x, tw.y);
          const rr = (hoveredStarShellAim.radius + 0.45) * effR * 1.55;
          ctx.strokeStyle = hoveredStarShellAim.inRange ? "#FFE27A" : "#FF6B6B";
          ctx.fillStyle = hoveredStarShellAim.inRange ? "rgba(255, 226, 122, 0.20)" : "rgba(255, 107, 107, 0.16)";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(tx, ty, rr * 0.92, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(tx, ty);
          ctx.setLineDash([3, 3]);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.restore();
      }
    }

    // Live Searchlight aiming cone preview
    if (
      (interactionMode === "searchlight" || interactionMode === "interrupt_searchlight") &&
      searchlightAimDraft &&
      hoveredSearchlightAim
    ) {
      const caster = friendlyShips.find((s) => s.id === searchlightAimDraft.shipId && s.alive && !s.disengaged);
      if (caster) {
        const coneHexes = computeSearchlightConeHexes(
          caster.pos,
          hoveredSearchlightAim.dir12,
          hoveredSearchlightAim.range,
          mapWidth,
          mapHeight,
          terrainMap,
          smokeMap,
        );
        ctx.save();
        for (const h of coneHexes) {
          drawIllumHexFill(h, "rgba(255, 238, 150, 0.30)", "rgba(255, 244, 184, 0.50)");
        }
        const cw = hexToWorld(caster.pos, HEX_RADIUS);
        const [cx, cy] = toScreen(cw.x, cw.y);
        const angle = dir12ToRadians(hoveredSearchlightAim.dir12);
        const beamLen = (hoveredSearchlightAim.range + 0.3) * effR * 1.68;
        ctx.strokeStyle = "#FFF0A8";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(angle - Math.PI / 6) * beamLen, cy + Math.sin(angle - Math.PI / 6) * beamLen);
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(angle + Math.PI / 6) * beamLen, cy + Math.sin(angle + Math.PI / 6) * beamLen);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Contact cues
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

    // Enemy hover sightline beam
    if (selectedShip && hoveredEnemy) {
      const sw = hexToWorld(selectedShip.pos, HEX_RADIUS);
      const tw = hexToWorld(hoveredEnemy.enemy.pos, HEX_RADIUS);
      const [sx, sy] = toScreen(sw.x, sw.y);
      const [tx, ty] = toScreen(tw.x, tw.y);
      const beamColor = hoveredEnemy.est.inRange ? "#FFE28A" : "#E05555";
      ctx.save();
      ctx.strokeStyle = beamColor;
      ctx.lineWidth = 2.4;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(tx, ty, effR * 0.95, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Looping Torpedo Intercept Prediction Animation
    if (torpedoPrediction && torpedoPrediction.frames.length >= 1) {
      const frames = torpedoPrediction.frames;
      const stepCount = Math.max(0, frames.length - 1);
      const travelMs = stepCount * PRED_STEP_MS;
      const totalCycleMs = travelMs + PRED_HOLD_MS;
      const cyclePos = totalCycleMs > 0 ? animTimeMs % totalCycleMs : 0;

      // Full projected torpedo track rail
      if (frames.length >= 2) {
        const startW = hexToWorld(frames[0].torpPos, HEX_RADIUS);
        const endW = hexToWorld(frames[frames.length - 1].torpPos, HEX_RADIUS);
        const [stx, sty] = toScreen(startW.x, startW.y);
        const [etx, ety] = toScreen(endW.x, endW.y);
        ctx.save();
        ctx.strokeStyle = torpedoPrediction.isMine ? "rgba(74, 242, 208, 0.72)" : "rgba(255, 90, 82, 0.78)";
        ctx.lineWidth = 2.5;
        ctx.setLineDash([8, 5]);
        ctx.beginPath();
        ctx.moveTo(stx, sty);
        ctx.lineTo(etx, ety);
        ctx.stroke();
        ctx.setLineDash([]);
        drawArrowHead(
          ctx,
          etx,
          ety,
          dir12ToRadians(torpedoPrediction.dir),
          9,
          torpedoPrediction.isMine ? "#4AF2D0" : "#FF5A52",
          PALETTE.ink,
        );
        ctx.restore();
      }

      // Projected ship path rails (for ships that move during the prediction)
      if (frames.length >= 2) {
        const firstShips = frames[0].shipPositions;
        for (const baseShip of firstShips) {
          const pts: Array<[number, number]> = [];
          let moved = false;
          for (const f of frames) {
            const sp = f.shipPositions.find((x) => x.id === baseShip.id);
            if (!sp) continue;
            if (sp.pos.q !== baseShip.pos.q || sp.pos.r !== baseShip.pos.r) moved = true;
            const sw = hexToWorld(sp.pos, HEX_RADIUS);
            pts.push(toScreen(sw.x, sw.y));
          }
          if (!moved || pts.length < 2) continue;
          ctx.save();
          ctx.strokeStyle =
            baseShip.id === torpedoPrediction.impact?.targetShipId
              ? "rgba(255, 190, 85, 0.85)"
              : "rgba(183, 203, 216, 0.45)";
          ctx.lineWidth = baseShip.id === torpedoPrediction.impact?.targetShipId ? 2 : 1.4;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          pts.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
          ctx.stroke();
          ctx.restore();
        }
      }

      // Interpolate current animated frame
      let fIdx = 0;
      let tLerp = 0;
      const inHold = cyclePos >= travelMs;
      if (inHold) {
        fIdx = stepCount;
        tLerp = 0;
      } else if (stepCount > 0) {
        const exact = cyclePos / PRED_STEP_MS;
        fIdx = Math.min(stepCount - 1, Math.floor(exact));
        tLerp = exact - fIdx;
      }
      const fA = frames[fIdx];
      const fB = frames[Math.min(frames.length - 1, fIdx + 1)];

      // Draw ghost ships interpolated between fA and fB
      const spriteSize = Math.max(22, Math.round(30 * zoom));
      for (const sA of fA.shipPositions) {
        const sB = fB.shipPositions.find((x) => x.id === sA.id) ?? sA;
        if (
          sA.pos.q === frames[0].shipPositions.find((x) => x.id === sA.id)?.pos.q &&
          sA.pos.r === frames[0].shipPositions.find((x) => x.id === sA.id)?.pos.r &&
          sB.pos.q === sA.pos.q &&
          sB.pos.r === sA.pos.r
        ) {
          continue; // skip stationary ships that overlap live tokens
        }
        const wA = hexToWorld(sA.pos, HEX_RADIUS);
        const wB = hexToWorld(sB.pos, HEX_RADIUS);
        const [gx, gy] = toScreen(wA.x + (wB.x - wA.x) * tLerp, wA.y + (wB.y - wA.y) * tLerp);
        const sprite = atlas.getShipSprite(sA.shipClass, sB.facing, sA.faction, sA.hullId);
        ctx.save();
        ctx.globalAlpha = 0.62;
        ctx.drawImage(sprite, Math.round(gx - spriteSize / 2), Math.round(gy - spriteSize / 2), spriteSize, spriteSize);
        ctx.strokeStyle = sA.id === torpedoPrediction.impact?.targetShipId ? "#FFAE42" : "#B8E6FF";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(gx - spriteSize / 2 - 2, gy - spriteSize / 2 - 2, spriteSize + 4, spriteSize + 4);
        ctx.restore();
      }

      // Highlight footprint hexes around all active ghost torpedoes in the salvo
      for (const fh of fA.footprint) {
        const fw = hexToWorld(fh, HEX_RADIUS);
        const [fx, fy] = toScreen(fw.x, fw.y);
        const corners = hexCorners(fx, fy, effR - 2);
        ctx.save();
        ctx.beginPath();
        corners.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
        ctx.closePath();
        ctx.fillStyle = torpedoPrediction.isMine ? "rgba(74, 242, 208, 0.2)" : "rgba(255, 90, 82, 0.24)";
        ctx.fill();
        ctx.restore();
      }

      // Interpolate EVERY active torpedo in the salvo (grouped slightly if stacked)
      const ghostUnitsA = fA.torpedoes ?? [];
      if (ghostUnitsA.length > 0) {
        const ghostGroups = new Map<string, Array<{ a: typeof ghostUnitsA[number]; b: typeof ghostUnitsA[number] }>>();
        for (const uA of ghostUnitsA) {
          if (!uA.active) continue;
          const uB = fB.torpedoes?.find((x) => x.id === uA.id) ?? uA;
          const gk = `${uA.pos.q},${uA.pos.r},${uA.dir}`;
          const list = ghostGroups.get(gk) ?? [];
          list.push({ a: uA, b: uB });
          ghostGroups.set(gk, list);
        }
        for (const list of ghostGroups.values()) {
          const drawCount = Math.min(3, list.length);
          const lead = list[0];
          const perp = dir12ToRadians(lead.a.dir) + Math.PI / 2;
          for (let i = 0; i < drawCount; i++) {
            const { a, b } = list[i];
            const twA = hexToWorld(a.pos, HEX_RADIUS);
            const twB = hexToWorld(b.pos, HEX_RADIUS);
            const off = drawCount === 1 ? 0 : (i - (drawCount - 1) / 2) * 5.5 * Math.max(0.8, zoom);
            const [gtx, gty] = toScreen(twA.x + (twB.x - twA.x) * tLerp, twA.y + (twB.y - twA.y) * tLerp);
            drawTorpedoIcon(
              ctx,
              atlas,
              gtx + Math.cos(perp) * off,
              gty + Math.sin(perp) * off,
              a.dir,
              torpedoPrediction.isMine,
              zoom * 1.1,
              pulsePhase * 1.6,
              i === drawCount - 1 && list.length > 1 ? `×${list.length}` : undefined,
              true,
              a.armed,
            );
          }
        }
      }

      // Impact explosion shockwave ring during hold phase
      if (inHold && torpedoPrediction.impact) {
        const iw = hexToWorld(torpedoPrediction.impact.hex, HEX_RADIUS);
        const [ix, iy] = toScreen(iw.x, iw.y);
        const holdFrac = Math.min(1, (cyclePos - travelMs) / PRED_HOLD_MS);
        const ringR = effR * (0.45 + holdFrac * 1.35);
        const isFf = torpedoPrediction.impact.friendlyFire;
        ctx.save();
        ctx.strokeStyle = isFf
          ? `rgba(255, 59, 48, ${1 - holdFrac * 0.65})`
          : `rgba(255, 112, 67, ${1 - holdFrac * 0.7})`;
        ctx.lineWidth = (isFf ? 5 : 4) * (1 - holdFrac * 0.45);
        ctx.beginPath();
        ctx.arc(ix, iy, ringR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = isFf
          ? `rgba(255, 82, 66, ${0.48 * (1 - holdFrac)})`
          : `rgba(255, 196, 77, ${0.45 * (1 - holdFrac)})`;
        ctx.beginPath();
        ctx.arc(ix, iy, effR * 0.72, 0, Math.PI * 2);
        ctx.fill();

        // Crisp impact X-crosshair
        ctx.strokeStyle = isFf ? "#FFE28A" : "#FFFFFF";
        ctx.lineWidth = 2.6;
        const cSz = 9 * Math.max(0.85, zoom);
        ctx.beginPath();
        ctx.moveTo(ix - cSz, iy - cSz);
        ctx.lineTo(ix + cSz, iy + cSz);
        ctx.moveTo(ix + cSz, iy - cSz);
        ctx.lineTo(ix - cSz, iy + cSz);
        ctx.stroke();
        ctx.restore();
      }
    }

    // High-Visibility 12-Dir Stacked Pixel Torpedoes & Foaming Wakes
    const torpGroups = new Map<string, CanvasTorpedo[]>();
    for (const t of renderTorpedoes) {
      const gk = `${t.pos.q},${t.pos.r},${t.isMine ? 1 : 0}`;
      const list = torpGroups.get(gk) ?? [];
      list.push(t);
      torpGroups.set(gk, list);
    }

    const fleckSize = Math.max(2, Math.round(2.5 * zoom));
    const drawPixelFoamFlecks = (
      x0: number,
      y0: number,
      x1: number,
      y1: number,
      stepPx: number,
      phaseShift: number,
      alphaBase: number,
      wakeAccent: string,
    ) => {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len = Math.hypot(dx, dy);
      if (len < 2) return;
      const nx = -dy / len;
      const ny = dx / len;
      const count = Math.max(1, Math.floor(len / stepPx));
      for (let k = 0; k < count; k++) {
        const frac = ((k + phaseShift) % count) / count;
        const jitter = ((k % 3) - 1) * (fleckSize * 0.9);
        const fx = Math.round(x0 + dx * frac + nx * jitter - fleckSize / 2);
        const fy = Math.round(y0 + dy * frac + ny * jitter - fleckSize / 2);
        ctx.fillStyle = k % 2 === 0 ? `rgba(255, 255, 255, ${alphaBase})` : wakeAccent;
        ctx.globalAlpha = k % 2 === 0 ? 1 : alphaBase * 0.72;
        ctx.fillRect(fx, fy, fleckSize, fleckSize);
      }
      ctx.globalAlpha = 1;
    };

    for (const group of torpGroups.values()) {
      const lead = group[0];
      const headW = hexToWorld(lead.pos, HEX_RADIUS);
      const [hx, hy] = toScreen(headW.x, headW.y);
      const wakePts: Array<[number, number]> = [];
      for (const tp of lead.trail) {
        const tw = hexToWorld(tp, HEX_RADIUS);
        wakePts.push(toScreen(tw.x, tw.y));
      }
      const isLowWake = Boolean(lead.isOxygen);
      // Guarantee a visible rear foaming wake even on the launch pulse (shorter for low-wake oxygen torpedoes)
      if (wakePts.length < 2) {
        const backRad = dir12ToRadians((lead.dir + 6) % 12);
        const tailLen = effR * (isLowWake ? 0.75 : 1.4);
        wakePts.unshift([Math.round(hx + Math.cos(backRad) * tailLen), Math.round(hy + Math.sin(backRad) * tailLen)]);
      } else {
        wakePts.push([hx, hy]);
      }

      const wakeGlow = isLowWake
        ? lead.isMine
          ? "rgba(74, 242, 208, 0.22)"
          : "rgba(255, 95, 82, 0.26)"
        : lead.isMine
          ? "rgba(74, 242, 208, 0.45)"
          : "rgba(255, 95, 82, 0.52)";
      const wakeAccent = lead.isMine ? "#B8FFF0" : "#FFD0C7";

      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      // Wide outer glow wake (thinner & fainter for low-wake oxygen torpedoes)
      ctx.strokeStyle = wakeGlow;
      ctx.lineWidth = isLowWake ? Math.max(2.6, 4.0 * zoom) : Math.max(5, 7.5 * zoom);
      ctx.beginPath();
      wakePts.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
      ctx.stroke();

      // Inner bright white foaming dashed centerline (fainter & sparser for low-wake oxygen torpedoes)
      ctx.strokeStyle = isLowWake ? "rgba(225, 246, 255, 0.42)" : "rgba(244, 252, 255, 0.94)";
      ctx.lineWidth = isLowWake ? Math.max(1.0, 1.3 * zoom) : Math.max(1.8, 2.3 * zoom);
      ctx.setLineDash(isLowWake ? [3, 6] : [5, 4]);
      ctx.lineDashOffset = -(animTimeMs * 0.02);
      ctx.beginPath();
      wakePts.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
      ctx.stroke();
      ctx.setLineDash([]);

      // Pixel-snapped square foam flecks along the main wake path
      const drift = (animTimeMs * 0.0025) % 1;
      const baseFleckStep = Math.max(7, Math.round(9 * zoom));
      const fleckStep = isLowWake ? baseFleckStep * 2 : baseFleckStep;
      const fleckAlpha = isLowWake ? 0.35 : 0.9;
      for (let i = 0; i < wakePts.length - 1; i++) {
        const [x0, y0] = wakePts[i];
        const [x1, y1] = wakePts[i + 1];
        drawPixelFoamFlecks(x0, y0, x1, y1, fleckStep, drift + i * 0.37, fleckAlpha, wakeAccent);
      }
      ctx.restore();

      // Draw up to 3 staggered pixel-art torpedo sprites per hex stack
      const drawCount = Math.min(3, group.length);
      const perp = dir12ToRadians(lead.dir) + Math.PI / 2;
      const isPredTarget = group.some((t) => torpedoPrediction?.salvoId === t.salvoId);
      const badgeLabel =
        group.length > 1 ? `#${lead.salvoId} ×${group.length}` : `#${lead.salvoId}`;
      for (let i = 0; i < drawCount; i++) {
        const u = group[i];
        const off = drawCount === 1 ? 0 : (i - (drawCount - 1) / 2) * 5.5 * Math.max(0.8, zoom);
        drawTorpedoIcon(
          ctx,
          atlas,
          hx + Math.cos(perp) * off,
          hy + Math.sin(perp) * off,
          u.dir,
          u.isMine,
          zoom * (isPredTarget ? 1.18 : 1.0),
          pulsePhase,
          i === drawCount - 1 ? badgeLabel : undefined,
          false,
          u.armed,
        );
      }
    }

    // Air mission helper: bearing radians pointing North=0 clockwise
    const bearingRadBetween = (from: Hex, to: Hex): number => {
      if (from.q === to.q && from.r === to.r) return 0;
      const wf = hexToWorld(from, HEX_RADIUS);
      const wt = hexToWorld(to, HEX_RADIUS);
      return Math.atan2(wt.x - wf.x, -(wt.y - wf.y));
    };

    const drawAirHexRadiusRing = (center: Hex, radiusHex: number, stroke: string, dash: number[], fill?: string) => {
      if (radiusHex <= 0) return;
      const cw = hexToWorld(center, HEX_RADIUS);
      const [cx, cy] = toScreen(cw.x, cw.y);
      const rPx = HEX_RADIUS * zoom * (radiusHex * 1.732);
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, rPx, 0, Math.PI * 2);
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.4;
      ctx.setLineDash(dash);
      ctx.stroke();
      ctx.restore();
    };

    const drawAirPill = (x: number, y: number, text: string, bg: string, fg: string, border: string) => {
      ctx.save();
      ctx.font = "bold 9px ui-monospace, SFMono-Regular, Menlo, monospace";
      const tw = ctx.measureText(text).width;
      const pw = tw + 8;
      const ph = 13;
      ctx.fillStyle = bg;
      ctx.strokeStyle = border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(x - pw / 2, y - ph / 2, pw, ph, 3);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = fg;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text, x, y + 0.5);
      ctx.restore();
    };

    const drawAirPath = (path: Hex[], stroke: string, width: number, dash: number[]) => {
      if (path.length < 2) return;
      ctx.save();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      path.forEach((h, idx) => {
        const hw = hexToWorld(h, HEX_RADIUS);
        const [px, py] = toScreen(hw.x, hw.y);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.restore();
    };

    // During air aiming: show enemy secondary-AA envelopes (4-hex outer amber, 2-hex inner red, 3-hex standoff)
    if ((interactionMode === "air_hex" || interactionMode === "air_enemy") && airAimDraft) {
      const activeEnemies = enemyShips.filter((e) => !isFullShip(e) || (e.alive && !e.disengaged));
      for (const en of activeEnemies) {
        drawAirHexRadiusRing(en.pos, 4, "rgba(244, 194, 89, 0.50)", [5, 4], "rgba(244, 194, 89, 0.04)");
        if (!airAimDraft.isStrike) {
          drawAirHexRadiusRing(en.pos, 3, "rgba(92, 232, 206, 0.35)", [3, 4]);
        }
        drawAirHexRadiusRing(en.pos, 2, "rgba(229, 83, 75, 0.70)", [3, 3], "rgba(229, 83, 75, 0.08)");
      }
      if (hoveredAirPreview) {
        const stroke = airAimDraft.isStrike
          ? "#FF9E68"
          : airAimDraft.isSpotting
            ? "#FFE28A"
            : airAimDraft.allowFriendlyEscort
              ? "#5EE39B"
              : "#68D8F8";
        drawAirPath(hoveredAirPreview.preview.path, stroke, 2.2, [5, 4]);
        const endHex = hoveredAirPreview.preview.finalHex;
        drawAirHexRadiusRing(
          hoveredAirPreview.targetHex,
          airAimDraft.radius,
          stroke,
          [4, 3],
          airAimDraft.isStrike
            ? "rgba(255, 130, 80, 0.08)"
            : airAimDraft.allowFriendlyEscort
              ? "rgba(94, 227, 155, 0.08)"
              : "rgba(104, 216, 248, 0.07)",
        );
        if (airAimDraft.isSpotting && airAimDraft.spotForShipId != null) {
          const benShip = friendlyShips.find((s) => s.id === airAimDraft.spotForShipId && s.alive && !s.disengaged);
          if (benShip) {
            drawAirPath([endHex, benShip.pos], "rgba(255, 226, 138, 0.85)", 1.5, [2, 3]);
          }
        }
        const ew = hexToWorld(endHex, HEX_RADIUS);
        const [ex, ey] = toScreen(ew.x, ew.y);
        const pillText =
          hoveredAirPreview.escortShipId != null
            ? `${airAimDraft.tag} · #${hoveredAirPreview.escortShipId}`
            : airAimDraft.tag;
        drawAirPill(ex, ey - 10, pillText, "rgba(12, 24, 36, 0.90)", stroke, stroke);
      }
    }

    // Committed air launch previews during planning
    for (const cp of committedAirPreviews) {
      const stroke = cp.isStrike
        ? "#FF9E68"
        : cp.spotForShipId != null
          ? "#FFE28A"
          : cp.isCap
            ? "#5EE39B"
            : "#68D8F8";
      drawAirPath(cp.path, stroke, 1.8, [5, 4]);
      drawAirHexRadiusRing(
        cp.dest,
        cp.radius,
        stroke,
        [4, 4],
        cp.isCap ? "rgba(94, 227, 155, 0.06)" : undefined,
      );
      const dw = hexToWorld(cp.dest, HEX_RADIUS);
      const [dx, dy] = toScreen(dw.x, dw.y);
      drawAirPill(dx, dy - 10, `+${cp.tag}`, "rgba(12, 24, 36, 0.88)", stroke, stroke);
      if (cp.spotForShipId != null) {
        const benShip = friendlyShips.find((s) => s.id === cp.spotForShipId && s.alive && !s.disengaged);
        const last = cp.path[cp.path.length - 1] ?? cp.dest;
        if (benShip) {
          drawAirPath([last, benShip.pos], "rgba(255, 226, 138, 0.65)", 1.2, [2, 3]);
        }
      }
      if (cp.isCap && cp.escortShipId != null) {
        const escShip = friendlyShips.find((s) => s.id === cp.escortShipId && s.alive && !s.disengaged);
        if (escShip) {
          drawAirPath([cp.origin, escShip.pos], "rgba(94, 227, 155, 0.68)", 1.3, [2, 3]);
        }
      }
    }

    // Active friendly flights (pixel sprites + badges + radius rings + spotting link)
    const activeFlights = flights.filter((f) => f.active);
    const flightCountByHex = new Map<string, number>();
    const flightIdxByHex = new Map<string, number>();
    for (const fl of activeFlights) {
      const key = `${fl.pos.q},${fl.pos.r}`;
      flightCountByHex.set(key, (flightCountByHex.get(key) ?? 0) + 1);
    }

    for (const fl of activeFlights) {
      const key = `${fl.pos.q},${fl.pos.r}`;
      const stackIdx = flightIdxByHex.get(key) ?? 0;
      flightIdxByHex.set(key, stackIdx + 1);
      const stackTotal = flightCountByHex.get(key) ?? 1;
      const offsetX = stackTotal > 1 ? (stackIdx - (stackTotal - 1) / 2) * 18 : 0;
      const offsetY = stackTotal > 1 ? (stackIdx % 2 === 0 ? -5 : 5) : 0;

      const isRtb = fl.mission === "ReturnToCarrier";
      const isRecon = typeof fl.mission === "object" && "SectorRecon" in fl.mission;
      const isSpot = typeof fl.mission === "object" && "ArtillerySpotting" in fl.mission;
      const isCap = typeof fl.mission === "object" && "FighterIntercept" in fl.mission;
      const isStrike = typeof fl.mission === "object" && "TorpedoHarassment" in fl.mission;
      const tag = isRtb
        ? airTagLabels.rtb
        : isRecon
          ? airTagLabels.recon
          : isSpot
            ? airTagLabels.spot
            : isCap
              ? airTagLabels.cap
              : isStrike
                ? airTagLabels.strike
                : airTagLabels.recon;
      const accent = isRtb
        ? "#CBD7DF"
        : isSpot
          ? "#FFE28A"
          : isStrike
            ? "#FF9E68"
            : isCap
              ? "#5EE39B"
              : "#68D8F8";

      const homeShip = friendlyShips.find((s) => s.id === fl.home_ship_id && s.alive && !s.disengaged);
      const capEscortShip =
        isCap &&
        typeof fl.mission === "object" &&
        "FighterIntercept" in fl.mission &&
        fl.mission.FighterIntercept.escort_ship_id != null
          ? friendlyShips.find(
              (s) =>
                s.id === (fl.mission as { FighterIntercept: { escort_ship_id?: number | null } }).FighterIntercept.escort_ship_id &&
                s.alive &&
                !s.disengaged,
            )
          : undefined;
      const capAnchorHex =
        isCap && typeof fl.mission === "object" && "FighterIntercept" in fl.mission
          ? capEscortShip?.pos ?? fl.mission.FighterIntercept.center
          : undefined;
      const destHex = isRtb && homeShip ? homeShip.pos : capAnchorHex ?? fl.last_known_dest;
      if (!isRtb && fl.recon_radius > 0) {
        drawAirHexRadiusRing(
          isCap && capAnchorHex ? capAnchorHex : fl.pos,
          isCap ? Math.max(5, fl.recon_radius) : fl.recon_radius,
          accent,
          [4, 4],
          isSpot
            ? "rgba(255, 226, 138, 0.04)"
            : isStrike
              ? "rgba(255, 158, 104, 0.05)"
              : isCap
                ? "rgba(94, 227, 155, 0.06)"
                : "rgba(104, 216, 248, 0.04)",
        );
      }
      if (destHex && (destHex.q !== fl.pos.q || destHex.r !== fl.pos.r)) {
        drawAirPath([fl.pos, destHex], accent, 1.2, isRtb ? [2, 3] : [4, 4]);
      }
      if (isCap && capEscortShip) {
        drawAirPath([fl.pos, capEscortShip.pos], "rgba(94, 227, 155, 0.72)", 1.3, [2, 3]);
      }
      if (isSpot && typeof fl.mission === "object" && "ArtillerySpotting" in fl.mission) {
        const benId = fl.mission.ArtillerySpotting.spot_for_ship_id ?? fl.home_ship_id;
        const benShip = friendlyShips.find((s) => s.id === benId && s.alive && !s.disengaged);
        if (benShip) {
          drawAirPath([fl.pos, benShip.pos], "rgba(255, 226, 138, 0.72)", 1.3, [2, 3]);
        }
      }

      const w = hexToWorld(fl.pos, HEX_RADIUS);
      const [baseSx, baseSy] = toScreen(w.x, w.y);
      const sx = baseSx + offsetX;
      const sy = baseSy + offsetY;
      const angle = destHex ? bearingRadBetween(fl.pos, destHex) : 0;
      const sprite = getAirSpriteCanvas(
        fl.is_floatplane ? "floatplane" : "biplane",
        fl.owner_side === mySide ? "blue" : "red",
      );
      const sizePx = Math.max(18, Math.round(22 * zoom));

      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(angle);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(sprite, -sizePx / 2, -sizePx / 2, sizePx, sizePx);
      ctx.restore();

      const maxHp = fl.max_strength ?? (fl.is_floatplane ? 2 : 3);
      drawAirPill(sx, sy + sizePx / 2 + 7, `${tag}·${fl.endurance_turns}T`, "rgba(10, 22, 34, 0.88)", accent, accent);
      const pipGap = 5;
      const pipStart = sx - ((maxHp - 1) * pipGap) / 2;
      for (let i = 0; i < maxHp; i += 1) {
        ctx.fillStyle = i < fl.strength ? accent : "rgba(255,255,255,0.22)";
        ctx.fillRect(Math.round(pipStart + i * pipGap - 1.5), Math.round(sy + sizePx / 2 + 15), 3, 3);
      }
    }

    // Spotted enemy flights (FoW <= 6 hexes from friendly ships or flights)
    const enemyFlightFaction = mySide === 0 ? "red" : "blue";
    for (const ef of enemyFlights) {
      const w = hexToWorld(ef.pos, HEX_RADIUS);
      const [sx, sy] = toScreen(w.x, w.y);
      const angle = ef.heading_to ? bearingRadBetween(ef.pos, ef.heading_to) : 0;
      const sprite = getAirSpriteCanvas(ef.is_floatplane ? "floatplane" : "biplane", enemyFlightFaction);
      const sizePx = Math.max(18, Math.round(22 * zoom));

      ctx.save();
      ctx.strokeStyle = "rgba(229, 83, 75, 0.78)";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(sx, sy - sizePx * 0.65);
      ctx.lineTo(sx + sizePx * 0.65, sy);
      ctx.lineTo(sx, sy + sizePx * 0.65);
      ctx.lineTo(sx - sizePx * 0.65, sy);
      ctx.closePath();
      ctx.stroke();
      ctx.translate(sx, sy);
      ctx.rotate(angle);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(sprite, -sizePx / 2, -sizePx / 2, sizePx, sizePx);
      ctx.restore();

      const maxHp = Math.max(1, ef.max_strength);
      const pipGap = 5;
      const pipStart = sx - ((maxHp - 1) * pipGap) / 2;
      for (let i = 0; i < maxHp; i += 1) {
        ctx.fillStyle = i < ef.strength ? "#FF6B5A" : "rgba(255,255,255,0.2)";
        ctx.fillRect(Math.round(pipStart + i * pipGap - 1.5), Math.round(sy + sizePx / 2 + 4), 3, 3);
      }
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
      hullId?: string,
      isIlluminated = false,
      hasSearchlightOn = false,
    ) => {
      const w = hexToWorld(pos, HEX_RADIUS);
      const [sx, sy] = toScreen(w.x, w.y);
      const spriteSize = Math.max(26, Math.round(36 * zoom));
      const sprite = atlas.getShipSprite(shipClass, facing, faction, hullId);

      if (isIlluminated) {
        ctx.save();
        ctx.strokeStyle = "rgba(255, 224, 122, 0.9)";
        ctx.lineWidth = 1.8;
        ctx.setLineDash([3, 2]);
        ctx.beginPath();
        ctx.arc(sx, sy, spriteSize / 2 + 5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }

      const rsx = Math.round(sx);
      const rsy = Math.round(sy);
      const half = Math.round(spriteSize / 2);

      if (isSelected) {
        const bx = rsx - half - 3;
        const by = rsy - half - 3;
        const bw = spriteSize + 6;
        const bh = spriteSize + 6;
        const arm = 7;
        ctx.fillStyle = skin.accent;
        // 4-corner stepped pixel [ ] L-brackets
        ctx.fillRect(bx, by, arm, 2);
        ctx.fillRect(bx, by, 2, arm);
        ctx.fillRect(bx + bw - arm, by, arm, 2);
        ctx.fillRect(bx + bw - 2, by, 2, arm);
        ctx.fillRect(bx, by + bh - 2, arm, 2);
        ctx.fillRect(bx, by + bh - arm, 2, arm);
        ctx.fillRect(bx + bw - arm, by + bh - 2, arm, 2);
        ctx.fillRect(bx + bw - 2, by + bh - arm, 2, arm);
      } else if (isTarget) {
        const bx = rsx - half - 3;
        const by = rsy - half - 3;
        const bw = spriteSize + 6;
        const bh = spriteSize + 6;
        ctx.fillStyle = skin.alert;
        // Stepped target lock reticle (corner ticks + cardinal pips)
        ctx.fillRect(bx, by, 5, 2);
        ctx.fillRect(bx, by, 2, 5);
        ctx.fillRect(bx + bw - 5, by, 5, 2);
        ctx.fillRect(bx + bw - 2, by, 2, 5);
        ctx.fillRect(bx, by + bh - 2, 5, 2);
        ctx.fillRect(bx, by + bh - 5, 2, 5);
        ctx.fillRect(bx + bw - 5, by + bh - 2, 5, 2);
        ctx.fillRect(bx + bw - 2, by + bh - 5, 2, 5);
        ctx.fillRect(rsx - 1, by - 2, 2, 3);
        ctx.fillRect(rsx - 1, by + bh - 1, 2, 3);
        ctx.fillRect(bx - 2, rsy - 1, 3, 2);
        ctx.fillRect(bx + bw - 1, rsy - 1, 3, 2);
      }

      ctx.drawImage(sprite, Math.round(sx - spriteSize / 2), Math.round(sy - spriteSize / 2), spriteSize, spriteSize);

      if (hasSearchlightOn) {
        ctx.fillStyle = "#FFF4B8";
        ctx.fillRect(rsx - half + 1, rsy - half + 1, 5, 5);
        ctx.strokeStyle = skin.isMono1Bit ? "#ffffff" : "#F59E0B";
        ctx.lineWidth = 1;
        ctx.strokeRect(rsx - half + 1, rsy - half + 1, 5, 5);
      }

      if (isFlagship) {
        ctx.fillStyle = skin.accentBright;
        ctx.fillRect(rsx - 2, rsy - half - 8, 4, 4);
      }

      if (onFire) {
        ctx.fillStyle = "#FF8C42";
        ctx.fillRect(rsx + half - 6, rsy - half + 2, 5, 5);
        ctx.fillStyle = "#FFE066";
        ctx.fillRect(rsx + half - 5, rsy - half + 3, 3, 3);
      }

      if (hpFrac !== null) {
        // Discrete 6-segment pixel HP bar
        const segs = 6;
        const segW = 3;
        const gap = 1;
        const totalW = segs * segW + (segs - 1) * gap + 2;
        const barX = rsx - Math.round(totalW / 2);
        const barY = rsy + half - 1;
        ctx.fillStyle = "#000000";
        ctx.fillRect(barX, barY, totalW, 4);
        ctx.fillStyle = skin.isMono1Bit ? "#ffffff" : "rgba(255,255,255,0.22)";
        ctx.fillRect(barX, barY, totalW, 1);
        const filled = Math.ceil(Math.max(0, Math.min(1, hpFrac)) * segs);
        const fillColor = skin.isMono1Bit
          ? faction === "red"
            ? skin.alert
            : "#ffffff"
          : hpFrac > 0.5
            ? skin.mint
            : hpFrac > 0.25
              ? skin.accent
              : skin.alert;
        ctx.fillStyle = fillColor;
        for (let i = 0; i < filled; i++) {
          ctx.fillRect(barX + 1 + i * (segW + gap), barY + 1, segW, 2);
        }
      }

      ctx.font = '400 8px "Silkscreen", "Cubic 11", monospace';
      ctx.textAlign = "center";
      const tw = Math.round(ctx.measureText(label).width) + 8;
      const lx = rsx - Math.round(tw / 2);
      const ly = rsy + half + 5;
      const isInvertedMono = Boolean(skin.isMono1Bit && isSelected && faction !== "red");
      ctx.fillStyle = isInvertedMono ? "#ffffff" : skin.panelBg;
      ctx.fillRect(lx, ly, tw, 12);
      ctx.strokeStyle = faction === "blue" ? skin.blue : faction === "red" ? skin.alert : skin.accent;
      ctx.lineWidth = 1;
      ctx.strokeRect(lx + 0.5, ly + 0.5, tw - 1, 11);
      ctx.fillStyle = isInvertedMono
        ? "#000000"
        : faction === "blue"
          ? skin.ink
          : faction === "red"
            ? skin.isMono1Bit
              ? "#ff6b6b"
              : "#ffd6d6"
            : skin.accentBright;
      ctx.fillText(label, rsx, ly + 9);
      void id;
    };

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
          e.design.hull.id,
          e.illuminated_turns > 0,
          Boolean(e.searchlight_on),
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
          e.hull_id && e.hull_id.length > 0 ? e.hull_id : undefined,
          Boolean(e.illuminated),
          Boolean(e.searchlight_on),
        );
      }
    }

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
        s.design.hull.id,
        s.illuminated_turns > 0,
        Boolean(s.searchlight_on),
      );
    }

    // Ship Attack Target Sightlines & Lock-On Reticles (friendly selected & inspected/hovered enemy)
    const findVisibleShipPos = (shipId: number): { pos: Hex; label: string } | null => {
      const f = friendlyShips.find((s) => s.id === shipId && s.alive && !s.disengaged);
      if (f) return { pos: f.pos, label: f.design.name.slice(0, 10) };
      const e = enemyShips.find((s) => {
        if (isFullShip(s) && (!s.alive || s.disengaged)) return false;
        return s.id === shipId;
      });
      if (e) {
        return {
          pos: e.pos,
          label: isFullShip(e) ? e.design.name.slice(0, 10) : `${e.ship_class}#${e.id}`,
        };
      }
      return null;
    };

    const drawAttackSightline = (
      fromPos: Hex,
      toPos: Hex,
      color: string,
      dashed: boolean,
      pillText?: string,
    ) => {
      const fw = hexToWorld(fromPos, HEX_RADIUS);
      const tw = hexToWorld(toPos, HEX_RADIUS);
      const [fx, fy] = toScreen(fw.x, fw.y);
      const [tx, ty] = toScreen(tw.x, tw.y);
      const dx = tx - fx;
      const dy = ty - fy;
      const len = Math.hypot(dx, dy);
      if (len < 4) return;
      const ang = Math.atan2(dy, dx);

      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = dashed ? 1.8 : 2.6;
      ctx.setLineDash(dashed ? [5, 5] : [8, 5]);
      ctx.lineDashOffset = -(animTimeMs * 0.032);
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      ctx.setLineDash([]);

      // Directional chevron midway toward target
      const mx = fx + dx * 0.62;
      const my = fy + dy * 0.62;
      drawArrowHead(ctx, mx, my, ang, dashed ? 7 : 9, color, PALETTE.ink);

      // Pulsing pixel lock-on crosshair at target
      const r = Math.round(effR * 0.72 + Math.sin(pulsePhase * 1.4) * 2.2);
      ctx.lineWidth = dashed ? 1.5 : 2.2;
      ctx.beginPath();
      ctx.arc(tx, ty, r, 0, Math.PI * 2);
      ctx.stroke();
      const ch = 6;
      ctx.beginPath();
      ctx.moveTo(tx - r - ch, ty);
      ctx.lineTo(tx - r + 2, ty);
      ctx.moveTo(tx + r - 2, ty);
      ctx.lineTo(tx + r + ch, ty);
      ctx.moveTo(tx, ty - r - ch);
      ctx.lineTo(tx, ty - r + 2);
      ctx.moveTo(tx, ty + r - 2);
      ctx.lineTo(tx, ty + r + ch);
      ctx.stroke();

      if (pillText) {
        ctx.font = "bold 9.5px monospace";
        const pw = Math.ceil(ctx.measureText(pillText).width) + 8;
        const px = Math.round(tx - pw / 2);
        const py = Math.round(ty - r - 18);
        ctx.fillStyle = "rgba(18, 28, 38, 0.92)";
        ctx.fillRect(px, py, pw, 13);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.strokeRect(px + 0.5, py + 0.5, pw - 1, 12);
        ctx.fillStyle = color;
        ctx.textAlign = "center";
        ctx.fillText(pillText, tx, py + 9.5);
      }
      ctx.restore();
    };

    if (selectedShip && interactionMode !== "torpedo" && interactionMode !== "interrupt_torpedo") {
      const planned = plannedTargetsByShip?.[selectedShip.id];
      const effPrimary = planned ? planned.primary : selectedShip.primary_target;
      if (effPrimary) {
        const priTgt = findVisibleShipPos(effPrimary);
        if (priTgt) {
          drawAttackSightline(
            selectedShip.pos,
            priTgt.pos,
            "#FF6B5A",
            false,
            `${targetLockLabel}: ${priTgt.label}`,
          );
        }
      }

      // Secondary battery amber sightline (planned PriorityTarget or active last_secondary_targets)
      const secPlan = plannedSecondaryTargetsByShip?.[selectedShip.id];
      const secStance = secPlan ? secPlan.stance : (selectedShip.secondary_stance ?? "Auto");
      if (secStance !== "HoldFire") {
        const secIds = new Set<number>();
        if (secStance === "PriorityTarget" && secPlan?.priorityTarget) {
          secIds.add(secPlan.priorityTarget);
        } else if (secStance === "PriorityTarget" && selectedShip.secondary_priority_target) {
          secIds.add(selectedShip.secondary_priority_target);
        }
        for (const sid of selectedShip.last_secondary_targets ?? []) {
          secIds.add(sid);
        }
        for (const sid of secIds) {
          const stgt = findVisibleShipPos(sid);
          if (stgt) {
            drawAttackSightline(
              selectedShip.pos,
              stgt.pos,
              "#F4C259",
              true,
              `${secondaryLockLabel}: ${stgt.label}`,
            );
          }
        }
      }
    }

    // Observed enemy attack target sightline when inspected or hovered
    const activeEnemyInspectId = inspectedEnemyId ?? hoveredEnemy?.enemy.id ?? null;
    if (activeEnemyInspectId !== null) {
      const en = enemyShips.find((s) => {
        if (isFullShip(s) && (!s.alive || s.disengaged)) return false;
        return s.id === activeEnemyInspectId;
      });
      if (en) {
        const enTargetId = isFullShip(en)
          ? en.primary_target
          : (en.visible_attack_target ?? null);
        if (enTargetId) {
          const tgt = findVisibleShipPos(enTargetId);
          if (tgt) {
            drawAttackSightline(en.pos, tgt.pos, "#FF4D4F", true, `⚔ ${tgt.label}`);
          }
        }
      }
    }

    // Ship Firing VFX & Shell Flight Particle System (differentiated AP / HE / Secondary)
    if (salvoVfx.length > 0) {
      const deterministicRand = (seed: number) => {
        const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
        return x - Math.floor(x);
      };

      for (let vi = 0; vi < salvoVfx.length; vi++) {
        const v = salvoVfx[vi];
        const elapsed = nowPerfMs - v.spawnTimeMs;
        if (elapsed < 0 || elapsed > 1060) continue;

        const tw = hexToWorld(v.targetPos, HEX_RADIUS);
        const [tx, ty] = toScreen(tw.x, tw.y);
        const hasAttPos = v.attackerPos !== null;
        let ax = tx;
        let ay = ty;
        if (v.attackerPos) {
          const aw = hexToWorld(v.attackerPos, HEX_RADIUS);
          [ax, ay] = toScreen(aw.x, aw.y);
        } else {
          // Unspotted enemy: shells arrive from a vague off-bearing offset (no position leak)
          const fakeAng = deterministicRand(v.attackerId * 13 + vi) * Math.PI * 2;
          const distOff = effR * 2.4;
          ax = tx + Math.cos(fakeAng) * distOff;
          ay = ty + Math.sin(fakeAng) * distOff;
        }

        const isHeavy = !v.isSecondary && v.caliberMm >= 280;
        const isAp = !v.isSecondary && v.shellType === "AP";
        const isHe = !v.isSecondary && v.shellType === "HE";
        const shellCount = Math.min(8, Math.max(2, v.shots));

        // 1. Muzzle Flash & Cordite Smoke (only when attacker is spotted!)
        if (hasAttPos && elapsed < 240) {
          const mf = 1 - elapsed / 240;
          const burstR = (isHeavy ? 11 : 7) * Math.max(0.75, zoom) * (0.45 + mf * 0.75);
          ctx.save();
          ctx.globalAlpha = mf;
          ctx.fillStyle = isAp ? "#FFFFFF" : "#FFF4C2";
          ctx.fillRect(Math.round(ax - burstR * 0.45), Math.round(ay - burstR * 0.45), Math.round(burstR * 0.9), Math.round(burstR * 0.9));
          ctx.fillStyle = v.isSecondary ? "#FFD166" : isAp ? "#FFE8A3" : "#FF6B35";
          for (let k = 0; k < (isHeavy ? 6 : 4); k++) {
            const ang = (k / (isHeavy ? 6 : 4)) * Math.PI * 2 + deterministicRand(vi + k) * 0.5;
            const d = burstR * (0.7 + (1 - mf) * 0.9);
            const sz = Math.max(2, Math.round((isHeavy ? 4 : 3) * mf));
            ctx.fillRect(Math.round(ax + Math.cos(ang) * d - sz / 2), Math.round(ay + Math.sin(ang) * d - sz / 2), sz, sz);
          }
          // Cordite smoke puff squares
          ctx.fillStyle = "rgba(226, 232, 240, 0.72)";
          for (let k = 0; k < 4; k++) {
            const ang = deterministicRand(vi * 7 + k) * Math.PI * 2;
            const d = (1 - mf) * 14 * Math.max(0.8, zoom);
            ctx.fillRect(Math.round(ax + Math.cos(ang) * d - 2), Math.round(ay + Math.sin(ang) * d - 2), 4, 4);
          }
          ctx.restore();
        }

        // 2. Arcing Shell Flight Tracer Particles
        const dist = Math.hypot(tx - ax, ty - ay);
        const arcLift = Math.min(72, Math.max(18, dist * (v.isSecondary ? 0.16 : 0.24)));
        const mx = (ax + tx) / 2;
        const my = (ay + ty) / 2 - arcLift;
        const evalQuad = (t: number): [number, number] => {
          const inv = 1 - t;
          return [
            inv * inv * ax + 2 * inv * t * mx + t * t * tx,
            inv * inv * ay + 2 * inv * t * my + t * t * ty,
          ];
        };

        for (let si = 0; si < shellCount; si++) {
          const delay = 30 + si * (v.isSecondary ? 22 : 28);
          const flightMs = v.isSecondary ? 310 : isAp ? 380 : 430;
          const localT = (elapsed - delay) / flightMs;
          if (localT < 0 || localT > 1) continue;
          const spreadX = (deterministicRand(vi * 31 + si * 5) - 0.5) * 10;
          const spreadY = (deterministicRand(vi * 17 + si * 11) - 0.5) * 8;
          const [sx, sy] = evalQuad(localT);
          const headSz = v.isSecondary ? 3 : isHeavy ? 5 : 4;

          ctx.save();
          // Trailing spark tail pixels (AP: gold-white, HE: orange-red, Sec: pale orange)
          for (let tail = 4; tail >= 1; tail--) {
            const tt = Math.max(0, localT - tail * 0.045);
            const [px, py] = evalQuad(tt);
            ctx.globalAlpha = (1 - tail * 0.21) * 0.85;
            if (v.isSecondary) {
              ctx.fillStyle = tail <= 2 ? "#FFD8A8" : "#F4A261";
            } else if (isAp) {
              ctx.fillStyle = tail <= 2 ? "#FFF3BF" : "#FFE066";
            } else if (isHe) {
              ctx.fillStyle = tail <= 2 ? "#FF922B" : "#E03131";
            } else {
              ctx.fillStyle = tail <= 2 ? (v.attackerIsMine ? "#FFE082" : "#FFA07A") : "#FF6B35";
            }
            const tsz = Math.max(2, headSz - (tail >= 3 ? 2 : 1));
            ctx.fillRect(Math.round(px + spreadX * tt - tsz / 2), Math.round(py + spreadY * tt - tsz / 2), tsz, tsz);
          }
          // Glowing shell head
          ctx.globalAlpha = 1;
          ctx.fillStyle = isAp ? "#FFFFFF" : isHe ? "#FFE8CC" : "#FFFBE6";
          ctx.fillRect(Math.round(sx + spreadX * localT - headSz / 2), Math.round(sy + spreadY * localT - headSz / 2), headSz, headSz);
          ctx.restore();
        }

        // 3. Impact Explosions (hits > 0), Citadel Starburst, Bounce Ricochet Sparks & Water-Column Splashes
        if (elapsed >= 390 && elapsed <= 1020) {
          const impFrac = (elapsed - 390) / 630;
          const missCount = Math.max(0, v.shots - v.hits);
          const hasCitadel = (v.citadels ?? 0) > 0;
          const hasBounce = (v.bounces ?? 0) > 0;

          // Water-column splashes (white/aqua vertical pixel plumes)
          const splashN = Math.min(4, missCount > 0 ? missCount : v.hits === 0 ? 2 : 0);
          for (let k = 0; k < splashN; k++) {
            const ox = (deterministicRand(vi * 41 + k * 7) - 0.5) * 26 * Math.max(0.8, zoom);
            const oy = (deterministicRand(vi * 53 + k * 3) - 0.5) * 14 * Math.max(0.8, zoom);
            const hPlume = Math.round((v.isSecondary ? 8 : isHeavy ? 16 : 11) * Math.sin(impFrac * Math.PI));
            ctx.save();
            ctx.globalAlpha = Math.max(0, (1 - impFrac) * 0.9);
            ctx.fillStyle = "#E0F7FF";
            ctx.fillRect(Math.round(tx + ox - 2), Math.round(ty + oy - hPlume), 4, Math.max(2, hPlume));
            ctx.fillStyle = "#FFFFFF";
            ctx.fillRect(Math.round(tx + ox - 1), Math.round(ty + oy - hPlume - 2), 2, 3);
            ctx.fillStyle = "rgba(180, 236, 255, 0.7)";
            ctx.fillRect(Math.round(tx + ox - 4), Math.round(ty + oy - 1), 8, 2);
            ctx.restore();
          }

          // Ricochet bounce cyan-silver angled spark streaks
          if (hasBounce && impFrac < 0.55) {
            const bf = 1 - impFrac / 0.55;
            ctx.save();
            ctx.globalAlpha = bf;
            ctx.fillStyle = "#A5F3FC";
            for (let b = 0; b < Math.min(5, (v.bounces ?? 0) * 2 + 1); b++) {
              const ang = -Math.PI * 0.8 + deterministicRand(vi * 71 + b * 19) * Math.PI * 0.6;
              const d = (1 - bf) * 24;
              ctx.fillRect(Math.round(tx + Math.cos(ang) * d), Math.round(ty + Math.sin(ang) * d), 3, 2);
            }
            ctx.restore();
          }

          // Citadel white-gold starburst flash
          if (hasCitadel && impFrac < 0.65) {
            const cf = 1 - impFrac / 0.65;
            ctx.save();
            ctx.globalAlpha = cf;
            const cR = (isHeavy ? 18 : 13) * (0.6 + (1 - cf) * 0.8);
            ctx.strokeStyle = "#FFFFFF";
            ctx.lineWidth = 2.4;
            ctx.beginPath();
            for (let k = 0; k < 8; k++) {
              const ang = (k / 8) * Math.PI * 2;
              ctx.moveTo(tx, ty);
              ctx.lineTo(tx + Math.cos(ang) * cR, ty + Math.sin(ang) * cR);
            }
            ctx.stroke();
            ctx.fillStyle = "#FFF3BF";
            ctx.fillRect(Math.round(tx - 5), Math.round(ty - 5), 10, 10);
            ctx.restore();
          }

          // Direct hit fiery bursts & rising dark smoke puffs
          if (v.hits > 0) {
            const hitBursts = Math.min(4, v.hits);
            for (let k = 0; k < hitBursts; k++) {
              const ox = (deterministicRand(vi * 19 + k * 13) - 0.5) * 14;
              const oy = (deterministicRand(vi * 23 + k * 17) - 0.5) * 10;
              ctx.save();
              if (impFrac < 0.55) {
                const ff = 1 - impFrac / 0.55;
                ctx.globalAlpha = ff;
                ctx.fillStyle = isHe ? "#FF922B" : "#FFF1A8";
                const sz = Math.max(3, Math.round((v.isSecondary ? 4 : isHeavy ? 9 : 6) * ff));
                ctx.fillRect(Math.round(tx + ox - sz / 2), Math.round(ty + oy - sz / 2), sz, sz);
                ctx.fillStyle = isHe ? "#E03131" : "#FF6B35";
                for (let sp = 0; sp < 5; sp++) {
                  const sa = (sp / 5) * Math.PI * 2 + deterministicRand(vi + sp + k);
                  const sd = (1 - ff) * (isHeavy ? 18 : 12);
                  ctx.fillRect(Math.round(tx + ox + Math.cos(sa) * sd - 2), Math.round(ty + oy + Math.sin(sa) * sd - 2), 4, 4);
                }
              }
              // Rising dark smoke (thicker for HE impacts)
              ctx.globalAlpha = Math.max(0, (1 - impFrac) * (isHe ? 0.8 : 0.65));
              ctx.fillStyle = isHe ? "#27272A" : "#334155";
              const smokeY = Math.round(ty + oy - impFrac * 22);
              const smokeSz = Math.round((isHe ? 6 : 4) + impFrac * 6);
              ctx.fillRect(Math.round(tx + ox - smokeSz / 2), smokeY, smokeSz, smokeSz);
              ctx.restore();
            }
          }
        }
      }
    }

    // Pulsing Highlight Beacon for clicked Interrupt Trigger alerts
    if (highlightedTarget) {
      const bw = hexToWorld(highlightedTarget.hex, HEX_RADIUS);
      const [bx, by] = toScreen(bw.x, bw.y);
      const r1 = effR * (0.95 + ((animTimeMs * 0.0011) % 1) * 1.15);
      const a1 = 1 - ((animTimeMs * 0.0011) % 1);
      const r2 = effR * (0.95 + (((animTimeMs * 0.0011) + 0.5) % 1) * 1.15);
      const a2 = 1 - (((animTimeMs * 0.0011) + 0.5) % 1);

      ctx.save();
      const g = ctx.createRadialGradient(bx, by, 4, bx, by, effR * 1.6);
      g.addColorStop(0, "rgba(255, 82, 82, 0.36)");
      g.addColorStop(1, "rgba(255, 82, 82, 0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(bx, by, effR * 1.6, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = `rgba(255, 82, 82, ${a1.toFixed(2)})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(bx, by, r1, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = `rgba(255, 226, 138, ${a2.toFixed(2)})`;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(bx, by, r2, 0, Math.PI * 2);
      ctx.stroke();

      // 4 pulsing corner brackets around target
      const box = Math.round(effR * 0.95 + Math.sin(pulsePhase * 1.5) * 3);
      const corner = Math.max(7, Math.round(box * 0.42));
      ctx.strokeStyle = "#FFE28A";
      ctx.lineWidth = 2.6;
      const drawBracket = (sx: number, sy: number, dx: number, dy: number) => {
        ctx.beginPath();
        ctx.moveTo(sx + dx * corner, sy);
        ctx.lineTo(sx, sy);
        ctx.lineTo(sx, sy + dy * corner);
        ctx.stroke();
      };
      drawBracket(bx - box, by - box, 1, 1);
      drawBracket(bx + box, by - box, -1, 1);
      drawBracket(bx - box, by + box, 1, -1);
      drawBracket(bx + box, by + box, -1, -1);
      ctx.restore();
    }

    if (weather === "DenseFog" || weather === "LightMist") {
      ctx.fillStyle = weather === "DenseFog" ? "rgba(242,246,248,0.14)" : "rgba(242,246,248,0.06)";
      ctx.fillRect(0, 0, size.width, size.height);
    }

    // Omnidirectional Twilight wash (no east/west sun bias)
    if (isTwilightView) {
      ctx.fillStyle = "rgba(68, 42, 82, 0.16)";
      ctx.fillRect(0, 0, size.width, size.height);
    }

    // Night vignette
    if (isNightView) {
      const vg = ctx.createRadialGradient(
        size.width / 2,
        size.height / 2,
        Math.min(size.width, size.height) * 0.25,
        size.width / 2,
        size.height / 2,
        Math.max(size.width, size.height) * 0.72,
      );
      vg.addColorStop(0, "rgba(8, 16, 30, 0.16)");
      vg.addColorStop(1, "rgba(4, 10, 20, 0.46)");
      ctx.fillStyle = vg;
      ctx.fillRect(0, 0, size.width, size.height);
    }

    // Animated wind-aligned Rain / Squall pixel streaks
    const weatherRand = (seed: number) => {
      const s = Math.sin(seed * 12.9898) * 43758.5453;
      return s - Math.floor(s);
    };
    if (weather === "Rain" || squallCells.length > 0) {
      const windRad = dirToRadians(windDir);
      const dx = Math.cos(windRad) * 9;
      const dy = Math.sin(windRad) * 9 + 11;
      const count = weather === "Rain" ? 42 : 18;
      ctx.save();
      ctx.strokeStyle = weather === "Rain" ? "rgba(186, 222, 248, 0.34)" : "rgba(186, 222, 248, 0.20)";
      ctx.lineWidth = 1;
      const shift = (animTimeMs * 0.18) % 1000;
      for (let i = 0; i < count; i++) {
        const rx = ((weatherRand(i * 19 + 3) * size.width + shift * (dx * 0.12)) % size.width + size.width) % size.width;
        const ry = ((weatherRand(i * 31 + 7) * size.height + shift * (dy * 0.12)) % size.height + size.height) % size.height;
        ctx.beginPath();
        ctx.moveTo(rx, ry);
        ctx.lineTo(rx + dx, ry + dy);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Animated whitecap ripples in Rough seas
    if (weather === "Rough") {
      const windRad = dirToRadians(windDir);
      const shift = (animTimeMs * 0.03) % 1000;
      ctx.save();
      ctx.fillStyle = "rgba(224, 246, 255, 0.28)";
      for (let i = 0; i < 28; i++) {
        const wx = ((weatherRand(i * 13 + 11) * size.width + shift * Math.cos(windRad)) % size.width + size.width) % size.width;
        const wy = ((weatherRand(i * 29 + 5) * size.height + shift * Math.sin(windRad)) % size.height + size.height) % size.height;
        ctx.fillRect(Math.round(wx), Math.round(wy), 5, 2);
      }
      ctx.restore();
    }

    // Top-right corner Wind Compass Rose (pixelated chamfered octagon bezel + 3-block strength gauge)
    if (size.width >= 260 && size.height >= 200) {
      const rcx = Math.round(size.width - 44);
      const rcy = 48;
      const rad = 24;
      ctx.save();
      // Chamfered pixel-stepped square/octagon background + border
      ctx.fillStyle = skin.panelBg;
      ctx.fillRect(rcx - rad + 4, rcy - rad, (rad - 4) * 2, rad * 2);
      ctx.fillRect(rcx - rad, rcy - rad + 4, rad * 2, (rad - 4) * 2);
      ctx.fillRect(rcx - rad + 2, rcy - rad + 2, (rad - 2) * 2, (rad - 2) * 2);

      ctx.fillStyle = skin.accent;
      // Top & bottom edges
      ctx.fillRect(rcx - rad + 6, rcy - rad, (rad - 6) * 2, 2);
      ctx.fillRect(rcx - rad + 6, rcy + rad - 2, (rad - 6) * 2, 2);
      // Left & right edges
      ctx.fillRect(rcx - rad, rcy - rad + 6, 2, (rad - 6) * 2);
      ctx.fillRect(rcx + rad - 2, rcy - rad + 6, 2, (rad - 6) * 2);
      // Corner steps (45-deg pixel chamfers)
      const ch = [
        [-rad + 4, -rad + 2],
        [-rad + 2, -rad + 4],
        [rad - 6, -rad + 2],
        [rad - 4, -rad + 4],
        [-rad + 4, rad - 4],
        [-rad + 2, rad - 6],
        [rad - 6, rad - 4],
        [rad - 4, rad - 6],
      ];
      for (const [dx, dy] of ch) {
        ctx.fillRect(rcx + dx, rcy + dy, 2, 2);
      }

      // Stepped pixel crosshair ticks
      ctx.fillStyle = skin.gridStroke;
      ctx.fillRect(rcx - rad + 6, rcy - 1, 6, 2);
      ctx.fillRect(rcx + rad - 12, rcy - 1, 6, 2);
      ctx.fillRect(rcx - 1, rcy + rad - 12, 2, 6);
      ctx.fillRect(rcx - 1, rcy - 1, 2, 2);

      ctx.font = '400 8px "Silkscreen", monospace';
      ctx.fillStyle = skin.ink;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("N", rcx, rcy - rad + 9);

      const wa = dirToRadians(windDir);
      const ax = Math.round(rcx + Math.cos(wa) * (rad - 8));
      const ay = Math.round(rcy + Math.sin(wa) * (rad - 8));
      const bx = Math.round(rcx - Math.cos(wa) * 10);
      const by = Math.round(rcy - Math.sin(wa) * 10);
      // Pixelated line via integer 2x2 steps
      const steps = Math.max(Math.abs(ax - bx), Math.abs(ay - by), 1);
      ctx.fillStyle = skin.mint;
      for (let i = 0; i <= steps; i += 2) {
        const px = Math.round(bx + ((ax - bx) * i) / steps);
        const py = Math.round(by + ((ay - by) * i) / steps);
        ctx.fillRect(px - 1, py - 1, 2, 2);
      }
      ctx.fillStyle = skin.accentBright;
      ctx.fillRect(ax - 2, ay - 2, 4, 4);
      const lx = Math.round(ax - Math.cos(wa - 0.7) * 5);
      const ly = Math.round(ay - Math.sin(wa - 0.7) * 5);
      const rx = Math.round(ax - Math.cos(wa + 0.7) * 5);
      const ry = Math.round(ay - Math.sin(wa + 0.7) * 5);
      ctx.fillRect(lx - 1, ly - 1, 3, 3);
      ctx.fillRect(rx - 1, ry - 1, 3, 3);

      // Discrete 3-block pixel strength gauge below compass
      const clampedStr = Math.max(1, Math.min(3, Math.round(windStrength)));
      const barY = rcy + rad + 5;
      ctx.fillStyle = skin.panelBg;
      ctx.fillRect(rcx - 24, barY - 2, 48, 12);
      ctx.strokeStyle = skin.accent;
      ctx.lineWidth = 1;
      ctx.strokeRect(rcx - 23.5, barY - 1.5, 47, 11);
      for (let b = 0; b < 3; b++) {
        ctx.fillStyle =
          b < clampedStr
            ? skin.accent
            : skin.isMono1Bit
              ? "#000000"
              : "rgba(255, 255, 255, 0.14)";
        ctx.fillRect(rcx - 19 + b * 14, barY + 1, 10, 6);
        if (skin.isMono1Bit && b >= clampedStr) {
          ctx.strokeStyle = "#ffffff";
          ctx.strokeRect(rcx - 18.5 + b * 14, barY + 1.5, 9, 5);
        }
      }
      ctx.font = '400 8px "Cubic 11", "Silkscreen", monospace';
      ctx.fillStyle = skin.axisText;
      ctx.fillText(windCompassLabel, rcx, barY + 18);
      ctx.restore();
    }
  }, [
    size,
    zoom,
    pan,
    animTimeMs,
    nowPerfMs,
    mapWidth,
    mapHeight,
    mySide,
    objectiveHexes,
    friendlyShips,
    enemyShips,
    contactCues,
    renderTorpedoes,
    flights,
    enemyFlights,
    airTagLabels,
    committedAirPreviews,
    airAimDraft,
    hoveredAirPreview,
    smokeCells,
    starShellZones,
    searchlightBeams,
    starShellAimDraft,
    searchlightAimDraft,
    plannedStarShells,
    plannedSearchlights,
    hoveredStarShellAim,
    hoveredSearchlightAim,
    terrainCells,
    terrainMap,
    squallCells,
    squallSet,
    timeOfDay,
    windDir,
    windStrength,
    scenarioMode,
    incomingWeatherWarnings,
    windCompassLabel,
    selectedShip,
    selectedShipId,
    inspectedEnemyId,
    targetShipId,
    plannedTargetsByShip,
    plannedSecondaryTargetsByShip,
    targetLockLabel,
    secondaryLockLabel,
    selectedShipRangeHex,
    selectedShipSecondaryRangeHex,
    weather,
    atlas,
    evaTheme,
    skin,
    mapBounds.cx,
    mapBounds.cy,
    interactionMode,
    reachableMoves,
    committedMovePaths,
    committedTorpedoPreviews,
    torpedoAimOrigin,
    hoveredMove,
    hoveredTorpedo,
    hoveredEnemy,
    emergencyPreviews,
    coordDraftOverlay,
    committedCoordOverlays,
    shipLockBadges,
    highlightedTarget,
    torpedoPrediction,
    salvoVfx,
  ]);

  const MINIMAP_W = 176;
  const MINIMAP_H = 116;

  const panToMinimapPoint = (clientX: number, clientY: number, el: HTMLCanvasElement) => {
    const rect = el.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    const wx = mapBounds.cx + (nx - 0.5) * mapBounds.width;
    const wy = mapBounds.cy + (ny - 0.5) * mapBounds.height;
    setPan({
      x: Math.round(-(wx - mapBounds.cx) * zoom),
      y: Math.round(-(wy - mapBounds.cy) * zoom),
    });
  };

  useEffect(() => {
    if (!minimapOpen) return;
    const mc = minimapCanvasRef.current;
    if (!mc) return;
    const mctx = mc.getContext("2d");
    if (!mctx) return;
    mc.width = MINIMAP_W;
    mc.height = MINIMAP_H;
    mctx.imageSmoothingEnabled = false;
    mctx.fillStyle = timeOfDay === "Night" || weather === "Night" ? skin.minimapNight : skin.minimapDay;
    mctx.fillRect(0, 0, MINIMAP_W, MINIMAP_H);

    const toMini = (h: Hex): [number, number] => {
      const w = hexToWorld(h, HEX_RADIUS);
      const mx = ((w.x - (mapBounds.cx - mapBounds.width / 2)) / mapBounds.width) * MINIMAP_W;
      const my = ((w.y - (mapBounds.cy - mapBounds.height / 2)) / mapBounds.height) * MINIMAP_H;
      return [mx, my];
    };

    // Terrain pixels
    for (const [h, k] of terrainCells) {
      const [mx, my] = toMini(h);
      mctx.fillStyle = skin.isMono1Bit
        ? k === "Shoal"
          ? "rgba(255, 255, 255, 0.35)"
          : "#ffffff"
        : k === "Shoal"
          ? "#4eb5ae"
          : k === "LowIsland"
            ? "#9aa87c"
            : "#676b5e";
      mctx.fillRect(Math.round(mx - 2), Math.round(my - 2), 4, 4);
    }

    // Smoke / squalls
    for (const [h] of smokeCells) {
      const [mx, my] = toMini(h);
      mctx.fillStyle = skin.isMono1Bit ? "rgba(255, 255, 255, 0.4)" : "rgba(220, 234, 240, 0.52)";
      mctx.fillRect(Math.round(mx - 1), Math.round(my - 1), 3, 3);
    }
    for (const h of squallCells) {
      const [mx, my] = toMini(h);
      mctx.fillStyle = skin.isMono1Bit ? "rgba(255, 255, 255, 0.5)" : "rgba(86, 158, 224, 0.55)";
      mctx.fillRect(Math.round(mx - 2), Math.round(my - 2), 4, 4);
    }

    // Objectives (pixelated hollow frame + center pip)
    for (const obj of objectiveHexes) {
      const [mx, my] = toMini(obj);
      const ix = Math.round(mx - 2);
      const iy = Math.round(my - 2);
      mctx.fillStyle = skin.accent;
      mctx.fillRect(ix, iy, 5, 5);
      if (skin.isMono1Bit) {
        mctx.fillStyle = "#000000";
        mctx.fillRect(ix + 1, iy + 1, 3, 3);
        mctx.fillStyle = "#ffffff";
        mctx.fillRect(ix + 2, iy + 2, 1, 1);
      }
    }

    // Friendly & spotted enemy ships (integer pixel blips)
    for (const s of friendlyShips) {
      if (!s.alive || s.disengaged) continue;
      const [mx, my] = toMini(s.pos);
      mctx.fillStyle = s.id === selectedShipId ? skin.accentBright : skin.mint;
      mctx.fillRect(Math.round(mx - 2), Math.round(my - 2), 4, 4);
    }
    for (const e of enemyShips) {
      if (isFullShip(e) && (!e.alive || e.disengaged)) continue;
      const [mx, my] = toMini(e.pos);
      mctx.fillStyle = skin.alert;
      mctx.fillRect(Math.round(mx - 2), Math.round(my - 2), 4, 4);
    }

    // Current viewport box (crisp 2px pixel corners)
    const tl = fromScreen(0, 0);
    const br = fromScreen(size.width, size.height);
    const vx1 = Math.round(Math.max(1, ((tl.wx - (mapBounds.cx - mapBounds.width / 2)) / mapBounds.width) * MINIMAP_W));
    const vy1 = Math.round(Math.max(1, ((tl.wy - (mapBounds.cy - mapBounds.height / 2)) / mapBounds.height) * MINIMAP_H));
    const vx2 = ((br.wx - (mapBounds.cx - mapBounds.width / 2)) / mapBounds.width) * MINIMAP_W;
    const vy2 = ((br.wy - (mapBounds.cy - mapBounds.height / 2)) / mapBounds.height) * MINIMAP_H;
    const vw = Math.round(Math.min(MINIMAP_W - 2, Math.max(6, vx2 - vx1)));
    const vh = Math.round(Math.min(MINIMAP_H - 2, Math.max(6, vy2 - vy1)));
    mctx.strokeStyle = skin.accent;
    mctx.lineWidth = 2;
    mctx.strokeRect(vx1, vy1, vw, vh);
  }, [
    minimapOpen,
    mapBounds.cx,
    mapBounds.cy,
    mapBounds.width,
    mapBounds.height,
    terrainCells,
    smokeCells,
    squallCells,
    objectiveHexes,
    friendlyShips,
    enemyShips,
    selectedShipId,
    timeOfDay,
    weather,
    evaTheme,
    skin,
    zoom,
    pan,
    size,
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
    const effR = HEX_RADIUS * zoom;

    // Torpedo aiming click locks valid 12-direction broadside bearing.
    if (interactionMode === "torpedo" || interactionMode === "interrupt_torpedo") {
      if (torpedoAimOrigin) {
        const ow = hexToWorld(torpedoAimOrigin.pos, HEX_RADIUS);
        const dir12 = vectorToDir12(wx - ow.x, wy - ow.y);
        const preview = computeTorpedoPreview(
          torpedoAimOrigin.pos,
          torpedoAimOrigin.facing,
          dir12,
          torpedoAimOrigin.mode,
          torpedoAimOrigin.torpedoDef as unknown as import("@som/protocol").TorpedoDef,
          torpedoAimOrigin.tubes,
          mapWidth,
          mapHeight,
          torpedoAimOrigin.pulse,
          {
            speedSetting: torpedoAimOrigin.speedSetting ?? "Standard",
            salvoMode: torpedoAimOrigin.salvoMode ?? "FullBroadside",
            mountId: torpedoAimOrigin.mountId,
            mounts: torpedoAimOrigin.mounts,
            terrainCells,
          },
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

    if (interactionMode === "star_shell" && starShellAimDraft) {
      const caster = friendlyShips.find((s) => s.id === starShellAimDraft.shipId && s.alive && !s.disengaged);
      if (caster && inMapBounds(hex, mapWidth, mapHeight) && hexDistance(caster.pos, hex) <= starShellAimDraft.range) {
        onSelectStarShellHex?.(hex);
      }
      return;
    }
    if ((interactionMode === "searchlight" || interactionMode === "interrupt_searchlight") && searchlightAimDraft) {
      const caster = friendlyShips.find((s) => s.id === searchlightAimDraft.shipId && s.alive && !s.disengaged);
      if (caster) {
        const ow = hexToWorld(caster.pos, HEX_RADIUS);
        const { wx, wy } = fromScreen(lx, ly);
        const dx = wx - ow.x;
        const dy = wy - ow.y;
        if (Math.hypot(dx, dy) >= 1) {
          onSelectSearchlightDir?.(vectorToDir12(dx, dy));
        }
      }
      return;
    }

    if (interactionMode === "air_hex") {
      if (inMapBounds(hex, mapWidth, mapHeight)) {
        const escortId = airAimDraft?.allowFriendlyEscort ? (hitFriendly?.id ?? null) : undefined;
        onSelectAirHex?.(escortId != null && hitFriendly ? hitFriendly.pos : hex, escortId);
      }
      return;
    }
    if (interactionMode === "air_enemy") {
      if (hitEnemy) {
        onSelectAirEnemy?.(hitEnemy.id);
      } else {
        onCancelAimMode?.();
      }
      return;
    }

    if (interactionMode === "coord_conc_fire" || interactionMode === "coord_torp_wall") {
      if (hitFriendly) {
        onToggleCoordShip?.(hitFriendly.id);
        return;
      }
      if (hitEnemy) {
        onSelectCoordEnemy?.(hitEnemy.id);
        return;
      }
      if (interactionMode === "coord_torp_wall" && inMapBounds(hex, mapWidth, mapHeight)) {
        onSelectCoordHex?.(hex);
      }
      return;
    }

    // Hit-test clickable torpedoes (exact screen proximity or matching hex when not on a ship)
    if (onSelectTorpedo && renderTorpedoes.length > 0 && !hitFriendly && !hitEnemy) {
      const hitRadius = Math.max(18, effR * 0.95);
      let bestTorp: CanvasTorpedo | null = null;
      let bestDist = Infinity;
      for (const t of renderTorpedoes) {
        const tw = hexToWorld(t.pos, HEX_RADIUS);
        const [tx, ty] = toScreen(tw.x, tw.y);
        const dist = Math.hypot(lx - tx, ly - ty);
        if ((dist <= hitRadius || (t.pos.q === hex.q && t.pos.r === hex.r)) && dist < bestDist) {
          bestTorp = t;
          bestDist = dist;
        }
      }
      if (bestTorp) {
        onSelectTorpedo(bestTorp.id);
        return;
      }
    }

    if (interactionMode === "secondary_target") {
      if (hitEnemy && onSelectSecondaryEnemy) {
        onSelectSecondaryEnemy(hitEnemy.id);
        return;
      }
      onCancelAimMode?.();
      return;
    }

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

    if (hitFriendly && hitFriendly.id !== selectedShipId && onSelectShip) {
      onSelectShip(hitFriendly.id);
      return;
    }
    if (hitEnemy) {
      if (e.shiftKey && onSelectSecondaryEnemy) {
        onSelectSecondaryEnemy(hitEnemy.id);
        return;
      }
      if (onSelectEnemy) {
        onSelectEnemy(hitEnemy.id);
        return;
      }
    }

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

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      setZoom((z) =>
        Math.max(0.55, Math.min(2.2, +(z + (e.deltaY < 0 ? 0.12 : -0.12)).toFixed(2))),
      );
    };
    el.addEventListener("wheel", onNativeWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onNativeWheel);
    };
  }, []);

  const tooltipCtx: CursorTooltipContext | null =
    interactionMode === "star_shell" && hoveredStarShellAim
      ? hoveredStarShellAim
      : (interactionMode === "searchlight" || interactionMode === "interrupt_searchlight") &&
          hoveredSearchlightAim
        ? hoveredSearchlightAim
        : (interactionMode === "torpedo" || interactionMode === "interrupt_torpedo") && hoveredTorpedo
          ? { kind: "torpedo", preview: hoveredTorpedo }
          : (interactionMode === "air_hex" || interactionMode === "air_enemy") &&
              airAimDraft &&
              hoveredAirPreview
            ? {
                kind: "air",
                missionLabel: airAimDraft.missionLabel,
                targetHex: hoveredAirPreview.targetHex,
                validEnemy: hoveredAirPreview.validEnemy,
                entersInnerAa: hoveredAirPreview.preview.entersInnerAa,
                entersOuterAa: hoveredAirPreview.preview.entersOuterAa,
              }
            : hoveredFlight
              ? hoveredFlight
              : interactionMode === "move" && hoveredMove
                ? { kind: "move", option: hoveredMove }
                : hoveredIlluminationInfo
                  ? hoveredIlluminationInfo
                  : hoveredTerrain
                    ? hoveredTerrain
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
          if (
            interactionMode === "torpedo" ||
            interactionMode === "secondary_target" ||
            interactionMode === "air_hex" ||
            interactionMode === "air_enemy" ||
            interactionMode === "star_shell" ||
            interactionMode === "searchlight" ||
            interactionMode === "interrupt_torpedo" ||
            interactionMode === "interrupt_shift_fire" ||
            interactionMode === "interrupt_searchlight"
          ) {
            e.preventDefault();
            onCancelAimMode?.();
          }
        }}
        onMouseLeave={() => {
          dragRef.current.dragging = false;
          setCursorPos(null);
        }}
        style={{ display: "block", width: "100%", height: "100%", cursor: "crosshair" }}
      />

      {/* Top-center banner for active looping torpedo intercept prediction */}
      {torpedoPrediction && torpedoPredictionBanner && (
        <div
          ref={predBannerDrag.elementRef}
          className={`torp-pred-banner draggable-handle${predBannerDrag.isDragging ? " dragging" : ""}`}
          style={predBannerDrag.style}
          {...predBannerDrag.handleProps}
          onMouseDown={(e) => e.stopPropagation()}
          onMouseUp={(e) => e.stopPropagation()}
        >
          <span className="drag-grip" aria-hidden="true">⋮⋮</span>
          {torpedoPredictionBanner}
        </div>
      )}

      {/* Enemy hover distance & hit-rate tooltip (takes priority over move/terrain tooltip) */}
      {hoveredEnemy && !hoveredFlight && cursorPos && !dragRef.current.dragging && renderEnemyHoverTooltip && (
        <div
          className="cursor-tactical-tooltip enemy-hit-tooltip"
          style={{
            left: Math.min(size.width - 230, Math.max(8, cursorPos.x + 16)),
            top: Math.max(8, cursorPos.y - 68),
          }}
        >
          {renderEnemyHoverTooltip(hoveredEnemy.enemy, hoveredEnemy.est)}
        </div>
      )}

      {/* Floating mouse-edge tooltip for movement / torpedo / aircraft / illumination / terrain previews */}
      {(!hoveredEnemy || Boolean(hoveredFlight)) &&
        !dragRef.current.dragging &&
        tooltipCtx &&
        cursorPos &&
        renderCursorTooltip && (() => {
          const isInfoCard =
            tooltipCtx.kind === "flight" ||
            tooltipCtx.kind === "terrain" ||
            tooltipCtx.kind === "illumination_zone" ||
            tooltipCtx.kind === "searchlight_beam" ||
            tooltipCtx.kind === "star_shell_aim" ||
            tooltipCtx.kind === "searchlight_aim";
          const maxW = isInfoCard ? 286 : 190;
          const topOffset = isInfoCard ? 10 : -44;
          const maxTop = Math.max(8, size.height - (isInfoCard ? 150 : 60));
          return (
            <div
              className={`cursor-tactical-tooltip${isInfoCard ? " info-card" : ""}`}
              style={{
                left: Math.min(Math.max(8, size.width - maxW), Math.max(8, cursorPos.x + 16)),
                top: Math.min(maxTop, Math.max(8, cursorPos.y + topOffset)),
              }}
            >
              {renderCursorTooltip(tooltipCtx)}
            </div>
          );
        })()}

      {/* Ship-anchored emergency command popover */}
      {anchoredShipPopover && popoverStyle && (
        <div
          ref={popoverDrag.elementRef}
          className={`ship-popover${popoverDrag.isDragging ? " dragging" : ""}`}
          style={{
            left: popoverStyle.left,
            top: popoverStyle.top,
            width: popoverStyle.width,
            ...popoverDrag.style,
          }}
          {...popoverDrag.handleProps}
          onMouseDown={(e) => e.stopPropagation()}
          onMouseUp={(e) => e.stopPropagation()}
        >
          {anchoredShipPopover.content}
        </div>
      )}

      {/* Collapsible Tactical Minimap */}
      <div className="tactical-minimap-box" onMouseDown={(e) => e.stopPropagation()} onMouseUp={(e) => e.stopPropagation()}>
        {minimapOpen && (
          <div className="tactical-minimap-frame">
            <canvas
              ref={minimapCanvasRef}
              className="tactical-minimap-canvas"
              width={MINIMAP_W}
              height={MINIMAP_H}
              onMouseDown={(e) => {
                e.stopPropagation();
                minimapDragRef.current = true;
                panToMinimapPoint(e.clientX, e.clientY, e.currentTarget);
              }}
              onMouseMove={(e) => {
                if (!minimapDragRef.current) return;
                e.stopPropagation();
                panToMinimapPoint(e.clientX, e.clientY, e.currentTarget);
              }}
              onMouseUp={() => {
                minimapDragRef.current = false;
              }}
              onMouseLeave={() => {
                minimapDragRef.current = false;
              }}
            />
          </div>
        )}
        <button
          type="button"
          className="btn btn-sm btn-navy tactical-minimap-toggle"
          onClick={() => setMinimapOpen((v) => !v)}
          data-hint-title={minimapLabel}
          data-hint={minimapHint}
          data-hint-pos="top"
        >
          {minimapLabel} {minimapOpen ? "▾" : "▴"}
        </button>
      </div>

      {/* Zoom controls in bottom-right */}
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
        <button
          className="btn btn-sm"
          onClick={() => setZoom((z) => Math.min(2.2, +(z + 0.15).toFixed(2)))}
          data-hint-title="+"
          data-hint={zoomInHint}
          data-hint-pos="top"
        >
          +
        </button>
        <button
          className="btn btn-sm"
          onClick={() => setZoom((z) => Math.max(0.55, +(z - 0.15).toFixed(2)))}
          data-hint-title="-"
          data-hint={zoomOutHint}
          data-hint-pos="top"
        >
          -
        </button>
        <button
          className="btn btn-sm"
          onClick={() => {
            setZoom(computeFitZoom());
            setPan({ x: 0, y: 0 });
          }}
          data-hint-title={zoomResetLabel}
          data-hint={zoomFitHint}
          data-hint-pos="top"
        >
          {zoomResetLabel}
        </button>
      </div>
    </div>
  );
};
