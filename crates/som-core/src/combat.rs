//! Gunnery resolution, auto shell selection, high-variance critical hits
//! (including rare HMS Hood-style magazine detonation), 3-track survival,
//! 4-stack Severe Fire full-ship shutdown, and automatic damage control.

use crate::ballistics::{
    base_range_accuracy, compute_ballistics, evaluate_armor_zone, ArmorZoneResult, PenOutcome,
};
use crate::data::{GunDef, ShipClass, WeatherKind};
use crate::rng::DeterministicRng;
use crate::weather::weather_modifiers;

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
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

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq)]
pub enum ShellPreference {
    #[default]
    Auto,
    PreferAP,
    PreferHE,
}

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq)]
pub enum DcPriority {
    #[default]
    Balanced,
    Flooding,
    Fire,
    PropulsionAndFc,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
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
    pub target_flash_protection: bool,
    pub aspect_obliquity_cos: f64,
    pub straddle_bonus: f64,
    pub air_spot_bonus: f64,
    pub enhanced_fc: bool,
    pub weather: WeatherKind,
    pub attacker_turning: bool,
    pub attacker_flank: bool,
    pub attacker_fc_damaged: bool,
    pub crossing_t_bonus: bool,
    pub multi_ship_penalty: f64,
    pub target_speed_hex: u8,
    pub shell_pref: ShellPreference,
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

/// Auto shell selection matching docs/rules Chapter 5.3.
pub fn select_shell(gun: &GunDef, target_class: ShipClass, pref: ShellPreference) -> ShellType {
    match pref {
        ShellPreference::PreferAP => ShellType::AP,
        ShellPreference::PreferHE => ShellType::HE,
        ShellPreference::Auto => {
            if !gun.is_heavy {
                match target_class {
                    ShipClass::BB | ShipClass::BC | ShipClass::CA => ShellType::AP,
                    ShipClass::CL | ShipClass::DD | ShipClass::CV => ShellType::HE,
                }
            } else {
                match target_class {
                    ShipClass::BB | ShipClass::BC | ShipClass::CA => ShellType::AP,
                    ShipClass::CL | ShipClass::DD | ShipClass::CV => ShellType::HE,
                }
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
        + speed_mod
        - ctx.multi_ship_penalty)
        .clamp(0.01, 0.65)
}

/// Rolls the full realistic high-variance critical table upon a citadel penetration.
pub fn roll_citadel_crit(
    rng: &mut DeterministicRng,
    target_flash_protection: bool,
    target_is_heavy_gun_hit: bool,
) -> CritKind {
    // Base magazine detonation rate: 1.5%–4% with flash doors, doubled without!
    let base_det = if target_is_heavy_gun_hit { 0.03 } else { 0.015 };
    let det_prob = if target_flash_protection {
        base_det * 0.45 // Anti-flash doors reduce detonation risk by 55%
    } else {
        base_det * 2.0
    };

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
    let shell_type = select_shell(gun, ctx.target_class, ctx.shell_pref);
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
            ShellHitResult {
                hit: true,
                shell_type,
                outcome: PenOutcome::NormalPenetration,
                structure_dmg: dmg,
                buoyancy_dmg: dmg * 0.08,
                fire_added,
                crit: None,
            }
        }
        ShellType::AP => {
            // Large-caliber AP shells often overpenetrate unarmored DDs/light hulls
            if ctx.target_belt_mm < 25.0 && gun.caliber_mm >= 203.0 && rng.chance(0.72) {
                let dmg = gun.ap_damage * (0.15 + rng.next_f64() * 0.10);
                return ShellHitResult {
                    hit: true,
                    shell_type,
                    outcome: PenOutcome::Overpenetration,
                    structure_dmg: dmg,
                    buoyancy_dmg: dmg * 0.10,
                    fire_added: 0,
                    crit: None,
                };
            }

            let zone = evaluate_armor_zone(
                gun,
                ctx.range_hex,
                ctx.target_belt_mm,
                ctx.target_deck_mm,
                ctx.aspect_obliquity_cos,
            );
            let b = compute_ballistics(gun, ctx.range_hex);
            let variance = 0.85 + rng.next_f64() * 0.35;

            let outcome = match zone {
                ArmorZoneResult::Immune => {
                    // Small chance of partial penetration on weak superstructure / upper belt
                    if rng.chance(0.18) {
                        PenOutcome::NormalPenetration
                    } else if rng.chance(0.20) {
                        PenOutcome::Overpenetration
                    } else {
                        PenOutcome::BounceOrShatter
                    }
                }
                ArmorZoneResult::BeltPenetrated | ArmorZoneResult::DeckPenetrated => {
                    let eff_ratio = match zone {
                        ArmorZoneResult::BeltPenetrated => {
                            b.belt_pen_mm / (ctx.target_belt_mm.max(10.0) / ctx.aspect_obliquity_cos)
                        }
                        _ => b.deck_pen_mm / ctx.target_deck_mm.max(8.0),
                    };
                    let cit_chance = (0.30 + (eff_ratio - 1.0) * 0.45).clamp(0.22, 0.72);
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
                    structure_dmg: gun.ap_damage * 0.05,
                    buoyancy_dmg: 0.0,
                    fire_added: 0,
                    crit: None,
                },
                PenOutcome::Overpenetration => ShellHitResult {
                    hit: true,
                    shell_type,
                    outcome,
                    structure_dmg: gun.ap_damage * 0.20,
                    buoyancy_dmg: gun.ap_damage * 0.05,
                    fire_added: 0,
                    crit: None,
                },
                PenOutcome::NormalPenetration => ShellHitResult {
                    hit: true,
                    shell_type,
                    outcome,
                    structure_dmg: gun.ap_damage * 0.52 * variance,
                    buoyancy_dmg: gun.ap_damage * 0.14 * variance,
                    fire_added: u8::from(rng.chance(0.10)),
                    crit: None,
                },
                PenOutcome::CitadelPenetration => {
                    let crit = roll_citadel_crit(rng, ctx.target_flash_protection, gun.is_heavy);
                    let mut struct_dmg = gun.ap_damage * 1.25 * variance;
                    let mut buoy_dmg = gun.ap_damage * 0.35 * variance;
                    let mut fire_added = u8::from(rng.chance(0.22));
                    if crit == CritKind::TurretBurnout {
                        fire_added = fire_added.max(2);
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
pub fn secondary_fire_detonation_chance(fire_stacks: u8, flash_protection: bool) -> f64 {
    let base = match fire_stacks {
        3 => 0.03,
        4 => 0.06,
        _ => 0.0,
    };
    if flash_protection {
        base * 0.45
    } else {
        base
    }
}
