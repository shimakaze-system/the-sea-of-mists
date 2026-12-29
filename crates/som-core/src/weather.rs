//! Dynamic weather state machine, 6-direction wind drift, smoke/mist patches,
//! and meteorological forecasting horizon (1 / 2 / 4 turns).

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::collections::BTreeMap;

use crate::data::{WeatherKeyframe, WeatherKind};
use crate::hex::{Facing, Hex};

#[derive(Copy, Clone, Debug, PartialEq)]
pub struct WeatherModifiers {
    pub base_vis_hex: u32,
    pub gun_acc_mod: f64,
    pub dd_gun_acc_mod: f64,
    pub torpedo_spot_ship_hex: u32,
    pub torpedo_spot_air_hex: u32,
    pub air_recon_mult: f64,
    pub allow_launch: bool,
    pub allow_carrier_launch: bool,
    pub allow_floatplane_launch: bool,
    pub allow_torpedo_planes: bool,
    pub torpedo_rough_deviation: bool,
    pub smoke_duration_delta: i8,
    pub fire_dc_mult: f64,
    pub fire_flash_bonus_hex: u32,
    pub fire_burning_bonus_hex: u32,
}

pub fn weather_modifiers(kind: WeatherKind) -> WeatherModifiers {
    match kind {
        WeatherKind::Clear => WeatherModifiers {
            base_vis_hex: 24,
            gun_acc_mod: 0.0,
            dd_gun_acc_mod: 0.0,
            torpedo_spot_ship_hex: 2,
            torpedo_spot_air_hex: 4,
            air_recon_mult: 1.0,
            allow_launch: true,
            allow_carrier_launch: true,
            allow_floatplane_launch: true,
            allow_torpedo_planes: true,
            torpedo_rough_deviation: false,
            smoke_duration_delta: 0,
            fire_dc_mult: 1.0,
            fire_flash_bonus_hex: 4,
            fire_burning_bonus_hex: 3,
        },
        WeatherKind::LightMist => WeatherModifiers {
            base_vis_hex: 14,
            gun_acc_mod: -0.10,
            dd_gun_acc_mod: -0.10,
            torpedo_spot_ship_hex: 2,
            torpedo_spot_air_hex: 3,
            air_recon_mult: 0.75,
            allow_launch: true,
            allow_carrier_launch: true,
            allow_floatplane_launch: true,
            allow_torpedo_planes: true,
            torpedo_rough_deviation: false,
            smoke_duration_delta: 0,
            fire_dc_mult: 1.0,
            fire_flash_bonus_hex: 4,
            fire_burning_bonus_hex: 3,
        },
        WeatherKind::DenseFog => WeatherModifiers {
            base_vis_hex: 6,
            gun_acc_mod: -0.25,
            dd_gun_acc_mod: -0.25,
            torpedo_spot_ship_hex: 1,
            torpedo_spot_air_hex: 0,
            air_recon_mult: 0.0,
            allow_launch: false,
            allow_carrier_launch: false,
            allow_floatplane_launch: false,
            allow_torpedo_planes: false,
            torpedo_rough_deviation: false,
            smoke_duration_delta: 0,
            fire_dc_mult: 1.0,
            fire_flash_bonus_hex: 4,
            fire_burning_bonus_hex: 3,
        },
        WeatherKind::Rain => WeatherModifiers {
            base_vis_hex: 11,
            gun_acc_mod: -0.15,
            dd_gun_acc_mod: -0.15,
            torpedo_spot_ship_hex: 1,
            torpedo_spot_air_hex: 2,
            air_recon_mult: 0.60,
            allow_launch: true,
            allow_carrier_launch: true,
            allow_floatplane_launch: true,
            allow_torpedo_planes: false,
            torpedo_rough_deviation: false,
            smoke_duration_delta: -1,
            fire_dc_mult: 1.25,
            fire_flash_bonus_hex: 4,
            fire_burning_bonus_hex: 3,
        },
        WeatherKind::Rough => WeatherModifiers {
            base_vis_hex: 16,
            gun_acc_mod: -0.15,
            dd_gun_acc_mod: -0.25,
            torpedo_spot_ship_hex: 1,
            torpedo_spot_air_hex: 3,
            air_recon_mult: 0.75,
            allow_launch: true,
            allow_carrier_launch: false,
            allow_floatplane_launch: true,
            allow_torpedo_planes: false,
            torpedo_rough_deviation: true,
            smoke_duration_delta: 0,
            fire_dc_mult: 1.0,
            fire_flash_bonus_hex: 4,
            fire_burning_bonus_hex: 3,
        },
        WeatherKind::Night => WeatherModifiers {
            base_vis_hex: 7,
            gun_acc_mod: -0.20,
            dd_gun_acc_mod: -0.20,
            torpedo_spot_ship_hex: 1,
            torpedo_spot_air_hex: 0,
            air_recon_mult: 0.0,
            allow_launch: false,
            allow_carrier_launch: false,
            allow_floatplane_launch: false,
            allow_torpedo_planes: false,
            torpedo_rough_deviation: false,
            smoke_duration_delta: 0,
            fire_dc_mult: 1.0,
            fire_flash_bonus_hex: 8,
            fire_burning_bonus_hex: 6,
        },
    }
}

