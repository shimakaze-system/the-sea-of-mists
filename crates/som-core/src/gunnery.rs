//! Main battery turret layout, traverse delay, salvo cadence, and secondary
//! battery side-group mechanics for *The Sea of Mists*.

use serde::{Deserialize, Serialize};

use crate::hex::FiringArc;

/// Historical shipboard mounting position for a main battery turret.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TurretMount {
    Fore,
    Aft,
    Midship,
    PortWing,
    StarboardWing,
}

impl TurretMount {
    pub fn parse(s: &str) -> Result<Self, String> {
        match s {
            "fore" => Ok(Self::Fore),
            "aft" => Ok(Self::Aft),
            "mid" | "midship" => Ok(Self::Midship),
            "port_wing" => Ok(Self::PortWing),
            "stbd_wing" | "starboard_wing" => Ok(Self::StarboardWing),
            other => Err(format!("unknown turret mount '{other}'")),
        }
    }

    pub const fn can_fire_arc(self, arc: FiringArc) -> bool {
        match self {
            Self::Fore => matches!(arc, FiringArc::Bow | FiringArc::Port | FiringArc::Starboard),
            Self::Aft => matches!(arc, FiringArc::Aft | FiringArc::Port | FiringArc::Starboard),
            Self::Midship => matches!(arc, FiringArc::Port | FiringArc::Starboard),
            Self::PortWing => matches!(arc, FiringArc::Port),
            Self::StarboardWing => matches!(arc, FiringArc::Starboard),
        }
    }

    pub const fn counts_as_fore(self) -> bool {
        matches!(self, Self::Fore | Self::Midship)
    }

    pub const fn counts_as_aft(self) -> bool {
        matches!(self, Self::Aft)
    }
}

/// Side a turret is currently trained toward (for cross-broadside traverse delay).
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum TurretTrainedSide {
    #[default]
    Center,
    Port,
    Starboard,
}

impl TurretTrainedSide {
    pub const fn from_arc(arc: FiringArc) -> Self {
        match arc {
            FiringArc::Bow | FiringArc::Aft => Self::Center,
            FiringArc::Port => Self::Port,
            FiringArc::Starboard => Self::Starboard,
        }
    }
}

