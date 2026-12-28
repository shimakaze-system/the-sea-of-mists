//! Treaty Points (TP) fleet builder and strict historical class redline validator.
//! Guarantees ahistorical builds (e.g., 420mm gun on a DD) are rejected at compile/load time.

use crate::data::{DataRegistry, EquipmentEffect, HullDef, ShipClass};

#[derive(Clone, Debug)]
pub struct ShipBlueprintConfig {
    pub name: String,
    pub hull_id: String,
    /// Optional main gun override (still strictly bounded by class caliber redlines).
    pub main_gun_override: Option<String>,
    /// Belt armor delta in mm (bounded by class redlines).
    pub belt_delta_mm: f64,
    /// Deck armor delta in mm (bounded by class redlines).
    pub deck_delta_mm: f64,
    /// Installed special equipment IDs.
    pub equipment_ids: Vec<String>,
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
}

#[derive(Clone, Debug)]
pub struct ValidatedShipDesign {
    pub name: String,
    pub hull: HullDef,
    pub main_gun_id: String,
    pub belt_armor_mm: f64,
    pub deck_armor_mm: f64,
    pub max_speed_hex: u8,
    pub torpedo_defense: f64,
    pub flash_protection: bool,
    pub floatplanes: u8,
    pub smoke_charges: u8,
    pub extra_smoke_duration: u8,
    pub has_met_station: bool,
    pub has_enhanced_fc: bool,
    pub has_deck_reload: bool,
    pub has_enhanced_illum: bool,
    pub total_tp: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RefitError {
    UnknownHull(String),
    UnknownGun(String),
    UnknownEquipment(String),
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
        max_mm: u32,
    },
    TooManyEquipmentSlots {
        ship: String,
        count: usize,
        max: u8,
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
    let redline = &reg.redlines[&hull.ship_class];

    let main_gun_id = cfg
        .main_gun_override
        .clone()
        .unwrap_or_else(|| hull.main_gun_id.clone());
    let gun = reg
        .guns
        .get(&main_gun_id)
        .ok_or_else(|| RefitError::UnknownGun(main_gun_id.clone()))?;

    if gun.caliber_mm < redline.caliber_min_mm || gun.caliber_mm > redline.caliber_max_mm {
        return Err(RefitError::CaliberOutOfRange {
            ship: cfg.name.clone(),
            class: hull.ship_class,
            caliber_mm: gun.caliber_mm.round() as u32,
            min_mm: redline.caliber_min_mm.round() as u32,
            max_mm: redline.caliber_max_mm.round() as u32,
        });
    }

    let belt_armor_mm = hull.belt_armor_mm + cfg.belt_delta_mm;
    if belt_armor_mm < 0.0 || belt_armor_mm > redline.belt_max_mm {
        return Err(RefitError::ArmorOutOfRange {
            ship: cfg.name.clone(),
            part: "belt",
            value_mm: belt_armor_mm.round() as i32,
            max_mm: redline.belt_max_mm.round() as u32,
        });
    }
    let deck_armor_mm = hull.deck_armor_mm + cfg.deck_delta_mm;
    if deck_armor_mm < 0.0 || deck_armor_mm > redline.deck_max_mm {
        return Err(RefitError::ArmorOutOfRange {
            ship: cfg.name.clone(),
            part: "deck",
            value_mm: deck_armor_mm.round() as i32,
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
    refit_tp += (armor_added * 0.5).ceil() as u32;

    let mut flash_protection = hull.default_flash_protection;
    let mut floatplanes = hull.floatplanes;
    let mut smoke_charges = hull.smoke_charges;
    let mut extra_smoke_duration = 0u8;
    let mut torpedo_defense = hull.torpedo_defense;
    let mut has_met_station = false;
    let mut has_enhanced_fc = false;
    let mut has_deck_reload = false;
    let mut has_enhanced_illum = false;

    for eq_id in &cfg.equipment_ids {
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
        refit_tp += eq.tp_cost;
        match eq.effect {
            EquipmentEffect::MeteorologicalStation => has_met_station = true,
            EquipmentEffect::AntiFlashDoors => flash_protection = true,
            EquipmentEffect::EnhancedFireControl => has_enhanced_fc = true,
            EquipmentEffect::CatapultFloatplane => floatplanes = floatplanes.saturating_add(1),
            EquipmentEffect::HeavySmokeGenerator => {
                smoke_charges = smoke_charges.saturating_add(2);
                extra_smoke_duration = extra_smoke_duration.saturating_add(1);
            }
            EquipmentEffect::DeckTorpedoReload => has_deck_reload = true,
            EquipmentEffect::EnhancedIllumination => has_enhanced_illum = true,
            EquipmentEffect::TorpedoBulge => {
                torpedo_defense = (torpedo_defense + 0.30).min(0.65);
            }
        }
    }

    if refit_tp > hull.max_refit_points {
        return Err(RefitError::RefitPointsExceeded {
            ship: cfg.name.clone(),
            spent: refit_tp,
            max: hull.max_refit_points,
        });
    }

    let total_tp = hull.base_tp + refit_tp;
    Ok(ValidatedShipDesign {
        name: cfg.name.clone(),
        main_gun_id,
        belt_armor_mm,
        deck_armor_mm,
        max_speed_hex: hull.max_speed_hex.min(redline.max_speed_hex),
        torpedo_defense,
        flash_protection,
        floatplanes,
        smoke_charges,
        extra_smoke_duration,
        has_met_station,
        has_enhanced_fc,
        has_deck_reload,
        has_enhanced_illum,
        hull,
        total_tp,
    })
}

/// Validates a full squadron against TP budget, mandatory screen ship, and CV cap (<= 1).
pub fn validate_fleet(
    reg: &DataRegistry,
    configs: &[ShipBlueprintConfig],
    tp_budget: u32,
) -> Result<Vec<ValidatedShipDesign>, RefitError> {
    let mut validated = Vec::with_capacity(configs.len());
    let mut spent = 0u32;
    let mut has_screen = false;
    let mut cv_count = 0usize;

    for cfg in configs {
        let d = validate_ship_design(reg, cfg)?;
        spent += d.total_tp;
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
    if cv_count > 1 {
        return Err(RefitError::TooManyCarriers {
            count: cv_count,
            max: 1,
        });
    }
    Ok(validated)
}

/// Canonical 1,000 TP "Iron Mist" balanced squadron from docs/rules Appendix A.
pub fn iron_mist_sample_fleet() -> Vec<ShipBlueprintConfig> {
    vec![
        ShipBlueprintConfig::stock("铁穹号", "BB-01")
            .with_equipment(&["anti_flash", "enhanced_fc", "met_station"]),
        ShipBlueprintConfig::stock("海隼号", "CA-01").with_equipment(&["floatplane_rig"]),
        ShipBlueprintConfig::stock("银雾号", "CL-01").with_equipment(&["star_shells"]),
        ShipBlueprintConfig::stock("利齿-1", "DD-01").with_equipment(&["heavy_smoke"]),
        ShipBlueprintConfig::stock("利齿-2", "DD-01").with_equipment(&["heavy_smoke"]),
        ShipBlueprintConfig::stock("利齿-3", "DD-01"),
    ]
}

/// Rival 1,000 TP "Swift Shadow" high-speed battlecruiser & early carrier squadron.
/// 335 (BC+anti_flash) + 225 (CV+met) + 165 (CA) + 130 (CL+smoke) + 80 (DD+smoke) + 55 (DD) = 990 TP.
pub fn swift_shadow_sample_fleet() -> Vec<ShipBlueprintConfig> {
    vec![
        ShipBlueprintConfig::stock("疾影号", "BC-01").with_equipment(&["anti_flash"]),
        ShipBlueprintConfig::stock("百眼号", "CV-01").with_equipment(&["met_station"]),
        ShipBlueprintConfig::stock("海隼-2", "CA-01"),
        ShipBlueprintConfig::stock("银雾-2", "CL-01").with_equipment(&["heavy_smoke"]),
        ShipBlueprintConfig::stock("利齿-A", "DD-01").with_equipment(&["heavy_smoke"]),
        ShipBlueprintConfig::stock("利齿-B", "DD-01"),
    ]
}
