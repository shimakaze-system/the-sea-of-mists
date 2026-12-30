//! Two-tier detection model (Undetected / Tier 1 Contact Cue / Tier 2 Spotted).
//! Enforces optical LOS, island/smoke/mist/squall blocking, firing flash, fire beacon, flank smoke,
//! and aerial spotting over low mist edges and islands.

use serde::{Deserialize, Serialize};

use crate::data::{TimeOfDay, WeatherKind};
use crate::hex::Hex;
use crate::terrain::TerrainMap;
use crate::weather::{combined_weather_modifiers, CoverDensity, MistField};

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
    pub searchlight_on: bool,
}

/// Computes optical Tier 2 spotting range from a surface ship to a target.
pub fn effective_spot_range(
    weather: WeatherKind,
    target: SpotTargetInfo,
    mist: &MistField,
    observer_bonus_hex: i32,
) -> f64 {
    effective_spot_range_in(weather, TimeOfDay::Day, target, mist, observer_bonus_hex)
}

pub fn effective_spot_range_in(
    weather: WeatherKind,
    time_of_day: TimeOfDay,
    target: SpotTargetInfo,
    mist: &MistField,
    observer_bonus_hex: i32,
) -> f64 {
    let eff_time = if weather == WeatherKind::Night {
        TimeOfDay::Night
    } else {
        time_of_day
    };
    let wm = combined_weather_modifiers(weather, eff_time);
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
    if target.is_illuminated && weather != WeatherKind::DenseFog {
        action_bonus += match eff_time {
            TimeOfDay::Night => 6.0,
            TimeOfDay::Twilight => 3.0,
            TimeOfDay::Day => 0.0,
        };
    }
    if target.searchlight_on && weather != WeatherKind::DenseFog && eff_time != TimeOfDay::Day {
        action_bonus += match eff_time {
            TimeOfDay::Night => 10.0,
            TimeOfDay::Twilight => 5.0,
            TimeOfDay::Day => 0.0,
        };
    }
    if matches!(mist.density_at(target.pos), Some(CoverDensity::Light)) && !target.fired_recently {
        action_bonus -= 3.0;
    }
    let raw = wm.base_vis_hex as f64 * target.size_spot_mod + action_bonus + observer_bonus_hex as f64;
    let day_flash_cap = if target.searchlight_on {
        24.0 * target.size_spot_mod + 4.0 + observer_bonus_hex as f64
    } else {
        f64::INFINITY
    };
    raw.min(day_flash_cap).max(1.0)
}

/// Evaluates detection tier from a surface observer to a target ship (open water helper).
pub fn detect_from_ship(
    observer_pos: Hex,
    target: SpotTargetInfo,
    weather: WeatherKind,
    mist: &MistField,
) -> DetectionTier {
    detect_from_ship_in(
        observer_pos,
        target,
        weather,
        TimeOfDay::Day,
        mist,
        &TerrainMap::open(),
    )
}

pub fn detect_from_ship_in(
    observer_pos: Hex,
    target: SpotTargetInfo,
    weather: WeatherKind,
    time_of_day: TimeOfDay,
    mist: &MistField,
    terrain: &TerrainMap,
) -> DetectionTier {
    let eff_time = if weather == WeatherKind::Night {
        TimeOfDay::Night
    } else {
        time_of_day
    };
    let dist = observer_pos.distance(target.pos);
    let wm = combined_weather_modifiers(weather, eff_time);

    // Check terrain LOS and surface smoke/mist/squall optical LOS
    let terrain_blocked = terrain.blocks_surface_los(observer_pos, target.pos);
    let mist_pen = mist.los_penalty(observer_pos, target.pos);
    if !terrain_blocked {
        if let Some(light_pen) = mist_pen {
            let squall_pen = mist.squall_los_penalty(observer_pos, target.pos);
            let base_eff = effective_spot_range_in(weather, eff_time, target, mist, 0);
            let max_pen = base_eff * 0.5;
            let final_range =
                (base_eff - ((light_pen + squall_pen) as f64).min(max_pen)).max(1.0);
            if (dist as f64) <= final_range {
                return DetectionTier::Tier2Spotted;
            }
        }
    }

    // Tier 1 Cue: muzzle flashes, acoustic gunfire bearing, flank smoke, heavy fire
    let cue_flash_mult = match eff_time {
        TimeOfDay::Night => 2.2,
        TimeOfDay::Twilight => 1.85,
        TimeOfDay::Day => 1.6,
    };
    if target.fired_recently {
        let cue_range = ((wm.base_vis_hex as f64 * cue_flash_mult).max(12.0)).round() as u32;
        if dist <= cue_range {
            return DetectionTier::Tier1Cue;
        }
    }
    // Funnel smoke plumes at Flank speed are optically detectable outside DenseFog/Night when LOS is unblocked.
    if target.is_flank_speed
        && weather != WeatherKind::DenseFog
        && eff_time != TimeOfDay::Night
        && !terrain_blocked
        && mist_pen.is_some()
        && dist <= wm.base_vis_hex + 4
    {
        return DetectionTier::Tier1Cue;
    }
    if target.fire_stacks >= 3 && dist <= wm.base_vis_hex + wm.fire_burning_bonus_hex * 2 {
        return DetectionTier::Tier1Cue;
    }

    DetectionTier::Undetected
}

