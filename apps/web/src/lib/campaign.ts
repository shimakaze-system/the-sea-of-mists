import {
  CAMPAIGN_MAX_ROSTER_SHIPS,
  CAMPAIGN_SUBSYSTEM_UNLOCK_COST,
  computeEquipmentPurchaseCost,
  computeHullRecruitCost,
  computeHullRepairCost,
  type CampaignActionRequest,
  type CampaignClearProof,
  type CampaignCompleteStageResponse,
  type CampaignRosterShip,
  type CampaignSaveState,
  type CampaignStageDef,
  type CampaignStageRules,
  type CatalogData,
  type HullDef,
  type PropulsionPackage,
  type SecondaryPackage,
  type ShipBlueprintConfig,
  type TorpedoPackage,
} from "@som/protocol";
import { api } from "./api";
import { isSchemaV2Ships } from "./storage";

export const CAMPAIGN_PROGRESS_KEY = "som_campaign_progress_v1";
export const CAMPAIGN_DRAFTS_KEY = "som_campaign_draft_fleets_v1";
export const CAMPAIGN_SAVE_V2_PREFIX = "som_campaign_save_v2_";
export const CAMPAIGN_PENDING_PROOFS_PREFIX = "som_campaign_pending_proofs_v2_";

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

export interface CampaignStageProgressEntry {
  completed: boolean;
  best_turns: number;
  best_vp: number;
  completed_at: number;
}

export type CampaignProgressMap = Record<string, CampaignStageProgressEntry>;

type CampaignDraftMap = Record<string, ShipBlueprintConfig[]>;

function safeStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function createInitialLocalCampaignSave(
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
    blueprint: {
      ...cloneJson(slot.blueprint),
      schema_version: 2,
      campaign_slot_id: slot.slot_id,
    },
    unlocked_subsystems: {
      secondary_packages: ["Stock"],
      torpedo_packages: ["Stock"],
      propulsion_packages: ["Stock"],
    },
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

export function loadLocalCampaignSave(
  catalog: CatalogData,
  campaignId: string,
): CampaignSaveState | null {
  const store = safeStorage();
  if (store) {
    try {
      const raw = store.getItem(`${CAMPAIGN_SAVE_V2_PREFIX}${campaignId}`);
      if (raw) {
        const parsed = JSON.parse(raw) as CampaignSaveState;
        if (parsed && parsed.version === 2 && parsed.campaign_id === campaignId) {
          return parsed;
        }
      }
    } catch {
      // fall through
    }
  }
  return createInitialLocalCampaignSave(catalog, campaignId);
}

export function persistLocalCampaignSave(save: CampaignSaveState): void {
  const store = safeStorage();
  if (!store) return;
  try {
    store.setItem(`${CAMPAIGN_SAVE_V2_PREFIX}${save.campaign_id}`, JSON.stringify(save));
  } catch {
    // ignore quota errors
  }
}

export function loadPendingCampaignProofs(campaignId: string): CampaignClearProof[] {
  const store = safeStorage();
  if (!store) return [];
  try {
    const raw = store.getItem(`${CAMPAIGN_PENDING_PROOFS_PREFIX}${campaignId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as CampaignClearProof[]) : [];
  } catch {
    return [];
  }
}

export function savePendingCampaignProofs(
  campaignId: string,
  proofs: CampaignClearProof[],
): void {
  const store = safeStorage();
  if (!store) return;
  try {
    if (proofs.length === 0) {
      store.removeItem(`${CAMPAIGN_PENDING_PROOFS_PREFIX}${campaignId}`);
    } else {
      store.setItem(`${CAMPAIGN_PENDING_PROOFS_PREFIX}${campaignId}`, JSON.stringify(proofs));
    }
  } catch {
    // ignore quota errors
  }
}

export function enqueuePendingCampaignProof(
  campaignId: string,
  proof: CampaignClearProof,
): CampaignClearProof[] {
  const cur = loadPendingCampaignProofs(campaignId);
  const next = [...cur, proof].slice(-10);
  savePendingCampaignProofs(campaignId, next);
  return next;
}

export function applyLocalCampaignAction(
  current: CampaignSaveState,
  catalog: CatalogData,
  action: CampaignActionRequest,
  nowMs: number = Date.now(),
): { ok: true; save: CampaignSaveState } | { ok: false; error: string } {
  if (action.kind === "reset_campaign") {
    const fresh = createInitialLocalCampaignSave(catalog, current.campaign_id, nowMs);
    if (!fresh) return { ok: false, error: "unknown_campaign" };
    persistLocalCampaignSave(fresh);
    savePendingCampaignProofs(current.campaign_id, []);
    return { ok: true, save: fresh };
  }

  const next = cloneJson(current);
  next.updated_at = nowMs;

  if (action.kind === "recruit_ship") {
    if (!next.dockyard_unlocked) return { ok: false, error: "dockyard_locked" };
    if (next.roster.length >= CAMPAIGN_MAX_ROSTER_SHIPS) return { ok: false, error: "roster_full" };
    const name = action.name.trim();
    if (!name || name.length > 24) return { ok: false, error: "invalid_ship_name" };
    const hull = catalog.hulls.find((h) => h.id === action.hull_id);
    if (!hull || hull.hidden || hull.campaign_only || hull.ship_class === "Merchant") {
      return { ok: false, error: "invalid_hull" };
    }
    if (!next.unlocked_hulls.includes(hull.id)) return { ok: false, error: "hull_locked" };
    const cost = computeHullRecruitCost(hull.base_tp);
    if (next.supply_points < cost) return { ok: false, error: "insufficient_supply" };
    next.supply_points -= cost;
    next.roster.push({
      ship_id: `local_${nowMs}_${Math.random().toString(36).slice(2, 7)}`,
      slot_id: null,
      is_hero: false,
      locked_identity: false,
      needs_repair: false,
      blueprint: {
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
        tds_level: hull.stock_tds_level ?? 0,
        armor_scheme: "AllOrNothing",
        equipment_ids: [],
        flagship: false,
        campaign_slot_id: null,
      },
      unlocked_subsystems: {
        secondary_packages: ["Stock"],
        torpedo_packages: ["Stock"],
        propulsion_packages: ["Stock"],
      },
    });
    persistLocalCampaignSave(next);
    return { ok: true, save: next };
  }

  if (action.kind === "dismiss_ship") {
    const idx = next.roster.findIndex((s) => s.ship_id === action.ship_id);
    if (idx < 0) return { ok: false, error: "ship_not_found" };
    if (next.roster[idx].is_hero) return { ok: false, error: "hero_ship_protected" };
    next.roster.splice(idx, 1);
    persistLocalCampaignSave(next);
    return { ok: true, save: next };
  }

  if (action.kind === "repair_ship") {
    const ship = next.roster.find((s) => s.ship_id === action.ship_id);
    if (!ship) return { ok: false, error: "ship_not_found" };
    if (!ship.needs_repair) return { ok: false, error: "ship_not_damaged" };
    const hull = catalog.hulls.find((h) => h.id === ship.blueprint.hull_id);
    if (!hull) return { ok: false, error: "invalid_hull" };
    const cost = computeHullRepairCost(hull.base_tp);
    if (next.supply_points < cost) return { ok: false, error: "insufficient_supply" };
    next.supply_points -= cost;
    ship.needs_repair = false;
    persistLocalCampaignSave(next);
    return { ok: true, save: next };
  }

  if (action.kind === "buy_equipment") {
    if (!next.dockyard_unlocked) return { ok: false, error: "dockyard_locked" };
    const eq = catalog.equipment.find((e) => e.id === action.equipment_id);
    if (!eq || eq.hidden) return { ok: false, error: "invalid_equipment" };
    if (!next.unlocked_equipment.includes(eq.id)) return { ok: false, error: "equipment_locked" };
    const qty = action.quantity ?? 1;
    const cost = computeEquipmentPurchaseCost(eq.tp_cost) * qty;
    if (next.supply_points < cost) return { ok: false, error: "insufficient_supply" };
    next.supply_points -= cost;
    next.warehouse_equipment[eq.id] = (next.warehouse_equipment[eq.id] ?? 0) + qty;
    persistLocalCampaignSave(next);
    return { ok: true, save: next };
  }

  if (action.kind === "unlock_subsystem") {
    if (!next.dockyard_unlocked) return { ok: false, error: "dockyard_locked" };
    const ship = next.roster.find((s) => s.ship_id === action.ship_id);
    if (!ship) return { ok: false, error: "ship_not_found" };
    if (next.supply_points < CAMPAIGN_SUBSYSTEM_UNLOCK_COST) {
      return { ok: false, error: "insufficient_supply" };
    }
    if (action.category === "secondary") {
      const pkg = action.package_id as SecondaryPackage;
      if (!UNLOCKABLE_SECONDARY_PACKAGES.includes(pkg)) return { ok: false, error: "invalid_pkg" };
      if (!ship.unlocked_subsystems.secondary_packages.includes(pkg)) {
        next.supply_points -= CAMPAIGN_SUBSYSTEM_UNLOCK_COST;
        ship.unlocked_subsystems.secondary_packages.push(pkg);
      }
    } else if (action.category === "torpedo") {
      const pkg = action.package_id as TorpedoPackage;
      if (!UNLOCKABLE_TORPEDO_PACKAGES.includes(pkg)) return { ok: false, error: "invalid_pkg" };
      if (!ship.unlocked_subsystems.torpedo_packages.includes(pkg)) {
        next.supply_points -= CAMPAIGN_SUBSYSTEM_UNLOCK_COST;
        ship.unlocked_subsystems.torpedo_packages.push(pkg);
      }
    } else if (action.category === "propulsion") {
      const pkg = action.package_id as PropulsionPackage;
      if (!UNLOCKABLE_PROPULSION_PACKAGES.includes(pkg)) return { ok: false, error: "invalid_pkg" };
      if (!ship.unlocked_subsystems.propulsion_packages.includes(pkg)) {
        next.supply_points -= CAMPAIGN_SUBSYSTEM_UNLOCK_COST;
        ship.unlocked_subsystems.propulsion_packages.push(pkg);
      }
    }
    persistLocalCampaignSave(next);
    return { ok: true, save: next };
  }

  if (action.kind === "refit_ship") {
    const ship = next.roster.find((s) => s.ship_id === action.ship_id);
    if (!ship) return { ok: false, error: "ship_not_found" };
    if (ship.locked_identity && action.blueprint.name.trim() !== ship.blueprint.name.trim()) {
      return { ok: false, error: "identity_locked" };
    }
    ship.blueprint = {
      ...cloneJson(action.blueprint),
      schema_version: 2,
      campaign_slot_id: ship.slot_id,
    };
    const counts: Record<string, number> = {};
    for (const r of next.roster) {
      for (const eqId of r.blueprint.equipment_ids ?? []) {
        counts[eqId] = (counts[eqId] ?? 0) + 1;
      }
    }
    for (const [eqId, count] of Object.entries(counts)) {
      if (count > (next.warehouse_equipment[eqId] ?? 0)) {
        return { ok: false, error: "insufficient_equipment" };
      }
    }
    persistLocalCampaignSave(next);
    return { ok: true, save: next };
  }

  return { ok: false, error: "unknown_action" };
}

export function applyLocalStageVictory(
  current: CampaignSaveState,
  stage: CampaignStageDef,
  turns: number,
  vp: number,
  nowMs: number = Date.now(),
): CampaignCompleteStageResponse {
  const next = cloneJson(current);
  next.updated_at = nowMs;
  const prev = next.stages[stage.id];
  const firstClear = !prev?.completed;
  const rewards = {
    first_clear: firstClear,
    supply_awarded: 0,
    tp_cap_unlocked: null as number | null,
    dockyard_unlocked_now: false,
    hulls_unlocked: [] as string[],
    equipment_unlocked: [] as string[],
    ships_marked_damaged: [] as string[],
  };
  if (firstClear && stage.rewards) {
    if (stage.rewards.supply_points > 0) {
      next.supply_points += stage.rewards.supply_points;
      rewards.supply_awarded = stage.rewards.supply_points;
    }
    if (stage.rewards.unlock_tp_cap != null && stage.rewards.unlock_tp_cap > next.tp_cap) {
      next.tp_cap = stage.rewards.unlock_tp_cap;
      rewards.tp_cap_unlocked = stage.rewards.unlock_tp_cap;
    }
    if (stage.rewards.unlock_dockyard && !next.dockyard_unlocked) {
      next.dockyard_unlocked = true;
      rewards.dockyard_unlocked_now = true;
    }
    for (const hid of stage.rewards.unlock_hulls ?? []) {
      if (!next.unlocked_hulls.includes(hid)) {
        next.unlocked_hulls.push(hid);
        rewards.hulls_unlocked.push(hid);
      }
    }
    for (const eqId of stage.rewards.unlock_equipment ?? []) {
      if (!next.unlocked_equipment.includes(eqId)) {
        next.unlocked_equipment.push(eqId);
        rewards.equipment_unlocked.push(eqId);
      }
    }
  }
  next.stages[stage.id] = prev?.completed
    ? {
        completed: true,
        best_turns: Math.min(prev.best_turns, turns),
        best_vp: Math.max(prev.best_vp, vp),
        completed_at: prev.completed_at,
      }
    : {
        completed: true,
        best_turns: turns,
        best_vp: vp,
        completed_at: nowMs,
      };
  persistLocalCampaignSave(next);
  markCampaignStageCompleted(stage.id, turns, vp, nowMs);
  return {
    save: next,
    rewards,
    verified_turns: turns,
    verified_vp: vp,
  };
}

export async function syncCampaignWithServer(
  campaignId: string,
  catalog: CatalogData,
): Promise<{ save: CampaignSaveState; flushedProofs: number; failedProofs: number }> {
  const pending = loadPendingCampaignProofs(campaignId);
  let flushed = 0;
  const remaining: CampaignClearProof[] = [];
  let latestSave: CampaignSaveState | null = null;

  for (const proof of pending) {
    try {
      const res = await api.completeCampaignStage(campaignId, {
        stage_id: proof.stage_id,
        seed: proof.seed,
        blue_fleet: proof.blue_fleet,
        sortie_roster_ids: proof.sortie_roster_ids,
        commands: proof.commands,
      });
      latestSave = res.save;
      flushed += 1;
    } catch {
      remaining.push(proof);
    }
  }
  savePendingCampaignProofs(campaignId, remaining);

  if (!latestSave) {
    const res = await api.getCampaignSave(campaignId);
    latestSave = res.save;
  }
  persistLocalCampaignSave(latestSave);
  return { save: latestSave, flushedProofs: flushed, failedProofs: remaining.length };
}

export function loadCampaignProgress(): CampaignProgressMap {
  const store = safeStorage();
  if (!store) return {};
  try {
    const raw = store.getItem(CAMPAIGN_PROGRESS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as CampaignProgressMap;
  } catch {
    return {};
  }
}

export function markCampaignStageCompleted(
  stageId: string,
  turns: number,
  blueVp: number,
  nowMs: number = Date.now(),
): CampaignProgressMap {
  const map = loadCampaignProgress();
  const prev = map[stageId];
  const next: CampaignStageProgressEntry = prev?.completed
    ? {
        completed: true,
        best_turns: Math.min(prev.best_turns, turns),
        best_vp: Math.max(prev.best_vp, blueVp),
        completed_at: prev.completed_at,
      }
    : {
        completed: true,
        best_turns: turns,
        best_vp: blueVp,
        completed_at: nowMs,
      };
  const updated: CampaignProgressMap = { ...map, [stageId]: next };
  const store = safeStorage();
  if (store) {
    try {
      store.setItem(CAMPAIGN_PROGRESS_KEY, JSON.stringify(updated));
    } catch {
      // ignore quota errors
    }
  }
  return updated;
}

export function resetCampaignProgress(): void {
  const store = safeStorage();
  if (!store) return;
  try {
    store.removeItem(CAMPAIGN_PROGRESS_KEY);
  } catch {
    // ignore storage errors
  }
}

export function isCampaignStageUnlocked(
  stage: Pick<CampaignStageDef, "prerequisite_stage_ids" | "placeholder_locked">,
  progress: CampaignProgressMap,
): boolean {
  if (stage.placeholder_locked) return false;
  return stage.prerequisite_stage_ids.every((pid) => Boolean(progress[pid]?.completed));
}

export function getNextCampaignStage(
  stages: CampaignStageDef[],
  currentStage: CampaignStageDef,
  progress: CampaignProgressMap,
): CampaignStageDef | null {
  const seriesStages = stages
    .filter((s) => s.campaign_id === currentStage.campaign_id)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const curIdx = seriesStages.findIndex((s) => s.id === currentStage.id);
  if (curIdx < 0) return null;
  for (let i = curIdx + 1; i < seriesStages.length; i++) {
    const candidate = seriesStages[i];
    if (isCampaignStageUnlocked(candidate, progress)) {
      return candidate;
    }
  }
  return null;
}

export function cloneStageDefaultFleet(stage: CampaignStageDef): ShipBlueprintConfig[] {
  return stage.initial_blue_fleet.map((slot) => ({
    ...(JSON.parse(JSON.stringify(slot.blueprint)) as ShipBlueprintConfig),
    campaign_slot_id: slot.slot_id,
  }));
}

function readDraftMap(): CampaignDraftMap {
  const store = safeStorage();
  if (!store) return {};
  try {
    const raw = store.getItem(CAMPAIGN_DRAFTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as CampaignDraftMap;
  } catch {
    return {};
  }
}

function writeDraftMap(map: CampaignDraftMap): void {
  const store = safeStorage();
  if (!store) return;
  try {
    store.setItem(CAMPAIGN_DRAFTS_KEY, JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

export function loadCampaignStageFleet(stage: CampaignStageDef): ShipBlueprintConfig[] {
  const drafts = readDraftMap();
  const saved = drafts[stage.id];
  if (!saved || !isSchemaV2Ships(saved)) {
    return cloneStageDefaultFleet(stage);
  }
  const knownSlotIds = new Set(stage.initial_blue_fleet.map((s) => s.slot_id));
  const seenSlots = new Set<string>();
  for (const s of saved) {
    if (s.campaign_slot_id != null) {
      if (!knownSlotIds.has(s.campaign_slot_id) || seenSlots.has(s.campaign_slot_id)) {
        return cloneStageDefaultFleet(stage);
      }
      seenSlots.add(s.campaign_slot_id);
    }
  }
  for (const slot of stage.initial_blue_fleet) {
    const canRemove = slot.removable ?? stage.rules.allow_remove_ships;
    if (!canRemove && !seenSlots.has(slot.slot_id)) {
      return cloneStageDefaultFleet(stage);
    }
  }
  return JSON.parse(JSON.stringify(saved)) as ShipBlueprintConfig[];
}

export function saveCampaignStageFleet(stageId: string, ships: ShipBlueprintConfig[]): void {
  const drafts = readDraftMap();
  drafts[stageId] = JSON.parse(JSON.stringify(ships)) as ShipBlueprintConfig[];
  writeDraftMap(drafts);
}

export function resetCampaignStageFleet(stage: CampaignStageDef): ShipBlueprintConfig[] {
  const drafts = readDraftMap();
  delete drafts[stage.id];
  writeDraftMap(drafts);
  return cloneStageDefaultFleet(stage);
}

export function getAllowedHullsForNewCampaignShip(
  hulls: HullDef[],
  rules: CampaignStageRules,
): HullDef[] {
  const classOrder: Record<string, number> = {
    BB: 0,
    BC: 1,
    CA: 2,
    CL: 3,
    DD: 4,
    CV: 5,
    Merchant: 6,
  };
  return hulls
    .filter((h) => {
      if (h.ship_class === "Merchant" || h.hidden || h.campaign_only) return false;
      if (rules.allowed_new_hulls.length > 0 && !rules.allowed_new_hulls.includes(h.id)) {
        return false;
      }
      if (
        rules.allowed_new_classes.length > 0 &&
        !rules.allowed_new_classes.includes(h.ship_class)
      ) {
        return false;
      }
      if (
        rules.allowed_new_nations.length > 0 &&
        !rules.allowed_new_nations.some(
          (n) => n.toUpperCase() === (h.nation ?? "").toUpperCase(),
        )
      ) {
        return false;
      }
      return true;
    })
    .sort((a, b) => {
      const ca = classOrder[a.ship_class] ?? 9;
      const cb = classOrder[b.ship_class] ?? 9;
      if (ca !== cb) return ca - cb;
      const na = a.nation ?? "";
      const nb = b.nation ?? "";
      if (na !== nb) return na.localeCompare(nb);
      return a.id.localeCompare(b.id);
    });
}

export interface CampaignEquipmentPermission {
  allowed: boolean;
  reason: "stage" | "new_ship" | null;
}

export function checkCampaignEquipmentPermission(
  rules: CampaignStageRules,
  eqId: string,
  isNewShip: boolean,
): CampaignEquipmentPermission {
  if (rules.forbidden_equipment.includes(eqId)) {
    return { allowed: false, reason: "stage" };
  }
  if (rules.allowed_equipment !== null) {
    const inheritStageWhitelist = !isNewShip || rules.new_ship_allowed_equipment === null;
    if (inheritStageWhitelist && !rules.allowed_equipment.includes(eqId)) {
      return { allowed: false, reason: "stage" };
    }
  }
  if (isNewShip) {
    if (rules.new_ship_forbidden_equipment.includes(eqId)) {
      return { allowed: false, reason: "new_ship" };
    }
    if (
      rules.new_ship_allowed_equipment !== null &&
      !rules.new_ship_allowed_equipment.includes(eqId)
    ) {
      return { allowed: false, reason: "new_ship" };
    }
  }
  return { allowed: true, reason: null };
}
