//! Non-blocking deterministic 6-sub-pulse WEGO state machine with batched PvP interrupts,
//! rudder lag, sub-pulse turn intervals, two-tier spotting, high-variance combat, and auto DC.

use std::collections::BTreeMap;

use crate::aviation::{AirFlight, AirKind, AirMission};
use crate::combat::{
    is_severe_fire_shutdown, resolve_shell, secondary_fire_detonation_chance, CritKind,
    DcPriority, ShotContext,
};
use crate::data::{DataRegistry, ShipClass};
use crate::hex::{Facing, FiringArc, Hex};
use crate::model::*;
use crate::refit::{validate_fleet, RefitError, ShipBlueprintConfig};
use crate::rng::DeterministicRng;
use crate::spotting::{detect_from_aircraft, detect_from_ship, DetectionTier, SpotTargetInfo};
use crate::torpedo::{movement_pulses, TorpedoSpread, TorpedoSpreadMode};
use crate::weather::{forecast_for_side, weather_at_turn, weather_modifiers, MistField};

pub struct BattleEngine {
    pub reg: DataRegistry,
    pub rng: DeterministicRng,
    pub state: BattleState,
}

impl BattleEngine {
    pub fn new(
        reg: DataRegistry,
        scenario_id: &str,
        fleet_blue: &[ShipBlueprintConfig],
        fleet_red: &[ShipBlueprintConfig],
        seed: u64,
    ) -> Result<Self, String> {
        let scenario = reg.scenario(scenario_id)?.clone();
        let blue_designs = validate_fleet(&reg, fleet_blue, scenario.tp_budget)
            .map_err(|e: RefitError| format!("Blue fleet invalid: {e}"))?;
        let red_designs = validate_fleet(&reg, fleet_red, scenario.tp_budget)
            .map_err(|e: RefitError| format!("Red fleet invalid: {e}"))?;

        let mut ships = Vec::new();
        let mut next_id = 1u32;

        // Deploy Blue on the West edge facing SE/NE toward center, Red on the East edge facing NW
        let mid_row = scenario.map_height / 2;
        for (idx, d) in blue_designs.into_iter().enumerate() {
            let offset_row = mid_row + (idx as i32 - 2) * 2;
            let col = 10 + (idx as i32 % 2) * 2;
            let pos = Hex::from_offset(col, offset_row.clamp(2, scenario.map_height - 3));
            let ship = ShipState::new(next_id, 0, d, pos, Facing::new(2));
            ships.push(ship);
            next_id += 1;
        }
        for (idx, d) in red_designs.into_iter().enumerate() {
            let offset_row = mid_row + (idx as i32 - 2) * 2;
            let col = scenario.map_width - 11 - (idx as i32 % 2) * 2;
            let pos = Hex::from_offset(col, offset_row.clamp(2, scenario.map_height - 3));
            let ship = ShipState::new(next_id, 1, d, pos, Facing::new(5));
            ships.push(ship);
            next_id += 1;
        }

        let initial_weather = weather_at_turn(&scenario.weather_schedule, 1);
        let obj_hex = Hex::from_offset(scenario.map_width / 2, scenario.map_height / 2);

        let mut sides = [SideState::default(), SideState::default()];
        sides[0].cp = CP_INITIAL;
        sides[1].cp = CP_INITIAL;

        // Seed 2 small drifting mist banks near the center of the battlefield
        let mut mist = MistField::default();
        mist.add_smoke(Hex::from_offset(scenario.map_width / 2 - 2, mid_row - 3), 25, true);
        mist.add_smoke(Hex::from_offset(scenario.map_width / 2 + 2, mid_row + 3), 25, true);

        let state = BattleState {
            scenario_id: scenario.id.clone(),
            map_width: scenario.map_width,
            map_height: scenario.map_height,
            turn_limit: scenario.turn_limit,
            turn: 1,
            phase: Phase::Planning,
            weather: initial_weather,
            wind_dir: scenario.wind_dir,
            wind_strength: scenario.wind_strength,
            objective_hex: obj_hex,
            objective_vp_per_turn: scenario.objective_vp_per_turn,
            mist,
            sides,
            ships,
            torpedoes: Vec::new(),
            flights: Vec::new(),
            intel: [BTreeMap::new(), BTreeMap::new()],
            last_interrupt_triggers: [Vec::new(), Vec::new()],
            next_entity_id: next_id,
            events: Vec::new(),
            stats: BattleStats::default(),
        };

        let mut engine = Self {
            reg,
            rng: DeterministicRng::from_seed(seed),
            state,
        };
        engine.refresh_spotting(0, false);
        Ok(engine)
    }

    pub fn phase(&self) -> &Phase {
        &self.state.phase
    }

    /// Submits secret turn orders for `side` (0 or 1). When both sides submit, transitions to `Resolving { pulse: 1 }`.
    pub fn submit_orders(&mut self, side: usize, orders: TurnOrders) -> Result<(), String> {
        if side > 1 {
            return Err("invalid side index".into());
        }
        if !matches!(self.state.phase, Phase::Planning) {
            return Err(format!("cannot submit orders in phase {:?}", self.state.phase));
        }
        self.state.sides[side].pending_orders = orders;
        self.state.sides[side].orders_submitted = true;

        if self.state.sides[0].orders_submitted && self.state.sides[1].orders_submitted {
            self.apply_planning_orders();
            self.state.phase = Phase::Resolving { pulse: 1 };
        }
        Ok(())
    }

    /// Submits emergency CP orders for `side` during `InterruptPause`.
    /// Per docs/rules: if multiple emergency orders target the same ship in one pulse,
    /// the LAST order overwrites earlier ones and only its CP is charged.
    pub fn submit_interrupt_orders(
        &mut self,
        side: usize,
        orders: Vec<EmergencyOrder>,
    ) -> Result<(), String> {
        if side > 1 {
            return Err("invalid side index".into());
        }
        let (pulse, mut pending) = match &self.state.phase {
            Phase::InterruptPause { pulse, pending_sides } => (*pulse, *pending_sides),
            other => return Err(format!("not in InterruptPause (phase={other:?})")),
        };
        if !pending[side] {
            return Err(format!("side {side} has no pending interrupt"));
        }

        // Last order per ship overwrites earlier orders
        let mut dedup: BTreeMap<u32, EmergencyOrder> = BTreeMap::new();
        for o in orders {
            dedup.insert(o.ship_id, o);
        }
        self.state.sides[side].pending_interrupt_orders = dedup.into_values().collect();
        pending[side] = false;

        if !pending[0] && !pending[1] {
            self.apply_interrupt_orders(pulse);
            self.state.last_interrupt_triggers[0].clear();
            self.state.last_interrupt_triggers[1].clear();
            self.state.phase = Phase::Resolving { pulse };
            self.finish_pulse_gunnery(pulse);
        } else {
            self.state.phase = Phase::InterruptPause {
                pulse,
                pending_sides: pending,
            };
        }
        Ok(())
    }

