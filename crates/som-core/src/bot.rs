//! Shared scripted AI bot driving WEGO turns & emergency interrupts (used by `som-sim` and browser Wasm PvE).

use std::collections::BTreeSet;

use crate::aviation::{AirFlight, AirKind, AirMission};
use crate::combat::DcPriority;
use crate::data::{ShipClass, TimeOfDay, WeatherKind};
use crate::engine::BattleEngine;
use crate::gunnery::{traverse_delay_pulses, TurretStatus, TurretTrainedSide};
use crate::hex::{Dir12, Facing, FiringArc, Hex};
use crate::model::{
    CoordinatedAction, EmergencyAction, EmergencyOrder, InterruptTrigger, ShipOrder, ShipState,
    SpottedEnemyView, Telegraph, TurnCmd, TurnOrders,
};
use crate::terrain::{is_shoal_restricted, GunneryLineResult};
use crate::torpedo::{
    movement_pulses, TorpedoLaunchOrder, TorpedoSalvoMode, TorpedoSpeedSetting, TorpedoSpreadMode,
};

fn bot_can_turn_with_telegraph(ship: &ShipState, eff_tel: Telegraph) -> bool {
    let mut interval = ship.design.hull.turn_interval_pulses;
    let sev_pen = ship.design.severe_turn_penalty_pulses;
    let buoy_ratio = ship.buoyancy / ship.max_buoyancy.max(1.0);
    let flank_pen = eff_tel == Telegraph::Flank && ship.design.hull.ship_class != ShipClass::DD;
    if buoy_ratio < 0.35 || flank_pen {
        interval = interval.saturating_add(sev_pen);
    }
    if ship.rudder_damaged_turns > 0 {
        interval = interval.saturating_add(sev_pen);
    }
    ship.alive
        && !ship.disengaged
        && ship.fire_stacks < 4
        && eff_tel != Telegraph::Stop
        && eff_tel.speed_hex(ship.effective_max_speed()) > 0
        && ship.rudder_jam_turns == 0
        && ship.collision_stun_pulses == 0
        && ship.pending_turn.is_none()
        && ship.pulses_since_turn >= interval
}

fn choose_main_gun_target(
    engine: &BattleEngine,
    ship: &ShipState,
    spotted_enemies: &[SpottedEnemyView],
) -> Option<u32> {
    let Ok(gun) = engine.reg.gun(&ship.design.main_gun_id) else {
        return None;
    };
    let mut scored: Vec<(f64, u32)> = Vec::new();
    for e in spotted_enemies {
        let d = ship.pos.distance(e.pos);
        if d == 0 || d > gun.max_range_hex {
            continue;
        }
        let gline = engine.state.terrain.gunnery_line(ship.pos, e.pos);
        match gline {
            GunneryLineResult::BlockedByHighIsland => continue,
            GunneryLineResult::LowIslandIndirect
                if ship.design.hull.ship_class == ShipClass::DD =>
            {
                continue;
            }
            _ => {}
        }
        let mut score = 0.0f64;
        // Preserve hard-won straddle bonus instead of thrashing to a slightly closer DD.
        if ship.straddle_target == Some(e.id) && ship.straddle_bonus > 0.0 {
            score += 40.0 + ship.straddle_bonus * 250.0;
        }
        if ship.primary_target == Some(e.id) {
            score += 12.0;
        }
        let arc = FiringArc::from_relative(ship.facing, ship.pos.bearing_to(e.pos));
        if matches!(arc, FiringArc::Port | FiringArc::Starboard) {
            score += 10.0;
        }
        let desired = TurretTrainedSide::from_arc(arc);
        let mut bearing_total = 0usize;
        let mut ready_count = 0usize;
        let mut swap_count = 0usize;
        for t in &ship.main_turrets {
            if t.status == TurretStatus::Operational && t.mount.can_fire_arc(arc) {
                bearing_total += 1;
                let delay = traverse_delay_pulses(gun.caliber_mm, t.trained_side, desired);
                if t.trained_side == desired || delay == 0 {
                    ready_count += 1;
                } else {
                    swap_count += 1;
                }
            }
        }
        if bearing_total > 0 {
            let ready_ratio = ready_count as f64 / bearing_total as f64;
            score += 20.0 * ready_ratio;
            if swap_count > ready_count {
                score -= 18.0;
            }
        }
        score += match ship.design.hull.ship_class {
            ShipClass::BB | ShipClass::BC => match e.ship_class {
                ShipClass::BB | ShipClass::BC | ShipClass::CV => 25.0,
                ShipClass::CA => 15.0,
                ShipClass::CL => 5.0,
                ShipClass::DD => {
                    if d <= 6 {
                        20.0
                    } else {
                        -15.0
                    }
                }
                ShipClass::Merchant => 2.0,
            },
            ShipClass::CA | ShipClass::CL => match e.ship_class {
                ShipClass::DD | ShipClass::CL | ShipClass::CA | ShipClass::CV => 20.0,
                ShipClass::BB | ShipClass::BC => 5.0,
                ShipClass::Merchant => 8.0,
            },
            ShipClass::DD => match e.ship_class {
                ShipClass::DD | ShipClass::CL | ShipClass::Merchant | ShipClass::CV => 20.0,
                ShipClass::CA | ShipClass::BB | ShipClass::BC => 5.0,
            },
            _ => 0.0,
        };
        score += (gun.max_range_hex.saturating_sub(d) as f64) * 1.5;
        if e.visible_fire {
            score += 8.0;
        }
        if gline == GunneryLineResult::LowIslandIndirect {
            score -= 12.0;
        }
        scored.push((score, e.id));
    }
    scored.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    scored.first().map(|x| x.1)
}

