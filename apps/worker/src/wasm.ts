import {
  initSync,
  get_catalog_json,
  validate_ship_json,
  validate_fleet_json,
  validate_campaign_fleet_json,
  compute_ballistics_json,
  WasmBattleEngine,
} from "../../../packages/som-wasm-pkg/som_wasm.js";
import wasmModule from "../../../packages/som-wasm-pkg/som_wasm_bg.wasm";

let initialized = false;

export function ensureWasm(): void {
  if (!initialized) {
    initSync({ module: wasmModule });
    initialized = true;
  }
}

export interface ValidateFleetResult {
  ok: boolean;
  total_tp?: number;
  message?: string;
}

export function validateFleet(fleet: unknown, tpBudget: number): ValidateFleetResult {
  ensureWasm();
  const raw = validate_fleet_json(JSON.stringify(fleet), tpBudget);
  return JSON.parse(raw) as ValidateFleetResult;
}

export {
  get_catalog_json,
  validate_ship_json,
  validate_fleet_json,
  validate_campaign_fleet_json,
  compute_ballistics_json,
  WasmBattleEngine,
};
