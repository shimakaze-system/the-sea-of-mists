import type {
  ArmorScheme,
  CampaignStageDef,
  CatalogData,
  EquipmentDef,
  GunDef,
  HullDef,
  PropulsionPackage,
  SecondaryPackage,
  ShipBlueprintConfig,
  ShipClass,
  TorpedoMountSpec,
  TorpedoPackage,
} from "@som/protocol";
import { BLUEPRINT_SCHEMA_VERSION } from "@som/protocol";
import type { LangCode, TranslationDict } from "../i18n/types";
import type { ValidateShipResult } from "../wasm/engine";

export function isCapitalOrCv(cls: ShipClass): boolean {
  return cls === "BB" || cls === "BC" || cls === "CV";
}

export function hasMainTurrets(hull: HullDef): boolean {
  return hull.fore_turrets + hull.aft_turrets > 0;
}

export function isSubmergedMount(mount: TorpedoMountSpec): boolean {
  return mount.kind === "SubmergedPort" || mount.kind === "SubmergedStarboard";
}

export function isSubmergedOnlyTorpedoHull(hull: HullDef): boolean {
  if (hull.torpedo_tubes <= 0) return false;
  const mounts = hull.torpedo_mounts ?? [];
  return mounts.length > 0 && mounts.every(isSubmergedMount);
}

export function nationHeavySecondary(nation?: string): string {
  switch (nation) {
    case "RN":
      return "gun_152_rn";
    case "IJN":
      return "gun_140_ijn";
    case "USN":
      return "gun_152_usn";
    case "KM":
      return "gun_150_km";
    case "MN":
      return "gun_155_mn";
    default:
      return "gun_152_rn";
  }
}

export function isHeavySecondaryRedundant(hull: HullDef): boolean {
  return (
    hull.secondary_gun_id === nationHeavySecondary(hull.nation) &&
    hull.secondary_barrels >= 8
  );
}

export function getAllowedSecondaryPackages(hull: HullDef): SecondaryPackage[] {
  if (hull.locked_refit) return ["Stock"];
  const out: SecondaryPackage[] = ["Stock"];
  if (
    (hull.ship_class === "BB" || hull.ship_class === "BC" || hull.ship_class === "CA") &&
    !isHeavySecondaryRedundant(hull)
  ) {
    out.push("HeavyAntiSurface");
  }
  if (hull.ship_class !== "DD" && hull.ship_class !== "Merchant") {
    out.push("DualPurposeAa");
  }
  if (hull.ship_class !== "Merchant") {
    out.push("CloseInAaBoost");
  }
  if (hull.secondary_barrels > 0) {
    out.push("Removed");
  }
  return out;
}

export function getAllowedTorpedoPackages(hull: HullDef): TorpedoPackage[] {
  if (hull.locked_refit || hull.torpedo_tubes <= 0) return ["Stock"];
  const out: TorpedoPackage[] = ["Stock"];
  if (!isSubmergedOnlyTorpedoHull(hull)) {
    out.push("HeavyOrOxygen");
  }
  out.push("Removed");
  return out;
}

export function getAllowedPropulsionPackages(hull: HullDef): PropulsionPackage[] {
  if (hull.locked_refit) return ["Stock"];
  const out: PropulsionPackage[] = ["Stock"];
  if (hull.ship_class !== "Merchant") {
    out.push("HighPressureBoost");
  }
  if (hull.ship_class !== "DD" && hull.ship_class !== "Merchant") {
    out.push("CompartmentalizedRedundancy");
  }
  return out;
}

export function formatSecondaryPackageLabel(
  hull: HullDef,
  pkg: SecondaryPackage,
  dict: TranslationDict,
): string {
  if (hull.id === "dd_shimakaze" && pkg === "Stock") {
    return dict.shimakazeSecondaryFit;
  }
  return dict.secondaryPackages[pkg];
}

export function formatPropulsionPackageLabel(
  hull: HullDef,
  pkg: PropulsionPackage,
  dict: TranslationDict,
): string {
  if (hull.id === "dd_shimakaze" && pkg === "Stock") {
    return dict.shimakazePropulsionFit;
  }
  return dict.propulsionPackages[pkg];
}

