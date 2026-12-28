//! Early 1920s biplane aviation (Argus-class carrier & catapult floatplanes).
//! Mission-managed physical flights with wind-into-launch/recovery and weather limits.

use crate::data::WeatherKind;
use crate::hex::Hex;
use crate::weather::weather_modifiers;

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum AirKind {
    Recon,
    Fighter,
    Torpedo,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum AirMission {
    SectorRecon { center: Hex },
    ArtillerySpotting { target_ship_id: u32 },
    FighterIntercept { center: Hex },
    TorpedoHarassment { target_ship_id: u32 },
    ReturnToCarrier,
}

#[derive(Clone, Debug)]
pub struct AirFlight {
    pub id: u32,
    pub owner_side: usize,
    pub home_ship_id: u32,
    pub kind: AirKind,
    pub pos: Hex,
    pub speed_hex_per_turn: u8,
    pub recon_radius: u32,
    pub endurance_turns: u8,
    pub mission: AirMission,
    pub strength: u8, // 1..=4 biplanes
    pub torpedo_loaded: bool,
    pub active: bool,
}

impl AirFlight {
    pub fn can_operate(weather: WeatherKind, kind: AirKind) -> bool {
        let wm = weather_modifiers(weather);
        if !wm.allow_launch {
            return false;
        }
        if kind == AirKind::Torpedo && !wm.allow_torpedo_planes {
            return false;
        }
        true
    }

    /// Steps the flight 1–2 hexes toward its mission target on a sub-pulse.
    pub fn step_toward(&mut self, dest: Hex, steps: u32) {
        for _ in 0..steps {
            if self.pos == dest {
                break;
            }
            let dir = self.pos.bearing_to(dest);
            self.pos = self.pos.step(dir);
        }
    }
}
