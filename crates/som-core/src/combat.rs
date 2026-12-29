//! Gunnery resolution, auto shell selection, high-variance critical hits
//! (including rare HMS Hood-style magazine detonation), 3-track survival,
//! 4-stack Severe Fire full-ship shutdown, and automatic damage control.

use serde::{Deserialize, Serialize};

use crate::ballistics::{
    base_range_accuracy, compute_ballistics, evaluate_armor_zone, ArmorZoneResult, PenOutcome,
};
use crate::data::{GunDef, ShipClass, WeatherKind};
use crate::rng::DeterministicRng;
use crate::weather::weather_modifiers;

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum ShellType {
    AP,
    HE,
}

impl ShellType {
    pub const fn as_str(self) -> &'static str {
        match self {
            ShellType::AP => "AP",
            ShellType::HE => "HE",
        }
    }
}

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum ShellPreference {
    #[default]
    Auto,
    PreferAP,
    PreferHE,
}

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum DcPriority {
    #[default]
    Balanced,
    Flooding,
    Fire,
    PropulsionAndFc,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum CritKind {
    MagazineDetonation,
    TurretBurnout,
    RudderJam,
    BoilerRupture,
    BridgeFcHit,
    WaterlineBreach,
    StandardCitadel,
}

impl CritKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            CritKind::MagazineDetonation => "magazine_detonation",
            CritKind::TurretBurnout => "turret_burnout",
            CritKind::RudderJam => "rudder_jam",
            CritKind::BoilerRupture => "boiler_rupture",
            CritKind::BridgeFcHit => "bridge_fc_hit",
            CritKind::WaterlineBreach => "waterline_breach",
            CritKind::StandardCitadel => "standard_citadel",
        }
    }
}

#[derive(Copy, Clone, Debug)]
pub struct ShotContext {
    pub range_hex: u32,
    pub attacker_class: ShipClass,
    pub target_class: ShipClass,
    pub target_belt_mm: f64,
    pub target_deck_mm: f64,
    /// Baseline hull flash-door safety (`false` = missing flash doors -> 2.0x detonation risk).
    pub target_flash_protection: bool,
    /// Upgraded anti-flash doors refit (`true` = -55% detonation risk).
    pub target_anti_flash_upgrade: bool,
    pub aspect_obliquity_cos: f64,
    pub straddle_bonus: f64,
    pub air_spot_bonus: f64,
    pub enhanced_fc: bool,
    pub weather: WeatherKind,
    pub smoke_acc_penalty: f64,
    pub attacker_turning: bool,
    pub attacker_flank: bool,
    pub attacker_fc_damaged: bool,
    pub crossing_t_bonus: bool,
    pub multi_ship_penalty: f64,
    pub target_speed_hex: u8,
    pub shell_pref: ShellPreference,
    pub concentrated_fire: bool,
}

#[derive(Copy, Clone, Debug)]
pub struct ShellHitResult {
    pub hit: bool,
    pub shell_type: ShellType,
    pub outcome: PenOutcome,
    pub structure_dmg: f64,
    pub buoyancy_dmg: f64,
    pub fire_added: u8,
    pub crit: Option<CritKind>,
}

/// Static shell selection helper (used when ballistic context is unavailable).
pub fn select_shell(gun: &GunDef, target_class: ShipClass, pref: ShellPreference) -> ShellType {
    match pref {
        ShellPreference::PreferAP => ShellType::AP,
        ShellPreference::PreferHE => ShellType::HE,
        ShellPreference::Auto => {
            if gun.is_heavy {
                match target_class {
                    ShipClass::BB | ShipClass::BC | ShipClass::CA => ShellType::AP,
                    ShipClass::CL | ShipClass::DD | ShipClass::CV | ShipClass::Merchant => {
                        ShellType::HE
                    }
                }
            } else if gun.caliber_mm >= 200.0 {
                match target_class {
                    ShipClass::CA | ShipClass::CL => ShellType::AP,
                    _ => ShellType::HE,
                }
            } else if gun.caliber_mm >= 150.0 && target_class == ShipClass::CL {
                ShellType::AP
            } else {
                ShellType::HE
            }
        }
    }
}

