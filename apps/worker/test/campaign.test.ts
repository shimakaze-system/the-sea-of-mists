import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  computeEquipmentPurchaseCost,
  computeHullRecruitCost,
  computeHullRepairCost,
  type CatalogData,
  type EmergencyOrder,
  type ReplayCommandEntry,
  type ShipBlueprintConfig,
  type TurnOrders,
} from "@som/protocol";
import {
  WasmBattleEngine,
  get_catalog_json,
  initSync,
  validate_campaign_fleet_json,
  validate_ship_json,
} from "../../../packages/som-wasm-pkg/som_wasm.js";
import {
  applyCampaignAction,
  createDefaultCampaignSave,
  verifyAndCompleteCampaignStage,
  type CampaignWasmAdapter,
  type WasmPhaseInfo,
} from "../src/campaign/service";

let catalog: CatalogData;
let wasmAdapter: CampaignWasmAdapter;

beforeAll(() => {
  const wasmPath = resolve(__dirname, "../../../packages/som-wasm-pkg/som_wasm_bg.wasm");
  const wasmBytes = readFileSync(wasmPath);
  initSync({ module: wasmBytes });
  catalog = JSON.parse(get_catalog_json()) as CatalogData;
  wasmAdapter = {
    getCatalog: () => catalog,
    validateShip: (bp: ShipBlueprintConfig) =>
      JSON.parse(validate_ship_json(JSON.stringify(bp))) as { ok: boolean; message?: string },
    validateCampaignFleet: (stageId: string, blueFleet: ShipBlueprintConfig[]) =>
      JSON.parse(validate_campaign_fleet_json(stageId, JSON.stringify(blueFleet))) as {
        ok: boolean;
        message?: string;
      },
    newCampaignEngine: (stageId: string, blueFleet: ShipBlueprintConfig[], seed: string) =>
      WasmBattleEngine.new_campaign(stageId, JSON.stringify(blueFleet), seed),
  };
});

function playStageToBlueVictory(
  stageId: string,
  blueFleet: ShipBlueprintConfig[],
): { seed: string; commands: ReplayCommandEntry[]; turns: number; vp: number } {
  for (let offset = 0; offset < 60; offset++) {
    const seed = String(193601 + offset);
    const engine = wasmAdapter.newCampaignEngine(stageId, blueFleet, seed);
    const commands: ReplayCommandEntry[] = [];
    let seq = 1;
    let finished: { winner: number | null; reason: string } | null = null;
    try {
      for (let step = 0; step < 800; step++) {
        const info = JSON.parse(engine.phase_json()) as WasmPhaseInfo;
        if (typeof info.phase === "object" && "Finished" in info.phase) {
          finished = info.phase.Finished;
          break;
        }
        if (info.phase === "Planning") {
          const blueOrders = JSON.parse(engine.plan_bot_orders(0)) as TurnOrders;
          engine.submit_orders(0, JSON.stringify(blueOrders));
          commands.push({
            seq: seq++,
            turn: info.turn,
            pulse: 0,
            kind: "turn_orders",
            side: 0,
            payload: blueOrders,
          });
          const redOrders = JSON.parse(engine.plan_bot_orders(1)) as TurnOrders;
          engine.submit_orders(1, JSON.stringify(redOrders));
          continue;
        }
        if (typeof info.phase === "object" && "InterruptPause" in info.phase) {
          const ip = info.phase.InterruptPause;
          if (ip.pending_sides[1]) {
            const redResp = engine.respond_bot_interrupt(1);
            engine.submit_interrupt_orders(1, redResp);
            continue;
          }
          if (ip.pending_sides[0]) {
            const blueResp = JSON.parse(engine.respond_bot_interrupt(0)) as EmergencyOrder[];
            engine.submit_interrupt_orders(0, JSON.stringify(blueResp));
            commands.push({
              seq: seq++,
              turn: info.turn,
              pulse: ip.pulse,
              kind: "interrupt_orders",
              side: 0,
              payload: blueResp,
            });
            continue;
          }
        }
        engine.step();
      }
      if (finished?.winner === 0) {
        const view = JSON.parse(engine.view_for(0)) as { turn: number; vp: number };
        return { seed, commands, turns: view.turn, vp: view.vp };
      }
    } finally {
      engine.free?.();
    }
  }
  throw new Error("Could not find winning deterministic seed for ch1_s01_mist_contact within 60 tries");
}