    /// Advances the engine by one discrete step (one sub-pulse or end-of-turn).
    pub fn step(&mut self) -> Result<&Phase, String> {
        match self.state.phase.clone() {
            Phase::Planning => Err("waiting for both sides to submit orders".into()),
            Phase::InterruptPause { .. } => {
                Err("waiting for pending interrupt orders".into())
            }
            Phase::Finished { .. } => Ok(&self.state.phase),
            Phase::Resolving { pulse } => {
                self.run_pulse_pre_interrupt(pulse);
                let t0 = !self.state.last_interrupt_triggers[0].is_empty();
                let t1 = !self.state.last_interrupt_triggers[1].is_empty();
                if t0 || t1 {
                    self.state.stats.interrupts_triggered += 1;
                    self.state.phase = Phase::InterruptPause {
                        pulse,
                        pending_sides: [t0, t1],
                    };
                    return Ok(&self.state.phase);
                }
                self.finish_pulse_gunnery(pulse);
                Ok(&self.state.phase)
            }
            Phase::EndOfTurn => {
                self.run_end_of_turn();
                Ok(&self.state.phase)
            }
        }
    }

    /// Builds a strictly isolated Fog-of-War projection for `side`.
    pub fn view_for(&self, side: usize) -> PlayerView {
        let enemy_side = 1 - side;
        let friendlies: Vec<ShipState> = self
            .state
            .ships
            .iter()
            .filter(|s| s.side == side)
            .cloned()
            .collect();

        let met_stations = friendlies
            .iter()
            .filter(|s| s.alive && !s.disengaged && s.design.has_met_station)
            .count();

        let forecast = self
            .reg
            .scenarios
            .get(&self.state.scenario_id)
            .map(|sc| {
                forecast_for_side(
                    &sc.weather_schedule,
                    self.state.turn,
                    self.state.turn_limit,
                    met_stations,
                )
            })
            .unwrap_or_default();

        let mut spotted_enemies = Vec::new();
        let mut contact_cues = Vec::new();
        for enemy in self.state.ships.iter().filter(|s| s.side == enemy_side && s.alive && !s.disengaged) {
            let tier = self.state.intel[side]
                .get(&enemy.id)
                .copied()
                .unwrap_or(DetectionTier::Undetected);
            match tier {
                DetectionTier::Tier2Spotted => {
                    spotted_enemies.push(SpottedEnemyView {
                        id: enemy.id,
                        ship_class: enemy.design.hull.ship_class,
                        pos: enemy.pos,
                        facing: enemy.facing,
                        approx_speed_hex: enemy.speed_hex,
                        visible_fire: enemy.fire_stacks > 0,
                    });
                }
                DetectionTier::Tier1Cue => {
                    // Deterministic fuzzy offset so exact hex is NOT leaked
                    let off_q = ((enemy.id as i32 + self.state.turn as i32) % 3) - 1;
                    let off_r = ((enemy.id as i32 * 2 + self.state.turn as i32) % 3) - 1;
                    contact_cues.push(ContactCueView {
                        cue_center: Hex::new(enemy.pos.q + off_q, enemy.pos.r + off_r),
                        radius_hex: 2,
                    });
                }
                DetectionTier::Undetected => {}
            }
        }

        let spotted_enemy_torpedoes = self
            .state
            .torpedoes
            .iter()
            .filter(|t| t.active && t.owner_side == enemy_side && t.spotted_by[side])
            .map(|t| (t.id, t.pos, t.dir))
            .collect();

        let (phase_label, interrupt_pending_for_me) = match &self.state.phase {
            Phase::Planning => ("Planning".into(), false),
            Phase::Resolving { pulse } => (format!("Resolving:P{pulse}"), false),
            Phase::InterruptPause { pulse, pending_sides } => {
                // Anti-leak: non-triggered side sees neutral sync label!
                if pending_sides[side] {
                    (format!("InterruptPause:P{pulse}"), true)
                } else {
                    (format!("Resolving:P{pulse}"), false)
                }
            }
            Phase::EndOfTurn => ("EndOfTurn".into(), false),
            Phase::Finished { .. } => ("Finished".into(), false),
        };

        PlayerView {
            side,
            turn: self.state.turn,
            phase_label,
            cp: self.state.sides[side].cp,
            vp: self.state.sides[side].vp,
            weather: self.state.weather,
            wind_dir: self.state.wind_dir,
            forecast,
            friendly_ships: friendlies,
            spotted_enemies,
            contact_cues,
            spotted_enemy_torpedoes,
            interrupt_pending_for_me,
            my_interrupt_triggers: if interrupt_pending_for_me {
                self.state.last_interrupt_triggers[side].clone()
            } else {
                Vec::new()
            },
        }
    }

    // -----------------------------------------------------------------------
    // Internal Planning & Execution Helpers
    // -----------------------------------------------------------------------

