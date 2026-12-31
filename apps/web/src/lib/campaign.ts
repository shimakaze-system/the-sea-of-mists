import type {
  CampaignStageDef,
  CampaignStageRules,
  HullDef,
  ShipBlueprintConfig,
} from "@som/protocol";
import { isSchemaV2Ships } from "./storage";

export const CAMPAIGN_PROGRESS_KEY = "som_campaign_progress_v1";
export const CAMPAIGN_DRAFTS_KEY = "som_campaign_draft_fleets_v1";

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
  stage: Pick<CampaignStageDef, "prerequisite_stage_ids">,
  progress: CampaignProgressMap,
): boolean {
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
      if (h.ship_class === "Merchant" || h.hidden) return false;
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
