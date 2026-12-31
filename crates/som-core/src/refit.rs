//! Treaty Points (TP) & Displacement dual-budget fleet builder (Blueprint Schema v2).
//! Enforces historical class redlines, nation-lineage weapons, mutual-exclusion equipment
//! groups, weight-shedding TP refunds, and overweight draft penalties.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

use crate::data::{DataRegistry, EquipmentEffect, HullDef, ShipClass};

pub const BLUEPRINT_SCHEMA_VERSION: u8 = 2;

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum ArmorScheme {
    #[default]
    AllOrNothing,
    Distributed,
}

impl ArmorScheme {
    pub fn parse_str(s: &str) -> Result<Self, String> {
        match s {
            "AllOrNothing" => Ok(Self::AllOrNothing),
            "Distributed" => Ok(Self::Distributed),
            other => Err(format!("unknown armor_scheme '{other}'")),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::AllOrNothing => "AllOrNothing",
            Self::Distributed => "Distributed",
        }
    }
}

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum SecondaryPackage {
    #[default]
    Stock,
    HeavyAntiSurface,
    DualPurposeAa,
    CloseInAaBoost,
    Removed,
}

impl SecondaryPackage {
    pub fn parse_str(s: &str) -> Result<Self, String> {
        match s {
            "Stock" => Ok(Self::Stock),
            "HeavyAntiSurface" => Ok(Self::HeavyAntiSurface),
            "DualPurposeAa" => Ok(Self::DualPurposeAa),
            "CloseInAaBoost" => Ok(Self::CloseInAaBoost),
            "Removed" => Ok(Self::Removed),
            other => Err(format!("unknown secondary_package '{other}'")),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Stock => "Stock",
            Self::HeavyAntiSurface => "HeavyAntiSurface",
            Self::DualPurposeAa => "DualPurposeAa",
            Self::CloseInAaBoost => "CloseInAaBoost",
            Self::Removed => "Removed",
        }
    }
}

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum TorpedoPackage {
    #[default]
    Stock,
    HeavyOrOxygen,
    Removed,
}

impl TorpedoPackage {
    pub fn parse_str(s: &str) -> Result<Self, String> {
        match s {
            "Stock" => Ok(Self::Stock),
            "HeavyOrOxygen" => Ok(Self::HeavyOrOxygen),
            "Removed" => Ok(Self::Removed),
            other => Err(format!("unknown torpedo_package '{other}'")),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Stock => "Stock",
            Self::HeavyOrOxygen => "HeavyOrOxygen",
            Self::Removed => "Removed",
        }
    }
}

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum PropulsionPackage {
    #[default]
    Stock,
    HighPressureBoost,
    CompartmentalizedRedundancy,
}