export function formatTorpedoPackageLabel(
  hull: HullDef,
  pkg: TorpedoPackage,
  dict: TranslationDict,
): string {
  if (hull.id === "dd_shimakaze" && pkg === "Stock") {
    return dict.shimakazeTorpedoFit;
  }
  if (pkg === "HeavyOrOxygen" && hull.nation === "IJN") {
    return dict.torpedoPackages.HeavyOxygenIjn;
  }
  return dict.torpedoPackages[pkg];
}

export function getCvAirWingCapacity(hull: HullDef): number {
  return Math.min(
    6,
    hull.carrier_recon_flights +
      hull.carrier_fighter_flights +
      hull.carrier_torpedo_flights,
  );
}

export function checkEquipmentCompatibility(
  eq: EquipmentDef,
  hull: HullDef,
  ship: ShipBlueprintConfig,
): { allowed: boolean; reason?: "class" | "torp_removed" | "torp_submerged" } {
  if (!eq.allowed_classes.includes(hull.ship_class)) {
    return { allowed: false, reason: "class" };
  }
  if (eq.effect === "DeckTorpedoReload" || eq.id === "torp_reload") {
    if (hull.torpedo_tubes <= 0 || (ship.torpedo_package ?? "Stock") === "Removed") {
      return { allowed: false, reason: "torp_removed" };
    }
    const mounts = hull.torpedo_mounts ?? [];
    if (mounts.length === 0 || mounts.every(isSubmergedMount)) {
      return { allowed: false, reason: "torp_submerged" };
    }
  }
  return { allowed: true };
}

export function sanitizeShipPatch(
  ship: ShipBlueprintConfig,
  patch: Partial<ShipBlueprintConfig>,
  hull: HullDef,
): ShipBlueprintConfig {
  const next: ShipBlueprintConfig = { ...ship, ...patch };
  const torpRemoved =
    hull.torpedo_tubes <= 0 || (next.torpedo_package ?? "Stock") === "Removed";
  const mounts = hull.torpedo_mounts ?? [];
  const torpSubmergedOnly = mounts.length === 0 || mounts.every(isSubmergedMount);
  if ((torpRemoved || torpSubmergedOnly) && next.equipment_ids.includes("torp_reload")) {
    next.equipment_ids = next.equipment_ids.filter((id) => id !== "torp_reload");
  }
  return next;
}

/** Strict pure-name i18n matcher for hidden Type C destroyer IJN Shimakaze. */
export function matchShimakazeEasterEggName(rawName: string): string | null {
  const trimmed = rawName.trim();
  if (
    trimmed === "島風" ||
    trimmed === "岛风" ||
    trimmed === "しまかぜ" ||
    trimmed === "シマカゼ"
  ) {
    return trimmed;
  }
  if (/^shimakaze$/i.test(trimmed)) {
    return "Shimakaze";
  }
  return null;
}

export function buildShimakazeLockedBlueprint(
  matchedName: string,
  catalog: CatalogData,
  prevShip: ShipBlueprintConfig,
): ShipBlueprintConfig | null {
  const hull = catalog.hulls.find((h) => h.id === "dd_shimakaze");
  if (!hull) return null;
  return {
    schema_version: BLUEPRINT_SCHEMA_VERSION,
    name: matchedName,
    hull_id: hull.id,
    main_gun_override: null,
    secondary_package: "Stock",
    torpedo_package: "Stock",
    propulsion_package: "Stock",
    cv_air_wing: null,
    belt_delta_mm: 0,
    deck_delta_mm: 0,
    turret_delta_mm: 0,
    tds_level: hull.stock_tds_level ?? 0,
    armor_scheme: "AllOrNothing",
    equipment_ids: [...(hull.default_equipment_ids ?? [
      "shimakaze_boilers",
      "shimakaze_radar",
      "shimakaze_torp_director",
    ])],
    flagship: prevShip.flagship,
    ...(prevShip.campaign_slot_id !== undefined
      ? { campaign_slot_id: prevShip.campaign_slot_id }
      : {}),
  };
}

