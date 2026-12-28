//! Strongly-typed TOML data registry with built-in defaults (`include_str!`)
//! and runtime override loading support.

use std::collections::BTreeMap;

use crate::hex::Facing;
use crate::toml_lite::{
    parse_toml, req_bool, req_f64, req_str, req_str_array, req_u32, req_u8,
};

#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum ShipClass {
    BB,
    BC,
    CA,
    CL,
    DD,
    CV,
}

impl ShipClass {
    pub fn parse(s: &str) -> Result<Self, String> {
        match s {
            "BB" => Ok(ShipClass::BB),
            "BC" => Ok(ShipClass::BC),
            "CA" => Ok(ShipClass::CA),
            "CL" => Ok(ShipClass::CL),
            "DD" => Ok(ShipClass::DD),
            "CV" => Ok(ShipClass::CV),
            other => Err(format!("unknown ship_class '{other}'")),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            ShipClass::BB => "BB",
            ShipClass::BC => "BC",
            ShipClass::CA => "CA",
            ShipClass::CL => "CL",
            ShipClass::DD => "DD",
            ShipClass::CV => "CV",
        }
    }

    pub const fn is_capital_or_cv(self) -> bool {
        matches!(self, ShipClass::BB | ShipClass::BC | ShipClass::CV)
    }

    pub const fn default_turn_interval_pulses(self) -> u8 {
        match self {
            ShipClass::DD => 3,
            ShipClass::CL => 4,
            ShipClass::CA => 5,
            ShipClass::BB | ShipClass::BC | ShipClass::CV => 6,
        }
    }

    pub const fn default_rudder_lag_pulses(self) -> u8 {
        match self {
            ShipClass::DD => 0,
            ShipClass::CL | ShipClass::CA => 1,
            ShipClass::BB | ShipClass::BC | ShipClass::CV => 2,
        }
    }

