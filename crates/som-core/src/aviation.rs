//! Early 1920s biplane aviation (Argus-class carrier & catapult floatplanes).
//! Mission-managed physical flights with wind-into-launch/recovery and weather limits.

use serde::{Deserialize, Serialize};

use crate::data::{TimeOfDay, WeatherKind};
use crate::hex::Hex;
use crate::weather::combined_weather_modifiers;

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum AirKind {
    Recon,
    Fighter,
    Torpedo,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum AirMission {
    SectorRecon { center: Hex },
    ArtillerySpotting {
        target_ship_id: u32,
        #[serde(default)]
        spot_for_ship_id: Option<u32>,
    },
    FighterIntercept {
        center: Hex,
        #[serde(default)]
        escort_ship_id: Option<u32>,
    },
    TorpedoHarassment { target_ship_id: u32 },
    ReturnToCarrier,
}

fn default_flight_max_strength() -> u8 {
    3
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AirFlight {
    pub id: u32,
    pub owner_side: usize,
    pub home_ship_id: u32,
    pub is_floatplane: bool,
    pub kind: AirKind,
    pub pos: Hex,
    #[serde(default)]
    pub prev_pos: Option<Hex>,
    pub last_known_dest: Hex,
    pub speed_hex_per_turn: u8,
    pub recon_radius: u32,
    pub endurance_turns: u8,
    pub mission: AirMission,
    pub strength: u8, // floatplanes: 1..=2 HP, carrier flights: 1..=3 biplanes
    #[serde(default = "default_flight_max_strength")]
    pub max_strength: u8,
    #[serde(default)]
    pub waiting_heavy_fire_recovery: bool,
    pub torpedo_loaded: bool,
    pub active: bool,
}

impl AirFlight {
    pub fn can_operate(weather: WeatherKind, kind: AirKind, is_floatplane: bool) -> bool {
        Self::can_operate_in(weather, TimeOfDay::Day, kind, is_floatplane)
    }

    pub fn can_operate_in(
        weather: WeatherKind,
        time_of_day: TimeOfDay,
        kind: AirKind,
        is_floatplane: bool,
    ) -> bool {
        let wm = combined_weather_modifiers(weather, time_of_day);
        let deck_ok = if is_floatplane {
            wm.allow_floatplane_launch
        } else {
            wm.allow_carrier_launch
        };
        if !deck_ok {
            return false;
        }
        if kind == AirKind::Torpedo && !wm.allow_torpedo_planes {
            return false;
        }
        true
    }

    /// Returns `(target_ship_id, beneficiary_ship_id)` when this flight is actively performing artillery spotting.
    pub fn active_artillery_spot(&self) -> Option<(u32, u32)> {
        if !self.active {
            return None;
        }
        match self.mission {
            AirMission::ArtillerySpotting {
                target_ship_id,
                spot_for_ship_id,
            } => {
                let beneficiary = if self.is_floatplane {
                    self.home_ship_id
                } else {
                    spot_for_ship_id.unwrap_or(self.home_ship_id)
                };
                Some((target_ship_id, beneficiary))
            }
            _ => None,
        }
    }

    pub fn mission_tag(&self) -> &'static str {
        match self.mission {
            AirMission::SectorRecon { .. } => "recon",
            AirMission::ArtillerySpotting { .. } => "spotting",
            AirMission::FighterIntercept { .. } => "cap",
            AirMission::TorpedoHarassment { .. } => "strike",
            AirMission::ReturnToCarrier => "rtb",
        }
    }

    /// Number of hexes this flight advances on sub-pulse `pulse` (`1..=6`), honoring `speed_hex_per_turn`.
    pub fn steps_on_pulse(&self, pulse: u8) -> u32 {
        let base = (self.speed_hex_per_turn / 6) as u32;
        let rem = self.speed_hex_per_turn % 6;
        let extra = match rem {
            0 => false,
            1 => pulse == 3,
            2 => matches!(pulse, 2 | 5),
            3 => matches!(pulse, 1 | 3 | 5),
            4 => matches!(pulse, 1 | 2 | 4 | 5),
            _ => pulse != 6,
        };
        (base + u32::from(extra)).max(1)
    }

    /// Steps the flight 1–2 hexes toward its mission target on a sub-pulse.
    pub fn step_toward(&mut self, dest: Hex, steps: u32) {
        for _ in 0..steps {
            if self.pos == dest {
                break;
            }
            let dir = self.pos.bearing_to(dest);
            self.prev_pos = Some(self.pos);
            self.pos = self.pos.step(dir);
        }
    }
}
