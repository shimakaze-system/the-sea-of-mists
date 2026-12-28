//! Flat-top axial hex grid geometry, facings (0..5), line-of-sight, and 4 firing arcs.
//! Facing 0 = North (0, -1), clockwise 60° steps: 1=NE, 2=SE, 3=S, 4=SW, 5=NW.

use serde::{Deserialize, Serialize};
use std::ops::{Add, Sub};

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Hex {
    pub q: i32,
    pub r: i32,
}

impl Hex {
    pub const fn new(q: i32, r: i32) -> Self {
        Self { q, r }
    }

    pub const fn s(self) -> i32 {
        -self.q - self.r
    }

    pub fn distance(self, other: Hex) -> u32 {
        let dq = (self.q - other.q).abs();
        let dr = (self.r - other.r).abs();
        let ds = (self.s() - other.s()).abs();
        ((dq + dr + ds) / 2) as u32
    }

    pub fn step(self, facing: Facing) -> Hex {
        self + facing.unit_vec()
    }

    pub fn neighbors(self) -> [Hex; 6] {
        [
            self.step(Facing(0)),
            self.step(Facing(1)),
            self.step(Facing(2)),
            self.step(Facing(3)),
            self.step(Facing(4)),
            self.step(Facing(5)),
        ]
    }

    pub fn in_bounds(self, width: i32, height: i32) -> bool {
        // Offset (odd-q) bounds mapped cleanly from axial coordinates
        let col = self.q;
        let row = self.r + (self.q - (self.q & 1)) / 2;
        col >= 0 && col < width && row >= 0 && row < height
    }

    pub fn from_offset(col: i32, row: i32) -> Hex {
        Hex::new(col, row - (col - (col & 1)) / 2)
    }

    /// Cube linear interpolation LOS line (excluding start, including end).
    pub fn line_to(self, target: Hex) -> Vec<Hex> {
        let n = self.distance(target);
        if n == 0 {
            return Vec::new();
        }
        let mut out = Vec::with_capacity(n as usize);
        let nf = n as f64;
        for i in 1..=n {
            let t = i as f64 / nf;
            // Tiny epsilon avoids ambiguous edge rounding
            let q = self.q as f64 + (target.q - self.q) as f64 * t + 1e-6;
            let r = self.r as f64 + (target.r - self.r) as f64 * t + 1e-6;
            let s = -q - r;
            out.push(cube_round(q, r, s));
        }
        out
    }

    /// Nearest discrete facing from `self` toward `target`.
    pub fn bearing_to(self, target: Hex) -> Facing {
        if self == target {
            return Facing(0);
        }
        let (x1, y1) = self.to_pixel();
        let (x2, y2) = target.to_pixel();
        let dx = x2 - x1;
        let dy = y2 - y1;
        // Convert so North (0, -1) => 0°, clockwise positive
        let mut deg = dx.atan2(-dy).to_degrees();
        if deg < 0.0 {
            deg += 360.0;
        }
        let sector = ((deg + 30.0) / 60.0).floor() as u8 % 6;
        Facing(sector)
    }

    fn to_pixel(self) -> (f64, f64) {
        let x = 1.5 * self.q as f64;
        let y = 3.0_f64.sqrt() * (self.r as f64 + self.q as f64 / 2.0);
        (x, y)
    }
}

fn cube_round(fq: f64, fr: f64, fs: f64) -> Hex {
    let mut q = fq.round();
    let mut r = fr.round();
    let s = fs.round();

    let dq = (q - fq).abs();
    let dr = (r - fr).abs();
    let ds = (s - fs).abs();

    if dq > dr && dq > ds {
        q = -r - s;
    } else if dr > ds {
        r = -q - s;
    }
    Hex::new(q as i32, r as i32)
}

impl Add for Hex {
    type Output = Hex;
    fn add(self, rhs: Hex) -> Hex {
        Hex::new(self.q + rhs.q, self.r + rhs.r)
    }
}

impl Sub for Hex {
    type Output = Hex;
    fn sub(self, rhs: Hex) -> Hex {
        Hex::new(self.q - rhs.q, self.r - rhs.r)
    }
}

/// Reserved depth layer for surface vessels, torpedoes, and future submarine extensions (Appendix B).
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum DepthLayer {
    #[default]
    Surface,
    Shallow,
    Periscope,
    Submerged,
}

/// Six discrete flat-top hex facings (0=N, 1=NE, 2=SE, 3=S, 4=SW, 5=NW).
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Facing(pub u8);

impl Facing {
    pub const ALL: [Facing; 6] = [
        Facing(0),
        Facing(1),
        Facing(2),
        Facing(3),
        Facing(4),
        Facing(5),
    ];