    pub const fn severe_turn_penalty_pulses(self) -> u8 {
        match self {
            ShipClass::DD | ShipClass::CL | ShipClass::CA => 2,
            ShipClass::BB | ShipClass::BC | ShipClass::CV => 4,
        }
    }
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum WeatherKind {
    Clear,
    LightMist,
    DenseFog,
    Rain,
    Rough,
    Night,
}

impl WeatherKind {
    pub fn parse(s: &str) -> Result<Self, String> {
        match s {
            "Clear" => Ok(WeatherKind::Clear),
            "LightMist" => Ok(WeatherKind::LightMist),
            "DenseFog" => Ok(WeatherKind::DenseFog),
            "Rain" => Ok(WeatherKind::Rain),
            "Rough" => Ok(WeatherKind::Rough),
            "Night" => Ok(WeatherKind::Night),
            other => Err(format!("unknown weather '{other}'")),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            WeatherKind::Clear => "Clear",
            WeatherKind::LightMist => "LightMist",
            WeatherKind::DenseFog => "DenseFog",
            WeatherKind::Rain => "Rain",
            WeatherKind::Rough => "Rough",
            WeatherKind::Night => "Night",
        }
    }
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum EquipmentEffect {
    MeteorologicalStation,
    AntiFlashDoors,
    EnhancedFireControl,
    CatapultFloatplane,
    HeavySmokeGenerator,
    DeckTorpedoReload,
    EnhancedIllumination,
    TorpedoBulge,
}

impl EquipmentEffect {
    pub fn parse(s: &str) -> Result<Self, String> {
        match s {
            "meteorological_station" => Ok(Self::MeteorologicalStation),
            "anti_flash_doors" => Ok(Self::AntiFlashDoors),
            "enhanced_fire_control" => Ok(Self::EnhancedFireControl),
            "catapult_floatplane" => Ok(Self::CatapultFloatplane),
            "heavy_smoke_generator" => Ok(Self::HeavySmokeGenerator),
            "deck_torpedo_reload" => Ok(Self::DeckTorpedoReload),
            "enhanced_illumination" => Ok(Self::EnhancedIllumination),
            "torpedo_bulge" => Ok(Self::TorpedoBulge),
            other => Err(format!("unknown equipment effect '{other}'")),
        }
    }
}

#[derive(Clone, Debug)]
pub struct GunDef {
    pub id: String,
    pub name: String,
    pub caliber_mm: f64,
    pub shell_mass_kg: f64,
    pub muzzle_vel_mps: f64,
    pub drag_coeff: f64,
    pub krupp_factor: f64,
    pub max_range_hex: u32,
    pub base_acc_near: f64,
    pub base_acc_mid: f64,
    pub base_acc_far: f64,
    pub ap_damage: f64,
    pub he_damage: f64,
    pub he_fire_chance: f64,
    pub reload_turns: u8,
    pub shots_per_barrel: u32,
    pub is_heavy: bool,
}

#[derive(Clone, Debug)]
pub struct TorpedoDef {
    pub id: String,
    pub name: String,
    pub speed_hex_per_turn: u8,
    pub range_hex: u32,
    pub damage_structure: f64,
    pub damage_buoyancy: f64,
    pub crit_chance: f64,
}

#[derive(Clone, Debug)]
pub struct ClassRedline {
    pub ship_class: ShipClass,
    pub caliber_min_mm: f64,
    pub caliber_max_mm: f64,
    pub belt_max_mm: f64,
    pub deck_max_mm: f64,
    pub max_speed_hex: u8,
    pub equipment_slots: u8,
    pub min_turn_interval_pulses: u8,
    pub rudder_lag_pulses: u8,
    pub severe_turn_penalty_pulses: u8,
}

#[derive(Clone, Debug)]
pub struct HullDef {
    pub id: String,
    pub name: String,
    pub ship_class: ShipClass,
    pub base_tp: u32,
    pub tonnage: u32,
    pub max_speed_hex: u8,
    pub cruise_knots: f64,
    pub turn_interval_pulses: u8,
    pub rudder_lag_pulses: u8,
    pub structure: f64,
    pub buoyancy: f64,
    pub belt_armor_mm: f64,
    pub deck_armor_mm: f64,
    pub torpedo_defense: f64,
    pub main_gun_id: String,
    pub fore_turrets: u32,
    pub aft_turrets: u32,
    pub barrels_per_turret: u32,
    pub secondary_gun_id: String,
    pub secondary_barrels: u32,
    pub torpedo_id: String,
    pub torpedo_tubes: u32,
    pub torpedo_salvos: u8,
    pub aa_rating: f64,
    pub floatplanes: u8,
    pub carrier_recon_flights: u8,
    pub carrier_torpedo_flights: u8,
    pub carrier_fighter_flights: u8,
    pub smoke_charges: u8,
    pub default_flash_protection: bool,
    pub size_spot_mod: f64,
    pub equipment_slots: u8,
    pub max_refit_points: u32,
}

#[derive(Clone, Debug)]
pub struct EquipmentDef {
    pub id: String,
    pub name: String,
    pub tp_cost: u32,
    pub allowed_classes: Vec<ShipClass>,
    pub effect: EquipmentEffect,
}

#[derive(Clone, Debug)]
pub struct WeatherKeyframe {
    pub turn: u32,
    pub weather: WeatherKind,
}

#[derive(Clone, Debug)]
pub struct ScenarioDef {
    pub id: String,
    pub name: String,
    pub map_width: i32,
    pub map_height: i32,
    pub turn_limit: u32,
    pub tp_budget: u32,
    pub wind_dir: Facing,
    pub wind_strength: u8,
    pub objective_vp_per_turn: u32,
    pub weather_schedule: Vec<WeatherKeyframe>,
}

#[derive(Clone, Debug)]
pub struct DataRegistry {
    pub guns: BTreeMap<String, GunDef>,
    pub torpedoes: BTreeMap<String, TorpedoDef>,
    pub redlines: BTreeMap<ShipClass, ClassRedline>,
    pub hulls: BTreeMap<String, HullDef>,
    pub equipment: BTreeMap<String, EquipmentDef>,
    pub scenarios: BTreeMap<String, ScenarioDef>,
}

pub const DEFAULT_WEAPONS_TOML: &str = include_str!("../../../data/weapons.toml");
pub const DEFAULT_HULLS_TOML: &str = include_str!("../../../data/hulls.toml");
pub const DEFAULT_EQUIPMENT_TOML: &str = include_str!("../../../data/equipment.toml");
pub const DEFAULT_SCENARIOS_TOML: &str = include_str!("../../../data/scenarios.toml");

impl DataRegistry {
    pub fn load_default() -> Result<Self, String> {
        Self::from_toml_strs(
            DEFAULT_WEAPONS_TOML,
            DEFAULT_HULLS_TOML,
            DEFAULT_EQUIPMENT_TOML,
            DEFAULT_SCENARIOS_TOML,
        )
    }