export function canTriggerShimakazeInCampaign(
  ship: ShipBlueprintConfig,
  stage: CampaignStageDef,
  ships: ShipBlueprintConfig[],
): boolean {
  if (ships.some((s) => s.hull_id === "dd_shimakaze")) return false;
  const rules = stage.rules;
  const isInitial = Boolean(ship.campaign_slot_id);
  if (isInitial) {
    if (!rules.allow_change_initial_hull) return false;
    const slot = stage.initial_blue_fleet.find((sl) => sl.slot_id === ship.campaign_slot_id);
    if (slot?.locked_fitting) return false;
  }
  if (rules.allowed_new_hulls.length > 0 && !rules.allowed_new_hulls.includes("dd_shimakaze")) {
    return false;
  }
  if (rules.allowed_new_classes.length > 0 && !rules.allowed_new_classes.includes("DD")) {
    return false;
  }
  if (
    rules.allowed_new_nations.length > 0 &&
    !rules.allowed_new_nations.some((n) => n.toUpperCase() === "IJN")
  ) {
    return false;
  }
  if (rules.allowed_equipment !== null) return false;
  if (!isInitial) {
    if (rules.new_ship_allowed_equipment !== null) return false;
    if (
      rules.new_ship_max_equipment_slots !== null &&
      rules.new_ship_max_equipment_slots < 3
    ) {
      return false;
    }
  }
  return true;
}

export interface CostWeightDelta {
  rawTp: number;
  tons: number;
}

export function estimateSecondaryPackageDelta(
  hull: HullDef,
  pkg: SecondaryPackage,
): CostWeightDelta {
  switch (pkg) {
    case "Stock":
      return { rawTp: 0, tons: 0 };
    case "HeavyAntiSurface": {
      const addedBarrels = Math.max(0, 8 - hull.secondary_barrels);
      return { rawTp: 18, tons: Math.min(900, 280 + addedBarrels * 42) };
    }
    case "DualPurposeAa":
      return { rawTp: 18, tons: 210 };
    case "CloseInAaBoost":
      return { rawTp: 12, tons: isCapitalOrCv(hull.ship_class) ? 130 : 55 };
    case "Removed":
      return {
        rawTp: isCapitalOrCv(hull.ship_class) ? -28 : -18,
        tons: -(hull.secondary_barrels * 30),
      };
  }
}

export function estimateTorpedoPackageDelta(
  hull: HullDef,
  pkg: TorpedoPackage,
): CostWeightDelta {
  switch (pkg) {
    case "Stock":
      return { rawTp: 0, tons: 0 };
    case "HeavyOrOxygen":
      if (hull.nation === "IJN") {
        return { rawTp: 22, tons: 55 + hull.torpedo_tubes * 8 };
      }
      return { rawTp: 15, tons: 40 + hull.torpedo_tubes * 6 };
    case "Removed": {
      const refundRaw = Math.min(32, Math.max(10, hull.torpedo_tubes * 3));
      return { rawTp: -refundRaw, tons: -(hull.torpedo_tubes * 22) };
    }
  }
}

export function estimatePropulsionPackageDelta(
  hull: HullDef,
  pkg: PropulsionPackage,
): CostWeightDelta {
  switch (pkg) {
    case "Stock":
      return { rawTp: 0, tons: 0 };
    case "HighPressureBoost":
      return {
        rawTp: isCapitalOrCv(hull.ship_class) ? 25 : 15,
        tons: Math.max(55, Math.round(hull.tonnage * 0.025)),
      };
    case "CompartmentalizedRedundancy":
      return {
        rawTp: 18,
        tons: Math.max(120, Math.round(hull.tonnage * 0.028)),
      };
  }
}

export function estimateArmorSchemeDelta(
  hull: HullDef,
  scheme: ArmorScheme,
): CostWeightDelta {
  if (scheme === "AllOrNothing") return { rawTp: 0, tons: 0 };
  return {
    rawTp: Math.max(5, Math.round(hull.base_tp * 0.03)),
    tons: Math.round(Math.max(35, hull.tonnage * 0.022)),
  };
}

export function estimateMainGunDelta(
  hull: HullDef,
  stockGun: GunDef | undefined,
  targetGun: GunDef,
): CostWeightDelta {
  if (!stockGun || targetGun.id === stockGun.id) return { rawTp: 0, tons: 0 };
  const sizeScale = Math.max(0.25, hull.tonnage / 10000);
  const calDiff = targetGun.caliber_mm - stockGun.caliber_mm;
  const tons = Math.round(calDiff * 8.5 * Math.max(0.45, sizeScale));
  const rawTp =
    calDiff > 0
      ? Math.ceil(calDiff * 0.7)
      : calDiff < 0
        ? -Math.floor(-calDiff * 0.65)
        : 0;
  return { rawTp, tons };
}

