import type { CatalogData, ShipBlueprintConfig } from "@som/protocol";
import {
  WasmBattleEngine,
  ensureWasm,
  get_catalog_json,
  validate_campaign_fleet_json,
  validate_ship_json,
} from "../wasm";
import type { CampaignWasmAdapter } from "./service";

let cachedCatalog: CatalogData | null = null;

export const workerCampaignWasmAdapter: CampaignWasmAdapter = {
  getCatalog(): CatalogData {
    ensureWasm();
    if (!cachedCatalog) {
      cachedCatalog = JSON.parse(get_catalog_json()) as CatalogData;
    }
    return cachedCatalog;
  },
  validateShip(blueprint: ShipBlueprintConfig) {
    ensureWasm();
    return JSON.parse(validate_ship_json(JSON.stringify(blueprint))) as {
      ok: boolean;
      message?: string;
    };
  },
  validateCampaignFleet(stageId: string, blueFleet: ShipBlueprintConfig[]) {
    ensureWasm();
    return JSON.parse(
      validate_campaign_fleet_json(stageId, JSON.stringify(blueFleet)),
    ) as { ok: boolean; message?: string };
  },
  newCampaignEngine(stageId: string, blueFleet: ShipBlueprintConfig[], seed: string) {
    ensureWasm();
    return WasmBattleEngine.new_campaign(stageId, JSON.stringify(blueFleet), seed);
  },
};
