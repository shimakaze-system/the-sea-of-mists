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
        let dq = (self.q as i64 - other.q as i64).abs();
        let dr = (self.r as i64 - other.r as i64).abs();
        let ds = (-(self.q as i64) - (self.r as i64) - (-(other.q as i64) - (other.r as i64))).abs();
        ((dq + dr + ds) / 2).min(u32::MAX as i64) as u32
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
        // Offset (odd-q) bounds mapped cleanly from axial coordinates without i32 overflow
        if width <= 0 || height <= 0 || self.q < 0 || self.q >= width {
            return false;
        }
        let row = self.r as i64 + ((self.q - (self.q & 1)) / 2) as i64;
        row >= 0 && row < height as i64
    }

    pub fn from_offset(col: i32, row: i32) -> Hex {
        Hex::new(col, row - (col - (col & 1)) / 2)
    }

    pub const fn to_offset(self) -> (i32, i32) {
        (self.q, self.r + (self.q - (self.q & 1)) / 2)
    }

    pub const MAX_LINE_TO_STEPS: u32 = 512;

    /// Cube linear interpolation LOS line (excluding start, including end).
    pub fn line_to(self, target: Hex) -> Vec<Hex> {
        let n = self.distance(target).min(Self::MAX_LINE_TO_STEPS);
        if n == 0 {
            return Vec::new();
        }
        let mut out = Vec::with_capacity(n as usize);
        let nf = n as f64;
        let dq = target.q as f64 - self.q as f64;
        let dr = target.r as f64 - self.r as f64;
        for i in 1..=n {
            let t = i as f64 / nf;
            // Tiny epsilon avoids ambiguous edge rounding
            let q = self.q as f64 + dq * t + 1e-6;
            let r = self.r as f64 + dr * t + 1e-6;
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

    pub(crate) fn to_pixel(self) -> (f64, f64) {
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
        Hex::new(self.q.saturating_add(rhs.q), self.r.saturating_add(rhs.r))
    }
}

impl Sub for Hex {
    type Output = Hex;
    fn sub(self, rhs: Hex) -> Hex {
        Hex::new(self.q.saturating_sub(rhs.q), self.r.saturating_sub(rhs.r))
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

    pub const fn turn(self, delta: i8) -> Facing {
        let next = ((self.0 as i16) + (delta as i16)).rem_euclid(6);
        Facing(next as u8)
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

/// Twelve discrete flat-top headings (clockwise 30° steps from North):
/// Even `2*k` matches `Facing(k)`: `0=N, 2=NE, 4=SE, 6=S, 8=SW, 10=NW`.
/// Odd `2*k+1` bisects `Facing(k)` and `Facing((k+1)%6)`: `1=NNE, 3=E, 5=SSE, 7=SSW, 9=W, 11=NNW`.
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Dir12(pub u8);

impl Dir12 {
    pub const ALL: [Dir12; 12] = [
        Dir12(0),
        Dir12(1),
        Dir12(2),
        Dir12(3),
        Dir12(4),
        Dir12(5),
        Dir12(6),
        Dir12(7),
        Dir12(8),
        Dir12(9),
        Dir12(10),
        Dir12(11),
    ];

    pub const fn new(dir: u8) -> Self {
        Dir12(dir % 12)
    }

    pub const fn index(self) -> u8 {
        self.0 % 12
    }

    pub const fn from_facing(f: Facing) -> Self {
        Dir12((f.index() * 2) % 12)
    }

    pub const fn rotate(self, delta: i8) -> Self {
        let idx = ((self.index() as i8 + delta).rem_euclid(12)) as u8;
        Dir12(idx)
    }

    pub const fn opposite(self) -> Self {
        Dir12((self.index() + 6) % 12)
    }

    pub const fn is_diagonal(self) -> bool {
        self.index() % 2 == 1
    }

    /// Nearest 6-sector facing (for legacy UI/API display).
    pub const fn to_nearest_facing(self) -> Facing {
        Facing((self.index() / 2) % 6)
    }

    /// Advances 1 hex without skipping cells. Odd headings alternate between their two bracketing
    /// edge facings based on `step_parity % 2` (e.g. `3=E` alternates `NE -> SE -> NE -> SE`).
    pub const fn step_hex(self, pos: Hex, step_parity: u8) -> Hex {
        let d = self.index();
        let face = if d % 2 == 0 {
            Facing(d / 2)
        } else {
            let k = d / 2;
            if step_parity % 2 == 0 {
                Facing(k)
            } else {
                Facing((k + 1) % 6)
            }
        };
        let v = face.unit_vec();
        Hex::new(pos.q + v.q, pos.r + v.r)
    }

    /// Nearest 12-direction bearing from `from` toward `to`.
    pub fn from_bearing(from: Hex, to: Hex) -> Dir12 {
        if from == to {
            return Dir12(0);
        }
        let (x1, y1) = from.to_pixel();
        let (x2, y2) = to.to_pixel();
        let dx = x2 - x1;
        let dy = y2 - y1;
        // Convert so North (0, -1) => 0°, clockwise positive
        let mut deg = dx.atan2(-dy).to_degrees();
        if deg < 0.0 {
            deg += 360.0;
        }
        let sector = ((deg + 15.0) / 30.0).floor() as u8 % 12;
        Dir12(sector)
    }

    /// Relative sector `0..=11` clockwise from `ship_facing`'s bow (`0=bow, 3=stbd beam, 6=aft, 9=port beam`).
    pub const fn relative_to_ship(self, ship_facing: Facing) -> u8 {
        (self.index() + 12 - Dir12::from_facing(ship_facing).index()) % 12
    }

    /// Acute angle (`0, 30, 60, 90`) between torpedo heading and target ship longitudinal axis.
    /// `90` = pure broadside impact (highest hit chance); `0` = bow/stern comb-the-wake (lowest).
    pub const fn impact_aspect_deg(self, target_facing: Facing) -> u32 {
        let rel = self.relative_to_ship(target_facing);
        let d = if rel <= 6 { rel } else { 12 - rel };
        let folded = if d <= 3 { d } else { 6 - d };
        (folded as u32) * 30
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

    #[test]
    fn dir12_alternating_steps_never_skip() {
        let start = Hex::new(5, 5);
        // Dir12(3) = East alternates NE (1,-1) and SE (1,0)
        let s1 = Dir12(3).step_hex(start, 0);
        let s2 = Dir12(3).step_hex(s1, 1);
        let s3 = Dir12(3).step_hex(s2, 2);
        let s4 = Dir12(3).step_hex(s3, 3);
        assert_eq!(start.distance(s1), 1);
        assert_eq!(s1.distance(s2), 1);
        assert_eq!(s2.distance(s3), 1);
        assert_eq!(s3.distance(s4), 1);
        assert_eq!(s2, Hex::new(7, 4));
        assert_eq!(s4, Hex::new(9, 3));
        assert_eq!(Dir12::from_bearing(start, s4), Dir12(3));
    }

    #[test]
    fn dir12_all_bearings_and_aspect_angles() {
        let origin = Hex::new(10, 10);
        assert_eq!(Dir12::from_bearing(origin, Hex::new(10, 4)), Dir12(0)); // N
        assert_eq!(Dir12::from_bearing(origin, Hex::new(12, 9)), Dir12(3)); // E
        assert_eq!(Dir12::from_bearing(origin, Hex::new(10, 16)), Dir12(6)); // S
        assert_eq!(Dir12::from_bearing(origin, Hex::new(8, 11)), Dir12(9)); // W

        // Ship facing North (Facing 0): East/West torpedo hits broadside (90°), N/S hits end-on (0°)
        assert_eq!(Dir12(3).impact_aspect_deg(Facing(0)), 90);
        assert_eq!(Dir12(9).impact_aspect_deg(Facing(0)), 90);
        assert_eq!(Dir12(2).impact_aspect_deg(Facing(0)), 60);
        assert_eq!(Dir12(1).impact_aspect_deg(Facing(0)), 30);
        assert_eq!(Dir12(0).impact_aspect_deg(Facing(0)), 0);
        assert_eq!(Dir12(6).impact_aspect_deg(Facing(0)), 0);
    }
}
