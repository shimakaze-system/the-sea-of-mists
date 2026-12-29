import React, { useEffect, useRef, useState } from "react";
import type {
  SalvoMode,
  SecondaryStance,
  ShipState,
} from "@som/protocol";
import type { TranslationDict } from "../i18n";
import {
  getShipMainTurrets,
  getShipSecondaryState,
  getShipTorpedoMounts,
} from "../canvas/tacticalPreview";
import {
  canvasPixelSurface,
  drawShipSidePortrait,
  drawShipTopDownPlan,
  type ShipPlanHitbox,
} from "../canvas/shipPixelArt";

interface ShipPixelHullPreviewProps {
  ship: ShipState;
  dict: TranslationDict;
  salvoModeOverride?: SalvoMode;
  secondaryStanceOverride?: SecondaryStance;
  ceaseFireOverride?: boolean;
  onToggleTorpedoAim?: () => void;
  onCycleSecondaryStance?: () => void;
}

const GRID_W = 96;
const GRID_H = 54;
const SCALE = 3;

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
  const hitboxesRef = useRef<ShipPlanHitbox[]>([]);
  const [hoverInfo, setHoverInfo] = useState<string | null>(null);
  const [hoverClickable, setHoverClickable] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Jane's-style dual-view 96x54 pixel recognition plate scaled 3x (288x162)
    const off = document.createElement("canvas");
    off.width = GRID_W;
    off.height = GRID_H;
    const g = off.getContext("2d");
    if (!g) return;
    const surface = canvasPixelSurface(g, GRID_W, GRID_H);

    const turrets = getShipMainTurrets(ship);
    const torpMounts = getShipTorpedoMounts(ship);
    const sec = getShipSecondaryState(ship);
    const destroyedSet = new Set<number>();
    turrets.forEach((t, idx) => {
      if ((t.status ?? "Operational") === "Destroyed") destroyedSet.add(idx);
    });

    const hasFloatplane = ship.floatplanes_left > 0 || ship.design.floatplanes > 0;
    const hasBulge = ship.design.has_torpedo_bulge || ship.design.hull.torpedo_defense >= 0.25;
    const faction = ship.is_merchant ? "merchant" : ship.side === 0 ? "blue" : "red";

    // Upper band (y=0..23): Side-elevation pixel portrait
    drawShipSidePortrait(surface, {
      hullId: ship.design.hull.id,
      shipClass: ship.design.hull.ship_class,
      faction,
      isFlagship: ship.is_flagship,
      hasFloatplane,
      hasBulge,
      fireStacks: ship.fire_stacks,
      floodingSeverity: ship.flooding_severity,
      destroyedTurretIndices: destroyedSet,
      compact: false,
      bandHeight: 24,
    });

    // Fault badges
    const faults: Array<{ tag: string; color: string; label: string }> = [];
    if (ship.fc_damage_turns > 0) {
      faults.push({
        tag: "FC",
        color: "#FF9838",
        label: `${dict.crits.BridgeFcHit} (${ship.fc_damage_turns}T)`,
      });
    }
    if (ship.boiler_damage_turns > 0) {
      faults.push({
        tag: "BL",
        color: "#E05A47",
        label: `${dict.crits.BoilerRupture} (${ship.boiler_damage_turns}T)`,
      });
    }
    if (ship.rudder_jam_turns > 0 || ship.rudder_damaged_turns > 0) {
      faults.push({
        tag: "RD",
        color: "#FF5A52",
        label: `${dict.crits.RudderJam} (${Math.max(ship.rudder_jam_turns, ship.rudder_damaged_turns)}T)`,
      });
    }
    if (ship.flight_deck_damaged_turns > 0) {
      faults.push({
        tag: "FD",
        color: "#FFB347",
        label: `${dict.flightDeckDamagedLabel} (${ship.flight_deck_damaged_turns}T)`,
      });
    }

    // Lower band (y=24..53): Interactive top-down plan view
    const boxes = drawShipTopDownPlan(surface, {
      hullId: ship.design.hull.id,
      shipClass: ship.design.hull.ship_class,
      yOffset: 24,
      turrets,
      torpMounts,
      secPort: sec.port,
      secStarboard: sec.starboard,
      effSecStance,
      hasFloatplane,
      hasBulge,
      fireStacks: ship.fire_stacks,
      floodingSeverity: ship.flooding_severity,
      faults,
      dict,
    });

    // Brass-accented recognition divider line between profile and plan views
    surface.px(0, 24, GRID_W, 1, "#244660");
    for (let x = 8; x < GRID_W; x += 16) surface.px(x, 24, 2, 1, "#A67C2E");

    hitboxesRef.current = boxes;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(off, 0, 0, GRID_W * SCALE, GRID_H * SCALE);
  }, [ship, dict, effSecStance]);

  const findHit = (e: React.MouseEvent<HTMLCanvasElement>): ShipPlanHitbox | null => {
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

  const hullTitle = dict.hulls[ship.design.hull.id] ?? ship.design.hull.name;

  return (
    <div className="pixel-hull-card">
      <div className="between" style={{ marginBottom: 3, gap: 6 }}>
        <span
          style={{
            fontSize: 10,
            fontWeight: 700,
            color: "#E9D295",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
          title={hullTitle}
        >
          {hullTitle}
        </span>
        <div className="row" style={{ gap: 4, flexShrink: 0 }}>
          {ship.design.hull.nation && (
            <span className="badge badge-navy" style={{ fontSize: 9, padding: "0 4px" }}>
              {ship.design.hull.nation}
            </span>
          )}
          <span style={{ fontSize: 9.5, color: "#9FB3C2" }}>
            {effCeaseFire ? dict.ceaseFireLabel : dict.salvoModes[effSalvo]}
          </span>
        </div>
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
