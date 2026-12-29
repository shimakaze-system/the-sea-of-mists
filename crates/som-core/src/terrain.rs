//! Three-tier tactical sea-chart terrain system:
//! `DeepWater` (open sea), `Shoal` (DD/CL passable, capital/CV/CA/Merchant grounding & torpedo stop),
//! `LowIsland` (blocks movement/torpedoes/surface LOS, allows indirect main-gun fire for BB/BC/CA/CL),
//! `HighIsland` (blocks movement, torpedoes, LOS, and all gunfire; aircraft fly over freely).

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::collections::BTreeMap;

use crate::data::ShipClass;
use crate::hex::Hex;
use crate::rng::DeterministicRng;

pub const MAP_PRESET_IDS: [&str; 5] = [
    "open_ocean",
    "shattered_archipelago",
    "twin_straits",
    "atoll_shoals",
    "coastal_fjord",
];

pub const RANKED_MAP_PRESET_IDS: [&str; 4] = [
    "open_ocean",
    "shattered_archipelago",
    "twin_straits",
    "atoll_shoals",
];

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum TerrainKind {
    #[default]
    DeepWater,
    Shoal,
    LowIsland,
    HighIsland,
}

impl TerrainKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            TerrainKind::DeepWater => "DeepWater",
            TerrainKind::Shoal => "Shoal",
            TerrainKind::LowIsland => "LowIsland",
            TerrainKind::HighIsland => "HighIsland",
        }
    }

    pub const fn is_island(self) -> bool {
        matches!(self, TerrainKind::LowIsland | TerrainKind::HighIsland)
    }

    pub const fn is_shoal(self) -> bool {
        matches!(self, TerrainKind::Shoal)
    }
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum GunneryLineResult {
    Clear,
    LowIslandIndirect,
    BlockedByHighIsland,
}

/// Returns true for ship classes restricted from plotting normal movement into shoals.
pub const fn is_shoal_restricted(class: ShipClass) -> bool {
    !matches!(class, ShipClass::DD | ShipClass::CL)
}

/// Resolves `"random"` or an explicit map preset id deterministically from `seed`.
pub fn resolve_map_id(requested: &str, seed: u64, ranked: bool) -> String {
    if MAP_PRESET_IDS.contains(&requested) {
        return requested.to_string();
    }
    let pool: &[&str] = if ranked {
        &RANKED_MAP_PRESET_IDS
    } else {
        &MAP_PRESET_IDS
    };
    let mut rng = DeterministicRng::from_seed(seed ^ 0x9e37_79b9_7f4a_7c15);
    let idx = (rng.next_u64() as usize) % pool.len();
    pool[idx].to_string()
}

mod terrain_cells_serde {
    use super::*;

    pub fn serialize<S>(map: &BTreeMap<Hex, TerrainKind>, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let items: Vec<(Hex, TerrainKind)> = map
            .iter()
            .filter(|(_, k)| **k != TerrainKind::DeepWater)
            .map(|(h, k)| (*h, *k))
            .collect();
        items.serialize(serializer)
    }

