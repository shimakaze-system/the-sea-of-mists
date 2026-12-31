import {
  CAMPAIGN_MAX_ROSTER_SHIPS,
  CAMPAIGN_SUBSYSTEM_UNLOCK_COST,
  computeEquipmentPurchaseCost,
  computeHullRecruitCost,
  computeHullRepairCost,
  type CampaignActionRequest,
  type CampaignCompleteStageRequest,
  type CampaignCompleteStageResponse,
  type CampaignRewardSummary,
  type CampaignRosterShip,
  type CampaignSaveState,
  type CatalogData,
  type EmergencyOrder,
  type PhaseValue,
  type PlayerView,
  type PropulsionPackage,
  type ReplayCommandEntry,
  type SecondaryPackage,
  type ShipBlueprintConfig,
  type TorpedoPackage,
  type TurnOrders,
} from "@som/protocol";

export const UNLOCKABLE_SECONDARY_PACKAGES: readonly SecondaryPackage[] = [
  "HeavyAntiSurface",
  "DualPurposeAa",
  "CloseInAaBoost",
];

export const UNLOCKABLE_TORPEDO_PACKAGES: readonly TorpedoPackage[] = ["HeavyOrOxygen"];

export const UNLOCKABLE_PROPULSION_PACKAGES: readonly PropulsionPackage[] = [
  "HighPressureBoost",
  "CompartmentalizedRedundancy",
];

const MAX_REPLAY_COMMANDS = 256;
const MAX_REPLAY_STEPS = 1500;
const MAX_SHIP_NAME_LEN = 24;

export interface WasmPhaseInfo {
  phase: PhaseValue;
  turn: number;
  pulse: number | null;
  pending_sides: [boolean, boolean] | null;
  interrupt_post_gunnery?: boolean;
}

export interface CampaignEngineHandle {
  phase_json(): string;
  submit_orders(side: number, orders_json: string): void;
  submit_interrupt_orders(side: number, orders_json: string): void;
  step(): string;
  view_for(side: number): string;
  plan_bot_orders(side: number): string;
  respond_bot_interrupt(side: number): string;
  free?(): void;
}

export interface CampaignWasmAdapter {
  getCatalog(): CatalogData;
  validateShip(blueprint: ShipBlueprintConfig): { ok: boolean; message?: string };
  validateCampaignFleet(
    stageId: string,
    blueFleet: ShipBlueprintConfig[],
  ): { ok: boolean; message?: string };
  newCampaignEngine(
    stageId: string,
    blueFleet: ShipBlueprintConfig[],
    seed: string,
  ): CampaignEngineHandle;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function defaultUnlockedSubsystems() {
  return {
    secondary_packages: ["Stock"] as SecondaryPackage[],
    torpedo_packages: ["Stock"] as TorpedoPackage[],
    propulsion_packages: ["Stock"] as PropulsionPackage[],
  };
}

function normalizeBlueprintForCampaign(bp: ShipBlueprintConfig): ShipBlueprintConfig {
  return {
    schema_version: 2,
    name: bp.name.trim(),
    hull_id: bp.hull_id,
    main_gun_override: bp.main_gun_override ?? null,
    secondary_package: bp.secondary_package ?? "Stock",
    torpedo_package: bp.torpedo_package ?? "Stock",
    propulsion_package: bp.propulsion_package ?? "Stock",
    cv_air_wing: bp.cv_air_wing ?? null,
    belt_delta_mm: bp.belt_delta_mm ?? 0,
    deck_delta_mm: bp.deck_delta_mm ?? 0,
    turret_delta_mm: bp.turret_delta_mm ?? 0,
    tds_level: bp.tds_level ?? null,
    armor_scheme: bp.armor_scheme ?? "AllOrNothing",
    equipment_ids: Array.isArray(bp.equipment_ids) ? [...bp.equipment_ids] : [],
    flagship: Boolean(bp.flagship),
    campaign_slot_id: bp.campaign_slot_id ?? null,
  };
}

export function createDefaultCampaignSave(
  catalog: CatalogData,
  campaignId: string,
  nowMs: number = Date.now(),
): CampaignSaveState | null {
  const campaign = (catalog.campaigns ?? []).find((c) => c.id === campaignId);
  if (!campaign) return null;
  const stages = (catalog.campaign_stages ?? [])
    .filter((s) => s.campaign_id === campaignId && !s.placeholder_locked)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const firstStage = stages[0];
  if (!firstStage) return null;

  const unlockedHulls = Array.from(
    new Set(firstStage.initial_blue_fleet.map((slot) => slot.blueprint.hull_id)),
  );
  const roster: CampaignRosterShip[] = firstStage.initial_blue_fleet.map((slot) => ({
    ship_id: slot.slot_id,
    slot_id: slot.slot_id,
    is_hero: Boolean(slot.is_hero || slot.slot_id === firstStage.hero_slot_id),
    locked_identity: Boolean(slot.locked_identity),
    needs_repair: false,
    blueprint: normalizeBlueprintForCampaign({
      ...cloneJson(slot.blueprint),
      campaign_slot_id: slot.slot_id,
    }),
    unlocked_subsystems: defaultUnlockedSubsystems(),
  }));

  return {
    version: 2,
    campaign_id: campaignId,
    supply_points: 0,
    tp_cap: firstStage.blue_tp_budget,
    dockyard_unlocked: false,
    unlocked_hulls: unlockedHulls,
    unlocked_equipment: [],
    warehouse_equipment: {},
    roster,
    stages: {},
    updated_at: nowMs,
  };
}

export type CampaignResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: 400 | 401 | 404 | 409; error: string; detail?: string };

