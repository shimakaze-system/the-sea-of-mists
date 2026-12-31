import { describe, expect, it } from "vitest";
import type { CatalogData, EquipmentDef, HullDef, ShipBlueprintConfig } from "@som/protocol";
import { DICTS } from "../i18n";
import {
  buildShimakazeLockedBlueprint,
  canTriggerShimakazeInCampaign,
  checkEquipmentCompatibility,
  formatPropulsionPackageLabel,
  formatRefitValidationError,
  formatSecondaryPackageLabel,
  formatTorpedoPackageLabel,
  getAllowedPropulsionPackages,
  getAllowedSecondaryPackages,
  getAllowedTorpedoPackages,
  getCvAirWingCapacity,
  hasMainTurrets,
  isHeavySecondaryRedundant,
  isSubmergedOnlyTorpedoHull,
  matchShimakazeEasterEggName,
  sanitizeShipPatch,
  summarizeFleetComposition,
} from "./refitHelper";

function makeHull(overrides: Partial<HullDef>): HullDef {
  return {
    id: "test_hull",
    name: "Test Hull",
    nation: "IJN",
    ship_class: "BB",
    base_tp: 300,
    tonnage: 30000,
    max_speed_hex: 3,
    cruise_knots: 24,
    turn_interval_pulses: 2,
    rudder_lag_pulses: 2,
    structure: 100,
    buoyancy: 100,
    belt_armor_mm: 300,
    deck_armor_mm: 70,
    turret_armor_mm: 300,
    torpedo_defense: 0.25,
    stock_tds_level: 1,
    main_gun_id: "gun_410_ijn",
    fore_turrets: 2,
    aft_turrets: 2,
    barrels_per_turret: 2,
    secondary_gun_id: "gun_140_ijn",
    secondary_barrels: 12,
    torpedo_id: "",
    torpedo_tubes: 0,
    torpedo_salvos: 0,
    torpedo_mounts: [],
    aa_rating: 3,
    floatplanes: 1,
    carrier_recon_flights: 0,
    carrier_torpedo_flights: 0,
    carrier_fighter_flights: 0,
    smoke_charges: 0,
    default_flash_protection: false,
    size_spot_mod: 0,
    equipment_slots: 3,
    ...overrides,
  };
}

function makeShip(hullId: string, overrides: Partial<ShipBlueprintConfig> = {}): ShipBlueprintConfig {
  return {
    schema_version: 2,
    name: "Test Ship",
    hull_id: hullId,
    main_gun_override: null,
    secondary_package: "Stock",
    torpedo_package: "Stock",
    propulsion_package: "Stock",
    belt_delta_mm: 0,
    deck_delta_mm: 0,
    turret_delta_mm: 0,
    tds_level: 1,
    armor_scheme: "AllOrNothing",
    equipment_ids: [],
    flagship: false,
    ...overrides,
  };
}

const torpReloadEq: EquipmentDef = {
  id: "torp_reload",
  name: "Deck Torpedo Reload",
  tp_cost: 20,
  tonnage_cost: 40,
  allowed_classes: ["CA", "CL", "DD"],
  effect: "DeckTorpedoReload",
};