    pub fn from_toml_strs(
        weapons_toml: &str,
        hulls_toml: &str,
        equipment_toml: &str,
        scenarios_toml: &str,
    ) -> Result<Self, String> {
        let wdoc = parse_toml(weapons_toml)?;
        let hdoc = parse_toml(hulls_toml)?;
        let edoc = parse_toml(equipment_toml)?;
        let sdoc = parse_toml(scenarios_toml)?;

        let mut guns = BTreeMap::new();
        for t in wdoc.get_array("gun") {
            let g = GunDef {
                id: req_str(t, "id")?,
                name: req_str(t, "name")?,
                caliber_mm: req_f64(t, "caliber_mm")?,
                shell_mass_kg: req_f64(t, "shell_mass_kg")?,
                muzzle_vel_mps: req_f64(t, "muzzle_vel_mps")?,
                drag_coeff: req_f64(t, "drag_coeff")?,
                krupp_factor: req_f64(t, "krupp_factor")?,
                max_range_hex: req_u32(t, "max_range_hex")?,
                base_acc_near: req_f64(t, "base_acc_near")?,
                base_acc_mid: req_f64(t, "base_acc_mid")?,
                base_acc_far: req_f64(t, "base_acc_far")?,
                ap_damage: req_f64(t, "ap_damage")?,
                he_damage: req_f64(t, "he_damage")?,
                he_fire_chance: req_f64(t, "he_fire_chance")?,
                reload_turns: req_u8(t, "reload_turns")?,
                shots_per_barrel: req_u32(t, "shots_per_barrel")?,
                is_heavy: req_bool(t, "is_heavy")?,
            };
            guns.insert(g.id.clone(), g);
        }

        let mut torpedoes = BTreeMap::new();
        for t in wdoc.get_array("torpedo") {
            let td = TorpedoDef {
                id: req_str(t, "id")?,
                name: req_str(t, "name")?,
                speed_hex_per_turn: req_u8(t, "speed_hex_per_turn")?,
                range_hex: req_u32(t, "range_hex")?,
                damage_structure: req_f64(t, "damage_structure")?,
                damage_buoyancy: req_f64(t, "damage_buoyancy")?,
                crit_chance: req_f64(t, "crit_chance")?,
            };
            torpedoes.insert(td.id.clone(), td);
        }

        let mut redlines = BTreeMap::new();
        for t in hdoc.get_array("class_redline") {
            let r = ClassRedline {
                ship_class: ShipClass::parse(&req_str(t, "ship_class")?)?,
                caliber_min_mm: req_f64(t, "caliber_min_mm")?,
                caliber_max_mm: req_f64(t, "caliber_max_mm")?,
                belt_max_mm: req_f64(t, "belt_max_mm")?,
                deck_max_mm: req_f64(t, "deck_max_mm")?,
                max_speed_hex: req_u8(t, "max_speed_hex")?,
                equipment_slots: req_u8(t, "equipment_slots")?,
                min_turn_interval_pulses: req_u8(t, "min_turn_interval_pulses")?,
                rudder_lag_pulses: req_u8(t, "rudder_lag_pulses")?,
                severe_turn_penalty_pulses: req_u8(t, "severe_turn_penalty_pulses")?,
            };
            redlines.insert(r.ship_class, r);
        }

        let mut hulls = BTreeMap::new();
        for t in hdoc.get_array("hull") {
            let h = HullDef {
                id: req_str(t, "id")?,
                name: req_str(t, "name")?,
                ship_class: ShipClass::parse(&req_str(t, "ship_class")?)?,
                base_tp: req_u32(t, "base_tp")?,
                tonnage: req_u32(t, "tonnage")?,
                max_speed_hex: req_u8(t, "max_speed_hex")?,
                cruise_knots: req_f64(t, "cruise_knots")?,
                turn_interval_pulses: req_u8(t, "turn_interval_pulses")?,
                rudder_lag_pulses: req_u8(t, "rudder_lag_pulses")?,
                structure: req_f64(t, "structure")?,
                buoyancy: req_f64(t, "buoyancy")?,
                belt_armor_mm: req_f64(t, "belt_armor_mm")?,
                deck_armor_mm: req_f64(t, "deck_armor_mm")?,
                torpedo_defense: req_f64(t, "torpedo_defense")?,
                main_gun_id: req_str(t, "main_gun_id")?,
                fore_turrets: req_u32(t, "fore_turrets")?,
                aft_turrets: req_u32(t, "aft_turrets")?,
                barrels_per_turret: req_u32(t, "barrels_per_turret")?,
                secondary_gun_id: req_str(t, "secondary_gun_id")?,
                secondary_barrels: req_u32(t, "secondary_barrels")?,
                torpedo_id: req_str(t, "torpedo_id")?,
                torpedo_tubes: req_u32(t, "torpedo_tubes")?,
                torpedo_salvos: req_u8(t, "torpedo_salvos")?,
                aa_rating: req_f64(t, "aa_rating")?,
                floatplanes: req_u8(t, "floatplanes")?,
                carrier_recon_flights: req_u8(t, "carrier_recon_flights")?,
                carrier_torpedo_flights: req_u8(t, "carrier_torpedo_flights")?,
                carrier_fighter_flights: req_u8(t, "carrier_fighter_flights")?,
                smoke_charges: req_u8(t, "smoke_charges")?,
                default_flash_protection: req_bool(t, "default_flash_protection")?,
                size_spot_mod: req_f64(t, "size_spot_mod")?,
                equipment_slots: req_u8(t, "equipment_slots")?,
                max_refit_points: req_u32(t, "max_refit_points")?,
            };
            hulls.insert(h.id.clone(), h);
        }

        let mut equipment = BTreeMap::new();
        for t in edoc.get_array("equipment") {
            let classes = req_str_array(t, "allowed_classes")?
                .into_iter()
                .map(|c| ShipClass::parse(&c))
                .collect::<Result<Vec<_>, _>>()?;
            let e = EquipmentDef {
                id: req_str(t, "id")?,
                name: req_str(t, "name")?,
                tp_cost: req_u32(t, "tp_cost")?,
                allowed_classes: classes,
                effect: EquipmentEffect::parse(&req_str(t, "effect")?)?,
            };
            equipment.insert(e.id.clone(), e);
        }

        let mut scenarios = BTreeMap::new();
        for t in sdoc.get_array("scenario") {
            let mut schedule = Vec::new();
            for item in req_str_array(t, "weather_schedule")? {
                let (turn_s, kind_s) = item
                    .split_once(':')
                    .ok_or_else(|| format!("invalid weather_schedule entry '{item}'"))?;
                let turn = turn_s
                    .parse::<u32>()
                    .map_err(|_| format!("invalid turn in '{item}'"))?;
                schedule.push(WeatherKeyframe {
                    turn,
                    weather: WeatherKind::parse(kind_s)?,
                });
            }
            schedule.sort_by_key(|k| k.turn);
            let sc = ScenarioDef {
                id: req_str(t, "id")?,
                name: req_str(t, "name")?,
                map_width: req_u32(t, "map_width")? as i32,
                map_height: req_u32(t, "map_height")? as i32,
                turn_limit: req_u32(t, "turn_limit")?,
                tp_budget: req_u32(t, "tp_budget")?,
                wind_dir: Facing::new(req_u8(t, "wind_dir")?),
                wind_strength: req_u8(t, "wind_strength")?,
                objective_vp_per_turn: req_u32(t, "objective_vp_per_turn")?,
                weather_schedule: schedule,
            };
            scenarios.insert(sc.id.clone(), sc);
        }

        let reg = Self {
            guns,
            torpedoes,
            redlines,
            hulls,
            equipment,
            scenarios,
        };
        reg.validate_cross_refs()?;
        Ok(reg)
    }