/// Evaluates scheduled weather for a given turn number.
pub fn weather_at_turn(schedule: &[WeatherKeyframe], turn: u32) -> WeatherKind {
    let mut current = WeatherKind::Clear;
    for kf in schedule {
        if kf.turn <= turn {
            current = kf.weather;
        } else {
            break;
        }
    }
    current
}

/// Forecast horizon (turns ahead): 0 stations -> 1 (vague trend), 1 station -> 2, >= 2 stations -> 4.
pub fn forecast_horizon(surviving_met_stations: usize) -> u32 {
    match surviving_met_stations {
        0 => 1,
        1 => 2,
        _ => 4,
    }
}

/// Returns `(turn, WeatherKind)` entries visible to a fleet based on surviving met stations.
pub fn forecast_for_side(
    schedule: &[WeatherKeyframe],
    current_turn: u32,
    turn_limit: u32,
    surviving_met_stations: usize,
) -> Vec<(u32, WeatherKind)> {
    let horizon = forecast_horizon(surviving_met_stations);
    let max_turn = (current_turn + horizon).min(turn_limit);
    let mut out = Vec::new();
    for t in (current_turn + 1)..=max_turn {
        out.push((t, weather_at_turn(schedule, t)));
    }
    out
}

/// Vague 1-turn meteorological trend for fleets with 0 surviving met stations (Ch. 03 L84).
pub fn weather_trend_for_side(
    schedule: &[WeatherKeyframe],
    current_turn: u32,
    turn_limit: u32,
) -> Option<String> {
    if current_turn >= turn_limit {
        return None;
    }
    let cur_vis = weather_modifiers(weather_at_turn(schedule, current_turn)).base_vis_hex;
    let next_vis = weather_modifiers(weather_at_turn(schedule, current_turn + 1)).base_vis_hex;
    let trend = if next_vis > cur_vis {
        "improving"
    } else if next_vis < cur_vis {
        "worsening"
    } else {
        "steady"
    };
    Some(trend.to_string())
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum CoverDensity {
    Dense,
    Light,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SmokeCell {
    pub pos: Hex,
    pub density: CoverDensity,
    pub turns_remaining: u8,
    pub is_mist_band: bool,
}

mod smoke_cells_serde {
    use super::*;

    pub fn serialize<S>(map: &BTreeMap<Hex, SmokeCell>, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let items: Vec<&SmokeCell> = map.values().collect();
        items.serialize(serializer)
    }

    pub fn deserialize<'de, D>(deserializer: D) -> Result<BTreeMap<Hex, SmokeCell>, D::Error>
    where
        D: Deserializer<'de>,
    {
        let items: Vec<SmokeCell> = Vec::deserialize(deserializer)?;
        let mut map = BTreeMap::new();
        for cell in items {
            map.insert(cell.pos, cell);
        }
        Ok(map)
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct MistField {
    #[serde(with = "smoke_cells_serde")]
    pub cells: BTreeMap<Hex, SmokeCell>,
}

impl MistField {
    pub fn add_smoke(&mut self, pos: Hex, duration_turns: u8, is_mist_band: bool) {
        // Never overwrite a permanent natural mist band with temporary ship smoke.
        if !is_mist_band {
            if let Some(existing) = self.cells.get(&pos) {
                if existing.is_mist_band {
                    return;
                }
            }
        }
        let cell = SmokeCell {
            pos,
            density: CoverDensity::Dense,
            turns_remaining: duration_turns.max(1),
            is_mist_band,
        };
        self.cells.insert(pos, cell);
    }

    pub fn density_at(&self, pos: Hex) -> Option<CoverDensity> {
        self.cells.get(&pos).map(|c| c.density)
    }

    /// Drifts all smoke/mist hexes downwind according to `wind_strength` and decays remaining turns.
    pub fn drift_and_decay(
        &mut self,
        wind_dir: Facing,
        wind_strength: u8,
        weather: WeatherKind,
        width: i32,
        height: i32,
    ) {
        let rain_decay = if weather == WeatherKind::Rain { 2 } else { 1 };
        let drift_steps = match wind_strength {
            0 => 0,
            1..=2 => 1,
            _ => 2,
        };
        let mut next: BTreeMap<Hex, SmokeCell> = BTreeMap::new();
        for mut cell in self.cells.values().cloned() {
            if !cell.is_mist_band {
                // Preserve Light transition even under Rain when decaying from Dense (2 -> 1 Light).
                if cell.density == CoverDensity::Dense && cell.turns_remaining == 2 && rain_decay >= 2 {
                    cell.turns_remaining = 1;
                    cell.density = CoverDensity::Light;
                } else if cell.turns_remaining <= rain_decay {
                    continue;
                } else {
                    cell.turns_remaining -= rain_decay;
                    if cell.turns_remaining == 1 {
                        cell.density = CoverDensity::Light;
                    }
                }
            }
            let mut drifted = cell.pos;
            for _ in 0..drift_steps {
                drifted = drifted.step(wind_dir);
            }
            if drifted.in_bounds(width, height) {
                cell.pos = drifted;
                // Natural mist bands take precedence over temporary ship smoke on overlap.
                match next.get(&drifted) {
                    Some(existing) if existing.is_mist_band && !cell.is_mist_band => {}
                    _ => {
                        next.insert(drifted, cell);
                    }
                }
            }
        }
        self.cells = next;
    }

    /// Counts light-mist penalties and whether dense smoke/fog blocks direct LOS.
    /// Returns `None` if blocked, or `Some(range_penalty_hex)` if visible.
    pub fn los_penalty(&self, from: Hex, to: Hex) -> Option<u32> {
        // Point-blank (distance <= 1) remains visible even inside dense smoke/mist.
        if from.distance(to) <= 1 {
            return Some(0);
        }
        let line = from.line_to(to);
        if line.is_empty() {
            return Some(0);
        }
        let mut light_count = 0u32;
        for (idx, h) in line.iter().enumerate() {
            let is_end = idx + 1 == line.len();
            if let Some(d) = self.density_at(*h) {
                match d {
                    CoverDensity::Dense => return None,
                    CoverDensity::Light => {
                        if !is_end {
                            light_count += 1;
                        }
                    }
                }
            }
        }
        if let Some(CoverDensity::Dense) = self.density_at(from) {
            return None;
        }
        Some(light_count * 2)
    }

    /// Computes gunnery accuracy penalty from smoke/mist along the firing line (Ch. 03 L55-56).
    /// - Direct LOS blocked by dense smoke (firing via remote/air spot): `-0.35` (`-0.20` with air spot)
    /// - Target or firing line intersects light smoke/mist: `-0.20`
    pub fn smoke_gunnery_penalty(&self, from: Hex, to: Hex, air_spotted: bool) -> f64 {
        if self.los_penalty(from, to).is_none() {
            return if air_spotted { 0.20 } else { 0.35 };
        }
        let has_light = matches!(self.density_at(from), Some(CoverDensity::Light))
            || matches!(self.density_at(to), Some(CoverDensity::Light))
            || from
                .line_to(to)
                .into_iter()
                .any(|h| matches!(self.density_at(h), Some(CoverDensity::Light)));
        if has_light {
            if air_spotted {
                0.0
            } else {
                0.20
            }
        } else {
            0.0
        }
    }
}