    fn apply_planning_orders(&mut self) {
        for side in 0..2 {
            self.state.sides[side].orders_submitted = false;
            self.state.sides[side].air_spot_bonus_used_turn = false;
            self.state.sides[side].straddle_cp_used_turn = false;
            self.state.sides[side].cue_cp_used_turn = false;

            let orders = std::mem::take(&mut self.state.sides[side].pending_orders);
            // Reset per-turn flags
            for s in self.state.ships.iter_mut().filter(|s| s.side == side) {
                s.fired_recently = false;
                s.dc_boost_this_turn = false;
                s.concentrated_fire_this_turn = false;
                s.emergency_used_pulse = None;
            }

            // Apply coordinated CP actions first
            for act in orders.coordinated_actions {
                let cost = act.cp_cost();
                if self.state.sides[side].cp < cost {
                    continue;
                }
                match act {
                    CoordinatedAction::EmergencyDcPush { ship_id } => {
                        if let Some(s) = self
                            .state
                            .ships
                            .iter_mut()
                            .find(|s| s.id == ship_id && s.side == side && s.alive)
                        {
                            s.dc_boost_this_turn = true;
                            self.state.sides[side].cp -= cost;
                        }
                    }
                    CoordinatedAction::ConcentratedFire {
                        ship_ids,
                        target_ship_id,
                    } => {
                        let valid: Vec<u32> = ship_ids
                            .into_iter()
                            .filter(|id| {
                                self.state.ships.iter().any(|s| {
                                    s.id == *id && s.side == side && s.alive && s.fire_stacks < 4
                                })
                            })
                            .collect();
                        if valid.len() >= 2 {
                            for id in &valid {
                                if let Some(s) = self.state.ships.iter_mut().find(|s| s.id == *id) {
                                    s.primary_target = Some(target_ship_id);
                                    s.concentrated_fire_this_turn = true;
                                }
                            }
                            self.state.sides[side].cp -= cost;
                        }
                    }
                    CoordinatedAction::TorpedoWall {
                        ship_ids,
                        target_ship_id,
                        pulse,
                    } => {
                        let tgt_pos = self
                            .state
                            .ships
                            .iter()
                            .find(|s| s.id == target_ship_id)
                            .map(|s| s.pos);
                        if let Some(tp) = tgt_pos {
                            let valid: Vec<u32> = ship_ids
                                .into_iter()
                                .filter(|id| {
                                    self.state.ships.iter().any(|s| {
                                        s.id == *id
                                            && s.side == side
                                            && s.alive
                                            && s.fire_stacks < 4
                                            && s.torpedo_salvos_left > 0
                                            && !s.design.hull.torpedo_id.is_empty()
                                    })
                                })
                                .collect();
                            if valid.len() >= 2 {
                                self.state.sides[side].cp -= cost;
                                for (idx, id) in valid.iter().enumerate() {
                                    let dir_base = self
                                        .state
                                        .ships
                                        .iter()
                                        .find(|s| s.id == *id)
                                        .unwrap()
                                        .pos
                                        .bearing_to(tp);
                                    let dir = match idx % 3 {
                                        1 => dir_base.turn_left(),
                                        2 => dir_base.turn_right(),
                                        _ => dir_base,
                                    };
                                    self.spawn_torpedo_spread(
                                        *id,
                                        dir,
                                        TorpedoSpreadMode::Wide,
                                        pulse.clamp(1, 6),
                                    );
                                }
                            }
                        }
                    }
                }
            }

            // Apply individual ship orders
            for so in orders.ship_orders {
                let mut air_to_spawn: Option<(u32, AirMission)> = None;
                let mut torp_to_spawn: Option<(u32, Facing, TorpedoSpreadMode, u8)> = None;

                if let Some(ship) = self
                    .state
                    .ships
                    .iter_mut()
                    .find(|s| s.id == so.ship_id && s.side == side && s.alive && !s.disengaged)
                {
                    if let Some(dc) = so.dc_priority {
                        ship.dc_priority = dc;
                    }
                    // 4-stack Severe Fire shuts down propulsion, steering, guns, torpedoes, aviation!
                    if is_severe_fire_shutdown(ship.fire_stacks) {
                        continue;
                    }
                    if let Some(fl) = so.follow_leader_id {
                        ship.follow_leader_id = fl;
                    }
                    if let Some(tgt_tele) = so.telegraph {
                        let max_delta = if ship.design.hull.ship_class == ShipClass::DD {
                            2
                        } else {
                            1
                        };
                        ship.telegraph = ship.telegraph.step_toward(tgt_tele, max_delta);
                        let eff_max = ship.effective_max_speed();
                        ship.speed_hex = ship.telegraph.speed_hex(eff_max);
                    }
                    if let Some(pref) = so.shell_pref {
                        ship.shell_pref = pref;
                    }
                    if let Some(tgt) = so.primary_target {
                        if ship.primary_target != Some(tgt) {
                            ship.straddle_bonus = 0.0;
                            ship.straddle_target = None;
                        }
                        ship.primary_target = Some(tgt);
                    }
                    if let Some(smoke_on) = so.emit_smoke {
                        if smoke_on && ship.smoke_charges_left > 0 {
                            ship.smoke_active = true;
                            ship.smoke_charges_left -= 1;
                        } else {
                            ship.smoke_active = false;
                        }
                    }
                    if so.turn != TurnCmd::None && ship.can_turn_now() {
                        let lag = ship.design.hull.rudder_lag_pulses;
                        if lag == 0 {
                            apply_heading_turn(ship, so.turn);
                        } else {
                            ship.pending_turn = Some((so.turn, lag));
                        }
                        ship.follow_leader_id = None;
                    }
                    if let Some((dir, mode, pulse)) = so.launch_torpedo {
                        torp_to_spawn = Some((ship.id, dir, mode, pulse));
                    }
                    if let Some(mission) = so.launch_air {
                        air_to_spawn = Some((ship.id, mission));
                    }
                }

                if let Some((sid, dir, mode, _pulse)) = torp_to_spawn {
                    self.spawn_torpedo_spread(sid, dir, mode, 1);
                }
                if let Some((sid, mission)) = air_to_spawn {
                    self.spawn_flight(sid, mission);
                }
            }
        }
    }

    fn apply_interrupt_orders(&mut self, pulse: u8) {
        for side in 0..2 {
            let orders = std::mem::take(&mut self.state.sides[side].pending_interrupt_orders);
            for ord in orders {
                let cost = ord.action.cp_cost();
                if self.state.sides[side].cp < cost {
                    continue;
                }
                let mut torp_spawn: Option<(u32, Facing, TorpedoSpreadMode)> = None;
                let mut charged = false;

                if let Some(ship) = self
                    .state
                    .ships
                    .iter_mut()
                    .find(|s| s.id == ord.ship_id && s.side == side && s.alive && !s.disengaged)
                {
                    if is_severe_fire_shutdown(ship.fire_stacks) {
                        continue;
                    }
                    match ord.action {
                        EmergencyAction::Turn(cmd) => {
                            // Emergency turns strictly CANNOT bypass minimum turn interval!
                            if cmd != TurnCmd::None && ship.can_turn_now() {
                                let lag = ship.design.hull.rudder_lag_pulses;
                                if lag == 0 {
                                    apply_heading_turn(ship, cmd);
                                } else {
                                    ship.pending_turn = Some((cmd, lag));
                                }
                                ship.follow_leader_id = None;
                                ship.emergency_used_pulse = Some(pulse);
                                charged = true;
                            }
                        }
                        EmergencyAction::ChangeTelegraph(tgt) => {
                            ship.telegraph = ship.telegraph.step_toward(tgt, 1);
                            ship.speed_hex = ship.telegraph.speed_hex(ship.effective_max_speed());
                            ship.emergency_used_pulse = Some(pulse);
                            charged = true;
                        }
                        EmergencyAction::PopSmoke => {
                            if ship.smoke_charges_left > 0 {
                                ship.smoke_charges_left -= 1;
                                ship.smoke_active = true;
                                self.state.mist.add_smoke(
                                    ship.pos,
                                    3 + ship.design.extra_smoke_duration,
                                    false,
                                );
                                ship.emergency_used_pulse = Some(pulse);
                                charged = true;
                            }
                        }
                        EmergencyAction::ShiftFire(tgt) => {
                            ship.primary_target = tgt;
                            ship.straddle_bonus = 0.0;
                            ship.straddle_target = None;
                            ship.emergency_used_pulse = Some(pulse);
                            charged = true;
                        }
                        EmergencyAction::EmergencyTorpedo { dir, mode } => {
                            if ship.torpedo_salvos_left > 0 && !ship.design.hull.torpedo_id.is_empty()
                            {
                                torp_spawn = Some((ship.id, dir, mode));
                                ship.emergency_used_pulse = Some(pulse);
                                charged = true;
                            }
                        }
                    }
                }
                if charged {
                    self.state.sides[side].cp -= cost;
                    self.log_event(
                        pulse,
                        "emergency_order",
                        format!("Side {side} executed emergency order {:?} (cost {cost} CP)", ord.action),
                        Some(ord.ship_id),
                        None,
                        "",
                    );
                }
                if let Some((sid, dir, mode)) = torp_spawn {
                    self.spawn_torpedo_spread(sid, dir, mode, pulse);
                }
            }
        }
    }

