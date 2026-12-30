import React, { useEffect, useRef, useState } from "react";
import type {
  CatalogData,
  MainTurretState,
  SalvoMode,
  SecondaryStance,
  ShipClass,
  ShipState,
  SpottedEnemyView,
  ZoneAppearance,
} from "@som/protocol";
import type { TranslationDict } from "../i18n";
import {
  effectiveMaxSpeed,
  getShipMainTurrets,
  getShipSecondaryState,
  getShipTorpedoMounts,
} from "../canvas/tacticalPreview";
import {
  canvasPixelSurface,
  drawShipSidePortrait,
  drawShipTopDownPlan,
  getHullPixelSpec,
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

const ZONE_ORDER_DISPLAY: ReadonlyArray<number> = [5, 4, 3, 2, 1, 0]; // Stern -> Bow (left to right)
const ZONE_KEYS: ReadonlyArray<
  "Bow" | "ForeTurrets" | "Superstructure" | "MidshipsCitadel" | "AftTurrets" | "Stern"
> = ["Bow", "ForeTurrets", "Superstructure", "MidshipsCitadel", "AftTurrets", "Stern"];

function hpToAppearance(hp: number): ZoneAppearance {
  if (hp <= 0) return "Charred";
  if (hp < 50) return "Damaged";
  return "Intact";
}

function classFallbackHullId(shipClass: ShipClass): string {
  switch (shipClass) {
    case "BB":
      return "bb_queen_elizabeth";
    case "BC":
      return "bc_kongo";
    case "CA":
      return "ca_county";
    case "CL":
      return "cl_emerald";
    case "DD":
      return "dd_v_and_w";
    case "CV":
      return "cv_hosho";
    case "Merchant":
      return "mc_hog_islander";
  }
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
  const hitboxesRef = useRef<ShipPlanHitbox[]>([]);
  const [hoverInfo, setHoverInfo] = useState<string | null>(null);
  const [hoverClickable, setHoverClickable] = useState(false);

  const zoneHp = ship.zone_hp ?? [100, 100, 100, 100, 100, 100];
  const zoneAppearances: ZoneAppearance[] = zoneHp.map(hpToAppearance);
  const fireZones = ship.fire_zones ?? [false, false, false, false];
  const sealedLoss = Math.max(0, ship.sealed_buoyancy_loss ?? 0);
  const effMaxBuoy = Math.max(ship.max_buoyancy * 0.2, ship.max_buoyancy - sealedLoss);
  const heavyDraft = ship.buoyancy / Math.max(1, ship.max_buoyancy) < 0.65;
  const effMaxSpd = effectiveMaxSpeed(ship);
  const baseHullSpd = ship.design.max_speed_hex;
  const permBoilerPen = Math.max(
    0,
    (ship.boiler_rooms_destroyed ?? 0) - (ship.design.boiler_redundancy ?? 0),
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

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

    const hasFloatplane = ship.floatplanes_left > 0;
    const hasBulge = (ship.design.tds_level ?? ship.design.hull.stock_tds_level ?? 0) >= 2 || ship.design.torpedo_defense >= 0.25;
    const faction = ship.is_merchant ? "merchant" : ship.side === 0 ? "blue" : "red";

    drawShipSidePortrait(surface, {
      hullId: ship.design.hull.id,
      shipClass: ship.design.hull.ship_class,
      faction,
      isFlagship: ship.is_flagship,
      hasFloatplane,
      hasBulge,
      fireStacks: ship.fire_stacks,
      fireZones,
      zoneAppearances,
      heavyDraft,
      floodingSeverity: ship.flooding_severity,
      destroyedTurretIndices: destroyedSet,
      compact: false,
      bandHeight: 24,
    });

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
    if ((ship.boiler_rooms_destroyed ?? 0) > 0) {
      faults.push({
        tag: "BR",
        color: "#B91C1C",
        label: `${dict.crits.BoilerRoomDestroyed} ×${ship.boiler_rooms_destroyed}`,
      });
    }
    if ((ship.shafts_damaged ?? 0) > 0) {
      faults.push({
        tag: "SH",
        color: "#C2410C",
        label: `${dict.crits.PropellerShaftHit} ×${ship.shafts_damaged}`,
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
      fireZones,
      zoneAppearances,
      floodingSeverity: ship.flooding_severity,
      faults,
      dict,
    });

    surface.px(0, 24, GRID_W, 1, "#244660");
    for (let x = 8; x < GRID_W; x += 16) surface.px(x, 24, 2, 1, "#A67C2E");

    hitboxesRef.current = boxes;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(off, 0, 0, GRID_W * SCALE, GRID_H * SCALE);
  }, [ship, dict, effSecStance, heavyDraft]);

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
  const buoyPct = Math.max(0, Math.min(100, (ship.buoyancy / Math.max(1, ship.max_buoyancy)) * 100));
  const sealedPct = Math.max(
    0,
    Math.min(100 - buoyPct, (sealedLoss / Math.max(1, ship.max_buoyancy)) * 100),
  );
  const structPct = Math.max(
    0,
    Math.min(100, (ship.structure / Math.max(1, ship.max_structure)) * 100),
  );

  return (
    <div className="pixel-hull-card">
      <div className="between" style={{ marginBottom: 3, gap: 6 }}>
        <span
          style={{
            fontSize: 10,
            fontWeight: 700,
            color: "var(--eu-accent)",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {hullTitle}
        </span>
        <div className="row" style={{ gap: 4, flexShrink: 0 }}>
          {ship.design.hull.nation && (
            <span className="badge badge-navy" style={{ fontSize: 9, padding: "0 4px" }}>
              {ship.design.hull.nation}
            </span>
          )}
          {effMaxSpd < baseHullSpd && (
            <span className="badge badge-crimson mono" style={{ fontSize: 9, padding: "0 4px" }}>
              {dict.speedCapTag} {effMaxSpd}
            </span>
          )}
          <span style={{ fontSize: 9.5, color: "var(--eu-muted)" }}>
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

      {/* 6-Zone Interactive Hover Strip (Stern -> Bow) */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: 2, marginTop: 4 }}>
        {ZONE_ORDER_DISPLAY.map((zIdx) => {
          const zKey = ZONE_KEYS[zIdx];
          const hp = Math.round(zoneHp[zIdx] ?? 100);
          const app = zoneAppearances[zIdx];
          const isNonVital = zKey === "Bow" || zKey === "Superstructure" || zKey === "Stern";
          const passPct = !isNonVital ? "100%" : hp <= 0 ? "10%" : hp < 50 ? "40%" : "100%";
          const armorStr =
            zKey === "ForeTurrets" || zKey === "AftTurrets"
              ? `${Math.round(ship.design.turret_armor_mm ?? ship.design.hull.turret_armor_mm ?? 0)}mm`
              : zKey === "MidshipsCitadel"
                ? `${Math.round(ship.design.belt_armor_mm)}/${Math.round(ship.design.deck_armor_mm)}mm`
                : isNonVital
                  ? dict.nonVitalZoneTag
                  : "";
          const fireIdx = zIdx === 0 || zIdx === 1 ? 0 : zIdx === 2 ? 1 : zIdx === 3 ? 2 : 3;
          const burning = Boolean(fireZones[fireIdx]);
          const bg =
            app === "Charred"
              ? "var(--eu-alert-lift)"
              : app === "Damaged"
                ? "var(--eu-accent-soft)"
                : "var(--eu-surface-2)";
          const detailParts = [
            `${hp}%`,
            `${dict.saturationLabel}: ${passPct}`,
            armorStr,
            burning ? dict.zoneBurningTag : "",
            zKey === "MidshipsCitadel" && permBoilerPen > 0
              ? `${dict.crits.BoilerRoomDestroyed} ×${ship.boiler_rooms_destroyed}`
              : "",
            zKey === "Stern" && (ship.shafts_damaged ?? 0) > 0
              ? `${dict.crits.PropellerShaftHit} ×${ship.shafts_damaged}`
              : "",
          ].filter(Boolean);
          return (
            <div
              key={zKey}
              data-hint-title={dict.hullZones[zKey]}
              data-hint={detailParts.join(" · ")}
              data-hint-pos="top"
              style={{
                fontSize: 8.5,
                lineHeight: 1.2,
                padding: "2px 1px",
                textAlign: "center",
                background: bg,
                color: burning ? "var(--eu-warn-ink)" : "var(--eu-ink)",
                border: burning ? "1px solid var(--eu-alert)" : "1px solid var(--eu-border-soft)",
                cursor: "help",
              }}
            >
              <div>{dict.hullZonesShort[zKey]}</div>
              <div className="mono">{hp}%</div>
            </div>
          );
        })}
      </div>

      {/* Dual-State Structure & Sealed Buoyancy Mini-Bars */}
      <div style={{ marginTop: 4, display: "flex", flexDirection: "column", gap: 3 }}>
        <div style={{ position: "relative", height: 5, background: "var(--eu-bg)" }}>
          <div style={{ width: `${structPct}%`, height: "100%", background: "var(--eu-mint)" }} />
        </div>
        <div
          style={{ position: "relative", height: 5, background: "var(--eu-bg)", display: "flex" }}
          data-hint-title={dict.buoyancyLabel}
          data-hint={`${Math.round(ship.buoyancy)} / ${Math.round(effMaxBuoy)} (${dict.sealedLossLabel}: ${Math.round(sealedLoss)})`}
          data-hint-pos="top"
        >
          <div style={{ width: `${buoyPct}%`, height: "100%", background: "var(--eu-blue)" }} />
          {sealedPct > 0 && (
            <div
              style={{
                marginLeft: "auto",
                width: `${sealedPct}%`,
                height: "100%",
                background: "var(--eu-muted)",
              }}
            />
          )}
        </div>
      </div>

      <div className="pixel-hull-status">{hoverInfo ?? dict.hullPreviewIdleHint}</div>
    </div>
  );
};

interface EnemyOpticalRecognitionCardProps {
  enemy: SpottedEnemyView;
  dict: TranslationDict;
  catalog?: CatalogData | null;
  faction?: "red" | "blue";
  onClose?: () => void;
}

/**
 * STRICT PvP Fog-of-War Enemy Optical Recognition Card.
 * Consumes ONLY optical `SpottedEnemyView` fields (hull_id, zone_appearances, fire_zones,
 * heavy_draft, destroyed_turret_labels). Zero exact HP/buoyancy numbers, repair timers,
 * jammed turret states, or torpedo counts may ever be shown here!
 */
export const EnemyOpticalRecognitionCard: React.FC<EnemyOpticalRecognitionCardProps> = ({
  enemy,
  dict,
  catalog,
  faction = "red",
  onClose,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const resolvedHullId = enemy.hull_id && enemy.hull_id.length > 0 ? enemy.hull_id : classFallbackHullId(enemy.ship_class);
  const zoneAppearances: readonly ZoneAppearance[] =
    enemy.zone_appearances ?? ["Intact", "Intact", "Intact", "Intact", "Intact", "Intact"];
  const fireZones: readonly boolean[] = enemy.fire_zones ?? [false, false, false, false];
  const destroyedLabels = enemy.destroyed_turret_labels ?? [];

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const off = document.createElement("canvas");
    off.width = GRID_W;
    off.height = GRID_H;
    const g = off.getContext("2d");
    if (!g) return;
    const surface = canvasPixelSurface(g, GRID_W, GRID_H);

    // Mask unknown turrets as generic intact positions; mark ONLY visibly destroyed turret labels
    const destroyedSet = new Set(destroyedLabels);
    const hullMeta = catalog?.hulls.find((h) => h.id === resolvedHullId);
    let opticalTurrets: MainTurretState[];
    if (hullMeta?.main_turrets && hullMeta.main_turrets.length > 0) {
      opticalTurrets = hullMeta.main_turrets.map((spec, idx) => ({
        id: idx,
        label: spec.label,
        mount: spec.mount,
        barrels: spec.barrels,
        trained_side: "Center",
        traverse_pulses_left: 0,
        status: destroyedSet.has(spec.label) ? "Destroyed" : "Operational",
      }));
    } else {
      const spec = getHullPixelSpec(resolvedHullId, enemy.ship_class);
      opticalTurrets = spec.turretStations.map((st, idx) => {
        const lbl = idx < destroyedLabels.length ? destroyedLabels[idx] : `T${idx + 1}`;
        return {
          id: idx,
          label: lbl,
          mount: st.x < (spec.sternX + spec.bowX) / 2 ? "Aft" : "Fore",
          barrels: 2,
          trained_side: "Center",
          traverse_pulses_left: 0,
          status: idx < destroyedLabels.length ? "Destroyed" : "Operational",
        };
      });
    }
    const destroyedIndices = new Set<number>();
    opticalTurrets.forEach((t, idx) => {
      if (t.status === "Destroyed") destroyedIndices.add(idx);
    });

    drawShipSidePortrait(surface, {
      hullId: resolvedHullId,
      shipClass: enemy.ship_class,
      faction,
      fireStacks: enemy.visible_fire ? 1 : 0,
      fireZones,
      zoneAppearances,
      heavyDraft: Boolean(enemy.heavy_draft),
      destroyedTurretIndices: destroyedIndices,
      compact: false,
      bandHeight: 24,
    });
    drawShipTopDownPlan(surface, {
      hullId: resolvedHullId,
      shipClass: enemy.ship_class,
      yOffset: 24,
      turrets: opticalTurrets,
      torpMounts: [],
      fireStacks: enemy.visible_fire ? 1 : 0,
      fireZones,
      zoneAppearances,
    });
    surface.px(0, 24, GRID_W, 1, "#5C2626");
    for (let x = 8; x < GRID_W; x += 16) surface.px(x, 24, 2, 1, "#D97706");

    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(off, 0, 0, GRID_W * SCALE, GRID_H * SCALE);
  }, [enemy, resolvedHullId, destroyedLabels, catalog, faction]);

  const clsName = dict.shipClasses[enemy.ship_class] ?? enemy.ship_class;
  const hullName = enemy.hull_id ? (dict.hulls[enemy.hull_id] ?? clsName) : clsName;

  return (
    <div
      className="pixel-hull-card"
      style={{ borderColor: "var(--eu-alert)", background: "var(--eu-surface)", marginBottom: 10 }}
    >
      <div className="between" style={{ marginBottom: 4, gap: 4 }}>
        <span style={{ fontSize: 10.5, fontWeight: 700, color: "var(--eu-alert-ink)" }}>
          {dict.opticalReconTitle} · {hullName} #{enemy.id}
        </span>
        {onClose && (
          <button
            type="button"
            className="btn btn-sm"
            style={{ padding: "0 5px", fontSize: 10 }}
            onClick={onClose}
          >
            ×
          </button>
        )}
      </div>
      <canvas
        ref={canvasRef}
        width={GRID_W * SCALE}
        height={GRID_H * SCALE}
        className="pixel-hull-canvas"
      />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: 2, marginTop: 4 }}>
        {ZONE_ORDER_DISPLAY.map((zIdx) => {
          const zKey = ZONE_KEYS[zIdx];
          const app = zoneAppearances[zIdx] ?? "Intact";
          const bg =
            app === "Charred"
              ? "var(--eu-alert-lift)"
              : app === "Damaged"
                ? "var(--eu-accent-soft)"
                : "var(--eu-surface-2)";
          return (
            <div
              key={zKey}
              style={{
                fontSize: 8.5,
                lineHeight: 1.2,
                padding: "2px 1px",
                textAlign: "center",
                background: bg,
                color: app === "Intact" ? "var(--eu-ink)" : "var(--eu-warn-ink)",
                border: "1px solid var(--eu-alert)",
              }}
            >
              <div>{dict.hullZonesShort[zKey]}</div>
              <div>{dict.zoneAppearances[app]}</div>
            </div>
          );
        })}
      </div>
      <div className="row" style={{ gap: 4, marginTop: 4, flexWrap: "wrap" }}>
        {enemy.heavy_draft && (
          <span className="badge badge-crimson" style={{ fontSize: 9 }}>
            {dict.heavyDraftTag}
          </span>
        )}
        {fireZones.map((b, idx) =>
          b ? (
            <span key={idx} className="badge badge-brass" style={{ fontSize: 9 }}>
              {dict.fireZoneNames[idx]} {dict.zoneBurningTag}
            </span>
          ) : null,
        )}
        {destroyedLabels.length > 0 && (
          <span className="badge badge-crimson" style={{ fontSize: 9 }}>
            {dict.turretDestroyedTag} ×{destroyedLabels.length} ({destroyedLabels.join(",")})
          </span>
        )}
        {!enemy.heavy_draft && !fireZones.some(Boolean) && destroyedLabels.length === 0 && (
          <span style={{ fontSize: 9.5, color: "var(--eu-muted)" }}>{dict.opticalNoExtraSigns}</span>
        )}
      </div>
      <div style={{ fontSize: 9, color: "var(--eu-muted)", marginTop: 3 }}>{dict.opticalFowNotice}</div>
    </div>
  );
};