describe("refitHelper subsystem guardrails", () => {
  it("blocks HeavyOrOxygen and torp_reload on submerged-only torpedo hulls", () => {
    const nagato = makeHull({
      id: "bb_nagato",
      nation: "IJN",
      ship_class: "BB",
      torpedo_id: "torp_610_sub_ijn",
      torpedo_tubes: 4,
      torpedo_mounts: [
        { kind: "SubmergedPort", tubes: 2 },
        { kind: "SubmergedStarboard", tubes: 2 },
      ],
    });
    const hood = makeHull({
      id: "bc_hood",
      nation: "RN",
      ship_class: "BC",
      torpedo_id: "torp_533_sub_rn",
      torpedo_tubes: 4,
      torpedo_mounts: [
        { kind: "SubmergedPort", tubes: 2 },
        { kind: "SubmergedStarboard", tubes: 2 },
      ],
    });
    const ren = makeHull({
      id: "bc_renown",
      nation: "RN",
      ship_class: "BC",
      torpedo_tubes: 2,
      torpedo_mounts: [{ kind: "SubmergedPort", tubes: 1 }, { kind: "SubmergedStarboard", tubes: 1 }],
    });
    const kongo = makeHull({
      id: "bc_kongo",
      nation: "IJN",
      ship_class: "BC",
      torpedo_tubes: 4,
      torpedo_mounts: [{ kind: "SubmergedPort", tubes: 2 }, { kind: "SubmergedStarboard", tubes: 2 }],
    });

    for (const h of [nagato, hood, ren, kongo]) {
      expect(isSubmergedOnlyTorpedoHull(h)).toBe(true);
      expect(getAllowedTorpedoPackages(h)).toEqual(["Stock", "Removed"]);
      expect(getAllowedTorpedoPackages(h)).not.toContain("HeavyOrOxygen");
    }

    const submergedCa = makeHull({
      id: "ca_sub_test",
      nation: "RN",
      ship_class: "CA",
      torpedo_tubes: 2,
      torpedo_mounts: [{ kind: "SubmergedPort", tubes: 1 }, { kind: "SubmergedStarboard", tubes: 1 }],
    });
    expect(checkEquipmentCompatibility(torpReloadEq, submergedCa, makeShip("ca_sub_test"))).toEqual({
      allowed: false,
      reason: "torp_submerged",
    });
  });

  it("allows HeavyOrOxygen on deck-mount hulls and auto-clears torp_reload when removed", () => {
    const fubuki = makeHull({
      id: "dd_fubuki",
      nation: "IJN",
      ship_class: "DD",
      base_tp: 75,
      torpedo_tubes: 9,
      torpedo_mounts: [
        { kind: "Centerline", tubes: 3 },
        { kind: "Centerline", tubes: 3 },
        { kind: "Centerline", tubes: 3 },
      ],
      secondary_barrels: 0,
    });
    expect(isSubmergedOnlyTorpedoHull(fubuki)).toBe(false);
    expect(getAllowedTorpedoPackages(fubuki)).toEqual(["Stock", "HeavyOrOxygen", "Removed"]);

    const equipped = makeShip("dd_fubuki", { equipment_ids: ["torp_reload", "heavy_smoke"] });
    expect(checkEquipmentCompatibility(torpReloadEq, fubuki, equipped)).toEqual({ allowed: true });

    const updated = sanitizeShipPatch(equipped, { torpedo_package: "Removed" }, fubuki);
    expect(updated.equipment_ids).toEqual(["heavy_smoke"]);
    expect(checkEquipmentCompatibility(torpReloadEq, fubuki, updated)).toEqual({
      allowed: false,
      reason: "torp_removed",
    });
  });

  it("handles no-torpedo hulls, redundant heavy secondaries, DD propulsion/secondary limits, and turretless CVs", () => {
    const qe = makeHull({
      id: "bb_queen_elizabeth",
      nation: "RN",
      ship_class: "BB",
      secondary_gun_id: "gun_152_rn",
      secondary_barrels: 12,
      torpedo_tubes: 0,
      torpedo_mounts: [],
    });
    expect(isHeavySecondaryRedundant(qe)).toBe(true);
    expect(getAllowedSecondaryPackages(qe)).toEqual(["Stock", "DualPurposeAa", "CloseInAaBoost", "Removed"]);
    expect(getAllowedTorpedoPackages(qe)).toEqual(["Stock"]);

    const dd = makeHull({
      id: "dd_v_and_w",
      nation: "RN",
      ship_class: "DD",
      secondary_barrels: 0,
      torpedo_tubes: 6,
      torpedo_mounts: [{ kind: "Centerline", tubes: 3 }, { kind: "Centerline", tubes: 3 }],
    });
    expect(getAllowedSecondaryPackages(dd)).toEqual(["Stock", "CloseInAaBoost"]);
    expect(getAllowedPropulsionPackages(dd)).toEqual(["Stock", "HighPressureBoost"]);

    const cv = makeHull({
      id: "cv_shinano",
      nation: "IJN",
      ship_class: "CV",
      fore_turrets: 0,
      aft_turrets: 0,
      turret_armor_mm: 0,
      carrier_recon_flights: 2,
      carrier_fighter_flights: 3,
      carrier_torpedo_flights: 3,
    });
    expect(hasMainTurrets(cv)).toBe(false);
    expect(getCvAirWingCapacity(cv)).toBe(6);
  });
});

