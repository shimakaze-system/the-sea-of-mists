//! Two-tier detection model (Undetected / Tier 1 Contact Cue / Tier 2 Spotted).
//! Enforces optical LOS, smoke/mist blocking, firing flash, fire beacon, flank smoke,
//! and aerial spotting over low mist edges.

use serde::{Deserialize, Serialize};

use crate::data::WeatherKind;
use crate::hex::Hex;
use crate::weather::{weather_modifiers, CoverDensity, MistField};

#[derive(Copy, Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum DetectionTier {
    Undetected,
    Tier1Cue,
    Tier2Spotted,
}

#[derive(Copy, Clone, Debug, Serialize, Deserialize)]
pub struct SpotTargetInfo {
    pub pos: Hex,
    pub size_spot_mod: f64,
    pub fired_recently: bool,
    pub fire_stacks: u8,
    pub is_flank_speed: bool,
    pub is_illuminated: bool,
}

/// Computes optical Tier 2 spotting range from a surface ship to a target.
pub fn effective_spot_range(
    weather: WeatherKind,
    target: SpotTargetInfo,
    mist: &MistField,
    observer_bonus_hex: i32,
) -> f64 {
    let wm = weather_modifiers(weather);
    let mut action_bonus = 0.0;
    if target.fired_recently {
        action_bonus += wm.fire_flash_bonus_hex as f64;
    }
    if target.fire_stacks >= 2 {
        action_bonus += wm.fire_burning_bonus_hex as f64;
    }
    if target.is_flank_speed {
        action_bonus += 2.0;
    }
    if target.is_illuminated && weather == WeatherKind::Night {
        action_bonus += 6.0;
    }
    if matches!(mist.density_at(target.pos), Some(CoverDensity::Light)) && !target.fired_recently {
        action_bonus -= 3.0;
    }
    (wm.base_vis_hex as f64 * target.size_spot_mod + action_bonus + observer_bonus_hex as f64)
        .max(1.0)
}

/// Evaluates detection tier from a surface observer to a target ship.
pub fn detect_from_ship(
    observer_pos: Hex,
    target: SpotTargetInfo,
    weather: WeatherKind,
    mist: &MistField,
) -> DetectionTier {
    let dist = observer_pos.distance(target.pos);
    let wm = weather_modifiers(weather);

    // Check surface optical LOS first
    if let Some(light_pen) = mist.los_penalty(observer_pos, target.pos) {
        let base_eff = effective_spot_range(weather, target, mist, 0);
        let max_pen = base_eff * 0.5;
        let final_range = (base_eff - (light_pen as f64).min(max_pen)).max(1.0);
        if (dist as f64) <= final_range {
            return DetectionTier::Tier2Spotted;
        }
    }

    // Tier 1 Cue: muzzle flashes, acoustic gunfire bearing, flank smoke, heavy fire
    let cue_flash_mult = if weather == WeatherKind::Night {
        2.2
    } else {
        1.6
    };
    if target.fired_recently {
        let cue_range = ((wm.base_vis_hex as f64 * cue_flash_mult).max(12.0)).round() as u32;
        if dist <= cue_range {
            return DetectionTier::Tier1Cue;
        }
    }
    // Funnel smoke plumes at Flank speed are only optically detectable outside DenseFog/Night.
    if target.is_flank_speed
        && !matches!(weather, WeatherKind::DenseFog | WeatherKind::Night)
        && dist <= wm.base_vis_hex + 4
    {
        return DetectionTier::Tier1Cue;
    }
    if target.fire_stacks >= 3 && dist <= wm.base_vis_hex + wm.fire_burning_bonus_hex * 2 {
        return DetectionTier::Tier1Cue;
    }

    DetectionTier::Undetected
}

/// Aerial spotting bypasses surface smoke screens & low mist edges, subject to weather and target size.
pub fn detect_from_aircraft(
    flight_pos: Hex,
    target_pos: Hex,
    base_recon_radius: u32,
    weather: WeatherKind,
    target_size_spot_mod: f64,
    target_beacon: bool,
) -> bool {
    let wm = weather_modifiers(weather);
    if wm.air_recon_mult <= 0.0 {
        return false;
    }
    let size_mult = target_size_spot_mod.clamp(0.75, 1.15);
    let beacon_bonus = if target_beacon { 1.0 } else { 0.0 };
    let eff = ((base_recon_radius as f64 * wm.air_recon_mult * size_mult) + beacon_bonus).round()
        as u32;
    flight_pos.distance(target_pos) <= eff.max(1)
}
