//! Authoritative simulation state, orders, interrupt triggers, structured event log,
//! and strictly isolated PvP Fog-of-War projection (`PlayerView`).

use std::collections::BTreeMap;

use crate::aviation::{AirFlight, AirMission};
use crate::combat::{CritKind, DcPriority, ShellPreference};
use crate::data::{ShipClass, WeatherKind};
use crate::hex::{Facing, Hex};
use crate::json::{json_array, json_escape, json_f64, ToJson};
use crate::refit::ValidatedShipDesign;
use crate::spotting::DetectionTier;
use crate::torpedo::{TorpedoSpread, TorpedoSpreadMode};
use crate::weather::MistField;

pub const CP_INITIAL: u32 = 3;
pub const CP_PER_TURN: u32 = 2;
pub const CP_CAP: u32 = 5;

#[derive(Copy, Clone, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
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
        Telegraph::from_u8((cur + delta) as u8)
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

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum TurnCmd {
    None,
    Left,
    Right,
}

#[derive(Clone, Debug)]
pub struct ShipState {
    pub id: u32,
    pub side: usize,
    pub design: ValidatedShipDesign,
    pub pos: Hex,
    pub facing: Facing,
    pub telegraph: Telegraph,
    pub speed_hex: u8,
    pub last_positions: Vec<Hex>,

    // Survival tracks
    pub structure: f64,
    pub max_structure: f64,
    pub buoyancy: f64,
    pub max_buoyancy: f64,
    pub fire_stacks: u8, // 0..=4; 4 = Severe Fire full-ship shutdown
    pub alive: bool,
    pub disengaged: bool,
    pub magazine_detonated: bool,

    // Modules & damage timers
    pub fore_turrets_ok: u32,
    pub aft_turrets_ok: u32,
    pub rudder_jam_turns: u8,
    pub rudder_damaged_turns: u8,
    pub boiler_damage_turns: u8,
    pub fc_damage_turns: u8,

    // Turn interval & rudder lag state (in sub-pulses)
    pub pulses_since_turn: u8,
    pub pending_turn: Option<(TurnCmd, u8)>, // (dir, pulses_remaining)
    pub turning_cooldown_pulses: u8,

    // Gunnery & C2 state
    pub primary_target: Option<u32>,
    pub straddle_target: Option<u32>,
    pub straddle_bonus: f64,
    pub shell_pref: ShellPreference,
    pub fired_recently: bool,
    pub follow_leader_id: Option<u32>,

    // Consumables & aviation
    pub torpedo_salvos_left: u8,
    pub torpedo_reload_progress: u8,
    pub smoke_charges_left: u8,
    pub smoke_active: bool,
    pub floatplanes_left: u8,
    pub recon_flights_left: u8,
    pub torpedo_flights_left: u8,
    pub fighter_flights_left: u8,

    // Damage control
    pub dc_priority: DcPriority,
    pub dc_boost_this_turn: bool,
    pub concentrated_fire_this_turn: bool,
    pub emergency_used_pulse: Option<u8>,
}

impl ShipState {
    pub fn new(id: u32, side: usize, design: ValidatedShipDesign, pos: Hex, facing: Facing) -> Self {
        let max_structure = design.hull.structure;
        let max_buoyancy = design.hull.buoyancy;
        let fore_turrets_ok = design.hull.fore_turrets;
        let aft_turrets_ok = design.hull.aft_turrets;
        let torpedo_salvos_left = design.hull.torpedo_salvos;
        let smoke_charges_left = design.smoke_charges;
        let floatplanes_left = design.floatplanes;
        let recon_flights_left = design.hull.carrier_recon_flights;
        let torpedo_flights_left = design.hull.carrier_torpedo_flights;
        let fighter_flights_left = design.hull.carrier_fighter_flights;

        Self {
            id,
            side,
            design,
            pos,
            facing,
            telegraph: Telegraph::Half,
            speed_hex: 2,
            last_positions: vec![pos],
            structure: max_structure,
            max_structure,
            buoyancy: max_buoyancy,
            max_buoyancy,
            fire_stacks: 0,
            alive: true,
            disengaged: false,
            magazine_detonated: false,
            fore_turrets_ok,
            aft_turrets_ok,
            rudder_jam_turns: 0,
            rudder_damaged_turns: 0,
            boiler_damage_turns: 0,
            fc_damage_turns: 0,
            pulses_since_turn: 6, // Ready to turn on battle start
            pending_turn: None,
            turning_cooldown_pulses: 0,
            primary_target: None,
            straddle_target: None,
            straddle_bonus: 0.0,
            shell_pref: ShellPreference::Auto,
            fired_recently: false,
            follow_leader_id: None,
            torpedo_salvos_left,
            torpedo_reload_progress: 0,
            smoke_charges_left,
            smoke_active: false,
            floatplanes_left,
            recon_flights_left,
            torpedo_flights_left,
            fighter_flights_left,
            dc_priority: DcPriority::Balanced,
            dc_boost_this_turn: false,
            concentrated_fire_this_turn: false,
            emergency_used_pulse: None,
        }
    }

