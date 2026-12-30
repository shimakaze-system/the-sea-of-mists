//! Gunnery resolution, 6-zone ballistic hit sampling, strict location-bound critical
//! hits (Main Magazine Detonation strictly Fore/Aft turret zones only; sympathetic
//! torpedo detonation strictly loaded exposed deck mounts), 4-zone fires, and DC helpers.

use serde::{Deserialize, Serialize};

use crate::ballistics::{
    base_range_accuracy, compute_ballistics, evaluate_armor_zone, evaluate_turret_zone,
    ArmorZoneResult, PenOutcome,
};
use crate::data::{GunDef, ShipClass, TimeOfDay, WeatherKind};
use crate::refit::ArmorScheme;
use crate::rng::DeterministicRng;
use crate::weather::combined_weather_modifiers;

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
pub enum HullZone {
    Bow,
    ForeTurrets,
    Superstructure,
    MidshipsCitadel,
    AftTurrets,
    Stern,
}

impl HullZone {
    pub const ALL: [HullZone; 6] = [
        HullZone::Bow,
        HullZone::ForeTurrets,
        HullZone::Superstructure,
        HullZone::MidshipsCitadel,
        HullZone::AftTurrets,
        HullZone::Stern,
    ];

    pub const fn index(self) -> usize {
        match self {
            HullZone::Bow => 0,
            HullZone::ForeTurrets => 1,
            HullZone::Superstructure => 2,
            HullZone::MidshipsCitadel => 3,
            HullZone::AftTurrets => 4,
            HullZone::Stern => 5,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            HullZone::Bow => "bow",
            HullZone::ForeTurrets => "fore_turrets",
            HullZone::Superstructure => "superstructure",
            HullZone::MidshipsCitadel => "midships_citadel",
            HullZone::AftTurrets => "aft_turrets",
            HullZone::Stern => "stern",
        }
    }

    pub const fn is_non_vital(self) -> bool {
        matches!(
            self,
            HullZone::Bow | HullZone::Superstructure | HullZone::Stern
        )
    }

    pub const fn associated_fire_zone(self) -> FireZone {
        match self {
            HullZone::Bow | HullZone::ForeTurrets => FireZone::Fore,
            HullZone::Superstructure => FireZone::Superstructure,
            HullZone::MidshipsCitadel => FireZone::Midships,
            HullZone::AftTurrets | HullZone::Stern => FireZone::Aft,
        }
    }
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum FireZone {
    Fore,
    Superstructure,
    Midships,
    Aft,
}

impl FireZone {
    pub const ALL: [FireZone; 4] = [
        FireZone::Fore,
        FireZone::Superstructure,
        FireZone::Midships,
        FireZone::Aft,
    ];

    pub const fn index(self) -> usize {
        match self {
            FireZone::Fore => 0,
            FireZone::Superstructure => 1,
            FireZone::Midships => 2,
            FireZone::Aft => 3,
        }
    }

