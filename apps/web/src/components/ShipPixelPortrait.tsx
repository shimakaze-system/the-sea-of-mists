import React, { useEffect, useRef } from "react";
import type {
  HullDef,
  MainTurretState,
  ShipBlueprintConfig,
  TorpedoMountState,
} from "@som/protocol";
import type { TranslationDict } from "../i18n";
import {
  canvasPixelSurface,
  drawShipSidePortrait,
  drawShipTopDownPlan,
  type PixelFactionTint,
} from "../canvas/shipPixelArt";

interface ShipPixelPortraitProps {
  hull: HullDef;
  variant: "thumbnail" | "plate";
  blueprint?: ShipBlueprintConfig;
  dict?: TranslationDict;
  faction?: PixelFactionTint;
  flagship?: boolean;
  fireStacks?: number;
  floodingSeverity?: number;
}

function buildStaticTurrets(hull: HullDef): MainTurretState[] {
  if (hull.main_turrets && hull.main_turrets.length > 0) {
    return hull.main_turrets.map((t, id) => ({
      id,
      label: t.label,
      mount: t.mount,
      barrels: t.barrels,
      trained_side: "Center",
      traverse_pulses_left: 0,
      status: "Operational",
    }));
  }
  const out: MainTurretState[] = [];
  for (let i = 0; i < hull.fore_turrets; i++) {
    out.push({
      id: out.length,
      label: `F${i + 1}`,
      mount: "Fore",
      barrels: hull.barrels_per_turret,
      trained_side: "Center",
      traverse_pulses_left: 0,
      status: "Operational",
    });
  }
  for (let i = 0; i < hull.aft_turrets; i++) {
    out.push({
      id: out.length,
      label: `A${i + 1}`,
      mount: "Aft",
      barrels: hull.barrels_per_turret,
      trained_side: "Center",
      traverse_pulses_left: 0,
      status: "Operational",
    });
  }
  return out;
}

function buildStaticTorpMounts(hull: HullDef): TorpedoMountState[] {
  if (!hull.torpedo_mounts || hull.torpedo_mounts.length === 0) return [];
  return hull.torpedo_mounts.map((m, id) => ({
    id,
    kind: m.kind,
    tubes: m.tubes,
    loaded: true,
    reload_progress: 0,
    reload_used: false,
  }));
}

export const ShipPixelPortrait: React.FC<ShipPixelPortraitProps> = ({
  hull,
  variant,
  blueprint,
  dict,
  faction = hull.ship_class === "Merchant" ? "merchant" : "blue",
  flagship = false,
  fireStacks = 0,
  floodingSeverity = 0,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isThumb = variant === "thumbnail";
  const gridW = isThumb ? 48 : 96;
  const gridH = isThumb ? 16 : 54;
  const scale = isThumb ? 2 : 3;

  const isFlagship = flagship || Boolean(blueprint?.flagship);
  const eq = blueprint?.equipment_ids ?? [];
  const hasFloatplane = hull.floatplanes > 0 || eq.includes("floatplane_rig");
  const hasBulge = (blueprint?.tds_level ?? hull.stock_tds_level ?? 0) >= 2 || hull.torpedo_defense >= 0.25;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const off = document.createElement("canvas");
    off.width = gridW;
    off.height = gridH;
    const g = off.getContext("2d");
    if (!g) return;
    const surface = canvasPixelSurface(g, gridW, gridH);

    drawShipSidePortrait(surface, {
      hullId: hull.id,
      shipClass: hull.ship_class,
      faction,
      isFlagship,
      hasFloatplane,
      hasBulge,
      fireStacks,
      floodingSeverity,
      compact: isThumb,
      bandHeight: isThumb ? undefined : 24,
    });

    if (!isThumb) {
      const secRemoved = blueprint?.secondary_package === "Removed";
      const torpRemoved = blueprint?.torpedo_package === "Removed";
      const portBarrels = secRemoved ? 0 : Math.ceil(hull.secondary_barrels / 2);
      const stbdBarrels = secRemoved ? 0 : Math.floor(hull.secondary_barrels / 2);
      drawShipTopDownPlan(surface, {
        hullId: hull.id,
        shipClass: hull.ship_class,
        yOffset: 24,
        turrets: buildStaticTurrets(hull),
        torpMounts: torpRemoved ? [] : buildStaticTorpMounts(hull),
        secPort:
          portBarrels > 0
            ? {
                total_barrels: portBarrels,
                operational: portBarrels,
                jammed: 0,
                destroyed: 0,
                jam_repair_turns: 0,
              }
            : undefined,
        secStarboard:
          stbdBarrels > 0
            ? {
                total_barrels: stbdBarrels,
                operational: stbdBarrels,
                jammed: 0,
                destroyed: 0,
                jam_repair_turns: 0,
              }
            : undefined,
        hasFloatplane,
        hasBulge,
      });
      surface.px(0, 24, gridW, 1, "#244660");
      for (let x = 8; x < gridW; x += 16) surface.px(x, 24, 2, 1, "#A67C2E");
    }

    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(off, 0, 0, gridW * scale, gridH * scale);
  }, [hull, isThumb, gridW, gridH, scale, faction, isFlagship, hasFloatplane, hasBulge, fireStacks, floodingSeverity]);

  if (isThumb) {
    return (
      <canvas
        ref={canvasRef}
        width={gridW * scale}
        height={gridH * scale}
        className="ship-pixel-thumb"
        aria-label={hull.name}
      />
    );
  }

  const hullTitle = dict?.hulls[hull.id] ?? hull.name;

  return (
    <div className="pixel-hull-card dockyard-portrait-card">
      <div className="between" style={{ marginBottom: 4, gap: 6 }}>
        <span style={{ fontSize: 11, fontWeight: 700, color: "#E9D295" }}>
          {hullTitle}
        </span>
        <div className="row" style={{ gap: 4 }}>
          {hull.nation && (
            <span className="badge badge-navy" style={{ fontSize: 9.5, padding: "1px 5px" }}>
              {hull.nation}
            </span>
          )}
          <span className="badge badge-fog" style={{ fontSize: 9.5, padding: "1px 5px" }}>
            {hull.ship_class}
          </span>
        </div>
      </div>
      <canvas
        ref={canvasRef}
        width={gridW * scale}
        height={gridH * scale}
        className="pixel-hull-canvas"
      />
    </div>
  );
};