describe("authoritative campaign progression & Wasm replay verification", () => {
  it("initializes Chapter 1 save with locked dockyard, 0 supply, 75 TP cap, and stock Harekaze", () => {
    const save = createDefaultCampaignSave(catalog, "chapter_1", 1000);
    expect(save).not.toBeNull();
    expect(save!.supply_points).toBe(0);
    expect(save!.tp_cap).toBe(75);
    expect(save!.dockyard_unlocked).toBe(false);
    expect(save!.unlocked_hulls).toEqual(["dd_fubuki"]);
    expect(save!.unlocked_equipment).toEqual([]);
    expect(save!.roster).toHaveLength(1);
    expect(save!.roster[0].blueprint.name).toBe("晴風");
    expect(save!.roster[0].blueprint.hull_id).toBe("dd_fubuki");
    expect(save!.roster[0].is_hero).toBe(true);
    expect(save!.roster[0].locked_identity).toBe(true);
    expect(save!.roster[0].needs_repair).toBe(false);
  });

  it("verifies real Wasm replay victory, awards first-clear rewards once, blocks tampering, and enforces economy/repair rules", () => {
    const initial = createDefaultCampaignSave(catalog, "chapter_1", 1000)!;
    const stockBlue = [initial.roster[0].blueprint];
    const win = playStageToBlueVictory("ch1_s01_mist_contact", stockBlue);

    // 1. Tampered command log (missing final turn orders) is rejected
    const truncated = verifyAndCompleteCampaignStage(initial, catalog, wasmAdapter, {
      stage_id: "ch1_s01_mist_contact",
      seed: win.seed,
      blue_fleet: stockBlue,
      commands: win.commands.slice(0, Math.max(0, win.commands.length - 1)),
    });
    expect(truncated.ok).toBe(false);
    if (!truncated.ok) {
      expect(["replay_command_mismatch", "replay_interrupt_mismatch", "replay_incomplete"]).toContain(
        truncated.error,
      );
    }

    // 2. Fake injected side-1 commands are ignored; valid side-0 replay still succeeds
    const withFakeRedCmds: ReplayCommandEntry[] = [
      ...win.commands,
      {
        seq: 0,
        turn: 1,
        pulse: 0,
        kind: "turn_orders",
        side: 1,
        payload: { ship_orders: [], coordinated_actions: [] },
      },
    ];
    const firstRes = verifyAndCompleteCampaignStage(
      initial,
      catalog,
      wasmAdapter,
      {
        stage_id: "ch1_s01_mist_contact",
        seed: win.seed,
        blue_fleet: stockBlue,
        sortie_roster_ids: [initial.roster[0].ship_id],
        commands: withFakeRedCmds,
      },
      2000,
    );
    expect(firstRes.ok).toBe(true);
    if (!firstRes.ok) return;

    expect(firstRes.data.rewards.first_clear).toBe(true);
    expect(firstRes.data.rewards.supply_awarded).toBe(120);
    expect(firstRes.data.rewards.tp_cap_unlocked).toBe(180);
    expect(firstRes.data.rewards.dockyard_unlocked_now).toBe(true);
    expect(firstRes.data.save.supply_points).toBe(120);
    expect(firstRes.data.save.tp_cap).toBe(180);
    expect(firstRes.data.save.dockyard_unlocked).toBe(true);
    expect(firstRes.data.save.unlocked_hulls).toEqual(
      expect.arrayContaining([
        "dd_fubuki",
        "dd_v_and_w",
        "dd_clemson",
        "dd_raubtier",
        "dd_bourrasque",
      ]),
    );
    expect(firstRes.data.save.unlocked_equipment).toEqual(
      expect.arrayContaining([
        "heavy_smoke",
        "star_shells",
        "aux_steering",
        "enhanced_fc",
        "torp_reload",
      ]),
    );
    expect(firstRes.data.save.stages.ch1_s01_mist_contact.completed).toBe(true);

    // 3. Repeat clear does not farm duplicate supply
    const repeatRes = verifyAndCompleteCampaignStage(
      firstRes.data.save,
      catalog,
      wasmAdapter,
      {
        stage_id: "ch1_s01_mist_contact",
        seed: win.seed,
        blue_fleet: stockBlue,
        commands: win.commands,
      },
      3000,
    );
    expect(repeatRes.ok).toBe(true);
    if (!repeatRes.ok) return;
    expect(repeatRes.data.rewards.first_clear).toBe(false);
    expect(repeatRes.data.rewards.supply_awarded).toBe(0);
    expect(repeatRes.data.save.supply_points).toBe(120);

    let save = repeatRes.data.save;

    // 4. Hero ship cannot be dismissed or renamed (Shimakaze easter egg blocked)
    const dismissHero = applyCampaignAction(save, catalog, wasmAdapter, {
      kind: "dismiss_ship",
      ship_id: "hero_harekaze",
    });
    expect(dismissHero.ok).toBe(false);
    if (!dismissHero.ok) expect(dismissHero.error).toBe("hero_ship_protected");

    const renameHero = applyCampaignAction(save, catalog, wasmAdapter, {
      kind: "refit_ship",
      ship_id: "hero_harekaze",
      blueprint: { ...save.roster[0].blueprint, name: "島風" },
    });
    expect(renameHero.ok).toBe(false);
    if (!renameHero.ok) expect(renameHero.error).toBe("identity_locked");

    // 5. Recruit dd_clemson, buy heavy_smoke, unlock HeavyOrOxygen on hero, refit
    const clemsonHull = catalog.hulls.find((h) => h.id === "dd_clemson")!;
    const smokeEq = catalog.equipment.find((e) => e.id === "heavy_smoke")!;
    const recruitCost = computeHullRecruitCost(clemsonHull.base_tp);
    const smokeCost = computeEquipmentPurchaseCost(smokeEq.tp_cost);

    const recruited = applyCampaignAction(
      save,
      catalog,
      wasmAdapter,
      { kind: "recruit_ship", hull_id: "dd_clemson", name: "克萊姆森" },
      4000,
      () => "ship_clemson_1",
    );
    expect(recruited.ok).toBe(true);
    if (!recruited.ok) return;
    save = recruited.data;
    expect(save.supply_points).toBe(120 - recruitCost);

    const bought = applyCampaignAction(save, catalog, wasmAdapter, {
      kind: "buy_equipment",
      equipment_id: "heavy_smoke",
      quantity: 1,
    });
    expect(bought.ok).toBe(true);
    if (!bought.ok) return;
    save = bought.data;
    expect(save.warehouse_equipment.heavy_smoke).toBe(1);
    expect(save.supply_points).toBe(120 - recruitCost - smokeCost);

    const unlockedPkg = applyCampaignAction(save, catalog, wasmAdapter, {
      kind: "unlock_subsystem",
      ship_id: "hero_harekaze",
      category: "torpedo",
      package_id: "HeavyOrOxygen",
    });
    expect(unlockedPkg.ok).toBe(true);
    if (!unlockedPkg.ok) return;
    save = unlockedPkg.data;
    expect(save.roster[0].unlocked_subsystems.torpedo_packages).toContain("HeavyOrOxygen");
    expect(save.supply_points).toBe(120 - recruitCost - smokeCost - 15);

    const refitHero = applyCampaignAction(save, catalog, wasmAdapter, {
      kind: "refit_ship",
      ship_id: "hero_harekaze",
      blueprint: {
        ...save.roster[0].blueprint,
        equipment_ids: ["heavy_smoke"],
        torpedo_package: "HeavyOrOxygen",
      },
    });
    expect(refitHero.ok).toBe(true);
    if (!refitHero.ok) return;
    save = refitHero.data;

    // Equipping a 2nd copy of heavy_smoke without buying another fails
    const overEquip = applyCampaignAction(save, catalog, wasmAdapter, {
      kind: "refit_ship",
      ship_id: "ship_clemson_1",
      blueprint: { ...save.roster[1].blueprint, equipment_ids: ["heavy_smoke"] },
    });
    expect(overEquip.ok).toBe(false);
    if (!overEquip.ok) expect(overEquip.error).toBe("insufficient_equipment");

    // 6. Damaged non-hero ship is blocked from sortie until 50% repair paid
    const repairCost = computeHullRepairCost(clemsonHull.base_tp);
    const repairSave = {
      ...save,
      supply_points: repairCost + 10,
      roster: save.roster.map((r) =>
        r.ship_id === "ship_clemson_1" ? { ...r, needs_repair: true } : r,
      ),
    };
    const repairBlocked = verifyAndCompleteCampaignStage(repairSave, catalog, wasmAdapter, {
      stage_id: "ch1_s01_mist_contact",
      seed: win.seed,
      blue_fleet: [repairSave.roster[1].blueprint],
      sortie_roster_ids: ["ship_clemson_1"],
      commands: [],
    });
    expect(repairBlocked.ok).toBe(false);
    if (!repairBlocked.ok) expect(repairBlocked.error).toBe("ship_needs_repair");

    const repaired = applyCampaignAction(repairSave, catalog, wasmAdapter, {
      kind: "repair_ship",
      ship_id: "ship_clemson_1",
    });
    expect(repaired.ok).toBe(true);
    if (!repaired.ok) return;
    expect(repaired.data.roster[1].needs_repair).toBe(false);
    expect(repaired.data.supply_points).toBe(10);
  });
});
