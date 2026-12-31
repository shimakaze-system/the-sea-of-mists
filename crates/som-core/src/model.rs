//! Authoritative simulation state, orders, interrupt triggers, structured event log,
//! and strictly isolated PvP Fog-of-War projection (`PlayerView`).

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

use crate::aviation::{AirFlight, AirKind, AirMission};
use crate::combat::{CritKind, DcPriority, FireZone, HullZone, ShellPreference, ShellType, ZoneAppearance};
use crate::data::{ScenarioMode, ShipClass, TimeOfDay, WeatherKind};
use crate::gunnery::{
    MainTurretState, SecondaryBatteryState, SecondaryStance, TurretStatus,
    TurretTrainedSide,
};
use crate::hex::{DepthLayer, Dir12, Facing, Hex};
use crate::json::{json_array, json_escape, json_f64, ToJson};
use crate::refit::{ArmorScheme, ValidatedShipDesign};
use crate::spotting::DetectionTier;
use crate::terrain::{TerrainKind, TerrainMap};
use crate::torpedo::{
    TorpedoLaunchOrder, TorpedoMountState, TorpedoSalvoMode, TorpedoSide, TorpedoSpeedSetting,
    TorpedoSpread, TorpedoSpreadMode,
};
use crate::weather::{
    CoverDensity, ForecastTurnView, IncomingWeatherWarning, MetIntelSummary, MistField,
    TurnWeatherPlan,
};

pub const CP_INITIAL: u32 = 3;
pub const CP_PER_TURN: u32 = 1;
pub const CP_BASE_CAP: u32 = 6;
pub const CP_CAP: u32 = CP_BASE_CAP;
pub const CP_RADIO_CAP_BONUS: u32 = 2;
pub const CP_INTEL_REWARD_CAP_PER_TURN: u32 = 2;

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum Telegraph {
    Stop,
    Slow,
    #[default]
    Half,
    Full,
    Flank,
}

impl Telegraph {
    pub const fn as_u8(self) -> u8 {
        match self {
            Telegraph::Stop => 0,
            Telegraph::Slow => 1,
            Telegraph::Half => 2,
            Telegraph::Full => 3,
            Telegraph::Flank => 4,
        }
    }

    pub const fn from_u8(v: u8) -> Self {
        match v {
            0 => Telegraph::Stop,
            1 => Telegraph::Slow,
            2 => Telegraph::Half,
            3 => Telegraph::Full,
            _ => Telegraph::Flank,
        }
    }

    pub fn step_toward(self, target: Telegraph, max_delta: u8) -> Telegraph {
        let cur = self.as_u8() as i16;
        let tgt = target.as_u8() as i16;
        let delta = (tgt - cur).clamp(-(max_delta as i16), max_delta as i16);
        let mut next = Telegraph::from_u8((cur + delta) as u8);
        // Ch. 04 L32: Entering Flank requires already being at Full telegraph.
        if next == Telegraph::Flank && self < Telegraph::Full {
            next = Telegraph::Full;
        }
        next
    }

