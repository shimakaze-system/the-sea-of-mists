//! Shared scripted AI bot driving WEGO turns & emergency interrupts (used by `som-sim` and browser Wasm PvE).

use std::collections::BTreeSet;

use crate::aviation::AirMission;
use crate::combat::DcPriority;
use crate::data::{ShipClass, TimeOfDay, WeatherKind};
use crate::engine::BattleEngine;
use crate::gunnery::SalvoMode;
use crate::hex::{Dir12, Hex};
use crate::model::{
    CoordinatedAction, EmergencyAction, EmergencyOrder, InterruptTrigger, ShipOrder, Telegraph,
    TurnCmd, TurnOrders,
};
use crate::torpedo::{
    TorpedoLaunchOrder, TorpedoSalvoMode, TorpedoSpeedSetting, TorpedoSpreadMode,
};

pub fn plan_orders(engine: &BattleEngine, side: usize) -> TurnOrders {
    let view = engine.view_for(side);
    let mut ship_orders = Vec::new();
    let mut coordinated_actions = Vec::new();

    let obj = view.objective_hex;
    let mut wall_ship_ids: BTreeSet<u32> = BTreeSet::new();

    if view.cp >= 2 {
        if let Some((eid, epos)) = view
            .spotted_enemies
            .iter()
            .min_by_key(|e| e.pos.distance(obj))
            .map(|e| (e.id, e.pos))
        {
            let candidates: Vec<(u32, Hex)> = view
                .friendly_ships
                .iter()
                .filter(|s| {
                    s.alive
                        && !s.disengaged
                        && !s.is_merchant
                        && s.fire_stacks < 4
                        && s.torpedo_salvos_left > 0
                        && matches!(
                            s.design.hull.ship_class,
                            ShipClass::DD | ShipClass::CL | ShipClass::CA
                        )
                        && s.pos.distance(epos) <= 9
                })
                .map(|s| (s.id, s.pos))
                .take(3)
                .collect();
            let positions: Vec<Hex> = candidates.iter().map(|(_, p)| *p).collect();
            if candidates.len() >= 2
                && crate::engine::are_ships_chain_connected(
                    &positions,
                    crate::engine::COORD_CHAIN_MAX_DIST,
                )
            {
                let torp_ships: Vec<u32> = candidates.iter().map(|(id, _)| *id).collect();
                for &id in &torp_ships {
                    wall_ship_ids.insert(id);
                }
                coordinated_actions.push(CoordinatedAction::TorpedoWall {
                    ship_ids: torp_ships,
                    target_ship_id: Some(eid),
                    target_hex: Some(epos),
                    pulse: 2,
                    speed_setting: TorpedoSpeedSetting::Standard,
                });
            }
        }
    }

    // Use 1 CP EmergencyDcPush for a heavily burning or flooding warship if CP remains
    let planned_cp: u32 = coordinated_actions.iter().map(CoordinatedAction::cp_cost).sum();
    if view.cp.saturating_sub(planned_cp) >= 1 {
        if let Some(urgent) = view.friendly_ships.iter().find(|s| {
            s.alive && !s.disengaged && !s.is_merchant && (s.fire_stacks >= 2 || s.flooding_severity >= 2)
        }) {
            coordinated_actions.push(CoordinatedAction::EmergencyDcPush { ship_id: urgent.id });
        }
    }

    let illum_ok = (view.time_of_day != TimeOfDay::Day || view.weather == WeatherKind::Night)
        && view.weather != WeatherKind::DenseFog;
    let mut fired_star_shell_this_turn = false;

    for ship in &view.friendly_ships {
        if !ship.alive || ship.disengaged || ship.is_merchant {
            continue;
        }
        let mut ord = ShipOrder::hold(ship.id);
        ord.dc_priority = Some(if ship.fire_stacks >= 2 {
            DcPriority::Fire
        } else if ship.flooding_severity > 0
            || ship.buoyancy / ship.max_buoyancy.max(1.0) < 0.65
        {
            DcPriority::Flooding
        } else if ship.rudder_jam_turns > 0 {
            DcPriority::PropulsionAndFc
        } else {
            DcPriority::Balanced
        });

        let nearest = view
            .spotted_enemies
            .iter()
            .min_by_key(|e| ship.pos.distance(e.pos))
            .map(|e| (e.id, e.pos));

        let goal: Hex = nearest.map(|(_, p)| p).unwrap_or(obj);
        let dist = ship.pos.distance(goal);
        let desired_bearing = ship.pos.bearing_to(goal);
        let diff = ship.facing.diff_to(desired_bearing);

        let hold_dist = match ship.design.hull.ship_class {
            ShipClass::BB | ShipClass::BC => 13,
            ShipClass::CV => 18,
            ShipClass::CA => 10,
            ShipClass::CL => 8,
            ShipClass::DD => 5,
            ShipClass::Merchant => 1,
        };

        let restricted_shoal = crate::terrain::is_shoal_restricted(ship.design.hull.ship_class);
        let is_bad = |h: Hex| {
            !h.in_bounds(engine.state.map_width, engine.state.map_height)
                || engine.state.terrain.is_island(h)
                || (restricted_shoal && engine.state.terrain.is_shoal(h))
        };
        let on_shoal = restricted_shoal && engine.state.terrain.is_shoal(ship.pos);
        let ahead_blocked = (1..=3).any(|step| {
            let mut h = ship.pos;
            for _ in 0..step {
                h = h.step(ship.facing);
            }
            is_bad(h)
        });

        if on_shoal {
            ord.telegraph = Some(Telegraph::Slow);
            if ship.can_turn_now() {
                if let Some(best_dir) = [0i8, -1, 1, -2, 2, 3].into_iter().find(|&d| {
                    let nf = ship.facing.turn(d);
                    let nh = ship.pos.step(nf);
                    nh.in_bounds(engine.state.map_width, engine.state.map_height)
                        && !is_bad(nh)
                }) {
                    ord.turn = if best_dir > 0 {
                        TurnCmd::Right
                    } else if best_dir < 0 {
                        TurnCmd::Left
                    } else {
                        TurnCmd::None
                    };
                }
            }
        } else if ahead_blocked {
            ord.telegraph = Some(Telegraph::Half);
            if ship.can_turn_now() {
                let left_clear = !(1..=3).any(|step| {
                    let mut h = ship.pos;
                    let nf = ship.facing.turn(-1);
                    for _ in 0..step {
                        h = h.step(nf);
                    }
                    is_bad(h)
                });
                let right_clear = !(1..=3).any(|step| {
                    let mut h = ship.pos;
                    let nf = ship.facing.turn(1);
                    for _ in 0..step {
                        h = h.step(nf);
                    }
                    is_bad(h)
                });
                ord.turn = match (left_clear, right_clear) {
                    (true, false) => TurnCmd::Left,
                    (false, true) => TurnCmd::Right,
                    _ => if diff >= 0 { TurnCmd::Right } else { TurnCmd::Left },
                };
            }
        } else if dist > hold_dist {
            ord.telegraph = Some(Telegraph::Full);
            if ship.can_turn_now() {
                if diff > 0 {
                    ord.turn = TurnCmd::Right;
                } else if diff < 0 {
                    ord.turn = TurnCmd::Left;
                }
            }
        } else {
            ord.telegraph = Some(Telegraph::Half);
        }

        if let Some((eid, epos)) = nearest {
            ord.primary_target = Some(eid);
            if ship.main_turrets.len() >= 2 {
                let d = ship.pos.distance(epos);
                ord.salvo_mode = Some(if ship.straddle_bonus < 0.08 && d >= 10 {
                    SalvoMode::HalfSalvo
                } else {
                    SalvoMode::FullSalvo
                });
            }
            if !wall_ship_ids.contains(&ship.id)
                && ship.torpedo_salvos_left > 0
                && !ship.design.hull.torpedo_id.is_empty()
                && ship.pos.distance(epos) <= 7
                && ship.design.hull.ship_class == ShipClass::DD
            {
                let bear = Dir12::from_bearing(ship.pos, epos);
                let has_mount = ship
                    .torpedo_mounts
                    .iter()
                    .any(|m| m.loaded && m.kind.can_fire_dir(ship.facing, bear));
                if has_mount {
                    ord.launch_torpedoes.push(TorpedoLaunchOrder {
                        dir: bear,
                        mode: TorpedoSpreadMode::Narrow,
                        speed_setting: TorpedoSpeedSetting::Standard,
                        salvo_mode: TorpedoSalvoMode::FullBroadside,
                        mount_id: None,
                        pulse: 2,
                    });
                }
            }
        }

        if illum_ok {
            if !fired_star_shell_this_turn
                && ship.design.hull.ship_class != ShipClass::CV
                && ship.star_shells_left > 0
                && !ship.dc_boost_this_turn
                && ship.fire_stacks < 4
            {
                let ss_range = ship.star_shell_range_hex();
                let cue_target = view
                    .contact_cues
                    .iter()
                    .find(|c| {
                        ship.pos.distance(c.cue_center) <= ss_range
                            && !view
                                .star_shell_zones
                                .iter()
                                .any(|z| z.center.distance(c.cue_center) <= z.radius)
                    })
                    .map(|c| c.cue_center);
                let enemy_target = view
                    .spotted_enemies
                    .iter()
                    .find(|e| {
                        !e.illuminated
                            && ship.pos.distance(e.pos) <= ss_range
                            && !view
                                .star_shell_zones
                                .iter()
                                .any(|z| z.center.distance(e.pos) <= z.radius)
                    })
                    .map(|e| e.pos);
                if let Some(target_hex) = cue_target.or(enemy_target) {
                    ord.fire_star_shell = Some(target_hex);
                    fired_star_shell_this_turn = true;
                }
            }

            if ship.has_searchlight() && !ship.searchlight_damaged() {
                let crit_damaged = (ship.structure / ship.max_structure.max(1.0)) < 0.35
                    || ship.fire_stacks >= 3
                    || ship.flooding_severity >= 2;
                if crit_damaged {
                    if ship.searchlight_on {
                        ord.searchlight_on = Some(false);
                    }
                } else {
                    let sl_limit = ship.searchlight_range_hex() + 1;
                    let near_enemy = view
                        .spotted_enemies
                        .iter()
                        .filter(|e| ship.pos.distance(e.pos) <= sl_limit)
                        .min_by_key(|e| ship.pos.distance(e.pos))
                        .map(|e| e.pos);
                    let near_cue = view
                        .contact_cues
                        .iter()
                        .filter(|c| ship.pos.distance(c.cue_center) <= sl_limit)
                        .min_by_key(|c| ship.pos.distance(c.cue_center))
                        .map(|c| c.cue_center);
                    if let Some(target_pos) = near_enemy.or(near_cue) {
                        ord.searchlight_on = Some(true);
                        ord.searchlight_dir = Some(Dir12::from_bearing(ship.pos, target_pos));
                    } else if ship.searchlight_on {
                        ord.searchlight_on = Some(false);
                    }
                }
            }
        }

        if ship.design.hull.ship_class == ShipClass::CV {
            let eff_tel = ord.telegraph.unwrap_or(ship.telegraph);
            let launch_pulse: Option<u8> = if ord.follow_leader_id.is_some()
                || (ship.follow_leader_id.is_some() && ord.turn == TurnCmd::None)
            {
                None
            } else if let Some((_, rem)) = ship.pending_turn {
                let p = rem.max(1).saturating_add(1);
                if p <= 6 { Some(p) } else { None }
            } else if ord.turn != TurnCmd::None && ship.can_turn_now() {
                let lag = ship.design.hull.rudder_lag_pulses;
                if lag == 0 {
                    Some(1)
                } else {
                    let p = lag.saturating_add(1);
                    if p <= 6 { Some(p) } else { None }
                }
            } else {
                Some(1)
            };
            let can_cv_launch = ship.flight_deck_damaged_turns == 0
                && ship.fire_stacks < 2
                && !ship.smoke_active
                && launch_pulse.is_some()
                && matches!(eff_tel, Telegraph::Half | Telegraph::Full);
            if can_cv_launch {
                let flagship_ship = view
                    .friendly_ships
                    .iter()
                    .find(|s| s.is_flagship && s.alive && !s.disengaged && !s.is_merchant);
                let flagship_id = flagship_ship.map(|s| s.id).unwrap_or(ship.id);
                let flagship_pos = flagship_ship.map(|s| s.pos).unwrap_or(ship.pos);
                let mission = if ship.torpedo_flights_left > 0 {
                    nearest.map(|(eid, _)| AirMission::TorpedoHarassment { target_ship_id: eid })
                } else if ship.recon_flights_left > 0 {
                    if let Some((eid, _)) = nearest {
                        Some(AirMission::ArtillerySpotting {
                            target_ship_id: eid,
                            spot_for_ship_id: Some(flagship_id),
                        })
                    } else {
                        Some(AirMission::SectorRecon { center: obj })
                    }
                } else if ship.fighter_flights_left > 0 {
                    Some(AirMission::FighterIntercept {
                        center: flagship_pos,
                        escort_ship_id: Some(flagship_id),
                    })
                } else {
                    None
                };
                if let Some(m) = mission {
                    ord.launch_air_missions.push(m);
                }
            }
        } else if ship.floatplanes_left > 0 {
            let mission = if let Some((eid, _)) = nearest {
                if ord.primary_target.is_some() {
                    AirMission::ArtillerySpotting {
                        target_ship_id: eid,
                        spot_for_ship_id: Some(ship.id),
                    }
                } else {
                    AirMission::SectorRecon { center: obj }
                }
            } else {
                AirMission::SectorRecon { center: obj }
            };
            ord.launch_air_missions.push(mission);
        }

        ship_orders.push(ord);
    }

    TurnOrders {
        ship_orders,
        coordinated_actions,
    }
}

