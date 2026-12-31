//! Dual-dimension dynamic weather & time-of-day state machine, dynamic 6-direction wind drift,
//! drifting fog banks / local squalls, and confidence-decaying meteorological forecasting.

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::collections::BTreeMap;

use crate::data::{ScenarioDef, TimeOfDay, WeatherKeyframe, WeatherKind};
use crate::hex::{Facing, Hex};
use crate::rng::DeterministicRng;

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

impl WeatherModifiers {
    /// Returns the effective surface-ship wake detection distance in hexes.
    /// Oxygen torpedoes produce a low-bubble wake and halve detection range (floor div 2).
    pub const fn effective_torpedo_spot_ship_hex(&self, is_oxygen: bool) -> u32 {
        if is_oxygen {
            self.torpedo_spot_ship_hex / 2
        } else {
            self.torpedo_spot_ship_hex
        }
    }

    /// Returns the effective aerial wake detection distance in hexes.
    /// Oxygen torpedoes produce a low-bubble wake and halve detection range (floor div 2).
    pub const fn effective_torpedo_spot_air_hex(&self, is_oxygen: bool) -> u32 {
        if is_oxygen {
            self.torpedo_spot_air_hex / 2
        } else {
            self.torpedo_spot_air_hex
        }
    }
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

/// Combined modifiers for the dual-dimension `(WeatherKind, TimeOfDay)` model.
/// Legacy `WeatherKind::Night` normalizes cleanly to `(Clear, Night)`.
pub fn combined_weather_modifiers(weather: WeatherKind, time_of_day: TimeOfDay) -> WeatherModifiers {
    let (eff_weather, eff_time) = if weather == WeatherKind::Night {
        (WeatherKind::Clear, TimeOfDay::Night)
    } else {
        (weather, time_of_day)
    };
    let mut wm = weather_modifiers(eff_weather);
    match eff_time {
        TimeOfDay::Day => wm,
        TimeOfDay::Twilight => {
            // Omnidirectional symmetric twilight modifier (no east/west sun bias).
            wm.base_vis_hex = ((wm.base_vis_hex as f64) * 0.65).round().max(4.0) as u32;
            wm.gun_acc_mod -= 0.08;
            wm.dd_gun_acc_mod -= 0.08;
            wm.air_recon_mult *= 0.75;
            wm.allow_torpedo_planes = false;
            wm.torpedo_spot_air_hex = wm.torpedo_spot_air_hex.saturating_sub(1);
            wm.fire_flash_bonus_hex = wm.fire_flash_bonus_hex.max(6);
            wm.fire_burning_bonus_hex = wm.fire_burning_bonus_hex.max(4);
            wm
        }
        TimeOfDay::Night => {
            wm.base_vis_hex = ((wm.base_vis_hex as f64) * 0.35).round().clamp(4.0, 7.0) as u32;
            wm.gun_acc_mod = (wm.gun_acc_mod - 0.15).clamp(-0.35, -0.20);
            wm.dd_gun_acc_mod = (wm.dd_gun_acc_mod - 0.15).clamp(-0.35, -0.20);
            wm.torpedo_spot_ship_hex = 1;
            wm.torpedo_spot_air_hex = 0;
            wm.air_recon_mult = 0.0;
            wm.allow_launch = false;
            wm.allow_carrier_launch = false;
            wm.allow_floatplane_launch = false;
            wm.allow_torpedo_planes = false;
            wm.fire_flash_bonus_hex = 8;
            wm.fire_burning_bonus_hex = 6;
            wm
        }
    }
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum LocalClusterKind {
    FogBank,
    Squall,
}

impl LocalClusterKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            LocalClusterKind::FogBank => "FogBank",
            LocalClusterKind::Squall => "Squall",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScheduledWeatherCluster {
    pub kind: LocalClusterKind,
    pub hexes: Vec<Hex>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TurnWeatherPlan {
    pub turn: u32,
    pub weather: WeatherKind,
    pub time_of_day: TimeOfDay,
    pub wind_dir: Facing,
    pub wind_strength: u8,
    #[serde(default)]
    pub spawn_cluster: Option<ScheduledWeatherCluster>,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AirOpsForecast {
    Open,
    Restricted,
    Grounded,
}

impl AirOpsForecast {
    pub fn from_conditions(weather: WeatherKind, time_of_day: TimeOfDay) -> Self {
        let wm = combined_weather_modifiers(weather, time_of_day);
        if !wm.allow_carrier_launch && !wm.allow_floatplane_launch {
            Self::Grounded
        } else if !wm.allow_carrier_launch || !wm.allow_torpedo_planes {
            Self::Restricted
        } else {
            Self::Open
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ForecastTurnView {
    pub turn: u32,
    pub time_of_day: TimeOfDay,
    pub weather: Option<WeatherKind>,
    pub alt_weather: Option<WeatherKind>,
    pub confidence_pct: u8,
    pub wind_dir: Option<Facing>,
    pub wind_strength: Option<u8>,
    pub air_ops: Option<AirOpsForecast>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct IncomingWeatherWarning {
    pub arrival_turn: u32,
    pub kind: LocalClusterKind,
    pub hexes: Vec<Hex>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MetIntelSummary {
    pub tier: u8,
    pub surviving_stations: u8,
    pub total_stations: u8,
    pub air_recon_synergy: bool,
    pub degraded: bool,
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

/// Resolves deterministic `TimeOfDay` for `turn` under `time_schedule_id`.
pub fn time_of_day_for_schedule(
    time_schedule_id: &str,
    turn: u32,
    turn_limit: u32,
    legacy_weather: WeatherKind,
) -> TimeOfDay {
    match time_schedule_id {
        "all_day" => TimeOfDay::Day,
        "dawn_to_day" => {
            let night_end = (turn_limit / 6).max(2);
            let twi_end = (turn_limit / 3).max(night_end + 2);
            if turn <= night_end {
                TimeOfDay::Night
            } else if turn <= twi_end {
                TimeOfDay::Twilight
            } else {
                TimeOfDay::Day
            }
        }
        "dusk_to_night" => {
            let day_end = (turn_limit / 3).max(3);
            let twi_end = (turn_limit * 2 / 3).max(day_end + 3);
            if turn <= day_end {
                TimeOfDay::Day
            } else if turn <= twi_end {
                TimeOfDay::Twilight
            } else {
                TimeOfDay::Night
            }
        }
        "midnight" => TimeOfDay::Night,
        _ => {
            if legacy_weather == WeatherKind::Night {
                TimeOfDay::Night
            } else {
                TimeOfDay::Day
            }
        }
    }
}

fn next_weather_markov(rng: &mut DeterministicRng, cur: WeatherKind, scenario_mode: &str) -> WeatherKind {
    let r = rng.next_f64();
    // Scenario-biased climate weights for skirmish matches
    match cur {
        WeatherKind::Clear => match scenario_mode {
            "breakthrough" => {
                if r < 0.50 { WeatherKind::Clear } else if r < 0.90 { WeatherKind::LightMist } else { WeatherKind::DenseFog }
            }
            "convoy" => {
                if r < 0.50 { WeatherKind::Clear } else if r < 0.80 { WeatherKind::LightMist } else if r < 0.94 { WeatherKind::Rain } else { WeatherKind::Rough }
            }
            _ => {
                if r < 0.58 { WeatherKind::Clear } else if r < 0.84 { WeatherKind::LightMist } else if r < 0.96 { WeatherKind::Rain } else { WeatherKind::Rough }
            }
        },
        WeatherKind::LightMist => {
            if r < 0.45 {
                WeatherKind::LightMist
            } else if r < 0.73 {
                WeatherKind::Clear
            } else if r < 0.82 {
                WeatherKind::DenseFog
            } else if r < 0.97 {
                WeatherKind::Rain
            } else {
                WeatherKind::Rough
            }
        }
        WeatherKind::DenseFog => {
            if r < 0.24 {
                WeatherKind::DenseFog
            } else if r < 0.82 {
                WeatherKind::LightMist
            } else {
                WeatherKind::Rain
            }
        }
        WeatherKind::Rain => {
            if r < 0.42 {
                WeatherKind::Rain
            } else if r < 0.70 {
                WeatherKind::LightMist
            } else if r < 0.78 {
                WeatherKind::Rough
            } else {
                WeatherKind::Clear
            }
        }
        WeatherKind::Rough => {
            if r < 0.20 {
                WeatherKind::Rough
            } else if r < 0.55 {
                WeatherKind::Rain
            } else if r < 0.82 {
                WeatherKind::Clear
            } else {
                WeatherKind::LightMist
            }
        }
        WeatherKind::Night => WeatherKind::Clear,
    }
}

fn build_upwind_cluster(
    rng: &mut DeterministicRng,
    wind_dir: Facing,
    width: i32,
    height: i32,
    kind: LocalClusterKind,
) -> ScheduledWeatherCluster {
    // Pick an edge on the upwind side of the board so clusters drift across the combat area.
    let upwind = Facing::new((wind_dir.index() + 3) % 6);
    let (center_col, center_row) = match upwind.index() {
        0 => ((width / 4) + (rng.next_u64() as i32 % (width / 2).max(1)), 1),
        1 => (width - 2, (height / 5) + (rng.next_u64() as i32 % (height * 3 / 5).max(1))),
        2 => (width - 2, (height / 4) + (rng.next_u64() as i32 % (height / 2).max(1))),
        3 => ((width / 4) + (rng.next_u64() as i32 % (width / 2).max(1)), height - 2),
        4 => (1, (height / 4) + (rng.next_u64() as i32 % (height / 2).max(1))),
        _ => (1, (height / 5) + (rng.next_u64() as i32 % (height * 3 / 5).max(1))),
    };
    let anchor = Hex::from_offset(
        center_col.clamp(1, (width - 2).max(1)),
        center_row.clamp(1, (height - 2).max(1)),
    );
    let mut hexes = vec![anchor];
    let radius = if kind == LocalClusterKind::Squall { 2 } else { 1 };
    for dq in -radius..=radius {
        for dr in -radius..=radius {
            let h = Hex::new(anchor.q + dq, anchor.r + dr);
            if h == anchor || !h.in_bounds(width, height) {
                continue;
            }
            if anchor.distance(h) <= (radius as u32) && rng.next_f64() < 0.72 {
                hexes.push(h);
            }
        }
    }
    hexes.truncate(9);
    ScheduledWeatherCluster { kind, hexes }
}

/// Builds the full deterministic turn-by-turn weather, time-of-day, wind, and cluster timeline.
/// Tutorial and campaign stages retain exact scripted schedules when `time_schedule_id == "default"`.
pub fn generate_weather_timeline(
    scenario: &ScenarioDef,
    time_schedule_id: &str,
    seed: u64,
    scripted: bool,
) -> Vec<TurnWeatherPlan> {
    let mut rng = DeterministicRng::from_seed(seed ^ 0xA24B_AED4_963E_E407);
    let mut cur_weather = {
        let w = weather_at_turn(&scenario.weather_schedule, 1);
        if w == WeatherKind::Night {
            WeatherKind::Clear
        } else {
            w
        }
    };
    let mut cur_wind_dir = scenario.wind_dir;
    let mut cur_wind_strength = scenario.wind_strength.clamp(1, 3);
    let mut weather_hold = 3 + (rng.next_u64() % 3) as u32;
    let mut wind_hold = 3 + (rng.next_u64() % 3) as u32;
    let mut out = Vec::with_capacity(scenario.turn_limit as usize);

    for turn in 1..=scenario.turn_limit {
        let raw_sched = weather_at_turn(&scenario.weather_schedule, turn);
        let time_of_day = time_of_day_for_schedule(time_schedule_id, turn, scenario.turn_limit, raw_sched);

        let weather = if scripted {
            if raw_sched == WeatherKind::Night {
                WeatherKind::Clear
            } else {
                raw_sched
            }
        } else {
            if turn > 1 {
                if weather_hold == 0 {
                    cur_weather = next_weather_markov(&mut rng, cur_weather, scenario.mode.as_str());
                    weather_hold = 3 + (rng.next_u64() % 3) as u32;
                } else {
                    weather_hold -= 1;
                }
            }
            cur_weather
        };

        if !scripted && turn > 1 {
            if wind_hold == 0 {
                let turn_delta = (rng.next_u64() % 3) as i8 - 1;
                cur_wind_dir = cur_wind_dir.turn(turn_delta);
                let str_delta = (rng.next_u64() % 3) as i8 - 1;
                cur_wind_strength = ((cur_wind_strength as i8) + str_delta).clamp(1, 3) as u8;
                wind_hold = 3 + (rng.next_u64() % 3) as u32;
            } else {
                wind_hold -= 1;
            }
        }

        let spawn_cluster = if !scripted && turn >= 2 && (turn - 2) % 5 == 0 {
            let kind = if cur_weather == WeatherKind::Rain || rng.next_f64() < 0.45 {
                LocalClusterKind::Squall
            } else {
                LocalClusterKind::FogBank
            };
            Some(build_upwind_cluster(
                &mut rng,
                cur_wind_dir,
                scenario.map_width,
                scenario.map_height,
                kind,
            ))
        } else {
            None
        };

        out.push(TurnWeatherPlan {
            turn,
            weather,
            time_of_day,
            wind_dir: cur_wind_dir,
            wind_strength: cur_wind_strength,
            spawn_cluster,
        });
    }

    out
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

fn pick_alt_weather(actual: WeatherKind, seed: u64, turn: u32) -> WeatherKind {
    let candidates: &[WeatherKind] = match actual {
        WeatherKind::Clear => &[WeatherKind::LightMist, WeatherKind::Rough],
        WeatherKind::LightMist => &[WeatherKind::Clear, WeatherKind::DenseFog, WeatherKind::Rain],
        WeatherKind::DenseFog => &[WeatherKind::LightMist, WeatherKind::Rain],
        WeatherKind::Rain => &[WeatherKind::LightMist, WeatherKind::Rough],
        WeatherKind::Rough => &[WeatherKind::Rain, WeatherKind::Clear],
        WeatherKind::Night => &[WeatherKind::Clear],
    };
    let idx = ((seed.wrapping_add(turn as u64 * 31)) as usize) % candidates.len();
    candidates[idx]
}

/// Builds the full tiered confidence-decaying forecast, met intel summary, and upwind cluster warnings.
pub fn build_detailed_forecast(
    timeline: &[TurnWeatherPlan],
    current_turn: u32,
    turn_limit: u32,
    surviving_stations: usize,
    total_stations: usize,
    air_recon_synergy: bool,
    seed: u64,
) -> (
    Vec<(u32, WeatherKind)>,
    Option<String>,
    Vec<ForecastTurnView>,
    MetIntelSummary,
    Vec<IncomingWeatherWarning>,
) {
    let tier: u8 = if surviving_stations >= 2 || (surviving_stations >= 1 && air_recon_synergy) {
        2
    } else if surviving_stations == 1 {
        1
    } else {
        0
    };
    let summary = MetIntelSummary {
        tier,
        surviving_stations: surviving_stations.min(255) as u8,
        total_stations: total_stations.min(255) as u8,
        air_recon_synergy: surviving_stations >= 1 && air_recon_synergy,
        degraded: total_stations > 0 && surviving_stations < total_stations,
    };

    let plan_for = |t: u32| timeline.iter().find(|p| p.turn == t);

    let trend = if current_turn < turn_limit {
        match (plan_for(current_turn), plan_for(current_turn + 1)) {
            (Some(cur), Some(nxt)) => {
                let cv = combined_weather_modifiers(cur.weather, cur.time_of_day).base_vis_hex;
                let nv = combined_weather_modifiers(nxt.weather, nxt.time_of_day).base_vis_hex;
                Some(
                    if nv > cv {
                        "improving"
                    } else if nv < cv {
                        "worsening"
                    } else {
                        "steady"
                    }
                    .to_string(),
                )
            }
            _ => None,
        }
    } else {
        None
    };

    let mut legacy_forecast = Vec::new();
    let mut detailed = Vec::new();
    let mut warnings = Vec::new();

    for offset in 1..=4u32 {
        let t = current_turn + offset;
        if t > turn_limit {
            break;
        }
        let Some(plan) = plan_for(t) else {
            continue;
        };
        let air_ops = AirOpsForecast::from_conditions(plan.weather, plan.time_of_day);
        match tier {
            0 => {
                // Day/Twilight/Night progression is always deterministic and known.
                detailed.push(ForecastTurnView {
                    turn: t,
                    time_of_day: plan.time_of_day,
                    weather: None,
                    alt_weather: None,
                    confidence_pct: 0,
                    wind_dir: None,
                    wind_strength: None,
                    air_ops: None,
                });
            }
            1 => {
                if offset <= 2 {
                    legacy_forecast.push((t, plan.weather));
                    detailed.push(ForecastTurnView {
                        turn: t,
                        time_of_day: plan.time_of_day,
                        weather: Some(plan.weather),
                        alt_weather: None,
                        confidence_pct: 100,
                        wind_dir: Some(plan.wind_dir),
                        wind_strength: Some(plan.wind_strength),
                        air_ops: Some(air_ops),
                    });
                } else {
                    let conf = if offset == 3 { 70 } else { 55 };
                    let alt = pick_alt_weather(plan.weather, seed, t);
                    let mut h = seed
                        ^ (t as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15)
                        ^ 0xbf58_476d_1ce4_e5b9;
                    h = (h ^ (h >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
                    h = (h ^ (h >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
                    h ^= h >> 31;
                    let wrong = (h % 100) as u8 >= conf;
                    let (shown_weather, shown_alt, shown_wind) = if wrong {
                        let shift = if (h >> 8) & 1 == 0 { -1i8 } else { 1i8 };
                        (alt, plan.weather, plan.wind_dir.turn(shift))
                    } else {
                        (plan.weather, alt, plan.wind_dir)
                    };
                    detailed.push(ForecastTurnView {
                        turn: t,
                        time_of_day: plan.time_of_day,
                        weather: Some(shown_weather),
                        alt_weather: Some(shown_alt),
                        confidence_pct: conf,
                        wind_dir: Some(shown_wind),
                        wind_strength: None,
                        air_ops: Some(AirOpsForecast::from_conditions(
                            shown_weather,
                            plan.time_of_day,
                        )),
                    });
                }
            }
            _ => {
                let conf = match offset {
                    1 | 2 => 100,
                    3 => 95,
                    _ => 90,
                };
                legacy_forecast.push((t, plan.weather));
                detailed.push(ForecastTurnView {
                    turn: t,
                    time_of_day: plan.time_of_day,
                    weather: Some(plan.weather),
                    alt_weather: None,
                    confidence_pct: conf,
                    wind_dir: Some(plan.wind_dir),
                    wind_strength: Some(plan.wind_strength),
                    air_ops: Some(air_ops),
                });
                if offset <= 2 {
                    if let Some(cl) = &plan.spawn_cluster {
                        warnings.push(IncomingWeatherWarning {
                            arrival_turn: t,
                            kind: cl.kind,
                            hexes: cl.hexes.clone(),
                        });
                    }
                }
            }
        }
    }

    (legacy_forecast, trend, detailed, summary, warnings)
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
    #[serde(default)]
    pub is_permanent_mist: bool,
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

mod squall_cells_serde {
    use super::*;

    pub fn serialize<S>(map: &BTreeMap<Hex, u8>, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let items: Vec<(Hex, u8)> = map.iter().map(|(h, r)| (*h, *r)).collect();
        items.serialize(serializer)
    }

    pub fn deserialize<'de, D>(deserializer: D) -> Result<BTreeMap<Hex, u8>, D::Error>
    where
        D: Deserializer<'de>,
    {
        let items: Vec<(Hex, u8)> = Vec::deserialize(deserializer)?;
        Ok(items.into_iter().collect())
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct MistField {
    #[serde(with = "smoke_cells_serde")]
    pub cells: BTreeMap<Hex, SmokeCell>,
    #[serde(default, with = "squall_cells_serde")]
    pub squall_cells: BTreeMap<Hex, u8>,
}

impl MistField {
    pub fn add_smoke(&mut self, pos: Hex, duration_turns: u8, is_mist_band: bool) {
        // Never overwrite a permanent/dense mist band with temporary ship smoke,
        // but allow Dense ship smoke to thicken a Light mist/fog rim cell.
        if !is_mist_band {
            if let Some(existing) = self.cells.get(&pos) {
                if existing.is_permanent_mist
                    || (existing.is_mist_band && existing.density == CoverDensity::Dense)
                {
                    return;
                }
            }
        }
        let cell = SmokeCell {
            pos,
            density: CoverDensity::Dense,
            turns_remaining: duration_turns.max(1),
            is_mist_band,
            is_permanent_mist: is_mist_band,
        };
        self.cells.insert(pos, cell);
    }

    /// Spawns a decaying multi-hex fog bank cluster (core `Dense`, rim `Light`).
    pub fn spawn_fog_bank(&mut self, hexes: &[Hex], duration_turns: u8) {
        let Some(&center) = hexes.first() else {
            return;
        };
        for &h in hexes {
            let density = if h == center || h.distance(center) == 0 {
                CoverDensity::Dense
            } else {
                CoverDensity::Light
            };
            if let Some(existing) = self.cells.get(&h) {
                if existing.density == CoverDensity::Dense && density == CoverDensity::Light {
                    continue;
                }
            }
            self.cells.insert(
                h,
                SmokeCell {
                    pos: h,
                    density,
                    turns_remaining: duration_turns.max(2),
                    is_mist_band: true,
                    is_permanent_mist: false,
                },
            );
        }
    }

    /// Spawns a multi-hex drifting local squall band.
    pub fn spawn_squall(&mut self, hexes: &[Hex], duration_turns: u8) {
        for &h in hexes {
            self.squall_cells.insert(h, duration_turns.max(2));
        }
    }

    pub fn is_in_squall(&self, pos: Hex) -> bool {
        self.squall_cells.contains_key(&pos)
    }

    pub fn density_at(&self, pos: Hex) -> Option<CoverDensity> {
        self.cells.get(&pos).map(|c| c.density)
    }

    /// Drifts all smoke/mist/squall hexes downwind according to `wind_strength` and decays remaining turns.
    pub fn drift_and_decay(
        &mut self,
        wind_dir: Facing,
        wind_strength: u8,
        weather: WeatherKind,
        width: i32,
        height: i32,
    ) {
        let base_rain_decay = if weather == WeatherKind::Rain { 2 } else { 1 };
        let drift_steps = match wind_strength {
            0 => 0,
            1..=2 => 1,
            _ => 2,
        };

        // Drift squall cells first so overlapping ship smoke receives extra rain washout.
        let mut next_squalls: BTreeMap<Hex, u8> = BTreeMap::new();
        for (&pos, &rem) in &self.squall_cells {
            if rem <= 1 {
                continue;
            }
            let mut drifted = pos;
            for _ in 0..drift_steps {
                drifted = drifted.step(wind_dir);
            }
            if drifted.in_bounds(width, height) {
                next_squalls.insert(drifted, rem - 1);
            }
        }

        let mut next: BTreeMap<Hex, SmokeCell> = BTreeMap::new();
        for mut cell in self.cells.values().cloned() {
            let in_squall = self.squall_cells.contains_key(&cell.pos);
            let decay = if cell.is_mist_band {
                1
            } else if in_squall {
                base_rain_decay.max(2)
            } else {
                base_rain_decay
            };
            if !cell.is_permanent_mist {
                // Preserve Light transition even under Rain/Squall when decaying from Dense (2 -> 1 Light).
                if cell.density == CoverDensity::Dense && cell.turns_remaining == 2 && decay >= 2 {
                    cell.turns_remaining = 1;
                    cell.density = CoverDensity::Light;
                } else if cell.turns_remaining <= decay {
                    continue;
                } else {
                    cell.turns_remaining -= decay;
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
                // Keep thicker cover on overlap; break ties in favor of permanent/mist bands.
                match next.get(&drifted) {
                    Some(existing)
                        if (existing.density == CoverDensity::Dense
                            && cell.density == CoverDensity::Light)
                            || (existing.density == cell.density
                                && existing.is_permanent_mist
                                && !cell.is_permanent_mist)
                            || (existing.density == cell.density
                                && existing.is_mist_band
                                && !cell.is_mist_band) => {}
                    _ => {
                        next.insert(drifted, cell);
                    }
                }
            }
        }
        self.cells = next;
        self.squall_cells = next_squalls;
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
        match self.density_at(from) {
            Some(CoverDensity::Dense) => return None,
            Some(CoverDensity::Light) => light_count += 1,
            None => {}
        }
        Some(light_count * 2)
    }

    /// Optical range penalty from local squalls along the line of sight.
    pub fn squall_los_penalty(&self, from: Hex, to: Hex) -> u32 {
        if self.squall_cells.is_empty() || from.distance(to) <= 1 {
            return 0;
        }
        let count = from
            .line_to(to)
            .into_iter()
            .filter(|h| self.is_in_squall(*h))
            .count() as u32;
        let line_pen = (count * 2).min(6);
        if self.is_in_squall(from) || self.is_in_squall(to) {
            4.max(line_pen)
        } else {
            line_pen
        }
    }

    /// Gunnery accuracy penalty from passing through or firing inside a local squall.
    /// Undamaged radar fire control reduces this penalty by 60%.
    pub fn squall_gunnery_penalty(&self, from: Hex, to: Hex, radar_active: bool) -> f64 {
        if self.squall_cells.is_empty() {
            return 0.0;
        }
        let hit_squall = self.is_in_squall(from)
            || self.is_in_squall(to)
            || from.line_to(to).into_iter().any(|h| self.is_in_squall(h));
        if !hit_squall {
            return 0.0;
        }
        if radar_active {
            0.06
        } else {
            0.15
        }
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
