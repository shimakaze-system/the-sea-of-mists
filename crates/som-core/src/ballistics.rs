//! Parametric continuous naval ballistics model (De Marre / Krupp penetration,
//! continuous angle-of-fall, armor obliquity, turret/barbette resistance,
//! and emergent Immunity Zone analysis).

use serde::{Deserialize, Serialize};

use crate::data::GunDef;

#[derive(Copy, Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct BallisticSample {
    pub range_hex: u32,
    pub striking_vel_mps: f64,
    pub angle_of_fall_deg: f64,
    pub total_pen_mm: f64,
    pub belt_pen_mm: f64,
    pub deck_pen_mm: f64,
    #[serde(default)]
    pub turret_pen_mm: f64,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum ArmorZoneResult {
    /// Belt penetrated (flat/mid trajectory).
    BeltPenetrated,
    /// Deck penetrated (plunging long-range trajectory).
    DeckPenetrated,
    /// Neither belt nor deck penetrated — inside target's Immunity Zone!
    Immune,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum PenOutcome {
    BounceOrShatter,
    Overpenetration,
    NormalPenetration,
    CitadelPenetration,
}

impl PenOutcome {
    pub const fn as_str(self) -> &'static str {
        match self {
            PenOutcome::BounceOrShatter => "bounce",
            PenOutcome::Overpenetration => "overpen",
            PenOutcome::NormalPenetration => "normal_pen",
            PenOutcome::CitadelPenetration => "citadel",
        }
    }
}

/// Evaluates continuous striking velocity, fall angle, and belt/deck/turret penetration.
pub fn compute_ballistics(gun: &GunDef, range_hex: u32) -> BallisticSample {
    let d = range_hex as f64;
    let max_r = gun.max_range_hex.max(1) as f64;
    let ratio = (d / max_r).clamp(0.0, 1.25);

    let striking_vel_mps = gun.muzzle_vel_mps * (-gun.drag_coeff * d).exp();
    let angle_of_fall_deg = (2.0 + 34.0 * ratio.powf(1.85)).clamp(2.0, 45.0);
    let theta_rad = angle_of_fall_deg.to_radians();

    // Empirical De Marre / Krupp approximation calibrated to 1920s naval armor plates (mm).
    let total_pen_mm = 0.215
        * (gun.krupp_factor / 2200.0)
        * gun.shell_mass_kg.powf(0.714)
        * striking_vel_mps.powf(1.428)
        / gun.caliber_mm.powf(1.071);

    let belt_pen_mm = total_pen_mm * theta_rad.cos().powf(1.4);
    let deck_pen_mm = total_pen_mm * theta_rad.sin().powf(1.35) * 1.15;
    let turret_pen_mm = belt_pen_mm * 0.94;

    BallisticSample {
        range_hex,
        striking_vel_mps,
        angle_of_fall_deg,
        total_pen_mm,
        belt_pen_mm,
        deck_pen_mm,
        turret_pen_mm,
    }
}

/// Evaluates whether the gun can penetrate belt, deck, or falls inside the target's Immunity Zone.
pub fn evaluate_armor_zone(
    gun: &GunDef,
    range_hex: u32,
    belt_armor_mm: f64,
    deck_armor_mm: f64,
    aspect_obliquity_cos: f64,
) -> ArmorZoneResult {
    let b = compute_ballistics(gun, range_hex);
    let eff_belt = belt_armor_mm / aspect_obliquity_cos.clamp(0.45, 1.0);
    let belt_hits = b.angle_of_fall_deg <= 26.0 && b.belt_pen_mm >= eff_belt;
    let deck_hits = b.angle_of_fall_deg >= 12.0 && b.deck_pen_mm >= deck_armor_mm;

    if b.angle_of_fall_deg >= 20.0 && deck_hits {
        ArmorZoneResult::DeckPenetrated
    } else if belt_hits {
        ArmorZoneResult::BeltPenetrated
    } else if deck_hits {
        ArmorZoneResult::DeckPenetrated
    } else {
        ArmorZoneResult::Immune
    }
}

/// Evaluates whether a shell can penetrate a turret face (flat/mid) or turret roof (~42% thickness, plunging).
pub fn evaluate_turret_zone(
    gun: &GunDef,
    range_hex: u32,
    turret_armor_mm: f64,
    aspect_obliquity_cos: f64,
) -> ArmorZoneResult {
    let b = compute_ballistics(gun, range_hex);
    let eff_face = turret_armor_mm.max(0.0) / aspect_obliquity_cos.clamp(0.45, 1.0);
    let roof_mm = (turret_armor_mm * 0.42).max(12.0);
    let face_hits = b.angle_of_fall_deg <= 28.0 && b.turret_pen_mm >= eff_face;
    let roof_hits = b.angle_of_fall_deg >= 16.0 && b.deck_pen_mm >= roof_mm;

    if b.angle_of_fall_deg >= 22.0 && roof_hits {
        ArmorZoneResult::DeckPenetrated
    } else if face_hits {
        ArmorZoneResult::BeltPenetrated
    } else if roof_hits {
        ArmorZoneResult::DeckPenetrated
    } else {
        ArmorZoneResult::Immune
    }
}

/// Computes base optical gunnery accuracy before weather, turning, straddling, and speed modifiers.
pub fn base_range_accuracy(gun: &GunDef, range_hex: u32) -> f64 {
    if range_hex == 0 || range_hex > gun.max_range_hex {
        return 0.0;
    }
    let ratio = (range_hex as f64 / gun.max_range_hex as f64).clamp(0.0, 1.0);
    if ratio <= 0.45 {
        let t = ratio / 0.45;
        gun.base_acc_near + (gun.base_acc_mid - gun.base_acc_near) * t
    } else {
        let t = ((ratio - 0.45) / 0.55).clamp(0.0, 1.0);
        gun.base_acc_mid + (gun.base_acc_far - gun.base_acc_mid) * t
    }
}

/// Returns `(min_hex, max_hex)` of the target's Immunity Zone against `gun` at broadside aspect.
pub fn compute_immunity_zone(
    gun: &GunDef,
    belt_armor_mm: f64,
    deck_armor_mm: f64,
) -> Option<(u32, u32)> {
    let mut start: Option<u32> = None;
    let mut end: Option<u32> = None;
    for r in 1..=gun.max_range_hex {
        let z = evaluate_armor_zone(gun, r, belt_armor_mm, deck_armor_mm, 0.94);
        if z == ArmorZoneResult::Immune {
            if start.is_none() {
                start = Some(r);
            }
            end = Some(r);
        }
    }
    match (start, end) {
        (Some(a), Some(b)) => Some((a, b)),
        _ => None,
    }
}

/// Returns `(min_hex, max_hex)` of the target's turret/barbette Immunity Zone against `gun`.
pub fn compute_turret_immunity_zone(gun: &GunDef, turret_armor_mm: f64) -> Option<(u32, u32)> {
    let mut start: Option<u32> = None;
    let mut end: Option<u32> = None;
    for r in 1..=gun.max_range_hex {
        let z = evaluate_turret_zone(gun, r, turret_armor_mm, 0.94);
        if z == ArmorZoneResult::Immune {
            if start.is_none() {
                start = Some(r);
            }
            end = Some(r);
        }
    }
    match (start, end) {
        (Some(a), Some(b)) => Some((a, b)),
        _ => None,
    }
}