function countEquipmentAcrossBlueprints(
  blueprints: ReadonlyArray<ShipBlueprintConfig>,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const bp of blueprints) {
    for (const eqId of bp.equipment_ids ?? []) {
      counts[eqId] = (counts[eqId] ?? 0) + 1;
    }
  }
  return counts;
}

function isSubsystemUnlocked(
  ship: CampaignRosterShip,
  bp: ShipBlueprintConfig,
): { ok: true } | { ok: false; detail: string } {
  const sec = bp.secondary_package ?? "Stock";
  if (
    sec !== "Stock" &&
    sec !== "Removed" &&
    !ship.unlocked_subsystems.secondary_packages.includes(sec)
  ) {
    return { ok: false, detail: `Secondary package '${sec}' is not unlocked for ${ship.blueprint.name}` };
  }
  const torp = bp.torpedo_package ?? "Stock";
  if (
    torp !== "Stock" &&
    torp !== "Removed" &&
    !ship.unlocked_subsystems.torpedo_packages.includes(torp)
  ) {
    return { ok: false, detail: `Torpedo package '${torp}' is not unlocked for ${ship.blueprint.name}` };
  }
  const prop = bp.propulsion_package ?? "Stock";
  if (prop !== "Stock" && !ship.unlocked_subsystems.propulsion_packages.includes(prop)) {
    return { ok: false, detail: `Propulsion package '${prop}' is not unlocked for ${ship.blueprint.name}` };
  }
  return { ok: true };
}

function isStockBlueprintMatch(
  actual: ShipBlueprintConfig,
  expected: ShipBlueprintConfig,
): boolean {
  const a = normalizeBlueprintForCampaign(actual);
  const b = normalizeBlueprintForCampaign(expected);
  return (
    a.name === b.name &&
    a.hull_id === b.hull_id &&
    (a.main_gun_override ?? "") === (b.main_gun_override ?? "") &&
    a.secondary_package === b.secondary_package &&
    a.torpedo_package === b.torpedo_package &&
    a.propulsion_package === b.propulsion_package &&
    Math.abs(a.belt_delta_mm - b.belt_delta_mm) <= 1e-6 &&
    Math.abs(a.deck_delta_mm - b.deck_delta_mm) <= 1e-6 &&
    Math.abs((a.turret_delta_mm ?? 0) - (b.turret_delta_mm ?? 0)) <= 1e-6 &&
    (a.tds_level ?? null) === (b.tds_level ?? null) &&
    a.armor_scheme === b.armor_scheme &&
    a.equipment_ids.length === b.equipment_ids.length &&
    [...a.equipment_ids].sort().every((id, i) => id === [...b.equipment_ids].sort()[i])
  );
}

