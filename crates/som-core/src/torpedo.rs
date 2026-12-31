//! Physical 12-direction per-tube torpedo entities, historical mount layouts,
//! dual speed/range settings, arming distance, and coordinated torpedo walls.

use serde::{Deserialize, Serialize};

use crate::hex::{DepthLayer, Dir12, Facing, Hex};

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TorpedoSpreadMode {
    Narrow,
    Wide,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TorpedoSide {
    Port,
    Starboard,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TorpedoMountKind {
    Centerline,
    Port,
    Starboard,
    SubmergedPort,
    SubmergedStarboard,
}

impl TorpedoMountKind {
    pub const fn can_fire_side(self, side: TorpedoSide) -> bool {
        match (self, side) {
            (TorpedoMountKind::Centerline, _) => true,
            (TorpedoMountKind::Port | TorpedoMountKind::SubmergedPort, TorpedoSide::Port) => true,
            (
                TorpedoMountKind::Starboard | TorpedoMountKind::SubmergedStarboard,
                TorpedoSide::Starboard,
            ) => true,
            _ => false,
        }
    }

    pub const fn is_submerged(self) -> bool {
        matches!(
            self,
            TorpedoMountKind::SubmergedPort | TorpedoMountKind::SubmergedStarboard
        )
    }

    pub const fn is_centerline(self) -> bool {
        matches!(self, TorpedoMountKind::Centerline)
    }

    pub const fn can_fire_dir(self, ship_facing: Facing, dir: Dir12) -> bool {
        match broadside_side_for_dir12(ship_facing, dir, self.is_submerged()) {
            Some(side) => self.can_fire_side(side),
            None => false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TorpedoMountSpec {
    pub kind: TorpedoMountKind,
    pub tubes: u8,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TorpedoMountState {
    pub id: u8,
    pub kind: TorpedoMountKind,
    pub tubes: u8,
    pub loaded: bool,
    pub reload_progress: u8,
    pub reload_used: bool,
}

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum TorpedoSpeedSetting {
    #[default]
    Standard,
    HighSpeed,
}

impl TorpedoSpeedSetting {
    /// Applies speed/range tradeoff:
    /// - `Standard`: base speed and full range.
    /// - `HighSpeed`: +1 hex/turn (capped at 5), ~65% range (ceil, min 3).
    pub fn apply(self, base_speed: u8, base_range: u32) -> (u8, u32) {
        match self {
            TorpedoSpeedSetting::Standard => (base_speed, base_range),
            TorpedoSpeedSetting::HighSpeed => {
                let speed = (base_speed.saturating_add(1)).min(5);
                let range = ((base_range as f64 * 0.65).ceil() as u32).max(3);
                (speed, range)
            }
        }
    }
}

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum TorpedoSalvoMode {
    SingleMount,
    #[default]
    FullBroadside,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TorpedoLaunchOrder {
    pub dir: Dir12,
    pub mode: TorpedoSpreadMode,
    #[serde(default)]
    pub speed_setting: TorpedoSpeedSetting,
    #[serde(default)]
    pub salvo_mode: TorpedoSalvoMode,
    #[serde(default)]
    pub mount_id: Option<u8>,
    pub pulse: u8,
}

/// Returns which broadside arc `dir` falls into relative to `ship_facing`:
/// - Deck mounts: ±60° / ±90° / ±120° (`rel 2,3,4` = Starboard, `8,9,10` = Port).
/// - Submerged mounts: pure ±90° beam only (`rel 3` = Starboard, `9` = Port).
pub const fn broadside_side_for_dir12(
    ship_facing: Facing,
    dir: Dir12,
    submerged: bool,
) -> Option<TorpedoSide> {
    let rel = dir.relative_to_ship(ship_facing);
    if submerged {
        match rel {
            3 => Some(TorpedoSide::Starboard),
            9 => Some(TorpedoSide::Port),
            _ => None,
        }
    } else {
        match rel {
            2..=4 => Some(TorpedoSide::Starboard),
            8..=10 => Some(TorpedoSide::Port),
            _ => None,
        }
    }
}

/// Computes per-tube `(Dir12, step_parity)` launch vectors for a salvo.
/// - `Narrow`: every tube runs along `center` with alternating initial parity.
/// - `Wide`: distributes evenly across `[center, center - 1, center + 1]` (30° fan).
pub fn spread_launch_plan(
    center: Dir12,
    mode: TorpedoSpreadMode,
    total_tubes: usize,
) -> Vec<(Dir12, u8)> {
    let mut out = Vec::with_capacity(total_tubes);
    match mode {
        TorpedoSpreadMode::Narrow => {
            for i in 0..total_tubes {
                out.push((center, (i % 2) as u8));
            }
        }
        TorpedoSpreadMode::Wide => {
            let lanes: &[Dir12] = match total_tubes {
                0 => &[],
                1 => &[center],
                2 => &[center.rotate(-1), center.rotate(1)],
                _ => &[center, center.rotate(-1), center.rotate(1)],
            };
            let mut lane_counts = [0u8; 3];
            for i in 0..total_tubes {
                let slot = i % lanes.len();
                let dir = lanes[slot];
                let parity = lane_counts[slot] % 2;
                lane_counts[slot] = lane_counts[slot].wrapping_add(1);
                out.push((dir, parity));
            }
        }
    }
    out
}

/// Parses a flat mount layout specification from `data/hulls.toml`.
/// Example: `"center:3x3"`, `"port:2x3,stbd:2x3"`, `"sub_port:1x2,sub_stbd:1x2"`.
pub fn parse_mount_layout(spec: &str, fallback_tubes: u32) -> Result<Vec<TorpedoMountSpec>, String> {
    let trimmed = spec.trim();
    if trimmed.is_empty() {
        if fallback_tubes == 0 {
            return Ok(Vec::new());
        }
        let half = (fallback_tubes / 2).max(1) as u8;
        if fallback_tubes == 1 {
            return Ok(vec![TorpedoMountSpec {
                kind: TorpedoMountKind::Centerline,
                tubes: 1,
            }]);
        }
        return Ok(vec![
            TorpedoMountSpec {
                kind: TorpedoMountKind::Port,
                tubes: half,
            },
            TorpedoMountSpec {
                kind: TorpedoMountKind::Starboard,
                tubes: (fallback_tubes - half as u32) as u8,
            },
        ]);
    }
    let mut mounts = Vec::new();
    for part in trimmed.split(',') {
        let entry = part.trim();
        if entry.is_empty() {
            continue;
        }
        let (kind_str, count_str) = entry
            .split_once(':')
            .ok_or_else(|| format!("invalid torpedo mount entry '{entry}'"))?;
        let kind = match kind_str.trim() {
            "center" | "centerline" => TorpedoMountKind::Centerline,
            "port" => TorpedoMountKind::Port,
            "stbd" | "starboard" => TorpedoMountKind::Starboard,
            "sub_port" => TorpedoMountKind::SubmergedPort,
            "sub_stbd" | "sub_starboard" => TorpedoMountKind::SubmergedStarboard,
            other => return Err(format!("unknown torpedo mount kind '{other}'")),
        };
        let (num_str, tubes_str) = count_str
            .trim()
            .split_once('x')
            .ok_or_else(|| format!("invalid torpedo mount multiplier '{count_str}'"))?;
        let mount_count: usize = num_str
            .trim()
            .parse()
            .map_err(|_| format!("invalid mount count '{num_str}'"))?;
        let tubes: u8 = tubes_str
            .trim()
            .parse()
            .map_err(|_| format!("invalid tube count '{tubes_str}'"))?;
        if mount_count == 0 || tubes == 0 {
            return Err(format!("torpedo mount '{entry}' must have count and tubes > 0"));
        }
        for _ in 0..mount_count {
            mounts.push(TorpedoMountSpec { kind, tubes });
        }
    }
    Ok(mounts)
}

/// Authoritative single torpedo entity on the hex grid (part of a salvo sharing `salvo_id`).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TorpedoSpread {
    pub id: u32,
    #[serde(default)]
    pub salvo_id: u32,
    pub owner_side: usize,
    pub source_ship_id: u32,
    pub pos: Hex,
    pub dir: Dir12,
    #[serde(default)]
    pub step_parity: u8,
    pub depth_layer: DepthLayer,
    pub mode: TorpedoSpreadMode,
    #[serde(default)]
    pub speed_setting: TorpedoSpeedSetting,
    pub speed_hex_per_turn: u8,
    pub range_remaining: u32,
    #[serde(default)]
    pub distance_traveled: u32,
    #[serde(default)]
    pub armed: bool,
    pub count: u8,
    pub damage_structure: f64,
    pub damage_buoyancy: f64,
    pub crit_chance: f64,
    #[serde(default)]
    pub is_wall: bool,
    #[serde(default)]
    pub is_aerial: bool,
    #[serde(default)]
    pub is_oxygen: bool,
    pub spotted_by: [bool; 2],
    pub active: bool,
    #[serde(default)]
    pub trail: Vec<Hex>,
    #[serde(default)]
    pub spotted_trail: [Vec<Hex>; 2],
    #[serde(default)]
    pub tested_ships: Vec<u32>,
}

impl TorpedoSpread {
    /// Returns true if this torpedo should advance on sub-pulse `pulse` (`1..=6`).
    pub fn moves_on_pulse(&self, pulse: u8) -> bool {
        movement_pulses(self.speed_hex_per_turn).contains(&pulse)
    }

    /// Each individual torpedo occupies its exact hex cell.
    pub fn footprint(&self) -> Vec<Hex> {
        vec![self.pos]
    }

    /// Returns a natural partial wake (up to 2 trailing hexes + head, or 2 total for low-wake oxygen torpedoes) while excluding the unspotted launch origin.
    pub fn initial_foamed_wake_slice(&self) -> Vec<Hex> {
        if self.trail.is_empty() {
            return vec![self.pos];
        }
        let non_launch = if (self.distance_traveled as usize) + 1 == self.trail.len() && self.trail.len() > 1 {
            &self.trail[1..]
        } else {
            &self.trail[..]
        };
        let max_wake = if self.is_oxygen { 2 } else { 3 };
        let start = non_launch.len().saturating_sub(max_wake);
        non_launch[start..].to_vec()
    }

    /// Seeds or appends to `spotted_trail[obs_side]` when an enemy torpedo is observed.
    pub fn seed_spotted_trail(&mut self, obs_side: usize) {
        if self.spotted_trail[obs_side].is_empty() {
            self.spotted_trail[obs_side] = self.initial_foamed_wake_slice();
        } else if self.spotted_trail[obs_side].last() != Some(&self.pos) {
            self.spotted_trail[obs_side].push(self.pos);
            let max_trail = if self.is_oxygen { 2 } else { 6 };
            if self.spotted_trail[obs_side].len() > max_trail {
                let overflow = self.spotted_trail[obs_side].len() - max_trail;
                self.spotted_trail[obs_side].drain(0..overflow);
            }
        }
    }
}

/// Uniform sub-pulse movement schedule for speeds 1..=6 hexes/turn (`docs/rules` Ch. 4).
pub fn movement_pulses(speed_hex: u8) -> &'static [u8] {
    match speed_hex {
        0 => &[],
        1 => &[4],
        2 => &[2, 5],
        3 => &[2, 4, 6],
        4 => &[1, 3, 4, 6],
        5 => &[1, 2, 3, 5, 6],
        _ => &[1, 2, 3, 4, 5, 6],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_mount_layouts_and_spread_plan() {
        let m = parse_mount_layout("center:3x3", 9).unwrap();
        assert_eq!(m.len(), 3);
        assert!(m.iter().all(|s| s.kind == TorpedoMountKind::Centerline && s.tubes == 3));

        let m2 = parse_mount_layout("sub_port:1x2,sub_stbd:1x2", 4).unwrap();
        assert_eq!(m2.len(), 2);
        assert_eq!(m2[0].kind, TorpedoMountKind::SubmergedPort);
        assert_eq!(m2[1].kind, TorpedoMountKind::SubmergedStarboard);

        let wide = spread_launch_plan(Dir12(3), TorpedoSpreadMode::Wide, 4);
        assert_eq!(wide.len(), 4);
        assert_eq!(wide[0].0, Dir12(3));
        assert_eq!(wide[1].0, Dir12(2));
        assert_eq!(wide[2].0, Dir12(4));
        assert_eq!(wide[3].0, Dir12(3));
    }
}