    fn run_pulse_pre_interrupt(&mut self, pulse: u8) {
        self.state.last_interrupt_triggers[0].clear();
        self.state.last_interrupt_triggers[1].clear();

        // 1. Advance rudder lag timers & complete queued turns
        for ship in &mut self.state.ships {
            if !ship.alive || ship.disengaged {
                continue;
            }
            ship.pulses_since_turn = ship.pulses_since_turn.saturating_add(1);
            if ship.turning_cooldown_pulses > 0 {
                ship.turning_cooldown_pulses -= 1;
            }
            if let Some((cmd, rem)) = ship.pending_turn {
                if rem <= 1 {
                    apply_heading_turn(ship, cmd);
                    ship.pending_turn = None;
                } else {
                    ship.pending_turn = Some((cmd, rem - 1));
                }
            }
            if ship.rudder_jam_turns > 0 && pulse == 3 && ship.can_turn_now() {
                // Rudder jammed slowly circles
            }
        }

        // 2. Movement & same-pulse collision checks
        self.move_ships_on_pulse(pulse);

        // 3. Move torpedoes & check hits
        self.move_torpedoes_on_pulse(pulse);

        // 4. Move biplane flights
        self.move_flights_on_pulse();

        // 5. Refresh spotting & queue interrupt triggers + award bonus CP
        self.refresh_spotting(pulse, true);
    }

    fn finish_pulse_gunnery(&mut self, pulse: u8) {
        // Main battery fires once per turn on pulse 3 (heavy) or pulses 3 & 6 (rapid-fire)
        if pulse == 3 || pulse == 6 {
            self.resolve_gunnery(pulse);
        }

        // Check victory early if a side is wiped out
        if let Some((winner, reason)) = self.check_early_victory() {
            self.state.phase = Phase::Finished { winner, reason };
            return;
        }

        if pulse >= 6 {
            self.state.phase = Phase::EndOfTurn;
        } else {
            self.state.phase = Phase::Resolving { pulse: pulse + 1 };
        }
    }

    fn move_ships_on_pulse(&mut self, pulse: u8) {
        let mut proposed: BTreeMap<u32, Hex> = BTreeMap::new();
        for ship in &self.state.ships {
            if !ship.alive || ship.disengaged || is_severe_fire_shutdown(ship.fire_stacks) {
                continue;
            }
            if movement_pulses(ship.speed_hex).contains(&pulse) {
                let mut next = ship.pos.step(ship.facing);
                if let Some(lid) = ship.follow_leader_id {
                    if let Some(leader) = self.state.ships.iter().find(|s| s.id == lid && s.alive) {
                        if let Some(trail) = leader.last_positions.iter().rev().nth(1) {
                            if ship.pos.distance(*trail) == 1 {
                                next = *trail;
                            }
                        }
                    }
                }
                if next.in_bounds(self.state.map_width, self.state.map_height) {
                    proposed.insert(ship.id, next);
                } else {
                    // Attempt disengagement at map edge if not heavily damaged and not Tier 2 spotted
                    let enemy_side = 1 - ship.side;
                    let spotted = self.state.intel[enemy_side]
                        .get(&ship.id)
                        .copied()
                        .unwrap_or(DetectionTier::Undetected)
                        == DetectionTier::Tier2Spotted;
                    if !spotted && !ship.is_crippled() {
                        // Mark as disengaged in the next pass
                        proposed.insert(ship.id, next);
                    }
                }
            }
        }

        // Detect collisions: two ships proposing the exact same destination hex
        let mut dest_counts: BTreeMap<Hex, Vec<u32>> = BTreeMap::new();
        for (&sid, &h) in &proposed {
            dest_counts.entry(h).or_default().push(sid);
        }
        let mut collided: Vec<(u32, u32)> = Vec::new();
        for ids in dest_counts.values() {
            if ids.len() >= 2 {
                collided.push((ids[0], ids[1]));
            }
        }
        let mut blocked = std::collections::BTreeSet::new();
        for (a, b) in collided {
            blocked.insert(a);
            blocked.insert(b);
            self.apply_collision(pulse, a, b);
        }

        let mut disengaged_logs: Vec<(u32, String)> = Vec::new();
        for (&sid, &dest) in &proposed {
            if blocked.contains(&sid) {
                continue;
            }
            if let Some(ship) = self.state.ships.iter_mut().find(|s| s.id == sid) {
                if !dest.in_bounds(self.state.map_width, self.state.map_height) {
                    ship.disengaged = true;
                    self.state.stats.ships_disengaged[ship.side] += 1;
                    disengaged_logs.push((sid, ship.design.name.clone()));
                    continue;
                }
                if ship.smoke_active {
                    self.state
                        .mist
                        .add_smoke(ship.pos, 3 + ship.design.extra_smoke_duration, false);
                }
                ship.pos = dest;
                ship.last_positions.push(dest);
                if ship.last_positions.len() > 8 {
                    ship.last_positions.remove(0);
                }
            }
        }
        for (sid, name) in disengaged_logs {
            self.log_event(
                pulse,
                "disengaged",
                format!("{name} safely disengaged under cover"),
                Some(sid),
                None,
                "",
            );
        }
    }

    fn apply_collision(&mut self, pulse: u8, id_a: u32, id_b: u32) {
        self.state.stats.collisions += 1;
        let (ton_a, ton_b) = {
            let a = self.state.ships.iter().find(|s| s.id == id_a).unwrap();
            let b = self.state.ships.iter().find(|s| s.id == id_b).unwrap();
            (a.design.hull.tonnage as f64, b.design.hull.tonnage as f64)
        };
        let min_t = ton_a.min(ton_b);
        let base_dmg = (min_t * 2.0 / 1000.0) * 18.0;

        for (sid, own_t, other_t) in [(id_a, ton_a, ton_b), (id_b, ton_b, ton_a)] {
            let ratio_mult = (other_t / own_t).powf(0.65).clamp(0.4, 4.0);
            let dmg = base_dmg * ratio_mult;
            if let Some(s) = self.state.ships.iter_mut().find(|s| s.id == sid) {
                s.structure = (s.structure - dmg).max(0.0);
                s.buoyancy = (s.buoyancy - dmg * 0.7).max(0.0);
                s.telegraph = Telegraph::Slow;
                s.speed_hex = 1;
                if self.rng.chance(0.25) {
                    s.rudder_damaged_turns = s.rudder_damaged_turns.max(2);
                }
                if s.structure <= 0.0 || s.buoyancy <= 0.0 {
                    s.alive = false;
                    self.state.stats.ships_sunk[s.side] += 1;
                }
            }
        }
        self.log_event(
            pulse,
            "collision",
            format!("Collision between ship #{id_a} and ship #{id_b}"),
            Some(id_a),
            Some(id_b),
            "",
        );
    }