    pub fn effective_max_speed(&self) -> u8 {
        let mut max_s = self.design.max_speed_hex;
        let buoy_ratio = self.buoyancy / self.max_buoyancy.max(1.0);
        if buoy_ratio < 0.60 {
            max_s = max_s.saturating_sub(1);
        }
        if buoy_ratio < 0.30 {
            max_s = max_s.saturating_sub(1);
        }
        if self.boiler_damage_turns > 0 {
            max_s = max_s.saturating_sub(1);
        }
        if self.fire_stacks >= 4 {
            return 0;
        }
        max_s.max(1)
    }

    pub fn effective_turn_interval(&self) -> u8 {
        let mut interval = self.design.hull.turn_interval_pulses;
        let sev_pen = self.design.hull.ship_class.severe_turn_penalty_pulses();
        let buoy_ratio = self.buoyancy / self.max_buoyancy.max(1.0);
        if buoy_ratio < 0.30 || self.telegraph == Telegraph::Flank {
            interval = interval.saturating_add(sev_pen);
        }
        if self.rudder_damaged_turns > 0 && self.design.hull.ship_class.is_capital_or_cv() {
            interval = interval.saturating_add(sev_pen);
        }
        interval
    }

    pub fn can_turn_now(&self) -> bool {
        self.alive
            && !self.disengaged
            && self.fire_stacks < 4
            && self.rudder_jam_turns == 0
            && self.pending_turn.is_none()
            && self.pulses_since_turn >= self.effective_turn_interval()
    }

    pub fn is_crippled(&self) -> bool {
        self.alive
            && !self.disengaged
            && ((self.structure / self.max_structure.max(1.0)) < 0.35
                || self.effective_max_speed() == 0)
    }
}

#[derive(Clone, Debug)]
pub struct ShipOrder {
    pub ship_id: u32,
    pub telegraph: Option<Telegraph>,
    pub turn: TurnCmd,
    pub primary_target: Option<u32>,
    pub shell_pref: Option<ShellPreference>,
    pub launch_torpedo: Option<(Facing, TorpedoSpreadMode, u8)>, // (dir, mode, pulse 1..=6)
    pub emit_smoke: Option<bool>,
    pub follow_leader_id: Option<Option<u32>>,
    pub dc_priority: Option<DcPriority>,
    pub launch_air: Option<AirMission>,
}

impl ShipOrder {
    pub fn hold(ship_id: u32) -> Self {
        Self {
            ship_id,
            telegraph: None,
            turn: TurnCmd::None,
            primary_target: None,
            shell_pref: None,
            launch_torpedo: None,
            emit_smoke: None,
            follow_leader_id: None,
            dc_priority: None,
            launch_air: None,
        }
    }
}

#[derive(Clone, Debug)]
pub enum CoordinatedAction {
    TorpedoWall {
        ship_ids: Vec<u32>,
        target_ship_id: u32,
        pulse: u8,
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
        2
    }
}

