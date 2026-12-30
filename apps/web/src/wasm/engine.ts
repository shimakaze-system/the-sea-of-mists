import init, {
  compute_ballistics_json,
  get_catalog_json,
  validate_campaign_fleet_json,
  validate_fleet_json,
  validate_ship_json,
  WasmBattleEngine,
} from "@som/wasm/som_wasm.js";
import type {
  BallisticsResult,
  CatalogData,
  ShipBlueprintConfig,
  ValidatedShipDesign,
} from "@som/protocol";

let initPromise: Promise<void> | null = null;
let cachedCatalog: CatalogData | null = null;

export async function initWasm(): Promise<void> {
  if (!initPromise) {
    initPromise = init().then(() => {
      cachedCatalog = null;
    });
  }
  await initPromise;
}

export function getCatalog(): CatalogData {
  if (!cachedCatalog) {
    cachedCatalog = JSON.parse(get_catalog_json()) as CatalogData;
  }
  return cachedCatalog;
}

export interface ValidateShipResult {
  ok: boolean;
  design?: ValidatedShipDesign;
  error?: unknown;
  message?: string;
}

export interface ValidateFleetResult {
  ok: boolean;
  total_tp?: number;
  designs?: ValidatedShipDesign[];
  error?: unknown;
  message?: string;
}

export function validateShip(cfg: ShipBlueprintConfig): ValidateShipResult {
  return JSON.parse(validate_ship_json(JSON.stringify(cfg))) as ValidateShipResult;
}

export function validateFleet(
  fleet: ShipBlueprintConfig[],
  tpBudget: number,
): ValidateFleetResult {
  return JSON.parse(validate_fleet_json(JSON.stringify(fleet), tpBudget)) as ValidateFleetResult;
}

export function validateCampaignFleet(
  stageId: string,
  fleet: ShipBlueprintConfig[],
): ValidateFleetResult {
  return JSON.parse(
    validate_campaign_fleet_json(stageId, JSON.stringify(fleet)),
  ) as ValidateFleetResult;
}

export function computeBallistics(
  gunId: string,
  beltMm: number,
  deckMm: number,
  turretMm = 0,
  armorScheme?: string,
): BallisticsResult {
  return JSON.parse(
    compute_ballistics_json(gunId, beltMm, deckMm, turretMm, armorScheme),
  ) as BallisticsResult;
}

export { WasmBattleEngine };