    fn spawn_torpedo_spread(
        &mut self,
        source_ship_id: u32,
        dir: Facing,
        mode: TorpedoSpreadMode,
        _pulse: u8,
    ) {
        let info = self.state.ships.iter().find(|s| s.id == source_ship_id).map(|s| {
            (
                s.side,
                s.pos,
                s.design.hull.torpedo_id.clone(),
                s.design.hull.torpedo_tubes,
                s.torpedo_salvos_left,
            )
        });
        let Some((side, pos, tid, tubes, salvos)) = info else {
            return;
        };
        if salvos == 0 || tid.is_empty() {
            return;
        }
        let Ok(tdef) = self.reg.torpedo(&tid).cloned() else {
            return;
        };
        if let Some(s) = self.state.ships.iter_mut().find(|s| s.id == source_ship_id) {
            s.torpedo_salvos_left -= 1;
            s.torpedo_reload_progress = 0;
        }

        let id = self.state.next_entity_id;
        self.state.next_entity_id += 1;
        let mut spotted_by = [false; 2];
        spotted_by[side] = true;

        self.state.torpedoes.push(TorpedoSpread {
            id,
            owner_side: side,
            source_ship_id,
            pos,
            dir,
            mode,
            speed_hex_per_turn: tdef.speed_hex_per_turn,
            range_remaining: tdef.range_hex,
            count: tubes.clamp(2, 8) as u8,
            damage_structure: tdef.damage_structure,
            damage_buoyancy: tdef.damage_buoyancy,
            crit_chance: tdef.crit_chance,
            spotted_by,
            active: true,
        });
        self.state.stats.torpedoes_launched += 1;
    }

    fn move_torpedoes_on_pulse(&mut self, pulse: u8) {
        let mut hits: Vec<(u32, u32, f64, f64, f64, bool)> = Vec::new(); // (spread_id, target_id, sdmg, bdmg, crit_p, was_unseen)
        for t in &mut self.state.torpedoes {
            if !t.active || !t.moves_on_pulse(pulse) {
                continue;
            }
            t.pos = t.pos.step(t.dir);
            if t.range_remaining == 0
                || !t.pos.in_bounds(self.state.map_width, self.state.map_height)
            {
                t.active = false;
                continue;
            }
            t.range_remaining -= 1;
            let fp = t.footprint();
            if let Some(target) = self.state.ships.iter().find(|s| {
                s.alive && !s.disengaged && s.side != t.owner_side && fp.contains(&s.pos)
            }) {
                let hit_prob = match t.mode {
                    TorpedoSpreadMode::Narrow => 0.72,
                    TorpedoSpreadMode::Wide => 0.45,
                };
                if self.rng.chance(hit_prob) {
                    hits.push((
                        t.id,
                        target.id,
                        t.damage_structure,
                        t.damage_buoyancy,
                        t.crit_chance,
                        !t.spotted_by[target.side],
                    ));
                    t.active = false;
                }
            }
        }

        for (spread_id, tid, sdmg, bdmg, crit_p, unseen) in hits {
            self.state.stats.torpedo_hits += 1;
            let mut sunk_side: Option<usize> = None;
            if let Some(s) = self.state.ships.iter_mut().find(|s| s.id == tid && s.alive) {
                let mit = 1.0 - s.design.torpedo_defense;
                s.structure = (s.structure - sdmg * mit).max(0.0);
                s.buoyancy = (s.buoyancy - bdmg * mit).max(0.0);
                if self.rng.chance(crit_p) {
                    s.rudder_jam_turns = s.rudder_jam_turns.max(1);
                    self.state.last_interrupt_triggers[s.side].push(
                        InterruptTrigger::CriticalModuleHit {
                            ship_id: tid,
                            crit: CritKind::RudderJam,
                        },
                    );
                }
                if unseen {
                    self.state.last_interrupt_triggers[s.side].push(
                        InterruptTrigger::AmbushedByUnseen { victim_ship_id: tid },
                    );
                }
                if s.structure <= 0.0 || s.buoyancy <= 0.0 {
                    s.alive = false;
                    sunk_side = Some(s.side);
                }
            }
            if let Some(side) = sunk_side {
                self.state.stats.ships_sunk[side] += 1;
            }
            self.log_event(
                pulse,
                "torpedo_hit",
                format!("Torpedo spread #{spread_id} hit ship #{tid}"),
                Some(spread_id),
                Some(tid),
                "",
            );
        }
    }

    fn spawn_flight(&mut self, home_ship_id: u32, mission: AirMission) {
        let wm = weather_modifiers(self.state.weather);
        if !wm.allow_launch {
            return;
        }
        let kind = match mission {
            AirMission::SectorRecon { .. } | AirMission::ArtillerySpotting { .. } => AirKind::Recon,
            AirMission::FighterIntercept { .. } => AirKind::Fighter,
            AirMission::TorpedoHarassment { .. } => {
                if !wm.allow_torpedo_planes {
                    return;
                }
                AirKind::Torpedo
            }
            AirMission::ReturnToCarrier => return,
        };
        let Some(ship) = self.state.ships.iter_mut().find(|s| s.id == home_ship_id) else {
            return;
        };
        let can_launch = match kind {
            AirKind::Recon => {
                if ship.recon_flights_left > 0 {
                    ship.recon_flights_left -= 1;
                    true
                } else if ship.floatplanes_left > 0 {
                    ship.floatplanes_left -= 1;
                    true
                } else {
                    false
                }
            }
            AirKind::Fighter => {
                if ship.fighter_flights_left > 0 {
                    ship.fighter_flights_left -= 1;
                    true
                } else {
                    false
                }
            }
            AirKind::Torpedo => {
                if ship.torpedo_flights_left > 0 {
                    ship.torpedo_flights_left -= 1;
                    true
                } else {
                    false
                }
            }
        };
        if !can_launch {
            return;
        }
        let id = self.state.next_entity_id;
        self.state.next_entity_id += 1;
        let side = ship.side;
        let pos = ship.pos;
        self.state.flights.push(AirFlight {
            id,
            owner_side: side,
            home_ship_id,
            kind,
            pos,
            speed_hex_per_turn: 8,
            recon_radius: 5,
            endurance_turns: 5,
            mission,
            strength: 3,
            torpedo_loaded: kind == AirKind::Torpedo,
            active: true,
        });
    }

    fn move_flights_on_pulse(&mut self) {
        let ship_pos_map: BTreeMap<u32, Hex> = self
            .state
            .ships
            .iter()
            .filter(|s| s.alive)
            .map(|s| (s.id, s.pos))
            .collect();

        for f in &mut self.state.flights {
            if !f.active {
                continue;
            }
            let dest = match f.mission {
                AirMission::SectorRecon { center } | AirMission::FighterIntercept { center } => {
                    center
                }
                AirMission::ArtillerySpotting { target_ship_id }
                | AirMission::TorpedoHarassment { target_ship_id } => ship_pos_map
                    .get(&target_ship_id)
                    .copied()
                    .unwrap_or(f.pos),
                AirMission::ReturnToCarrier => ship_pos_map
                    .get(&f.home_ship_id)
                    .copied()
                    .unwrap_or(f.pos),
            };
            f.step_toward(dest, 1);
            if matches!(f.mission, AirMission::ReturnToCarrier) && f.pos == dest {
                f.active = false;
            }
        }
    }

