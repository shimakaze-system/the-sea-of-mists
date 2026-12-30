//! `wasm-bindgen` bridge exposing `som-core` to both Cloudflare Workers Durable Objects
//! and the browser (local PvE, real-time fleet refit validation, ballistics preview, replay player).

use serde::Serialize;
use som_core::ballistics::{
    base_range_accuracy, compute_ballistics, compute_immunity_zone, evaluate_armor_zone,
    ArmorZoneResult,
};
use som_core::bot;
use som_core::campaign::{validate_campaign_fleet, CampaignDef, CampaignStageDef};
use som_core::data::{ClassRedline, EquipmentDef, GunDef, HullDef, ScenarioDef, TorpedoDef};
use som_core::engine::{BattleEngine, EngineSnapshot};
use som_core::model::{EmergencyOrder, Phase, TurnOrders};
use som_core::refit::{
    iron_mist_sample_fleet, km_raider_squadron_fleet, mn_force_de_raid_fleet,
    swift_shadow_sample_fleet, usn_battle_fleet, validate_fleet, validate_ship_design,
    ShipBlueprintConfig,
};
use som_core::DataRegistry;
use wasm_bindgen::prelude::*;

fn load_reg() -> Result<DataRegistry, JsValue> {
    DataRegistry::load_default().map_err(|e| JsValue::from_str(&e))
}

fn to_js_err(msg: impl std::fmt::Display) -> JsValue {
    JsValue::from_str(&msg.to_string())
}

#[derive(Serialize)]
struct PresetFleet {
    id: &'static str,
    tp_budget: u32,
    ships: Vec<ShipBlueprintConfig>,
}

#[derive(Serialize)]
struct MapPresetDef {
    id: &'static str,
    ranked_pool: bool,
}

#[derive(Serialize)]
struct TimeScheduleDef {
    id: &'static str,
}

#[derive(Serialize)]
struct CatalogExport {
    guns: Vec<GunDef>,
    torpedoes: Vec<TorpedoDef>,
    redlines: Vec<ClassRedline>,
    hulls: Vec<HullDef>,
    equipment: Vec<EquipmentDef>,
    scenarios: Vec<ScenarioDef>,
    campaigns: Vec<CampaignDef>,
    campaign_stages: Vec<CampaignStageDef>,
    presets: Vec<PresetFleet>,
    map_presets: Vec<MapPresetDef>,
    time_schedules: Vec<TimeScheduleDef>,
}

#[wasm_bindgen]
pub fn get_catalog_json() -> Result<String, JsValue> {
    let reg = load_reg()?;
    let mut campaigns: Vec<CampaignDef> = reg.campaigns.into_values().collect();
    campaigns.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
    let mut campaign_stages: Vec<CampaignStageDef> = reg.campaign_stages.into_values().collect();
    campaign_stages.sort_by(|a, b| {
        a.campaign_id
            .cmp(&b.campaign_id)
            .then_with(|| a.order.cmp(&b.order))
            .then_with(|| a.id.cmp(&b.id))
    });
    let catalog = CatalogExport {
        guns: reg.guns.into_values().collect(),
        torpedoes: reg.torpedoes.into_values().collect(),
        redlines: reg.redlines.into_values().collect(),
        hulls: reg.hulls.into_values().collect(),
        equipment: reg.equipment.into_values().collect(),
        scenarios: reg.scenarios.into_values().collect(),
        campaigns,
        campaign_stages,
        presets: vec![
            PresetFleet {
                id: "rn_home_fleet",
                tp_budget: 1000,
                ships: iron_mist_sample_fleet(),
            },
            PresetFleet {
                id: "ijn_combined_fleet",
                tp_budget: 1000,
                ships: swift_shadow_sample_fleet(),
            },
            PresetFleet {
                id: "usn_battle_fleet",
                tp_budget: 1000,
                ships: usn_battle_fleet(),
            },
            PresetFleet {
                id: "km_raider_squadron",
                tp_budget: 600,
                ships: km_raider_squadron_fleet(),
            },
            PresetFleet {
                id: "mn_force_de_raid",
                tp_budget: 600,
                ships: mn_force_de_raid_fleet(),
            },
        ],
        map_presets: som_core::terrain::MAP_PRESET_IDS
            .iter()
            .map(|id| MapPresetDef {
                id,
                ranked_pool: som_core::terrain::RANKED_MAP_PRESET_IDS.contains(id),
            })
            .collect(),
        time_schedules: som_core::data::TIME_SCHEDULE_IDS
            .iter()
            .map(|id| TimeScheduleDef { id })
            .collect(),
    };
    serde_json::to_string(&catalog).map_err(to_js_err)
}