/// Physics-aware automatic shell selection using current range, obliquity, and armor zone.
pub fn select_shell_for_context(gun: &GunDef, ctx: &ShotContext) -> ShellType {
    match ctx.shell_pref {
        ShellPreference::PreferAP => ShellType::AP,
        ShellPreference::PreferHE => ShellType::HE,
        ShellPreference::Auto => {
            if matches!(ctx.target_class, ShipClass::DD | ShipClass::Merchant)
                || ctx.target_belt_mm <= 25.0
            {
                return ShellType::HE;
            }
            let obliq = ctx.aspect_obliquity_cos.clamp(0.45, 1.0);
            match evaluate_armor_zone(
                gun,
                ctx.range_hex,
                ctx.target_belt_mm,
                ctx.target_deck_mm,
                obliq,
            ) {
                ArmorZoneResult::BeltPenetrated | ArmorZoneResult::DeckPenetrated => ShellType::AP,
                ArmorZoneResult::Immune => ShellType::HE,
            }
        }
    }
}

/// Computes clamped hit probability `[0.01, 0.65]` for one shell.
pub fn compute_hit_probability(gun: &GunDef, ctx: &ShotContext) -> f64 {
    let base = base_range_accuracy(gun, ctx.range_hex);
    if base <= 0.0 {
        return 0.0;
    }
    let wm = weather_modifiers(ctx.weather);
    let weather_mod = if ctx.attacker_class == ShipClass::DD {
        wm.dd_gun_acc_mod
    } else {
        wm.gun_acc_mod
    };
    let turn_mod = if ctx.attacker_turning { -0.10 } else { 0.0 };
    let flank_mod = if ctx.attacker_flank { -0.05 } else { 0.0 };
    let fc_dmg_mod = if ctx.attacker_fc_damaged { -0.15 } else { 0.0 };
    let fc_eq_mod = if ctx.enhanced_fc { 0.03 } else { 0.0 };
    let cross_t_mod = if ctx.crossing_t_bonus { 0.15 } else { 0.0 };
    let conc_mod = if ctx.concentrated_fire { 0.15 } else { 0.0 };
    let hit_cap = if ctx.concentrated_fire { 0.75 } else { 0.65 };
    let speed_mod = match ctx.target_speed_hex {
        0 => 0.08,
        1..=2 => 0.0,
        3 => -0.03,
        4 => -0.06,
        _ => -0.10,
    };

    (base
        + ctx.straddle_bonus
        + ctx.air_spot_bonus
        + weather_mod
        + turn_mod
        + flank_mod
        + fc_dmg_mod
        + fc_eq_mod
        + cross_t_mod
        + conc_mod
        + speed_mod
        - ctx.smoke_acc_penalty.max(0.0)
        - ctx.multi_ship_penalty.max(0.0))
        .clamp(0.01, hit_cap)
}

/// Rolls the full realistic high-variance critical table upon a citadel penetration.
pub fn roll_citadel_crit(
    rng: &mut DeterministicRng,
    target_flash_protection: bool,
    target_anti_flash_upgrade: bool,
    target_is_heavy_gun_hit: bool,
) -> CritKind {
    // Base magazine detonation rate: 1.5%–3%, doubled without stock flash doors,
    // reduced by 55% (* 0.45) when upgraded anti-flash doors are installed.
    let base_det = if target_is_heavy_gun_hit { 0.03 } else { 0.015 };
    let stock_mult = if target_flash_protection { 1.0 } else { 2.0 };
    let upgrade_mult = if target_anti_flash_upgrade { 0.45 } else { 1.0 };
    let det_prob = base_det * stock_mult * upgrade_mult;

    let roll = rng.next_f64();
    if roll < det_prob {
        return CritKind::MagazineDetonation;
    }
    let rem = roll - det_prob;
    if rem < 0.12 {
        CritKind::TurretBurnout
    } else if rem < 0.22 {
        CritKind::RudderJam
    } else if rem < 0.38 {
        CritKind::BoilerRupture
    } else if rem < 0.50 {
        CritKind::BridgeFcHit
    } else if rem < 0.68 {
        CritKind::WaterlineBreach
    } else {
        CritKind::StandardCitadel
    }
}

