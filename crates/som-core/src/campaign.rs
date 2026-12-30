//! Single-player campaign definitions and stage-level fleet/equipment restriction validation.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use crate::data::{DataRegistry, ShipClass};
use crate::refit::{
    validate_fleet_with_options, ArmorScheme, CvAirWingConfig, PropulsionPackage, RefitError,
    SecondaryPackage, ShipBlueprintConfig, TorpedoPackage, ValidatedShipDesign,
    BLUEPRINT_SCHEMA_VERSION,
};
use crate::toml_lite::{
    opt_bool, opt_bool_some, opt_f64, opt_str, opt_str_array, opt_u32, opt_u32_some, opt_u8_some,
    parse_toml, req_str, req_u32, TomlTable,
};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CampaignDef {
    pub id: String,
    pub name: String,
    pub description: String,
    pub order: u32,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct CampaignStageRules {
    pub require_screen_ship: bool,
    pub allow_add_ships: bool,
    pub max_added_ships: Option<u8>,
    pub allow_remove_ships: bool,
    pub allow_change_initial_hull: bool,
    pub allowed_new_hulls: Vec<String>,
    pub allowed_new_classes: Vec<ShipClass>,
    pub allowed_new_nations: Vec<String>,
    pub allowed_equipment: Option<Vec<String>>,
    pub forbidden_equipment: Vec<String>,
    pub new_ship_allowed_equipment: Option<Vec<String>>,
    pub new_ship_forbidden_equipment: Vec<String>,
    pub new_ship_max_equipment_slots: Option<u8>,
    pub forbidden_secondary_packages: Vec<SecondaryPackage>,
    pub forbidden_torpedo_packages: Vec<TorpedoPackage>,
    pub forbidden_propulsion_packages: Vec<PropulsionPackage>,
    pub allow_main_gun_swap: bool,
    pub allow_armor_refit: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CampaignShipSlot {
    pub slot_id: String,
    pub blueprint: ShipBlueprintConfig,
    pub removable: Option<bool>,
    pub locked_fitting: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CampaignStageDef {
    pub id: String,
    pub campaign_id: String,
    pub order: u32,
    pub prerequisite_stage_ids: Vec<String>,
    pub name: String,
    pub briefing: String,
    pub scenario_id: String,
    pub blue_tp_budget: u32,
    pub red_tp_budget: u32,
    pub seed: Option<u32>,
    pub rules: CampaignStageRules,
    pub initial_blue_fleet: Vec<CampaignShipSlot>,
    pub red_fleet: Vec<ShipBlueprintConfig>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub enum CampaignValidationError {
    UnknownStage(String),
    UnknownSlotId {
        ship: String,
        slot_id: String,
    },
    DuplicateSlotId {
        slot_id: String,
    },
    InitialShipRemoved {
        slot_id: String,
        name: String,
    },
    InitialHullChanged {
        ship: String,
        expected_hull: String,
        found_hull: String,
    },
    LockedShipModified {
        ship: String,
    },
    AddShipForbidden {
        ship: String,
    },
    TooManyAddedShips {
        added: usize,
        max: u8,
    },
    NewShipHullForbidden {
        ship: String,
        hull_id: String,
    },
    NewShipClassForbidden {
        ship: String,
        class: ShipClass,
    },
    NewShipNationForbidden {
        ship: String,
        nation: String,
    },
    EquipmentForbiddenOnStage {
        ship: String,
        equipment_id: String,
    },
    EquipmentForbiddenOnNewShip {
        ship: String,
        equipment_id: String,
    },
    NewShipTooManyEquipment {
        ship: String,
        count: usize,
        max: u8,
    },
    SubsystemForbiddenOnStage {
        ship: String,
        subsystem: String,
    },
    MainGunSwapForbidden {
        ship: String,
    },
    ArmorRefitForbidden {
        ship: String,
    },
    Refit(RefitError),
}

impl fmt::Display for CampaignValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownStage(id) => write!(f, "UnknownStage: unknown campaign stage '{id}'"),
            Self::UnknownSlotId { ship, slot_id } => {
                write!(f, "UnknownSlotId: ship '{ship}' uses unknown campaign slot '{slot_id}'")
            }
            Self::DuplicateSlotId { slot_id } => {
                write!(f, "DuplicateSlotId: duplicate campaign slot '{slot_id}'")
            }
            Self::InitialShipRemoved { slot_id, name } => {
                write!(f, "InitialShipRemoved: initial ship '{name}' ({slot_id}) cannot be removed")
            }
            Self::InitialHullChanged {
                ship,
                expected_hull,
                found_hull,
            } => write!(
                f,
                "InitialHullChanged: ship '{ship}' must keep hull '{expected_hull}', got '{found_hull}'"
            ),
            Self::LockedShipModified { ship } => {
                write!(f, "LockedShipModified: ship '{ship}' fitting is locked by stage rules")
            }
            Self::AddShipForbidden { ship } => {
                write!(f, "AddShipForbidden: cannot add new ship '{ship}' in this stage")
            }
            Self::TooManyAddedShips { added, max } => {
                write!(f, "TooManyAddedShips: added {added} ships (max {max})")
            }
            Self::NewShipHullForbidden { ship, hull_id } => {
                write!(f, "NewShipHullForbidden: new ship '{ship}' hull '{hull_id}' is not allowed")
            }
            Self::NewShipClassForbidden { ship, class } => write!(
                f,
                "NewShipClassForbidden: new ship '{ship}' class '{}' is not allowed",
                class.as_str()
            ),
            Self::NewShipNationForbidden { ship, nation } => {
                write!(f, "NewShipNationForbidden: new ship '{ship}' nation '{nation}' is not allowed")
            }
            Self::EquipmentForbiddenOnStage { ship, equipment_id } => write!(
                f,
                "EquipmentForbiddenOnStage: ship '{ship}' cannot equip '{equipment_id}' in this stage"
            ),
            Self::EquipmentForbiddenOnNewShip { ship, equipment_id } => write!(
                f,
                "EquipmentForbiddenOnNewShip: new ship '{ship}' cannot equip '{equipment_id}'"
            ),
            Self::NewShipTooManyEquipment { ship, count, max } => write!(
                f,
                "NewShipTooManyEquipment: new ship '{ship}' has {count} equipment items (max {max})"
            ),
            Self::SubsystemForbiddenOnStage { ship, subsystem } => write!(
                f,
                "SubsystemForbiddenOnStage: ship '{ship}' subsystem '{subsystem}' is forbidden in this stage"
            ),
            Self::MainGunSwapForbidden { ship } => {
                write!(f, "MainGunSwapForbidden: ship '{ship}' cannot swap main gun in this stage")
            }
            Self::ArmorRefitForbidden { ship } => {
                write!(f, "ArmorRefitForbidden: ship '{ship}' cannot modify armor/TDS in this stage")
            }
            Self::Refit(err) => write!(f, "{err}"),
        }
    }
}

impl std::error::Error for CampaignValidationError {}

fn parse_cv_air_wing(raw: Option<String>) -> Result<Option<CvAirWingConfig>, String> {
    let Some(s) = raw else {
        return Ok(None);
    };
    let s = s.trim();
    if s.is_empty() {
        return Ok(None);
    }
    let parts: Vec<&str> = s.split(',').map(|p| p.trim()).collect();
    if parts.len() != 3 {
        return Err(format!(
            "invalid cv_air_wing '{s}', expected 'recon,fighter,torpedo'"
        ));
    }
    let recon = parts[0]
        .parse::<u8>()
        .map_err(|_| format!("invalid cv_air_wing recon in '{s}'"))?;
    let fighter = parts[1]
        .parse::<u8>()
        .map_err(|_| format!("invalid cv_air_wing fighter in '{s}'"))?;
    let torpedo = parts[2]
        .parse::<u8>()
        .map_err(|_| format!("invalid cv_air_wing torpedo in '{s}'"))?;
    Ok(Some(CvAirWingConfig {
        recon,
        fighter,
        torpedo,
    }))
}

fn parse_ship_blueprint(t: &TomlTable, slot_id: Option<String>) -> Result<ShipBlueprintConfig, String> {
    let name = req_str(t, "name")?;
    let hull_id = req_str(t, "hull_id")?;
    let main_gun_override = opt_str(t, "main_gun_override")?.filter(|s| !s.trim().is_empty());
    let secondary_package = match opt_str(t, "secondary_package")? {
        Some(s) => SecondaryPackage::parse_str(&s)?,
        None => SecondaryPackage::Stock,
    };
    let torpedo_package = match opt_str(t, "torpedo_package")? {
        Some(s) => TorpedoPackage::parse_str(&s)?,
        None => TorpedoPackage::Stock,
    };
    let propulsion_package = match opt_str(t, "propulsion_package")? {
        Some(s) => PropulsionPackage::parse_str(&s)?,
        None => PropulsionPackage::Stock,
    };
    let armor_scheme = match opt_str(t, "armor_scheme")? {
        Some(s) => ArmorScheme::parse_str(&s)?,
        None => ArmorScheme::AllOrNothing,
    };
    let equipment_ids = opt_str_array(t, "equipment_ids")?.unwrap_or_default();
    let cv_air_wing = parse_cv_air_wing(opt_str(t, "cv_air_wing")?)?;

    Ok(ShipBlueprintConfig {
        schema_version: BLUEPRINT_SCHEMA_VERSION,
        name,
        hull_id,
        main_gun_override,
        secondary_package,
        torpedo_package,
        propulsion_package,
        cv_air_wing,
        belt_delta_mm: opt_f64(t, "belt_delta_mm", 0.0)?,
        deck_delta_mm: opt_f64(t, "deck_delta_mm", 0.0)?,
        turret_delta_mm: opt_f64(t, "turret_delta_mm", 0.0)?,
        tds_level: opt_u8_some(t, "tds_level")?,
        armor_scheme,
        equipment_ids,
        flagship: opt_bool(t, "flagship", false)?,
        campaign_slot_id: slot_id,
    })
}

pub fn parse_campaigns_toml(
    src: &str,
) -> Result<(BTreeMap<String, CampaignDef>, BTreeMap<String, CampaignStageDef>), String> {
    if src.trim().is_empty() {
        return Ok((BTreeMap::new(), BTreeMap::new()));
    }
    let doc = parse_toml(src)?;

    let mut campaigns = BTreeMap::new();
    for t in doc.get_array("campaign") {
        let id = req_str(t, "id")?;
        let c = CampaignDef {
            id: id.clone(),
            name: req_str(t, "name")?,
            description: opt_str(t, "description")?.unwrap_or_default(),
            order: opt_u32(t, "order", 0)?,
        };
        if campaigns.insert(id.clone(), c).is_some() {
            return Err(format!("duplicate campaign id '{id}'"));
        }
    }

    let mut stages = BTreeMap::new();
    for t in doc.get_array("campaign_stage") {
        let id = req_str(t, "id")?;
        let allowed_new_classes = opt_str_array(t, "allowed_new_classes")?
            .unwrap_or_default()
            .into_iter()
            .map(|s| ShipClass::parse(&s))
            .collect::<Result<Vec<_>, _>>()?;
        let forbidden_secondary_packages = opt_str_array(t, "forbidden_secondary_packages")?
            .unwrap_or_default()
            .into_iter()
            .map(|s| SecondaryPackage::parse_str(&s))
            .collect::<Result<Vec<_>, _>>()?;
        let forbidden_torpedo_packages = opt_str_array(t, "forbidden_torpedo_packages")?
            .unwrap_or_default()
            .into_iter()
            .map(|s| TorpedoPackage::parse_str(&s))
            .collect::<Result<Vec<_>, _>>()?;
        let forbidden_propulsion_packages = opt_str_array(t, "forbidden_propulsion_packages")?
            .unwrap_or_default()
            .into_iter()
            .map(|s| PropulsionPackage::parse_str(&s))
            .collect::<Result<Vec<_>, _>>()?;

        let rules = CampaignStageRules {
            require_screen_ship: opt_bool(t, "require_screen_ship", true)?,
            allow_add_ships: opt_bool(t, "allow_add_ships", false)?,
            max_added_ships: opt_u8_some(t, "max_added_ships")?,
            allow_remove_ships: opt_bool(t, "allow_remove_ships", false)?,
            allow_change_initial_hull: opt_bool(t, "allow_change_initial_hull", false)?,
            allowed_new_hulls: opt_str_array(t, "allowed_new_hulls")?.unwrap_or_default(),
            allowed_new_classes,
            allowed_new_nations: opt_str_array(t, "allowed_new_nations")?.unwrap_or_default(),
            allowed_equipment: opt_str_array(t, "allowed_equipment")?,
            forbidden_equipment: opt_str_array(t, "forbidden_equipment")?.unwrap_or_default(),
            new_ship_allowed_equipment: opt_str_array(t, "new_ship_allowed_equipment")?,
            new_ship_forbidden_equipment: opt_str_array(t, "new_ship_forbidden_equipment")?
                .unwrap_or_default(),
            new_ship_max_equipment_slots: opt_u8_some(t, "new_ship_max_equipment_slots")?,
            forbidden_secondary_packages,
            forbidden_torpedo_packages,
            forbidden_propulsion_packages,
            allow_main_gun_swap: opt_bool(t, "allow_main_gun_swap", true)?,
            allow_armor_refit: opt_bool(t, "allow_armor_refit", true)?,
        };

        let blue_tp_budget = req_u32(t, "blue_tp_budget")?;
        let red_tp_budget = opt_u32(t, "red_tp_budget", blue_tp_budget)?;
        let stage = CampaignStageDef {
            id: id.clone(),
            campaign_id: req_str(t, "campaign_id")?,
            order: opt_u32(t, "order", 0)?,
            prerequisite_stage_ids: opt_str_array(t, "prerequisite_stage_ids")?.unwrap_or_default(),
            name: req_str(t, "name")?,
            briefing: opt_str(t, "briefing")?.unwrap_or_default(),
            scenario_id: req_str(t, "scenario_id")?,
            blue_tp_budget,
            red_tp_budget,
            seed: opt_u32_some(t, "seed")?,
            rules,
            initial_blue_fleet: Vec::new(),
            red_fleet: Vec::new(),
        };
        if stages.insert(id.clone(), stage).is_some() {
            return Err(format!("duplicate campaign_stage id '{id}'"));
        }
    }

    for t in doc.get_array("campaign_blue_ship") {
        let stage_id = req_str(t, "stage_id")?;
        let slot_id = req_str(t, "slot_id")?;
        let stage = stages
            .get_mut(&stage_id)
            .ok_or_else(|| format!("campaign_blue_ship references unknown stage '{stage_id}'"))?;
        if stage
            .initial_blue_fleet
            .iter()
            .any(|s| s.slot_id == slot_id)
        {
            return Err(format!(
                "campaign stage '{stage_id}' has duplicate blue slot_id '{slot_id}'"
            ));
        }
        let blueprint = parse_ship_blueprint(t, Some(slot_id.clone()))?;
        let slot = CampaignShipSlot {
            slot_id,
            blueprint,
            removable: opt_bool_some(t, "removable")?,
            locked_fitting: opt_bool(t, "locked_fitting", false)?,
        };
        stage.initial_blue_fleet.push(slot);
    }

    for t in doc.get_array("campaign_red_ship") {
        let stage_id = req_str(t, "stage_id")?;
        let stage = stages
            .get_mut(&stage_id)
            .ok_or_else(|| format!("campaign_red_ship references unknown stage '{stage_id}'"))?;
        let blueprint = parse_ship_blueprint(t, None)?;
        stage.red_fleet.push(blueprint);
    }

    Ok((campaigns, stages))
}

fn normalized_eq_ids(ids: &[String]) -> Vec<&str> {
    let mut out: Vec<&str> = ids.iter().map(|s| s.as_str()).collect();
    out.sort_unstable();
    out
}

fn effective_gun<'a>(cfg: &'a ShipBlueprintConfig, stock_gun_id: &'a str) -> &'a str {
    cfg.main_gun_override
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or(stock_gun_id)
}

fn same_locked_fitting(
    cfg: &ShipBlueprintConfig,
    base: &ShipBlueprintConfig,
    stock_gun_id: &str,
    stock_tds_level: u8,
) -> bool {
    cfg.hull_id == base.hull_id
        && effective_gun(cfg, stock_gun_id) == effective_gun(base, stock_gun_id)
        && cfg.secondary_package == base.secondary_package
        && cfg.torpedo_package == base.torpedo_package
        && cfg.propulsion_package == base.propulsion_package
        && cfg.cv_air_wing == base.cv_air_wing
        && (cfg.belt_delta_mm - base.belt_delta_mm).abs() <= 1e-6
        && (cfg.deck_delta_mm - base.deck_delta_mm).abs() <= 1e-6
        && (cfg.turret_delta_mm - base.turret_delta_mm).abs() <= 1e-6
        && cfg.tds_level.unwrap_or(stock_tds_level) == base.tds_level.unwrap_or(stock_tds_level)
        && cfg.armor_scheme == base.armor_scheme
        && cfg.flagship == base.flagship
        && normalized_eq_ids(&cfg.equipment_ids) == normalized_eq_ids(&base.equipment_ids)
}

pub fn validate_campaign_fleet(
    reg: &DataRegistry,
    stage_id: &str,
    configs: &[ShipBlueprintConfig],
) -> Result<Vec<ValidatedShipDesign>, CampaignValidationError> {
    let stage = reg
        .campaign_stages
        .get(stage_id)
        .ok_or_else(|| CampaignValidationError::UnknownStage(stage_id.to_string()))?;
    let rules = &stage.rules;

    let slot_map: BTreeMap<&str, &CampaignShipSlot> = stage
        .initial_blue_fleet
        .iter()
        .map(|s| (s.slot_id.as_str(), s))
        .collect();

    let mut seen_slots: BTreeSet<&str> = BTreeSet::new();
    let mut added_ships: Vec<&ShipBlueprintConfig> = Vec::new();
    let mut entries: Vec<(&ShipBlueprintConfig, Option<&CampaignShipSlot>)> =
        Vec::with_capacity(configs.len());

    for cfg in configs {
        if let Some(slot_id) = cfg.campaign_slot_id.as_deref() {
            let slot = slot_map.get(slot_id).copied().ok_or_else(|| {
                CampaignValidationError::UnknownSlotId {
                    ship: cfg.name.clone(),
                    slot_id: slot_id.to_string(),
                }
            })?;
            if !seen_slots.insert(slot_id) {
                return Err(CampaignValidationError::DuplicateSlotId {
                    slot_id: slot_id.to_string(),
                });
            }
            if !rules.allow_change_initial_hull && cfg.hull_id != slot.blueprint.hull_id {
                return Err(CampaignValidationError::InitialHullChanged {
                    ship: cfg.name.clone(),
                    expected_hull: slot.blueprint.hull_id.clone(),
                    found_hull: cfg.hull_id.clone(),
                });
            }
            if slot.locked_fitting {
                let base_hull = reg.hulls.get(&slot.blueprint.hull_id).ok_or_else(|| {
                    CampaignValidationError::Refit(RefitError::UnknownHull(
                        slot.blueprint.hull_id.clone(),
                    ))
                })?;
                if !same_locked_fitting(
                    cfg,
                    &slot.blueprint,
                    &base_hull.main_gun_id,
                    base_hull.stock_tds_level,
                ) {
                    return Err(CampaignValidationError::LockedShipModified {
                        ship: cfg.name.clone(),
                    });
                }
            }
            entries.push((cfg, Some(slot)));
        } else {
            added_ships.push(cfg);
            entries.push((cfg, None));
        }
    }

    for slot in &stage.initial_blue_fleet {
        let can_remove = slot.removable.unwrap_or(rules.allow_remove_ships);
        if !can_remove && !seen_slots.contains(slot.slot_id.as_str()) {
            return Err(CampaignValidationError::InitialShipRemoved {
                slot_id: slot.slot_id.clone(),
                name: slot.blueprint.name.clone(),
            });
        }
    }

    let check_new_hull_rules = |cfg: &ShipBlueprintConfig| -> Result<(), CampaignValidationError> {
        let hull = reg.hulls.get(&cfg.hull_id).ok_or_else(|| {
            CampaignValidationError::Refit(RefitError::UnknownHull(cfg.hull_id.clone()))
        })?;
        if !rules.allowed_new_hulls.is_empty()
            && !rules.allowed_new_hulls.iter().any(|h| h == &hull.id)
        {
            return Err(CampaignValidationError::NewShipHullForbidden {
                ship: cfg.name.clone(),
                hull_id: hull.id.clone(),
            });
        }
        if !rules.allowed_new_classes.is_empty()
            && !rules.allowed_new_classes.contains(&hull.ship_class)
        {
            return Err(CampaignValidationError::NewShipClassForbidden {
                ship: cfg.name.clone(),
                class: hull.ship_class,
            });
        }
        if !rules.allowed_new_nations.is_empty()
            && !rules
                .allowed_new_nations
                .iter()
                .any(|n| n.eq_ignore_ascii_case(&hull.nation))
        {
            return Err(CampaignValidationError::NewShipNationForbidden {
                ship: cfg.name.clone(),
                nation: hull.nation.clone(),
            });
        }
        Ok(())
    };

    for (cfg, slot_opt) in &entries {
        if let Some(slot) = slot_opt {
            if rules.allow_change_initial_hull && cfg.hull_id != slot.blueprint.hull_id {
                check_new_hull_rules(cfg)?;
            }
        }
    }

    if !added_ships.is_empty() {
        if !rules.allow_add_ships {
            return Err(CampaignValidationError::AddShipForbidden {
                ship: added_ships[0].name.clone(),
            });
        }
        if let Some(max) = rules.max_added_ships {
            if added_ships.len() > max as usize {
                return Err(CampaignValidationError::TooManyAddedShips {
                    added: added_ships.len(),
                    max,
                });
            }
        }
        for cfg in &added_ships {
            check_new_hull_rules(cfg)?;
        }
    }

    for (cfg, slot_opt) in entries {
        let is_new = slot_opt.is_none();
        let hull = reg.hulls.get(&cfg.hull_id).ok_or_else(|| {
            CampaignValidationError::Refit(RefitError::UnknownHull(cfg.hull_id.clone()))
        })?;

        for eq_id in &cfg.equipment_ids {
            if rules.forbidden_equipment.iter().any(|f| f == eq_id) {
                return Err(CampaignValidationError::EquipmentForbiddenOnStage {
                    ship: cfg.name.clone(),
                    equipment_id: eq_id.clone(),
                });
            }
            if let Some(allowed) = &rules.allowed_equipment {
                let inherit_stage_whitelist = !is_new || rules.new_ship_allowed_equipment.is_none();
                if inherit_stage_whitelist && !allowed.iter().any(|a| a == eq_id) {
                    return Err(CampaignValidationError::EquipmentForbiddenOnStage {
                        ship: cfg.name.clone(),
                        equipment_id: eq_id.clone(),
                    });
                }
            }
        }

        if is_new {
            if let Some(max_eq) = rules.new_ship_max_equipment_slots {
                if cfg.equipment_ids.len() > max_eq as usize {
                    return Err(CampaignValidationError::NewShipTooManyEquipment {
                        ship: cfg.name.clone(),
                        count: cfg.equipment_ids.len(),
                        max: max_eq,
                    });
                }
            }
            for eq_id in &cfg.equipment_ids {
                if rules.new_ship_forbidden_equipment.iter().any(|f| f == eq_id) {
                    return Err(CampaignValidationError::EquipmentForbiddenOnNewShip {
                        ship: cfg.name.clone(),
                        equipment_id: eq_id.clone(),
                    });
                }
                if let Some(new_allowed) = &rules.new_ship_allowed_equipment {
                    if !new_allowed.iter().any(|a| a == eq_id) {
                        return Err(CampaignValidationError::EquipmentForbiddenOnNewShip {
                            ship: cfg.name.clone(),
                            equipment_id: eq_id.clone(),
                        });
                    }
                }
            }
        }

        if !rules.allow_main_gun_swap {
            let expected_gun = match slot_opt {
                Some(slot) if cfg.hull_id == slot.blueprint.hull_id => {
                    effective_gun(&slot.blueprint, &hull.main_gun_id)
                }
                _ => hull.main_gun_id.as_str(),
            };
            if effective_gun(cfg, &hull.main_gun_id) != expected_gun {
                return Err(CampaignValidationError::MainGunSwapForbidden {
                    ship: cfg.name.clone(),
                });
            }
        }

        if !rules.allow_armor_refit {
            let (exp_belt, exp_deck, exp_turret, exp_tds, exp_scheme) = match slot_opt {
                Some(slot) if cfg.hull_id == slot.blueprint.hull_id => (
                    slot.blueprint.belt_delta_mm,
                    slot.blueprint.deck_delta_mm,
                    slot.blueprint.turret_delta_mm,
                    slot.blueprint.tds_level.unwrap_or(hull.stock_tds_level),
                    slot.blueprint.armor_scheme,
                ),
                _ => (
                    0.0,
                    0.0,
                    0.0,
                    hull.stock_tds_level,
                    ArmorScheme::AllOrNothing,
                ),
            };
            let cur_tds = cfg.tds_level.unwrap_or(hull.stock_tds_level);
            if (cfg.belt_delta_mm - exp_belt).abs() > 1e-6
                || (cfg.deck_delta_mm - exp_deck).abs() > 1e-6
                || (cfg.turret_delta_mm - exp_turret).abs() > 1e-6
                || cur_tds != exp_tds
                || cfg.armor_scheme != exp_scheme
            {
                return Err(CampaignValidationError::ArmorRefitForbidden {
                    ship: cfg.name.clone(),
                });
            }
        }

        if rules
            .forbidden_secondary_packages
            .contains(&cfg.secondary_package)
        {
            return Err(CampaignValidationError::SubsystemForbiddenOnStage {
                ship: cfg.name.clone(),
                subsystem: format!("secondary:{}", cfg.secondary_package.as_str()),
            });
        }
        if rules
            .forbidden_torpedo_packages
            .contains(&cfg.torpedo_package)
        {
            return Err(CampaignValidationError::SubsystemForbiddenOnStage {
                ship: cfg.name.clone(),
                subsystem: format!("torpedo:{}", cfg.torpedo_package.as_str()),
            });
        }
        if rules
            .forbidden_propulsion_packages
            .contains(&cfg.propulsion_package)
        {
            return Err(CampaignValidationError::SubsystemForbiddenOnStage {
                ship: cfg.name.clone(),
                subsystem: format!("propulsion:{}", cfg.propulsion_package.as_str()),
            });
        }
    }

    validate_fleet_with_options(reg, configs, stage.blue_tp_budget, rules.require_screen_ship)
        .map_err(CampaignValidationError::Refit)
}

pub fn validate_campaign_cross_refs(reg: &DataRegistry) -> Result<(), String> {
    for stage in reg.campaign_stages.values() {
        if !reg.campaigns.contains_key(&stage.campaign_id) {
            return Err(format!(
                "campaign stage '{}' references unknown campaign '{}'",
                stage.id, stage.campaign_id
            ));
        }
        if !reg.scenarios.contains_key(&stage.scenario_id) {
            return Err(format!(
                "campaign stage '{}' references unknown scenario '{}'",
                stage.id, stage.scenario_id
            ));
        }
        for prereq in &stage.prerequisite_stage_ids {
            if !reg.campaign_stages.contains_key(prereq) {
                return Err(format!(
                    "campaign stage '{}' references unknown prerequisite stage '{}'",
                    stage.id, prereq
                ));
            }
        }
        for eq_id in stage
            .rules
            .allowed_equipment
            .iter()
            .flatten()
            .chain(stage.rules.forbidden_equipment.iter())
            .chain(stage.rules.new_ship_allowed_equipment.iter().flatten())
            .chain(stage.rules.new_ship_forbidden_equipment.iter())
        {
            if !reg.equipment.contains_key(eq_id) {
                return Err(format!(
                    "campaign stage '{}' references unknown equipment '{}'",
                    stage.id, eq_id
                ));
            }
        }
        for hull_id in &stage.rules.allowed_new_hulls {
            if !reg.hulls.contains_key(hull_id) {
                return Err(format!(
                    "campaign stage '{}' references unknown allowed_new_hull '{}'",
                    stage.id, hull_id
                ));
            }
        }

        let initial_blue: Vec<ShipBlueprintConfig> = stage
            .initial_blue_fleet
            .iter()
            .map(|s| s.blueprint.clone())
            .collect();
        validate_campaign_fleet(reg, &stage.id, &initial_blue).map_err(|e| {
            format!(
                "campaign stage '{}' default blue fleet invalid: {e}",
                stage.id
            )
        })?;
        validate_fleet_with_options(reg, &stage.red_fleet, stage.red_tp_budget, false).map_err(
            |e| {
                format!(
                    "campaign stage '{}' red fleet invalid: {e}",
                    stage.id
                )
            },
        )?;
    }

    // Detect prerequisite dependency cycles via 3-color DFS (0=unvisited, 1=visiting, 2=done).
    let mut color: BTreeMap<&str, u8> = BTreeMap::new();
    fn dfs<'a>(
        reg: &'a DataRegistry,
        id: &'a str,
        color: &mut BTreeMap<&'a str, u8>,
    ) -> Result<(), String> {
        color.insert(id, 1);
        if let Some(stage) = reg.campaign_stages.get(id) {
            for prereq in &stage.prerequisite_stage_ids {
                match color.get(prereq.as_str()).copied().unwrap_or(0) {
                    1 => {
                        return Err(format!(
                            "campaign prerequisite cycle detected involving '{id}' -> '{prereq}'"
                        ));
                    }
                    0 => dfs(reg, prereq.as_str(), color)?,
                    _ => {}
                }
            }
        }
        color.insert(id, 2);
        Ok(())
    }
    for stage_id in reg.campaign_stages.keys() {
        if color.get(stage_id.as_str()).copied().unwrap_or(0) == 0 {
            dfs(reg, stage_id.as_str(), &mut color)?;
        }
    }

    Ok(())
}