    pub fn speed_hex(self, ship_max_speed: u8) -> u8 {
        match self {
            Telegraph::Stop => 0,
            Telegraph::Slow => 1.min(ship_max_speed),
            Telegraph::Half => 2.min(ship_max_speed),
            Telegraph::Full => ship_max_speed.saturating_sub(1).max(2.min(ship_max_speed)),
            Telegraph::Flank => ship_max_speed,
        }
    }
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TurnCmd {
    None,
    Left,
    Right,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ScheduledTorpedo {
    pub source_ship_id: u32,
    pub dir: Dir12,
    pub mode: TorpedoSpreadMode,
    #[serde(default)]
    pub speed_setting: TorpedoSpeedSetting,
    #[serde(default)]
    pub salvo_mode: TorpedoSalvoMode,
    #[serde(default)]
    pub mount_id: Option<u8>,
    pub launch_pulse: u8,
    #[serde(default)]
    pub is_wall: bool,
    #[serde(default)]
    pub wall_target_ship_id: Option<u32>,
    #[serde(default)]
    pub wall_target_hex: Option<Hex>,
    #[serde(default)]
    pub wall_slot_index: u8,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AiDirective {
    #[default]
    Standard,
    PatrolArea {
        center: Hex,
        radius: i32,
    },
    DefendArea {
        center: Hex,
        radius: i32,
    },
    RushFlagship,
    EscapeToZone {
        target: Hex,
        radius: i32,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CampaignRadioTransmission {
    pub seq: u32,
    pub turn: u32,
    pub pulse: u8,
    pub speaker_key: String,
    pub text_key: String,
    pub tone: String,
    pub modal_pause: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ShipState {
    pub id: u32,
    pub side: usize,
    pub design: ValidatedShipDesign,
    pub pos: Hex,
    pub facing: Facing,
    pub depth_layer: DepthLayer,
    pub is_flagship: bool,
    pub is_merchant: bool,
    pub telegraph: Telegraph,
    pub speed_hex: u8,
    pub last_positions: Vec<Hex>,

    // Survival tracks
    pub structure: f64,
    pub max_structure: f64,
    pub buoyancy: f64,
    pub max_buoyancy: f64,
    #[serde(default)]
    pub sealed_buoyancy_loss: f64,
    #[serde(default = "default_zone_hp")]
    pub zone_hp: [f64; 6],
    pub flooding_severity: u8, // 0..=4 active waterline leaks draining buoyancy per turn
    pub fire_stacks: u8,       // 0..=4; synced count of active fire_zones
    #[serde(default)]
    pub fire_zones: [bool; 4], // [Fore, Superstructure, Midships, Aft]
    pub alive: bool,
    pub disengaged: bool,
    pub magazine_detonated: bool,
    #[serde(default)]
    pub sunk_spotted_by_enemy: bool,

    // Modules & damage timers
    pub fore_turrets_ok: u32,
    pub aft_turrets_ok: u32,
    pub rudder_jam_turns: u8,
    pub rudder_jam_dir: TurnCmd,
    pub rudder_damaged_turns: u8,
    pub boiler_damage_turns: u8,
    #[serde(default)]
    pub boiler_rooms_destroyed: u8,
    #[serde(default)]
    pub shafts_damaged: u8,
    #[serde(default)]
    pub bow_trim_penalty: bool,
    #[serde(default)]
    pub aa_damage_stacks: u8,
    pub fc_damage_turns: u8,
    pub flight_deck_damaged_turns: u8,

    // Turn interval & rudder lag state (in sub-pulses)
    pub pulses_since_turn: u8,
    pub pending_turn: Option<(TurnCmd, u8)>, // (dir, pulses_remaining)
    pub turning_cooldown_pulses: u8,
    #[serde(default)]
    pub collision_stun_pulses: u8,
    pub turned_this_planning: bool,
    pub turned_sharply_this_turn: bool,

    // Gunnery & C2 state
    pub primary_target: Option<u32>,
    pub straddle_target: Option<u32>,
    pub straddle_bonus: f64,
    pub straddled_this_turn: bool,
    #[serde(default)]
    pub unseen_turn_pending_halve: [bool; 2],
    pub gun_reload_cooldown: u8,
    pub shell_pref: ShellPreference,
    pub fired_recently: bool,
    pub fired_flash_pulses: u8,
    #[serde(default)]
    pub last_fired_target: Option<u32>,
    #[serde(default)]
    pub main_turrets: Vec<MainTurretState>,
    #[serde(default)]
    pub secondary_battery: SecondaryBatteryState,
    #[serde(default)]
    pub secondary_stance: SecondaryStance,
    #[serde(default)]
    pub secondary_priority_target: Option<u32>,
    #[serde(default)]
    pub last_secondary_targets: Vec<u32>,
    #[serde(default)]
    pub cease_fire_active: bool,

    // Consumables & aviation
    pub torpedo_salvos_left: u8,
    pub torpedo_reload_progress: u8,
    pub deck_reload_used: bool,
    #[serde(default)]
    pub torpedo_mounts: Vec<TorpedoMountState>,
    pub smoke_charges_left: u8,
    pub smoke_active: bool,
    pub smoke_turns_left: u8,
    pub star_shells_left: u8,
    pub illuminated_turns: u8,
    #[serde(default)]
    pub searchlight_on: bool,
    #[serde(default)]
    pub searchlight_dir: Dir12,
    pub floatplanes_left: u8,
    pub recon_flights_left: u8,
    pub torpedo_flights_left: u8,
    pub fighter_flights_left: u8,
    pub rearming_flights: Vec<(AirKind, u8)>,
    #[serde(default)]
    pub rearming_floatplanes: Vec<u8>,
    #[serde(default)]
    pub pending_air_launch: Option<(u8, AirMission)>,

    // Damage control
    pub dc_priority: DcPriority,
    pub dc_boost_this_turn: bool,
    pub concentrated_fire_this_turn: bool,
    #[serde(default)]
    pub concentrated_fire_group_id: Option<u32>,
    pub emergency_used_pulse: Option<u8>,
    pub emergency_telegraph_used_turn: bool,

    // Campaign scripting & AI behavior (not exposed in SpottedEnemyView)
    #[serde(default)]
    pub ai_directive: AiDirective,
    #[serde(default)]
    pub script_tag: Option<String>,
}

impl ShipState {
    pub fn new(id: u32, side: usize, design: ValidatedShipDesign, pos: Hex, facing: Facing) -> Self {
        let max_structure = design.hull.structure;
        let max_buoyancy = design.hull.buoyancy;
        let main_turrets: Vec<MainTurretState> = design
            .hull
            .main_turrets
            .iter()
            .enumerate()
            .map(|(idx, spec)| MainTurretState {
                id: idx as u8,
                label: spec.label.clone(),
                mount: spec.mount,
                barrels: spec.barrels,
                trained_side: TurretTrainedSide::Center,
                traverse_pulses_left: 0,
                status: TurretStatus::Operational,
            })
            .collect();
        let (fore_turrets_ok, aft_turrets_ok) = if main_turrets.is_empty() {
            (design.hull.fore_turrets, design.hull.aft_turrets)
        } else {
            let fore = main_turrets
                .iter()
                .filter(|t| t.counts_as_fore())
                .count() as u32;
            let aft = main_turrets
                .iter()
                .filter(|t| t.counts_as_aft())
                .count() as u32;
            (fore, aft)
        };
        let secondary_battery =
            SecondaryBatteryState::from_total_barrels(design.hull.secondary_barrels);
        let torpedo_mounts: Vec<TorpedoMountState> = design
            .hull
            .torpedo_mounts
            .iter()
            .enumerate()
            .map(|(idx, spec)| TorpedoMountState {
                id: idx as u8,
                kind: spec.kind,
                tubes: spec.tubes,
                loaded: true,
                reload_progress: 0,
                reload_used: false,
            })
            .collect();
        let torpedo_salvos_left = if torpedo_mounts.is_empty() {
            design.hull.torpedo_salvos
        } else {
            torpedo_mounts.len() as u8
        };
        let smoke_charges_left = design.smoke_charges;
        let floatplanes_left = design.floatplanes;
        let recon_flights_left = design.hull.carrier_recon_flights;
        let torpedo_flights_left = design.hull.carrier_torpedo_flights;
        let fighter_flights_left = design.hull.carrier_fighter_flights;
        let is_flagship = design.is_flagship;
        let is_merchant = design.hull.ship_class == ShipClass::Merchant;
        let star_shells_left = if is_merchant || design.hull.ship_class == ShipClass::CV {
            0
        } else if design.has_enhanced_illum {
            4
        } else {
            2
        };
        let initial_tele = if is_merchant {
            Telegraph::Slow
        } else {
            Telegraph::Half
        };
        let initial_speed = initial_tele.speed_hex(design.max_speed_hex);

        Self {
            id,
            side,
            design,
            pos,
            facing,
            depth_layer: DepthLayer::Surface,
            is_flagship,
            is_merchant,
            telegraph: initial_tele,
            speed_hex: initial_speed,
            last_positions: vec![pos],
            structure: max_structure,
            max_structure,
            buoyancy: max_buoyancy,
            max_buoyancy,
            sealed_buoyancy_loss: 0.0,
            zone_hp: default_zone_hp(),
            flooding_severity: 0,
            fire_stacks: 0,
            fire_zones: [false; 4],
            alive: true,
            disengaged: false,
            magazine_detonated: false,
            sunk_spotted_by_enemy: false,
            fore_turrets_ok,
            aft_turrets_ok,
            rudder_jam_turns: 0,
            rudder_jam_dir: TurnCmd::Right,
            rudder_damaged_turns: 0,
            boiler_damage_turns: 0,
            boiler_rooms_destroyed: 0,
            shafts_damaged: 0,
            bow_trim_penalty: false,
            aa_damage_stacks: 0,
            fc_damage_turns: 0,
            flight_deck_damaged_turns: 0,
            pulses_since_turn: 6, // Ready to turn on battle start
            pending_turn: None,
            turning_cooldown_pulses: 0,
            collision_stun_pulses: 0,
            turned_this_planning: false,
            turned_sharply_this_turn: false,
            primary_target: None,
            straddle_target: None,
            straddle_bonus: 0.0,
            straddled_this_turn: false,
            unseen_turn_pending_halve: [false; 2],
            gun_reload_cooldown: 0,
            shell_pref: ShellPreference::Auto,
            fired_recently: false,
            fired_flash_pulses: 0,
            last_fired_target: None,
            main_turrets,
            secondary_battery,
            secondary_stance: SecondaryStance::Auto,
            secondary_priority_target: None,
            last_secondary_targets: Vec::new(),
            cease_fire_active: false,
            torpedo_salvos_left,
            torpedo_reload_progress: 0,
            deck_reload_used: false,
            torpedo_mounts,
            smoke_charges_left,
            smoke_active: false,
            smoke_turns_left: 0,
            star_shells_left,
            illuminated_turns: 0,
            searchlight_on: false,
            searchlight_dir: Dir12::from_facing(facing),
            floatplanes_left,
            recon_flights_left,
            torpedo_flights_left,
            fighter_flights_left,
            rearming_flights: Vec::new(),
            rearming_floatplanes: Vec::new(),
            pending_air_launch: None,
            dc_priority: DcPriority::Balanced,
            dc_boost_this_turn: false,
            concentrated_fire_this_turn: false,
            concentrated_fire_group_id: None,
            emergency_used_pulse: None,
            emergency_telegraph_used_turn: false,
            ai_directive: AiDirective::Standard,
            script_tag: None,
        }
    }

    /// Synchronizes legacy fore/aft operational turret counters from `main_turrets`.
    pub fn sync_turret_counts(&mut self) {
        if self.main_turrets.is_empty() {
            return;
        }
        self.fore_turrets_ok = self
            .main_turrets
            .iter()
            .filter(|t| t.status == TurretStatus::Operational && t.counts_as_fore())
            .count() as u32;
        self.aft_turrets_ok = self
            .main_turrets
            .iter()
            .filter(|t| t.status == TurretStatus::Operational && t.counts_as_aft())
            .count() as u32;
    }

    pub fn burning_zone_count(&self) -> u8 {
        self.fire_zones.iter().filter(|&&b| b).count() as u8
    }

    pub fn has_severe_fire(&self) -> bool {
        self.fire_stacks >= 4 || self.burning_zone_count() >= 4
    }

    /// Reconciles legacy direct mutations to `fire_stacks` (e.g., tests setting `ship.fire_stacks = 4`)
    /// with the 4-zone `fire_zones` bitmap so both stay synchronized.
    pub fn reconcile_fire_state(&mut self) {
        let active = self.burning_zone_count();
        if active == self.fire_stacks.min(4) {
            self.fire_stacks = active;
            return;
        }
        let target = self.fire_stacks.min(4);
        if active < target {
            let order = [
                FireZone::Superstructure.index(),
                FireZone::Midships.index(),
                FireZone::Fore.index(),
                FireZone::Aft.index(),
            ];
            let mut need = target - active;
            for idx in order {
                if need == 0 {
                    break;
                }
                if !self.fire_zones[idx] {
                    self.fire_zones[idx] = true;
                    need -= 1;
                }
            }
        } else {
            let order = [
                FireZone::Aft.index(),
                FireZone::Fore.index(),
                FireZone::Midships.index(),
                FireZone::Superstructure.index(),
            ];
            let mut drop_n = active - target;
            for idx in order {
                if drop_n == 0 {
                    break;
                }
                if self.fire_zones[idx] {
                    self.fire_zones[idx] = false;
                    drop_n -= 1;
                }
            }
        }
        self.fire_stacks = self.burning_zone_count();
    }

    pub fn ignite_fire_zone(&mut self, primary: FireZone, count: u8) {
        self.reconcile_fire_state();
        if count == 0 {
            return;
        }
        let mut remaining = count;
        let order: [FireZone; 4] = match primary {
            FireZone::Fore => [
                FireZone::Fore,
                FireZone::Superstructure,
                FireZone::Midships,
                FireZone::Aft,
            ],
            FireZone::Superstructure => [
                FireZone::Superstructure,
                FireZone::Midships,
                FireZone::Fore,
                FireZone::Aft,
            ],
            FireZone::Midships => [
                FireZone::Midships,
                FireZone::Superstructure,
                FireZone::Aft,
                FireZone::Fore,
            ],
            FireZone::Aft => [
                FireZone::Aft,
                FireZone::Midships,
                FireZone::Superstructure,
                FireZone::Fore,
            ],
        };
        for z in order {
            if remaining == 0 {
                break;
            }
            if !self.fire_zones[z.index()] {
                self.fire_zones[z.index()] = true;
                remaining -= 1;
            }
        }
        self.fire_stacks = self.burning_zone_count();
    }

    pub fn extinguish_fire_zones(&mut self, count: u8, _prioritize_magazines: bool) {
        self.reconcile_fire_state();
        let mut order: Vec<usize> = Vec::with_capacity(4);
        // Carriers always prioritize flight-deck zones (Midships/Superstructure) even with wing defense mounts;
        // gunships prioritize turret/magazine zones (Fore/Aft) to reduce detonation risk.
        if self.design.hull.ship_class == ShipClass::CV {
            order.push(FireZone::Midships.index());
            order.push(FireZone::Superstructure.index());
            order.push(FireZone::Fore.index());
            order.push(FireZone::Aft.index());
        } else {
            if self.has_fore_turrets() {
                order.push(FireZone::Fore.index());
            }
            if self.has_aft_turrets() {
                order.push(FireZone::Aft.index());
            }
            order.push(FireZone::Midships.index());
            order.push(FireZone::Superstructure.index());
            if !order.contains(&FireZone::Fore.index()) {
                order.push(FireZone::Fore.index());
            }
            if !order.contains(&FireZone::Aft.index()) {
                order.push(FireZone::Aft.index());
            }
        }
        let mut remaining = count;
        for idx in order {
            if remaining == 0 {
                break;
            }
            if self.fire_zones[idx] {
                self.fire_zones[idx] = false;
                remaining -= 1;
            }
        }
        self.fire_stacks = self.burning_zone_count();
    }

    pub fn effective_max_buoyancy(&self) -> f64 {
        (self.max_buoyancy - self.sealed_buoyancy_loss).max(self.max_buoyancy * 0.20)
    }

    pub fn has_fore_turrets(&self) -> bool {
        if self.main_turrets.is_empty() {
            self.design.hull.fore_turrets > 0
        } else {
            self.main_turrets.iter().any(|t| t.counts_as_fore())
        }
    }

    pub fn has_aft_turrets(&self) -> bool {
        if self.main_turrets.is_empty() {
            self.design.hull.aft_turrets > 0
        } else {
            self.main_turrets.iter().any(|t| t.counts_as_aft())
        }
    }

    pub fn has_loaded_deck_torpedoes(&self) -> bool {
        self.torpedo_mounts
            .iter()
            .any(|m| !m.kind.is_submerged() && m.loaded && m.tubes > 0)
    }

    pub fn has_submerged_torpedo_rooms(&self) -> bool {
        self.torpedo_mounts
            .iter()
            .any(|m| m.kind.is_submerged() && m.tubes > 0)
    }

    /// Applies 6-zone damage with 2-stage saturation on non-vital ends (`Bow`, `Superstructure`, `Stern`):
    /// `zone_hp >= 50` -> `100%` pass-through, `0 < zone_hp < 50` -> `40%`, `zone_hp <= 0` -> `10%`.
    /// Vital zones (`ForeTurrets`, `MidshipsCitadel`, `AftTurrets`) always pass through `100%`.
    pub fn apply_zone_hit_damage(&mut self, zone: HullZone, raw_struct_dmg: f64) -> f64 {
        let idx = zone.index();
        let pre_hp = self.zone_hp[idx];
        let pass_through = if zone.is_non_vital() {
            if pre_hp <= 0.0 {
                0.10
            } else if pre_hp < 50.0 {
                0.40
            } else {
                1.00
            }
        } else {
            1.00
        };
        let scheme_zone_mult = match (self.design.armor_scheme, zone) {
            (ArmorScheme::AllOrNothing, HullZone::Bow | HullZone::Superstructure | HullZone::Stern) => 1.15,
            (ArmorScheme::Distributed, HullZone::Bow | HullZone::Stern) => 0.75,
            _ => 1.0,
        };
        let zone_scale = (100.0 / (self.max_structure * 0.26).max(25.0)) * scheme_zone_mult;
        self.zone_hp[idx] = (pre_hp - raw_struct_dmg * zone_scale).max(0.0);
        let actual_dmg = raw_struct_dmg * pass_through;
        self.structure -= actual_dmg;
        actual_dmg
    }

    pub fn record_buoyancy_damage(&mut self, buoy_dmg: f64, permanent_fraction: f64) {
        if buoy_dmg <= 0.0 {
            return;
        }
        self.buoyancy -= buoy_dmg;
        let dc_mult = if self.design.has_elite_dc { 0.65 } else { 1.0 };
        let perm = buoy_dmg * permanent_fraction.clamp(0.0, 1.0) * dc_mult;
        self.sealed_buoyancy_loss =
            (self.sealed_buoyancy_loss + perm).min(self.max_buoyancy * 0.80);
    }

    pub fn zone_appearances(&self) -> [ZoneAppearance; 6] {
        [
            ZoneAppearance::from_hp(self.zone_hp[0]),
            ZoneAppearance::from_hp(self.zone_hp[1]),
            ZoneAppearance::from_hp(self.zone_hp[2]),
            ZoneAppearance::from_hp(self.zone_hp[3]),
            ZoneAppearance::from_hp(self.zone_hp[4]),
            ZoneAppearance::from_hp(self.zone_hp[5]),
        ]
    }

    pub fn all_propulsion_destroyed(&self) -> bool {
        self.boiler_rooms_destroyed >= 3
    }

    pub fn catapult_destroyed(&self) -> bool {
        self.design.floatplanes > 0
            && self.design.hull.ship_class != ShipClass::CV
            && self.zone_hp[HullZone::Superstructure.index()] <= 25.0
    }

    pub fn effective_max_speed(&self) -> u8 {
        if self.has_severe_fire() || self.all_propulsion_destroyed() {
            return 0;
        }
        let buoy_ratio = self.buoyancy / self.max_buoyancy.max(1.0);
        if buoy_ratio < 0.15 {
            return 0;
        }
        let mut max_s = self.design.max_speed_hex;
        if buoy_ratio < 0.65 {
            max_s = max_s.saturating_sub(1);
        }
        if buoy_ratio < 0.35 {
            max_s = max_s.saturating_sub(1);
        }
        if self.boiler_damage_turns > 0 {
            max_s = max_s.saturating_sub(1);
        }
        let perm_boiler_pen = self
            .boiler_rooms_destroyed
            .saturating_sub(self.design.boiler_redundancy);
        if perm_boiler_pen > 0 {
            max_s = max_s.saturating_sub(perm_boiler_pen);
        }
        if self.shafts_damaged > 0 {
            max_s = max_s.saturating_sub(1);
        }
        if self.rudder_jam_turns > 0 && self.design.has_aux_steering {
            max_s = max_s.min(1);
        }
        max_s.max(1)
    }

    /// Recomputes `speed_hex` from current telegraph and damage/flooding penalties.
    pub fn sync_speed(&mut self) {
        let eff_max = self.effective_max_speed();
        self.speed_hex = self.telegraph.speed_hex(eff_max);
    }

    pub fn effective_turn_interval(&self) -> u8 {
        let mut interval = self.design.hull.turn_interval_pulses;
        let sev_pen = self.design.severe_turn_penalty_pulses;
        let buoy_ratio = self.buoyancy / self.max_buoyancy.max(1.0);
        // Ch. 04 L52: DD does not suffer turn-interval penalty from Flank speed (only flooding/rudder).
        let flank_pen = self.telegraph == Telegraph::Flank
            && self.design.hull.ship_class != ShipClass::DD;
        if buoy_ratio < 0.35 || flank_pen {
            interval = interval.saturating_add(sev_pen);
        }
        if self.rudder_damaged_turns > 0 {
            interval = interval.saturating_add(sev_pen);
        }
        if self.bow_trim_penalty {
            interval = interval.saturating_add(1);
        }
        interval
    }

    pub fn can_turn_now(&self) -> bool {
        self.alive
            && !self.disengaged
            && self.fire_stacks < 4
            && self.telegraph != Telegraph::Stop
            && self.speed_hex > 0
            && self.rudder_jam_turns == 0
            && self.collision_stun_pulses == 0
            && self.pending_turn.is_none()
            && self.pulses_since_turn >= self.effective_turn_interval()
    }

    /// Emergency interrupt turn can override a previously queued `pending_turn` (Ch. 02 L70),
    /// while still strictly respecting minimum turn interval, rudder jam, stop, and severe fire.
    pub fn can_emergency_turn_now(&self) -> bool {
        self.alive
            && !self.disengaged
            && self.fire_stacks < 4
            && self.telegraph != Telegraph::Stop
            && self.speed_hex > 0
            && self.rudder_jam_turns == 0
            && self.collision_stun_pulses == 0
            && self.pulses_since_turn >= self.effective_turn_interval()
    }

    pub fn is_crippled(&self) -> bool {
        self.alive
            && !self.disengaged
            && ((self.structure / self.max_structure.max(1.0)) < 0.35
                || (self.buoyancy / self.max_buoyancy.max(1.0)) < 0.30
                || self.effective_max_speed() == 0)
    }

    pub fn has_searchlight(&self) -> bool {
        !self.is_merchant && self.design.hull.ship_class != ShipClass::CV
    }

    pub fn searchlight_range_hex(&self) -> u32 {
        if self.design.has_enhanced_illum { 9 } else { 7 }
    }

    pub fn star_shell_range_hex(&self) -> u32 {
        if self.design.has_enhanced_illum { 14 } else { 12 }
    }

    pub fn star_shell_radius(&self) -> u32 {
        if self.design.has_enhanced_illum { 3 } else { 2 }
    }

    pub fn searchlight_damaged(&self) -> bool {
        self.zone_hp[HullZone::Superstructure.index()] <= 25.0
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ShipOrder {
    pub ship_id: u32,
    #[serde(default)]
    pub telegraph: Option<Telegraph>,
    #[serde(default = "default_turn_none")]
    pub turn: TurnCmd,
    #[serde(default)]
    pub primary_target: Option<u32>,
    /// Explicitly clear `primary_target` (since `Option::None` is indistinguishable from omitted in JSON).
    #[serde(default)]
    pub clear_primary_target: bool,
    /// Explicitly hold fire / clear `primary_target` during Planning (Ch. 05 L14).
    #[serde(default)]
    pub cease_fire: bool,
    #[serde(default)]
    pub shell_pref: Option<ShellPreference>,
    #[serde(default)]
    pub secondary_stance: Option<SecondaryStance>,
    #[serde(default)]
    pub secondary_priority_target: Option<u32>,
    /// Explicitly clear `secondary_priority_target` (reverts `PriorityTarget` stance to `Auto` if stance omitted).
    #[serde(default)]
    pub clear_secondary_priority_target: bool,
    #[serde(default)]
    pub launch_torpedo: Option<(Facing, TorpedoSpreadMode, u8)>, // legacy single-salvo fallback
    #[serde(default)]
    pub launch_torpedoes: Vec<TorpedoLaunchOrder>,
    #[serde(default)]
    pub emit_smoke: Option<bool>,
    #[serde(default)]
    pub dc_priority: Option<DcPriority>,
    #[serde(default)]
    pub launch_air: Option<AirMission>,
    #[serde(default)]
    pub launch_air_missions: Vec<AirMission>,
    /// Optional night star-shell illumination target hex (Ch. 03 L73).
    #[serde(default)]
    pub fire_star_shell: Option<Hex>,
    #[serde(default)]
    pub searchlight_on: Option<bool>,
    #[serde(default)]
    pub searchlight_dir: Option<Dir12>,
}

fn default_turn_none() -> TurnCmd {
    TurnCmd::None
}

impl ShipOrder {
    pub fn hold(ship_id: u32) -> Self {
        Self {
            ship_id,
            telegraph: None,
            turn: TurnCmd::None,
            primary_target: None,
            clear_primary_target: false,
            cease_fire: false,
            shell_pref: None,
            secondary_stance: None,
            secondary_priority_target: None,
            clear_secondary_priority_target: false,
            launch_torpedo: None,
            launch_torpedoes: Vec::new(),
            emit_smoke: None,
            dc_priority: None,
            launch_air: None,
            launch_air_missions: Vec::new(),
            fire_star_shell: None,
            searchlight_on: None,
            searchlight_dir: None,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum CoordinatedAction {
    TorpedoWall {
        ship_ids: Vec<u32>,
        #[serde(default)]
        target_ship_id: Option<u32>,
        #[serde(default)]
        target_hex: Option<Hex>,
        pulse: u8,
        #[serde(default)]
        speed_setting: TorpedoSpeedSetting,
    },
    ConcentratedFire {
        ship_ids: Vec<u32>,
        target_ship_id: u32,
    },
    EmergencyDcPush {
        ship_id: u32,
    },
}

impl CoordinatedAction {
    pub const fn cp_cost(&self) -> u32 {
        match self {
            CoordinatedAction::EmergencyDcPush { .. } => 1,
            CoordinatedAction::ConcentratedFire { .. } => 2,
            CoordinatedAction::TorpedoWall { .. } => 2,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct TurnOrders {
    #[serde(default)]
    pub ship_orders: Vec<ShipOrder>,
    #[serde(default)]
    pub coordinated_actions: Vec<CoordinatedAction>,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum EmergencyAction {
    Turn(TurnCmd),
    ChangeTelegraph(Telegraph),
    ShiftFire(Option<u32>),
    EmergencyTorpedo {
        dir: Dir12,
        mode: TorpedoSpreadMode,
        #[serde(default)]
        speed_setting: TorpedoSpeedSetting,
    },
    ExtinguishSearchlight,
    SweepSearchlight {
        dir: Dir12,
    },
}

impl EmergencyAction {
    pub const fn cp_cost(self) -> u32 {
        match self {
            EmergencyAction::EmergencyTorpedo { .. } => 2,
            EmergencyAction::ExtinguishSearchlight => 0,
            _ => 1,
        }
    }
}

#[derive(Copy, Clone, Debug, Serialize, Deserialize)]
pub struct EmergencyOrder {
    pub ship_id: u32,
    pub action: EmergencyAction,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum InterruptTrigger {
    NewEnemySpotted { enemy_ship_id: u32, class: ShipClass },
    TorpedoWakeSpotted { spread_id: u32 },
    AmbushedByUnseen { victim_ship_id: u32 },
    CriticalModuleHit { ship_id: u32, crit: CritKind },
    FireDangerWarning { ship_id: u32, fire_stacks: u8 },
}

impl ToJson for InterruptTrigger {
    fn to_json(&self) -> String {
        match self {
            InterruptTrigger::NewEnemySpotted {
                enemy_ship_id,
                class,
            } => format!(
                "{{\"kind\":\"new_enemy_spotted\",\"enemy_ship_id\":{enemy_ship_id},\"class\":{}}}",
                json_escape(class.as_str())
            ),
            InterruptTrigger::TorpedoWakeSpotted { spread_id } => format!(
                "{{\"kind\":\"torpedo_wake_spotted\",\"spread_id\":{spread_id}}}"
            ),
            InterruptTrigger::AmbushedByUnseen { victim_ship_id } => format!(
                "{{\"kind\":\"ambushed_by_unseen\",\"victim_ship_id\":{victim_ship_id}}}"
            ),
            InterruptTrigger::CriticalModuleHit { ship_id, crit } => format!(
                "{{\"kind\":\"critical_module_hit\",\"ship_id\":{ship_id},\"crit\":{}}}",
                json_escape(crit.as_str())
            ),
            InterruptTrigger::FireDangerWarning {
                ship_id,
                fire_stacks,
            } => format!(
                "{{\"kind\":\"fire_danger_warning\",\"ship_id\":{ship_id},\"fire_stacks\":{fire_stacks}}}"
            ),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Phase {
    Planning,
    Resolving { pulse: u8 },
    InterruptPause {
        pulse: u8,
        pending_sides: [bool; 2],
    },
    EndOfTurn,
    Finished {
        winner: Option<usize>,
        reason: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum LogEventPayload {
    StarShell {
        ship_id: u32,
        radius: u32,
    },
    SearchlightToggled {
        ship_id: u32,
        on: bool,
        #[serde(default)]
        dir: Option<Dir12>,
    },
    EmergencyOrder {
        side: usize,
        ship_id: u32,
        action: EmergencyAction,
        cp_cost: u32,
    },
    FormationDetached {
        ship_id: u32,
    },
    ConvoyEscaped {
        ship_id: u32,
        ship_name: String,
        vp: u32,
    },
    BreakthroughEscaped {
        ship_id: u32,
        ship_name: String,
    },
    Disengaged {
        ship_id: u32,
        ship_name: String,
    },
    Collision {
        ship_a_id: u32,
        ship_b_id: u32,
    },
    TorpedoLaunch {
        ship_id: u32,
        spread_id: u32,
        #[serde(default)]
        count: u8,
        #[serde(default)]
        speed_setting: TorpedoSpeedSetting,
    },
    AerialTorpedoDrop {
        flight_id: u32,
        spread_id: u32,
        #[serde(default)]
        count: u8,
    },
    TorpedoHit {
        spread_id: u32,
        target_ship_id: u32,
        hits: u8,
        #[serde(default)]
        friendly_fire: bool,
    },
    TorpedoDud {
        spread_id: u32,
        target_ship_id: u32,
        #[serde(default)]
        friendly_fire: bool,
    },
    GunSalvo {
        attacker_id: u32,
        target_id: u32,
        #[serde(default)]
        attacker_pos: Option<Hex>,
        target_pos: Hex,
        shots: u8,
        hits: u8,
        #[serde(default)]
        is_secondary: bool,
        #[serde(default)]
        caliber_mm: u32,
        #[serde(default)]
        shell_type: Option<ShellType>,
        #[serde(default)]
        citadels: u8,
        #[serde(default)]
        bounces: u8,
        #[serde(default)]
        overpens: u8,
    },
    TurretDamaged {
        ship_id: u32,
        turret_label: String,
        destroyed: bool,
    },
    SecondaryDamaged {
        ship_id: u32,
        side: TorpedoSide,
        destroyed: bool,
    },
    AirShotDownByAa {
        flight_id: u32,
        target_ship_id: u32,
        #[serde(default)]
        is_floatplane: bool,
    },
    AirRepelledByAa {
        flight_id: u32,
        target_ship_id: u32,
        #[serde(default)]
        is_floatplane: bool,
    },
    AirDamagedByAa {
        flight_id: u32,
        target_ship_id: u32,
        #[serde(default)]
        is_floatplane: bool,
    },
    FlightLaunched {
        ship_id: u32,
        flight_id: u32,
        is_floatplane: bool,
        mission_kind: String,
    },
    FlightRecovered {
        ship_id: u32,
        flight_id: u32,
        is_floatplane: bool,
    },
    FlightLost {
        #[serde(default)]
        ship_id: Option<u32>,
        flight_id: u32,
        is_floatplane: bool,
        reason: String,
    },
    FlightLaunchAborted {
        ship_id: u32,
        reason: String,
    },
    FighterShotDownFlight {
        fighter_id: u32,
        target_flight_id: u32,
    },
    FighterDroveOffFlight {
        fighter_id: u32,
        target_flight_id: u32,
    },
    MagazineDetonation {
        ship_id: u32,
        ship_name: String,
        attacker_id: Option<u32>,
        from_fire: bool,
    },
    ShipSunk {
        ship_id: u32,
        #[serde(default)]
        ship_class: Option<ShipClass>,
        #[serde(default)]
        cause: String,
    },
    CpChanged {
        side: usize,
        delta: i32,
        cp_after: u32,
        cp_cap: u32,
        reason: CpChangeReason,
    },
    CoordinatedActionExecuted {
        side: usize,
        action_kind: String,
        ship_ids: Vec<u32>,
        #[serde(default)]
        target_ship_id: Option<u32>,
        #[serde(default)]
        target_hex: Option<Hex>,
    },
    TorpedoWallShipCanceled {
        ship_id: u32,
    },
    Grounding {
        ship_id: u32,
        terrain: TerrainKind,
        damage: u32,
    },
    WeatherShift {
        weather: WeatherKind,
        time_of_day: TimeOfDay,
        wind_dir: u8,
        wind_strength: u8,
    },
    CampaignComms {
        speaker_key: String,
        text_key: String,
    },
    ReinforcementArrived {
        side: u8,
        ship_name: String,
        hull_id: String,
    },
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CpChangeReason {
    FlagshipTurnRegen,
    FlagshipRadioRegen,
    BackupRadioRegen,
    IntelSpotting,
    MainStraddle,
    EnemySunk,
    EnemyFlagshipSunk,
    CoordinatedAction,
    EmergencyOrder,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct CpStatusSummary {
    pub cp_cap: u32,
    pub regen_preview: u32,
    pub flagship_alive: bool,
    pub flagship_bridge_damaged: bool,
    pub flagship_has_radio: bool,
    pub backup_radio_active: bool,
    pub intel_cp_earned_turn: u32,
    pub intel_cp_cap_turn: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PulseEvent {
    pub turn: u32,
    pub pulse: u8,
    pub kind: String,
    pub message: String,
    pub ship_id: Option<u32>,
    pub target_id: Option<u32>,
    pub detail: String,
    /// `None` = public to both sides; `Some(side)` = visible only to `side` (PvP fog isolation).
    pub visible_to_side: Option<usize>,
    #[serde(default)]
    pub payload: Option<LogEventPayload>,
}

impl ToJson for PulseEvent {
    fn to_json(&self) -> String {
        format!(
            "{{\"turn\":{},\"pulse\":{},\"kind\":{},\"message\":{},\"ship_id\":{},\"target_id\":{},\"detail\":{}}}",
            self.turn,
            self.pulse,
            json_escape(&self.kind),
            json_escape(&self.message),
            self.ship_id.map(|v| v.to_string()).unwrap_or_else(|| "null".into()),
            self.target_id.map(|v| v.to_string()).unwrap_or_else(|| "null".into()),
            json_escape(&self.detail),
        )
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct SideState {
    pub cp: u32,
    pub vp: u32,
    pub orders_submitted: bool,
    pub pending_orders: TurnOrders,
    pub pending_interrupt_orders: Vec<EmergencyOrder>,
    pub spotted_ships_ever: BTreeMap<u32, bool>,
    pub cued_ships_ever: BTreeMap<u32, bool>,
    pub spotted_torpedoes_ever: BTreeMap<u32, bool>,
    pub air_spot_bonus_used_turn: bool,
    pub air_spot_cooldown: BTreeMap<u32, u32>, // enemy_id -> last turn awarded
    pub straddle_cp_used_turn: bool,
    pub cue_cp_used_turn: bool,
    #[serde(default)]
    pub intel_cp_earned_turn: u32,
    #[serde(default)]
    pub objective_vp: u32,
    #[serde(default)]
    pub convoy_vp: u32,
    #[serde(default)]
    pub breakthrough_vp: u32,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct BattleStats {
    pub shots_fired: u64,
    pub hits: u64,
    pub citadels: u64,
    pub magazine_detonations: u64,
    pub torpedoes_launched: u64,
    pub torpedo_hits: u64,
    pub collisions: u64,
    pub interrupts_triggered: u64,
    pub ships_sunk: [u32; 2],
    pub ships_disengaged: [u32; 2],
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct StarShellZone {
    pub id: u32,
    pub owner_side: usize,
    pub center: Hex,
    pub radius: u32,
    pub turns_left: u8,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SearchlightBeamView {
    pub ship_id: u32,
    pub owner_side: usize,
    pub origin: Hex,
    pub dir: Dir12,
    pub range_hex: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BattleState {
    pub scenario_id: String,
    pub scenario_mode: ScenarioMode,
    #[serde(default)]
    pub map_id: String,
    #[serde(default)]
    pub time_schedule_id: String,
    pub map_width: i32,
    pub map_height: i32,
    pub turn_limit: u32,
    pub turn: u32,
    pub phase: Phase,
    /// Tracks whether an active `InterruptPause` occurred after gunnery resolution on the pulse.
    pub interrupt_post_gunnery: bool,
    pub weather: WeatherKind,
    #[serde(default)]
    pub time_of_day: TimeOfDay,
    pub wind_dir: Facing,
    pub wind_strength: u8,
    #[serde(default)]
    pub terrain: TerrainMap,
    #[serde(default)]
    pub weather_timeline: Vec<TurnWeatherPlan>,
    pub objective_hex: Hex,
    pub objective_hexes: Vec<Hex>,
    pub objective_vp_per_turn: u32,
    pub breakthrough_initial_tonnage: u64,
    pub breakthrough_escaped_tonnage: u64,
    pub breakthrough_bonus_awarded: bool,
    pub convoy_escaped_count: u32,
    pub convoy_sunk_count: u32,
    pub cue_seed: u64,
    pub mist: MistField,
    #[serde(default)]
    pub star_shell_zones: Vec<StarShellZone>,
    pub sides: [SideState; 2],
    pub ships: Vec<ShipState>,
    pub torpedoes: Vec<TorpedoSpread>,
    pub scheduled_torpedoes: Vec<ScheduledTorpedo>,
    pub flights: Vec<AirFlight>,
    #[serde(default)]
    pub turn_capital_targets: BTreeMap<u32, BTreeSet<u32>>,
    #[serde(default)]
    pub new_spotted_this_turn: [BTreeSet<u32>; 2],
    pub intel: [BTreeMap<u32, DetectionTier>; 2],
    pub last_interrupt_triggers: [Vec<InterruptTrigger>; 2],
    pub next_entity_id: u32,
    pub events: Vec<PulseEvent>,
    pub stats: BattleStats,
    #[serde(default)]
    pub campaign_runtime: Option<crate::campaign::CampaignRuntimeState>,
}

/// Publicly visible view of an enemy ship at Tier 2 (no internal DC/ammo/hidden refits!).
fn default_zone_hp() -> [f64; 6] {
    [100.0; 6]
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SpottedEnemyView {
    pub id: u32,
    pub ship_class: ShipClass,
    #[serde(default)]
    pub hull_id: String,
    pub pos: Hex,
    pub facing: Facing,
    pub approx_speed_hex: u8,
    pub visible_fire: bool,
    #[serde(default)]
    pub fire_zones: [bool; 4],
    #[serde(default)]
    pub zone_appearances: [ZoneAppearance; 6],
    #[serde(default)]
    pub heavy_draft: bool,
    #[serde(default)]
    pub destroyed_turret_labels: Vec<String>,
    #[serde(default)]
    pub visible_attack_target: Option<u32>,
    #[serde(default)]
    pub illuminated: bool,
    #[serde(default)]
    pub searchlight_on: bool,
    #[serde(default)]
    pub searchlight_dir: Option<Dir12>,
    #[serde(default)]
    pub searchlight_range_hex: u32,
}

/// Fuzzy Tier 1 Contact Cue (no exact hex or ship class!).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ContactCueView {
    pub cue_center: Hex,
    pub radius_hex: u32,
}

/// Fog-of-War safe projection of a spotted enemy torpedo (no range/damage/source leaks).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SpottedTorpedoView {
    pub id: u32,
    #[serde(default)]
    pub salvo_id: u32,
    pub pos: Hex,
    pub dir: Dir12,
    #[serde(default)]
    pub step_parity: u8,
    pub mode: TorpedoSpreadMode,
    #[serde(default)]
    pub speed_setting: TorpedoSpeedSetting,
    pub speed_hex_per_turn: u8,
    #[serde(default)]
    pub armed: bool,
    #[serde(default)]
    pub is_aerial: bool,
    #[serde(default)]
    pub is_oxygen: bool,
    pub count: u8,
    #[serde(default)]
    pub trail: Vec<Hex>,
}

/// Fog-of-War safe projection of an enemy aircraft within 6 hexes of a friendly ship or flight.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SpottedEnemyFlightView {
    pub id: u32,
    pub owner_side: usize,
    pub is_floatplane: bool,
    pub kind: AirKind,
    pub pos: Hex,
    pub strength: u8,
    pub max_strength: u8,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct VpSunkEntry {
    pub ship_id: u32,
    pub ship_class: Option<ShipClass>,
    #[serde(default)]
    pub hull_id: Option<String>,
    #[serde(default)]
    pub ship_name: Option<String>,
    pub points: u32,
    #[serde(default)]
    pub is_merchant: bool,
    #[serde(default)]
    pub bonus_flagship_or_cv: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct VpCrippledEntry {
    pub ship_id: u32,
    pub ship_class: ShipClass,
    #[serde(default)]
    pub hull_id: String,
    #[serde(default)]
    pub ship_name: Option<String>,
    pub points: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct VpBreakdownSideView {
    pub total_vp: u32,
    pub objective_vp: u32,
    pub sunk_vp: u32,
    pub convoy_vp: u32,
    pub breakthrough_vp: u32,
    pub crippled_vp: u32,
    #[serde(default)]
    pub sunk_ships: Vec<VpSunkEntry>,
    #[serde(default)]
    pub crippled_ships: Vec<VpCrippledEntry>,
    #[serde(default)]
    pub has_fog_caveat: bool,
}

/// Strictly isolated Fog-of-War projection for one side (`engine.view_for(side)`).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PlayerView {
    pub side: usize,
    pub turn: u32,
    pub turn_limit: u32,
    #[serde(default)]
    pub scenario_mode: ScenarioMode,
    #[serde(default)]
    pub map_id: String,
    #[serde(default)]
    pub time_schedule_id: String,
    pub map_width: i32,
    pub map_height: i32,
    pub phase_label: String,
    pub cp: u32,
    #[serde(default)]
    pub cp_cap: u32,
    #[serde(default)]
    pub cp_regen_preview: u32,
    #[serde(default)]
    pub cp_status: CpStatusSummary,
    pub vp: u32,
    pub enemy_vp: u32,
    #[serde(default)]
    pub vp_breakdown: VpBreakdownSideView,
    #[serde(default)]
    pub enemy_vp_breakdown: VpBreakdownSideView,
    pub weather: WeatherKind,
    #[serde(default)]
    pub time_of_day: TimeOfDay,
    pub wind_dir: Facing,
    #[serde(default)]
    pub wind_strength: u8,
    pub objective_hex: Hex,
    pub objective_hexes: Vec<Hex>,
    pub forecast: Vec<(u32, WeatherKind)>,
    pub forecast_trend: Option<String>,
    #[serde(default)]
    pub detailed_forecast: Vec<ForecastTurnView>,
    #[serde(default)]
    pub met_intel: MetIntelSummary,
    #[serde(default)]
    pub incoming_weather_warnings: Vec<IncomingWeatherWarning>,
    #[serde(default)]
    pub terrain_cells: Vec<(Hex, TerrainKind)>,
    #[serde(default)]
    pub squall_cells: Vec<Hex>,
    pub friendly_ships: Vec<ShipState>,
    pub friendly_flights: Vec<AirFlight>,
    #[serde(default)]
    pub spotted_enemy_flights: Vec<SpottedEnemyFlightView>,
    #[serde(default)]
    pub friendly_torpedoes: Vec<TorpedoSpread>,
    pub spotted_enemies: Vec<SpottedEnemyView>,
    pub contact_cues: Vec<ContactCueView>,
    pub spotted_enemy_torpedoes: Vec<(u32, Hex, Dir12)>,
    #[serde(default)]
    pub spotted_torpedo_details: Vec<SpottedTorpedoView>,
    pub smoke_cells: Vec<(Hex, CoverDensity)>,
    #[serde(default)]
    pub star_shell_zones: Vec<StarShellZone>,
    #[serde(default)]
    pub searchlight_beams: Vec<SearchlightBeamView>,
    pub interrupt_pending_for_me: bool,
    #[serde(default)]
    pub interrupt_post_gunnery: bool,
    pub my_interrupt_triggers: Vec<InterruptTrigger>,
    pub events: Vec<PulseEvent>,
    pub finished: Option<(Option<usize>, String)>,
    #[serde(default)]
    pub campaign_objective_key: Option<String>,
    #[serde(default)]
    pub campaign_transmissions: Vec<CampaignRadioTransmission>,
}

/// Unfiltered omniscient view strictly for post-match replay players.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GodView {
    pub scenario_id: String,
    #[serde(default)]
    pub scenario_mode: ScenarioMode,
    #[serde(default)]
    pub map_id: String,
    #[serde(default)]
    pub time_schedule_id: String,
    pub turn: u32,
    pub turn_limit: u32,
    pub map_width: i32,
    pub map_height: i32,
    pub phase: Phase,
    pub weather: WeatherKind,
    #[serde(default)]
    pub time_of_day: TimeOfDay,
    pub wind_dir: Facing,
    #[serde(default)]
    pub wind_strength: u8,
    pub objective_hex: Hex,
    pub objective_hexes: Vec<Hex>,
    #[serde(default)]
    pub terrain_cells: Vec<(Hex, TerrainKind)>,
    #[serde(default)]
    pub squall_cells: Vec<Hex>,
    pub cp: [u32; 2],
    #[serde(default)]
    pub cp_cap: [u32; 2],
    pub vp: [u32; 2],
    #[serde(default)]
    pub vp_breakdowns: [VpBreakdownSideView; 2],
    pub ships: Vec<ShipState>,
    pub torpedoes: Vec<TorpedoSpread>,
    pub flights: Vec<AirFlight>,
    pub smoke_cells: Vec<(Hex, CoverDensity)>,
    #[serde(default)]
    pub star_shell_zones: Vec<StarShellZone>,
    #[serde(default)]
    pub searchlight_beams: Vec<SearchlightBeamView>,
    pub events: Vec<PulseEvent>,
    pub stats: BattleStats,
}

impl ToJson for PlayerView {
    fn to_json(&self) -> String {
        let forecast_json = json_array(
            self.forecast
                .iter()
                .map(|(t, w)| format!("{{\"turn\":{t},\"weather\":{}}}", json_escape(w.as_str()))),
        );
        let trend_json = self
            .forecast_trend
            .as_deref()
            .map(json_escape)
            .unwrap_or_else(|| "null".into());
        let objectives_json = json_array(
            self.objective_hexes
                .iter()
                .map(|h| format!("{{\"q\":{},\"r\":{}}}", h.q, h.r)),
        );
        let enemies_json = json_array(self.spotted_enemies.iter().map(|e| {
            let za = json_array(e.zone_appearances.iter().map(|z| json_escape(z.as_str())));
            let fz = json_array(e.fire_zones.iter().map(|b| if *b { "true" } else { "false" }));
            format!(
                "{{\"id\":{},\"class\":{},\"hull_id\":{},\"q\":{},\"r\":{},\"facing\":{},\"speed\":{},\"fire\":{},\"heavy_draft\":{},\"zones\":{za},\"fire_zones\":{fz}}}",
                e.id,
                json_escape(e.ship_class.as_str()),
                json_escape(&e.hull_id),
                e.pos.q,
                e.pos.r,
                e.facing.index(),
                e.approx_speed_hex,
                e.visible_fire,
                e.heavy_draft
            )
        }));
        let cues_json = json_array(self.contact_cues.iter().map(|c| {
            format!(
                "{{\"q\":{},\"r\":{},\"radius\":{}}}",
                c.cue_center.q, c.cue_center.r, c.radius_hex
            )
        }));
        let torps_json = json_array(self.spotted_enemy_torpedoes.iter().map(|(id, h, d)| {
            format!(
                "{{\"id\":{id},\"q\":{},\"r\":{},\"dir\":{}}}",
                h.q,
                h.r,
                d.index()
            )
        }));
        let triggers_json = json_array(self.my_interrupt_triggers.iter().map(ToJson::to_json));
        let flights_json = json_array(self.friendly_flights.iter().map(|f| {
            format!(
                "{{\"id\":{},\"q\":{},\"r\":{},\"strength\":{},\"endurance\":{}}}",
                f.id, f.pos.q, f.pos.r, f.strength, f.endurance_turns
            )
        }));
        let friendlies_json = json_array(self.friendly_ships.iter().map(|s| {
            let fz = json_array(s.fire_zones.iter().map(|b| if *b { "true" } else { "false" }));
            format!(
                "{{\"id\":{},\"name\":{},\"class\":{},\"q\":{},\"r\":{},\"facing\":{},\"speed\":{},\"structure\":{},\"buoyancy\":{},\"sealed_loss\":{},\"flooding\":{},\"fire_stacks\":{},\"fire_zones\":{fz},\"alive\":{},\"disengaged\":{}}}",
                s.id,
                json_escape(&s.design.name),
                json_escape(s.design.hull.ship_class.as_str()),
                s.pos.q,
                s.pos.r,
                s.facing.index(),
                s.speed_hex,
                json_f64(s.structure),
                json_f64(s.buoyancy),
                json_f64(s.sealed_buoyancy_loss),
                s.flooding_severity,
                s.fire_stacks,
                s.alive,
                s.disengaged
            )
        }));
        format!(
            "{{\"side\":{},\"turn\":{},\"phase\":{},\"cp\":{},\"cp_cap\":{},\"cp_regen_preview\":{},\"vp\":{},\"weather\":{},\"wind_dir\":{},\"objectives\":{},\"forecast\":{},\"forecast_trend\":{},\"friendlies\":{},\"friendly_flights\":{},\"spotted_enemies\":{},\"contact_cues\":{},\"spotted_enemy_torpedoes\":{},\"interrupt_pending\":{},\"interrupt_triggers\":{}}}",
            self.side,
            self.turn,
            json_escape(&self.phase_label),
            self.cp,
            self.cp_cap,
            self.cp_regen_preview,
            self.vp,
            json_escape(self.weather.as_str()),
            self.wind_dir.index(),
            objectives_json,
            forecast_json,
            trend_json,
            friendlies_json,
            flights_json,
            enemies_json,
            cues_json,
            torps_json,
            self.interrupt_pending_for_me,
            triggers_json
        )
    }
}