    fn refresh_spotting(&mut self, _pulse: u8, emit_interrupts: bool) {
        let wm = weather_modifiers(self.state.weather);

        for obs_side in 0..2 {
            let tgt_side = 1 - obs_side;
            let obs_positions: Vec<Hex> = self
                .state
                .ships
                .iter()
                .filter(|s| s.side == obs_side && s.alive && !s.disengaged)
                .map(|s| s.pos)
                .collect();
            let air_positions: Vec<(Hex, u32)> = self
                .state
                .flights
                .iter()
                .filter(|f| f.active && f.owner_side == obs_side)
                .map(|f| (f.pos, f.recon_radius))
                .collect();

            let enemy_infos: Vec<(u32, ShipClass, SpotTargetInfo)> = self
                .state
                .ships
                .iter()
                .filter(|s| s.side == tgt_side && s.alive && !s.disengaged)
                .map(|s| {
                    (
                        s.id,
                        s.design.hull.ship_class,
                        SpotTargetInfo {
                            pos: s.pos,
                            size_spot_mod: s.design.hull.size_spot_mod,
                            fired_recently: s.fired_recently,
                            fire_stacks: s.fire_stacks,
                            is_flank_speed: s.telegraph == Telegraph::Flank,
                            is_illuminated: false,
                        },
                    )
                })
                .collect();

            for (eid, eclass, info) in enemy_infos {
                let prev = self.state.intel[obs_side]
                    .get(&eid)
                    .copied()
                    .unwrap_or(DetectionTier::Undetected);
                let mut best = DetectionTier::Undetected;
                for op in &obs_positions {
                    let t = detect_from_ship(*op, info, self.state.weather, &self.state.mist);
                    if t > best {
                        best = t;
                    }
                }
                let mut spotted_by_air = false;
                for (ap, ar) in &air_positions {
                    if detect_from_aircraft(*ap, info.pos, *ar, self.state.weather) {
                        best = DetectionTier::Tier2Spotted;
                        spotted_by_air = true;
                        break;
                    }
                }

                self.state.intel[obs_side].insert(eid, best);

                if emit_interrupts {
                    // Bonus CP rules matching revised docs/rules Chapter 2.2
                    if best == DetectionTier::Tier1Cue
                        && prev == DetectionTier::Undetected
                        && !self.state.sides[obs_side].cue_cp_used_turn
                    {
                        self.state.sides[obs_side].cue_cp_used_turn = true;
                        self.grant_cp(obs_side, 1);
                    }
                    if best == DetectionTier::Tier2Spotted && prev != DetectionTier::Tier2Spotted {
                        let first_ever = !self.state.sides[obs_side]
                            .spotted_ships_ever
                            .contains_key(&eid);
                        if first_ever {
                            self.state.sides[obs_side]
                                .spotted_ships_ever
                                .insert(eid, true);
                            if eclass.is_capital_or_cv() {
                                self.grant_cp(obs_side, 1);
                            }
                            self.state.last_interrupt_triggers[obs_side].push(
                                InterruptTrigger::NewEnemySpotted {
                                    enemy_ship_id: eid,
                                    class: eclass,
                                },
                            );
                        }
                    }
                    if spotted_by_air
                        && !self.state.sides[obs_side].air_spot_bonus_used_turn
                    {
                        let last_turn = self.state.sides[obs_side]
                            .air_spot_cooldown
                            .get(&eid)
                            .copied();
                        let cd_ok = last_turn
                            .map(|lt| self.state.turn >= lt + 2)
                            .unwrap_or(true);
                        if cd_ok {
                            self.state.sides[obs_side].air_spot_bonus_used_turn = true;
                            self.state.sides[obs_side]
                                .air_spot_cooldown
                                .insert(eid, self.state.turn);
                            self.grant_cp(obs_side, 1);
                        }
                    }
                }
            }

            // Torpedo wake detection
            let mut newly_spotted_torps: Vec<u32> = Vec::new();
            for t in &mut self.state.torpedoes {
                if !t.active || t.owner_side == obs_side || t.spotted_by[obs_side] {
                    continue;
                }
                let by_ship = obs_positions
                    .iter()
                    .any(|op| op.distance(t.pos) <= wm.torpedo_spot_ship_hex);
                let by_air = wm.torpedo_spot_air_hex > 0
                    && air_positions
                        .iter()
                        .any(|(ap, _)| ap.distance(t.pos) <= wm.torpedo_spot_air_hex);
                if by_ship || by_air {
                    t.spotted_by[obs_side] = true;
                    newly_spotted_torps.push(t.id);
                }
            }
            if emit_interrupts {
                for tid in newly_spotted_torps {
                    if !self.state.sides[obs_side]
                        .spotted_torpedoes_ever
                        .contains_key(&tid)
                    {
                        self.state.sides[obs_side]
                            .spotted_torpedoes_ever
                            .insert(tid, true);
                        self.grant_cp(obs_side, 1);
                        self.state.last_interrupt_triggers[obs_side]
                            .push(InterruptTrigger::TorpedoWakeSpotted { spread_id: tid });
                    }
                }
            }
        }
    }

