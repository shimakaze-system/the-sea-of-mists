//! Physical hex torpedo spreads, stealthy wakes, and coordinated torpedo walls.

use serde::{Deserialize, Serialize};

use crate::hex::{DepthLayer, Facing, Hex};

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TorpedoSpreadMode {
    Narrow,
    Wide,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TorpedoSpread {
    pub id: u32,
    pub owner_side: usize,
    pub source_ship_id: u32,
    pub pos: Hex,
    pub dir: Facing,
    pub depth_layer: DepthLayer,
    pub mode: TorpedoSpreadMode,
    pub speed_hex_per_turn: u8,
    pub range_remaining: u32,
    pub count: u8,
    pub damage_structure: f64,
    pub damage_buoyancy: f64,
    pub crit_chance: f64,
    pub spotted_by: [bool; 2],
    pub active: bool,
    #[serde(default)]
    pub trail: Vec<Hex>,
}

impl TorpedoSpread {
    /// Returns true if this spread should advance on sub-pulse `pulse` (`1..=6`).
    pub fn moves_on_pulse(&self, pulse: u8) -> bool {
        movement_pulses(self.speed_hex_per_turn).contains(&pulse)
    }

    /// Computes occupied danger hexes on the map (1 hex for Narrow, 2–3 lateral abreast hexes for Wide).
    pub fn footprint(&self) -> Vec<Hex> {
        let mut out = vec![self.pos];
        if self.mode == TorpedoSpreadMode::Wide && self.count >= 2 {
            // Lateral abreast flanks (120° port/starboard from heading)
            let port_flank = self.dir.turn_left().turn_left();
            let stbd_flank = self.dir.turn_right().turn_right();
            out.push(self.pos.step(port_flank));
            if self.count >= 4 {
                out.push(self.pos.step(stbd_flank));
            }
        }
        out
    }
}

/// Uniform sub-pulse movement schedule for speeds 1..=5 hexes/turn (`docs/rules` Ch. 4).
pub fn movement_pulses(speed_hex: u8) -> &'static [u8] {
    match speed_hex {
        0 => &[],
        1 => &[4],
        2 => &[2, 5],
        3 => &[2, 4, 6],
        4 => &[1, 3, 4, 6],
        _ => &[1, 2, 3, 5, 6],
    }
}
