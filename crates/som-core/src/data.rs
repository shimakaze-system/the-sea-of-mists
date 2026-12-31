//! Strongly-typed TOML data registry with built-in defaults (`include_str!`)
//! and runtime override loading support.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use crate::gunnery::{default_main_turrets, parse_main_turret_layout, MainTurretSpec};
use crate::hex::Facing;
use crate::toml_lite::{
    opt_bool, opt_f64, opt_str, opt_str_array, opt_u32, opt_u8, parse_toml, req_bool, req_f64,
    req_str, req_str_array, req_u32, req_u8,
};
use crate::torpedo::{parse_mount_layout, TorpedoMountSpec};

#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub enum ShipClass {
    BB,
    BC,
    CA,
    CL,
    DD,
    CV,
    Merchant,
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
            "Merchant" => Ok(ShipClass::Merchant),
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
            ShipClass::Merchant => "Merchant",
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
            ShipClass::BB | ShipClass::BC | ShipClass::CV | ShipClass::Merchant => 6,
        }
    }

    pub const fn default_rudder_lag_pulses(self) -> u8 {
        match self {
            ShipClass::DD => 0,
            ShipClass::CL | ShipClass::CA => 1,
            ShipClass::BB | ShipClass::BC | ShipClass::CV | ShipClass::Merchant => 2,
        }
    }

    pub const fn severe_turn_penalty_pulses(self) -> u8 {
        match self {
            ShipClass::DD | ShipClass::CL | ShipClass::CA => 2,
            ShipClass::BB | ShipClass::BC | ShipClass::CV | ShipClass::Merchant => 4,
        }
    }
}

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum ScenarioMode {
    #[default]
    Meeting,
    Convoy,
    Breakthrough,
    SeaControl,
}