    pub const fn from_index(idx: usize) -> Self {
        match idx {
            0 => FireZone::Fore,
            1 => FireZone::Superstructure,
            2 => FireZone::Midships,
            _ => FireZone::Aft,
        }
    }
}

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum ZoneAppearance {
    #[default]
    Intact,
    Damaged,
    Charred,
}

impl ZoneAppearance {
    pub fn from_hp(hp: f64) -> Self {
        if hp <= 0.0 {
            ZoneAppearance::Charred
        } else if hp < 50.0 {
            ZoneAppearance::Damaged
        } else {
            ZoneAppearance::Intact
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            ZoneAppearance::Intact => "Intact",
            ZoneAppearance::Damaged => "Damaged",
            ZoneAppearance::Charred => "Charred",
        }
    }
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum CritKind {
    MagazineDetonation,
    TurretBurnout,
    TorpedoMountDetonation,
    RudderJam,
    PropellerShaftHit,
    BoilerRupture,
    BoilerRoomDestroyed,
    BridgeFcHit,
    WaterlineBreach,
    StandardCitadel,
}

impl CritKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            CritKind::MagazineDetonation => "magazine_detonation",
            CritKind::TurretBurnout => "turret_burnout",
            CritKind::TorpedoMountDetonation => "torpedo_mount_detonation",
            CritKind::RudderJam => "rudder_jam",
            CritKind::PropellerShaftHit => "propeller_shaft_hit",
            CritKind::BoilerRupture => "boiler_rupture",
            CritKind::BoilerRoomDestroyed => "boiler_room_destroyed",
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
    pub target_turret_mm: f64,
    pub target_armor_scheme: ArmorScheme,
    pub target_has_fore_turrets: bool,
    pub target_has_aft_turrets: bool,
    pub target_has_loaded_deck_torps: bool,
    pub target_has_oxygen_torps: bool,
    /// Baseline hull flash-door safety (`false` = missing flash doors -> 2.0x detonation risk).
    pub target_flash_protection: bool,
    /// Upgraded anti-flash doors refit (`true` = -55% detonation risk).
    pub target_anti_flash_upgrade: bool,
    pub aspect_obliquity_cos: f64,
    /// `+1` bow-on incoming, `0` broadside/beam incoming, `-1` stern-chase incoming.
    pub incoming_aspect_end: i8,
    pub straddle_bonus: f64,
    pub air_spot_bonus: f64,
    pub enhanced_fc: bool,
    pub attacker_radar_fc: bool,
    pub weather: WeatherKind,
    pub time_of_day: TimeOfDay,
    pub smoke_acc_penalty: f64,
    pub indirect_island_penalty: f64,
    pub attacker_turning: bool,
    pub attacker_flank: bool,
    pub attacker_fc_damaged: bool,
    pub crossing_t_bonus: bool,
    pub multi_ship_penalty: f64,
    pub target_speed_hex: u8,
    pub shell_pref: ShellPreference,
    pub concentrated_fire: bool,
    pub target_illuminated: bool,
    pub target_midships_burning: bool,
}

#[derive(Copy, Clone, Debug)]
pub struct ShellHitResult {
    pub hit: bool,
    pub shell_type: ShellType,
    pub outcome: PenOutcome,
    pub zone: HullZone,
    pub structure_dmg: f64,
    pub buoyancy_dmg: f64,
    pub fire_added: u8,
    pub crit: Option<CritKind>,
}

/// Samples a hit zone on the target hull.
/// When `waterline_only` is true (torpedoes & collisions), `Superstructure` ALWAYS has 0% weight.
pub fn sample_hit_zone(
    rng: &mut DeterministicRng,
    incoming_aspect_end: i8,
    angle_of_fall_deg: f64,
    shell_type: ShellType,
    waterline_only: bool,
) -> HullZone {
    let mut weights: [f64; 6] = if waterline_only {
        match incoming_aspect_end.cmp(&0) {
            std::cmp::Ordering::Greater => [42.0, 26.0, 0.0, 20.0, 8.0, 4.0],
            std::cmp::Ordering::Less => [4.0, 8.0, 0.0, 20.0, 26.0, 42.0],
            std::cmp::Ordering::Equal => [13.0, 16.0, 0.0, 42.0, 16.0, 13.0],
        }
    } else {
        let mut w = match incoming_aspect_end.cmp(&0) {
            std::cmp::Ordering::Greater => [28.0, 26.0, 22.0, 14.0, 6.0, 4.0],
            std::cmp::Ordering::Less => [4.0, 6.0, 22.0, 14.0, 26.0, 28.0],
            std::cmp::Ordering::Equal => [8.0, 15.0, 24.0, 30.0, 15.0, 8.0],
        };
        if angle_of_fall_deg >= 18.0 || shell_type == ShellType::HE {
            w[HullZone::Superstructure.index()] += 10.0;
            w[HullZone::ForeTurrets.index()] += 2.0;
            w[HullZone::AftTurrets.index()] += 2.0;
        }
        w
    };
    if waterline_only {
        weights[HullZone::Superstructure.index()] = 0.0;
    }

    let total: f64 = weights.iter().sum();
    let mut pick = rng.next_f64() * total;
    for zone in HullZone::ALL {
        let w = weights[zone.index()];
        if w <= 0.0 {
            continue;
        }
        if pick < w {
            return zone;
        }
        pick -= w;
    }
    HullZone::MidshipsCitadel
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

/// Armor-scheme effective belt/turret multipliers shared between shot resolution, auto-shell selection, and previews.
pub const fn armor_scheme_mults(scheme: ArmorScheme) -> (f64, f64) {
    match scheme {
        ArmorScheme::AllOrNothing => (1.08, 1.08),
        ArmorScheme::Distributed => (0.95, 0.97),
    }
}

/// Physics-aware automatic shell selection using current range, obliquity, and armor zone.
pub fn select_shell_for_context(gun: &GunDef, ctx: &ShotContext) -> ShellType {
    match ctx.shell_pref {
        ShellPreference::PreferAP => ShellType::AP,
        ShellPreference::PreferHE => ShellType::HE,
        ShellPreference::Auto => {
            if matches!(
                ctx.target_class,
                ShipClass::DD | ShipClass::Merchant | ShipClass::CV
            ) || ctx.target_belt_mm <= 25.0
            {
                return ShellType::HE;
            }
            let obliq = ctx.aspect_obliquity_cos.clamp(0.45, 1.0);
            let (belt_mult, _) = armor_scheme_mults(ctx.target_armor_scheme);
            match evaluate_armor_zone(
                gun,
                ctx.range_hex,
                ctx.target_belt_mm * belt_mult,
                ctx.target_deck_mm,
                obliq,
            ) {
                ArmorZoneResult::BeltPenetrated | ArmorZoneResult::DeckPenetrated => ShellType::AP,
                ArmorZoneResult::Immune => ShellType::HE,
            }
        }
    }
}

/// Computes clamped hit probability `[0.01, 0.65]` (or `0.75` under concentrated fire) for one shell.
pub fn compute_hit_probability(gun: &GunDef, ctx: &ShotContext) -> f64 {
    let base = base_range_accuracy(gun, ctx.range_hex);
    if base <= 0.0 {
        return 0.0;
    }
    let eff_weather = if ctx.weather == WeatherKind::Night {
        WeatherKind::Clear
    } else {
        ctx.weather
    };
    let eff_time = if ctx.target_illuminated && eff_weather != WeatherKind::DenseFog {
        TimeOfDay::Day
    } else if ctx.weather == WeatherKind::Night {
        TimeOfDay::Night
    } else {
        ctx.time_of_day
    };
    let wm = combined_weather_modifiers(eff_weather, eff_time);
    let mut weather_mod = if ctx.attacker_class == ShipClass::DD {
        wm.dd_gun_acc_mod
    } else {
        wm.gun_acc_mod
    };
    let radar_active = ctx.attacker_radar_fc && !ctx.attacker_fc_damaged;
    if radar_active
        && weather_mod < 0.0
        && (eff_time != TimeOfDay::Day
            || matches!(
                eff_weather,
                WeatherKind::LightMist | WeatherKind::DenseFog | WeatherKind::Rain
            ))
    {
        weather_mod *= 0.40;
    }
    let turn_mod = if ctx.attacker_turning { -0.10 } else { 0.0 };
    let flank_mod = if ctx.attacker_flank { -0.05 } else { 0.0 };
    let fc_dmg_mod = if ctx.attacker_fc_damaged { -0.15 } else { 0.0 };
    let fc_eq_mod = if !ctx.attacker_fc_damaged && ctx.enhanced_fc {
        0.03
    } else if radar_active {
        0.02
    } else {
        0.0
    };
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
        - ctx.indirect_island_penalty.max(0.0)
        - ctx.multi_ship_penalty.max(0.0))
    .clamp(0.01, hit_cap)
}

/// Rolls a strictly location-bound critical upon a turret/barbette zone penetration.
/// ONLY turret/magazine crits may be returned here.
pub fn roll_turret_zone_crit(
    rng: &mut DeterministicRng,
    target_flash_protection: bool,
    target_anti_flash_upgrade: bool,
    target_is_heavy_gun_hit: bool,
) -> CritKind {
    let base_det = if target_is_heavy_gun_hit { 0.045 } else { 0.02 };
    let stock_mult = if target_flash_protection { 1.0 } else { 2.0 };
    let upgrade_mult = if target_anti_flash_upgrade { 0.45 } else { 1.0 };
    let det_prob = base_det * stock_mult * upgrade_mult;

    let roll = rng.next_f64();
    if roll < det_prob {
        return CritKind::MagazineDetonation;
    }
    if roll - det_prob < 0.42 {
        CritKind::TurretBurnout
    } else {
        CritKind::StandardCitadel
    }
}

/// Rolls a strictly location-bound critical upon a midships machinery citadel penetration.
/// IRON RULE: Main Magazine Detonation is NEVER returned from `MidshipsCitadel`!
pub fn roll_midships_citadel_crit(
    rng: &mut DeterministicRng,
    target_has_loaded_deck_torps: bool,
    target_has_oxygen_torps: bool,
) -> CritKind {
    if target_has_loaded_deck_torps {
        let torp_det_prob = if target_has_oxygen_torps { 0.16 } else { 0.08 };
        if rng.chance(torp_det_prob) {
            return CritKind::TorpedoMountDetonation;
        }
    }
    let roll = rng.next_f64();
    if roll < 0.14 {
        CritKind::BoilerRoomDestroyed
    } else if roll < 0.38 {
        CritKind::BoilerRupture
    } else if roll < 0.64 {
        CritKind::WaterlineBreach
    } else {
        CritKind::StandardCitadel
    }
}

/// Legacy helper kept for `som-sim` compatibility; delegates to turret-zone crit logic.
pub fn roll_citadel_crit(
    rng: &mut DeterministicRng,
    target_flash_protection: bool,
    target_anti_flash_upgrade: bool,
    target_is_heavy_gun_hit: bool,
) -> CritKind {
    roll_turret_zone_crit(
        rng,
        target_flash_protection,
        target_anti_flash_upgrade,
        target_is_heavy_gun_hit,
    )
}

/// Resolves a single shell fired from `gun` with 6-zone armor & location-bound crit physics.
pub fn resolve_shell(rng: &mut DeterministicRng, gun: &GunDef, ctx: &ShotContext) -> ShellHitResult {
    let shell_type = select_shell_for_context(gun, ctx);
    let p_hit = compute_hit_probability(gun, ctx);
    if !rng.chance(p_hit) {
        return ShellHitResult {
            hit: false,
            shell_type,
            outcome: PenOutcome::BounceOrShatter,
            zone: HullZone::MidshipsCitadel,
            structure_dmg: 0.0,
            buoyancy_dmg: 0.0,
            fire_added: 0,
            crit: None,
        };
    }

    let b = compute_ballistics(gun, ctx.range_hex);
    let zone = sample_hit_zone(
        rng,
        ctx.incoming_aspect_end,
        b.angle_of_fall_deg,
        shell_type,
        false,
    );

    let (eff_belt_mult, eff_turret_mult) = armor_scheme_mults(ctx.target_armor_scheme);
    let eff_belt_mm = ctx.target_belt_mm * eff_belt_mult;
    let eff_turret_mm = ctx.target_turret_mm * eff_turret_mult;
    let has_zone_turrets = match zone {
        HullZone::ForeTurrets => ctx.target_has_fore_turrets,
        HullZone::AftTurrets => ctx.target_has_aft_turrets,
        _ => false,
    };

    match shell_type {
        ShellType::HE => {
            let variance = 0.85 + rng.next_f64() * 0.35;
            let armor_ref = match zone {
                HullZone::Superstructure => 15.0,
                HullZone::Bow | HullZone::Stern => {
                    if ctx.target_armor_scheme == ArmorScheme::Distributed && gun.caliber_mm <= 155.0
                    {
                        45.0
                    } else {
                        18.0
                    }
                }
                HullZone::ForeTurrets | HullZone::AftTurrets if has_zone_turrets => eff_turret_mm,
                _ => eff_belt_mm,
            };
            let armor_mit = (1.0 - armor_ref / 900.0).clamp(0.55, 1.0);
            let dmg = gun.he_damage * variance * armor_mit;
            let fire_bonus = if zone == HullZone::Superstructure { 1.15 } else { 1.0 };
            let fire_added = u8::from(rng.chance((gun.he_fire_chance * fire_bonus).min(0.65)));
            let crit_mult = if ctx.concentrated_fire { 1.5 } else { 1.0 };

            let crit = match zone {
                HullZone::Superstructure if rng.chance(0.09 * crit_mult) => {
                    Some(CritKind::BridgeFcHit)
                }
                HullZone::ForeTurrets | HullZone::AftTurrets
                    if has_zone_turrets
                        && gun.is_heavy
                        && ctx.target_turret_mm <= 45.0
                        && rng.chance(0.06 * crit_mult) =>
                {
                    Some(CritKind::TurretBurnout)
                }
                HullZone::MidshipsCitadel
                    if ctx.target_has_loaded_deck_torps
                        && rng.chance(
                            if ctx.target_has_oxygen_torps { 0.10 } else { 0.05 } * crit_mult,
                        ) =>
                {
                    Some(CritKind::TorpedoMountDetonation)
                }
                HullZone::Stern if gun.caliber_mm >= 140.0 && rng.chance(0.05 * crit_mult) => {
                    Some(CritKind::RudderJam)
                }
                _ => None,
            };

            ShellHitResult {
                hit: true,
                shell_type,
                outcome: PenOutcome::NormalPenetration,
                zone,
                structure_dmg: dmg,
                buoyancy_dmg: if matches!(zone, HullZone::Bow | HullZone::Stern | HullZone::MidshipsCitadel) {
                    dmg * 0.08
                } else {
                    0.0
                },
                fire_added,
                crit,
            }
        }
        ShellType::AP => {
            // Superstructure / unarmored hulls (including thin-skinned CVs) are prone to overpenetration by large AP shells
            let thin_target = zone == HullZone::Superstructure
                || (matches!(zone, HullZone::Bow | HullZone::Stern)
                    && !(ctx.target_armor_scheme == ArmorScheme::Distributed
                        && gun.caliber_mm <= 155.0))
                || matches!(
                    ctx.target_class,
                    ShipClass::DD | ShipClass::Merchant | ShipClass::CV
                )
                || ctx.target_belt_mm <= 25.0;
            let overpen_prob = if thin_target && gun.caliber_mm >= 203.0 {
                0.72
            } else if thin_target && gun.caliber_mm >= 150.0 {
                0.45
            } else {
                0.0
            };
            if overpen_prob > 0.0 && rng.chance(overpen_prob) {
                let dmg = gun.ap_damage * (0.15 + rng.next_f64() * 0.10);
                let minor_crit = if zone == HullZone::Superstructure && rng.chance(0.10) {
                    Some(CritKind::BridgeFcHit)
                } else {
                    None
                };
                return ShellHitResult {
                    hit: true,
                    shell_type,
                    outcome: PenOutcome::Overpenetration,
                    zone,
                    structure_dmg: dmg,
                    buoyancy_dmg: if zone == HullZone::Superstructure {
                        0.0
                    } else {
                        gun.ap_damage * 0.05
                    },
                    fire_added: 0,
                    crit: minor_crit,
                };
            }

            let obliq = ctx.aspect_obliquity_cos.clamp(0.45, 1.0);
            let variance = 0.85 + rng.next_f64() * 0.35;

            let (arm_zone, check_armor_mm, eff_horiz_mm, min_roof_angle) = match zone {
                HullZone::ForeTurrets | HullZone::AftTurrets if has_zone_turrets => {
                    let roof_mm = (eff_turret_mm * 0.42).max(12.0);
                    (
                        evaluate_turret_zone(gun, ctx.range_hex, eff_turret_mm, obliq),
                        eff_turret_mm,
                        roof_mm,
                        16.0,
                    )
                }
                HullZone::ForeTurrets | HullZone::AftTurrets => {
                    let upper_belt = (eff_belt_mm * 0.55).max(15.0);
                    let upper_deck = ctx.target_deck_mm * 0.65;
                    (
                        evaluate_armor_zone(gun, ctx.range_hex, upper_belt, upper_deck, obliq),
                        upper_belt,
                        upper_deck,
                        12.0,
                    )
                }
                HullZone::Bow | HullZone::Stern => {
                    let end_belt = if ctx.target_armor_scheme == ArmorScheme::Distributed {
                        (eff_belt_mm * 0.35).max(35.0)
                    } else {
                        19.0
                    };
                    (
                        evaluate_armor_zone(gun, ctx.range_hex, end_belt, 18.0, obliq),
                        end_belt,
                        18.0,
                        12.0,
                    )
                }
                HullZone::Superstructure => (
                    ArmorZoneResult::BeltPenetrated,
                    16.0,
                    ctx.target_deck_mm.max(8.0),
                    12.0,
                ),
                HullZone::MidshipsCitadel => (
                    evaluate_armor_zone(gun, ctx.range_hex, eff_belt_mm, ctx.target_deck_mm, obliq),
                    eff_belt_mm,
                    ctx.target_deck_mm,
                    12.0,
                ),
            };

            let outcome = match arm_zone {
                ArmorZoneResult::Immune => {
                    let eff_plate = check_armor_mm.max(10.0) / obliq;
                    let pen_ref = match zone {
                        HullZone::ForeTurrets | HullZone::AftTurrets if has_zone_turrets => {
                            b.turret_pen_mm
                        }
                        _ => b.belt_pen_mm,
                    };
                    let belt_ratio = pen_ref / eff_plate;
                    let deck_ratio = if b.angle_of_fall_deg >= min_roof_angle {
                        b.deck_pen_mm / eff_horiz_mm.max(8.0)
                    } else {
                        0.0
                    };
                    let best_ratio = belt_ratio.max(deck_ratio);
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
                    let can_citadel = matches!(
                        zone,
                        HullZone::MidshipsCitadel | HullZone::ForeTurrets | HullZone::AftTurrets
                    ) && (zone == HullZone::MidshipsCitadel || has_zone_turrets);
                    if !can_citadel {
                        PenOutcome::NormalPenetration
                    } else {
                        let eff_ratio = match arm_zone {
                            ArmorZoneResult::BeltPenetrated => {
                                let pen_ref = if has_zone_turrets {
                                    b.turret_pen_mm
                                } else {
                                    b.belt_pen_mm
                                };
                                pen_ref / (check_armor_mm.max(10.0) / obliq)
                            }
                            _ => b.deck_pen_mm / eff_horiz_mm.max(8.0),
                        };
                        let max_cit = if check_armor_mm <= 5.0 { 0.15 } else { 0.72 };
                        let conc_cit = if ctx.concentrated_fire { 0.08 } else { 0.0 };
                        let cit_chance =
                            (0.30 + (eff_ratio - 1.0) * 0.45 + conc_cit).clamp(0.15, max_cit);
                        if rng.chance(cit_chance) {
                            PenOutcome::CitadelPenetration
                        } else {
                            PenOutcome::NormalPenetration
                        }
                    }
                }
            };

            match outcome {
                PenOutcome::BounceOrShatter => ShellHitResult {
                    hit: true,
                    shell_type,
                    outcome,
                    zone,
                    structure_dmg: gun.ap_damage * (rng.next_f64() * 0.10),
                    buoyancy_dmg: 0.0,
                    fire_added: 0,
                    crit: None,
                },
                PenOutcome::Overpenetration => ShellHitResult {
                    hit: true,
                    shell_type,
                    outcome,
                    zone,
                    structure_dmg: gun.ap_damage * (0.15 + rng.next_f64() * 0.10),
                    buoyancy_dmg: if zone == HullZone::Superstructure {
                        0.0
                    } else {
                        gun.ap_damage * 0.05
                    },
                    fire_added: 0,
                    crit: if zone == HullZone::Superstructure && rng.chance(0.08) {
                        Some(CritKind::BridgeFcHit)
                    } else {
                        None
                    },
                },
                PenOutcome::NormalPenetration => {
                    let dmg_mult = 0.40 + rng.next_f64() * 0.25;
                    let minor_crit = match zone {
                        HullZone::Superstructure if rng.chance(0.14) => Some(CritKind::BridgeFcHit),
                        HullZone::ForeTurrets | HullZone::AftTurrets
                            if has_zone_turrets && rng.chance(0.10) =>
                        {
                            Some(CritKind::TurretBurnout)
                        }
                        HullZone::MidshipsCitadel => {
                            if ctx.target_has_loaded_deck_torps
                                && rng.chance(if ctx.target_has_oxygen_torps {
                                    0.12
                                } else {
                                    0.06
                                })
                            {
                                Some(CritKind::TorpedoMountDetonation)
                            } else if rng.chance(0.10) {
                                Some(CritKind::BoilerRupture)
                            } else {
                                None
                            }
                        }
                        HullZone::Bow => {
                            let flood_p = if ctx.target_armor_scheme == ArmorScheme::Distributed {
                                0.075
                            } else {
                                0.10
                            };
                            if rng.chance(flood_p) {
                                Some(CritKind::WaterlineBreach)
                            } else {
                                None
                            }
                        }
                        HullZone::Stern => {
                            let r = rng.next_f64();
                            if r < 0.14 {
                                Some(CritKind::RudderJam)
                            } else if r < 0.22 {
                                Some(CritKind::PropellerShaftHit)
                            } else if r < 0.30 {
                                Some(CritKind::WaterlineBreach)
                            } else {
                                None
                            }
                        }
                        _ => None,
                    };
                    let buoy_mult = if zone == HullZone::Superstructure {
                        0.0
                    } else if matches!(zone, HullZone::Bow | HullZone::Stern)
                        && ctx.target_armor_scheme == ArmorScheme::Distributed
                    {
                        0.10
                    } else {
                        0.14
                    };
                    ShellHitResult {
                        hit: true,
                        shell_type,
                        outcome,
                        zone,
                        structure_dmg: gun.ap_damage * dmg_mult * variance,
                        buoyancy_dmg: gun.ap_damage * buoy_mult * variance,
                        fire_added: u8::from(rng.chance(0.12)),
                        crit: minor_crit,
                    }
                }
                PenOutcome::CitadelPenetration => {
                    let crit = match zone {
                        HullZone::ForeTurrets | HullZone::AftTurrets if has_zone_turrets => {
                            if ctx.target_class == ShipClass::CV {
                                // Early CVs only carry small wing defense guns; no main magazine detonation here.
                                if rng.chance(0.42) {
                                    CritKind::TurretBurnout
                                } else {
                                    CritKind::StandardCitadel
                                }
                            } else {
                                roll_turret_zone_crit(
                                    rng,
                                    ctx.target_flash_protection,
                                    ctx.target_anti_flash_upgrade,
                                    gun.is_heavy,
                                )
                            }
                        }
                        HullZone::MidshipsCitadel => {
                            if ctx.target_class == ShipClass::CV
                                && ctx.target_midships_burning
                                && rng.chance(if gun.is_heavy { 0.045 } else { 0.02 })
                            {
                                // Hangar aviation-fuel/ordnance sympathetic detonation (1.0x baseline risk).
                                CritKind::MagazineDetonation
                            } else {
                                roll_midships_citadel_crit(
                                    rng,
                                    ctx.target_has_loaded_deck_torps,
                                    ctx.target_has_oxygen_torps,
                                )
                            }
                        }
                        _ => CritKind::StandardCitadel,
                    };
                    let cit_mult = 1.0 + rng.next_f64() * 0.50;
                    let mut struct_dmg = gun.ap_damage * cit_mult;
                    let mut buoy_dmg = gun.ap_damage * 0.35 * variance;
                    let mut fire_added = u8::from(rng.chance(0.22));
                    if crit == CritKind::TurretBurnout {
                        fire_added = 1 + u8::from(rng.chance(0.45));
                        struct_dmg *= 1.15;
                    } else if crit == CritKind::WaterlineBreach {
                        buoy_dmg *= 2.0;
                    }
                    ShellHitResult {
                        hit: true,
                        shell_type,
                        outcome,
                        zone,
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

/// Probability of secondary magazine detonation at end of turn (applies at 3–4 fire stacks
/// ONLY when Fore or Aft turret/magazine fire zones are burning).
pub fn secondary_fire_detonation_chance(
    fire_stacks: u8,
    flash_protection: bool,
    anti_flash_upgrade: bool,
    dc_priority_fire: bool,
) -> f64 {
    let base: f64 = match fire_stacks {
        3 => 0.03,
        4 => 0.06,
        _ => 0.0,
    };
    let stock_flash_mult = if flash_protection { 1.0 } else { 2.0 };
    let flash_mult = if anti_flash_upgrade { 0.45 } else { 1.0 };
    let dc_mult = if dc_priority_fire { 0.55 } else { 1.0 };
    (base * stock_flash_mult * flash_mult * dc_mult).clamp(0.0, 0.45)
}