    fn resolve_gunnery(&mut self, pulse: u8) {
        // Count how many ships fire on each target for multi-ship splash penalty
        let mut target_counts: BTreeMap<u32, usize> = BTreeMap::new();
        for s in &self.state.ships {
            if s.alive && !s.disengaged && !is_severe_fire_shutdown(s.fire_stacks) {
                if let Some(tid) = s.primary_target {
                    if !s.concentrated_fire_this_turn {
                        *target_counts.entry(tid).or_insert(0) += 1;
                    }
                }
            }
        }

        // Collect all pending firing salvos simultaneously so damage applies fairly
        let shooters: Vec<ShipState> = self.state.ships.clone();
        let mut damage_queue: Vec<(u32, u32, usize, crate::combat::ShellHitResult)> = Vec::new();
        let mut shooters_fired: Vec<(u32, u32, bool)> = Vec::new(); // (sid, tid, air_spotted)

        for att in &shooters {
            if !att.alive || att.disengaged || is_severe_fire_shutdown(att.fire_stacks) {
                continue;
            }
            let Some(tid) = att.primary_target else {
                continue;
            };
            let Some(tgt) = shooters.iter().find(|s| s.id == tid && s.alive && !s.disengaged)
            else {
                continue;
            };
            let tier = self.state.intel[att.side]
                .get(&tid)
                .copied()
                .unwrap_or(DetectionTier::Undetected);
            if tier != DetectionTier::Tier2Spotted {
                continue;
            }
            let Ok(gun) = self.reg.gun(&att.design.main_gun_id) else {
                continue;
            };
            if pulse == 6 && gun.shots_per_barrel < 2 {
                continue;
            }
            let range = att.pos.distance(tgt.pos);
            if range == 0 || range > gun.max_range_hex {
                continue;
            }

            let arc = FiringArc::from_relative(att.facing, att.pos.bearing_to(tgt.pos));
            let active_turrets = arc.active_turrets(att.fore_turrets_ok, att.aft_turrets_ok);
            let barrels = active_turrets * att.design.hull.barrels_per_turret;
            if barrels == 0 {
                continue;
            }

            let air_spotted = self.state.flights.iter().any(|f| {
                f.active
                    && f.owner_side == att.side
                    && matches!(
                        f.mission,
                        AirMission::ArtillerySpotting { target_ship_id } if target_ship_id == tid
                    )
                    && f.pos.distance(tgt.pos) <= 5
            });

            let multi_count = target_counts.get(&tid).copied().unwrap_or(0);
            let multi_pen = if att.concentrated_fire_this_turn || multi_count <= 2 {
                0.0
            } else {
                (multi_count - 2) as f64 * 0.03
            };

            let ctx = ShotContext {
                range_hex: range,
                attacker_class: att.design.hull.ship_class,
                target_class: tgt.design.hull.ship_class,
                target_belt_mm: tgt.design.belt_armor_mm,
                target_deck_mm: tgt.design.deck_armor_mm,
                target_flash_protection: tgt.design.flash_protection,
                aspect_obliquity_cos: FiringArc::aspect_obliquity_cos(
                    tgt.facing,
                    tgt.pos.bearing_to(att.pos),
                ),
                straddle_bonus: att.straddle_bonus,
                air_spot_bonus: if air_spotted { 0.06 } else { 0.0 },
                enhanced_fc: att.design.has_enhanced_fc,
                weather: self.state.weather,
                attacker_turning: att.turning_cooldown_pulses > 0,
                attacker_flank: att.telegraph == Telegraph::Flank,
                attacker_fc_damaged: att.fc_damage_turns > 0,
                crossing_t_bonus: FiringArc::is_crossing_t(
                    att.pos,
                    att.facing,
                    tgt.pos,
                    tgt.facing,
                ),
                multi_ship_penalty: multi_pen,
                target_speed_hex: tgt.speed_hex,
                shell_pref: att.shell_pref,
            };

            shooters_fired.push((att.id, tid, air_spotted));
            for _ in 0..barrels {
                self.state.stats.shots_fired += 1;
                let res = resolve_shell(&mut self.rng, gun, &ctx);
                if res.hit {
                    damage_queue.push((att.id, tid, att.side, res));
                }
            }
        }

        // Update straddle bonuses & firing flash
        for (sid, tid, air_spotted) in shooters_fired {
            let mut award_straddle_cp: Option<usize> = None;
            if let Some(s) = self.state.ships.iter_mut().find(|s| s.id == sid) {
                s.fired_recently = true;
                let step = if s.design.has_enhanced_fc { 0.05 } else { 0.04 }
                    * if air_spotted { 2.0 } else { 1.0 }
                    + if s.concentrated_fire_this_turn { 0.01 } else { 0.0 };
                let prev = s.straddle_bonus;
                s.straddle_target = Some(tid);
                s.straddle_bonus = (prev + step).min(0.16);
                if air_spotted && prev < 0.08 && s.straddle_bonus >= 0.08 {
                    award_straddle_cp = Some(s.side);
                }
            }
            if let Some(side) = award_straddle_cp {
                if !self.state.sides[side].straddle_cp_used_turn {
                    self.state.sides[side].straddle_cp_used_turn = true;
                    self.grant_cp(side, 1);
                }
            }
        }

        // Apply all hits simultaneously
        let mut mag_det_logs: Vec<(u32, u32, String)> = Vec::new();
        for (att_id, tid, att_side, res) in damage_queue {
            self.state.stats.hits += 1;
            let mut sunk_side: Option<usize> = None;
            if let Some(tgt) = self.state.ships.iter_mut().find(|s| s.id == tid && s.alive) {
                let was_unseen = self.state.intel[tgt.side]
                    .get(&att_id)
                    .copied()
                    .unwrap_or(DetectionTier::Undetected)
                    != DetectionTier::Tier2Spotted;
                if was_unseen {
                    self.state.last_interrupt_triggers[tgt.side].push(
                        InterruptTrigger::AmbushedByUnseen {
                            victim_ship_id: tid,
                        },
                    );
                }

                tgt.structure = (tgt.structure - res.structure_dmg).max(0.0);
                tgt.buoyancy = (tgt.buoyancy - res.buoyancy_dmg).max(0.0);
                tgt.fire_stacks = tgt.fire_stacks.saturating_add(res.fire_added).min(4);

                if let Some(crit) = res.crit {
                    self.state.stats.citadels += 1;
                    match crit {
                        CritKind::MagazineDetonation => {
                            tgt.structure = 0.0;
                            tgt.alive = false;
                            tgt.magazine_detonated = true;
                            self.state.stats.magazine_detonations += 1;
                            sunk_side = Some(tgt.side);
                            mag_det_logs.push((att_id, tid, tgt.design.name.clone()));
                        }
                        CritKind::TurretBurnout => {
                            if tgt.fore_turrets_ok > 0 {
                                tgt.fore_turrets_ok -= 1;
                            } else if tgt.aft_turrets_ok > 0 {
                                tgt.aft_turrets_ok -= 1;
                            }
                        }
                        CritKind::RudderJam => {
                            tgt.rudder_jam_turns = tgt.rudder_jam_turns.max(2);
                            self.state.last_interrupt_triggers[tgt.side].push(
                                InterruptTrigger::CriticalModuleHit {
                                    ship_id: tid,
                                    crit,
                                },
                            );
                        }
                        CritKind::BoilerRupture => {
                            tgt.boiler_damage_turns = tgt.boiler_damage_turns.max(3);
                            tgt.telegraph = tgt.telegraph.step_toward(Telegraph::Slow, 2);
                            tgt.speed_hex = tgt.telegraph.speed_hex(tgt.effective_max_speed());
                            self.state.last_interrupt_triggers[tgt.side].push(
                                InterruptTrigger::CriticalModuleHit {
                                    ship_id: tid,
                                    crit,
                                },
                            );
                        }
                        CritKind::BridgeFcHit => {
                            tgt.fc_damage_turns = tgt.fc_damage_turns.max(2);
                            tgt.straddle_bonus = 0.0;
                        }
                        CritKind::WaterlineBreach | CritKind::StandardCitadel => {}
                    }
                }
                if tgt.alive && (tgt.structure <= 0.0 || tgt.buoyancy <= 0.0) {
                    tgt.alive = false;
                    sunk_side = Some(tgt.side);
                }
            }
            if let Some(side) = sunk_side {
                self.state.stats.ships_sunk[side] += 1;
                let _ = att_side;
            }
        }
        for (att_id, tid, name) in mag_det_logs {
            self.log_event(
                pulse,
                "magazine_detonation",
                format!("{name} suffered catastrophic MAGAZINE DETONATION!"),
                Some(att_id),
                Some(tid),
                "hood_event",
            );
        }
    }