impl PropulsionPackage {
    pub fn parse_str(s: &str) -> Result<Self, String> {
        match s {
            "Stock" => Ok(Self::Stock),
            "HighPressureBoost" => Ok(Self::HighPressureBoost),
            "CompartmentalizedRedundancy" => Ok(Self::CompartmentalizedRedundancy),
            other => Err(format!("unknown propulsion_package '{other}'")),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Stock => "Stock",
            Self::HighPressureBoost => "HighPressureBoost",
            Self::CompartmentalizedRedundancy => "CompartmentalizedRedundancy",
        }
    }
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CvAirWingConfig {
    pub recon: u8,
    pub fighter: u8,
    pub torpedo: u8,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ShipBlueprintConfig {
    /// Breaking Schema v2 version tag. Raw JSON missing `schema_version` defaults to `0`
    /// and is cleanly rejected with `RefitError::UnsupportedSchemaVersion`.
    #[serde(default)]
    pub schema_version: u8,
    pub name: String,
    pub hull_id: String,
    /// Optional main gun override (must match hull nation & class caliber redlines).
    #[serde(default)]
    pub main_gun_override: Option<String>,
    #[serde(default)]
    pub secondary_package: SecondaryPackage,
    #[serde(default)]
    pub torpedo_package: TorpedoPackage,
    #[serde(default)]
    pub propulsion_package: PropulsionPackage,
    #[serde(default)]
    pub cv_air_wing: Option<CvAirWingConfig>,
    /// Belt armor delta in mm (bounded by class redlines).
    #[serde(default)]
    pub belt_delta_mm: f64,
    /// Deck armor delta in mm (bounded by class redlines).
    #[serde(default)]
    pub deck_delta_mm: f64,
    /// Turret & barbette armor delta in mm (bounded by class redlines).
    #[serde(default)]
    pub turret_delta_mm: f64,
    /// Underwater torpedo defense level (0..=redline.max_tds_level; `None` = stock).
    #[serde(default)]
    pub tds_level: Option<u8>,
    #[serde(default)]
    pub armor_scheme: ArmorScheme,
    /// Installed general equipment IDs (duplicates and mutex conflicts forbidden).
    #[serde(default)]
    pub equipment_ids: Vec<String>,
    /// Optional flagship designation (+10% VP if sunk).
    #[serde(default)]
    pub flagship: bool,
    /// Optional campaign initial-slot identifier used to distinguish stage-provided hulls from player-added hulls.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub campaign_slot_id: Option<String>,
}

impl ShipBlueprintConfig {
    pub fn stock(name: impl Into<String>, hull_id: impl Into<String>) -> Self {
        Self {
            schema_version: BLUEPRINT_SCHEMA_VERSION,
            name: name.into(),
            hull_id: hull_id.into(),
            main_gun_override: None,
            secondary_package: SecondaryPackage::Stock,
            torpedo_package: TorpedoPackage::Stock,
            propulsion_package: PropulsionPackage::Stock,
            cv_air_wing: None,
            belt_delta_mm: 0.0,
            deck_delta_mm: 0.0,
            turret_delta_mm: 0.0,
            tds_level: None,
            armor_scheme: ArmorScheme::AllOrNothing,
            equipment_ids: Vec::new(),
            flagship: false,
            campaign_slot_id: None,
        }
    }

    pub fn with_equipment(mut self, eq: &[&str]) -> Self {
        self.equipment_ids = eq.iter().map(|s| (*s).to_string()).collect();
        self
    }

    pub fn with_gun(mut self, gun_id: impl Into<String>) -> Self {
        self.main_gun_override = Some(gun_id.into());
        self
    }

    pub fn with_tds(mut self, level: u8) -> Self {
        self.tds_level = Some(level);
        self
    }

    /// Constructs a blueprint matching a locked historical hull's mandatory stock configuration.
    pub fn locked_preset(name: impl Into<String>, hull: &HullDef) -> Self {
        Self {
            schema_version: BLUEPRINT_SCHEMA_VERSION,
            name: name.into(),
            hull_id: hull.id.clone(),
            main_gun_override: None,
            secondary_package: SecondaryPackage::Stock,
            torpedo_package: TorpedoPackage::Stock,
            propulsion_package: PropulsionPackage::Stock,
            cv_air_wing: None,
            belt_delta_mm: 0.0,
            deck_delta_mm: 0.0,
            turret_delta_mm: 0.0,
            tds_level: Some(hull.stock_tds_level),
            armor_scheme: ArmorScheme::AllOrNothing,
            equipment_ids: hull.default_equipment_ids.clone(),
            flagship: false,
            campaign_slot_id: None,
        }
    }

    pub fn with_turret_delta(mut self, delta_mm: f64) -> Self {
        self.turret_delta_mm = delta_mm;
        self
    }

    pub fn with_armor_scheme(mut self, scheme: ArmorScheme) -> Self {
        self.armor_scheme = scheme;
        self
    }

    pub fn with_secondary_package(mut self, pkg: SecondaryPackage) -> Self {
        self.secondary_package = pkg;
        self
    }

    pub fn with_torpedo_package(mut self, pkg: TorpedoPackage) -> Self {
        self.torpedo_package = pkg;
        self
    }

    pub fn with_propulsion_package(mut self, pkg: PropulsionPackage) -> Self {
        self.propulsion_package = pkg;
        self
    }

    pub fn with_cv_air_wing(mut self, recon: u8, fighter: u8, torpedo: u8) -> Self {
        self.cv_air_wing = Some(CvAirWingConfig {
            recon,
            fighter,
            torpedo,
        });
        self
    }

    pub fn as_flagship(mut self) -> Self {
        self.flagship = true;
        self
    }

    pub fn with_campaign_slot(mut self, slot_id: impl Into<String>) -> Self {
        self.campaign_slot_id = Some(slot_id.into());
        self
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ValidatedShipDesign {
    #[serde(default)]
    pub schema_version: u8,
    pub name: String,
    pub hull: HullDef,
    pub main_gun_id: String,
    pub belt_armor_mm: f64,
    pub deck_armor_mm: f64,
    #[serde(default)]
    pub turret_armor_mm: f64,
    #[serde(default)]
    pub tds_level: u8,
    #[serde(default)]
    pub armor_scheme: ArmorScheme,
    #[serde(default)]
    pub secondary_package: SecondaryPackage,
    #[serde(default)]
    pub torpedo_package: TorpedoPackage,
    #[serde(default)]
    pub propulsion_package: PropulsionPackage,
    #[serde(default)]
    pub displacement_tons: u32,
    #[serde(default)]
    pub is_overweight: bool,
    #[serde(default)]
    pub boiler_redundancy: u8,
    #[serde(default)]
    pub has_high_pressure_machinery: bool,
    #[serde(default)]
    pub has_oxygen_torpedoes: bool,
    #[serde(default)]
    pub has_heavy_torpedo_upgrade: bool,
    pub max_speed_hex: u8,
    pub cruise_knots: f64,
    pub severe_turn_penalty_pulses: u8,
    pub torpedo_defense: f64,
    pub flash_protection: bool,
    pub has_anti_flash_upgrade: bool,
    pub floatplanes: u8,
    #[serde(default)]
    pub catapults: u8,
    pub smoke_charges: u8,
    pub extra_smoke_duration: u8,
    pub has_met_station: bool,
    pub has_enhanced_fc: bool,
    #[serde(default)]
    pub has_radar_fc: bool,
    #[serde(default)]
    pub has_aa_director: bool,
    #[serde(default)]
    pub has_elite_dc: bool,
    #[serde(default)]
    pub has_aux_steering: bool,
    pub has_deck_reload: bool,
    pub has_enhanced_illum: bool,
    #[serde(default)]
    pub has_fleet_radio: bool,
    #[serde(default)]
    pub has_torpedo_director: bool,
    pub is_flagship: bool,
    pub total_tp: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum RefitError {
    UnsupportedSchemaVersion {
        ship: String,
        found: u8,
        expected: u8,
    },
    UnknownHull(String),
    UnknownGun(String),
    UnknownEquipment(String),
    MissingClassRedline(ShipClass),
    InvalidArmorDelta {
        ship: String,
        part: &'static str,
    },
    IncompatibleWeaponNation {
        ship: String,
        hull_nation: String,
        weapon_id: String,
        weapon_nation: String,
    },
    CaliberOutOfRange {
        ship: String,
        class: ShipClass,
        caliber_mm: u32,
        min_mm: u32,
        max_mm: u32,
    },
    ArmorOutOfRange {
        ship: String,
        part: &'static str,
        value_mm: i32,
        min_mm: u32,
        max_mm: u32,
    },
    TdsOutOfRange {
        ship: String,
        class: ShipClass,
        level: u8,
        max_level: u8,
    },
    InvalidSubsystemForHull {
        ship: String,
        subsystem: &'static str,
    },
    InvalidCarrierAirWing {
        ship: String,
        requested: u8,
        capacity: u8,
    },
    TooManyEquipmentSlots {
        ship: String,
        count: usize,
        max: u8,
    },
    DuplicateEquipment {
        ship: String,
        equipment_id: String,
    },
    ConflictingEquipmentGroup {
        ship: String,
        group: String,
        first: String,
        second: String,
    },
    EquipmentDisallowedForClass {
        ship: String,
        equipment_id: String,
        class: ShipClass,
    },
    DisplacementExceeded {
        ship: String,
        displacement_tons: u32,
        max_tonnage: u32,
    },
    FleetBudgetExceeded {
        spent: u32,
        budget: u32,
    },
    FleetSizeOutOfRange {
        count: usize,
        min: usize,
        max: usize,
    },
    MissingScreenShip,
    TooManyCarriers {
        count: usize,
        max: usize,
    },
    TooManyFlagships {
        count: usize,
    },
    InvalidShipName {
        ship: String,
    },
    LockedHullModified {
        ship: String,
        hull_id: String,
    },
    DuplicateUniqueHull {
        hull_id: String,
        count: usize,
    },
    CampaignOnlyHull(String),
}

impl std::fmt::Display for RefitError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{self:?}")
    }
}

fn nation_heavy_secondary(nation: &str) -> &'static str {
    match nation {
        "RN" => "gun_152_rn",
        "IJN" => "gun_140_ijn",
        "USN" => "gun_152_usn",
        "KM" => "gun_150_km",
        "MN" => "gun_155_mn",
        _ => "gun_152_rn",
    }
}

pub fn is_heavy_secondary_redundant(hull: &HullDef) -> bool {
    hull.secondary_gun_id == nation_heavy_secondary(&hull.nation) && hull.secondary_barrels >= 8
}

/// Strict i18n pure-name matcher for the hidden Type C destroyer IJN Shimakaze.
pub fn is_shimakaze_easter_egg_name(name: &str) -> bool {
    let trimmed = name.trim();
    matches!(trimmed, "島風" | "岛风" | "しまかぜ" | "シマカゼ")
        || trimmed.eq_ignore_ascii_case("shimakaze")
}

fn nation_dp_secondary(nation: &str) -> &'static str {
    match nation {
        "RN" => "gun_114_rn_dp",
        "IJN" => "gun_127_ijn",
        "USN" => "gun_127_usn_dp",
        "KM" => "gun_105_km",
        "MN" => "gun_100_mn",
        _ => "gun_102_rn",
    }
}

pub fn validate_ship_design(
    reg: &DataRegistry,
    cfg: &ShipBlueprintConfig,
) -> Result<ValidatedShipDesign, RefitError> {
    validate_ship_design_with_options(reg, cfg, false)
}

pub fn validate_ship_design_with_options(
    reg: &DataRegistry,
    cfg: &ShipBlueprintConfig,
    allow_campaign_only: bool,
) -> Result<ValidatedShipDesign, RefitError> {
    if cfg.schema_version != BLUEPRINT_SCHEMA_VERSION {
        return Err(RefitError::UnsupportedSchemaVersion {
            ship: cfg.name.clone(),
            found: cfg.schema_version,
            expected: BLUEPRINT_SCHEMA_VERSION,
        });
    }

    let stock_hull = reg
        .hulls
        .get(&cfg.hull_id)
        .ok_or_else(|| RefitError::UnknownHull(cfg.hull_id.clone()))?;
    if !allow_campaign_only && stock_hull.campaign_only {
        return Err(RefitError::CampaignOnlyHull(stock_hull.id.clone()));
    }
    if stock_hull.ship_class == ShipClass::Merchant {
        return Err(RefitError::InvalidSubsystemForHull {
            ship: cfg.name.clone(),
            subsystem: "merchant_hull",
        });
    }
    if cfg.name.trim().is_empty() || cfg.name.chars().count() > 40 {
        return Err(RefitError::InvalidShipName {
            ship: cfg.hull_id.clone(),
        });
    }
    if stock_hull.locked_refit {
        let name_ok = stock_hull.id != "dd_shimakaze" || is_shimakaze_easter_egg_name(&cfg.name);
        let untouched = name_ok
            && cfg.main_gun_override.is_none()
            && cfg.secondary_package == SecondaryPackage::Stock
            && cfg.torpedo_package == TorpedoPackage::Stock
            && cfg.propulsion_package == PropulsionPackage::Stock
            && cfg.cv_air_wing.is_none()
            && cfg.belt_delta_mm == 0.0
            && cfg.deck_delta_mm == 0.0
            && cfg.turret_delta_mm == 0.0
            && cfg.tds_level.unwrap_or(stock_hull.stock_tds_level) == stock_hull.stock_tds_level
            && cfg.armor_scheme == ArmorScheme::AllOrNothing
            && cfg.equipment_ids == stock_hull.default_equipment_ids;
        if !untouched {
            return Err(RefitError::LockedHullModified {
                ship: cfg.name.clone(),
                hull_id: stock_hull.id.clone(),
            });
        }
    }
    let mut hull = stock_hull.clone();
    let redline = reg
        .redlines
        .get(&hull.ship_class)
        .ok_or(RefitError::MissingClassRedline(hull.ship_class))?;

    if !cfg.belt_delta_mm.is_finite() {
        return Err(RefitError::InvalidArmorDelta {
            ship: cfg.name.clone(),
            part: "belt",
        });
    }
    if !cfg.deck_delta_mm.is_finite() {
        return Err(RefitError::InvalidArmorDelta {
            ship: cfg.name.clone(),
            part: "deck",
        });
    }
    if !cfg.turret_delta_mm.is_finite() {
        return Err(RefitError::InvalidArmorDelta {
            ship: cfg.name.clone(),
            part: "turret",
        });
    }

    // --- 4D Armor & TDS Validation ---
    let belt_armor_mm = stock_hull.belt_armor_mm + cfg.belt_delta_mm;
    if belt_armor_mm < redline.belt_min_mm || belt_armor_mm > redline.belt_max_mm {
        return Err(RefitError::ArmorOutOfRange {
            ship: cfg.name.clone(),
            part: "belt",
            value_mm: belt_armor_mm.round() as i32,
            min_mm: redline.belt_min_mm.round() as u32,
            max_mm: redline.belt_max_mm.round() as u32,
        });
    }
    let deck_armor_mm = stock_hull.deck_armor_mm + cfg.deck_delta_mm;
    if deck_armor_mm < redline.deck_min_mm || deck_armor_mm > redline.deck_max_mm {
        return Err(RefitError::ArmorOutOfRange {
            ship: cfg.name.clone(),
            part: "deck",
            value_mm: deck_armor_mm.round() as i32,
            min_mm: redline.deck_min_mm.round() as u32,
            max_mm: redline.deck_max_mm.round() as u32,
        });
    }
    let turret_armor_mm = stock_hull.turret_armor_mm + cfg.turret_delta_mm;
    if turret_armor_mm < redline.turret_min_mm || turret_armor_mm > redline.turret_max_mm {
        return Err(RefitError::ArmorOutOfRange {
            ship: cfg.name.clone(),
            part: "turret",
            value_mm: turret_armor_mm.round() as i32,
            min_mm: redline.turret_min_mm.round() as u32,
            max_mm: redline.turret_max_mm.round() as u32,
        });
    }

    let tds_level = cfg.tds_level.unwrap_or(stock_hull.stock_tds_level);
    if tds_level > redline.max_tds_level {
        return Err(RefitError::TdsOutOfRange {
            ship: cfg.name.clone(),
            class: hull.ship_class,
            level: tds_level,
            max_level: redline.max_tds_level,
        });
    }

    // Track signed tonnage and split TP into positive additions vs raw negative savings
    // (negative savings refund at 60%, floored at 85% of hull.base_tp).
    let mut tonnage_delta: i64 = 0;
    let mut added_tp: i32 = 0;
    let mut saved_tp: i32 = 0;
    let mut record_tp = |delta: i32| {
        if delta >= 0 {
            added_tp += delta;
        } else {
            saved_tp += -delta;
        }
    };

    let size_scale = (stock_hull.tonnage as f64 / 10_000.0).max(0.25);

    // Armor deltas + Protection Scheme
    let raw_armor_tons =
        (cfg.belt_delta_mm * 16.0 + cfg.deck_delta_mm * 24.0 + cfg.turret_delta_mm * 11.0)
            * size_scale;
    let armor_tons_adj = match cfg.armor_scheme {
        ArmorScheme::AllOrNothing => {
            if raw_armor_tons > 0.0 {
                raw_armor_tons * 0.90
            } else {
                raw_armor_tons
            }
        }
        ArmorScheme::Distributed => {
            raw_armor_tons + (stock_hull.tonnage as f64 * 0.022).max(35.0)
        }
    };
    tonnage_delta += armor_tons_adj.round() as i64;
    if cfg.armor_scheme == ArmorScheme::Distributed {
        record_tp(((stock_hull.base_tp as f64) * 0.03).round().max(5.0) as i32);
    }

    for (delta, weight) in [
        (cfg.belt_delta_mm, 0.45),
        (cfg.deck_delta_mm, 0.70),
        (cfg.turret_delta_mm, 0.35),
    ] {
        if delta > 0.0 {
            record_tp((delta * weight).ceil() as i32);
        } else if delta < 0.0 {
            record_tp(-((-delta * weight).floor() as i32));
        }
    }

    // TDS level adjustments relative to hull stock level
    let mut torpedo_defense = stock_hull.torpedo_defense;
    let mut cruise_knots = stock_hull.cruise_knots;
    let tds_diff = tds_level as i32 - stock_hull.stock_tds_level as i32;
    let tds_tons_step = if hull.ship_class.is_capital_or_cv() {
        620
    } else {
        310
    };
    if tds_diff > 0 {
        for _ in 0..tds_diff {
            torpedo_defense = (1.0 - (1.0 - torpedo_defense) * 0.75).min(0.68);
            cruise_knots = (cruise_knots - 0.4).max(10.0);
            tonnage_delta += tds_tons_step;
            record_tp(20);
        }
    } else if tds_diff < 0 {
        for _ in 0..(-tds_diff) {
            torpedo_defense = (torpedo_defense - 0.14).max(0.0);
            cruise_knots += 0.3;
            tonnage_delta -= tds_tons_step;
            record_tp(-20);
        }
    }

    // --- Main Gun Override (nation-lineage + class redline) ---
    let main_gun_id = cfg
        .main_gun_override
        .clone()
        .unwrap_or_else(|| stock_hull.main_gun_id.clone());
    let gun = reg
        .guns
        .get(&main_gun_id)
        .ok_or_else(|| RefitError::UnknownGun(main_gun_id.clone()))?;
    let stock_gun = reg
        .guns
        .get(&stock_hull.main_gun_id)
        .ok_or_else(|| RefitError::UnknownGun(stock_hull.main_gun_id.clone()))?;

    let has_main_turrets = stock_hull.fore_turrets + stock_hull.aft_turrets > 0;
    if gun.hidden && main_gun_id != stock_hull.main_gun_id {
        return Err(RefitError::InvalidSubsystemForHull {
            ship: cfg.name.clone(),
            subsystem: "main_gun",
        });
    }
    if cfg.main_gun_override.is_some() && main_gun_id != stock_hull.main_gun_id {
        if !has_main_turrets || hull.ship_class == ShipClass::Merchant {
            return Err(RefitError::InvalidSubsystemForHull {
                ship: cfg.name.clone(),
                subsystem: "main_gun",
            });
        }
        if !stock_hull.nation.is_empty()
            && !gun.nation.is_empty()
            && gun.nation != "INTL"
            && gun.nation != stock_hull.nation
        {
            return Err(RefitError::IncompatibleWeaponNation {
                ship: cfg.name.clone(),
                hull_nation: stock_hull.nation.clone(),
                weapon_id: gun.id.clone(),
                weapon_nation: gun.nation.clone(),
            });
        }
    }

    if has_main_turrets
        && (gun.caliber_mm < redline.caliber_min_mm || gun.caliber_mm > redline.caliber_max_mm)
    {
        return Err(RefitError::CaliberOutOfRange {
            ship: cfg.name.clone(),
            class: hull.ship_class,
            caliber_mm: gun.caliber_mm.round() as u32,
            min_mm: redline.caliber_min_mm.round() as u32,
            max_mm: redline.caliber_max_mm.round() as u32,
        });
    }

    if main_gun_id != stock_hull.main_gun_id {
        let cal_diff = gun.caliber_mm - stock_gun.caliber_mm;
        let gun_tons = (cal_diff * 8.5 * size_scale.max(0.45)).round() as i64;
        tonnage_delta += gun_tons;
        if cal_diff > 0.0 {
            record_tp((cal_diff * 0.70).ceil() as i32);
        } else if cal_diff < 0.0 {
            record_tp(-((-cal_diff * 0.65).floor() as i32));
        }
    }

    // --- Secondary & AA Package ---
    match cfg.secondary_package {
        SecondaryPackage::Stock => {}
        SecondaryPackage::HeavyAntiSurface => {
            if !matches!(hull.ship_class, ShipClass::BB | ShipClass::BC | ShipClass::CA) {
                return Err(RefitError::InvalidSubsystemForHull {
                    ship: cfg.name.clone(),
                    subsystem: "secondary_heavy",
                });
            }
            if is_heavy_secondary_redundant(&stock_hull) {
                return Err(RefitError::InvalidSubsystemForHull {
                    ship: cfg.name.clone(),
                    subsystem: "secondary_heavy_redundant",
                });
            }
            let gid = nation_heavy_secondary(&stock_hull.nation);
            hull.secondary_gun_id = gid.to_string();
            hull.secondary_barrels = stock_hull.secondary_barrels.max(8);
            let added_barrels = hull.secondary_barrels.saturating_sub(stock_hull.secondary_barrels);
            tonnage_delta += (280 + added_barrels as i64 * 42).min(900);
            record_tp(18);
        }
        SecondaryPackage::DualPurposeAa => {
            if matches!(hull.ship_class, ShipClass::Merchant | ShipClass::DD) {
                return Err(RefitError::InvalidSubsystemForHull {
                    ship: cfg.name.clone(),
                    subsystem: "secondary_dp",
                });
            }
            let gid = nation_dp_secondary(&stock_hull.nation);
            hull.secondary_gun_id = gid.to_string();
            hull.secondary_barrels = stock_hull.secondary_barrels.max(6);
            hull.aa_rating += 2.5;
            tonnage_delta += 210;
            record_tp(18);
        }
        SecondaryPackage::CloseInAaBoost => {
            if hull.ship_class == ShipClass::Merchant {
                return Err(RefitError::InvalidSubsystemForHull {
                    ship: cfg.name.clone(),
                    subsystem: "secondary_aa_boost",
                });
            }
            hull.aa_rating += 3.5;
            tonnage_delta += if hull.ship_class.is_capital_or_cv() {
                130
            } else {
                55
            };
            record_tp(12);
        }
        SecondaryPackage::Removed => {
            if stock_hull.secondary_barrels == 0 {
                return Err(RefitError::InvalidSubsystemForHull {
                    ship: cfg.name.clone(),
                    subsystem: "secondary_removed",
                });
            }
            tonnage_delta -= (stock_hull.secondary_barrels as i64) * 30;
            hull.secondary_barrels = 0;
            hull.secondary_gun_id = String::new();
            record_tp(if hull.ship_class.is_capital_or_cv() {
                -28
            } else {
                -18
            });
        }
    }

    // --- Torpedo Package ---
    let mut has_oxygen_torpedoes = false;
    let mut has_heavy_torpedo_upgrade = false;
    match cfg.torpedo_package {
        TorpedoPackage::Stock => {
            if !hull.torpedo_id.is_empty() {
                if let Some(td) = reg.torpedoes.get(&hull.torpedo_id) {
                    has_oxygen_torpedoes = td.is_oxygen;
                }
            }
        }
        TorpedoPackage::HeavyOrOxygen => {
            if stock_hull.torpedo_tubes == 0 {
                return Err(RefitError::InvalidSubsystemForHull {
                    ship: cfg.name.clone(),
                    subsystem: "torpedo_heavy",
                });
            }
            if !stock_hull.torpedo_mounts.is_empty()
                && stock_hull
                    .torpedo_mounts
                    .iter()
                    .all(|m| m.kind.is_submerged())
            {
                return Err(RefitError::InvalidSubsystemForHull {
                    ship: cfg.name.clone(),
                    subsystem: "torpedo_heavy_on_submerged",
                });
            }
            if stock_hull.nation == "IJN" && reg.torpedoes.contains_key("torp_610_type93_ijn") {
                hull.torpedo_id = "torp_610_type93_ijn".to_string();
                has_oxygen_torpedoes = true;
                tonnage_delta += 55 + (stock_hull.torpedo_tubes as i64) * 8;
                record_tp(22);
            } else {
                has_heavy_torpedo_upgrade = true;
                tonnage_delta += 40 + (stock_hull.torpedo_tubes as i64) * 6;
                record_tp(15);
            }
        }
        TorpedoPackage::Removed => {
            if stock_hull.torpedo_tubes == 0 {
                return Err(RefitError::InvalidSubsystemForHull {
                    ship: cfg.name.clone(),
                    subsystem: "torpedo_removed",
                });
            }
            tonnage_delta -= (stock_hull.torpedo_tubes as i64) * 22;
            let refund_raw = ((stock_hull.torpedo_tubes * 3).clamp(10, 32)) as i32;
            hull.torpedo_tubes = 0;
            hull.torpedo_salvos = 0;
            hull.torpedo_mounts.clear();
            hull.torpedo_id = String::new();
            record_tp(-refund_raw);
        }
    }

    // --- Propulsion Package ---
    let mut max_speed_hex = if stock_hull.locked_refit {
        stock_hull.max_speed_hex
    } else {
        stock_hull.max_speed_hex.min(redline.max_speed_hex)
    };
    let mut boiler_redundancy = 0u8;
    let mut has_high_pressure_machinery = false;
    match cfg.propulsion_package {
        PropulsionPackage::Stock => {}
        PropulsionPackage::HighPressureBoost => {
            if hull.ship_class == ShipClass::Merchant {
                return Err(RefitError::InvalidSubsystemForHull {
                    ship: cfg.name.clone(),
                    subsystem: "propulsion_boost",
                });
            }
            has_high_pressure_machinery = true;
            let boost_cap = match hull.ship_class {
                ShipClass::DD => 6,
                ShipClass::CL | ShipClass::CA | ShipClass::BC => 5,
                ShipClass::BB | ShipClass::CV => 4,
                ShipClass::Merchant => 2,
            };
            max_speed_hex = (max_speed_hex + 1).min(redline.max_speed_hex + 1).min(boost_cap);
            cruise_knots += 2.5;
            tonnage_delta += ((stock_hull.tonnage as f64) * 0.025).round().max(55.0) as i64;
            record_tp(if hull.ship_class.is_capital_or_cv() {
                25
            } else {
                15
            });
        }
        PropulsionPackage::CompartmentalizedRedundancy => {
            if matches!(hull.ship_class, ShipClass::Merchant | ShipClass::DD) {
                return Err(RefitError::InvalidSubsystemForHull {
                    ship: cfg.name.clone(),
                    subsystem: "propulsion_redundancy",
                });
            }
            boiler_redundancy = 1;
            tonnage_delta += ((stock_hull.tonnage as f64) * 0.028).round().max(120.0) as i64;
            record_tp(18);
        }
    }

    // --- CV Air Wing Allocation ---
    if let Some(wing) = cfg.cv_air_wing {
        if hull.ship_class != ShipClass::CV {
            return Err(RefitError::InvalidSubsystemForHull {
                ship: cfg.name.clone(),
                subsystem: "cv_air_wing",
            });
        }
        let capacity = (stock_hull.carrier_recon_flights
            + stock_hull.carrier_fighter_flights
            + stock_hull.carrier_torpedo_flights)
            .min(6);
        let requested = wing
            .recon
            .saturating_add(wing.fighter)
            .saturating_add(wing.torpedo);
        if requested != capacity {
            return Err(RefitError::InvalidCarrierAirWing {
                ship: cfg.name.clone(),
                requested,
                capacity,
            });
        }
        let torp_diff = wing.torpedo as i32 - stock_hull.carrier_torpedo_flights as i32;
        record_tp(torp_diff * 5);
        hull.carrier_recon_flights = wing.recon;
        hull.carrier_fighter_flights = wing.fighter;
        hull.carrier_torpedo_flights = wing.torpedo;
    }

    // --- Unified General Equipment Pool (2..=4 slots + mutex groups) ---
    let slot_cap = if stock_hull.locked_refit {
        hull.equipment_slots
    } else {
        hull.equipment_slots.min(redline.equipment_slots)
    };
    if cfg.equipment_ids.len() > slot_cap as usize {
        return Err(RefitError::TooManyEquipmentSlots {
            ship: cfg.name.clone(),
            count: cfg.equipment_ids.len(),
            max: slot_cap,
        });
    }

    let flash_protection = stock_hull.default_flash_protection;
    let mut has_anti_flash_upgrade = false;
    let mut floatplanes = stock_hull.floatplanes;
    let mut catapults = stock_hull.catapults;
    let mut smoke_charges = stock_hull.smoke_charges;
    let mut extra_smoke_duration = 0u8;
    let mut has_met_station = false;
    let mut has_enhanced_fc = false;
    let mut has_radar_fc = false;
    let mut has_aa_director = false;
    let mut has_elite_dc = false;
    let mut has_aux_steering = false;
    let mut has_deck_reload = false;
    let mut has_enhanced_illum = false;
    let mut has_fleet_radio = false;
    let mut has_torpedo_director = false;

    let mut seen_eq: BTreeSet<&str> = BTreeSet::new();
    let mut seen_mutex: BTreeMap<String, String> = BTreeMap::new();
    for eq_id in &cfg.equipment_ids {
        if !seen_eq.insert(eq_id.as_str()) {
            return Err(RefitError::DuplicateEquipment {
                ship: cfg.name.clone(),
                equipment_id: eq_id.clone(),
            });
        }
        let eq = reg
            .equipment
            .get(eq_id)
            .ok_or_else(|| RefitError::UnknownEquipment(eq_id.clone()))?;
        if eq.hidden && !stock_hull.default_equipment_ids.contains(eq_id) {
            return Err(RefitError::EquipmentDisallowedForClass {
                ship: cfg.name.clone(),
                equipment_id: eq_id.clone(),
                class: hull.ship_class,
            });
        }
        if !eq.allowed_classes.contains(&hull.ship_class) {
            return Err(RefitError::EquipmentDisallowedForClass {
                ship: cfg.name.clone(),
                equipment_id: eq_id.clone(),
                class: hull.ship_class,
            });
        }
        if let Some(group) = &eq.mutex_group {
            if let Some(existing) = seen_mutex.insert(group.clone(), eq_id.clone()) {
                return Err(RefitError::ConflictingEquipmentGroup {
                    ship: cfg.name.clone(),
                    group: group.clone(),
                    first: existing,
                    second: eq_id.clone(),
                });
            }
        }
        record_tp(eq.tp_cost as i32);
        tonnage_delta += eq.tonnage_cost as i64;
        match eq.effect {
            EquipmentEffect::MeteorologicalStation => has_met_station = true,
            EquipmentEffect::AntiFlashDoors => has_anti_flash_upgrade = true,
            EquipmentEffect::EnhancedFireControl => has_enhanced_fc = true,
            EquipmentEffect::RadarFireControl => has_radar_fc = true,
            EquipmentEffect::AaDirector => has_aa_director = true,
            EquipmentEffect::EliteDamageControl => has_elite_dc = true,
            EquipmentEffect::AuxiliarySteering => has_aux_steering = true,
            EquipmentEffect::CatapultFloatplane => {
                floatplanes = floatplanes.saturating_add(1);
                catapults = catapults.saturating_add(1).min(2);
            }
            EquipmentEffect::HeavySmokeGenerator => {
                smoke_charges = smoke_charges.saturating_add(2);
                extra_smoke_duration = extra_smoke_duration.saturating_add(1);
            }
            EquipmentEffect::DeckTorpedoReload => {
                if hull.torpedo_tubes == 0
                    || stock_hull
                        .torpedo_mounts
                        .iter()
                        .all(|m| m.kind.is_submerged())
                {
                    return Err(RefitError::EquipmentDisallowedForClass {
                        ship: cfg.name.clone(),
                        equipment_id: eq_id.clone(),
                        class: hull.ship_class,
                    });
                }
                has_deck_reload = true;
            }
            EquipmentEffect::EnhancedIllumination => has_enhanced_illum = true,
            EquipmentEffect::FleetFlagshipRadio => has_fleet_radio = true,
            EquipmentEffect::ExperimentalKamponBoilers => {
                boiler_redundancy = boiler_redundancy.max(1);
            }
            EquipmentEffect::DualRadarSuite => {
                has_radar_fc = true;
                has_aa_director = true;
            }
            EquipmentEffect::ZeroTorpedoDirector => {
                has_torpedo_director = true;
            }
        }
    }

    // --- Displacement Bands & Overweight Draft Penalty ---
    let min_possible_tons = ((stock_hull.tonnage as f64) * 0.72).round() as i64;
    let displacement_tons = (stock_hull.tonnage as i64 + tonnage_delta).max(min_possible_tons) as u32;
    if displacement_tons > stock_hull.max_tonnage {
        return Err(RefitError::DisplacementExceeded {
            ship: cfg.name.clone(),
            displacement_tons,
            max_tonnage: stock_hull.max_tonnage,
        });
    }
    let is_overweight = displacement_tons > stock_hull.overweight_tonnage;
    if is_overweight {
        max_speed_hex = max_speed_hex.saturating_sub(1).max(redline.min_speed_hex);
        cruise_knots = (cruise_knots - 1.5).max(10.0);
        hull.buoyancy = (hull.buoyancy * 0.92).round();
    }
    hull.main_gun_id = main_gun_id.clone();
    hull.tonnage = displacement_tons;

    // --- TP Refund (60%) & 85% Base TP Floor ---
    let refund_tp = ((saved_tp as f64) * 0.60).floor() as i32;
    let min_tp = ((stock_hull.base_tp as f64) * 0.85).ceil() as i32;
    let total_tp = (stock_hull.base_tp as i32 + added_tp - refund_tp)
        .max(min_tp)
        .max(1) as u32;

    Ok(ValidatedShipDesign {
        schema_version: BLUEPRINT_SCHEMA_VERSION,
        name: cfg.name.clone(),
        main_gun_id,
        belt_armor_mm,
        deck_armor_mm,
        turret_armor_mm,
        tds_level,
        armor_scheme: cfg.armor_scheme,
        secondary_package: cfg.secondary_package,
        torpedo_package: cfg.torpedo_package,
        propulsion_package: cfg.propulsion_package,
        displacement_tons,
        is_overweight,
        boiler_redundancy,
        has_high_pressure_machinery,
        has_oxygen_torpedoes,
        has_heavy_torpedo_upgrade,
        max_speed_hex,
        cruise_knots,
        severe_turn_penalty_pulses: redline.severe_turn_penalty_pulses,
        torpedo_defense,
        flash_protection,
        has_anti_flash_upgrade,
        floatplanes,
        catapults,
        smoke_charges,
        extra_smoke_duration,
        has_met_station,
        has_enhanced_fc,
        has_radar_fc,
        has_aa_director,
        has_elite_dc,
        has_aux_steering,
        has_deck_reload,
        has_enhanced_illum,
        has_fleet_radio,
        has_torpedo_director,
        is_flagship: cfg.flagship,
        hull,
        total_tp,
    })
}

/// Validates a full squadron against TP budget, ship count cap (1..=10), optional mandatory screen ship, and CV cap.
pub fn validate_fleet(
    reg: &DataRegistry,
    configs: &[ShipBlueprintConfig],
    tp_budget: u32,
) -> Result<Vec<ValidatedShipDesign>, RefitError> {
    validate_fleet_with_options(reg, configs, tp_budget, true)
}

pub fn validate_fleet_with_options(
    reg: &DataRegistry,
    configs: &[ShipBlueprintConfig],
    tp_budget: u32,
    require_screen_ship: bool,
) -> Result<Vec<ValidatedShipDesign>, RefitError> {
    validate_fleet_with_options_ext(reg, configs, tp_budget, require_screen_ship, false)
}

pub fn validate_campaign_npc_fleet(
    reg: &DataRegistry,
    configs: &[ShipBlueprintConfig],
    tp_budget: u32,
) -> Result<Vec<ValidatedShipDesign>, RefitError> {
    validate_fleet_with_options_ext(reg, configs, tp_budget, false, true)
}

fn validate_fleet_with_options_ext(
    reg: &DataRegistry,
    configs: &[ShipBlueprintConfig],
    tp_budget: u32,
    require_screen_ship: bool,
    allow_campaign_only: bool,
) -> Result<Vec<ValidatedShipDesign>, RefitError> {
    if configs.is_empty() || configs.len() > 10 {
        return Err(RefitError::FleetSizeOutOfRange {
            count: configs.len(),
            min: 1,
            max: 10,
        });
    }

    let mut validated = Vec::with_capacity(configs.len());
    let mut spent = 0u32;
    let mut has_screen = false;
    let mut cv_count = 0usize;
    let mut flagship_count = 0usize;
    let mut unique_counts: BTreeMap<String, usize> = BTreeMap::new();

    for cfg in configs {
        let d = validate_ship_design_with_options(reg, cfg, allow_campaign_only)?;
        if d.hull.unique_per_fleet {
            let entry = unique_counts.entry(d.hull.id.clone()).or_insert(0);
            *entry += 1;
            if *entry > 1 {
                return Err(RefitError::DuplicateUniqueHull {
                    hull_id: d.hull.id.clone(),
                    count: *entry,
                });
            }
        }
        spent = spent.saturating_add(d.total_tp);
        if matches!(d.hull.ship_class, ShipClass::DD | ShipClass::CL) {
            has_screen = true;
        }
        if d.hull.ship_class == ShipClass::CV {
            cv_count += 1;
        }
        if cfg.flagship {
            flagship_count += 1;
        }
        validated.push(d);
    }

    if spent > tp_budget {
        return Err(RefitError::FleetBudgetExceeded {
            spent,
            budget: tp_budget,
        });
    }
    if require_screen_ship && !has_screen {
        return Err(RefitError::MissingScreenShip);
    }
    let max_cv = if tp_budget >= 1500 { 2 } else { 1 };
    if cv_count > max_cv {
        return Err(RefitError::TooManyCarriers {
            count: cv_count,
            max: max_cv,
        });
    }
    if flagship_count > 1 {
        return Err(RefitError::TooManyFlagships {
            count: flagship_count,
        });
    }
    Ok(validated)
}

/// Canonical 1,000 TP Royal Navy Home Fleet task force.
/// 460 (Warspite) + 200 (Kent) + 125 (Emerald) + 80 (Vampire) + 80 (Wessex) + 55 (Whitley) = 1,000 TP.
pub fn iron_mist_sample_fleet() -> Vec<ShipBlueprintConfig> {
    vec![
        ShipBlueprintConfig::stock("HMS Warspite", "bb_queen_elizabeth")
            .with_equipment(&["anti_flash", "enhanced_fc", "met_station"])
            .as_flagship(),
        ShipBlueprintConfig::stock("HMS Kent", "ca_county").with_equipment(&["floatplane_rig"]),
        ShipBlueprintConfig::stock("HMS Emerald", "cl_emerald").with_equipment(&["star_shells"]),
        ShipBlueprintConfig::stock("HMS Vampire", "dd_v_and_w").with_equipment(&["heavy_smoke"]),
        ShipBlueprintConfig::stock("HMS Wessex", "dd_v_and_w").with_equipment(&["heavy_smoke"]),
        ShipBlueprintConfig::stock("HMS Whitley", "dd_v_and_w"),
    ]
}

/// Canonical 995 TP IJN Combined Fleet task force.
/// 335 (Kongo) + 205 (Hosho) + 185 (Myoko) + 120 (Sendai) + 75 (Fubuki) + 75 (Shirayuki) = 995 TP.
pub fn swift_shadow_sample_fleet() -> Vec<ShipBlueprintConfig> {
    vec![
        ShipBlueprintConfig::stock("IJN Kongō", "bc_kongo")
            .with_equipment(&["anti_flash"])
            .as_flagship(),
        ShipBlueprintConfig::stock("IJN Hōshō", "cv_hosho"),
        ShipBlueprintConfig::stock("IJN Myōkō", "ca_myoko"),
        ShipBlueprintConfig::stock("IJN Sendai", "cl_sendai").with_equipment(&["star_shells"]),
        ShipBlueprintConfig::stock("IJN Fubuki", "dd_fubuki"),
        ShipBlueprintConfig::stock("IJN Shirayuki", "dd_fubuki"),
    ]
}

/// Canonical 995 TP USN Battle Fleet task force.
/// 450 (Colorado) + 210 (Northampton) + 135 (Omaha) + 75 (Clemson) + 75 (Barker) + 50 (Edsall) = 995 TP.
pub fn usn_battle_fleet() -> Vec<ShipBlueprintConfig> {
    vec![
        ShipBlueprintConfig::stock("USS Colorado", "bb_colorado")
            .with_equipment(&["enhanced_fc", "met_station"])
            .as_flagship(),
        ShipBlueprintConfig::stock("USS Northampton", "ca_northampton")
            .with_equipment(&["floatplane_rig"]),
        ShipBlueprintConfig::stock("USS Omaha", "cl_omaha").with_equipment(&["star_shells"]),
        ShipBlueprintConfig::stock("USS Clemson", "dd_clemson").with_equipment(&["heavy_smoke"]),
        ShipBlueprintConfig::stock("USS Barker", "dd_clemson").with_equipment(&["heavy_smoke"]),
        ShipBlueprintConfig::stock("USS Edsall", "dd_clemson"),
    ]
}

/// Canonical 600 TP Kriegsmarine Raider Squadron task force.
/// 270 (Admiral Graf Spee) + 200 (Admiral Hipper) + 75 (Wolf) + 55 (Luchs) = 600 TP.
pub fn km_raider_squadron_fleet() -> Vec<ShipBlueprintConfig> {
    vec![
        ShipBlueprintConfig::stock("KMS Admiral Graf Spee", "bc_deutschland")
            .with_equipment(&["anti_flash"])
            .as_flagship(),
        ShipBlueprintConfig::stock("KMS Admiral Hipper", "ca_hipper")
            .with_equipment(&["star_shells"]),
        ShipBlueprintConfig::stock("KMS Wolf", "dd_raubtier").with_equipment(&["star_shells"]),
        ShipBlueprintConfig::stock("KMS Luchs", "dd_raubtier"),
    ]
}

/// Canonical 600 TP Marine Nationale Force de Raid task force.
/// 325 (Dunkerque) + 130 (Duguay-Trouin) + 85 (Bourrasque) + 60 (Simoun) = 600 TP.
pub fn mn_force_de_raid_fleet() -> Vec<ShipBlueprintConfig> {
    vec![
        ShipBlueprintConfig::stock("MN Dunkerque", "bc_dunkerque")
            .with_equipment(&["anti_flash"])
            .as_flagship(),
        ShipBlueprintConfig::stock("MN Duguay-Trouin", "cl_duguay_trouin")
            .with_equipment(&["heavy_smoke"]),
        ShipBlueprintConfig::stock("MN Bourrasque", "dd_bourrasque")
            .with_equipment(&["heavy_smoke"]),
        ShipBlueprintConfig::stock("MN Simoun", "dd_bourrasque"),
    ]
}