#[wasm_bindgen]
pub fn validate_ship_json(cfg_json: &str) -> Result<String, JsValue> {
    let reg = load_reg()?;
    let cfg: ShipBlueprintConfig = serde_json::from_str(cfg_json).map_err(to_js_err)?;
    match validate_ship_design(&reg, &cfg) {
        Ok(design) => serde_json::to_string(&serde_json::json!({
            "ok": true,
            "design": design,
        }))
        .map_err(to_js_err),
        Err(err) => serde_json::to_string(&serde_json::json!({
            "ok": false,
            "error": err,
            "message": err.to_string(),
        }))
        .map_err(to_js_err),
    }
}

#[wasm_bindgen]
pub fn validate_fleet_json(fleet_json: &str, tp_budget: u32) -> Result<String, JsValue> {
    let reg = load_reg()?;
    let cfgs: Vec<ShipBlueprintConfig> = serde_json::from_str(fleet_json).map_err(to_js_err)?;
    match validate_fleet(&reg, &cfgs, tp_budget) {
        Ok(designs) => {
            let total_tp: u32 = designs.iter().map(|d| d.total_tp).sum();
            serde_json::to_string(&serde_json::json!({
                "ok": true,
                "total_tp": total_tp,
                "designs": designs,
            }))
            .map_err(to_js_err)
        }
        Err(err) => serde_json::to_string(&serde_json::json!({
            "ok": false,
            "error": err,
            "message": err.to_string(),
        }))
        .map_err(to_js_err),
    }
}

#[wasm_bindgen]
pub fn validate_campaign_fleet_json(stage_id: &str, fleet_json: &str) -> Result<String, JsValue> {
    let reg = load_reg()?;
    let cfgs: Vec<ShipBlueprintConfig> = serde_json::from_str(fleet_json).map_err(to_js_err)?;
    match validate_campaign_fleet(&reg, stage_id, &cfgs) {
        Ok(designs) => {
            let total_tp: u32 = designs.iter().map(|d| d.total_tp).sum();
            serde_json::to_string(&serde_json::json!({
                "ok": true,
                "total_tp": total_tp,
                "designs": designs,
            }))
            .map_err(to_js_err)
        }
        Err(err) => serde_json::to_string(&serde_json::json!({
            "ok": false,
            "error": err,
            "message": err.to_string(),
        }))
        .map_err(to_js_err),
    }
}

#[derive(Serialize)]
struct BallisticRow {
    range_hex: u32,
    striking_vel_mps: f64,
    angle_of_fall_deg: f64,
    belt_pen_mm: f64,
    deck_pen_mm: f64,
    turret_pen_mm: f64,
    base_acc: f64,
    zone: &'static str,
    turret_pen: bool,
}