    pub fn deserialize<'de, D>(deserializer: D) -> Result<BTreeMap<Hex, TerrainKind>, D::Error>
    where
        D: Deserializer<'de>,
    {
        let items: Vec<(Hex, TerrainKind)> = Vec::deserialize(deserializer)?;
        let mut map = BTreeMap::new();
        for (h, k) in items {
            if k != TerrainKind::DeepWater {
                map.insert(h, k);
            }
        }
        Ok(map)
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct TerrainMap {
    #[serde(with = "terrain_cells_serde")]
    pub cells: BTreeMap<Hex, TerrainKind>,
}

impl TerrainMap {
    pub fn open() -> Self {
        Self {
            cells: BTreeMap::new(),
        }
    }

    pub fn set(&mut self, h: Hex, kind: TerrainKind) {
        if kind == TerrainKind::DeepWater {
            self.cells.remove(&h);
        } else {
            self.cells.insert(h, kind);
        }
    }

    pub fn kind_at(&self, h: Hex) -> TerrainKind {
        self.cells.get(&h).copied().unwrap_or(TerrainKind::DeepWater)
    }

    pub fn is_island(&self, h: Hex) -> bool {
        self.kind_at(h).is_island()
    }

    pub fn is_shoal(&self, h: Hex) -> bool {
        self.kind_at(h).is_shoal()
    }

    pub fn is_impassable_for(&self, h: Hex, class: ShipClass) -> bool {
        match self.kind_at(h) {
            TerrainKind::DeepWater => false,
            TerrainKind::Shoal => is_shoal_restricted(class),
            TerrainKind::LowIsland | TerrainKind::HighIsland => true,
        }
    }

    /// True if any intermediate hex along the line-of-sight between `from` and `to` is an island.
    pub fn blocks_surface_los(&self, from: Hex, to: Hex) -> bool {
        if from.distance(to) <= 1 {
            return false;
        }
        let line = from.line_to(to);
        if line.len() <= 1 {
            return false;
        }
        // `line_to` excludes `from` and includes `to` as its last element.
        for h in &line[..line.len() - 1] {
            if self.is_island(*h) {
                return true;
            }
        }
        false
    }

    /// Evaluates whether main-battery gunfire between `from` and `to` is clear,
    /// blocked by a high island, or indirect over a low island.
    pub fn gunnery_line(&self, from: Hex, to: Hex) -> GunneryLineResult {
        if from.distance(to) <= 1 {
            return GunneryLineResult::Clear;
        }
        let line = from.line_to(to);
        if line.len() <= 1 {
            return GunneryLineResult::Clear;
        }
        let mut saw_low = false;
        for h in &line[..line.len() - 1] {
            match self.kind_at(*h) {
                TerrainKind::HighIsland => return GunneryLineResult::BlockedByHighIsland,
                TerrainKind::LowIsland => saw_low = true,
                TerrainKind::DeepWater | TerrainKind::Shoal => {}
            }
        }
        if saw_low {
            GunneryLineResult::LowIslandIndirect
        } else {
            GunneryLineResult::Clear
        }
    }

    /// Exports non-deep terrain cells as a compact sorted list for views.
    pub fn to_cells_vec(&self) -> Vec<(Hex, TerrainKind)> {
        self.cells
            .iter()
            .filter(|(_, k)| **k != TerrainKind::DeepWater)
            .map(|(h, k)| (*h, *k))
            .collect()
    }

    /// Generates a 180°-rotationally symmetric sea chart scaled to `(width, height)`.
    /// Spawn zones (`col <= 12` / `col >= width - 13`) and objective hexes (+ radius 1)
    /// are guaranteed to stay `DeepWater`.
    pub fn generate(
        map_id: &str,
        width: i32,
        height: i32,
        objective_hexes: &[Hex],
        seed: u64,
    ) -> (String, Self) {
        let resolved = resolve_map_id(map_id, seed, false);
        let mut map = Self::open();
        if resolved == "open_ocean" || width < 16 || height < 12 {
            return (resolved, map);
        }

        // Helper: place terrain symmetrically at offset `(col, row)` and its 180° counterpart.
        let mut place_sym = |col: i32, row: i32, kind: TerrainKind| {
            let pairs = [(col, row), (width - 1 - col, height - 1 - row)];
            for (c, r) in pairs {
                if c < 0 || c >= width || r < 0 || r >= height {
                    continue;
                }
                let h = Hex::from_offset(c, r);
                // Priority: HighIsland > LowIsland > Shoal so islands never get downgraded by shoal rings.
                let cur = map.kind_at(h);
                let rank = |k: TerrainKind| match k {
                    TerrainKind::DeepWater => 0,
                    TerrainKind::Shoal => 1,
                    TerrainKind::LowIsland => 2,
                    TerrainKind::HighIsland => 3,
                };
                if rank(kind) > rank(cur) {
                    map.set(h, kind);
                }
            }
        };

        let mut paint_blob = |cx: i32, cy: i32, rx: i32, ry: i32, kind: TerrainKind, shoal_ring: bool| {
            for r in (cy - ry - 1)..=(cy + ry + 1) {
                for c in (cx - rx - 1)..=(cx + rx + 1) {
                    let dx = (c - cx) as f64 / (rx.max(1) as f64);
                    let dy = (r - cy) as f64 / (ry.max(1) as f64);
                    let d2 = dx * dx + dy * dy;
                    if d2 <= 1.0 {
                        place_sym(c, r, kind);
                    } else if shoal_ring && d2 <= 1.65 {
                        place_sym(c, r, TerrainKind::Shoal);
                    }
                }
            }
        };

        let fx = |frac: f64| ((width as f64 - 1.0) * frac).round() as i32;
        let fy = |frac: f64| ((height as f64 - 1.0) * frac).round() as i32;

        match resolved.as_str() {
            "shattered_archipelago" => {
                // Balanced island clusters off the spawn lanes with navigable central channels
                paint_blob(fx(0.36), fy(0.28), 1, 2, TerrainKind::HighIsland, true);
                paint_blob(fx(0.42), fy(0.72), 2, 1, TerrainKind::LowIsland, true);
                paint_blob(fx(0.48), fy(0.14), 1, 1, TerrainKind::LowIsland, true);
                paint_blob(fx(0.31), fy(0.56), 1, 1, TerrainKind::Shoal, false);
            }
            "twin_straits" => {
                // Twin flanking islands forming clear north, center, and south straits
                paint_blob(fx(0.50), fy(0.30), 2, 2, TerrainKind::HighIsland, true);
                paint_blob(fx(0.39), fy(0.46), 1, 1, TerrainKind::LowIsland, true);
                paint_blob(fx(0.34), fy(0.22), 2, 1, TerrainKind::Shoal, false);
                paint_blob(fx(0.45), fy(0.68), 1, 1, TerrainKind::Shoal, false);
            }
            "atoll_shoals" => {
                // Ring of low reefs and broad shoals favoring agile DD/CL flanking
                paint_blob(fx(0.39), fy(0.34), 2, 1, TerrainKind::LowIsland, true);
                paint_blob(fx(0.44), fy(0.58), 2, 2, TerrainKind::Shoal, false);
                paint_blob(fx(0.33), fy(0.68), 1, 1, TerrainKind::LowIsland, true);
                paint_blob(fx(0.50), fy(0.18), 2, 1, TerrainKind::Shoal, false);
            }
            "coastal_fjord" => {
                // North & south rocky headlands narrowing the mid-map battle corridor
                paint_blob(fx(0.38), fy(0.11), 3, 2, TerrainKind::HighIsland, true);
                paint_blob(fx(0.50), fy(0.12), 2, 1, TerrainKind::LowIsland, true);
                paint_blob(fx(0.34), fy(0.28), 1, 1, TerrainKind::Shoal, false);
                paint_blob(fx(0.44), fy(0.34), 1, 1, TerrainKind::LowIsland, true);
            }
            _ => {}
        }

        // Enforce strict fairness & playability clearances:
        // 1) Blue spawn lanes (col <= 12) and Red spawn lanes (col >= width - 13) stay deep water.
        let safe_margin = (width / 4).clamp(6, 12);
        let to_clear: Vec<Hex> = map
            .cells
            .keys()
            .copied()
            .filter(|h| {
                let (c, _r) = h.to_offset();
                if c <= safe_margin || c >= width - 1 - safe_margin {
                    return true;
                }
                if objective_hexes.iter().any(|obj| obj.distance(*h) <= 1) {
                    return true;
                }
                false
            })
            .collect();
        for h in to_clear {
            map.cells.remove(&h);
        }

        (resolved, map)
    }
}