    fn run_end_of_turn(&mut self) {
        let wm = weather_modifiers(self.state.weather);

        // 1. Automatic Damage Control, Fire tick, 4-stack Severe Fire shutdown & deck torpedo reload
        let mut sunk_by_fire: Vec<usize> = Vec::new();
        for s in &mut self.state.ships {
            if !s.alive || s.disengaged {
                continue;
            }
            let dc_boost = if s.dc_boost_this_turn { 1.5 } else { 1.0 };
            let (flood_mult, fire_mult, mod_mult) = match s.dc_priority {
                DcPriority::Balanced => (1.0, 1.0, 1.0),
                DcPriority::Flooding => (1.5, 0.75, 0.75),
                DcPriority::Fire => (0.85, 1.5, 0.85),
                DcPriority::PropulsionAndFc => (0.85, 0.85, 1.6),
            };

            // Ongoing fire damage & secondary magazine detonation check (3–4 stacks)
            if s.fire_stacks > 0 {
                let fire_dmg = s.fire_stacks as f64 * (s.max_structure * 0.02);
                s.structure = (s.structure - fire_dmg).max(0.0);
                let det_p = secondary_fire_detonation_chance(s.fire_stacks, s.design.flash_protection);
                if det_p > 0.0 && self.rng.chance(det_p) {
                    s.structure = 0.0;
                    s.alive = false;
                    s.magazine_detonated = true;
                    sunk_by_fire.push(s.side);
                    continue;
                }
                // 4-stack Severe Fire forces telegraph down 1 step/turn toward Stop (DC stays active!)
                if is_severe_fire_shutdown(s.fire_stacks) {
                    s.telegraph = s.telegraph.step_toward(Telegraph::Stop, 1);
                    s.speed_hex = s.telegraph.speed_hex(s.design.max_speed_hex);
                }
                // Extinguish attempt
                let ext_prob = (0.45 * fire_mult * wm.fire_dc_mult * dc_boost).clamp(0.1, 0.95);
                if self.rng.chance(ext_prob) {
                    s.fire_stacks -= 1;
                }
            }

            // Buoyancy recovery (auto DC pumping)
            if s.buoyancy < s.max_buoyancy {
                let stop_bonus = if s.telegraph == Telegraph::Stop { 1.1 } else { 1.0 };
                let pump = s.max_buoyancy * 0.035 * flood_mult * dc_boost * stop_bonus;
                s.buoyancy = (s.buoyancy + pump).min(s.max_buoyancy);
            }

            // Module repair timers
            if s.rudder_jam_turns > 0 && self.rng.chance(0.55 * mod_mult * dc_boost) {
                s.rudder_jam_turns -= 1;
            }
            if s.rudder_damaged_turns > 0 {
                s.rudder_damaged_turns -= 1;
            }
            if s.boiler_damage_turns > 0 {
                s.boiler_damage_turns -= 1;
            }
            if s.fc_damage_turns > 0 {
                s.fc_damage_turns -= 1;
            }

            // Optional slow deck torpedo reload
            if s.design.has_deck_reload
                && s.torpedo_salvos_left == 0
                && s.telegraph.as_u8() <= Telegraph::Half.as_u8()
                && s.fire_stacks < 4
            {
                s.torpedo_reload_progress += 1;
                if s.torpedo_reload_progress >= 4 {
                    s.torpedo_salvos_left = 1;
                    s.torpedo_reload_progress = 0;
                }
            }

            if s.structure <= 0.0 {
                s.alive = false;
                sunk_by_fire.push(s.side);
            }
        }
        for side in sunk_by_fire {
            self.state.stats.ships_sunk[side] += 1;
        }

        // 2. Smoke & mist wind drift
        self.state.mist.drift_and_decay(
            self.state.wind_dir,
            self.state.weather,
            self.state.map_width,
            self.state.map_height,
        );

        // 3. Flight endurance tick
        for f in &mut self.state.flights {
            if !f.active {
                continue;
            }
            if f.endurance_turns <= 1 || !wm.allow_launch {
                f.mission = AirMission::ReturnToCarrier;
            } else {
                f.endurance_turns -= 1;
            }
        }

        // 4. Objective VP tick
        let mut near_obj = [0usize; 2];
        for s in &self.state.ships {
            if s.alive && !s.disengaged && s.pos.distance(self.state.objective_hex) <= 4 {
                near_obj[s.side] += 1;
            }
        }
        if near_obj[0] > near_obj[1] {
            self.state.sides[0].vp += self.state.objective_vp_per_turn;
        } else if near_obj[1] > near_obj[0] {
            self.state.sides[1].vp += self.state.objective_vp_per_turn;
        }

        // 5. Refresh CP (+2/turn, capped at 5)
        self.grant_cp(0, CP_PER_TURN);
        self.grant_cp(1, CP_PER_TURN);

        // 6. Check victory / turn limit
        if self.state.turn >= self.state.turn_limit || self.check_early_victory().is_some() {
            let (winner, reason) = self.compute_final_vp_result();
            self.state.phase = Phase::Finished { winner, reason };
            return;
        }

        // 7. Advance turn & weather clock
        self.state.turn += 1;
        if let Some(sc) = self.reg.scenarios.get(&self.state.scenario_id) {
            self.state.weather = weather_at_turn(&sc.weather_schedule, self.state.turn);
        }
        self.state.phase = Phase::Planning;
    }

    fn check_early_victory(&self) -> Option<(Option<usize>, String)> {
        let alive_0 = self.state.ships.iter().any(|s| s.side == 0 && s.alive && !s.disengaged);
        let alive_1 = self.state.ships.iter().any(|s| s.side == 1 && s.alive && !s.disengaged);
        if !alive_0 && !alive_1 {
            Some((None, "mutual_destruction".into()))
        } else if !alive_1 {
            Some((Some(0), "enemy_fleet_neutralized".into()))
        } else if !alive_0 {
            Some((Some(1), "enemy_fleet_neutralized".into()))
        } else {
            None
        }
    }

    fn compute_final_vp_result(&mut self) -> (Option<usize>, String) {
        let mut totals = [self.state.sides[0].vp, self.state.sides[1].vp];
        for s in &self.state.ships {
            let opp = 1 - s.side;
            let tp = s.design.total_tp as f64;
            if !s.alive {
                let mult = if s.design.hull.ship_class.is_capital_or_cv() {
                    1.1
                } else {
                    1.0
                };
                totals[opp] += (tp * mult).round() as u32;
            } else if s.is_crippled() {
                totals[opp] += (tp * 0.45).round() as u32;
            }
        }
        self.state.sides[0].vp = totals[0];
        self.state.sides[1].vp = totals[1];

        let max_vp = totals[0].max(totals[1]).max(1) as f64;
        let diff_ratio = (totals[0] as f64 - totals[1] as f64).abs() / max_vp;
        if diff_ratio < 0.10 {
            (None, format!("draw ({}:{})", totals[0], totals[1]))
        } else if totals[0] > totals[1] {
            (Some(0), format!("blue_vp_victory ({}:{})", totals[0], totals[1]))
        } else {
            (Some(1), format!("red_vp_victory ({}:{})", totals[0], totals[1]))
        }
    }

    fn grant_cp(&mut self, side: usize, amount: u32) {
        self.state.sides[side].cp = (self.state.sides[side].cp + amount).min(CP_CAP);
    }

    fn log_event(
        &mut self,
        pulse: u8,
        kind: &str,
        message: String,
        ship_id: Option<u32>,
        target_id: Option<u32>,
        detail: &str,
    ) {
        self.state.events.push(PulseEvent {
            turn: self.state.turn,
            pulse,
            kind: kind.to_string(),
            message,
            ship_id,
            target_id,
            detail: detail.to_string(),
        });
    }
}

fn apply_heading_turn(ship: &mut ShipState, cmd: TurnCmd) {
    match cmd {
        TurnCmd::Left => ship.facing = ship.facing.turn_left(),
        TurnCmd::Right => ship.facing = ship.facing.turn_right(),
        TurnCmd::None => {}
    }
    ship.pulses_since_turn = 0;
    ship.turning_cooldown_pulses = 2;
    ship.straddle_bonus *= 0.5;
}
