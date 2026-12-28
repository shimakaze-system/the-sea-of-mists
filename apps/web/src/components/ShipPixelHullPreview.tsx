import React, { useEffect, useRef, useState } from "react";
import type {
  MainTurretState,
  SalvoMode,
  SecondaryStance,
  ShipClass,
  ShipState,
  TorpedoMountState,
} from "@som/protocol";
import type { TranslationDict } from "../i18n";
import {
  getShipMainTurrets,
  getShipSecondaryState,
  getShipTorpedoMounts,
} from "../canvas/tacticalPreview";

interface ShipPixelHullPreviewProps {
  ship: ShipState;
  dict: TranslationDict;
  salvoModeOverride?: SalvoMode;
  secondaryStanceOverride?: SecondaryStance;
  ceaseFireOverride?: boolean;
  onToggleTorpedoAim?: () => void;
  onCycleSecondaryStance?: () => void;
}

interface Hitbox {
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  action?: "torpedo" | "secondary";
}

const GRID_W = 70;
const GRID_H = 26;
const SCALE = 4;

interface HullShape {
  bowX: number;
  sternX: number;
  halfBeam: number;
  superX0: number;
  superX1: number;
  superHalf: number;
}

function getHullShape(cls: ShipClass): HullShape {
  switch (cls) {
    case "BB":
      return { bowX: 64, sternX: 5, halfBeam: 8.5, superX0: 25, superX1: 45, superHalf: 4 };
    case "BC":
      return { bowX: 66, sternX: 4, halfBeam: 7.5, superX0: 24, superX1: 46, superHalf: 3.5 };
    case "CA":
      return { bowX: 65, sternX: 5, halfBeam: 6.2, superX0: 26, superX1: 45, superHalf: 3 };
    case "CL":
      return { bowX: 65, sternX: 6, halfBeam: 5.2, superX0: 27, superX1: 44, superHalf: 2.5 };
    case "DD":
      return { bowX: 64, sternX: 7, halfBeam: 4.0, superX0: 30, superX1: 43, superHalf: 2 };
    case "CV":
      return { bowX: 64, sternX: 6, halfBeam: 8.5, superX0: 30, superX1: 40, superHalf: 1.5 };
    case "Merchant":
      return { bowX: 62, sternX: 7, halfBeam: 7.0, superX0: 28, superX1: 39, superHalf: 3.5 };
  }
}

function turretColor(t: MainTurretState): string {
  const st = t.status ?? "Operational";
  if (st === "Destroyed") return "#B33A3A";
  if (typeof st === "object" && "Jammed" in st) return "#FF9838";
  if ((t.traverse_pulses_left ?? 0) > 0) return "#FFE28A";
  return "#36E2C0";
}

function turretStatusText(t: MainTurretState, dict: TranslationDict): string {
  const st = t.status ?? "Operational";
  if (st === "Destroyed") return dict.turretStates.Destroyed ?? "Destroyed";
  if (typeof st === "object" && "Jammed" in st) {
    return `${dict.turretStates.Jammed ?? "Jammed"} (${st.Jammed.turns_left}T)`;
  }
  if ((t.traverse_pulses_left ?? 0) > 0) {
    return `${dict.turretStates.Traversing ?? "Traversing"} (${t.traverse_pulses_left}P)`;
  }
  return dict.turretStates.Operational ?? "Ready";
}