    fn validate_cross_refs(&self) -> Result<(), String> {
        for h in self.hulls.values() {
            if !self.redlines.contains_key(&h.ship_class) {
                return Err(format!(
                    "hull '{}' missing class redline for {}",
                    h.id,
                    h.ship_class.as_str()
                ));
            }
            if !self.guns.contains_key(&h.main_gun_id) {
                return Err(format!(
                    "hull '{}' references unknown main gun '{}'",
                    h.id, h.main_gun_id
                ));
            }
            if !h.secondary_gun_id.is_empty() && !self.guns.contains_key(&h.secondary_gun_id) {
                return Err(format!(
                    "hull '{}' references unknown secondary gun '{}'",
                    h.id, h.secondary_gun_id
                ));
            }
            if !h.torpedo_id.is_empty() && !self.torpedoes.contains_key(&h.torpedo_id) {
                return Err(format!(
                    "hull '{}' references unknown torpedo '{}'",
                    h.id, h.torpedo_id
                ));
            }
        }
        Ok(())
    }

    pub fn hull(&self, id: &str) -> Result<&HullDef, String> {
        self.hulls
            .get(id)
            .ok_or_else(|| format!("unknown hull id '{id}'"))
    }

    pub fn gun(&self, id: &str) -> Result<&GunDef, String> {
        self.guns
            .get(id)
            .ok_or_else(|| format!("unknown gun id '{id}'"))
    }

    pub fn torpedo(&self, id: &str) -> Result<&TorpedoDef, String> {
        self.torpedoes
            .get(id)
            .ok_or_else(|| format!("unknown torpedo id '{id}'"))
    }

    pub fn equipment(&self, id: &str) -> Result<&EquipmentDef, String> {
        self.equipment
            .get(id)
            .ok_or_else(|| format!("unknown equipment id '{id}'"))
    }

    pub fn scenario(&self, id: &str) -> Result<&ScenarioDef, String> {
        self.scenarios
            .get(id)
            .ok_or_else(|| format!("unknown scenario id '{id}'"))
    }
}