/// Operational status of an individual main battery turret.
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum TurretStatus {
    #[default]
    Operational,
    Jammed {
        turns_left: u8,
    },
    Destroyed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MainTurretSpec {
    pub label: String,
    pub mount: TurretMount,
    pub barrels: u32,
}

impl MainTurretSpec {
    pub fn counts_as_fore(&self) -> bool {
        match self.mount {
            TurretMount::Fore | TurretMount::Midship => true,
            TurretMount::Aft => false,
            TurretMount::PortWing | TurretMount::StarboardWing => {
                !(self.label.ends_with('2') || self.label.ends_with('3'))
            }
        }
    }

    pub fn counts_as_aft(&self) -> bool {
        match self.mount {
            TurretMount::Aft => true,
            TurretMount::Fore | TurretMount::Midship => false,
            TurretMount::PortWing | TurretMount::StarboardWing => {
                self.label.ends_with('2') || self.label.ends_with('3')
            }
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MainTurretState {
    pub id: u8,
    pub label: String,
    pub mount: TurretMount,
    pub barrels: u32,
    #[serde(default)]
    pub trained_side: TurretTrainedSide,
    #[serde(default)]
    pub traverse_pulses_left: u8,
    #[serde(default)]
    pub status: TurretStatus,
}

impl MainTurretState {
    pub fn counts_as_fore(&self) -> bool {
        match self.mount {
            TurretMount::Fore | TurretMount::Midship => true,
            TurretMount::Aft => false,
            TurretMount::PortWing | TurretMount::StarboardWing => {
                !(self.label.ends_with('2') || self.label.ends_with('3'))
            }
        }
    }

    pub fn counts_as_aft(&self) -> bool {
        match self.mount {
            TurretMount::Aft => true,
            TurretMount::Fore | TurretMount::Midship => false,
            TurretMount::PortWing | TurretMount::StarboardWing => {
                self.label.ends_with('2') || self.label.ends_with('3')
            }
        }
    }
}

/// Cross-broadside turret traverse delay in sub-pulses.
pub fn traverse_delay_pulses(
    caliber_mm: f64,
    from: TurretTrainedSide,
    to: TurretTrainedSide,
) -> u8 {
    let cross_broadside = matches!(
        (from, to),
        (TurretTrainedSide::Port, TurretTrainedSide::Starboard)
            | (TurretTrainedSide::Starboard, TurretTrainedSide::Port)
    );
    if !cross_broadside {
        return 0;
    }
    if caliber_mm >= 283.0 {
        2
    } else if caliber_mm >= 140.0 {
        1
    } else {
        0
    }
}

/// Main battery firing mode toggle.
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum SalvoMode {
    #[default]
    FullSalvo,
    HalfSalvo,
}

/// Secondary battery tactical control stance.
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum SecondaryStance {
    #[default]
    Auto,
    PriorityTarget,
    HoldFire,
}

/// Per-broadside secondary battery barrel tracking (supports temporary jamming and permanent loss).
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SecondaryBatterySideState {
    pub total_barrels: u8,
    pub operational: u8,
    pub jammed: u8,
    pub destroyed: u8,
    pub jam_repair_turns: u8,
}

impl SecondaryBatterySideState {
    pub const fn new(total_barrels: u8) -> Self {
        Self {
            total_barrels,
            operational: total_barrels,
            jammed: 0,
            destroyed: 0,
            jam_repair_turns: 0,
        }
    }
}

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SecondaryBatteryState {
    pub port: SecondaryBatterySideState,
    pub starboard: SecondaryBatterySideState,
}

impl SecondaryBatteryState {
    pub fn from_total_barrels(total: u32) -> Self {
        let clamped = total.min(255);
        let port = ((clamped + 1) / 2) as u8;
        let starboard = (clamped / 2) as u8;
        Self {
            port: SecondaryBatterySideState::new(port),
            starboard: SecondaryBatterySideState::new(starboard),
        }
    }
}

/// Parses a flat TOML string like `"A:fore:2,B:fore:2,X:aft:2,Y:aft:2"`.
pub fn parse_main_turret_layout(layout: &str) -> Result<Vec<MainTurretSpec>, String> {
    let trimmed = layout.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let mut specs = Vec::new();
    for entry in trimmed.split(',') {
        let part = entry.trim();
        if part.is_empty() {
            continue;
        }
        let mut pieces = part.split(':');
        let label = pieces
            .next()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| format!("invalid turret entry '{part}' (missing label)"))?;
        let mount_str = pieces
            .next()
            .map(str::trim)
            .ok_or_else(|| format!("invalid turret entry '{part}' (missing mount)"))?;
        let barrels_str = pieces
            .next()
            .map(str::trim)
            .ok_or_else(|| format!("invalid turret entry '{part}' (missing barrels)"))?;
        if pieces.next().is_some() {
            return Err(format!("invalid turret entry '{part}' (too many fields)"));
        }
        let mount = TurretMount::parse(mount_str)?;
        let barrels = barrels_str
            .parse::<u32>()
            .map_err(|_| format!("invalid turret barrel count '{barrels_str}' in '{part}'"))?;
        if barrels == 0 {
            return Err(format!("turret '{label}' must have at least 1 barrel"));
        }
        specs.push(MainTurretSpec {
            label: label.to_string(),
            mount,
            barrels,
        });
    }
    Ok(specs)
}

/// Fallback turret layout synthesized from legacy fore/aft/barrels counts.
pub fn default_main_turrets(
    fore_turrets: u32,
    aft_turrets: u32,
    barrels_per_turret: u32,
) -> Vec<MainTurretSpec> {
    let mut out = Vec::new();
    if barrels_per_turret == 0 {
        return out;
    }
    for i in 0..fore_turrets {
        out.push(MainTurretSpec {
            label: format!("F{}", i + 1),
            mount: TurretMount::Fore,
            barrels: barrels_per_turret,
        });
    }
    for i in 0..aft_turrets {
        out.push(MainTurretSpec {
            label: format!("A{}", i + 1),
            mount: TurretMount::Aft,
            barrels: barrels_per_turret,
        });
    }
    out
}

/// Determines whether the main battery fires on `pulse` (1..=6).
/// - `Some(None)` => all ready turrets fire.
/// - `Some(Some(group))` => only turrets with `(id % 2 == group)` fire.
/// - `None` => hold on this pulse.
pub fn main_firing_group_for_pulse(
    caliber_mm: f64,
    salvo_mode: SalvoMode,
    turret_count: usize,
    pulse: u8,
) -> Option<Option<u8>> {
    if !(1..=6).contains(&pulse) {
        return None;
    }
    if salvo_mode == SalvoMode::HalfSalvo && turret_count >= 2 {
        if caliber_mm >= 283.0 {
            match pulse {
                2 => Some(Some(0)),
                5 => Some(Some(1)),
                _ => None,
            }
        } else if caliber_mm >= 180.0 {
            match pulse {
                1 => Some(Some(0)),
                2 => Some(Some(1)),
                4 => Some(Some(0)),
                5 => Some(Some(1)),
                _ => None,
            }
        } else if pulse % 2 == 1 {
            Some(Some(0))
        } else {
            Some(Some(1))
        }
    } else if caliber_mm >= 283.0 {
        if pulse == 3 {
            Some(None)
        } else {
            None
        }
    } else if caliber_mm >= 180.0 {
        if matches!(pulse, 2 | 5) {
            Some(None)
        } else {
            None
        }
    } else if matches!(pulse, 2 | 4 | 6) {
        Some(None)
    } else {
        None
    }
}

/// Dedicated close-defense range cap for secondary batteries.
pub fn secondary_effective_range(caliber_mm: f64, gun_max_range: u32) -> u32 {
    let cap = if caliber_mm >= 140.0 {
        6
    } else if caliber_mm >= 120.0 {
        5
    } else {
        4
    };
    cap.min(gun_max_range)
}

/// Secondary batteries fire rapidly across pulses P2, P4, and P6.
pub const fn secondary_fires_on_pulse(pulse: u8) -> bool {
    matches!(pulse, 2 | 4 | 6)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_main_turret_layouts_and_checks_arcs() {
        let specs =
            parse_main_turret_layout("1:fore:2,P1:port_wing:1,S1:stbd_wing:1,Q:mid:2,2:aft:2")
                .expect("valid layout");
        assert_eq!(specs.len(), 5);
        assert!(specs[0].mount.can_fire_arc(FiringArc::Bow));
        assert!(!specs[0].mount.can_fire_arc(FiringArc::Aft));
        assert!(specs[1].mount.can_fire_arc(FiringArc::Port));
        assert!(!specs[1].mount.can_fire_arc(FiringArc::Starboard));
        assert!(specs[2].mount.can_fire_arc(FiringArc::Starboard));
        assert!(!specs[2].mount.can_fire_arc(FiringArc::Port));
        assert!(specs[3].mount.can_fire_arc(FiringArc::Port));
        assert!(specs[3].mount.can_fire_arc(FiringArc::Starboard));
        assert!(!specs[3].mount.can_fire_arc(FiringArc::Bow));
        assert!(specs[4].mount.can_fire_arc(FiringArc::Aft));
        assert!(!specs[4].mount.can_fire_arc(FiringArc::Bow));
    }

    #[test]
    fn traverse_delay_and_cadence_match_caliber_tiers() {
        assert_eq!(
            traverse_delay_pulses(381.0, TurretTrainedSide::Port, TurretTrainedSide::Starboard),
            2
        );
        assert_eq!(
            traverse_delay_pulses(203.0, TurretTrainedSide::Starboard, TurretTrainedSide::Port),
            1
        );
        assert_eq!(
            traverse_delay_pulses(127.0, TurretTrainedSide::Port, TurretTrainedSide::Starboard),
            0
        );
        assert_eq!(
            traverse_delay_pulses(381.0, TurretTrainedSide::Center, TurretTrainedSide::Port),
            0
        );

        assert_eq!(
            main_firing_group_for_pulse(381.0, SalvoMode::FullSalvo, 4, 3),
            Some(None)
        );
        assert_eq!(
            main_firing_group_for_pulse(381.0, SalvoMode::HalfSalvo, 4, 2),
            Some(Some(0))
        );
        assert_eq!(
            main_firing_group_for_pulse(381.0, SalvoMode::HalfSalvo, 4, 5),
            Some(Some(1))
        );
        assert_eq!(
            main_firing_group_for_pulse(203.0, SalvoMode::FullSalvo, 4, 2),
            Some(None)
        );
        assert_eq!(
            main_firing_group_for_pulse(203.0, SalvoMode::FullSalvo, 4, 5),
            Some(None)
        );
        assert_eq!(
            main_firing_group_for_pulse(203.0, SalvoMode::HalfSalvo, 4, 1),
            Some(Some(0))
        );
        assert_eq!(
            main_firing_group_for_pulse(203.0, SalvoMode::HalfSalvo, 4, 2),
            Some(Some(1))
        );
        assert_eq!(
            main_firing_group_for_pulse(203.0, SalvoMode::HalfSalvo, 4, 3),
            None
        );
        assert_eq!(
            main_firing_group_for_pulse(203.0, SalvoMode::HalfSalvo, 4, 4),
            Some(Some(0))
        );
        assert_eq!(
            main_firing_group_for_pulse(203.0, SalvoMode::HalfSalvo, 4, 5),
            Some(Some(1))
        );
        assert_eq!(
            main_firing_group_for_pulse(127.0, SalvoMode::HalfSalvo, 3, 4),
            Some(Some(1))
        );
        assert_eq!(secondary_effective_range(152.0, 13), 6);
        assert_eq!(secondary_effective_range(127.0, 9), 5);
        assert_eq!(secondary_effective_range(101.6, 7), 4);
    }
}