export function formatSignedDeltaTag(
  rawTp: number,
  tons: number,
  tpUnit: string,
): string {
  if (rawTp === 0 && tons === 0) return `0 ${tpUnit}`;
  const tpPart =
    rawTp > 0
      ? `+${rawTp} ${tpUnit}`
      : rawTp < 0
        ? `${rawTp} ${tpUnit}*`
        : `0 ${tpUnit}`;
  if (tons === 0) return tpPart;
  const tonPart = tons > 0 ? `+${tons}t` : `${tons}t`;
  return `${tpPart} / ${tonPart}`;
}

export interface FleetCompositionSummary {
  spentTp: number;
  remainingTp: number;
  shipCount: number;
  hasScreenShip: boolean;
  cvCount: number;
  maxCarriers: number;
  flagshipCount: number;
  invalidShipCount: number;
}

export function summarizeFleetComposition(
  ships: ShipBlueprintConfig[],
  shipValidations: ValidateShipResult[],
  catalog: CatalogData,
  tpBudget: number,
): FleetCompositionSummary {
  let spentTp = 0;
  let hasScreenShip = false;
  let cvCount = 0;
  let flagshipCount = 0;
  let invalidShipCount = 0;

  for (let i = 0; i < ships.length; i++) {
    const ship = ships[i];
    const v = shipValidations[i];
    const hull = catalog.hulls.find((h) => h.id === ship.hull_id);
    if (v?.ok && v.design) {
      spentTp += v.design.total_tp;
    } else {
      invalidShipCount += 1;
      spentTp += hull?.base_tp ?? 0;
    }
    if (hull?.ship_class === "DD" || hull?.ship_class === "CL") {
      hasScreenShip = true;
    }
    if (hull?.ship_class === "CV") {
      cvCount += 1;
    }
    if (ship.flagship) {
      flagshipCount += 1;
    }
  }

  return {
    spentTp,
    remainingTp: tpBudget - spentTp,
    shipCount: ships.length,
    hasScreenShip,
    cvCount,
    maxCarriers: tpBudget >= 1500 ? 2 : 1,
    flagshipCount,
    invalidShipCount,
  };
}

function detectLocaleKey(dict: TranslationDict): LangCode {
  if (dict.errors.MissingScreenShip?.includes("屏衛")) return "zh-TW";
  if (dict.errors.MissingScreenShip?.includes("屏卫")) return "zh-CN";
  if (dict.errors.MissingScreenShip?.includes("直衛")) return "ja";
  if (dict.fleetValidBadge === "合法") return "zh-TW";
  if (dict.fleetValidBadge === "有効") return "ja";
  return "en";
}

function partLabel(dict: TranslationDict, part: string): string {
  switch (part) {
    case "belt":
      return dict.beltArmorLabel;
    case "deck":
      return dict.deckArmorLabel;
    case "turret":
      return dict.turretArmorLabel;
    default:
      return part;
  }
}

function subsystemLabel(dict: TranslationDict, subsystem: string): string {
  if (subsystem in dict.errors) return dict.errors[subsystem];
  switch (subsystem) {
    case "main_gun":
      return dict.mainGunLabel;
    case "secondary_heavy":
    case "secondary_heavy_redundant":
      return dict.secondaryPackages.HeavyAntiSurface;
    case "secondary_dp":
      return dict.secondaryPackages.DualPurposeAa;
    case "secondary_aa_boost":
      return dict.secondaryPackages.CloseInAaBoost;
    case "secondary_removed":
      return dict.secondaryPackages.Removed;
    case "torpedo_heavy":
      return dict.torpedoPackages.HeavyOrOxygen;
    case "torpedo_heavy_on_submerged":
      return dict.errors.torpedo_heavy_on_submerged;
    case "torpedo_removed":
      return dict.torpedoPackages.Removed;
    case "propulsion_boost":
      return dict.propulsionPackages.HighPressureBoost;
    case "propulsion_redundancy":
      return dict.propulsionPackages.CompartmentalizedRedundancy;
    case "cv_air_wing":
      return dict.cvAirWingLabel;
    case "merchant_hull":
      return dict.errors.merchant_hull;
    default:
      return subsystem;
  }
}