    pub const fn new(dir: u8) -> Self {
        Facing(dir % 6)
    }

    pub const fn index(self) -> u8 {
        self.0 % 6
    }

    pub const fn opposite(self) -> Facing {
        Facing((self.0 + 3) % 6)
    }

    pub const fn unit_vec(self) -> Hex {
        match self.0 % 6 {
            0 => Hex::new(0, -1),  // North
            1 => Hex::new(1, -1),  // NE
            2 => Hex::new(1, 0),   // SE
            3 => Hex::new(0, 1),   // South
            4 => Hex::new(-1, 1),  // SW
            _ => Hex::new(-1, 0),  // NW
        }
    }

    pub const fn turn_left(self) -> Facing {
        Facing((self.0 + 5) % 6)
    }

    pub const fn turn_right(self) -> Facing {
        Facing((self.0 + 1) % 6)
    }

    /// Shortest signed step difference (`-2..=+3` in 60° units).
    pub const fn diff_to(self, other: Facing) -> i8 {
        let a = self.index() as i8;
        let b = other.index() as i8;
        let raw = ((b - a) + 6) % 6;
        if raw > 3 {
            raw - 6
        } else {
            raw
        }
    }

    /// Absolute angle difference in degrees (`0, 60, 120, 180`).
    pub const fn angle_diff_deg(self, other: Facing) -> u32 {
        (self.diff_to(other).unsigned_abs() as u32) * 60
    }
}

/// Four shipboard firing arcs mapped from the 6 hex directions relative to bow.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum FiringArc {
    Bow,
    Starboard,
    Port,
    Aft,
}

impl FiringArc {
    pub fn from_relative(ship_facing: Facing, bearing: Facing) -> Self {
        match (bearing.index() + 6 - ship_facing.index()) % 6 {
            0 => FiringArc::Bow,
            1 | 2 => FiringArc::Starboard,
            3 => FiringArc::Aft,
            _ => FiringArc::Port,
        }
    }

    /// Aspect angle factor for armor obliquity (`cos(angle_from_normal)`).
    /// Broadside hex sectors (`1,2,4,5`) = `0.94`; steep bow/aft sectors (`0,3`) = `0.65`.
    pub fn aspect_obliquity_cos(target_facing: Facing, incoming_from_bearing: Facing) -> f64 {
        let rel = (incoming_from_bearing.index() + 6 - target_facing.index()) % 6;
        match rel {
            1 | 2 | 4 | 5 => 0.94, // slight angle off broadside
            _ => 0.65,             // steep bow/aft angling (effective belt thickened)
        }
    }

    /// Returns true if attacker fires broadside while target is bow/aft on ("Crossing the T").
    pub fn is_crossing_t(
        attacker_pos: Hex,
        attacker_facing: Facing,
        target_pos: Hex,
        target_facing: Facing,
    ) -> bool {
        let att_arc = Self::from_relative(attacker_facing, attacker_pos.bearing_to(target_pos));
        let tgt_arc = Self::from_relative(target_facing, target_pos.bearing_to(attacker_pos));
        matches!(att_arc, FiringArc::Port | FiringArc::Starboard)
            && matches!(tgt_arc, FiringArc::Bow | FiringArc::Aft)
    }

    pub fn active_turrets(self, fore_turrets: u32, aft_turrets: u32) -> u32 {
        match self {
            FiringArc::Bow => fore_turrets,
            FiringArc::Aft => aft_turrets,
            FiringArc::Port | FiringArc::Starboard => fore_turrets + aft_turrets,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex_distance_and_arcs() {
        let a = Hex::new(0, 0);
        let north = Hex::new(0, -10);
        assert_eq!(a.distance(north), 10);
        assert_eq!(a.bearing_to(north), Facing(0));
        assert_eq!(FiringArc::from_relative(Facing(0), Facing(0)), FiringArc::Bow);
        assert_eq!(
            FiringArc::from_relative(Facing(0), Facing(1)),
            FiringArc::Starboard
        );
        assert_eq!(
            FiringArc::from_relative(Facing(0), Facing(4)),
            FiringArc::Port
        );
        assert_eq!(FiringArc::from_relative(Facing(0), Facing(3)), FiringArc::Aft);
    }

    #[test]
    fn crossing_the_t_detection() {
        let blue = Hex::new(0, 0); // facing East-ish SE (2), shooting South
        let red = Hex::new(0, 10); // facing North (0) directly toward blue
        assert!(FiringArc::is_crossing_t(blue, Facing(2), red, Facing(0)));
        assert!(!FiringArc::is_crossing_t(red, Facing(0), blue, Facing(2)));
    }
}