pub fn respond_interrupt(engine: &BattleEngine, side: usize) -> Vec<EmergencyOrder> {
    let view = engine.view_for(side);
    if !view.interrupt_pending_for_me || view.cp == 0 {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut ordered_ships: BTreeSet<u32> = BTreeSet::new();
    let mut budget = view.cp;

    for trigger in &view.my_interrupt_triggers {
        if budget == 0 {
            break;
        }
        match trigger {
            InterruptTrigger::TorpedoWakeSpotted { .. } => {
                if let Some(cap) = view.friendly_ships.iter().find(|s| {
                    s.alive
                        && !s.disengaged
                        && !ordered_ships.contains(&s.id)
                        && s.design.hull.ship_class.is_capital_or_cv()
                        && s.can_emergency_turn_now()
                }) {
                    ordered_ships.insert(cap.id);
                    out.push(EmergencyOrder {
                        ship_id: cap.id,
                        action: EmergencyAction::Turn(TurnCmd::Right),
                    });
                    budget -= 1;
                }
            }
            InterruptTrigger::AmbushedByUnseen { victim_ship_id }
                if !ordered_ships.contains(victim_ship_id) =>
            {
                if let Some(ship) = view.friendly_ships.iter().find(|s| {
                    s.id == *victim_ship_id
                        && s.alive
                        && !s.disengaged
                        && s.smoke_charges_left > 0
                        && !s.smoke_active
                }) {
                    ordered_ships.insert(ship.id);
                    out.push(EmergencyOrder {
                        ship_id: ship.id,
                        action: EmergencyAction::PopSmoke,
                    });
                    budget -= 1;
                }
            }
            _ => {}
        }
    }
    out
}