export function applyCampaignAction(
  current: CampaignSaveState,
  catalog: CatalogData,
  wasm: CampaignWasmAdapter,
  action: CampaignActionRequest,
  nowMs: number = Date.now(),
  generateId: () => string = () => `ship_${Math.random().toString(36).slice(2, 10)}`,
): CampaignResult<CampaignSaveState> {
  if (action.kind === "reset_campaign") {
    const fresh = createDefaultCampaignSave(catalog, current.campaign_id, nowMs);
    if (!fresh) return { ok: false, status: 404, error: "unknown_campaign" };
    return { ok: true, data: fresh };
  }

  const next = cloneJson(current);
  next.updated_at = nowMs;

  if (action.kind === "recruit_ship") {
    if (!next.dockyard_unlocked) {
      return { ok: false, status: 400, error: "dockyard_locked" };
    }
    if (next.roster.length >= CAMPAIGN_MAX_ROSTER_SHIPS) {
      return { ok: false, status: 400, error: "roster_full" };
    }
    const name = action.name.trim();
    if (!name || name.length > MAX_SHIP_NAME_LEN) {
      return { ok: false, status: 400, error: "invalid_ship_name" };
    }
    const hull = catalog.hulls.find((h) => h.id === action.hull_id);
    if (!hull || hull.hidden || hull.campaign_only || hull.ship_class === "Merchant") {
      return { ok: false, status: 400, error: "invalid_hull" };
    }
    if (!next.unlocked_hulls.includes(hull.id)) {
      return { ok: false, status: 400, error: "hull_locked" };
    }
    const cost = computeHullRecruitCost(hull.base_tp);
    if (next.supply_points < cost) {
      return { ok: false, status: 400, error: "insufficient_supply" };
    }
    const bp = normalizeBlueprintForCampaign({
      schema_version: 2,
      name,
      hull_id: hull.id,
      main_gun_override: null,
      secondary_package: "Stock",
      torpedo_package: "Stock",
      propulsion_package: "Stock",
      cv_air_wing: null,
      belt_delta_mm: 0,
      deck_delta_mm: 0,
      turret_delta_mm: 0,
      tds_level: null,
      armor_scheme: "AllOrNothing",
      equipment_ids: [],
      flagship: false,
      campaign_slot_id: null,
    });
    const check = wasm.validateShip(bp);
    if (!check.ok) {
      return { ok: false, status: 400, error: "invalid_blueprint", detail: check.message };
    }
    next.supply_points -= cost;
    next.roster.push({
      ship_id: generateId(),
      slot_id: null,
      is_hero: false,
      locked_identity: false,
      needs_repair: false,
      blueprint: bp,
      unlocked_subsystems: defaultUnlockedSubsystems(),
    });
    return { ok: true, data: next };
  }

  if (action.kind === "dismiss_ship") {
    const idx = next.roster.findIndex((s) => s.ship_id === action.ship_id);
    if (idx < 0) return { ok: false, status: 404, error: "ship_not_found" };
    if (next.roster[idx].is_hero) {
      return { ok: false, status: 400, error: "hero_ship_protected" };
    }
    next.roster.splice(idx, 1);
    return { ok: true, data: next };
  }

  if (action.kind === "repair_ship") {
    const ship = next.roster.find((s) => s.ship_id === action.ship_id);
    if (!ship) return { ok: false, status: 404, error: "ship_not_found" };
    if (!ship.needs_repair) {
      return { ok: false, status: 400, error: "ship_not_damaged" };
    }
    const hull = catalog.hulls.find((h) => h.id === ship.blueprint.hull_id);
    if (!hull) return { ok: false, status: 400, error: "invalid_hull" };
    const cost = computeHullRepairCost(hull.base_tp);
    if (next.supply_points < cost) {
      return { ok: false, status: 400, error: "insufficient_supply" };
    }
    next.supply_points -= cost;
    ship.needs_repair = false;
    return { ok: true, data: next };
  }

  if (action.kind === "buy_equipment") {
    if (!next.dockyard_unlocked) {
      return { ok: false, status: 400, error: "dockyard_locked" };
    }
    const eq = catalog.equipment.find((e) => e.id === action.equipment_id);
    if (!eq || eq.hidden) return { ok: false, status: 400, error: "invalid_equipment" };
    if (!next.unlocked_equipment.includes(eq.id)) {
      return { ok: false, status: 400, error: "equipment_locked" };
    }
    const qty = action.quantity ?? 1;
    if (!Number.isInteger(qty) || qty < 1 || qty > 10) {
      return { ok: false, status: 400, error: "invalid_quantity" };
    }
    const totalCost = computeEquipmentPurchaseCost(eq.tp_cost) * qty;
    if (next.supply_points < totalCost) {
      return { ok: false, status: 400, error: "insufficient_supply" };
    }
    next.supply_points -= totalCost;
    next.warehouse_equipment[eq.id] = (next.warehouse_equipment[eq.id] ?? 0) + qty;
    return { ok: true, data: next };
  }

  if (action.kind === "unlock_subsystem") {
    if (!next.dockyard_unlocked) {
      return { ok: false, status: 400, error: "dockyard_locked" };
    }
    const ship = next.roster.find((s) => s.ship_id === action.ship_id);
    if (!ship) return { ok: false, status: 404, error: "ship_not_found" };
    if (next.supply_points < CAMPAIGN_SUBSYSTEM_UNLOCK_COST) {
      return { ok: false, status: 400, error: "insufficient_supply" };
    }
    if (action.category === "secondary") {
      const pkg = action.package_id as SecondaryPackage;
      if (!UNLOCKABLE_SECONDARY_PACKAGES.includes(pkg)) {
        return { ok: false, status: 400, error: "invalid_subsystem_package" };
      }
      if (ship.unlocked_subsystems.secondary_packages.includes(pkg)) {
        return { ok: false, status: 400, error: "subsystem_already_unlocked" };
      }
      next.supply_points -= CAMPAIGN_SUBSYSTEM_UNLOCK_COST;
      ship.unlocked_subsystems.secondary_packages.push(pkg);
      return { ok: true, data: next };
    }
    if (action.category === "torpedo") {
      const pkg = action.package_id as TorpedoPackage;
      if (!UNLOCKABLE_TORPEDO_PACKAGES.includes(pkg)) {
        return { ok: false, status: 400, error: "invalid_subsystem_package" };
      }
      if (ship.unlocked_subsystems.torpedo_packages.includes(pkg)) {
        return { ok: false, status: 400, error: "subsystem_already_unlocked" };
      }
      next.supply_points -= CAMPAIGN_SUBSYSTEM_UNLOCK_COST;
      ship.unlocked_subsystems.torpedo_packages.push(pkg);
      return { ok: true, data: next };
    }
    if (action.category === "propulsion") {
      const pkg = action.package_id as PropulsionPackage;
      if (!UNLOCKABLE_PROPULSION_PACKAGES.includes(pkg)) {
        return { ok: false, status: 400, error: "invalid_subsystem_package" };
      }
      if (ship.unlocked_subsystems.propulsion_packages.includes(pkg)) {
        return { ok: false, status: 400, error: "subsystem_already_unlocked" };
      }
      next.supply_points -= CAMPAIGN_SUBSYSTEM_UNLOCK_COST;
      ship.unlocked_subsystems.propulsion_packages.push(pkg);
      return { ok: true, data: next };
    }
    return { ok: false, status: 400, error: "invalid_subsystem_category" };
  }

  if (action.kind === "refit_ship") {
    if (!next.dockyard_unlocked) {
      return { ok: false, status: 400, error: "dockyard_locked" };
    }
    const ship = next.roster.find((s) => s.ship_id === action.ship_id);
    if (!ship) return { ok: false, status: 404, error: "ship_not_found" };
    const normalized = normalizeBlueprintForCampaign({
      ...action.blueprint,
      campaign_slot_id: ship.slot_id,
    });
    if (normalized.hull_id !== ship.blueprint.hull_id) {
      return { ok: false, status: 400, error: "hull_swap_forbidden" };
    }
    if (
      ship.locked_identity &&
      normalized.name !== ship.blueprint.name.trim()
    ) {
      return { ok: false, status: 400, error: "identity_locked" };
    }
    if (!normalized.name || normalized.name.length > MAX_SHIP_NAME_LEN) {
      return { ok: false, status: 400, error: "invalid_ship_name" };
    }
    const subOk = isSubsystemUnlocked(ship, normalized);
    if (!subOk.ok) {
      return { ok: false, status: 400, error: "subsystem_locked", detail: subOk.detail };
    }
    const valRes = wasm.validateShip(normalized);
    if (!valRes.ok) {
      return { ok: false, status: 400, error: "invalid_blueprint", detail: valRes.message };
    }
    ship.blueprint = normalized;
    const eqUsage = countEquipmentAcrossBlueprints(next.roster.map((s) => s.blueprint));
    for (const [eqId, count] of Object.entries(eqUsage)) {
      const owned = next.warehouse_equipment[eqId] ?? 0;
      if (count > owned) {
        return {
          ok: false,
          status: 400,
          error: "insufficient_equipment",
          detail: `Equipment '${eqId}' requires ${count}, owned ${owned}`,
        };
      }
    }
    return { ok: true, data: next };
  }

  return { ok: false, status: 400, error: "unknown_action" };
}