describe("summarizeFleetComposition", () => {
  it("computes real TP spent even when fleet validation fails over budget or lacks screen ship", () => {
    const bb = makeHull({ id: "bb_a", ship_class: "BB", base_tp: 500 });
    const ca = makeHull({ id: "ca_a", ship_class: "CA", base_tp: 250 });
    const catalog = { hulls: [bb, ca], guns: [], torpedoes: [], equipment: [], redlines: [], scenarios: [], presets: [], campaigns: [], campaign_stages: [] } as unknown as CatalogData;

    const ships = [makeShip("bb_a", { flagship: true }), makeShip("bb_a"), makeShip("ca_a")];
    const validations = [
      { ok: true, design: { total_tp: 510 } },
      { ok: true, design: { total_tp: 500 } },
      { ok: false, error: "InvalidShipName" },
    ] as never;

    const summary = summarizeFleetComposition(ships, validations, catalog, 1000);
    expect(summary.spentTp).toBe(1260);
    expect(summary.remainingTp).toBe(-260);
    expect(summary.hasScreenShip).toBe(false);
    expect(summary.maxCarriers).toBe(1);
    expect(summary.invalidShipCount).toBe(1);

    const summary1500 = summarizeFleetComposition(ships, validations, catalog, 1500);
    expect(summary1500.maxCarriers).toBe(2);
  });
});

describe("formatRefitValidationError", () => {
  it("formats structured RefitError variants cleanly in all 4 locales without raw Rust debug braces", () => {
    const samples = [
      { err: { FleetBudgetExceeded: { spent: 1085, budget: 1000 } }, raw: "FleetBudgetExceeded { spent: 1085, budget: 1000 }" },
      { err: "MissingScreenShip", raw: "MissingScreenShip" },
      { err: { TooManyCarriers: { count: 2, max: 1 } }, raw: "TooManyCarriers { count: 2, max: 1 }" },
      { err: { InvalidSubsystemForHull: { ship: "IJN Nagato", subsystem: "torpedo_heavy_on_submerged" } }, raw: 'InvalidSubsystemForHull { ship: "IJN Nagato", subsystem: "torpedo_heavy_on_submerged" }' },
      { err: { DisplacementExceeded: { ship: "HMS Warspite", displacement_tons: 42000, max_tonnage: 39000 } }, raw: "DisplacementExceeded { ... }" },
      { err: { EquipmentDisallowedForClass: { ship: "HMS Vampire", equipment_id: "torp_reload", class: "DD" } }, raw: "EquipmentDisallowedForClass { ... }" },
      { err: { ArmorOutOfRange: { ship: "HMS Hood", part: "belt", value_mm: 500, min_mm: 200, max_mm: 400 } }, raw: "ArmorOutOfRange { ... }" },
    ];

    for (const [locale, dict] of Object.entries(DICTS)) {
      for (const s of samples) {
        const msg = formatRefitValidationError(dict, s.err, s.raw);
        expect(msg.length, `${locale} ${s.raw}`).toBeGreaterThan(0);
        expect(msg, `${locale} leaked braces for ${s.raw}`).not.toMatch(/[{}]/);
      }
      const budgetMsg = formatRefitValidationError(dict, samples[0].err);
      expect(budgetMsg).toContain("1085");
      expect(budgetMsg).toContain("1000");
    }
  });
});

