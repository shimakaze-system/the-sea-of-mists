//! Lightweight scripted test bot driving end-to-end WEGO + CP interrupt skirmishes.

use som_core::aviation::AirMission;
use som_core::combat::DcPriority;
use som_core::torpedo::TorpedoSpreadMode;
use som_core::{
    BattleEngine, CoordinatedAction, EmergencyAction, EmergencyOrder, Hex, InterruptTrigger,
    ShipClass, ShipOrder, Telegraph, TurnCmd, TurnOrders,
};

pub fn plan_orders(engine: &BattleEngine, side: usize) -> TurnOrders {
    let view = engine.view_for(side);
    let mut ship_orders = Vec::new();
    let mut coordinated_actions = Vec::new();

    let obj = engine.state.objective_hex;
    let nearest_enemy = view.spotted_enemies.first().map(|e| (e.id, e.pos));

    // Try launching a 2-CP coordinated torpedo wall if >= 2 DDs/CLs are within 9 hexes
    if view.cp >= 2 {
        if let Some((eid, epos)) = nearest_enemy {
            let torp_ships: Vec<u32> = view
                .friendly_ships
                .iter()
                .filter(|s| {
                    s.alive
                        && !s.disengaged
                        && s.fire_stacks < 4
                        && s.torpedo_salvos_left > 0
                        && matches!(
                            s.design.hull.ship_class,
                            ShipClass::DD | ShipClass::CL | ShipClass::CA
                        )
                        && s.pos.distance(epos) <= 9
                })
                .map(|s| s.id)
                .take(3)
                .collect();
            if torp_ships.len() >= 2 {
                coordinated_actions.push(CoordinatedAction::TorpedoWall {
                    ship_ids: torp_ships,
                    target_ship_id: eid,
                    pulse: 2,
                });
            }
        }
    }

    for ship in &view.friendly_ships {
        if !ship.alive || ship.disengaged {
            continue;
        }
        let mut ord = ShipOrder::hold(ship.id);
        ord.dc_priority = Some(if ship.fire_stacks >= 2 {
            DcPriority::Fire
        } else if ship.buoyancy / ship.max_buoyancy.max(1.0) < 0.65 {
            DcPriority::Flooding
        } else if ship.rudder_jam_turns > 0 {
            DcPriority::PropulsionAndFc
        } else {
            DcPriority::Balanced
        });

        let goal: Hex = nearest_enemy.map(|(_, p)| p).unwrap_or(obj);
        let dist = ship.pos.distance(goal);
        let desired_bearing = ship.pos.bearing_to(goal);
        let diff = ship.facing.diff_to(desired_bearing);

        // Keep capitals slightly oblique at mid range; DDs close aggressively
        let hold_dist = match ship.design.hull.ship_class {
            ShipClass::BB | ShipClass::BC => 13,
            ShipClass::CV => 18,
            ShipClass::CA => 10,
            ShipClass::CL => 8,
            ShipClass::DD => 5,
        };

        if dist > hold_dist {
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
            if ship.design.hull.ship_class == ShipClass::CV && ship.can_turn_now() {
                // Retreat carrier if enemy closes
                if diff.abs() <= 1 {
                    ord.turn = TurnCmd::Right;
                }
            }
        }

        // Assign best spotted enemy target
        if let Some((eid, epos)) = view
            .spotted_enemies
            .iter()
            .min_by_key(|e| ship.pos.distance(e.pos))
            .map(|e| (e.id, e.pos))
        {
            ord.primary_target = Some(eid);
            if ship.torpedo_salvos_left > 0
                && !ship.design.hull.torpedo_id.is_empty()
                && ship.pos.distance(epos) <= 7
                && ship.design.hull.ship_class == ShipClass::DD
            {
                ord.launch_torpedo = Some((
                    ship.pos.bearing_to(epos),
                    TorpedoSpreadMode::Narrow,
                    2,
                ));
            }
        }

        // Launch recon aircraft early toward center objective
        if ship.recon_flights_left > 0 || ship.floatplanes_left > 0 {
            ord.launch_air = Some(AirMission::SectorRecon { center: obj });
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
    let mut budget = view.cp;

    for trigger in &view.my_interrupt_triggers {
        if budget == 0 {
            break;
        }
        if matches!(trigger, InterruptTrigger::TorpedoWakeSpotted { .. }) {
            if let Some(cap) = view.friendly_ships.iter().find(|s| {
                s.alive
                    && !s.disengaged
                    && s.design.hull.ship_class.is_capital_or_cv()
                    && s.can_turn_now()
            }) {
                out.push(EmergencyOrder {
                    ship_id: cap.id,
                    action: EmergencyAction::Turn(TurnCmd::Right),
                });
                budget -= 1;
            }
        }
    }
    out
}