#[wasm_bindgen]
pub fn compute_ballistics_json(
    gun_id: &str,
    belt_mm: f64,
    deck_mm: f64,
    turret_mm: f64,
    armor_scheme: Option<String>,
) -> Result<String, JsValue> {
    let reg = load_reg()?;
    let gun = reg.gun(gun_id).map_err(to_js_err)?;
    let (belt_mult, turret_mult) = match armor_scheme.as_deref() {
        Some("AllOrNothing") => som_core::combat::armor_scheme_mults(
            som_core::refit::ArmorScheme::AllOrNothing,
        ),
        Some("Distributed") => som_core::combat::armor_scheme_mults(
            som_core::refit::ArmorScheme::Distributed,
        ),
        _ => (1.0, 1.0),
    };
    let eff_belt = belt_mm * belt_mult;
    let raw_turret = if turret_mm > 0.0 { turret_mm } else { belt_mm * 0.9 };
    let eff_turret = raw_turret * turret_mult;
    let iz = compute_immunity_zone(gun, eff_belt, deck_mm);
    let turret_iz = som_core::ballistics::compute_turret_immunity_zone(gun, eff_turret);
    let mut rows = Vec::new();
    for r in (2..=gun.max_range_hex).step_by(2) {
        let b = compute_ballistics(gun, r);
        let z = match evaluate_armor_zone(gun, r, eff_belt, deck_mm, 0.94) {
            ArmorZoneResult::BeltPenetrated => "belt_pen",
            ArmorZoneResult::DeckPenetrated => "deck_pen",
            ArmorZoneResult::Immune => "immune",
        };
        let turret_pen = som_core::ballistics::evaluate_turret_zone(gun, r, eff_turret, 0.94)
            != ArmorZoneResult::Immune;
        rows.push(BallisticRow {
            range_hex: r,
            striking_vel_mps: b.striking_vel_mps,
            angle_of_fall_deg: b.angle_of_fall_deg,
            belt_pen_mm: b.belt_pen_mm,
            deck_pen_mm: b.deck_pen_mm,
            turret_pen_mm: b.turret_pen_mm,
            base_acc: base_range_accuracy(gun, r),
            zone: z,
            turret_pen,
        });
    }
    serde_json::to_string(&serde_json::json!({
        "gun_id": gun_id,
        "belt_mm": belt_mm,
        "deck_mm": deck_mm,
        "turret_mm": raw_turret,
        "armor_scheme": armor_scheme,
        "immunity_zone": iz,
        "turret_immunity_zone": turret_iz,
        "rows": rows,
    }))
    .map_err(to_js_err)
}

#[wasm_bindgen]
pub struct WasmBattleEngine {
    inner: BattleEngine,
}

#[wasm_bindgen]
impl WasmBattleEngine {
    #[wasm_bindgen(constructor)]
    pub fn new(
        scenario_id: &str,
        blue_fleet_json: &str,
        red_fleet_json: &str,
        tp_budget: u32,
        seed_str: &str,
    ) -> Result<WasmBattleEngine, JsValue> {
        let reg = load_reg()?;
        let blue: Vec<ShipBlueprintConfig> =
            serde_json::from_str(blue_fleet_json).map_err(to_js_err)?;
        let red: Vec<ShipBlueprintConfig> =
            serde_json::from_str(red_fleet_json).map_err(to_js_err)?;
        let seed: u64 = seed_str.parse().unwrap_or(2026);
        let engine = BattleEngine::new_with_budgets(
            reg,
            scenario_id,
            &blue,
            &red,
            tp_budget,
            tp_budget,
            seed,
        )
        .map_err(to_js_err)?;
        Ok(Self { inner: engine })
    }

    pub fn new_with_options(
        scenario_id: &str,
        blue_fleet_json: &str,
        red_fleet_json: &str,
        tp_budget: u32,
        seed_str: &str,
        map_id: &str,
        time_schedule_id: &str,
    ) -> Result<WasmBattleEngine, JsValue> {
        let reg = load_reg()?;
        let blue: Vec<ShipBlueprintConfig> =
            serde_json::from_str(blue_fleet_json).map_err(to_js_err)?;
        let red: Vec<ShipBlueprintConfig> =
            serde_json::from_str(red_fleet_json).map_err(to_js_err)?;
        let seed: u64 = seed_str.parse().unwrap_or(2026);
        let engine = BattleEngine::new_with_options(
            reg,
            scenario_id,
            &blue,
            &red,
            tp_budget,
            tp_budget,
            seed,
            if map_id.is_empty() { None } else { Some(map_id) },
            if time_schedule_id.is_empty() {
                None
            } else {
                Some(time_schedule_id)
            },
        )
        .map_err(to_js_err)?;
        Ok(Self { inner: engine })
    }

