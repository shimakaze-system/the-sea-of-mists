//! The Sea of Mists (`som-core`) — headless deterministic WEGO naval wargame rules engine.

pub mod aviation;
pub mod ballistics;
pub mod combat;
pub mod data;
pub mod engine;
pub mod hex;
pub mod json;
pub mod model;
pub mod refit;
pub mod rng;
pub mod spotting;
pub mod toml_lite;
pub mod torpedo;
pub mod weather;

pub use data::{DataRegistry, GunDef, HullDef, ScenarioDef, ShipClass, WeatherKind};
pub use engine::BattleEngine;
pub use hex::{Facing, FiringArc, Hex};
pub use json::ToJson;
pub use model::{
    BattleState, CoordinatedAction, EmergencyAction, EmergencyOrder, InterruptTrigger, Phase,
    PlayerView, PulseEvent, ShipOrder, ShipState, Telegraph, TurnCmd, TurnOrders, CP_CAP,
    CP_INITIAL, CP_PER_TURN,
};
pub use refit::{
    iron_mist_sample_fleet, swift_shadow_sample_fleet, validate_fleet, validate_ship_design,
    RefitError, ShipBlueprintConfig, ValidatedShipDesign,
};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ballistics::{compute_immunity_zone, evaluate_armor_zone, ArmorZoneResult};
    use crate::combat::is_severe_fire_shutdown;
    use crate::data::WeatherKind;
    use crate::weather::forecast_for_side;

    #[test]
    fn reject_ahistorical_420mm_or_381mm_on_dd() {
        let reg = DataRegistry::load_default().unwrap();
        let bad_dd = ShipBlueprintConfig::stock("Monster DD", "DD-01").with_gun("gun_381");
        let err = validate_ship_design(&reg, &bad_dd).unwrap_err();
        assert!(matches!(err, RefitError::CaliberOutOfRange { .. }));
    }

    #[test]
    fn sample_1000tp_fleets_are_legal() {
        let reg = DataRegistry::load_default().unwrap();
        let blue = validate_fleet(&reg, &iron_mist_sample_fleet(), 1000).unwrap();
        let red = validate_fleet(&reg, &swift_shadow_sample_fleet(), 1000).unwrap();
        let blue_tp: u32 = blue.iter().map(|s| s.total_tp).sum();
        let red_tp: u32 = red.iter().map(|s| s.total_tp).sum();
        assert_eq!(blue_tp, 1000);
        assert!(red_tp <= 1000);
    }

    #[test]
    fn bb01_has_immunity_zone_against_381mm_but_bc01_does_not() {
        let reg = DataRegistry::load_default().unwrap();
        let gun = reg.gun("gun_381").unwrap();
        let bb = reg.hull("BB-01").unwrap();
        let bc = reg.hull("BC-01").unwrap();

        let bb_iz = compute_immunity_zone(gun, bb.belt_armor_mm, bb.deck_armor_mm);
        assert!(bb_iz.is_some(), "BB-01 should have an Immunity Zone vs 381mm");
        let (iz_min, iz_max) = bb_iz.unwrap();
        assert!(iz_min >= 10 && iz_max <= 19, "unexpected BB IZ: {iz_min}..={iz_max}");
        assert_eq!(
            evaluate_armor_zone(gun, 5, bb.belt_armor_mm, bb.deck_armor_mm, 0.94),
            ArmorZoneResult::BeltPenetrated
        );
        let bc_iz = compute_immunity_zone(gun, bc.belt_armor_mm, bc.deck_armor_mm);
        assert!(bc_iz.is_none(), "BC-01 should NOT have an Immunity Zone vs 381mm");
    }

    #[test]
    fn weather_forecast_horizon_matches_met_stations() {
        let reg = DataRegistry::load_default().unwrap();
        let sc = reg.scenario("meeting").unwrap();
        assert_eq!(forecast_for_side(&sc.weather_schedule, 1, sc.turn_limit, 0).len(), 1);
        assert_eq!(forecast_for_side(&sc.weather_schedule, 1, sc.turn_limit, 1).len(), 2);
        assert_eq!(forecast_for_side(&sc.weather_schedule, 1, sc.turn_limit, 2).len(), 4);
    }

    #[test]
    fn deterministic_simulation_and_pvp_fog_isolation() {
        let reg = DataRegistry::load_default().unwrap();
        let mut e1 = BattleEngine::new(
            reg.clone(),
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            9999,
        )
        .unwrap();
        let mut e2 = BattleEngine::new(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            9999,
        )
        .unwrap();

        // Blue has 1 met station -> 2 turns forecast; unspotted enemy must NOT appear in view_for(0)
        let v0 = e1.view_for(0);
        assert_eq!(v0.forecast.len(), 2);
        assert!(v0.spotted_enemies.is_empty());
        assert_eq!(v0.cp, CP_INITIAL);

        for eng in [&mut e1, &mut e2] {
            eng.submit_orders(0, TurnOrders::default()).unwrap();
            eng.submit_orders(1, TurnOrders::default()).unwrap();
            while !matches!(eng.phase(), Phase::Planning | Phase::Finished { .. }) {
                if let Phase::InterruptPause { pending_sides, .. } = eng.phase().clone() {
                    for s in 0..2 {
                        if pending_sides[s] {
                            eng.submit_interrupt_orders(s, vec![]).unwrap();
                        }
                    }
                } else {
                    eng.step().unwrap();
                }
            }
        }
        assert_eq!(e1.view_for(0).to_json(), e2.view_for(0).to_json());
        assert_eq!(e1.state.sides[0].cp, CP_CAP); // 3 + 2 = 5 (capped)
    }

    #[test]
    fn rudder_lag_and_severe_fire_shutdown() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            42,
        )
        .unwrap();

        // BB-01 (id 1) has rudder lag 2; DD-01 (id 4) has rudder lag 0
        let bb_start_facing = eng.state.ships[0].facing;
        let dd_start_facing = eng.state.ships[3].facing;
        // Put CA-01 (id 2) in 4-stack Severe Fire shutdown
        eng.state.ships[1].fire_stacks = 4;
        assert!(is_severe_fire_shutdown(eng.state.ships[1].fire_stacks));
        let ca_start_tele = eng.state.ships[1].telegraph;

        let mut blue_orders = TurnOrders::default();
        let mut bb_ord = ShipOrder::hold(1);
        bb_ord.turn = TurnCmd::Right;
        let mut dd_ord = ShipOrder::hold(4);
        dd_ord.turn = TurnCmd::Left;
        let mut ca_ord = ShipOrder::hold(2);
        ca_ord.telegraph = Some(Telegraph::Flank); // must be ignored under 4-stack Severe Fire
        blue_orders.ship_orders = vec![bb_ord, dd_ord, ca_ord];

        eng.submit_orders(0, blue_orders).unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();

        // DD turns immediately; BB still waiting on 2-pulse rudder lag
        assert_eq!(eng.state.ships[3].facing, dd_start_facing.turn_left());
        assert_eq!(eng.state.ships[0].facing, bb_start_facing);
        assert_eq!(eng.state.ships[1].telegraph, ca_start_tele);

        // After pulses 1 & 2, BB completes its delayed 60° turn
        eng.step().unwrap();
        eng.step().unwrap();
        assert_eq!(eng.state.ships[0].facing, bb_start_facing.turn_right());

        // Turn end forces 4-stack burning CA telegraph down 1 step while DC runs
        while !matches!(eng.phase(), Phase::Planning | Phase::Finished { .. }) {
            eng.step().unwrap();
        }
        assert!(eng.state.ships[1].telegraph.as_u8() < ca_start_tele.as_u8());
        assert_eq!(eng.state.weather, WeatherKind::LightMist);
    }

    #[test]
    fn emergency_interrupt_last_order_overwrites_and_respects_turn_interval() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            7,
        )
        .unwrap();

        // Force an InterruptPause at pulse 2 with BB-01 NOT yet ready to turn (pulses_since_turn = 1)
        eng.state.ships[0].pulses_since_turn = 1;
        eng.state.phase = Phase::InterruptPause {
            pulse: 2,
            pending_sides: [true, false],
        };
        let cp_before = eng.state.sides[0].cp;

        // First order: illegal early turn (ignored/not charged); last order overwrites with PopSmoke on DD (id 4)
        // Here we test same-ship overwrite on DD (id 4): ChangeTelegraph overwritten by ShiftFire
        eng.submit_interrupt_orders(
            0,
            vec![
                EmergencyOrder {
                    ship_id: 4,
                    action: EmergencyAction::ChangeTelegraph(Telegraph::Flank),
                },
                EmergencyOrder {
                    ship_id: 4,
                    action: EmergencyAction::ShiftFire(Some(7)),
                },
                EmergencyOrder {
                    ship_id: 1,
                    action: EmergencyAction::Turn(TurnCmd::Left), // blocked by turn interval!
                },
            ],
        )
        .unwrap();

        // DD paid ONLY ONCE (1 CP); BB illegal turn was NOT charged and NOT queued
        assert_eq!(eng.state.sides[0].cp, cp_before - 1);
        assert_eq!(eng.state.ships[3].primary_target, Some(7));
        assert!(eng.state.ships[0].pending_turn.is_none());
    }
}