describe("Shimakaze easter egg helpers", () => {
  it("matches only pure i18n Shimakaze names", () => {
    expect(matchShimakazeEasterEggName("島風")).toBe("島風");
    expect(matchShimakazeEasterEggName("岛风")).toBe("岛风");
    expect(matchShimakazeEasterEggName("しまかぜ")).toBe("しまかぜ");
    expect(matchShimakazeEasterEggName("シマカゼ")).toBe("シマカゼ");
    expect(matchShimakazeEasterEggName("  shimakaze  ")).toBe("Shimakaze");
    expect(matchShimakazeEasterEggName("SHIMAKAZE")).toBe("Shimakaze");
    expect(matchShimakazeEasterEggName("IJN Shimakaze")).toBeNull();
    expect(matchShimakazeEasterEggName("島風號")).toBeNull();
    expect(matchShimakazeEasterEggName("吹雪")).toBeNull();
  });

  it("builds locked Shimakaze blueprint and enforces campaign rules", () => {
    const shimaHull = makeHull({
      id: "dd_shimakaze",
      ship_class: "DD",
      nation: "IJN",
      hidden: true,
      locked_refit: true,
      unique_per_fleet: true,
      default_equipment_ids: ["shimakaze_boilers", "shimakaze_radar", "shimakaze_torp_director"],
      equipment_slots: 3,
      stock_tds_level: 0,
    });
    const catalog = { hulls: [shimaHull] } as unknown as CatalogData;
    const prev = makeShip("dd_fubuki", { flagship: true });
    const built = buildShimakazeLockedBlueprint("島風", catalog, prev);
    expect(built?.hull_id).toBe("dd_shimakaze");
    expect(built?.name).toBe("島風");
    expect(built?.flagship).toBe(true);
    expect(built?.equipment_ids).toEqual([
      "shimakaze_boilers",
      "shimakaze_radar",
      "shimakaze_torp_director",
    ]);

    const openStage = {
      rules: {
        allow_change_initial_hull: true,
        allowed_new_hulls: [],
        allowed_new_classes: ["DD"],
        allowed_new_nations: ["IJN"],
        allowed_equipment: null,
        new_ship_allowed_equipment: null,
        new_ship_max_equipment_slots: null,
      },
      initial_blue_fleet: [],
    } as never;
    expect(canTriggerShimakazeInCampaign(prev, openStage, [prev])).toBe(true);
    expect(canTriggerShimakazeInCampaign(prev, openStage, [built!])).toBe(false);

    const restrictedEqStage = {
      rules: {
        allow_change_initial_hull: true,
        allowed_new_hulls: [],
        allowed_new_classes: ["DD"],
        allowed_new_nations: ["IJN"],
        allowed_equipment: ["heavy_smoke"],
        new_ship_allowed_equipment: null,
        new_ship_max_equipment_slots: null,
      },
      initial_blue_fleet: [],
    } as never;
    expect(canTriggerShimakazeInCampaign(prev, restrictedEqStage, [prev])).toBe(false);

    const cappedSlotStage = {
      rules: {
        allow_change_initial_hull: true,
        allowed_new_hulls: [],
        allowed_new_classes: ["DD"],
        allowed_new_nations: ["IJN"],
        allowed_equipment: null,
        new_ship_allowed_equipment: null,
        new_ship_max_equipment_slots: 2,
      },
      initial_blue_fleet: [],
    } as never;
    expect(canTriggerShimakazeInCampaign(prev, cappedSlotStage, [prev])).toBe(false);
  });

  it("formats LockedHullModified and DuplicateUniqueHull cleanly in all 4 locales", () => {
    for (const [locale, dict] of Object.entries(DICTS)) {
      const m1 = formatRefitValidationError(dict, {
        LockedHullModified: { ship: "島風", hull_id: "dd_shimakaze" },
      });
      const m2 = formatRefitValidationError(dict, {
        DuplicateUniqueHull: { hull_id: "dd_shimakaze", count: 2 },
      });
      expect(m1, locale).not.toMatch(/[{}]/);
      expect(m2, locale).not.toMatch(/[{}]/);
      expect(m2, locale).toContain("2 / 1");
    }
  });

  it("displays historical equipment names instead of stock labels for Shimakaze across all 4 locales", () => {
    const shimaHull = makeHull({
      id: "dd_shimakaze",
      ship_class: "DD",
      nation: "IJN",
      locked_refit: true,
      torpedo_tubes: 15,
    });
    const fubukiHull = makeHull({
      id: "dd_fubuki",
      ship_class: "DD",
      nation: "IJN",
      torpedo_tubes: 9,
      secondary_barrels: 0,
    });

    expect(getAllowedSecondaryPackages(shimaHull)).toEqual(["Stock"]);
    expect(getAllowedPropulsionPackages(shimaHull)).toEqual(["Stock"]);
    expect(getAllowedTorpedoPackages(shimaHull)).toEqual(["Stock"]);

    const forbiddenStock = ["原廠配置", "原厂配置", "原廠輪機", "原厂轮机", "Stock Fit", "Stock Machinery", "標準装備", "標準機関"];
    for (const [locale, dict] of Object.entries(DICTS)) {
      const sec = formatSecondaryPackageLabel(shimaHull, "Stock", dict);
      const prop = formatPropulsionPackageLabel(shimaHull, "Stock", dict);
      const torp = formatTorpedoPackageLabel(shimaHull, "Stock", dict);
      expect(sec, `${locale} sec`).toBe(dict.shimakazeSecondaryFit);
      expect(prop, `${locale} prop`).toBe(dict.shimakazePropulsionFit);
      expect(torp, `${locale} torp`).toBe(dict.shimakazeTorpedoFit);
      for (const bad of forbiddenStock) {
        expect(sec, `${locale} sec`).not.toBe(bad);
        expect(prop, `${locale} prop`).not.toBe(bad);
        expect(torp, `${locale} torp`).not.toBe(bad);
      }

      expect(formatSecondaryPackageLabel(fubukiHull, "Stock", dict)).toBe(dict.secondaryPackages.Stock);
      expect(formatPropulsionPackageLabel(fubukiHull, "Stock", dict)).toBe(dict.propulsionPackages.Stock);
      expect(formatTorpedoPackageLabel(fubukiHull, "Stock", dict)).toBe(dict.torpedoPackages.Stock);
    }
  });
});