    pub fn new_campaign(
        stage_id: &str,
        blue_fleet_json: &str,
        seed_str: &str,
    ) -> Result<WasmBattleEngine, JsValue> {
        let reg = load_reg()?;
        let blue: Vec<ShipBlueprintConfig> =
            serde_json::from_str(blue_fleet_json).map_err(to_js_err)?;
        let seed: u64 = seed_str.parse().unwrap_or(2026);
        let engine = BattleEngine::new_campaign(reg, stage_id, &blue, seed).map_err(to_js_err)?;
        Ok(Self { inner: engine })
    }

    pub fn from_snapshot(snapshot_json: &str) -> Result<WasmBattleEngine, JsValue> {
        let reg = load_reg()?;
        let snap: EngineSnapshot = serde_json::from_str(snapshot_json).map_err(to_js_err)?;
        let engine = BattleEngine::from_snapshot(reg, snap).map_err(to_js_err)?;
        Ok(Self { inner: engine })
    }

    pub fn to_snapshot(&self) -> Result<String, JsValue> {
        serde_json::to_string(&self.inner.to_snapshot()).map_err(to_js_err)
    }

    pub fn phase_json(&self) -> Result<String, JsValue> {
        let phase = self.inner.phase();
        let (pending_sides, pulse) = match phase {
            Phase::InterruptPause {
                pulse,
                pending_sides,
            } => (Some(*pending_sides), Some(*pulse)),
            Phase::Resolving { pulse } => (None, Some(*pulse)),
            _ => (None, None),
        };
        serde_json::to_string(&serde_json::json!({
            "phase": phase,
            "turn": self.inner.state.turn,
            "pulse": pulse,
            "pending_sides": pending_sides,
            "interrupt_post_gunnery": self.inner.state.interrupt_post_gunnery,
        }))
        .map_err(to_js_err)
    }

    pub fn submit_orders(&mut self, side: usize, orders_json: &str) -> Result<(), JsValue> {
        let orders: TurnOrders = serde_json::from_str(orders_json).map_err(to_js_err)?;
        self.inner.submit_orders(side, orders).map_err(to_js_err)
    }

    pub fn submit_interrupt_orders(
        &mut self,
        side: usize,
        orders_json: &str,
    ) -> Result<(), JsValue> {
        let orders: Vec<EmergencyOrder> = serde_json::from_str(orders_json).map_err(to_js_err)?;
        self.inner
            .submit_interrupt_orders(side, orders)
            .map_err(to_js_err)
    }

    pub fn step(&mut self) -> Result<String, JsValue> {
        self.inner.step().map_err(to_js_err)?;
        self.phase_json()
    }

    pub fn view_for(&self, side: usize) -> Result<String, JsValue> {
        if side > 1 {
            return Err(JsValue::from_str("side must be 0 or 1"));
        }
        serde_json::to_string(&self.inner.view_for(side)).map_err(to_js_err)
    }

    pub fn god_view(&self) -> Result<String, JsValue> {
        serde_json::to_string(&self.inner.god_view()).map_err(to_js_err)
    }

    pub fn plan_bot_orders(&self, side: usize) -> Result<String, JsValue> {
        if side > 1 {
            return Err(JsValue::from_str("side must be 0 or 1"));
        }
        serde_json::to_string(&bot::plan_orders(&self.inner, side)).map_err(to_js_err)
    }

    pub fn respond_bot_interrupt(&self, side: usize) -> Result<String, JsValue> {
        if side > 1 {
            return Err(JsValue::from_str("side must be 0 or 1"));
        }
        serde_json::to_string(&bot::respond_interrupt(&self.inner, side)).map_err(to_js_err)
    }
}
