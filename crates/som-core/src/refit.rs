//! Treaty Points (TP) fleet builder and strict historical class redline validator.
//! Guarantees ahistorical builds (e.g., 420mm gun on a DD) are rejected at compile/load time.

use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

use crate::data::{DataRegistry, EquipmentEffect, HullDef, ShipClass};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ShipBlueprintConfig {
    pub name: String,
    pub hull_id: String,
    /// Optional main gun override (still strictly bounded by class caliber redlines).
    #[serde(default)]
    pub main_gun_override: Option<String>,
    /// Belt armor delta in mm (bounded by class redlines).
    #[serde(default)]
    pub belt_delta_mm: f64,
    /// Deck armor delta in mm (bounded by class redlines).
    #[serde(default)]
    pub deck_delta_mm: f64,
    /// Installed special equipment IDs (duplicates forbidden).
    #[serde(default)]
    pub equipment_ids: Vec<String>,
    /// Optional flagship designation (+10% VP if sunk).
    #[serde(default)]
    pub flagship: bool,
}

impl ShipBlueprintConfig {
    pub fn stock(name: impl Into<String>, hull_id: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            hull_id: hull_id.into(),
            main_gun_override: None,
            belt_delta_mm: 0.0,
            deck_delta_mm: 0.0,
            equipment_ids: Vec::new(),
            flagship: false,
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

    pub fn as_flagship(mut self) -> Self {
        self.flagship = true;
        self
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ValidatedShipDesign {
    pub name: String,
    pub hull: HullDef,
    pub main_gun_id: String,
    pub belt_armor_mm: f64,
    pub deck_armor_mm: f64,
    pub max_speed_hex: u8,
    pub cruise_knots: f64,
    pub severe_turn_penalty_pulses: u8,
    pub torpedo_defense: f64,
    pub flash_protection: bool,
    pub has_anti_flash_upgrade: bool,
    pub has_torpedo_bulge: bool,
    pub floatplanes: u8,
    #[serde(default)]
    pub catapults: u8,
    pub smoke_charges: u8,
    pub extra_smoke_duration: u8,
    pub has_met_station: bool,
    pub has_enhanced_fc: bool,
    pub has_deck_reload: bool,
    pub has_enhanced_illum: bool,
    #[serde(default)]
    pub has_fleet_radio: bool,
    pub is_flagship: bool,
    pub total_tp: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum RefitError {
    UnknownHull(String),
    UnknownGun(String),
    UnknownEquipment(String),
    MissingClassRedline(ShipClass),
    InvalidArmorDelta {
        ship: String,
        part: &'static str,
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
    TooManyEquipmentSlots {
        ship: String,
        count: usize,
        max: u8,
    },
    DuplicateEquipment {
        ship: String,
        equipment_id: String,
    },
    EquipmentDisallowedForClass {
        ship: String,
        equipment_id: String,
        class: ShipClass,
    },
    RefitPointsExceeded {
        ship: String,
        spent: u32,
        max: u32,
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
}

impl std::fmt::Display for RefitError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{self:?}")
    }
}

pub fn validate_ship_design(
    reg: &DataRegistry,
    cfg: &ShipBlueprintConfig,
) -> Result<ValidatedShipDesign, RefitError> {
    let hull = reg
        .hulls
        .get(&cfg.hull_id)
        .ok_or_else(|| RefitError::UnknownHull(cfg.hull_id.clone()))?
        .clone();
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

    let main_gun_id = cfg
        .main_gun_override
        .clone()
        .unwrap_or_else(|| hull.main_gun_id.clone());
    let gun = reg
        .guns
        .get(&main_gun_id)
        .ok_or_else(|| RefitError::UnknownGun(main_gun_id.clone()))?;
    let stock_gun = reg
        .guns
        .get(&hull.main_gun_id)
        .ok_or_else(|| RefitError::UnknownGun(hull.main_gun_id.clone()))?;

    if hull.fore_turrets + hull.aft_turrets > 0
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

    let belt_armor_mm = hull.belt_armor_mm + cfg.belt_delta_mm;
    if belt_armor_mm < redline.belt_min_mm || belt_armor_mm > redline.belt_max_mm {
        return Err(RefitError::ArmorOutOfRange {
            ship: cfg.name.clone(),
            part: "belt",
            value_mm: belt_armor_mm.round() as i32,
            min_mm: redline.belt_min_mm.round() as u32,
            max_mm: redline.belt_max_mm.round() as u32,
        });
    }
    let deck_armor_mm = hull.deck_armor_mm + cfg.deck_delta_mm;
    if deck_armor_mm < redline.deck_min_mm || deck_armor_mm > redline.deck_max_mm {
        return Err(RefitError::ArmorOutOfRange {
            ship: cfg.name.clone(),
            part: "deck",
            value_mm: deck_armor_mm.round() as i32,
            min_mm: redline.deck_min_mm.round() as u32,
            max_mm: redline.deck_max_mm.round() as u32,
        });
    }

    let slot_cap = hull.equipment_slots.min(redline.equipment_slots);
    if cfg.equipment_ids.len() > slot_cap as usize {
        return Err(RefitError::TooManyEquipmentSlots {
            ship: cfg.name.clone(),
            count: cfg.equipment_ids.len(),
            max: slot_cap,
        });
    }

    let mut refit_tp = 0u32;
    let armor_added = cfg.belt_delta_mm.max(0.0) + cfg.deck_delta_mm.max(0.0) * 1.5;
    refit_tp = refit_tp.saturating_add((armor_added * 0.5).ceil() as u32);

    // Charge TP for upgrading main gun caliber beyond stock (Ch. 07 Iron Rule #1)
    let caliber_delta_mm = (gun.caliber_mm - stock_gun.caliber_mm).max(0.0);
    if caliber_delta_mm > 0.0 {
        refit_tp = refit_tp.saturating_add((caliber_delta_mm * 0.75).ceil() as u32);
    }

    let flash_protection = hull.default_flash_protection;
    let mut has_anti_flash_upgrade = false;
    let mut has_torpedo_bulge = false;
    let mut floatplanes = hull.floatplanes;
    let mut catapults = hull.catapults;
    let mut smoke_charges = hull.smoke_charges;
    let mut extra_smoke_duration = 0u8;
    let mut torpedo_defense = hull.torpedo_defense;
    let mut cruise_knots = hull.cruise_knots;
    let mut max_speed_hex = hull.max_speed_hex.min(redline.max_speed_hex);
    let mut has_met_station = false;
    let mut has_enhanced_fc = false;
    let mut has_deck_reload = false;
    let mut has_enhanced_illum = false;
    let mut has_fleet_radio = false;

    let mut seen_eq: BTreeSet<&str> = BTreeSet::new();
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
        if !eq.allowed_classes.contains(&hull.ship_class) {
            return Err(RefitError::EquipmentDisallowedForClass {
                ship: cfg.name.clone(),
                equipment_id: eq_id.clone(),
                class: hull.ship_class,
            });
        }
        refit_tp = refit_tp.saturating_add(eq.tp_cost);
        match eq.effect {
            EquipmentEffect::MeteorologicalStation => has_met_station = true,
            EquipmentEffect::AntiFlashDoors => has_anti_flash_upgrade = true,
            EquipmentEffect::EnhancedFireControl => has_enhanced_fc = true,
            EquipmentEffect::CatapultFloatplane => {
                floatplanes = floatplanes.saturating_add(1);
                catapults = catapults.saturating_add(1).min(2);
            }
            EquipmentEffect::HeavySmokeGenerator => {
                smoke_charges = smoke_charges.saturating_add(2);
                extra_smoke_duration = extra_smoke_duration.saturating_add(1);
            }
            EquipmentEffect::DeckTorpedoReload => has_deck_reload = true,
            EquipmentEffect::EnhancedIllumination => has_enhanced_illum = true,
            EquipmentEffect::TorpedoBulge => {
                has_torpedo_bulge = true;
                // Multiplicative 30% torpedo damage reduction, -0.5 kt cruise speed (Ch. 07 L53)
                torpedo_defense = (1.0 - (1.0 - torpedo_defense) * 0.70).min(0.65);
                cruise_knots = (cruise_knots - 0.5).max(10.0);
            }
            EquipmentEffect::FleetFlagshipRadio => has_fleet_radio = true,
        }
    }

    // Weight conservation (Ch. 07 Iron Rule #1): heavy net armor + gun up-gunning trades 1 hex speed
    // when freeboard margin is exceeded without shedding weight elsewhere.
    let net_weight_score = cfg.belt_delta_mm + cfg.deck_delta_mm * 1.5 + caliber_delta_mm * 1.2;
    if net_weight_score > 45.0 && max_speed_hex > redline.min_speed_hex {
        max_speed_hex -= 1;
        cruise_knots = (cruise_knots - 1.5).max(10.0);
    }

    if refit_tp > hull.max_refit_points {
        return Err(RefitError::RefitPointsExceeded {
            ship: cfg.name.clone(),
            spent: refit_tp,
            max: hull.max_refit_points,
        });
    }

    let total_tp = hull.base_tp.saturating_add(refit_tp);
    Ok(ValidatedShipDesign {
        name: cfg.name.clone(),
        main_gun_id,
        belt_armor_mm,
        deck_armor_mm,
        max_speed_hex,
        cruise_knots,
        severe_turn_penalty_pulses: redline.severe_turn_penalty_pulses,
        torpedo_defense,
        flash_protection,
        has_anti_flash_upgrade,
        has_torpedo_bulge,
        floatplanes,
        catapults,
        smoke_charges,
        extra_smoke_duration,
        has_met_station,
        has_enhanced_fc,
        has_deck_reload,
        has_enhanced_illum,
        has_fleet_radio,
        is_flagship: cfg.flagship,
        hull,
        total_tp,
    })
}

/// Validates a full squadron against TP budget, ship count cap (1..=10), mandatory screen ship, and CV cap.
pub fn validate_fleet(
    reg: &DataRegistry,
    configs: &[ShipBlueprintConfig],
    tp_budget: u32,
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

    for cfg in configs {
        let d = validate_ship_design(reg, cfg)?;
        spent = spent.saturating_add(d.total_tp);
        if matches!(d.hull.ship_class, ShipClass::DD | ShipClass::CL) {
            has_screen = true;
        }
        if d.hull.ship_class == ShipClass::CV {
            cv_count += 1;
        }
        validated.push(d);
    }

    if spent > tp_budget {
        return Err(RefitError::FleetBudgetExceeded {
            spent,
            budget: tp_budget,
        });
    }
    if !has_screen {
        return Err(RefitError::MissingScreenShip);
    }
    let max_cv = if tp_budget >= 1500 { 2 } else { 1 };
    if cv_count > max_cv {
        return Err(RefitError::TooManyCarriers {
            count: cv_count,
            max: max_cv,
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

/// Canonical 1,000 TP IJN Combined Fleet task force.
/// 335 (Kongo) + 210 (Hosho) + 185 (Myoko) + 120 (Sendai) + 75 (Fubuki) + 75 (Shirayuki) = 1,000 TP.
pub fn swift_shadow_sample_fleet() -> Vec<ShipBlueprintConfig> {
    vec![
        ShipBlueprintConfig::stock("IJN Kongō", "bc_kongo")
            .with_equipment(&["anti_flash"])
            .as_flagship(),
        ShipBlueprintConfig::stock("IJN Hōshō", "cv_hosho").with_equipment(&["met_station"]),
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