pub fn plan_orders(engine: &BattleEngine, side: usize) -> TurnOrders {
    let view = engine.view_for(side);
    let mut ship_orders = Vec::new();
    let mut coordinated_actions = Vec::new();

    let obj = view.objective_hex;
    let mid_row = engine.state.map_height / 2;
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

    // Use 1 CP EmergencyDcPush only for real active hazards/crises; exclude wall ships and avoid disarming straddle-locked ships.
    let planned_cp: u32 = coordinated_actions.iter().map(CoordinatedAction::cp_cost).sum();
    if view.cp.saturating_sub(planned_cp) >= 1 {
        let urgent = view
            .friendly_ships
            .iter()
            .filter(|s| {
                s.alive && !s.disengaged && !s.is_merchant && !wall_ship_ids.contains(&s.id)
            })
            .filter_map(|s| {
                let has_active_hazard = s.fire_stacks > 0
                    || s.burning_zone_count() > 0
                    || s.flooding_severity > 0
                    || s.rudder_jam_turns > 0
                    || s.rudder_damaged_turns > 0
                    || s.boiler_damage_turns > 0
                    || s.fc_damage_turns > 0
                    || s.flight_deck_damaged_turns > 0
                    || s.main_turrets
                        .iter()
                        .any(|t| matches!(t.status, TurretStatus::Jammed { .. }))
                    || s.secondary_battery.port.jammed > 0
                    || s.secondary_battery.starboard.jammed > 0;
                if !has_active_hazard {
                    return None;
                }
                let struct_r = s.structure / s.max_structure.max(1.0);
                let buoy_r = s.buoyancy / s.max_buoyancy.max(1.0);
                let mag_fire = (s.fire_zones[0] && s.has_fore_turrets())
                    || (s.fire_zones[3] && s.has_aft_turrets());
                let critical = s.fire_stacks >= 3
                    || s.flooding_severity >= 3
                    || (s.flooding_severity > 0 && buoy_r < 0.40)
                    || ((s.fire_stacks > 0 || s.flooding_severity > 0) && struct_r < 0.40);
                let severe = critical
                    || (s.flooding_severity >= 2 && buoy_r < 0.55)
                    || (s.fire_stacks >= 2 && struct_r < 0.45)
                    || (s.fire_stacks >= 2 && mag_fire && struct_r < 0.65);
                if !severe || (!critical && s.straddle_bonus >= 0.08) {
                    return None;
                }
                let urgency = (
                    u8::from(critical),
                    s.fire_stacks + s.flooding_severity,
                    ((1.0 - struct_r.min(buoy_r)) * 100.0) as u32,
                );
                Some((urgency, s.id))
            })
            .max_by_key(|(u, _)| *u);
        if let Some((_, urgent_id)) = urgent {
            coordinated_actions.push(CoordinatedAction::EmergencyDcPush { ship_id: urgent_id });
        }
    }

    // Track active airborne missions so we don't duplicate spotting, CAP, or blind recon sectors.
    let mut active_floatplane_ships: BTreeSet<u32> = BTreeSet::new();
    let mut covered_spots: BTreeSet<(u32, u32)> = BTreeSet::new();
    let mut covered_recon_hexes: Vec<Hex> = Vec::new();
    let mut has_active_cap = false;
    let mut has_active_recon = false;
    for f in &view.friendly_flights {
        if !f.active || matches!(f.mission, AirMission::ReturnToCarrier) {
            continue;
        }
        if f.is_floatplane {
            active_floatplane_ships.insert(f.home_ship_id);
        }
        match f.mission {
            AirMission::ArtillerySpotting {
                target_ship_id,
                spot_for_ship_id,
            } => {
                let ben = spot_for_ship_id.unwrap_or(f.home_ship_id);
                covered_spots.insert((ben, target_ship_id));
            }
            AirMission::SectorRecon { center } => {
                has_active_recon = true;
                covered_recon_hexes.push(center);
            }
            AirMission::FighterIntercept { .. } => {
                has_active_cap = true;
            }
            _ => {}
        }
    }

    let illum_ok = (view.time_of_day != TimeOfDay::Day || view.weather == WeatherKind::Night)
        && view.weather != WeatherKind::DenseFog;
    let mut fired_star_shell_this_turn = false;

    for ship in &view.friendly_ships {
        if !ship.alive || ship.disengaged {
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

        // Blue-Bot Convoy merchant autopilot: Half speed East, alternating Facing(1)/Facing(2) row-stabilized, avoiding islands & shoals.
        if ship.is_merchant {
            let max_delta = 1;
            ord.telegraph = Some(Telegraph::Half);
            let eff_tel = ship.telegraph.step_toward(Telegraph::Half, max_delta);
            let (_, cur_row) = ship.pos.to_offset();
            let preferred_east = if cur_row > mid_row {
                Facing::new(1) // NE
            } else if cur_row < mid_row {
                Facing::new(2) // SE
            } else if engine.state.turn % 2 == 0 {
                Facing::new(1)
            } else {
                Facing::new(2)
            };
            let is_bad_merchant = |h: Hex| {
                let is_east_exit = h.q >= engine.state.map_width;
                if is_east_exit {
                    return false;
                }
                !h.in_bounds(engine.state.map_width, engine.state.map_height)
                    || engine.state.terrain.is_island(h)
                    || engine.state.terrain.is_shoal(h)
            };
            let ahead_blocked = (1..=2).any(|step| {
                let mut h = ship.pos;
                for _ in 0..step {
                    h = h.step(ship.facing);
                }
                is_bad_merchant(h)
            });
            if bot_can_turn_with_telegraph(ship, eff_tel) {
                if ahead_blocked {
                    let left_ok = !is_bad_merchant(ship.pos.step(ship.facing.turn_left()));
                    let right_ok = !is_bad_merchant(ship.pos.step(ship.facing.turn_right()));
                    let diff = ship.facing.diff_to(preferred_east);
                    ord.turn = match (left_ok, right_ok) {
                        (true, false) => TurnCmd::Left,
                        (false, true) => TurnCmd::Right,
                        _ => if diff >= 0 { TurnCmd::Right } else { TurnCmd::Left },
                    };
                } else {
                    let diff = ship.facing.diff_to(preferred_east);
                    let target_f = if diff > 0 {
                        ship.facing.turn_right()
                    } else if diff < 0 {
                        ship.facing.turn_left()
                    } else {
                        ship.facing
                    };
                    if target_f != ship.facing && !is_bad_merchant(ship.pos.step(target_f)) {
                        ord.turn = if diff > 0 {
                            TurnCmd::Right
                        } else {
                            TurnCmd::Left
                        };
                    }
                }
            }
            ship_orders.push(ord);
            continue;
        }

        let nearest = view
            .spotted_enemies
            .iter()
            .min_by_key(|e| ship.pos.distance(e.pos))
            .map(|e| (e.id, e.pos));
        let primary_tgt = choose_main_gun_target(engine, ship, &view.spotted_enemies);
        let primary_pos = primary_tgt.and_then(|pid| {
            view.spotted_enemies
                .iter()
                .find(|e| e.id == pid)
                .map(|e| e.pos)
        });
        let nearest_cue = view
            .contact_cues
            .iter()
            .min_by_key(|c| ship.pos.distance(c.cue_center))
            .map(|c| c.cue_center);

        let mut goal: Hex = primary_pos
            .or_else(|| nearest.map(|(_, p)| p))
            .or(nearest_cue)
            .unwrap_or(obj);
        let mut hold_dist = match ship.design.hull.ship_class {
            ShipClass::BB | ShipClass::BC => 13,
            ShipClass::CV => 18,
            ShipClass::CA => 10,
            ShipClass::CL => 8,
            ShipClass::DD => 5,
            ShipClass::Merchant => 1,
        };
        let mut cruise_telegraph = Telegraph::Full;
        let mut close_telegraph = Telegraph::Half;
        let mut force_orbit_center: Option<Hex> = None;

        match ship.ai_directive {
            crate::model::AiDirective::Standard => {}
            crate::model::AiDirective::PatrolArea { center, radius } => {
                let engage_pos = primary_pos
                    .or_else(|| nearest.map(|(_, p)| p))
                    .or(nearest_cue);
                let engage_range = radius.max(0) as u32 + 8;
                if let Some(epos) = engage_pos {
                    if epos.distance(center) <= engage_range {
                        goal = epos;
                    } else {
                        goal = center;
                        cruise_telegraph = Telegraph::Half;
                        if ship.pos.distance(center) <= 1 {
                            force_orbit_center = Some(center);
                        }
                    }
                } else {
                    goal = center;
                    cruise_telegraph = Telegraph::Half;
                    if ship.pos.distance(center) <= 1 {
                        force_orbit_center = Some(center);
                    }
                }
            }
            crate::model::AiDirective::DefendArea { center, radius } => {
                let rad = radius.max(0) as u32;
                if ship.pos.distance(center) > rad {
                    goal = center;
                    hold_dist = 1;
                    cruise_telegraph = Telegraph::Full;
                } else if let Some(epos) = primary_pos.or_else(|| nearest.map(|(_, p)| p)) {
                    if epos.distance(center) <= rad + 1 {
                        goal = epos;
                    } else {
                        goal = center;
                        cruise_telegraph = Telegraph::Half;
                    }
                } else {
                    goal = center;
                    cruise_telegraph = Telegraph::Half;
                }
            }
            crate::model::AiDirective::RushFlagship => {
                hold_dist = 2;
                cruise_telegraph = if ship.design.hull.ship_class == ShipClass::DD {
                    Telegraph::Flank
                } else {
                    Telegraph::Full
                };
                close_telegraph = Telegraph::Full;
                goal = primary_pos
                    .or_else(|| nearest.map(|(_, p)| p))
                    .or(nearest_cue)
                    .unwrap_or_else(|| {
                        let fallback_col = if side == 1 { 6 } else { engine.state.map_width - 7 };
                        Hex::from_offset(fallback_col.clamp(2, engine.state.map_width - 3), mid_row)
                    });
            }
            crate::model::AiDirective::EscapeToZone { target, radius } => {
                goal = target;
                hold_dist = radius.max(0) as u32;
                cruise_telegraph = if ship.design.hull.ship_class == ShipClass::DD {
                    Telegraph::Flank
                } else {
                    Telegraph::Full
                };
                close_telegraph = Telegraph::Full;
                if ship.smoke_charges_left > 0
                    && !ship.smoke_active
                    && !view.spotted_enemies.is_empty()
                {
                    ord.emit_smoke = Some(true);
                }
            }
        }

        let dist = ship.pos.distance(goal);
        let desired_bearing = ship.pos.bearing_to(goal);
        let diff = ship.facing.diff_to(desired_bearing);

        let restricted_shoal = is_shoal_restricted(ship.design.hull.ship_class);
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
        let max_delta = if ship.design.hull.ship_class == ShipClass::DD {
            2
        } else {
            1
        };

        if on_shoal {
            ord.telegraph = Some(Telegraph::Slow);
            let eff_tel = ship.telegraph.step_toward(Telegraph::Slow, max_delta);
            if bot_can_turn_with_telegraph(ship, eff_tel) {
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
            let eff_tel = ship.telegraph.step_toward(Telegraph::Half, max_delta);
            if bot_can_turn_with_telegraph(ship, eff_tel) {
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
        } else if force_orbit_center.is_some() {
            ord.telegraph = Some(Telegraph::Half);
            let eff_tel = ship.telegraph.step_toward(Telegraph::Half, max_delta);
            if bot_can_turn_with_telegraph(ship, eff_tel) {
                let right_h = ship.pos.step(ship.facing.turn(1));
                ord.turn = if !is_bad(right_h) {
                    TurnCmd::Right
                } else {
                    TurnCmd::Left
                };
            }
        } else if dist > hold_dist {
            ord.telegraph = Some(cruise_telegraph);
            let eff_tel = ship.telegraph.step_toward(cruise_telegraph, max_delta);
            if bot_can_turn_with_telegraph(ship, eff_tel) {
                if diff > 0 {
                    ord.turn = TurnCmd::Right;
                } else if diff < 0 {
                    ord.turn = TurnCmd::Left;
                }
            }
        } else {
            ord.telegraph = Some(close_telegraph);
        }

        if let Some(pid) = primary_tgt {
            ord.primary_target = Some(pid);
        } else if let Some((eid, _)) = nearest {
            ord.primary_target = Some(eid);
        }
        if let Some((_, epos)) = nearest {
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
            let eff_tel = ord
                .telegraph
                .map(|t| ship.telegraph.step_toward(t, max_delta))
                .unwrap_or(ship.telegraph);
            let turn_accepted = ord.turn != TurnCmd::None && bot_can_turn_with_telegraph(ship, eff_tel);
            let launch_pulse: Option<u8> = if let Some((_, rem)) = ship.pending_turn {
                let p = rem.max(1).saturating_add(1);
                if p <= 6 { Some(p) } else { None }
            } else if turn_accepted {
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
                && ship.collision_stun_pulses == 0
                && ship.rudder_jam_turns == 0
                && launch_pulse.is_some()
                && matches!(eff_tel, Telegraph::Half | Telegraph::Full);
            if can_cv_launch {
                let flagship_ship = view
                    .friendly_ships
                    .iter()
                    .find(|s| s.is_flagship && s.alive && !s.disengaged && !s.is_merchant);
                let flagship_id = flagship_ship.map(|s| s.id).unwrap_or(ship.id);
                let flagship_pos = flagship_ship.map(|s| s.pos).unwrap_or(ship.pos);
                let can_torp = ship.torpedo_flights_left > 0
                    && AirFlight::can_operate_in(
                        view.weather,
                        view.time_of_day,
                        AirKind::Torpedo,
                        false,
                    );
                let can_recon = ship.recon_flights_left > 0
                    && AirFlight::can_operate_in(
                        view.weather,
                        view.time_of_day,
                        AirKind::Recon,
                        false,
                    );
                let can_cap = ship.fighter_flights_left > 0
                    && AirFlight::can_operate_in(
                        view.weather,
                        view.time_of_day,
                        AirKind::Fighter,
                        false,
                    );
                let recon_goal = view
                    .contact_cues
                    .iter()
                    .filter(|c| covered_recon_hexes.iter().all(|h| h.distance(c.cue_center) > 4))
                    .min_by_key(|c| ship.pos.distance(c.cue_center))
                    .map(|c| c.cue_center)
                    .unwrap_or(obj);
                let recon_goal_uncovered =
                    covered_recon_hexes.iter().all(|h| h.distance(recon_goal) > 4);

                let mission = if view.spotted_enemies.is_empty() {
                    if can_recon && !has_active_recon && recon_goal_uncovered {
                        has_active_recon = true;
                        covered_recon_hexes.push(recon_goal);
                        Some(AirMission::SectorRecon { center: recon_goal })
                    } else if can_cap && !has_active_cap {
                        has_active_cap = true;
                        Some(AirMission::FighterIntercept {
                            center: flagship_pos,
                            escort_ship_id: Some(flagship_id),
                        })
                    } else if can_recon && recon_goal_uncovered {
                        covered_recon_hexes.push(recon_goal);
                        Some(AirMission::SectorRecon { center: recon_goal })
                    } else {
                        None
                    }
                } else {
                    let strike_target = view
                        .spotted_enemies
                        .iter()
                        .filter(|e| ship.pos.distance(e.pos) <= 22)
                        .min_by_key(|e| {
                            let prio = match e.ship_class {
                                ShipClass::BB | ShipClass::BC | ShipClass::CV => 0u8,
                                ShipClass::CA => 1u8,
                                ShipClass::CL => 2u8,
                                _ => 3u8,
                            };
                            (prio, ship.pos.distance(e.pos), e.id)
                        })
                        .map(|e| e.id);
                    if can_torp && strike_target.is_some() {
                        strike_target.map(|eid| AirMission::TorpedoHarassment { target_ship_id: eid })
                    } else if can_cap && !has_active_cap {
                        has_active_cap = true;
                        Some(AirMission::FighterIntercept {
                            center: flagship_pos,
                            escort_ship_id: Some(flagship_id),
                        })
                    } else if can_recon {
                        let spot_tid = primary_tgt
                            .or_else(|| nearest.map(|(eid, _)| eid))
                            .filter(|&eid| !covered_spots.contains(&(flagship_id, eid)));
                        if let Some(eid) = spot_tid {
                            covered_spots.insert((flagship_id, eid));
                            Some(AirMission::ArtillerySpotting {
                                target_ship_id: eid,
                                spot_for_ship_id: Some(flagship_id),
                            })
                        } else if recon_goal_uncovered {
                            covered_recon_hexes.push(recon_goal);
                            Some(AirMission::SectorRecon { center: recon_goal })
                        } else {
                            None
                        }
                    } else if can_cap {
                        has_active_cap = true;
                        Some(AirMission::FighterIntercept {
                            center: flagship_pos,
                            escort_ship_id: Some(flagship_id),
                        })
                    } else {
                        None
                    }
                };
                if let Some(m) = mission {
                    ord.launch_air_missions.push(m);
                }
            }
        } else if ship.floatplanes_left > 0
            && ship.design.catapults > 0
            && !ship.catapult_destroyed()
            && ship.flight_deck_damaged_turns == 0
            && ship.collision_stun_pulses == 0
            && !active_floatplane_ships.contains(&ship.id)
            && AirFlight::can_operate_in(view.weather, view.time_of_day, AirKind::Recon, true)
        {
            let max_gun_range = engine
                .reg
                .gun(&ship.design.main_gun_id)
                .map(|g| g.max_range_hex)
                .unwrap_or(0);
            let spot_candidate = ord.primary_target.filter(|&tid| {
                !covered_spots.contains(&(ship.id, tid))
                    && view
                        .spotted_enemies
                        .iter()
                        .any(|e| e.id == tid && ship.pos.distance(e.pos) <= max_gun_range)
            });
            let cue_candidate = view
                .contact_cues
                .iter()
                .filter(|c| covered_recon_hexes.iter().all(|h| h.distance(c.cue_center) > 4))
                .min_by_key(|c| ship.pos.distance(c.cue_center))
                .map(|c| c.cue_center);
            let mission = if let Some(tid) = spot_candidate {
                covered_spots.insert((ship.id, tid));
                Some(AirMission::ArtillerySpotting {
                    target_ship_id: tid,
                    spot_for_ship_id: Some(ship.id),
                })
            } else if let Some(cue_hex) = cue_candidate {
                covered_recon_hexes.push(cue_hex);
                Some(AirMission::SectorRecon { center: cue_hex })
            } else if nearest.is_none() && covered_recon_hexes.iter().all(|h| h.distance(obj) > 4) {
                covered_recon_hexes.push(obj);
                Some(AirMission::SectorRecon { center: obj })
            } else {
                None
            };
            if let Some(m) = mission {
                active_floatplane_ships.insert(ship.id);
                ord.launch_air_missions.push(m);
            }
        }

        ship_orders.push(ord);
    }

    TurnOrders {
        ship_orders,
        coordinated_actions,
    }
}

fn project_torpedo_danger(
    engine: &BattleEngine,
    ship: &ShipState,
    torps: &[crate::model::SpottedTorpedoView],
    action: &EmergencyAction,
    start_pulse: u8,
) -> (u32, u32, bool) {
    // Returns (min_dist_to_any_torp, worst_aspect_deg_when_close, terrain_ok)
    let mut sim_pos = ship.pos;
    let mut sim_facing = ship.facing;
    let mut sim_tel = ship.telegraph;
    let mut sim_pending = ship.pending_turn;
    match *action {
        EmergencyAction::Turn(cmd) if cmd != TurnCmd::None => {
            let lag = ship.design.hull.rudder_lag_pulses;
            if lag == 0 {
                sim_facing = match cmd {
                    TurnCmd::Left => sim_facing.turn_left(),
                    TurnCmd::Right => sim_facing.turn_right(),
                    TurnCmd::None => sim_facing,
                };
                sim_pending = None;
            } else {
                sim_pending = Some((cmd, lag));
            }
        }
        EmergencyAction::ChangeTelegraph(tgt) => {
            sim_tel = sim_tel.step_toward(tgt, 1);
        }
        _ => {}
    }
    let sim_speed = sim_tel.speed_hex(ship.effective_max_speed());
    let restricted = is_shoal_restricted(ship.design.hull.ship_class);
    let mut torp_states: Vec<(Hex, Dir12, u8, u8, bool)> = torps
        .iter()
        .map(|t| (t.pos, t.dir, t.step_parity, t.speed_hex_per_turn, true))
        .collect();
    let mut min_dist = u32::MAX;
    let mut worst_aspect = 0u32;
    let mut terrain_ok = true;
    // Interrupt pauses after movement on start_pulse, so projection begins at the next sub-pulse.
    let mut p = (start_pulse % 6) + 1;

    for _ in 0..6 {
        if let Some((cmd, rem)) = sim_pending {
            if rem <= 1 {
                sim_facing = match cmd {
                    TurnCmd::Left => sim_facing.turn_left(),
                    TurnCmd::Right => sim_facing.turn_right(),
                    TurnCmd::None => sim_facing,
                };
                sim_pending = None;
            } else {
                sim_pending = Some((cmd, rem - 1));
            }
        }
        if sim_speed > 0 && movement_pulses(sim_speed).contains(&p) {
            let next = sim_pos.step(sim_facing);
            if !next.in_bounds(engine.state.map_width, engine.state.map_height)
                || engine.state.terrain.is_island(next)
                || (restricted && engine.state.terrain.is_shoal(next))
            {
                terrain_ok = false;
            } else {
                sim_pos = next;
            }
        }
        // Step 2b check: ship stepped onto torpedo hex before torpedo advances
        for ts in &torp_states {
            if !ts.4 {
                continue;
            }
            let d = sim_pos.distance(ts.0);
            if d < min_dist {
                min_dist = d;
                worst_aspect = ts.1.impact_aspect_deg(sim_facing);
            } else if d == min_dist {
                worst_aspect = worst_aspect.max(ts.1.impact_aspect_deg(sim_facing));
            }
        }
        // Step 4 check: torpedo advances
        for ts in &mut torp_states {
            if !ts.4 {
                continue;
            }
            if movement_pulses(ts.3).contains(&p) {
                let next_t = ts.1.step_hex(ts.0, ts.2);
                ts.2 ^= 1;
                if !next_t.in_bounds(engine.state.map_width, engine.state.map_height)
                    || engine.state.terrain.kind_at(next_t) != crate::terrain::TerrainKind::DeepWater
                {
                    ts.4 = false;
                    continue;
                }
                ts.0 = next_t;
            }
            let d = sim_pos.distance(ts.0);
            if d < min_dist {
                min_dist = d;
                worst_aspect = ts.1.impact_aspect_deg(sim_facing);
            } else if d == min_dist {
                worst_aspect = worst_aspect.max(ts.1.impact_aspect_deg(sim_facing));
            }
        }
        p = (p % 6) + 1;
    }
    (min_dist, worst_aspect, terrain_ok)
}

pub fn respond_interrupt(engine: &BattleEngine, side: usize) -> Vec<EmergencyOrder> {
    let view = engine.view_for(side);
    if !view.interrupt_pending_for_me || view.cp == 0 {
        return Vec::new();
    }
    let start_pulse = match engine.state.phase {
        crate::model::Phase::InterruptPause { pulse, .. } => pulse,
        _ => 1,
    };
    let mut out = Vec::new();
    let mut ordered_ships: BTreeSet<u32> = BTreeSet::new();
    let mut budget = view.cp;

    for trigger in &view.my_interrupt_triggers {
        if budget == 0 {
            break;
        }
        match trigger {
            InterruptTrigger::TorpedoWakeSpotted { .. } => {
                if view.spotted_torpedo_details.is_empty() {
                    continue;
                }
                let threatened: Option<(&ShipState, EmergencyAction)> = view
                    .friendly_ships
                    .iter()
                    .filter(|s| {
                        s.alive
                            && !s.disengaged
                            && !s.is_merchant
                            && !ordered_ships.contains(&s.id)
                            && s.emergency_used_pulse != Some(start_pulse)
                            && s.collision_stun_pulses == 0
                            && s.fire_stacks < 4
                            && !s.dc_boost_this_turn
                    })
                    .filter_map(|s| {
                        let base = project_torpedo_danger(
                            engine,
                            s,
                            &view.spotted_torpedo_details,
                            &EmergencyAction::Turn(TurnCmd::None),
                            start_pulse,
                        );
                        if base.0 > 1 {
                            return None;
                        }
                        let mut candidates: Vec<EmergencyAction> = Vec::new();
                        if s.can_emergency_turn_now() {
                            candidates.push(EmergencyAction::Turn(TurnCmd::Left));
                            candidates.push(EmergencyAction::Turn(TurnCmd::Right));
                        }
                        if !s.emergency_telegraph_used_turn {
                            if s.telegraph > Telegraph::Stop {
                                candidates.push(EmergencyAction::ChangeTelegraph(Telegraph::Slow));
                            }
                            if s.telegraph > Telegraph::Slow {
                                candidates.push(EmergencyAction::ChangeTelegraph(Telegraph::Stop));
                            }
                            if s.telegraph < Telegraph::Full {
                                candidates.push(EmergencyAction::ChangeTelegraph(Telegraph::Full));
                            } else if s.telegraph < Telegraph::Flank {
                                candidates.push(EmergencyAction::ChangeTelegraph(Telegraph::Flank));
                            }
                        }
                        let base_score = (base.0 as i32) * 100 - (base.1 as i32);
                        let best = candidates
                            .into_iter()
                            .filter_map(|act| {
                                let res = project_torpedo_danger(
                                    engine,
                                    s,
                                    &view.spotted_torpedo_details,
                                    &act,
                                    start_pulse,
                                );
                                if !res.2 {
                                    return None;
                                }
                                let score = (res.0 as i32) * 100 - (res.1 as i32);
                                (score > base_score).then_some((score, act))
                            })
                            .max_by_key(|(sc, _)| *sc)?;
                        let ship_prio = if s.design.hull.ship_class.is_capital_or_cv() {
                            2u8
                        } else {
                            1u8
                        };
                        Some(((ship_prio, 2u8.saturating_sub(base.0 as u8), best.0), s, best.1))
                    })
                    .max_by_key(|(prio, _, _)| *prio)
                    .map(|(_, s, act)| (s, act));
                if let Some((ship, action)) = threatened {
                    ordered_ships.insert(ship.id);
                    out.push(EmergencyOrder {
                        ship_id: ship.id,
                        action,
                    });
                    budget -= 1;
                }
            }
            InterruptTrigger::NewEnemySpotted { enemy_ship_id, .. }
                if budget >= 2 && view.cp >= 3 =>
            {
                let Some(enemy) = view.spotted_enemies.iter().find(|e| e.id == *enemy_ship_id) else {
                    continue;
                };
                if let Some((dd, bear)) = view.friendly_ships.iter().find_map(|s| {
                    if !s.alive
                        || s.disengaged
                        || s.is_merchant
                        || s.design.hull.ship_class != ShipClass::DD
                        || ordered_ships.contains(&s.id)
                        || s.emergency_used_pulse == Some(start_pulse)
                        || s.collision_stun_pulses > 0
                        || s.dc_boost_this_turn
                        || s.fire_stacks >= 4
                        || s.pos.distance(enemy.pos) > 6
                    {
                        return None;
                    }
                    let bear = Dir12::from_bearing(s.pos, enemy.pos);
                    let ready = s
                        .torpedo_mounts
                        .iter()
                        .any(|m| m.loaded && m.kind.can_fire_dir(s.facing, bear));
                    ready.then_some((s, bear))
                }) {
                    ordered_ships.insert(dd.id);
                    out.push(EmergencyOrder {
                        ship_id: dd.id,
                        action: EmergencyAction::EmergencyTorpedo {
                            dir: bear,
                            mode: TorpedoSpreadMode::Narrow,
                            speed_setting: TorpedoSpeedSetting::Standard,
                        },
                    });
                    budget = budget.saturating_sub(2);
                }
            }
            _ => {}
        }
    }
    out
}