function resolveSortieRosterMapping(
  save: CampaignSaveState,
  req: CampaignCompleteStageRequest,
): CampaignResult<CampaignRosterShip[]> {
  if (!Array.isArray(req.blue_fleet) || req.blue_fleet.length === 0) {
    return { ok: false, status: 400, error: "empty_blue_fleet" };
  }
  const usedIds = new Set<string>();
  const mapped: CampaignRosterShip[] = [];

  for (let i = 0; i < req.blue_fleet.length; i++) {
    const bp = req.blue_fleet[i];
    const hintId = req.sortie_roster_ids?.[i];
    let match: CampaignRosterShip | undefined;
    if (hintId) {
      match = save.roster.find((s) => s.ship_id === hintId && !usedIds.has(s.ship_id));
    }
    if (!match && bp.campaign_slot_id) {
      match = save.roster.find(
        (s) => s.slot_id === bp.campaign_slot_id && !usedIds.has(s.ship_id),
      );
    }
    if (!match) {
      match = save.roster.find(
        (s) =>
          !usedIds.has(s.ship_id) &&
          s.blueprint.hull_id === bp.hull_id &&
          s.blueprint.name.trim() === bp.name.trim(),
      );
    }
    if (!match) {
      return {
        ok: false,
        status: 400,
        error: "unknown_sortie_ship",
        detail: `Ship '${bp.name}' (${bp.hull_id}) is not in campaign roster`,
      };
    }
    if (match.needs_repair) {
      return {
        ok: false,
        status: 400,
        error: "ship_needs_repair",
        detail: `Ship '${match.blueprint.name}' must be repaired before sortie`,
      };
    }
    usedIds.add(match.ship_id);
    mapped.push(match);
  }
  return { ok: true, data: mapped };
}