/// Aerial spotting bypasses surface smoke screens, low mist edges, and islands.
pub fn detect_from_aircraft(
    flight_pos: Hex,
    target_pos: Hex,
    base_recon_radius: u32,
    weather: WeatherKind,
    target_size_spot_mod: f64,
    target_beacon: bool,
) -> bool {
    detect_from_aircraft_in(
        flight_pos,
        target_pos,
        base_recon_radius,
        weather,
        TimeOfDay::Day,
        target_size_spot_mod,
        target_beacon,
        false,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn detect_from_aircraft_in(
    flight_pos: Hex,
    target_pos: Hex,
    base_recon_radius: u32,
    weather: WeatherKind,
    time_of_day: TimeOfDay,
    target_size_spot_mod: f64,
    target_beacon: bool,
    in_squall: bool,
) -> bool {
    let wm = combined_weather_modifiers(weather, time_of_day);
    if wm.air_recon_mult <= 0.0 {
        return false;
    }
    let size_mult = target_size_spot_mod.clamp(0.75, 1.15);
    let beacon_bonus = if target_beacon { 1.0 } else { 0.0 };
    let mut eff = ((base_recon_radius as f64 * wm.air_recon_mult * size_mult) + beacon_bonus).round()
        as u32;
    if base_recon_radius >= 5 {
        // Dedicated SectorRecon maintains a 3-hex floor in flyable weather so standoff orbit doesn't flicker.
        eff = eff.max(3);
    }
    if in_squall {
        eff = eff.saturating_sub(1).max(1);
    }
    flight_pos.distance(target_pos) <= eff.max(1)
}

/// Returns true if `target` lies inside a 60° (±30°) compass searchlight cone from `origin`
/// along `beam_dir` up to `range_hex`, unblocked by islands or dense smoke/mist.
pub fn in_searchlight_cone(
    origin: Hex,
    beam_dir: crate::hex::Dir12,
    range_hex: u32,
    target: Hex,
    terrain: &TerrainMap,
    mist: &MistField,
) -> bool {
    let dist = origin.distance(target);
    if dist == 0 || dist > range_hex {
        return false;
    }
    if matches!(mist.density_at(origin), Some(CoverDensity::Dense))
        || matches!(mist.density_at(target), Some(CoverDensity::Dense))
    {
        return false;
    }
    let (x1, y1) = origin.to_pixel();
    let (x2, y2) = target.to_pixel();
    let dx = x2 - x1;
    let dy = y2 - y1;
    let mut target_deg = dx.atan2(-dy).to_degrees();
    if target_deg < 0.0 {
        target_deg += 360.0;
    }
    let beam_deg = (beam_dir.index() as f64) * 30.0;
    let mut diff = (target_deg - beam_deg).abs() % 360.0;
    if diff > 180.0 {
        diff = 360.0 - diff;
    }
    if diff > 30.5 {
        return false;
    }
    !terrain.blocks_surface_los(origin, target) && mist.los_penalty(origin, target).is_some()
}