function formatFromObject(
  dict: TranslationDict,
  key: string,
  payload: Record<string, unknown>,
  catalog?: CatalogData,
): string {
  const base = dict.errors[key] ?? dict.errors.invalid_fleet ?? key;
  const ship = typeof payload.ship === "string" ? payload.ship : "";
  const shipPrefix = ship ? `${ship}: ` : "";
  const locale = detectLocaleKey(dict);
  const eqName = (id: unknown) => {
    if (typeof id !== "string") return "";
    return (
      dict.equipment[id] ??
      catalog?.equipment.find((e) => e.id === id)?.name ??
      id
    );
  };
  const gunName = (id: unknown) => {
    if (typeof id !== "string") return "";
    return (
      dict.guns[id] ??
      catalog?.guns.find((g) => g.id === id)?.name ??
      id
    );
  };
  const className = (cls: unknown) => {
    if (typeof cls !== "string") return "";
    return dict.shipClasses[cls] ?? cls;
  };

  switch (key) {
    case "FleetBudgetExceeded": {
      const spent = Number(payload.spent ?? 0);
      const budget = Number(payload.budget ?? 0);
      const over = Math.max(0, spent - budget);
      if (locale === "zh-TW") return `${base}（${spent} / ${budget} TP，超支 ${over} TP）`;
      if (locale === "zh-CN") return `${base}（${spent} / ${budget} TP，超支 ${over} TP）`;
      if (locale === "ja") return `${base}（${spent} / ${budget} TP、${over} TP 超過）`;
      return `${base} (${spent} / ${budget} TP, +${over} TP over)`;
    }
    case "FleetSizeOutOfRange": {
      const count = Number(payload.count ?? 0);
      const min = Number(payload.min ?? 1);
      const max = Number(payload.max ?? 10);
      return `${base} (${count} / ${min}–${max})`;
    }
    case "TooManyCarriers": {
      const count = Number(payload.count ?? 0);
      const max = Number(payload.max ?? 1);
      return `${base} (${count} / ${max})`;
    }
    case "TooManyFlagships": {
      const count = Number(payload.count ?? 0);
      return `${base} (${count} / 1)`;
    }
    case "DisplacementExceeded": {
      const tons = Number(payload.displacement_tons ?? 0).toLocaleString();
      const max = Number(payload.max_tonnage ?? 0).toLocaleString();
      return `${shipPrefix}${base} (${tons}t / ${max}t)`;
    }
    case "ArmorOutOfRange": {
      const part = partLabel(dict, String(payload.part ?? ""));
      const val = Number(payload.value_mm ?? 0);
      const min = Number(payload.min_mm ?? 0);
      const max = Number(payload.max_mm ?? 0);
      return `${shipPrefix}${base} — ${part}: ${val}mm (${min}–${max}mm)`;
    }
    case "InvalidArmorDelta": {
      const part = partLabel(dict, String(payload.part ?? ""));
      return `${shipPrefix}${base} (${part})`;
    }
    case "CaliberOutOfRange": {
      const cal = Number(payload.caliber_mm ?? 0);
      const min = Number(payload.min_mm ?? 0);
      const max = Number(payload.max_mm ?? 0);
      const cls = className(payload.class);
      return `${shipPrefix}${base} — ${cls} ${cal}mm (${min}–${max}mm)`;
    }
    case "TdsOutOfRange": {
      const lv = Number(payload.level ?? 0);
      const max = Number(payload.max_level ?? 0);
      return `${shipPrefix}${base} (Lv.${lv} / Lv.${max})`;
    }
    case "InvalidSubsystemForHull": {
      const sub = subsystemLabel(dict, String(payload.subsystem ?? ""));
      return `${shipPrefix}${sub}`;
    }
    case "InvalidCarrierAirWing": {
      const req = Number(payload.requested ?? 0);
      const cap = Number(payload.capacity ?? 0);
      return `${shipPrefix}${base} (${req} / ${cap})`;
    }
    case "IncompatibleWeaponNation": {
      const hullNation = String(payload.hull_nation ?? "");
      const weapNation = String(payload.weapon_nation ?? "");
      const weap = gunName(payload.weapon_id);
      return `${shipPrefix}${base} (${hullNation} vs ${weap} [${weapNation}])`;
    }
    case "TooManyEquipmentSlots": {
      const count = Number(payload.count ?? 0);
      const max = Number(payload.max ?? 0);
      return `${shipPrefix}${base} (${count} / ${max})`;
    }
    case "DuplicateEquipment": {
      return `${shipPrefix}${base}: ${eqName(payload.equipment_id)}`;
    }
    case "ConflictingEquipmentGroup": {
      const first = eqName(payload.first);
      const second = eqName(payload.second);
      return `${shipPrefix}${base}: ${first} × ${second}`;
    }
    case "EquipmentDisallowedForClass": {
      const eq = eqName(payload.equipment_id);
      const cls = className(payload.class);
      return `${shipPrefix}${base}: ${eq} (${cls})`;
    }
    case "UnsupportedSchemaVersion": {
      const found = Number(payload.found ?? 0);
      const exp = Number(payload.expected ?? 2);
      return `${shipPrefix}${base} (v${found} ≠ v${exp})`;
    }
    case "InvalidShipName": {
      return ship ? `${ship}: ${base}` : base;
    }
    case "LockedHullModified": {
      return shipPrefix ? `${shipPrefix}${base}` : base;
    }
    case "DuplicateUniqueHull": {
      const count = Number(payload.count ?? 2);
      return `${base} (${count} / 1)`;
    }
    default:
      return shipPrefix ? `${shipPrefix}${base}` : base;
  }
}