/// Resolves a single shell fired from `gun`.
pub fn resolve_shell(rng: &mut DeterministicRng, gun: &GunDef, ctx: &ShotContext) -> ShellHitResult {
    let shell_type = select_shell_for_context(gun, ctx);
    let p_hit = compute_hit_probability(gun, ctx);
    if !rng.chance(p_hit) {
        return ShellHitResult {
            hit: false,
            shell_type,
            outcome: PenOutcome::BounceOrShatter,
            structure_dmg: 0.0,
            buoyancy_dmg: 0.0,
            fire_added: 0,
            crit: None,
        };
    }

    match shell_type {
        ShellType::HE => {
            let variance = 0.85 + rng.next_f64() * 0.35;
            let armor_mit = (1.0 - ctx.target_belt_mm / 900.0).clamp(0.55, 1.0);
            let dmg = gun.he_damage * variance * armor_mit;
            let fire_added = u8::from(rng.chance(gun.he_fire_chance));
            // Ch. 05: HE damages exposed rangefinders/FC or turrets with low probability
            let crit_mult = if ctx.concentrated_fire { 1.5 } else { 1.0 };
            let crit = if rng.chance(0.06 * crit_mult) {
                Some(CritKind::BridgeFcHit)
            } else if gun.is_heavy && ctx.target_belt_mm <= 30.0 && rng.chance(0.05 * crit_mult) {
                Some(CritKind::TurretBurnout)
            } else {
                None
            };
            ShellHitResult {
                hit: true,
                shell_type,
                outcome: PenOutcome::NormalPenetration,
                structure_dmg: dmg,
                buoyancy_dmg: dmg * 0.08,
                fire_added,
                crit,
            }
        }
        ShellType::AP => {
            // Overpenetration on unarmored/thin hulls (DD, Merchant, CV belt <= 25mm)
            let overpen_prob = if ctx.target_belt_mm <= 25.0 && gun.caliber_mm >= 203.0 {
                0.72
            } else if ctx.target_belt_mm <= 25.0 && gun.caliber_mm >= 150.0 {
                0.45
            } else {
                0.0
            };
            if overpen_prob > 0.0 && rng.chance(overpen_prob) {
                let dmg = gun.ap_damage * (0.15 + rng.next_f64() * 0.10);
                let minor_crit = if rng.chance(0.10) {
                    Some(CritKind::BridgeFcHit)
                } else {
                    None
                };
                return ShellHitResult {
                    hit: true,
                    shell_type,
                    outcome: PenOutcome::Overpenetration,
                    structure_dmg: dmg,
                    buoyancy_dmg: dmg * 0.10,
                    fire_added: 0,
                    crit: minor_crit,
                };
            }

            let obliq = ctx.aspect_obliquity_cos.clamp(0.45, 1.0);
            let zone = evaluate_armor_zone(
                gun,
                ctx.range_hex,
                ctx.target_belt_mm,
                ctx.target_deck_mm,
                obliq,
            );
            let b = compute_ballistics(gun, ctx.range_hex);
            let variance = 0.85 + rng.next_f64() * 0.35;

            let outcome = match zone {
                ArmorZoneResult::Immune => {
                    let eff_belt = ctx.target_belt_mm.max(10.0) / obliq;
                    let belt_ratio = b.belt_pen_mm / eff_belt;
                    let deck_ratio = if b.angle_of_fall_deg >= 12.0 {
                        b.deck_pen_mm / ctx.target_deck_mm.max(8.0)
                    } else {
                        0.0
                    };
                    let best_ratio = belt_ratio.max(deck_ratio);
                    // Ch. 05 L58: pen < 85% of effective armor always bounces/shatters
                    if best_ratio < 0.85 {
                        PenOutcome::BounceOrShatter
                    } else if rng.chance(0.16) {
                        PenOutcome::NormalPenetration
                    } else if rng.chance(0.18) {
                        PenOutcome::Overpenetration
                    } else {
                        PenOutcome::BounceOrShatter
                    }
                }
                ArmorZoneResult::BeltPenetrated | ArmorZoneResult::DeckPenetrated => {
                    let eff_ratio = match zone {
                        ArmorZoneResult::BeltPenetrated => {
                            b.belt_pen_mm / (ctx.target_belt_mm.max(10.0) / obliq)
                        }
                        _ => b.deck_pen_mm / ctx.target_deck_mm.max(8.0),
                    };
                    let max_cit = if ctx.target_belt_mm <= 5.0 { 0.15 } else { 0.72 };
                    let conc_cit = if ctx.concentrated_fire { 0.08 } else { 0.0 };
                    let cit_chance = (0.30 + (eff_ratio - 1.0) * 0.45 + conc_cit).clamp(0.15, max_cit);
                    if rng.chance(cit_chance) {
                        PenOutcome::CitadelPenetration
                    } else {
                        PenOutcome::NormalPenetration
                    }
                }
            };

            match outcome {
                PenOutcome::BounceOrShatter => ShellHitResult {
                    hit: true,
                    shell_type,
                    outcome,
                    // Ch. 05 L58: 0%–10% scratch damage
                    structure_dmg: gun.ap_damage * (rng.next_f64() * 0.10),
                    buoyancy_dmg: 0.0,
                    fire_added: 0,
                    crit: None,
                },
                PenOutcome::Overpenetration => ShellHitResult {
                    hit: true,
                    shell_type,
                    outcome,
                    // Ch. 05 L59: 15%–25% damage
                    structure_dmg: gun.ap_damage * (0.15 + rng.next_f64() * 0.10),
                    buoyancy_dmg: gun.ap_damage * 0.05,
                    fire_added: 0,
                    crit: if rng.chance(0.08) {
                        Some(CritKind::BridgeFcHit)
                    } else {
                        None
                    },
                },
                PenOutcome::NormalPenetration => {
                    // Ch. 05 L60: 40%–65% standard damage with chance of non-catastrophic module damage
                    let dmg_mult = 0.40 + rng.next_f64() * 0.25;
                    let minor_crit = if rng.chance(0.10) {
                        let r = rng.next_f64();
                        if r < 0.40 {
                            Some(CritKind::BridgeFcHit)
                        } else if r < 0.75 {
                            Some(CritKind::BoilerRupture)
                        } else {
                            Some(CritKind::RudderJam)
                        }
                    } else {
                        None
                    };
                    ShellHitResult {
                        hit: true,
                        shell_type,
                        outcome,
                        structure_dmg: gun.ap_damage * dmg_mult * variance,
                        buoyancy_dmg: gun.ap_damage * 0.14 * variance,
                        fire_added: u8::from(rng.chance(0.12)),
                        crit: minor_crit,
                    }
                }
                PenOutcome::CitadelPenetration => {
                    let crit = roll_citadel_crit(
                        rng,
                        ctx.target_flash_protection,
                        ctx.target_anti_flash_upgrade,
                        gun.is_heavy,
                    );
                    // Ch. 05 L61: 100%–150% damage
                    let cit_mult = 1.0 + rng.next_f64() * 0.50;
                    let mut struct_dmg = gun.ap_damage * cit_mult;
                    let mut buoy_dmg = gun.ap_damage * 0.35 * variance;
                    let mut fire_added = u8::from(rng.chance(0.22));
                    if crit == CritKind::TurretBurnout {
                        // Ch. 05 L75: 2–3 fire stacks
                        fire_added = 2 + u8::from(rng.chance(0.45));
                        struct_dmg *= 1.15;
                    } else if crit == CritKind::WaterlineBreach {
                        buoy_dmg *= 2.0;
                    }
                    ShellHitResult {
                        hit: true,
                        shell_type,
                        outcome,
                        structure_dmg: struct_dmg,
                        buoyancy_dmg: buoy_dmg,
                        fire_added,
                        crit: Some(crit),
                    }
                }
            }
        }
    }
}

/// Checks if a ship is in 4-stack Severe Fire full-ship shutdown.
/// While shut down, guns/torpedoes/aviation/propulsion/steering halt, but auto DC remains active!
pub const fn is_severe_fire_shutdown(fire_stacks: u8) -> bool {
    fire_stacks >= 4
}

/// Probability of secondary magazine detonation at end of turn (applies at 3–4 fire stacks).
pub fn secondary_fire_detonation_chance(
    fire_stacks: u8,
    anti_flash_upgrade: bool,
    dc_priority_fire: bool,
) -> f64 {
    let base = match fire_stacks {
        3 => 0.03,
        4 => 0.06,
        _ => 0.0,
    };
    let flash_mult = if anti_flash_upgrade { 0.45 } else { 1.0 };
    let dc_mult = if dc_priority_fire { 0.55 } else { 1.0 };
    base * flash_mult * dc_mult
}
