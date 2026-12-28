//! Dynamic weather state machine, 6-direction wind drift, smoke/mist patches,
//! and meteorological forecasting horizon (1 / 2 / 4 turns).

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
    pub allow_torpedo_planes: bool,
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
            allow_torpedo_planes: true,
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
            allow_torpedo_planes: true,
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
            allow_torpedo_planes: false,
            smoke_duration_delta: 0,
            fire_dc_mult: 1.0,
            fire_flash_bonus_hex: 3,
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
            allow_torpedo_planes: false,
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
            allow_launch: false,
            allow_torpedo_planes: false,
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
            allow_torpedo_planes: false,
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

/// Forecast horizon (turns ahead): 0 stations -> 1, 1 station -> 2, >= 2 stations -> 4.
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

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum CoverDensity {
    Dense,
    Light,
}

#[derive(Clone, Debug)]
pub struct SmokeCell {
    pub pos: Hex,
    pub density: CoverDensity,
    pub turns_remaining: u8,
    pub is_mist_band: bool,
}

#[derive(Clone, Debug, Default)]
pub struct MistField {
    pub cells: BTreeMap<Hex, SmokeCell>,
}

impl MistField {
    pub fn add_smoke(&mut self, pos: Hex, duration_turns: u8, is_mist_band: bool) {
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

    /// Drifts all smoke/mist hexes downwind by 1 hex and decays remaining turns.
    pub fn drift_and_decay(&mut self, wind_dir: Facing, weather: WeatherKind, width: i32, height: i32) {
        let rain_decay = if weather == WeatherKind::Rain { 2 } else { 1 };
        let mut next: BTreeMap<Hex, SmokeCell> = BTreeMap::new();
        for mut cell in self.cells.values().cloned() {
            let decay = if cell.is_mist_band { 0 } else { rain_decay };
            if cell.turns_remaining <= decay {
                continue;
            }
            cell.turns_remaining -= decay;
            if !cell.is_mist_band && cell.turns_remaining == 1 {
                cell.density = CoverDensity::Light;
            }
            let drifted = cell.pos.step(wind_dir);
            if drifted.in_bounds(width, height) {
                cell.pos = drifted;
                next.insert(drifted, cell);
            }
        }
        self.cells = next;
    }

    /// Counts light-mist penalties and whether dense smoke/fog blocks direct LOS.
    /// Returns `None` if blocked, or `Some(range_penalty_hex)` if visible.
    pub fn los_penalty(&self, from: Hex, to: Hex) -> Option<u32> {
        let line = from.line_to(to);
        if line.is_empty() {
            return Some(0);
        }
        let mut light_count = 0u32;
        // Intermediate hexes block fully; standing in dense smoke also blocks outward/inward LOS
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
}