export function formatRefitValidationError(
  dict: TranslationDict,
  errObj: unknown,
  rawMsg?: string,
  catalog?: CatalogData,
): string {
  // 1. Structured serde enum string variant (e.g. "MissingScreenShip")
  if (typeof errObj === "string" && errObj in dict.errors) {
    return dict.errors[errObj];
  }

  // 2. Structured serde enum object variant (e.g. { FleetBudgetExceeded: { spent: 1085, budget: 1000 } })
  if (errObj && typeof errObj === "object" && !Array.isArray(errObj)) {
    const entries = Object.entries(errObj as Record<string, unknown>);
    if (entries.length === 1) {
      const [key, val] = entries[0];
      if (val && typeof val === "object" && !Array.isArray(val)) {
        return formatFromObject(dict, key, val as Record<string, unknown>, catalog);
      }
      if (typeof val === "string") {
        const base = dict.errors[key] ?? dict.errors.invalid_fleet ?? key;
        if (key === "UnknownHull") {
          return `${base}: ${dict.hulls[val] ?? val}`;
        }
        if (key === "UnknownGun") {
          return `${base}: ${dict.guns[val] ?? val}`;
        }
        if (key === "UnknownEquipment") {
          return `${base}: ${dict.equipment[val] ?? val}`;
        }
        return `${base}: ${val}`;
      }
      if (key in dict.errors) {
        return dict.errors[key];
      }
    }
  }

  // 3. Fallback: match raw Rust debug string cleanly without exposing `{ ... }`
  const msg = rawMsg ?? (typeof errObj === "string" ? errObj : "");
  if (!msg) return dict.errors.invalid_fleet;
  if (msg in dict.errors) return dict.errors[msg];

  // Prioritize specific nested subsystem tags if present in raw debug text
  for (const specific of ["torpedo_heavy_on_submerged", "merchant_hull"] as const) {
    if (msg.includes(specific) && specific in dict.errors) {
      return dict.errors[specific];
    }
  }

  // Extract variant name before `{` or `(` if present
  const headMatch = msg.match(/^([A-Za-z_][A-Za-z0-9_]*)\b/);
  if (headMatch) {
    const variant = headMatch[1];
    if (variant in dict.errors) {
      return dict.errors[variant];
    }
  }
  for (const [k, v] of Object.entries(dict.errors)) {
    if (msg.includes(k)) {
      return v;
    }
  }
  return msg.replace(/\s*\{[^}]*\}\s*/g, "").trim() || dict.errors.invalid_fleet;
}