#[derive(Clone, Debug, Default)]
pub struct TurnOrders {
    pub ship_orders: Vec<ShipOrder>,
    pub coordinated_actions: Vec<CoordinatedAction>,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum EmergencyAction {
    Turn(TurnCmd),
    ChangeTelegraph(Telegraph),
    PopSmoke,
    ShiftFire(Option<u32>),
    EmergencyTorpedo { dir: Facing, mode: TorpedoSpreadMode },
}

impl EmergencyAction {
    pub const fn cp_cost(self) -> u32 {
        match self {
            EmergencyAction::EmergencyTorpedo { .. } => 2,
            _ => 1,
        }
    }
}

#[derive(Copy, Clone, Debug)]
pub struct EmergencyOrder {
    pub ship_id: u32,
    pub action: EmergencyAction,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum InterruptTrigger {
    NewEnemySpotted { enemy_ship_id: u32, class: ShipClass },
    TorpedoWakeSpotted { spread_id: u32 },
    AmbushedByUnseen { victim_ship_id: u32 },
    CriticalModuleHit { ship_id: u32, crit: CritKind },
}

#[derive(Clone, Debug, PartialEq, Eq)]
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

#[derive(Clone, Debug)]
pub struct PulseEvent {
    pub turn: u32,
    pub pulse: u8,
    pub kind: String,
    pub message: String,
    pub ship_id: Option<u32>,
    pub target_id: Option<u32>,
    pub detail: String,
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

#[derive(Clone, Debug, Default)]
pub struct SideState {
    pub cp: u32,
    pub vp: u32,
    pub orders_submitted: bool,
    pub pending_orders: TurnOrders,
    pub pending_interrupt_orders: Vec<EmergencyOrder>,
    pub spotted_ships_ever: BTreeMap<u32, bool>,
    pub spotted_torpedoes_ever: BTreeMap<u32, bool>,
    pub air_spot_bonus_used_turn: bool,
    pub air_spot_cooldown: BTreeMap<u32, u32>, // enemy_id -> last turn awarded
    pub straddle_cp_used_turn: bool,
    pub cue_cp_used_turn: bool,
}

#[derive(Clone, Debug)]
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

impl Default for BattleStats {
    fn default() -> Self {
        Self {
            shots_fired: 0,
            hits: 0,
            citadels: 0,
            magazine_detonations: 0,
            torpedoes_launched: 0,
            torpedo_hits: 0,
            collisions: 0,
            interrupts_triggered: 0,
            ships_sunk: [0, 0],
            ships_disengaged: [0, 0],
        }
    }
}

#[derive(Clone, Debug)]
pub struct BattleState {
    pub scenario_id: String,
    pub map_width: i32,
    pub map_height: i32,
    pub turn_limit: u32,
    pub turn: u32,
    pub phase: Phase,
    pub weather: WeatherKind,
    pub wind_dir: Facing,
    pub wind_strength: u8,
    pub objective_hex: Hex,
    pub objective_vp_per_turn: u32,
    pub mist: MistField,
    pub sides: [SideState; 2],
    pub ships: Vec<ShipState>,
    pub torpedoes: Vec<TorpedoSpread>,
    pub flights: Vec<AirFlight>,
    pub intel: [BTreeMap<u32, DetectionTier>; 2],
    pub last_interrupt_triggers: [Vec<InterruptTrigger>; 2],
    pub next_entity_id: u32,
    pub events: Vec<PulseEvent>,
    pub stats: BattleStats,
}

/// Publicly visible view of an enemy ship at Tier 2 (no internal DC/ammo/hidden refits!).
#[derive(Clone, Debug)]
pub struct SpottedEnemyView {
    pub id: u32,
    pub ship_class: ShipClass,
    pub pos: Hex,
    pub facing: Facing,
    pub approx_speed_hex: u8,
    pub visible_fire: bool,
}

/// Fuzzy Tier 1 Contact Cue (no exact hex or ship class!).
#[derive(Clone, Debug)]
pub struct ContactCueView {
    pub cue_center: Hex,
    pub radius_hex: u32,
}

/// Strictly isolated Fog-of-War projection for one side (`engine.view_for(side)`).
#[derive(Clone, Debug)]
pub struct PlayerView {
    pub side: usize,
    pub turn: u32,
    pub phase_label: String,
    pub cp: u32,
    pub vp: u32,
    pub weather: WeatherKind,
    pub wind_dir: Facing,
    pub forecast: Vec<(u32, WeatherKind)>,
    pub friendly_ships: Vec<ShipState>,
    pub spotted_enemies: Vec<SpottedEnemyView>,
    pub contact_cues: Vec<ContactCueView>,
    pub spotted_enemy_torpedoes: Vec<(u32, Hex, Facing)>,
    pub interrupt_pending_for_me: bool,
    pub my_interrupt_triggers: Vec<InterruptTrigger>,
}

impl ToJson for PlayerView {
    fn to_json(&self) -> String {
        let forecast_json = json_array(
            self.forecast
                .iter()
                .map(|(t, w)| format!("{{\"turn\":{t},\"weather\":{}}}", json_escape(w.as_str()))),
        );
        let enemies_json = json_array(self.spotted_enemies.iter().map(|e| {
            format!(
                "{{\"id\":{},\"class\":{},\"q\":{},\"r\":{},\"facing\":{},\"speed\":{},\"fire\":{}}}",
                e.id,
                json_escape(e.ship_class.as_str()),
                e.pos.q,
                e.pos.r,
                e.facing.index(),
                e.approx_speed_hex,
                e.visible_fire
            )
        }));
        let cues_json = json_array(self.contact_cues.iter().map(|c| {
            format!(
                "{{\"q\":{},\"r\":{},\"radius\":{}}}",
                c.cue_center.q, c.cue_center.r, c.radius_hex
            )
        }));
        let friendlies_json = json_array(self.friendly_ships.iter().map(|s| {
            format!(
                "{{\"id\":{},\"name\":{},\"class\":{},\"q\":{},\"r\":{},\"facing\":{},\"speed\":{},\"structure\":{},\"buoyancy\":{},\"fire_stacks\":{},\"alive\":{},\"disengaged\":{}}}",
                s.id,
                json_escape(&s.design.name),
                json_escape(s.design.hull.ship_class.as_str()),
                s.pos.q,
                s.pos.r,
                s.facing.index(),
                s.speed_hex,
                json_f64(s.structure),
                json_f64(s.buoyancy),
                s.fire_stacks,
                s.alive,
                s.disengaged
            )
        }));
        format!(
            "{{\"side\":{},\"turn\":{},\"phase\":{},\"cp\":{},\"vp\":{},\"weather\":{},\"wind_dir\":{},\"forecast\":{},\"friendlies\":{},\"spotted_enemies\":{},\"contact_cues\":{},\"interrupt_pending\":{}}}",
            self.side,
            self.turn,
            json_escape(&self.phase_label),
            self.cp,
            self.vp,
            json_escape(self.weather.as_str()),
            self.wind_dir.index(),
            forecast_json,
            friendlies_json,
            enemies_json,
            cues_json,
            self.interrupt_pending_for_me
        )
    }
}
