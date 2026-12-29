import { beforeEach, describe, expect, it } from "vitest";
import { BLUEPRINT_SCHEMA_VERSION, type CampaignStageDef, type HullDef } from "@som/protocol";
import {
  checkCampaignEquipmentPermission,
  getAllowedHullsForNewCampaignShip,
  getNextCampaignStage,
  isCampaignStageUnlocked,
  loadCampaignProgress,
  loadCampaignStageFleet,
  markCampaignStageCompleted,
  resetCampaignProgress,
  resetCampaignStageFleet,
  saveCampaignStageFleet,
} from "./campaign";

function makeMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.has(key) ? data.get(key)! : null;
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, String(value));
    },
  };
}

function makeStage(overrides?: Partial<CampaignStageDef>): CampaignStageDef {
  return {
    id: "stage_1",
    campaign_id: "series_a",
    order: 1,
    prerequisite_stage_ids: [],
    name: "Stage 1",
    briefing: "Test briefing",
    scenario_id: "campaign_verify_01",
    blue_tp_budget: 520,
    red_tp_budget: 450,
    seed: 123,
    rules: {
      require_screen_ship: true,
      allow_add_ships: true,
      max_added_ships: 1,
      allow_remove_ships: false,
      allow_change_initial_hull: false,
      allowed_new_hulls: [],
      allowed_new_classes: ["DD", "CL"],
      allowed_new_nations: [],
      allowed_equipment: null,
      forbidden_equipment: ["radar_fc"],
      new_ship_allowed_equipment: ["heavy_smoke", "star_shells"],
      new_ship_forbidden_equipment: [],
      new_ship_max_equipment_slots: 1,
      forbidden_secondary_packages: [],
      forbidden_torpedo_packages: ["HeavyOrOxygen"],
      forbidden_propulsion_packages: [],
      allow_main_gun_swap: true,
      allow_armor_refit: true,
    },
    initial_blue_fleet: [
      {
        slot_id: "slot_kent",
        removable: null,
        locked_fitting: false,
        blueprint: {
          schema_version: BLUEPRINT_SCHEMA_VERSION,
          name: "HMS Kent",
          hull_id: "ca_county",
          main_gun_override: null,
          belt_delta_mm: 0,
          deck_delta_mm: 0,
          equipment_ids: ["enhanced_fc"],
          flagship: true,
          campaign_slot_id: "slot_kent",
        },
      },
      {
        slot_id: "slot_vampire",
        removable: null,
        locked_fitting: false,
        blueprint: {
          schema_version: BLUEPRINT_SCHEMA_VERSION,
          name: "HMS Vampire",
          hull_id: "dd_v_and_w",
          main_gun_override: null,
          belt_delta_mm: 0,
          deck_delta_mm: 0,
          equipment_ids: ["heavy_smoke"],
          flagship: false,
          campaign_slot_id: "slot_vampire",
        },
      },
    ],
    red_fleet: [],
    ...overrides,
  };
}

describe("campaign local progression and restriction helpers", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: makeMemoryStorage(),
      configurable: true,
      writable: true,
    });
  });

  it("tracks multi-stage unlock chains strictly in localStorage", () => {
    const s1 = makeStage({ id: "s1", order: 1, prerequisite_stage_ids: [] });
    const s2 = makeStage({ id: "s2", order: 2, prerequisite_stage_ids: ["s1"] });
    const s3 = makeStage({ id: "s3", order: 3, prerequisite_stage_ids: ["s2"] });
    const all = [s1, s2, s3];

    let progress = loadCampaignProgress();
    expect(isCampaignStageUnlocked(s1, progress)).toBe(true);
    expect(isCampaignStageUnlocked(s2, progress)).toBe(false);
    expect(isCampaignStageUnlocked(s3, progress)).toBe(false);
    expect(getNextCampaignStage(all, s1, progress)).toBeNull();

    progress = markCampaignStageCompleted("s1", 10, 250, 1000);
    expect(isCampaignStageUnlocked(s2, progress)).toBe(true);
    expect(isCampaignStageUnlocked(s3, progress)).toBe(false);
    expect(getNextCampaignStage(all, s1, progress)?.id).toBe("s2");

    // Re-clearing retains best (min turns, max VP)
    progress = markCampaignStageCompleted("s1", 8, 220, 2000);
    expect(progress.s1.best_turns).toBe(8);
    expect(progress.s1.best_vp).toBe(250);

    resetCampaignProgress();
    expect(loadCampaignProgress()).toEqual({});
    expect(isCampaignStageUnlocked(s2, loadCampaignProgress())).toBe(false);
  });

  it("persists draft fleets and falls back cleanly when mandatory initial slots are missing", () => {
    const stage = makeStage();
    const initial = loadCampaignStageFleet(stage);
    expect(initial).toHaveLength(2);
    expect(initial[0].campaign_slot_id).toBe("slot_kent");

    const customized = [
      ...initial,
      {
        schema_version: BLUEPRINT_SCHEMA_VERSION,
        name: "HMS Emerald",
        hull_id: "cl_emerald",
        main_gun_override: null,
        belt_delta_mm: 0,
        deck_delta_mm: 0,
        equipment_ids: ["heavy_smoke"],
        flagship: false,
        campaign_slot_id: null,
      },
    ];
    saveCampaignStageFleet(stage.id, customized);
    expect(loadCampaignStageFleet(stage)).toHaveLength(3);

    // Corrupted draft missing a non-removable initial slot falls back to default
    saveCampaignStageFleet(stage.id, [initial[0]]);
    expect(loadCampaignStageFleet(stage)).toHaveLength(2);

    const reset = resetCampaignStageFleet(stage);
    expect(reset).toHaveLength(2);
    expect(reset[0].campaign_slot_id).toBe("slot_kent");
  });

  it("filters allowed hulls for newly added ships and enforces separate new-ship equipment rules", () => {
    const stage = makeStage();
    const hulls = [
      { id: "ca_county", ship_class: "CA", nation: "RN" },
      { id: "cl_emerald", ship_class: "CL", nation: "RN" },
      { id: "dd_v_and_w", ship_class: "DD", nation: "RN" },
      { id: "mc_hog_islander", ship_class: "Merchant", nation: "INTL" },
    ] as HullDef[];

    const allowed = getAllowedHullsForNewCampaignShip(hulls, stage.rules);
    expect(allowed.map((h) => h.id)).toEqual(["cl_emerald", "dd_v_and_w"]);

    expect(checkCampaignEquipmentPermission(stage.rules, "radar_fc", false)).toEqual({
      allowed: false,
      reason: "stage",
    });
    expect(checkCampaignEquipmentPermission(stage.rules, "enhanced_fc", false)).toEqual({
      allowed: true,
      reason: null,
    });
    expect(checkCampaignEquipmentPermission(stage.rules, "enhanced_fc", true)).toEqual({
      allowed: false,
      reason: "new_ship",
    });
    expect(checkCampaignEquipmentPermission(stage.rules, "heavy_smoke", true)).toEqual({
      allowed: true,
      reason: null,
    });
  });
});