export function verifyAndCompleteCampaignStage(
  current: CampaignSaveState,
  catalog: CatalogData,
  wasm: CampaignWasmAdapter,
  req: CampaignCompleteStageRequest,
  nowMs: number = Date.now(),
): CampaignResult<CampaignCompleteStageResponse> {
  const stage = (catalog.campaign_stages ?? []).find(
    (s) => s.id === req.stage_id && s.campaign_id === current.campaign_id,
  );
  if (!stage) return { ok: false, status: 404, error: "unknown_stage" };
  if (stage.placeholder_locked) return { ok: false, status: 400, error: "stage_locked" };

  for (const prereq of stage.prerequisite_stage_ids) {
    if (!current.stages[prereq]?.completed) {
      return {
        ok: false,
        status: 400,
        error: "prerequisite_not_met",
        detail: `Stage '${prereq}' must be cleared first`,
      };
    }
  }

  if (!Array.isArray(req.commands) || req.commands.length > MAX_REPLAY_COMMANDS) {
    return { ok: false, status: 400, error: "invalid_command_log" };
  }
  if (!/^\d{1,20}$/.test(String(req.seed))) {
    return { ok: false, status: 400, error: "invalid_seed" };
  }

  const mappedRes = resolveSortieRosterMapping(current, req);
  if (!mappedRes.ok) return mappedRes;
  const mappedRoster = mappedRes.data;

  // Enforce pre-dockyard stock hero loadout & post-dockyard ownership/unlocks.
  if (!current.dockyard_unlocked) {
    if (req.blue_fleet.length !== stage.initial_blue_fleet.length) {
      return { ok: false, status: 400, error: "invalid_initial_fleet" };
    }
    for (let i = 0; i < req.blue_fleet.length; i++) {
      const slot = stage.initial_blue_fleet[i];
      if (!isStockBlueprintMatch(req.blue_fleet[i], slot.blueprint)) {
        return {
          ok: false,
          status: 400,
          error: "dockyard_locked_refit",
          detail: "Only stock initial ships are allowed before unlocking the dockyard",
        };
      }
    }
  } else {
    for (let i = 0; i < req.blue_fleet.length; i++) {
      const bp = normalizeBlueprintForCampaign(req.blue_fleet[i]);
      const rosterShip = mappedRoster[i];
      if (bp.hull_id !== rosterShip.blueprint.hull_id) {
        return { ok: false, status: 400, error: "hull_mismatch" };
      }
      if (rosterShip.locked_identity && bp.name !== rosterShip.blueprint.name.trim()) {
        return { ok: false, status: 400, error: "identity_locked" };
      }
      const subOk = isSubsystemUnlocked(rosterShip, bp);
      if (!subOk.ok) {
        return { ok: false, status: 400, error: "subsystem_locked", detail: subOk.detail };
      }
    }
    const eqUsage = countEquipmentAcrossBlueprints(req.blue_fleet);
    for (const [eqId, count] of Object.entries(eqUsage)) {
      if (count > (current.warehouse_equipment[eqId] ?? 0)) {
        return {
          ok: false,
          status: 400,
          error: "insufficient_equipment",
          detail: `Equipment '${eqId}' requires ${count}`,
        };
      }
    }
  }

  const fleetValidation = wasm.validateCampaignFleet(stage.id, req.blue_fleet);
  if (!fleetValidation.ok) {
    return {
      ok: false,
      status: 400,
      error: "invalid_campaign_fleet",
      detail: fleetValidation.message,
    };
  }

  // Deterministic replay: ignore any client-supplied side 1 commands; recompute bot deterministically.
  const blueCommands: ReplayCommandEntry[] = req.commands
    .filter((c) => c && c.side === 0)
    .sort((a, b) => a.seq - b.seq);
  let cmdIdx = 0;

  let engine: CampaignEngineHandle;
  try {
    engine = wasm.newCampaignEngine(stage.id, req.blue_fleet, String(req.seed));
  } catch (err) {
    return {
      ok: false,
      status: 400,
      error: "engine_init_failed",
      detail: err instanceof Error ? err.message : String(err),
    };
  }

  try {
    let finished: { winner: number | null; reason: string } | null = null;
    for (let step = 0; step < MAX_REPLAY_STEPS; step++) {
      const info = JSON.parse(engine.phase_json()) as WasmPhaseInfo;
      if (typeof info.phase === "object" && "Finished" in info.phase) {
        finished = info.phase.Finished;
        break;
      }
      if (info.phase === "Planning") {
        const nextCmd = blueCommands[cmdIdx++];
        if (!nextCmd || nextCmd.kind !== "turn_orders" || nextCmd.turn !== info.turn) {
          return {
            ok: false,
            status: 400,
            error: "replay_command_mismatch",
            detail: `Expected side 0 turn_orders for turn ${info.turn}`,
          };
        }
        engine.submit_orders(0, JSON.stringify(nextCmd.payload as TurnOrders));
        const botOrders = engine.plan_bot_orders(1);
        engine.submit_orders(1, botOrders);
        continue;
      }
      if (typeof info.phase === "object" && "InterruptPause" in info.phase) {
        const ip = info.phase.InterruptPause;
        if (ip.pending_sides[1]) {
          const botResp = engine.respond_bot_interrupt(1);
          engine.submit_interrupt_orders(1, botResp);
          continue;
        }
        if (ip.pending_sides[0]) {
          const nextCmd = blueCommands[cmdIdx++];
          if (
            !nextCmd ||
            nextCmd.kind !== "interrupt_orders" ||
            nextCmd.turn !== info.turn ||
            nextCmd.pulse !== ip.pulse
          ) {
            return {
              ok: false,
              status: 400,
              error: "replay_interrupt_mismatch",
              detail: `Expected side 0 interrupt_orders for turn ${info.turn} pulse ${ip.pulse}`,
            };
          }
          engine.submit_interrupt_orders(0, JSON.stringify(nextCmd.payload as EmergencyOrder[]));
          continue;
        }
      }
      engine.step();
    }

    if (!finished) {
      return { ok: false, status: 400, error: "replay_incomplete" };
    }
    if (finished.winner !== 0) {
      return {
        ok: false,
        status: 400,
        error: "stage_not_won",
        detail: `Verified result winner=${finished.winner} (${finished.reason})`,
      };
    }

    const finalView = JSON.parse(engine.view_for(0)) as PlayerView;
    const next = cloneJson(current);
    next.updated_at = nowMs;

    // Non-hero ships sunk in a victorious sortie enter needs_repair state.
    const shipsMarkedDamaged: string[] = [];
    for (let i = 0; i < mappedRoster.length; i++) {
      const shipIdInBattle = i + 1; // new_campaign assigns blue ship IDs 1..=blue_count in order
      const battleShip = finalView.friendly_ships.find((s) => s.id === shipIdInBattle);
      const rosterShip = next.roster.find((r) => r.ship_id === mappedRoster[i].ship_id);
      if (rosterShip && !rosterShip.is_hero && battleShip && !battleShip.alive) {
        rosterShip.needs_repair = true;
        shipsMarkedDamaged.push(rosterShip.ship_id);
      }
    }

    const prevRecord = next.stages[stage.id];
    const firstClear = !prevRecord?.completed;
    const verifiedTurns = finalView.turn;
    const verifiedVp = finalView.vp;

    const rewardsSummary: CampaignRewardSummary = {
      first_clear: firstClear,
      supply_awarded: 0,
      tp_cap_unlocked: null,
      dockyard_unlocked_now: false,
      hulls_unlocked: [],
      equipment_unlocked: [],
      ships_marked_damaged: shipsMarkedDamaged,
    };

    if (firstClear && stage.rewards) {
      if (stage.rewards.supply_points > 0) {
        next.supply_points += stage.rewards.supply_points;
        rewardsSummary.supply_awarded = stage.rewards.supply_points;
      }
      if (
        stage.rewards.unlock_tp_cap != null &&
        stage.rewards.unlock_tp_cap > next.tp_cap
      ) {
        next.tp_cap = stage.rewards.unlock_tp_cap;
        rewardsSummary.tp_cap_unlocked = stage.rewards.unlock_tp_cap;
      }
      if (stage.rewards.unlock_dockyard && !next.dockyard_unlocked) {
        next.dockyard_unlocked = true;
        rewardsSummary.dockyard_unlocked_now = true;
      }
      for (const hid of stage.rewards.unlock_hulls ?? []) {
        if (!next.unlocked_hulls.includes(hid)) {
          next.unlocked_hulls.push(hid);
          rewardsSummary.hulls_unlocked.push(hid);
        }
      }
      for (const eqId of stage.rewards.unlock_equipment ?? []) {
        if (!next.unlocked_equipment.includes(eqId)) {
          next.unlocked_equipment.push(eqId);
          rewardsSummary.equipment_unlocked.push(eqId);
        }
      }
    }

    next.stages[stage.id] = prevRecord?.completed
      ? {
          completed: true,
          best_turns: Math.min(prevRecord.best_turns, verifiedTurns),
          best_vp: Math.max(prevRecord.best_vp, verifiedVp),
          completed_at: prevRecord.completed_at,
        }
      : {
          completed: true,
          best_turns: verifiedTurns,
          best_vp: verifiedVp,
          completed_at: nowMs,
        };

    return {
      ok: true,
      data: {
        save: next,
        rewards: rewardsSummary,
        verified_turns: verifiedTurns,
        verified_vp: verifiedVp,
      },
    };
  } catch (err) {
    return {
      ok: false,
      status: 400,
      error: "replay_execution_failed",
      detail: err instanceof Error ? err.message : String(err),
    };
  } finally {
    engine.free?.();
  }
}
