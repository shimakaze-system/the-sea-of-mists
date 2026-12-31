import { describe, expect, it } from "vitest";
import type { CatalogData, EquipmentDef, HullDef, ShipBlueprintConfig } from "@som/protocol";
import { DICTS } from "../i18n";
import {
  checkEquipmentCompatibility,
  formatRefitValidationError,
  getAllowedPropulsionPackages,
  getAllowedSecondaryPackages,
  getAllowedTorpedoPackages,
  getCvAirWingCapacity,
  hasMainTurrets,
  isHeavySecondaryRedundant,
  isSubmergedOnlyTorpedoHull,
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