function px(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string) {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

function layoutTurretPositions(turrets: MainTurretState[], shape: HullShape): Array<{ x: number; y: number; t: MainTurretState }> {
  const fore = turrets.filter((t) => t.mount === "Fore");
  const mid = turrets.filter((t) => t.mount === "Midship");
  const aft = turrets.filter((t) => t.mount === "Aft");
  const pw = turrets.filter((t) => t.mount === "PortWing");
  const sw = turrets.filter((t) => t.mount === "StarboardWing");
  const cy = Math.floor(GRID_H / 2);
  const out: Array<{ x: number; y: number; t: MainTurretState }> = [];

  fore.forEach((t, i) => {
    const span = fore.length === 1 ? 0 : Math.min(10, (fore.length - 1) * 4.5);
    const startX = shape.bowX - 11;
    out.push({ x: Math.round(startX - (fore.length === 1 ? 0 : (i * span) / (fore.length - 1))), y: cy, t });
  });
  aft.forEach((t, i) => {
    const span = aft.length === 1 ? 0 : Math.min(10, (aft.length - 1) * 4.5);
    const startX = shape.sternX + 8;
    out.push({ x: Math.round(startX + (aft.length === 1 ? 0 : (i * span) / (aft.length - 1))), y: cy, t });
  });
  mid.forEach((t, i) => {
    const span = mid.length === 1 ? 0 : Math.min(8, (mid.length - 1) * 5);
    const base = 33;
    out.push({ x: Math.round(base - span / 2 + (mid.length === 1 ? 0 : (i * span) / (mid.length - 1))), y: cy, t });
  });
  pw.forEach((t, i) => {
    const x = Math.round(shape.superX0 + 2 + i * Math.max(6, Math.floor((shape.superX1 - shape.superX0 - 4) / Math.max(1, pw.length - 1))));
    out.push({ x: Math.min(shape.superX1 + 6, x), y: Math.round(cy - shape.halfBeam + 2.2), t });
  });
  sw.forEach((t, i) => {
    const x = Math.round(shape.superX0 + 2 + i * Math.max(6, Math.floor((shape.superX1 - shape.superX0 - 4) / Math.max(1, sw.length - 1))));
    out.push({ x: Math.min(shape.superX1 + 6, x), y: Math.round(cy + shape.halfBeam - 2.2), t });
  });
  return out;
}

export const ShipPixelHullPreview: React.FC<ShipPixelHullPreviewProps> = ({
  ship,
  dict,
  salvoModeOverride,
  secondaryStanceOverride,
  ceaseFireOverride,
  onToggleTorpedoAim,
  onCycleSecondaryStance,
}) => {
  const effSalvo = salvoModeOverride ?? ship.salvo_mode ?? "FullSalvo";
  const effSecStance = secondaryStanceOverride ?? ship.secondary_stance ?? "Auto";
  const effCeaseFire = ceaseFireOverride ?? Boolean(ship.cease_fire_active);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hitboxesRef = useRef<Hitbox[]>([]);
  const [hoverInfo, setHoverInfo] = useState<string | null>(null);
  const [hoverClickable, setHoverClickable] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Draw onto low-res 70x26 pixel grid then scale 4x with nearest-neighbor.
    const off = document.createElement("canvas");
    off.width = GRID_W;
    off.height = GRID_H;
    const g = off.getContext("2d");
    if (!g) return;

    const boxes: Hitbox[] = [];
    const cls = ship.design.hull.ship_class;
    const shape = getHullShape(cls);
    const cy = Math.floor(GRID_H / 2);

    // Blueprint dark-ocean grid backing
    px(g, 0, 0, GRID_W, GRID_H, "#102334");
    for (let x = 0; x < GRID_W; x += 7) px(g, x, 0, 1, GRID_H, "#163047");
    for (let y = 0; y < GRID_H; y += 6) px(g, 0, y, GRID_W, 1, "#163047");

    // Subtle bow arrow marker on right
    px(g, 66, cy, 2, 1, "#4A6F8C");
    px(g, 65, cy - 1, 1, 3, "#4A6F8C");

    // Hull silhouette
    for (let x = shape.sternX; x <= shape.bowX; x++) {
      const len = shape.bowX - shape.sternX;
      const u = (x - shape.sternX) / Math.max(1, len);
      let hb = shape.halfBeam;
      if (u > 0.72) {
        const t = (u - 0.72) / 0.28;
        hb = shape.halfBeam * (1 - t * 0.92);
      } else if (u < 0.14) {
        const t = (0.14 - u) / 0.14;
        hb = shape.halfBeam * (1 - t * (cls === "DD" ? 0.42 : 0.34));
      }
      const ihb = Math.max(1, Math.round(hb));
      const y0 = cy - ihb;
      const h = ihb * 2 + 1;
      px(g, x, y0 - 1, 1, 1, "#08121B");
      px(g, x, y0 + h, 1, 1, "#08121B");
      px(g, x, y0, 1, h, cls === "CV" ? "#54636D" : "#6D7F8E");
      // Highlight deck
      if (h >= 5) {
        px(g, x, y0 + 1, 1, h - 2, cls === "CV" ? "#6C7982" : "#8FA0AE");
      }
    }

    // Centerline deck line / carrier flight deck dashes
    if (cls === "CV") {
      for (let x = shape.sternX + 4; x < shape.bowX - 3; x += 5) {
        px(g, x, cy, 3, 1, "#E5EDF2");
      }
      // Starboard island
      px(g, shape.superX0, cy + Math.floor(shape.halfBeam) - 3, 10, 2, "#354957");
      px(g, shape.superX0 + 2, cy + Math.floor(shape.halfBeam) - 3, 4, 1, "#C9A14A");
    } else {
      // Superstructure & bridge & funnel
      px(
        g,
        shape.superX0,
        cy - Math.floor(shape.superHalf),
        shape.superX1 - shape.superX0,
        Math.max(3, Math.floor(shape.superHalf) * 2 + 1),
        "#4B5D6B",
      );
      // Bridge block (forward of superstructure)
      px(g, shape.superX1 - 6, cy - 2, 4, 5, "#CBD7DF");
      // Funnel
      px(g, shape.superX0 + 4, cy - 1, 4, 3, "#2A3844");
      px(g, shape.superX0 + 5, cy - 1, 2, 1, "#C9A14A");
    }

    // Flooding pixel shimmer along waterline
    if (ship.flooding_severity > 0) {
      const fAlpha = ship.flooding_severity >= 2 ? 0.52 : 0.34;
      g.fillStyle = `rgba(48, 196, 238, ${fAlpha})`;
      const fCount = 4 + ship.flooding_severity * 3;
      for (let i = 0; i < fCount; i++) {
        const fx = shape.sternX + 4 + ((i * 11) % Math.max(8, shape.bowX - shape.sternX - 8));
        const fy = i % 2 === 0 ? cy - Math.floor(shape.halfBeam) : cy + Math.floor(shape.halfBeam);
        g.fillRect(fx, fy, 4, 2);
      }
    }

    // Torpedo mounts (clickable to enter torpedo aim)
    const torpMounts: TorpedoMountState[] = getShipTorpedoMounts(ship);
    torpMounts.forEach((m, idx) => {
      const color = m.loaded ? "#36E2C0" : m.reload_progress > 0 ? "#FFE28A" : "#5F7280";
      let mx = 34;
      let my = cy;
      if (m.kind === "Centerline") {
        mx = 24 + idx * 5;
        my = cy;
      } else if (m.kind === "Port" || m.kind === "SubmergedPort") {
        mx = 28 + (idx % 2) * 7;
        my = Math.round(cy - shape.halfBeam + 1);
      } else {
        mx = 28 + (idx % 2) * 7;
        my = Math.round(cy + shape.halfBeam - 1);
      }
      px(g, mx - 1, my - 1, 3, 2, "#0B1620");
      px(g, mx - 1, my - 1, 2, 1, color);
      px(g, mx, my, 2, 1, color);
      boxes.push({
        x: mx - 2,
        y: my - 2,
        w: 5,
        h: 5,
        label: `${dict.torpMountKinds[m.kind] ?? m.kind} ×${m.tubes} · ${
          m.loaded
            ? dict.turretStates.Operational
            : m.reload_progress > 0
              ? `${m.reload_progress}/4`
              : dict.turretStates.Destroyed
        }`,
        action: "torpedo",
      });
    });

    // Secondary battery mounts (Port = top, Starboard = bottom; clickable to cycle stance)
    const sec = getShipSecondaryState(ship);
    const drawSecSide = (side: "Port" | "Starboard", info: typeof sec.port) => {
      if (info.total_barrels === 0) return;
      const dots = Math.min(5, Math.max(1, Math.ceil(info.total_barrels / 2)));
      const y = side === "Port" ? Math.round(cy - shape.halfBeam + 0.5) : Math.round(cy + shape.halfBeam - 0.5);
      const startX = shape.superX0 + 1;
      const step = Math.max(3, Math.floor((shape.superX1 - shape.superX0) / dots));
      const opRatio = info.operational / Math.max(1, info.total_barrels);
      const col =
        info.operational === 0
          ? "#B33A3A"
          : info.jammed > 0 && opRatio < 0.7
            ? "#FF9838"
            : "#F4C259";
      for (let i = 0; i < dots; i++) {
        const dx = startX + i * step;
        px(g, dx, y, 2, 2, "#0D1A26");
        px(g, dx, y, 1, 1, i < Math.ceil(opRatio * dots) ? col : "#6B2E2E");
      }
      const sideLabel = side === "Port" ? dict.torpPortSlot : dict.torpStbdSlot;
      const stanceLbl = dict.secondaryStances[effSecStance] ?? "Auto";
      boxes.push({
        x: startX - 1,
        y: y - 2,
        w: dots * step + 2,
        h: 5,
        label: `${dict.secondaryBatteryLabel} (${sideLabel}) ${info.operational}/${info.total_barrels} · ${stanceLbl}`,
        action: "secondary",
      });
    };
    drawSecSide("Port", sec.port);
    drawSecSide("Starboard", sec.starboard);

    // Main turrets with barrel orientation & damage state
    const turrets = getShipMainTurrets(ship);
    for (const { x, y, t } of layoutTurretPositions(turrets, shape)) {
      const col = turretColor(t);
      const st = t.status ?? "Operational";
      const isQuad = t.barrels >= 4;
      if (isQuad) {
        px(g, x - 2, y - 2, 5, 5, "#0C1824");
        px(g, x - 1, y - 1, 3, 3, col);
      } else {
        px(g, x - 2, y - 2, 4, 4, "#0C1824");
        px(g, x - 1, y - 1, 2, 2, col);
      }
      if (st === "Destroyed") {
        const edge = isQuad ? 2 : 1;
        px(g, x - 2, y - 2, 1, 1, "#FF6B5A");
        px(g, x + edge, y - 2, 1, 1, "#FF6B5A");
        px(g, x - 2, y + edge, 1, 1, "#FF6B5A");
        px(g, x + edge, y + edge, 1, 1, "#FF6B5A");
      } else {
        const ts = t.trained_side ?? "Center";
        const offsets =
          t.barrels >= 4
            ? [-2, -1, 1, 2]
            : t.barrels === 3
              ? [-1, 0, 1]
              : t.barrels === 2
                ? [-1, 1]
                : [0];
        if (ts === "Port") {
          for (const d of offsets) px(g, x + d, y - 4, 1, 2, col);
        } else if (ts === "Starboard") {
          for (const d of offsets) px(g, x + d, y + (isQuad ? 3 : 2), 1, 2, col);
        } else if (t.mount === "Aft") {
          for (const d of offsets) px(g, x - 4, y + d, 2, 1, col);
        } else {
          for (const d of offsets) px(g, x + (isQuad ? 3 : 2), y + d, 2, 1, col);
        }
      }
      boxes.push({
        x: x - 3,
        y: y - 3,
        w: 7,
        h: 7,
        label: `${t.label} (${dict.turretMounts[t.mount] ?? t.mount} ×${t.barrels}) · ${turretStatusText(t, dict)}`,
      });
    }

    // Fire pixel clusters
    if (ship.fire_stacks > 0) {
      const flames = Math.min(4, ship.fire_stacks);
      for (let i = 0; i < flames; i++) {
        const fx = shape.superX0 + 2 + i * 4;
        const fy = cy - 2 + (i % 2) * 3;
        px(g, fx, fy, 2, 2, "#FF6B2B");
        px(g, fx, fy, 1, 1, "#FFE66D");
      }
    }

    // Critical fault badges along bottom-left corner of blueprint
    let badgeX = 2;
    const drawFault = (tag: string, col: string, label: string) => {
      px(g, badgeX, GRID_H - 5, 6, 4, "#0C1824");
      px(g, badgeX + 1, GRID_H - 4, 4, 2, col);
      boxes.push({ x: badgeX, y: GRID_H - 6, w: 7, h: 6, label });
      void tag;
      badgeX += 8;
    };
    if (ship.fc_damage_turns > 0) {
      drawFault("FC", "#FF9838", `${dict.crits.BridgeFcHit} (${ship.fc_damage_turns}T)`);
    }
    if (ship.boiler_damage_turns > 0) {
      drawFault("BL", "#E05A47", `${dict.crits.BoilerRupture} (${ship.boiler_damage_turns}T)`);
    }
    if (ship.rudder_jam_turns > 0 || ship.rudder_damaged_turns > 0) {
      drawFault(
        "RD",
        "#FF5A52",
        `${dict.crits.RudderJam} (${Math.max(ship.rudder_jam_turns, ship.rudder_damaged_turns)}T)`,
      );
    }
    if (ship.flight_deck_damaged_turns > 0) {
      drawFault("FD", "#FFB347", `${dict.flightDeckDamagedLabel} (${ship.flight_deck_damaged_turns}T)`);
    }

    hitboxesRef.current = boxes;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(off, 0, 0, GRID_W * SCALE, GRID_H * SCALE);
  }, [ship, dict, effSecStance]);

  const findHit = (e: React.MouseEvent<HTMLCanvasElement>): Hitbox | null => {
    const rect = e.currentTarget.getBoundingClientRect();
    const gx = ((e.clientX - rect.left) / rect.width) * GRID_W;
    const gy = ((e.clientY - rect.top) / rect.height) * GRID_H;
    for (let i = hitboxesRef.current.length - 1; i >= 0; i--) {
      const b = hitboxesRef.current[i];
      if (gx >= b.x && gx <= b.x + b.w && gy >= b.y && gy <= b.y + b.h) {
        return b;
      }
    }
    return null;
  };

  return (
    <div className="pixel-hull-card">
      <div className="between" style={{ marginBottom: 3 }}>
        <span style={{ fontSize: 10, fontWeight: 700, color: "#E9D295" }}>
          {dict.hullPreviewTitle} · {ship.design.hull.ship_class}
        </span>
        <span style={{ fontSize: 9.5, color: "#9FB3C2" }}>
          {effCeaseFire ? dict.ceaseFireLabel : dict.salvoModes[effSalvo]}
        </span>
      </div>
      <canvas
        ref={canvasRef}
        width={GRID_W * SCALE}
        height={GRID_H * SCALE}
        className="pixel-hull-canvas"
        style={{ cursor: hoverClickable ? "pointer" : "default" }}
        onMouseMove={(e) => {
          const hit = findHit(e);
          setHoverInfo(hit?.label ?? null);
          setHoverClickable(Boolean(hit?.action));
        }}
        onMouseLeave={() => {
          setHoverInfo(null);
          setHoverClickable(false);
        }}
        onClick={(e) => {
          const hit = findHit(e);
          if (hit?.action === "torpedo") onToggleTorpedoAim?.();
          else if (hit?.action === "secondary") onCycleSecondaryStance?.();
        }}
      />
      <div className="pixel-hull-status">{hoverInfo ?? dict.hullPreviewIdleHint}</div>
    </div>
  );
};