impl ScenarioMode {
    pub fn parse(s: &str) -> Result<Self, String> {
        match s {
            "meeting" => Ok(Self::Meeting),
            "convoy" => Ok(Self::Convoy),
            "breakthrough" => Ok(Self::Breakthrough),
            "sea_control" => Ok(Self::SeaControl),
            other => Err(format!("unknown scenario mode '{other}'")),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Meeting => "meeting",
            Self::Convoy => "convoy",
            Self::Breakthrough => "breakthrough",
            Self::SeaControl => "sea_control",
        }
    }
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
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

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum TimeOfDay {
    #[default]
    Day,
    Twilight,
    Night,
}

impl TimeOfDay {
    pub fn parse(s: &str) -> Result<Self, String> {
        match s {
            "Day" => Ok(TimeOfDay::Day),
            "Twilight" => Ok(TimeOfDay::Twilight),
            "Night" => Ok(TimeOfDay::Night),
            other => Err(format!("unknown time_of_day '{other}'")),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            TimeOfDay::Day => "Day",
            TimeOfDay::Twilight => "Twilight",
            TimeOfDay::Night => "Night",
        }
    }
}

pub const TIME_SCHEDULE_IDS: [&str; 5] = [
    "default",
    "all_day",
    "dawn_to_day",
    "dusk_to_night",
    "midnight",
];

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum EquipmentEffect {
    MeteorologicalStation,
    AntiFlashDoors,
    EnhancedFireControl,
    RadarFireControl,
    AaDirector,
    EliteDamageControl,
    AuxiliarySteering,
    CatapultFloatplane,
    HeavySmokeGenerator,
    DeckTorpedoReload,
    EnhancedIllumination,
    FleetFlagshipRadio,
    ExperimentalKamponBoilers,
    DualRadarSuite,
    ZeroTorpedoDirector,
}

impl EquipmentEffect {
    pub fn parse(s: &str) -> Result<Self, String> {
        match s {
            "meteorological_station" => Ok(Self::MeteorologicalStation),
            "anti_flash_doors" => Ok(Self::AntiFlashDoors),
            "enhanced_fire_control" => Ok(Self::EnhancedFireControl),
            "radar_fire_control" => Ok(Self::RadarFireControl),
            "aa_director" => Ok(Self::AaDirector),
            "elite_damage_control" => Ok(Self::EliteDamageControl),
            "auxiliary_steering" => Ok(Self::AuxiliarySteering),
            "catapult_floatplane" => Ok(Self::CatapultFloatplane),
            "heavy_smoke_generator" => Ok(Self::HeavySmokeGenerator),
            "deck_torpedo_reload" => Ok(Self::DeckTorpedoReload),
            "enhanced_illumination" => Ok(Self::EnhancedIllumination),
            "fleet_flagship_radio" => Ok(Self::FleetFlagshipRadio),
            "experimental_kampon_boilers" => Ok(Self::ExperimentalKamponBoilers),
            "dual_radar_suite" => Ok(Self::DualRadarSuite),
            "zero_torpedo_director" => Ok(Self::ZeroTorpedoDirector),
            other => Err(format!("unknown equipment effect '{other}'")),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GunDef {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub nation: String,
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
    #[serde(default)]
    pub is_dual_purpose: bool,
    #[serde(default)]
    pub hidden: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TorpedoDef {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub nation: String,
    pub speed_hex_per_turn: u8,
    pub range_hex: u32,
    pub damage_structure: f64,
    pub damage_buoyancy: f64,
    pub crit_chance: f64,
    #[serde(default)]
    pub is_oxygen: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ClassRedline {
    pub ship_class: ShipClass,
    pub caliber_min_mm: f64,
    pub caliber_max_mm: f64,
    pub belt_min_mm: f64,
    pub belt_max_mm: f64,
    pub deck_min_mm: f64,
    pub deck_max_mm: f64,
    #[serde(default)]
    pub turret_min_mm: f64,
    #[serde(default)]
    pub turret_max_mm: f64,
    #[serde(default)]
    pub max_tds_level: u8,
    pub min_speed_hex: u8,
    pub max_speed_hex: u8,
    pub equipment_slots: u8,
    pub min_turn_interval_pulses: u8,
    pub rudder_lag_pulses: u8,
    pub severe_turn_penalty_pulses: u8,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct HullDef {
    pub id: String,
    pub name: String,
    pub nation: String,
    pub ship_class: ShipClass,
    pub base_tp: u32,
    pub tonnage: u32,
    #[serde(default)]
    pub overweight_tonnage: u32,
    #[serde(default)]
    pub max_tonnage: u32,
    pub max_speed_hex: u8,
    pub cruise_knots: f64,
    pub turn_interval_pulses: u8,
    pub rudder_lag_pulses: u8,
    pub structure: f64,
    pub buoyancy: f64,
    pub belt_armor_mm: f64,
    pub deck_armor_mm: f64,
    #[serde(default)]
    pub turret_armor_mm: f64,
    pub torpedo_defense: f64,
    #[serde(default)]
    pub stock_tds_level: u8,
    pub main_gun_id: String,
    pub fore_turrets: u32,
    pub aft_turrets: u32,
    pub barrels_per_turret: u32,
    #[serde(default)]
    pub main_turrets: Vec<MainTurretSpec>,
    pub secondary_gun_id: String,
    pub secondary_barrels: u32,
    pub torpedo_id: String,
    pub torpedo_tubes: u32,
    pub torpedo_salvos: u8,
    #[serde(default)]
    pub torpedo_mounts: Vec<TorpedoMountSpec>,
    pub aa_rating: f64,
    pub floatplanes: u8,
    #[serde(default)]
    pub catapults: u8,
    pub carrier_recon_flights: u8,
    pub carrier_torpedo_flights: u8,
    pub carrier_fighter_flights: u8,
    pub smoke_charges: u8,
    pub default_flash_protection: bool,
    pub size_spot_mod: f64,
    pub equipment_slots: u8,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub locked_refit: bool,
    #[serde(default)]
    pub unique_per_fleet: bool,
    #[serde(default)]
    pub default_equipment_ids: Vec<String>,
    #[serde(default)]
    pub campaign_only: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct EquipmentDef {
    pub id: String,
    pub name: String,
    pub tp_cost: u32,
    #[serde(default)]
    pub tonnage_cost: u32,
    #[serde(default)]
    pub mutex_group: Option<String>,
    pub allowed_classes: Vec<ShipClass>,
    pub effect: EquipmentEffect,
    #[serde(default)]
    pub hidden: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct WeatherKeyframe {
    pub turn: u32,
    pub weather: WeatherKind,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ScenarioDef {
    pub id: String,
    pub name: String,
    pub mode: ScenarioMode,
    pub map_width: i32,
    pub map_height: i32,
    pub turn_limit: u32,
    pub tp_budget: u32,
    pub blue_tp_budget: u32,
    pub red_tp_budget: u32,
    pub convoy_merchants: u8,
    pub wind_dir: Facing,
    pub wind_strength: u8,
    pub objective_vp_per_turn: u32,
    pub weather_schedule: Vec<WeatherKeyframe>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DataRegistry {
    pub guns: BTreeMap<String, GunDef>,
    pub torpedoes: BTreeMap<String, TorpedoDef>,
    pub redlines: BTreeMap<ShipClass, ClassRedline>,
    pub hulls: BTreeMap<String, HullDef>,
    pub equipment: BTreeMap<String, EquipmentDef>,
    pub scenarios: BTreeMap<String, ScenarioDef>,
    #[serde(default)]
    pub campaigns: BTreeMap<String, crate::campaign::CampaignDef>,
    #[serde(default)]
    pub campaign_stages: BTreeMap<String, crate::campaign::CampaignStageDef>,
}

pub const DEFAULT_WEAPONS_TOML: &str = include_str!("../../../data/weapons.toml");
pub const DEFAULT_HULLS_TOML: &str = include_str!("../../../data/hulls.toml");
pub const DEFAULT_EQUIPMENT_TOML: &str = include_str!("../../../data/equipment.toml");
pub const DEFAULT_SCENARIOS_TOML: &str = include_str!("../../../data/scenarios.toml");
pub const DEFAULT_CAMPAIGNS_TOML: &str = include_str!("../../../data/campaigns.toml");

impl DataRegistry {
    pub fn load_default() -> Result<Self, String> {
        Self::from_toml_strs_with_campaigns(
            DEFAULT_WEAPONS_TOML,
            DEFAULT_HULLS_TOML,
            DEFAULT_EQUIPMENT_TOML,
            DEFAULT_SCENARIOS_TOML,
            DEFAULT_CAMPAIGNS_TOML,
        )
    }

    pub fn from_toml_strs(
        weapons_toml: &str,
        hulls_toml: &str,
        equipment_toml: &str,
        scenarios_toml: &str,
    ) -> Result<Self, String> {
        Self::from_toml_strs_with_campaigns(
            weapons_toml,
            hulls_toml,
            equipment_toml,
            scenarios_toml,
            "",
        )
    }

    pub fn from_toml_strs_with_campaigns(
        weapons_toml: &str,
        hulls_toml: &str,
        equipment_toml: &str,
        scenarios_toml: &str,
        campaigns_toml: &str,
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
                nation: opt_str(t, "nation")?.unwrap_or_default(),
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
                is_dual_purpose: opt_bool(t, "is_dual_purpose", false)?,
                hidden: opt_bool(t, "hidden", false)?,
            };
            if guns.insert(g.id.clone(), g.clone()).is_some() {
                return Err(format!("duplicate gun id '{}'", g.id));
            }
        }

        let mut torpedoes = BTreeMap::new();
        for t in wdoc.get_array("torpedo") {
            let td = TorpedoDef {
                id: req_str(t, "id")?,
                name: req_str(t, "name")?,
                nation: opt_str(t, "nation")?.unwrap_or_default(),
                speed_hex_per_turn: req_u8(t, "speed_hex_per_turn")?,
                range_hex: req_u32(t, "range_hex")?,
                damage_structure: req_f64(t, "damage_structure")?,
                damage_buoyancy: req_f64(t, "damage_buoyancy")?,
                crit_chance: req_f64(t, "crit_chance")?,
                is_oxygen: opt_bool(t, "is_oxygen", false)?,
            };
            if torpedoes.insert(td.id.clone(), td.clone()).is_some() {
                return Err(format!("duplicate torpedo id '{}'", td.id));
            }
        }

        let mut redlines = BTreeMap::new();
        for t in hdoc.get_array("class_redline") {
            let r = ClassRedline {
                ship_class: ShipClass::parse(&req_str(t, "ship_class")?)?,
                caliber_min_mm: req_f64(t, "caliber_min_mm")?,
                caliber_max_mm: req_f64(t, "caliber_max_mm")?,
                belt_min_mm: opt_f64(t, "belt_min_mm", 0.0)?,
                belt_max_mm: req_f64(t, "belt_max_mm")?,
                deck_min_mm: opt_f64(t, "deck_min_mm", 0.0)?,
                deck_max_mm: req_f64(t, "deck_max_mm")?,
                turret_min_mm: opt_f64(t, "turret_min_mm", 0.0)?,
                turret_max_mm: opt_f64(t, "turret_max_mm", 450.0)?,
                max_tds_level: opt_u8(t, "max_tds_level", 0)?,
                min_speed_hex: opt_u8(t, "min_speed_hex", 1)?,
                max_speed_hex: req_u8(t, "max_speed_hex")?,
                equipment_slots: req_u8(t, "equipment_slots")?,
                min_turn_interval_pulses: req_u8(t, "min_turn_interval_pulses")?,
                rudder_lag_pulses: req_u8(t, "rudder_lag_pulses")?,
                severe_turn_penalty_pulses: req_u8(t, "severe_turn_penalty_pulses")?,
            };
            if redlines.insert(r.ship_class, r.clone()).is_some() {
                return Err(format!(
                    "duplicate class_redline for {}",
                    r.ship_class.as_str()
                ));
            }
        }

        let mut hulls = BTreeMap::new();
        for t in hdoc.get_array("hull") {
            let tonnage = req_u32(t, "tonnage")?;
            let h = HullDef {
                id: req_str(t, "id")?,
                name: req_str(t, "name")?,
                nation: opt_str(t, "nation")?.unwrap_or_default(),
                ship_class: ShipClass::parse(&req_str(t, "ship_class")?)?,
                base_tp: req_u32(t, "base_tp")?,
                tonnage,
                overweight_tonnage: opt_u32(
                    t,
                    "overweight_tonnage",
                    (tonnage as f64 * 1.08).round() as u32,
                )?,
                max_tonnage: opt_u32(t, "max_tonnage", (tonnage as f64 * 1.16).round() as u32)?,
                max_speed_hex: req_u8(t, "max_speed_hex")?,
                cruise_knots: req_f64(t, "cruise_knots")?,
                turn_interval_pulses: req_u8(t, "turn_interval_pulses")?,
                rudder_lag_pulses: req_u8(t, "rudder_lag_pulses")?,
                structure: req_f64(t, "structure")?,
                buoyancy: req_f64(t, "buoyancy")?,
                belt_armor_mm: req_f64(t, "belt_armor_mm")?,
                deck_armor_mm: req_f64(t, "deck_armor_mm")?,
                turret_armor_mm: req_f64(t, "turret_armor_mm")?,
                torpedo_defense: req_f64(t, "torpedo_defense")?,
                stock_tds_level: opt_u8(t, "stock_tds_level", 0)?,
                main_gun_id: req_str(t, "main_gun_id")?,
                fore_turrets: req_u32(t, "fore_turrets")?,
                aft_turrets: req_u32(t, "aft_turrets")?,
                barrels_per_turret: req_u32(t, "barrels_per_turret")?,
                secondary_gun_id: req_str(t, "secondary_gun_id")?,
                secondary_barrels: req_u32(t, "secondary_barrels")?,
                main_turrets: {
                    let layout = opt_str(t, "main_turret_layout")?.unwrap_or_default();
                    let parsed = parse_main_turret_layout(&layout)?;
                    if parsed.is_empty() {
                        default_main_turrets(
                            req_u32(t, "fore_turrets")?,
                            req_u32(t, "aft_turrets")?,
                            req_u32(t, "barrels_per_turret")?,
                        )
                    } else {
                        parsed
                    }
                },
                torpedo_id: req_str(t, "torpedo_id")?,
                torpedo_tubes: req_u32(t, "torpedo_tubes")?,
                torpedo_salvos: req_u8(t, "torpedo_salvos")?,
                torpedo_mounts: parse_mount_layout(
                    &opt_str(t, "torpedo_mount_layout")?.unwrap_or_default(),
                    req_u32(t, "torpedo_tubes")?,
                )?,
                aa_rating: req_f64(t, "aa_rating")?,
                floatplanes: req_u8(t, "floatplanes")?,
                catapults: opt_u8(t, "catapults", u8::from(req_u8(t, "floatplanes")? > 0))?,
                carrier_recon_flights: req_u8(t, "carrier_recon_flights")?,
                carrier_torpedo_flights: req_u8(t, "carrier_torpedo_flights")?,
                carrier_fighter_flights: req_u8(t, "carrier_fighter_flights")?,
                smoke_charges: req_u8(t, "smoke_charges")?,
                default_flash_protection: req_bool(t, "default_flash_protection")?,
                size_spot_mod: req_f64(t, "size_spot_mod")?,
                equipment_slots: req_u8(t, "equipment_slots")?,
                hidden: opt_bool(t, "hidden", false)?,
                locked_refit: opt_bool(t, "locked_refit", false)?,
                unique_per_fleet: opt_bool(t, "unique_per_fleet", false)?,
                default_equipment_ids: opt_str_array(t, "default_equipment_ids")?.unwrap_or_default(),
                campaign_only: opt_bool(t, "campaign_only", false)?,
            };
            if hulls.insert(h.id.clone(), h.clone()).is_some() {
                return Err(format!("duplicate hull id '{}'", h.id));
            }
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
                tonnage_cost: opt_u32(t, "tonnage_cost", 0)?,
                mutex_group: opt_str(t, "mutex_group")?,
                allowed_classes: classes,
                effect: EquipmentEffect::parse(&req_str(t, "effect")?)?,
                hidden: opt_bool(t, "hidden", false)?,
            };
            if equipment.insert(e.id.clone(), e.clone()).is_some() {
                return Err(format!("duplicate equipment id '{}'", e.id));
            }
        }

        let mut scenarios = BTreeMap::new();
        for t in sdoc.get_array("scenario") {
            let id = req_str(t, "id")?;
            let mode_str = opt_str(t, "mode")?.unwrap_or_else(|| match id.as_str() {
                "convoy" => "convoy".to_string(),
                "breakthrough" => "breakthrough".to_string(),
                "sea_control" => "sea_control".to_string(),
                _ => "meeting".to_string(),
            });
            let mode = ScenarioMode::parse(&mode_str)?;
            let map_w_u32 = req_u32(t, "map_width")?;
            let map_h_u32 = req_u32(t, "map_height")?;
            let map_width = i32::try_from(map_w_u32)
                .map_err(|_| format!("scenario '{id}': map_width out of i32 range"))?;
            let map_height = i32::try_from(map_h_u32)
                .map_err(|_| format!("scenario '{id}': map_height out of i32 range"))?;
            if map_width < 10 || map_height < 8 {
                return Err(format!(
                    "scenario '{id}': map dimensions {map_width}x{map_height} too small (min 10x8)"
                ));
            }
            let turn_limit = req_u32(t, "turn_limit")?;
            if turn_limit == 0 {
                return Err(format!("scenario '{id}': turn_limit must be >= 1"));
            }
            let wind_dir_raw = req_u8(t, "wind_dir")?;
            if wind_dir_raw >= 6 {
                return Err(format!(
                    "scenario '{id}': wind_dir must be in 0..=5, got {wind_dir_raw}"
                ));
            }
            let tp_budget = req_u32(t, "tp_budget")?;
            let blue_tp_budget = opt_u32(t, "blue_tp_budget", tp_budget)?;
            let red_tp_budget = opt_u32(t, "red_tp_budget", tp_budget)?;
            let convoy_merchants = opt_u8(
                t,
                "convoy_merchants",
                if mode == ScenarioMode::Convoy { 4 } else { 0 },
            )?;

            let mut schedule = Vec::new();
            let mut seen_turns = std::collections::BTreeSet::new();
            for item in req_str_array(t, "weather_schedule")? {
                let (turn_s, kind_s) = item
                    .split_once(':')
                    .ok_or_else(|| format!("invalid weather_schedule entry '{item}'"))?;
                let turn = turn_s
                    .parse::<u32>()
                    .map_err(|_| format!("invalid turn in '{item}'"))?;
                if turn == 0 || turn > turn_limit {
                    return Err(format!(
                        "scenario '{id}': weather_schedule turn {turn} out of 1..={turn_limit}"
                    ));
                }
                if !seen_turns.insert(turn) {
                    return Err(format!(
                        "scenario '{id}': duplicate weather_schedule entry for turn {turn}"
                    ));
                }
                schedule.push(WeatherKeyframe {
                    turn,
                    weather: WeatherKind::parse(kind_s)?,
                });
            }
            if schedule.is_empty() {
                return Err(format!("scenario '{id}': weather_schedule cannot be empty"));
            }
            schedule.sort_by_key(|k| k.turn);
            let sc = ScenarioDef {
                id: id.clone(),
                name: req_str(t, "name")?,
                mode,
                map_width,
                map_height,
                turn_limit,
                tp_budget,
                blue_tp_budget,
                red_tp_budget,
                convoy_merchants,
                wind_dir: Facing::new(wind_dir_raw),
                wind_strength: req_u8(t, "wind_strength")?,
                objective_vp_per_turn: req_u32(t, "objective_vp_per_turn")?,
                weather_schedule: schedule,
            };
            if scenarios.insert(sc.id.clone(), sc).is_some() {
                return Err(format!("duplicate scenario id '{id}'"));
            }
        }

        let (campaigns, campaign_stages) = crate::campaign::parse_campaigns_toml(campaigns_toml)?;

        let reg = Self {
            guns,
            torpedoes,
            redlines,
            hulls,
            equipment,
            scenarios,
            campaigns,
            campaign_stages,
        };
        reg.validate_cross_refs()?;
        crate::campaign::validate_campaign_cross_refs(&reg)?;
        Ok(reg)
    }

    fn validate_cross_refs(&self) -> Result<(), String> {
        for h in self.hulls.values() {
            let Some(rl) = self.redlines.get(&h.ship_class) else {
                return Err(format!(
                    "hull '{}' missing class redline for {}",
                    h.id,
                    h.ship_class.as_str()
                ));
            };
            let Some(main_gun) = self.guns.get(&h.main_gun_id) else {
                return Err(format!(
                    "hull '{}' references unknown main gun '{}'",
                    h.id, h.main_gun_id
                ));
            };
            if h.fore_turrets + h.aft_turrets > 0
                && (main_gun.caliber_mm < rl.caliber_min_mm
                    || main_gun.caliber_mm > rl.caliber_max_mm)
            {
                return Err(format!(
                    "hull '{}' main gun '{}' caliber {}mm outside class redline {}..={}mm",
                    h.id, main_gun.id, main_gun.caliber_mm, rl.caliber_min_mm, rl.caliber_max_mm
                ));
            }
            if h.belt_armor_mm < rl.belt_min_mm || h.belt_armor_mm > rl.belt_max_mm {
                return Err(format!(
                    "hull '{}' belt armor {}mm outside class redline {}..={}mm",
                    h.id, h.belt_armor_mm, rl.belt_min_mm, rl.belt_max_mm
                ));
            }
            if h.deck_armor_mm < rl.deck_min_mm || h.deck_armor_mm > rl.deck_max_mm {
                return Err(format!(
                    "hull '{}' deck armor {}mm outside class redline {}..={}mm",
                    h.id, h.deck_armor_mm, rl.deck_min_mm, rl.deck_max_mm
                ));
            }
            if h.fore_turrets + h.aft_turrets > 0
                && h.ship_class != ShipClass::Merchant
                && (h.turret_armor_mm < rl.turret_min_mm || h.turret_armor_mm > rl.turret_max_mm)
            {
                return Err(format!(
                    "hull '{}' turret armor {}mm outside class redline {}..={}mm",
                    h.id, h.turret_armor_mm, rl.turret_min_mm, rl.turret_max_mm
                ));
            }
            if h.stock_tds_level > rl.max_tds_level {
                return Err(format!(
                    "hull '{}' stock_tds_level {} exceeds class redline max_tds_level {}",
                    h.id, h.stock_tds_level, rl.max_tds_level
                ));
            }
            if !h.locked_refit && h.equipment_slots > rl.equipment_slots {
                return Err(format!(
                    "hull '{}' equipment_slots {} exceeds class redline equipment_slots {}",
                    h.id, h.equipment_slots, rl.equipment_slots
                ));
            }
            if !h.locked_refit
                && (h.max_speed_hex < rl.min_speed_hex || h.max_speed_hex > rl.max_speed_hex)
            {
                return Err(format!(
                    "hull '{}' max_speed_hex {} outside class redline {}..={}",
                    h.id, h.max_speed_hex, rl.min_speed_hex, rl.max_speed_hex
                ));
            }
            for eq_id in &h.default_equipment_ids {
                if !self.equipment.contains_key(eq_id) {
                    return Err(format!(
                        "hull '{}' default_equipment_ids references unknown equipment '{}'",
                        h.id, eq_id
                    ));
                }
            }
            if !h.secondary_gun_id.is_empty() && !self.guns.contains_key(&h.secondary_gun_id) {
                return Err(format!(
                    "hull '{}' references unknown secondary gun '{}'",
                    h.id, h.secondary_gun_id
                ));
            }
            if h.secondary_barrels > 0 && h.secondary_gun_id.is_empty() {
                return Err(format!(
                    "hull '{}' has secondary_barrels > 0 without secondary_gun_id",
                    h.id
                ));
            }
            if !h.torpedo_id.is_empty() && !self.torpedoes.contains_key(&h.torpedo_id) {
                return Err(format!(
                    "hull '{}' references unknown torpedo '{}'",
                    h.id, h.torpedo_id
                ));
            }
            if h.torpedo_tubes > 0 && h.torpedo_id.is_empty() {
                return Err(format!(
                    "hull '{}' has torpedo_tubes > 0 without torpedo_id",
                    h.id
                ));
            }
            let mount_tubes_sum: u32 = h.torpedo_mounts.iter().map(|m| m.tubes as u32).sum();
            if mount_tubes_sum != h.torpedo_tubes {
                return Err(format!(
                    "hull '{}' torpedo_mounts sum ({mount_tubes_sum}) != torpedo_tubes ({})",
                    h.id, h.torpedo_tubes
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
