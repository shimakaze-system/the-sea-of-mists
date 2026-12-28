import React, { useEffect, useRef, useState } from "react";
import type { AirFlight, CoverDensity, Hex, ShipState, SpottedEnemyView, TorpedoSpread, ContactCueView } from "@som/protocol";
import { hexCorners, hexDistance, hexToWorld, offsetToHex, worldToHex } from "./hexMath";
import { PALETTE } from "./palette";
import { defaultPixelAtlas, type SpriteAtlasProvider } from "./pixelAtlas";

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
  onSelectShip?: (shipId: number) => void;
  onSelectEnemy?: (enemyId: number) => void;
  onClickHex?: (hex: Hex) => void;
}

function isFullShip(s: ShipState | SpottedEnemyView): s is ShipState {
  return "design" in s;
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
  onSelectShip,
  onSelectEnemy,
  onClickHex,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 820, height: 540 });
  const [zoom, setZoom] = useState(1.0);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ dragging: boolean; sx: number; sy: number; px: number; py: number; moved: boolean }>({
    dragging: false,
    sx: 0,
    sy: 0,
    px: 0,
    py: 0,
    moved: false,
  });

  const HEX_RADIUS = 22;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      setSize({
        width: Math.max(320, Math.floor(r.width)),
        height: Math.max(380, Math.floor(r.height)),
      });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Compute map world bounds for initial centering.
  const mapCenter = (() => {
    const centerHex = offsetToHex(Math.floor(mapWidth / 2), Math.floor(mapHeight / 2));
    return hexToWorld(centerHex, HEX_RADIUS);
  })();

  const toScreen = (wx: number, wy: number): [number, number] => {
    const sx = (wx - mapCenter.x) * zoom + size.width / 2 + pan.x;
    const sy = (wy - mapCenter.y) * zoom + size.height / 2 + pan.y;
    return [Math.round(sx), Math.round(sy)];
  };

  const fromScreen = (sx: number, sy: number): { wx: number; wy: number } => {
    return {
      wx: (sx - size.width / 2 - pan.x) / zoom + mapCenter.x,
      wy: (sy - size.height / 2 - pan.y) / zoom + mapCenter.y,
    };
  };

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

    const selectedShip = friendlyShips.find((s) => s.id === selectedShipId && s.alive && !s.disengaged);

    // Draw hex grid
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
        if (selectedShip && hexDistance(selectedShip.pos, h) <= selectedShipRangeHex && hexDistance(selectedShip.pos, h) > 0) {
          ctx.fillStyle = "rgba(77, 140, 196, 0.08)";
          ctx.fill();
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

    // Torpedoes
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
    selectedShipId,
    targetShipId,
    selectedShipRangeHex,
    weather,
    atlas,
    mapCenter.x,
    mapCenter.y,
  ]);

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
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
    if (!dragRef.current.dragging) return;
    const dx = e.clientX - dragRef.current.sx;
    const dy = e.clientY - dragRef.current.sy;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      dragRef.current.moved = true;
    }
    setPan({ x: dragRef.current.px + dx, y: dragRef.current.py + dy });
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const moved = dragRef.current.moved;
    dragRef.current.dragging = false;
    if (moved) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const { wx, wy } = fromScreen(e.clientX - rect.left, e.clientY - rect.top);
    const hex = worldToHex(wx, wy, HEX_RADIUS);

    const hitFriendly = friendlyShips.find((s) => s.alive && !s.disengaged && s.pos.q === hex.q && s.pos.r === hex.r);
    if (hitFriendly && onSelectShip) {
      onSelectShip(hitFriendly.id);
      return;
    }
    const hitEnemy = enemyShips.find((en) => {
      if (isFullShip(en) && (!en.alive || en.disengaged)) return false;
      return en.pos.q === hex.q && en.pos.r === hex.r;
    });
    if (hitEnemy && onSelectEnemy) {
      onSelectEnemy(hitEnemy.id);
      return;
    }
    onClickHex?.(hex);
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    setZoom((z) => Math.max(0.55, Math.min(2.2, +(z + (e.deltaY < 0 ? 0.12 : -0.12)).toFixed(2))));
  };

  return (
    <div ref={containerRef} style={{ position: "relative", flex: 1, minHeight: 460 }}>
      <canvas
        ref={canvasRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={() => {
          dragRef.current.dragging = false;
        }}
        onWheel={handleWheel}
        style={{ display: "block", width: "100%", height: "100%", cursor: "crosshair" }}
      />
      <div
        style={{
          position: "absolute",
          bottom: 8,
          left: 8,
          display: "flex",
          gap: 4,
          zIndex: 5,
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
            setZoom(1.0);
            setPan({ x: 0, y: 0 });
          }}
        >
          1:1
        </button>
      </div>
    </div>
  );
};
