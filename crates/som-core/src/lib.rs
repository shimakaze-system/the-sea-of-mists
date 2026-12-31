//! The Sea of Mists (`som-core`) — headless deterministic WEGO naval wargame rules engine.

pub mod aviation;
pub mod ballistics;
pub mod bot;
pub mod campaign;
pub mod combat;
pub mod data;
pub mod engine;
pub mod gunnery;
pub mod hex;
pub mod json;
pub mod model;
pub mod refit;
pub mod rng;
pub mod spotting;
pub mod terrain;
pub mod toml_lite;
pub mod torpedo;
pub mod weather;

pub use campaign::{
    validate_campaign_fleet, CampaignDef, CampaignShipSlot, CampaignStageDef, CampaignStageRules,
    CampaignValidationError,
};
pub use combat::{FireZone, HullZone, ZoneAppearance};
pub use data::{
    DataRegistry, GunDef, HullDef, ScenarioDef, ScenarioMode, ShipClass, TimeOfDay, WeatherKind,
};
pub use terrain::{GunneryLineResult, TerrainKind, TerrainMap};
pub use engine::{BattleEngine, EngineSnapshot};
pub use hex::{DepthLayer, Facing, FiringArc, Hex};
pub use json::ToJson;
pub use model::{
    BattleState, CoordinatedAction, CpChangeReason, CpStatusSummary, EmergencyAction,
    EmergencyOrder, GodView, InterruptTrigger, LogEventPayload, Phase, PlayerView, PulseEvent,
    ScheduledTorpedo, SearchlightBeamView, ShipOrder, ShipState, SpottedTorpedoView,
    StarShellZone, Telegraph, TurnCmd, TurnOrders, VpBreakdownSideView, VpCrippledEntry,
    VpSunkEntry, CP_BASE_CAP, CP_CAP, CP_INITIAL, CP_INTEL_REWARD_CAP_PER_TURN, CP_PER_TURN,
    CP_RADIO_CAP_BONUS,
};
pub use refit::{
    iron_mist_sample_fleet, km_raider_squadron_fleet, mn_force_de_raid_fleet,
    swift_shadow_sample_fleet, validate_fleet, validate_ship_design, ArmorScheme,
    CvAirWingConfig, PropulsionPackage, RefitError, SecondaryPackage, ShipBlueprintConfig,
    TorpedoPackage, ValidatedShipDesign, BLUEPRINT_SCHEMA_VERSION,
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
        let bad_dd =
            ShipBlueprintConfig::stock("Monster DD", "dd_v_and_w").with_gun("gun_381_rn");
        let err = validate_ship_design(&reg, &bad_dd).unwrap_err();
        assert!(matches!(err, RefitError::CaliberOutOfRange { .. }));
    }

    #[test]
    fn sample_1000tp_fleets_are_legal() {
        let reg = DataRegistry::load_default().unwrap();
        let blue = validate_fleet(&reg, &iron_mist_sample_fleet(), 1000).unwrap();
        let red = validate_fleet(&reg, &swift_shadow_sample_fleet(), 1000).unwrap();
        let usn = validate_fleet(&reg, &crate::refit::usn_battle_fleet(), 1000).unwrap();
        let blue_tp: u32 = blue.iter().map(|s| s.total_tp).sum();
        let red_tp: u32 = red.iter().map(|s| s.total_tp).sum();
        let usn_tp: u32 = usn.iter().map(|s| s.total_tp).sum();
        assert_eq!(blue_tp, 1000);
        assert_eq!(red_tp, 995);
        assert!(usn_tp <= 1000);
    }

    #[test]
    fn german_and_french_600tp_presets_validate_and_battle() {
        let reg = DataRegistry::load_default().unwrap();
        let km_cfg = km_raider_squadron_fleet();
        let mn_cfg = mn_force_de_raid_fleet();
        let km = validate_fleet(&reg, &km_cfg, 600).unwrap();
        let mn = validate_fleet(&reg, &mn_cfg, 600).unwrap();
        let km_tp: u32 = km.iter().map(|s| s.total_tp).sum();
        let mn_tp: u32 = mn.iter().map(|s| s.total_tp).sum();
        assert_eq!(km_tp, 600);
        assert_eq!(mn_tp, 600);

        let mut engine = BattleEngine::new_with_budgets(reg, "meeting", &km_cfg, &mn_cfg, 600, 600, 1939).unwrap();
        let empty = TurnOrders::default();
        engine.submit_orders(0, empty.clone()).unwrap();
        engine.submit_orders(1, empty).unwrap();
        let p = engine.step().unwrap();
        assert!(matches!(p, Phase::Resolving { .. } | Phase::InterruptPause { .. } | Phase::EndOfTurn));
    }

    #[test]
    fn partial_turn_snapshot_preserves_submitted_orders() {
        let reg = DataRegistry::load_default().unwrap();
        let km_cfg = km_raider_squadron_fleet();
        let mn_cfg = mn_force_de_raid_fleet();
        let mut e1 = BattleEngine::new_with_budgets(reg.clone(), "meeting", &km_cfg, &mn_cfg, 600, 600, 2026).unwrap();
        e1.submit_orders(0, TurnOrders::default()).unwrap();
        assert_eq!(e1.state.phase, Phase::Planning);
        let snap = e1.to_snapshot();

        let mut e2 = BattleEngine::from_snapshot(reg, snap).unwrap();
        e2.submit_orders(1, TurnOrders::default()).unwrap();
        assert!(matches!(e2.state.phase, Phase::Resolving { pulse: 1 }));
    }

    #[test]
    fn all_historical_hulls_validate_stock() {
        let reg = DataRegistry::load_default().unwrap();
        assert_eq!(reg.hulls.len(), 29);
        assert_eq!(reg.guns.len(), 30);
        assert_eq!(reg.torpedoes.len(), 8);
        for hull in reg.hulls.values() {
            let cfg = ShipBlueprintConfig::stock(&hull.name, &hull.id);
            let res = validate_ship_design(&reg, &cfg);
            if hull.ship_class == ShipClass::Merchant {
                assert!(
                    matches!(
                        res,
                        Err(RefitError::InvalidSubsystemForHull {
                            subsystem: "merchant_hull",
                            ..
                        })
                    ),
                    "merchant hull '{}' should be rejected in player blueprints: {:?}",
                    hull.id,
                    res
                );
            } else if hull.campaign_only {
                assert!(
                    matches!(res, Err(RefitError::CampaignOnlyHull(_))),
                    "campaign_only hull '{}' should be rejected in player blueprints: {:?}",
                    hull.id,
                    res
                );
                assert!(
                    crate::refit::validate_ship_design_with_options(&reg, &cfg, true).is_ok(),
                    "campaign_only hull '{}' failed campaign validation",
                    hull.id
                );
            } else if hull.locked_refit {
                assert!(
                    matches!(res, Err(RefitError::LockedHullModified { .. })),
                    "locked hull '{}' bare stock blueprint should be rejected: {:?}",
                    hull.id,
                    res
                );
                let preset = ShipBlueprintConfig::locked_preset("島風", hull);
                let preset_res = validate_ship_design(&reg, &preset);
                assert!(
                    preset_res.is_ok(),
                    "locked hull '{}' preset failed validation: {:?}",
                    hull.id,
                    preset_res
                );
            } else {
                assert!(res.is_ok(), "hull '{}' failed stock validation: {:?}", hull.id, res);
            }
        }
    }

    #[test]
    fn bb01_has_immunity_zone_against_381mm_but_bc01_does_not() {
        let reg = DataRegistry::load_default().unwrap();
        let gun = reg.gun("gun_381_rn").unwrap();
        let bb = reg.hull("bb_queen_elizabeth").unwrap();
        let bc = reg.hull("bc_kongo").unwrap();

        let bb_iz = compute_immunity_zone(gun, bb.belt_armor_mm, bb.deck_armor_mm);
        assert!(bb_iz.is_some(), "Queen Elizabeth should have an Immunity Zone vs 381mm");
        let (iz_min, iz_max) = bb_iz.unwrap();
        assert!(iz_min >= 10 && iz_max <= 19, "unexpected BB IZ: {iz_min}..={iz_max}");
        assert_eq!(
            evaluate_armor_zone(gun, 5, bb.belt_armor_mm, bb.deck_armor_mm, 0.94),
            ArmorZoneResult::BeltPenetrated
        );
        let bc_iz = compute_immunity_zone(gun, bc.belt_armor_mm, bc.deck_armor_mm);
        assert!(bc_iz.is_none(), "Kongo should NOT have an Immunity Zone vs 381mm");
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
                    for (s, &is_pending) in pending_sides.iter().enumerate() {
                        if is_pending {
                            eng.submit_interrupt_orders(s, vec![]).unwrap();
                        }
                    }
                } else {
                    eng.step().unwrap();
                }
            }
        }
        assert_eq!(e1.view_for(0).to_json(), e2.view_for(0).to_json());
        assert_eq!(e1.state.sides[0].cp, CP_INITIAL + 1); // 3 + 1 healthy flagship regen = 4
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
        eng.state.intel[0].insert(7, crate::spotting::DetectionTier::Tier2Spotted);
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

    #[test]
    fn gunnery_ambush_interrupt_is_not_dropped() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            1234,
        )
        .unwrap();

        // Place Blue BB-01 (id 1) in range of Red BC-01 (id 7); Blue spots Red, Red does NOT spot Blue (dense smoke).
        eng.state.weather = WeatherKind::Clear;
        eng.state.ships[0].pos = Hex::from_offset(20, 18);
        eng.state.ships[0].facing = Facing::new(0);
        eng.state.ships[0].telegraph = Telegraph::Stop;
        eng.state.ships[0].sync_speed();
        eng.state.ships[0].primary_target = Some(7);
        eng.state.ships[0].straddle_target = Some(7);
        eng.state.ships[0].straddle_bonus = 0.21;

        eng.state.ships[6].pos = Hex::from_offset(26, 18);
        eng.state.ships[6].facing = Facing::new(0);
        eng.state.ships[6].telegraph = Telegraph::Stop;
        eng.state.ships[6].sync_speed();

        // Hide all other ships far away so only BB-01 -> BC-01 fires
        for s in &mut eng.state.ships {
            if s.id != 1 && s.id != 7 {
                s.disengaged = true;
            }
        }
        // Give Blue a recon flight spotting Red from outside 4-hex AA envelope, and put Blue inside dense smoke so Red cannot spot Blue
        let recon_hex = Hex::from_offset(31, 18);
        eng.state.mist.add_smoke(eng.state.ships[0].pos, 5, false);
        eng.state.intel[0].insert(7, crate::spotting::DetectionTier::Tier2Spotted);
        eng.state.intel[1].insert(1, crate::spotting::DetectionTier::Undetected);
        eng.state.sides[0].spotted_ships_ever.insert(7, true);
        eng.state.flights.push(crate::aviation::AirFlight {
            id: 999,
            owner_side: 0,
            home_ship_id: 1,
            is_floatplane: true,
            kind: crate::aviation::AirKind::Recon,
            pos: recon_hex,
            prev_pos: None,
            last_known_dest: recon_hex,
            speed_hex_per_turn: 8,
            recon_radius: 5,
            endurance_turns: 4,
            mission: crate::aviation::AirMission::SectorRecon { center: recon_hex },
            strength: 2,
            max_strength: 2,
            torpedo_loaded: false,
            active: true,
            waiting_heavy_fire_recovery: false,
        });

        let mut ord = ShipOrder::hold(1);
        ord.primary_target = Some(7);
        eng.submit_orders(
            0,
            TurnOrders {
                ship_orders: vec![ord],
                coordinated_actions: vec![],
            },
        )
        .unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();

        let mut saw_ambush_pause = false;
        for _ in 0..10 {
            match eng.phase().clone() {
                Phase::Resolving { .. } => {
                    eng.step().unwrap();
                }
                Phase::InterruptPause {
                    pulse,
                    pending_sides,
                } => {
                    if eng.state.interrupt_post_gunnery
                        && eng.state.last_interrupt_triggers[1].iter().any(|t| {
                            matches!(t, InterruptTrigger::AmbushedByUnseen { victim_ship_id: 7 })
                        })
                    {
                        saw_ambush_pause = true;
                        assert_eq!(pulse, 3);
                    }
                    for (s, &p) in pending_sides.iter().enumerate() {
                        if p {
                            eng.submit_interrupt_orders(s, vec![]).unwrap();
                        }
                    }
                    if saw_ambush_pause {
                        // Must advance cleanly to pulse 4 without double-firing pulse 3
                        assert_eq!(*eng.phase(), Phase::Resolving { pulse: 4 });
                        break;
                    }
                }
                _ => break,
            }
        }
        assert!(
            saw_ambush_pause,
            "expected post-gunnery InterruptPause for AmbushedByUnseen"
        );
    }

    #[test]
    fn collisions_block_stationary_headon_and_three_way_pileups() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            55,
        )
        .unwrap();

        for s in &mut eng.state.ships {
            s.disengaged = true;
        }

        // Case 1: Ship 1 moving East (facing 2) into stationary Ship 2 -> blocked, no overlap!
        let h_a = Hex::from_offset(10, 10);
        let h_b = h_a.step(Facing::new(2));
        eng.state.ships[0].disengaged = false;
        eng.state.ships[0].pos = h_a;
        eng.state.ships[0].facing = Facing::new(2);
        eng.state.ships[0].telegraph = Telegraph::Half;
        eng.state.ships[0].sync_speed();

        eng.state.ships[1].disengaged = false;
        eng.state.ships[1].pos = h_b;
        eng.state.ships[1].facing = Facing::new(2);
        eng.state.ships[1].telegraph = Telegraph::Stop;
        eng.state.ships[1].sync_speed();

        // Case 2: Head-on swap between Blue Ship 4 and Red Ship 7
        let h_c = Hex::from_offset(20, 20);
        let h_d = h_c.step(Facing::new(2));
        eng.state.ships[3].disengaged = false;
        eng.state.ships[3].pos = h_c;
        eng.state.ships[3].facing = Facing::new(2);
        eng.state.ships[3].telegraph = Telegraph::Half;
        eng.state.ships[3].sync_speed();

        eng.state.ships[6].disengaged = false;
        eng.state.ships[6].pos = h_d;
        eng.state.ships[6].facing = Facing::new(5); // opposite of 2
        eng.state.ships[6].telegraph = Telegraph::Half;
        eng.state.ships[6].sync_speed();

        // Case 3: 3 ships converging on the exact same center hex
        let center = Hex::from_offset(30, 15);
        let s3_indices = [4usize, 5, 7];
        let dirs = [Facing::new(0), Facing::new(2), Facing::new(4)];
        for (&idx, &d) in s3_indices.iter().zip(dirs.iter()) {
            eng.state.ships[idx].disengaged = false;
            eng.state.ships[idx].pos = center.step(d.opposite());
            eng.state.ships[idx].facing = d;
            eng.state.ships[idx].telegraph = Telegraph::Half;
            eng.state.ships[idx].sync_speed();
        }

        eng.submit_orders(0, TurnOrders::default()).unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();

        // Step through pulse 1 and pulse 2 (Half speed moves on pulse 2)
        while matches!(eng.phase(), Phase::Resolving { pulse } if *pulse <= 2) {
            eng.step().unwrap();
            if let Phase::InterruptPause { pending_sides, .. } = eng.phase().clone() {
                for (s, &p) in pending_sides.iter().enumerate() {
                    if p {
                        eng.submit_interrupt_orders(s, vec![]).unwrap();
                    }
                }
            }
        }

        // Verify zero ships share a hex!
        let mut occupied = std::collections::BTreeSet::new();
        for s in eng.state.ships.iter().filter(|s| s.alive && !s.disengaged) {
            assert!(
                occupied.insert(s.pos),
                "ship {} overlapped another ship at {:?}",
                s.id,
                s.pos
            );
        }
        // Stationary target was not overlapped; head-on ships did not swap; none of the 3 entered center
        assert_eq!(eng.state.ships[0].pos, h_a);
        assert_eq!(eng.state.ships[1].pos, h_b);
        assert_eq!(eng.state.ships[3].pos, h_c);
        assert_eq!(eng.state.ships[6].pos, h_d);
        assert!(eng.state.stats.collisions >= 3);
        // Enemy head-on collision forced mutual Tier 2 reveal
        assert_eq!(
            eng.state.intel[0].get(&eng.state.ships[6].id).copied(),
            Some(crate::spotting::DetectionTier::Tier2Spotted)
        );
    }

    #[test]
    fn smoke_auto_expires_after_turn_and_penalizes_gunnery() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            101,
        )
        .unwrap();

        let dd_id = eng.state.ships[3].id;
        let start_charges = eng.state.ships[3].smoke_charges_left;
        let mut ord = ShipOrder::hold(dd_id);
        ord.emit_smoke = Some(true);
        eng.submit_orders(
            0,
            TurnOrders {
                ship_orders: vec![ord],
                coordinated_actions: vec![],
            },
        )
        .unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();

        assert!(eng.state.ships[3].smoke_active);
        assert_eq!(eng.state.ships[3].smoke_charges_left, start_charges - 1);

        while !matches!(eng.phase(), Phase::Planning | Phase::Finished { .. }) {
            if let Phase::InterruptPause { pending_sides, .. } = eng.phase().clone() {
                for (s, &p) in pending_sides.iter().enumerate() {
                    if p {
                        eng.submit_interrupt_orders(s, vec![]).unwrap();
                    }
                }
            } else {
                eng.step().unwrap();
            }
        }
        // Must NOT stay active infinitely after turn 1
        assert!(!eng.state.ships[3].smoke_active);

        // MistField smoke_gunnery_penalty & mist-band preservation
        let mut mist = crate::weather::MistField::default();
        let a = Hex::from_offset(10, 10);
        let b = Hex::from_offset(14, 10);
        mist.add_smoke(b, 1, false);
        mist.cells.get_mut(&b).unwrap().density = crate::weather::CoverDensity::Light;
        assert!((mist.smoke_gunnery_penalty(a, b, false) - 0.20).abs() < 1e-6);

        let band = Hex::from_offset(12, 10);
        mist.add_smoke(band, 25, true);
        mist.add_smoke(band, 3, false); // must NOT overwrite natural mist band
        assert!(mist.cells[&band].is_mist_band);
        assert!((mist.smoke_gunnery_penalty(a, b, false) - 0.35).abs() < 1e-6);
        assert!((mist.smoke_gunnery_penalty(a, b, true) - 0.20).abs() < 1e-6);
    }

    #[test]
    fn pvp_fog_blocks_unspotted_torpedowall_and_masks_zero_met_forecast() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            77,
        )
        .unwrap();

        // Damage Blue's met station bridge -> 0 working met stations -> exact forecast hidden, trend shown
        eng.state.ships[0].fc_damage_turns = 2;
        let v0 = eng.view_for(0);
        assert!(v0.forecast.is_empty());
        assert!(v0.forecast_trend.is_some());

        // Attempt TorpedoWall against unspotted Red ship #7 -> must be ignored (0 CP charged)
        let cp_before = eng.state.sides[0].cp;
        let dd_ids = vec![eng.state.ships[3].id, eng.state.ships[4].id];
        eng.submit_orders(
            0,
            TurnOrders {
                ship_orders: vec![],
                coordinated_actions: vec![CoordinatedAction::TorpedoWall {
                    ship_ids: dd_ids,
                    target_ship_id: Some(eng.state.ships[6].id),
                    target_hex: None,
                    pulse: 3,
                    speed_setting: crate::torpedo::TorpedoSpeedSetting::Standard,
                }],
            },
        )
        .unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        assert_eq!(eng.state.sides[0].cp, cp_before);
        assert!(eng.state.scheduled_torpedoes.is_empty());
        assert!(v0.to_json().contains("\"spotted_enemy_torpedoes\""));
        assert!(v0.to_json().contains("\"interrupt_triggers\""));
    }

    #[test]
    fn early_disengagement_still_settles_vp_and_victory_tiers() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            88,
        )
        .unwrap();

        // Red has already lost 2 heavy ships; Blue has 1 unspotted DD left at West edge sailing West
        eng.state.ships[6].alive = false;
        eng.state.ships[7].alive = false;
        for s in eng.state.ships.iter_mut().filter(|s| s.side == 0) {
            s.disengaged = true;
        }
        // Keep one Blue DD alive on West edge heading NW (5) so it exits col < 0 on pulse 2
        eng.state.ships[3].disengaged = false;
        eng.state.ships[3].pos = Hex::from_offset(0, 10);
        eng.state.ships[3].facing = Facing::new(5);
        eng.state.ships[3].telegraph = Telegraph::Half;
        eng.state.ships[3].sync_speed();
        eng.state.intel[1].insert(
            eng.state.ships[3].id,
            crate::spotting::DetectionTier::Undetected,
        );

        eng.submit_orders(0, TurnOrders::default()).unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        while !matches!(eng.phase(), Phase::Finished { .. } | Phase::Planning) {
            if let Phase::InterruptPause { pending_sides, .. } = eng.phase().clone() {
                for (s, &p) in pending_sides.iter().enumerate() {
                    if p {
                        eng.submit_interrupt_orders(s, vec![]).unwrap();
                    }
                }
            } else {
                eng.step().unwrap();
            }
        }

        // Rule #4: West edge is no longer a disengagement exit; Blue DD brakes at Telegraph::Stop instead.
        assert!(!eng.state.ships[3].disengaged, "non-mission West edge must not disengage ship");
        assert_eq!(eng.state.ships[3].telegraph, Telegraph::Stop, "ship at West border must brake to Stop");
        assert!(matches!(eng.phase(), Phase::Planning));

        // When all Blue ships are already disengaged, EndOfTurn settles VP and victory tier cleanly.
        eng.state.ships[3].disengaged = true;
        eng.state.phase = Phase::EndOfTurn;
        eng.step().unwrap();

        match eng.phase() {
            Phase::Finished { winner, reason } => {
                assert_eq!(*winner, Some(0));
                assert!(
                    reason.contains("blue_major_victory"),
                    "expected blue_major_victory, got {reason}"
                );
            }
            other => panic!("expected Finished, got {other:?}"),
        }
    }

    #[test]
    fn scheduled_torpedo_launches_on_requested_pulse_and_blocks_bow_arc() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            33,
        )
        .unwrap();

        let dd1 = eng.state.ships[3].id;
        let dd2 = eng.state.ships[4].id;
        // DD1 facing 2 (SE), launches Starboard (3) on pulse 4; DD2 tries illegal Bow (2) launch on pulse 2
        let mut o1 = ShipOrder::hold(dd1);
        o1.launch_torpedo = Some((Facing::new(3), crate::torpedo::TorpedoSpreadMode::Narrow, 4));
        let mut o2 = ShipOrder::hold(dd2);
        o2.launch_torpedo = Some((Facing::new(2), crate::torpedo::TorpedoSpreadMode::Narrow, 2));

        eng.submit_orders(
            0,
            TurnOrders {
                ship_orders: vec![o1, o2],
                coordinated_actions: vec![],
            },
        )
        .unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();

        // Before pulse 4, zero torpedoes should be spawned (DD2 bow launch rejected at pulse 2)
        assert_eq!(eng.state.torpedoes.len(), 0);
        for _ in 0..3 {
            eng.step().unwrap();
        }
        assert_eq!(eng.state.torpedoes.len(), 0);

        // On pulse 4, DD1 broadside full salvo spawns 1 torpedo entity per ready tube sharing a salvo_id
        eng.step().unwrap();
        let expected_tubes: usize = eng
            .state
            .ships
            .iter()
            .find(|s| s.id == dd1)
            .unwrap()
            .torpedo_mounts
            .iter()
            .map(|m| m.tubes as usize)
            .sum();
        assert_eq!(eng.state.torpedoes.len(), expected_tubes);
        let salvo_id = eng.state.torpedoes[0].salvo_id;
        assert!(eng.state.torpedoes.iter().all(|t| {
            t.source_ship_id == dd1
                && t.depth_layer == DepthLayer::Shallow
                && t.salvo_id == salvo_id
                && t.count == 1
                && !t.armed
        }));
    }

    #[test]
    fn ballistics_monotonic_select_shell_and_85pct_bounce() {
        let reg = DataRegistry::load_default().unwrap();
        let g381 = reg.gun("gun_381_rn").unwrap();
        let g120 = reg.gun("gun_120_rn").unwrap();
        let g102 = reg.gun("gun_102_rn").unwrap();

        // Accuracy must be monotonically non-increasing across range 1..=max_range
        let mut prev = 1.0;
        for r in 1..=g381.max_range_hex {
            let acc = crate::ballistics::base_range_accuracy(g381, r);
            assert!(
                acc <= prev + 1e-9,
                "accuracy jumped upward at hex {r}: {acc} > {prev}"
            );
            prev = acc;
        }

        // Light DD 120mm in Auto vs BB must pick HE, not AP
        assert_eq!(
            crate::combat::select_shell(g120, ShipClass::BB, crate::combat::ShellPreference::Auto),
            crate::combat::ShellType::HE
        );

        // 102mm AP forced against 330mm BB belt (pen << 85% armor) must always bounce/shatter
        let mut rng = crate::rng::DeterministicRng::from_seed(99);
        let ctx = crate::combat::ShotContext {
            range_hex: 6,
            attacker_class: ShipClass::CV,
            target_class: ShipClass::BB,
            target_belt_mm: 330.0,
            target_deck_mm: 102.0,
            target_turret_mm: 330.0,
            target_armor_scheme: ArmorScheme::AllOrNothing,
            target_has_fore_turrets: true,
            target_has_aft_turrets: true,
            target_has_loaded_deck_torps: false,
            target_has_oxygen_torps: false,
            target_flash_protection: true,
            target_anti_flash_upgrade: true,
            aspect_obliquity_cos: 0.94,
            incoming_aspect_end: 0,
            straddle_bonus: 0.16,
            air_spot_bonus: 0.0,
            enhanced_fc: false,
            attacker_radar_fc: false,
            weather: WeatherKind::Clear,
            time_of_day: TimeOfDay::Day,
            smoke_acc_penalty: 0.0,
            indirect_island_penalty: 0.0,
            attacker_turning: false,
            attacker_flank: false,
            attacker_fc_damaged: false,
            crossing_t_bonus: false,
            multi_ship_penalty: 0.0,
            target_speed_hex: 0,
            shell_pref: crate::combat::ShellPreference::PreferAP,
            concentrated_fire: false,
            target_illuminated: false,
            target_midships_burning: false,
        };
        for _ in 0..200 {
            let res = crate::combat::resolve_shell(&mut rng, g102, &ctx);
            if res.hit
                && matches!(
                    res.zone,
                    HullZone::MidshipsCitadel | HullZone::ForeTurrets | HullZone::AftTurrets
                )
            {
                assert_eq!(res.outcome, crate::ballistics::PenOutcome::BounceOrShatter);
                assert!(res.structure_dmg <= g102.ap_damage * 0.10 + 1e-6);
            }
        }
    }

    #[test]
    fn refit_rejects_nan_duplicates_and_armor_below_min() {
        let reg = DataRegistry::load_default().unwrap();

        let mut nan_bb = ShipBlueprintConfig::stock("NaN BB", "bb_queen_elizabeth");
        nan_bb.belt_delta_mm = f64::NAN;
        assert!(matches!(
            validate_ship_design(&reg, &nan_bb),
            Err(RefitError::InvalidArmorDelta { .. })
        ));

        let dup_bb = ShipBlueprintConfig::stock("Dup BB", "bb_queen_elizabeth")
            .with_equipment(&["anti_flash", "anti_flash"]);
        assert!(matches!(
            validate_ship_design(&reg, &dup_bb),
            Err(RefitError::DuplicateEquipment { .. })
        ));

        let mut thin_bb = ShipBlueprintConfig::stock("Paper BB", "bb_queen_elizabeth");
        thin_bb.belt_delta_mm = -120.0; // 330 - 120 = 210 < 260 min
        assert!(matches!(
            validate_ship_design(&reg, &thin_bb),
            Err(RefitError::ArmorOutOfRange { .. })
        ));

        // TDS level 3 (+1 above QE stock level 2) lowers cruise_knots by 0.4 and multiplies residual by 0.75
        let tds_bb = validate_ship_design(
            &reg,
            &ShipBlueprintConfig::stock("TDS BB", "bb_queen_elizabeth").with_tds(3),
        )
        .unwrap();
        assert_eq!(tds_bb.tds_level, 3);
        assert!((tds_bb.cruise_knots - 23.6).abs() < 1e-6);
        assert!((tds_bb.torpedo_defense - (1.0 - 0.65 * 0.75)).abs() < 1e-6);

        // Anti-flash upgrade is tracked distinctly from stock default_flash_protection
        let af_bb = validate_ship_design(
            &reg,
            &ShipBlueprintConfig::stock("AF BB", "bb_queen_elizabeth")
                .with_equipment(&["anti_flash"]),
        )
        .unwrap();
        assert!(af_bb.flash_protection);
        assert!(af_bb.has_anti_flash_upgrade);
    }

    #[test]
    fn stop_blocks_turning_flank_needs_full_and_cease_fire_clears_target() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            12,
        )
        .unwrap();

        // Stopped ship cannot turn
        eng.state.ships[0].telegraph = Telegraph::Stop;
        eng.state.ships[0].sync_speed();
        assert!(!eng.state.ships[0].can_turn_now());

        // DD jumping Half -> Flank must stop at Full first; DD at Flank has no turn interval penalty
        let dd_id = eng.state.ships[3].id;
        eng.state.ships[3].primary_target = Some(7);
        eng.state.ships[3].straddle_bonus = 0.12;
        let mut ord = ShipOrder::hold(dd_id);
        ord.telegraph = Some(Telegraph::Flank);
        ord.cease_fire = true;
        eng.submit_orders(
            0,
            TurnOrders {
                ship_orders: vec![ord],
                coordinated_actions: vec![],
            },
        )
        .unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();

        assert_eq!(eng.state.ships[3].telegraph, Telegraph::Full);
        assert_eq!(eng.state.ships[3].primary_target, None);
        assert_eq!(eng.state.ships[3].straddle_bonus, 0.0);

        eng.state.ships[3].telegraph = Telegraph::Flank;
        assert_eq!(eng.state.ships[3].effective_turn_interval(), 3);
    }

    #[test]
    fn flooding_night_star_shells_and_aviation_weather_work() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg,
            "sea_control",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            202,
        )
        .unwrap();

        // Rough sea: floatplanes can operate, carrier launches are paused
        assert!(crate::aviation::AirFlight::can_operate(
            WeatherKind::Rough,
            crate::aviation::AirKind::Recon,
            true
        ));
        assert!(!crate::aviation::AirFlight::can_operate(
            WeatherKind::Rough,
            crate::aviation::AirKind::Recon,
            false
        ));

        // Night star shell illuminates enemy within radius 3 (CL-01 has star_shells)
        eng.state.weather = WeatherKind::Night;
        let enemy_pos = eng.state.ships[6].pos;
        eng.state.ships[2].pos = Hex::new(enemy_pos.q - 8, enemy_pos.r + 4);
        let cl_id = eng.state.ships[2].id;
        let mut ord = ShipOrder::hold(cl_id);
        ord.fire_star_shell = Some(enemy_pos);

        // Give BB-01 active flooding severity 3 and check net buoyancy drops at EOT
        eng.state.ships[0].flooding_severity = 3;
        let buoy_before = eng.state.ships[0].buoyancy;

        eng.submit_orders(
            0,
            TurnOrders {
                ship_orders: vec![ord],
                coordinated_actions: vec![],
            },
        )
        .unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();

        assert!(eng.state.ships[6].illuminated_turns >= 1);

        while !matches!(eng.phase(), Phase::Planning | Phase::Finished { .. }) {
            if let Phase::InterruptPause { pending_sides, .. } = eng.phase().clone() {
                for (s, &p) in pending_sides.iter().enumerate() {
                    if p {
                        eng.submit_interrupt_orders(s, vec![]).unwrap();
                    }
                }
            } else {
                eng.step().unwrap();
            }
        }
        assert!(eng.state.ships[0].buoyancy < buoy_before);
    }

    #[test]
    fn all_four_scenario_modes_initialize_distinctly() {
        let reg = DataRegistry::load_default().unwrap();

        let sea = BattleEngine::new(
            reg.clone(),
            "sea_control",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            1,
        )
        .unwrap();
        assert_eq!(sea.state.scenario_mode, ScenarioMode::SeaControl);
        assert_eq!(sea.state.objective_hexes.len(), 3);

        let convoy = BattleEngine::new(
            reg.clone(),
            "convoy",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            2,
        )
        .unwrap();
        assert_eq!(convoy.state.scenario_mode, ScenarioMode::Convoy);
        let merchants = convoy.state.ships.iter().filter(|s| s.is_merchant).count();
        assert_eq!(merchants, 4);

        let bt = BattleEngine::new(
            reg,
            "breakthrough",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            3,
        )
        .unwrap();
        assert_eq!(bt.state.scenario_mode, ScenarioMode::Breakthrough);
        assert!(bt.state.breakthrough_initial_tonnage > 0);
    }

    #[test]
    fn toml_lite_rejects_malformed_inputs_and_overflows() {
        use crate::toml_lite::{parse_toml, req_u32};

        let overflow = "[[t]]\nv = 4294967296\n";
        let doc = parse_toml(overflow).unwrap();
        assert!(req_u32(&doc.get_array("t")[0], "v").is_err());

        assert!(parse_toml("[[t]]\na = 1\na = 2\n").is_err());
        assert!(parse_toml("[[t]]\ns = \"a\" + \"b\"\n").is_err());
        assert!(parse_toml("[[t]]\narr = [\"a\", , \"b\"]\n").is_err());
        assert!(parse_toml("[[t]]\narr = [1, 2]]\n").is_err());
        assert!(parse_toml("[[]]\na = 1\n").is_err());
        // Scientific notation float parses cleanly
        let sci = parse_toml("[[t]]\nf = 1e3\n").unwrap();
        assert!((sci.get_array("t")[0]["f"].as_f64().unwrap() - 1000.0).abs() < 1e-6);
    }

    #[test]
    fn engine_snapshot_roundtrip_preserves_exact_determinism() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new_with_budgets(
            reg.clone(),
            "sea_control",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            1000,
            1000,
            4242,
        )
        .unwrap();

        // Advance 2 turns with bot orders so mist, torpedoes, flights, intel & events are populated
        for _ in 0..2 {
            let o0 = bot::plan_orders(&eng, 0);
            let o1 = bot::plan_orders(&eng, 1);
            eng.submit_orders(0, o0).unwrap();
            eng.submit_orders(1, o1).unwrap();
            while !matches!(eng.phase(), Phase::Planning | Phase::Finished { .. }) {
                if let Phase::InterruptPause { pending_sides, .. } = eng.phase().clone() {
                    for (s, &p) in pending_sides.iter().enumerate() {
                        if p {
                            let eo = bot::respond_interrupt(&eng, s);
                            eng.submit_interrupt_orders(s, eo).unwrap();
                        }
                    }
                } else {
                    eng.step().unwrap();
                }
            }
        }
        assert!(!eng.state.mist.cells.is_empty());

        let snap_json = serde_json::to_string(&eng.to_snapshot()).unwrap();
        let snap: EngineSnapshot = serde_json::from_str(&snap_json).unwrap();
        let mut restored = BattleEngine::from_snapshot(reg, snap).unwrap();

        assert_eq!(
            serde_json::to_string(&eng.god_view()).unwrap(),
            serde_json::to_string(&restored.god_view()).unwrap()
        );

        // Step 2 more turns and verify identical outputs
        for _ in 0..2 {
            for e in [&mut eng, &mut restored] {
                let o0 = bot::plan_orders(e, 0);
                let o1 = bot::plan_orders(e, 1);
                e.submit_orders(0, o0).unwrap();
                e.submit_orders(1, o1).unwrap();
                while !matches!(e.phase(), Phase::Planning | Phase::Finished { .. }) {
                    if let Phase::InterruptPause { pending_sides, .. } = e.phase().clone() {
                        for (s, &p) in pending_sides.iter().enumerate() {
                            if p {
                                let eo = bot::respond_interrupt(e, s);
                                e.submit_interrupt_orders(s, eo).unwrap();
                            }
                        }
                    } else {
                        e.step().unwrap();
                    }
                }
            }
        }

        assert_eq!(eng.view_for(0).to_json(), restored.view_for(0).to_json());
        assert_eq!(
            serde_json::to_string(&eng.god_view()).unwrap(),
            serde_json::to_string(&restored.god_view()).unwrap()
        );
    }

    #[test]
    fn structured_log_event_payload_round_trips() {
        let ev = PulseEvent {
            turn: 3,
            pulse: 2,
            kind: "emergency_order".into(),
            message: "fallback".into(),
            ship_id: Some(7),
            target_id: None,
            detail: String::new(),
            visible_to_side: Some(0),
            payload: Some(LogEventPayload::EmergencyOrder {
                side: 0,
                ship_id: 7,
                action: EmergencyAction::Turn(TurnCmd::Left),
                cp_cost: 1,
            }),
        };
        let json = serde_json::to_string(&ev).unwrap();
        assert!(json.contains("\"type\":\"emergency_order\""));
        let decoded: PulseEvent = serde_json::from_str(&json).unwrap();
        assert_eq!(decoded.payload, ev.payload);

        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new_with_budgets(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            1000,
            1000,
            20260404,
        )
        .unwrap();
        for _ in 0..8 {
            if matches!(eng.phase(), Phase::Finished { .. }) {
                break;
            }
            if matches!(eng.phase(), Phase::Planning) {
                let o0 = bot::plan_orders(&eng, 0);
                let o1 = bot::plan_orders(&eng, 1);
                eng.submit_orders(0, o0).unwrap();
                eng.submit_orders(1, o1).unwrap();
            }
            while !matches!(eng.phase(), Phase::Planning | Phase::Finished { .. }) {
                if let Phase::InterruptPause { pending_sides, .. } = eng.phase().clone() {
                    for (s, &p) in pending_sides.iter().enumerate() {
                        if p {
                            let eo = bot::respond_interrupt(&eng, s);
                            eng.submit_interrupt_orders(s, eo).unwrap();
                        }
                    }
                } else {
                    eng.step().unwrap();
                }
            }
        }
        assert!(!eng.state.events.is_empty());
        assert!(
            eng.state
                .events
                .iter()
                .filter(|e| e.kind != "critical_hit")
                .all(|e| e.payload.is_some())
        );
    }

    #[test]
    fn torpedo_trails_and_fow_details_are_isolated() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new_with_budgets(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            1000,
            1000,
            999111,
        )
        .unwrap();

        let dd = eng
            .state
            .ships
            .iter()
            .find(|s| s.side == 0 && s.torpedo_salvos_left > 0)
            .unwrap()
            .clone();
        let launch_dir = dd.facing.turn_right();
        let mut orders = TurnOrders::default();
        orders.ship_orders.push(ShipOrder {
            ship_id: dd.id,
            launch_torpedo: Some((launch_dir, crate::torpedo::TorpedoSpreadMode::Narrow, 1)),
            ..ShipOrder::hold(dd.id)
        });
        eng.submit_orders(0, orders).unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();

        while !matches!(eng.phase(), Phase::Planning | Phase::Finished { .. }) {
            if let Phase::InterruptPause { pending_sides, .. } = eng.phase().clone() {
                for (s, &p) in pending_sides.iter().enumerate() {
                    if p {
                        eng.submit_interrupt_orders(s, Vec::new()).unwrap();
                    }
                }
            } else {
                eng.step().unwrap();
            }
        }

        let v0 = eng.view_for(0);
        assert!(!v0.friendly_torpedoes.is_empty());
        assert!(v0.friendly_torpedoes[0].trail.len() >= 2);
        let v1 = eng.view_for(1);
        // Unspotted enemy torpedoes must never appear in enemy's spotted_torpedo_details
        let any_spotted_by_1 = eng
            .state
            .torpedoes
            .iter()
            .any(|t| t.active && t.owner_side == 0 && t.spotted_by[1]);
        assert_eq!(!v1.spotted_torpedo_details.is_empty(), any_spotted_by_1);
        assert_eq!(v1.spotted_torpedo_details.len(), v1.spotted_enemy_torpedoes.len());
    }

    #[test]
    fn submerged_vs_deck_mount_arcs_and_dual_side_salvos() {
        use crate::hex::Dir12;
        use crate::torpedo::{TorpedoLaunchOrder, TorpedoSalvoMode, TorpedoSpeedSetting, TorpedoSpreadMode};

        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            101,
        )
        .unwrap();

        // Check submerged mounts on BB/BC restrict to pure ±90° beam
        let bb_mounts = eng.state.ships.iter().find(|s| s.design.hull.id == "bb_nagato" || s.design.hull.id == "bc_hood" || s.design.hull.id == "bc_kongo" || s.design.hull.id == "bc_renown");
        if let Some(cap) = bb_mounts {
            let f = cap.facing;
            let stbd_beam = Dir12::from_facing(f).rotate(3);
            let stbd_oblique = Dir12::from_facing(f).rotate(2);
            assert!(cap.torpedo_mounts.iter().any(|m| m.kind.is_submerged()));
            assert!(cap.torpedo_mounts.iter().any(|m| m.kind.can_fire_dir(f, stbd_beam)));
            assert!(!cap.torpedo_mounts.iter().any(|m| m.kind.can_fire_dir(f, stbd_oblique)));
        }

        // DD can schedule dual-side SingleMount orders on Port and Starboard in the same turn
        let dd = eng
            .state
            .ships
            .iter()
            .find(|s| s.side == 0 && s.design.hull.ship_class == crate::data::ShipClass::DD)
            .unwrap();
        let dd_id = dd.id;
        let dd_facing = dd.facing;
        let initial_mounts = dd.torpedo_mounts.len();
        assert!(initial_mounts >= 2);
        let mut ord = ShipOrder::hold(dd_id);
        ord.launch_torpedoes = vec![
            TorpedoLaunchOrder {
                dir: Dir12::from_facing(dd_facing).rotate(3),
                mode: TorpedoSpreadMode::Narrow,
                speed_setting: TorpedoSpeedSetting::HighSpeed,
                salvo_mode: TorpedoSalvoMode::SingleMount,
                mount_id: None,
                pulse: 1,
            },
            TorpedoLaunchOrder {
                dir: Dir12::from_facing(dd_facing).rotate(-3),
                mode: TorpedoSpreadMode::Wide,
                speed_setting: TorpedoSpeedSetting::Standard,
                salvo_mode: TorpedoSalvoMode::SingleMount,
                mount_id: None,
                pulse: 2,
            },
        ];
        eng.submit_orders(0, TurnOrders { ship_orders: vec![ord], coordinated_actions: vec![] }).unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        eng.step().unwrap(); // pulse 1
        eng.step().unwrap(); // pulse 2
        let dd_after = eng.state.ships.iter().find(|s| s.id == dd_id).unwrap();
        assert_eq!(
            dd_after.torpedo_mounts.iter().filter(|m| !m.loaded).count(),
            2
        );
        let salvo_ids: std::collections::BTreeSet<u32> = eng
            .state
            .torpedoes
            .iter()
            .filter(|t| t.source_ship_id == dd_id)
            .map(|t| t.salvo_id)
            .collect();
        assert_eq!(salvo_ids.len(), 2);
    }

    #[test]
    fn multi_mount_single_shot_same_broadside_and_dedup() {
        use crate::hex::Dir12;
        use crate::torpedo::{TorpedoLaunchOrder, TorpedoSalvoMode, TorpedoSpeedSetting, TorpedoSpreadMode};

        let reg = DataRegistry::load_default().unwrap();
        let blue = vec![ShipBlueprintConfig::stock("Fubuki-Test", "dd_fubuki")];
        let red = vec![ShipBlueprintConfig::stock("Target-DD", "dd_v_and_w")];
        let mut eng = BattleEngine::new(reg, "meeting", &blue, &red, 42).unwrap();
        let dd_id = eng.state.ships[0].id;
        let dd_facing = eng.state.ships[0].facing;
        assert_eq!(eng.state.ships[0].torpedo_mounts.len(), 3);

        // Queue 3 SingleMount orders on the SAME Starboard broadside across pulses 1, 3, 5
        // plus a duplicate mount_id=0 that must be ignored.
        let stbd = Dir12::from_facing(dd_facing).rotate(3);
        let mut ord = ShipOrder::hold(dd_id);
        ord.launch_torpedoes = vec![
            TorpedoLaunchOrder {
                dir: stbd,
                mode: TorpedoSpreadMode::Narrow,
                speed_setting: TorpedoSpeedSetting::Standard,
                salvo_mode: TorpedoSalvoMode::SingleMount,
                mount_id: Some(0),
                pulse: 1,
            },
            TorpedoLaunchOrder {
                dir: stbd,
                mode: TorpedoSpreadMode::Narrow,
                speed_setting: TorpedoSpeedSetting::Standard,
                salvo_mode: TorpedoSalvoMode::SingleMount,
                mount_id: Some(0),
                pulse: 2,
            },
            TorpedoLaunchOrder {
                dir: stbd,
                mode: TorpedoSpreadMode::Wide,
                speed_setting: TorpedoSpeedSetting::HighSpeed,
                salvo_mode: TorpedoSalvoMode::SingleMount,
                mount_id: Some(1),
                pulse: 3,
            },
            TorpedoLaunchOrder {
                dir: stbd,
                mode: TorpedoSpreadMode::Narrow,
                speed_setting: TorpedoSpeedSetting::Standard,
                salvo_mode: TorpedoSalvoMode::SingleMount,
                mount_id: Some(2),
                pulse: 5,
            },
        ];
        eng.submit_orders(0, TurnOrders { ship_orders: vec![ord], coordinated_actions: vec![] }).unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        for _ in 0..24 {
            match eng.phase().clone() {
                Phase::Resolving { .. } => {
                    eng.step().unwrap();
                }
                Phase::InterruptPause { pending_sides, .. } => {
                    for s in 0..2 {
                        if pending_sides[s] {
                            eng.submit_interrupt_orders(s, vec![]).unwrap();
                        }
                    }
                }
                _ => break,
            }
        }
        let dd_after = eng.state.ships.iter().find(|s| s.id == dd_id).unwrap();
        assert_eq!(dd_after.torpedo_mounts.iter().filter(|m| !m.loaded).count(), 3);
        let salvo_ids: std::collections::BTreeSet<u32> = eng
            .state
            .torpedoes
            .iter()
            .filter(|t| t.source_ship_id == dd_id)
            .map(|t| t.salvo_id)
            .collect();
        assert_eq!(salvo_ids.len(), 3, "duplicate mount_id=0 must be deduplicated");
    }

    #[test]
    fn cruiser_four_mount_dual_side_single_shot_and_tutorial_scenario() {
        use crate::hex::Dir12;
        use crate::torpedo::{TorpedoLaunchOrder, TorpedoSalvoMode, TorpedoSpeedSetting, TorpedoSpreadMode};

        let reg = DataRegistry::load_default().unwrap();
        assert!(reg.scenario("tutorial").is_ok());

        let blue = vec![
            ShipBlueprintConfig::stock("Myoko-Test", "ca_myoko"),
            ShipBlueprintConfig::stock("Screen-DD", "dd_v_and_w"),
        ];
        let red = vec![ShipBlueprintConfig::stock("Target-DD", "dd_v_and_w")];
        let mut eng = BattleEngine::new_with_budgets(reg, "tutorial", &blue, &red, 1200, 1200, 99).unwrap();
        assert_eq!(eng.state.sides[0].cp, CP_INITIAL + 4);
        assert_eq!(eng.state.sides[1].cp, CP_INITIAL);

        let ca_id = eng.state.ships[0].id;
        let ca_facing = eng.state.ships[0].facing;
        let mounts = eng.state.ships[0].torpedo_mounts.clone();
        assert_eq!(mounts.len(), 4);

        let port = Dir12::from_facing(ca_facing).rotate(-3);
        let stbd = Dir12::from_facing(ca_facing).rotate(3);
        let mut ord = ShipOrder::hold(ca_id);
        ord.launch_torpedoes = mounts
            .iter()
            .enumerate()
            .map(|(i, m)| TorpedoLaunchOrder {
                dir: if m.kind.can_fire_side(crate::torpedo::TorpedoSide::Port) { port } else { stbd },
                mode: TorpedoSpreadMode::Narrow,
                speed_setting: TorpedoSpeedSetting::Standard,
                salvo_mode: TorpedoSalvoMode::SingleMount,
                mount_id: Some(m.id),
                pulse: (i as u8) + 1,
            })
            .collect();
        eng.submit_orders(0, TurnOrders { ship_orders: vec![ord], coordinated_actions: vec![] }).unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        for _ in 0..24 {
            match eng.phase().clone() {
                Phase::Resolving { .. } => {
                    eng.step().unwrap();
                }
                Phase::InterruptPause { pending_sides, .. } => {
                    for s in 0..2 {
                        if pending_sides[s] {
                            eng.submit_interrupt_orders(s, vec![]).unwrap();
                        }
                    }
                }
                _ => break,
            }
        }
        let ca_after = eng.state.ships.iter().find(|s| s.id == ca_id).unwrap();
        assert_eq!(ca_after.torpedo_mounts.iter().filter(|m| !m.loaded).count(), 4);
        let salvo_ids: std::collections::BTreeSet<u32> = eng
            .state
            .torpedoes
            .iter()
            .filter(|t| t.source_ship_id == ca_id)
            .map(|t| t.salvo_id)
            .collect();
        assert_eq!(salvo_ids.len(), 4);
    }

    #[test]
    fn tutorial_blue_and_red_fleets_validate_in_engine() {
        let reg = DataRegistry::load_default().unwrap();
        let blue = vec![
            ShipBlueprintConfig::stock("HMS 訓練旗艦", "bb_queen_elizabeth")
                .with_equipment(&["met_station", "fleet_radio", "star_shells"])
                .as_flagship(),
            ShipBlueprintConfig::stock("妙高型教學巡洋艦", "ca_myoko")
                .with_equipment(&["floatplane_rig", "star_shells"]),
            ShipBlueprintConfig::stock("吹雪型教學驅逐艦", "dd_fubuki")
                .with_equipment(&["torp_reload"]),
            ShipBlueprintConfig::stock("鳳翔型教學空母", "cv_hosho")
                .with_tds(2)
                .with_equipment(&["aa_director"]),
        ];
        let red = vec![
            ShipBlueprintConfig::stock("標靶巡戰·金剛", "bc_kongo").as_flagship(),
            ShipBlueprintConfig::stock("標靶輕巡·奧馬哈", "cl_omaha"),
            ShipBlueprintConfig::stock("標靶驅逐·先鋒", "dd_v_and_w"),
        ];
        let eng = BattleEngine::new_with_budgets(reg, "tutorial", &blue, &red, 1200, 1200, 2026)
            .expect("tutorial fleets must validate within 1200 TP and class redlines");
        assert_eq!(eng.state.sides[0].cp, CP_INITIAL + 4);
        assert_eq!(eng.state.ships.iter().filter(|s| s.side == 0).count(), 4);
        assert_eq!(eng.state.ships.iter().filter(|s| s.side == 1).count(), 3);
    }

    #[test]
    fn arming_distance_protects_adjacent_ship_and_allows_friendly_fire_beyond_1_hex() {
        use crate::hex::Dir12;
        use crate::torpedo::{TorpedoSpeedSetting, TorpedoSpread, TorpedoSpreadMode};

        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            202,
        )
        .unwrap();

        let target_id = eng.state.ships[0].id;
        let target_pos = eng.state.ships[0].pos;
        let owner_side = eng.state.ships[0].side;
        eng.state.ships[0].telegraph = Telegraph::Stop;
        eng.state.ships[0].sync_speed();
        // Place 20 unarmed torpedoes on friendly ship hex (distance_traveled = 1) -> ZERO hits
        for i in 0..20 {
            eng.state.torpedoes.push(TorpedoSpread {
                id: 9000 + i,
                salvo_id: 8000,
                owner_side,
                source_ship_id: 999,
                pos: target_pos,
                dir: Dir12(3),
                step_parity: 0,
                depth_layer: DepthLayer::Shallow,
                mode: TorpedoSpreadMode::Narrow,
                speed_setting: TorpedoSpeedSetting::Standard,
                speed_hex_per_turn: 4,
                range_remaining: 5,
                distance_traveled: 1,
                armed: false,
                count: 1,
                damage_structure: 200.0,
                damage_buoyancy: 300.0,
                crit_chance: 0.0,
                is_wall: false,
            is_aerial: false,
                is_oxygen: false,
                spotted_by: [true, false],
                active: true,
                trail: vec![target_pos],
                spotted_trail: Default::default(),
                tested_ships: vec![],
            });
        }
        eng.submit_orders(0, TurnOrders::default()).unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        let before_hp = eng.state.ships[0].structure;
        // Manually clear torps movement & run collision via step on pulse 1? Even simpler:
        // Replace with armed friendly torpedoes after confirming unarmed doesn't fire during pulse 1?
        // Pulse 1 moves speed-4 torpedoes away; use speed 0? Check directly via step on speed 1 (moves pulse 4).
        for t in &mut eng.state.torpedoes {
            t.speed_hex_per_turn = 1;
        }
        eng.step().unwrap(); // pulse 1 runs check_torpedo_collisions
        assert_eq!(eng.state.ships[0].structure, before_hp);

        // Now arm them (distance_traveled = 2) on the same friendly ship -> friendly fire must land at least once!
        for t in &mut eng.state.torpedoes {
            t.distance_traveled = 2;
            t.armed = true;
            t.tested_ships.clear();
        }
        eng.step().unwrap(); // pulse 2 runs check_torpedo_collisions again
        assert!(
            eng.state.ships[0].structure < before_hp,
            "expected armed friendly torpedoes to cause friendly fire"
        );
        // Every surviving tested torpedo must record target_id in tested_ships (no double-roll)
        assert!(eng
            .state
            .torpedoes
            .iter()
            .filter(|t| t.active)
            .all(|t| t.tested_ships.contains(&target_id)));
    }

    #[test]
    fn salvo_id_deduplicates_torpedo_wake_spotted_interrupt_and_cp() {
        use crate::hex::Dir12;
        use crate::torpedo::{TorpedoSpeedSetting, TorpedoSpread, TorpedoSpreadMode};

        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            303,
        )
        .unwrap();
        eng.state.weather = WeatherKind::DenseFog;
        let obs_pos = eng.state.ships.iter().find(|s| s.side == 1).unwrap().pos;
        let cp_before = eng.state.sides[1].cp;

        // Place 3 enemy torpedoes (side 0) sharing salvo_id = 7777 within 1 hex of side 1 ship
        for i in 0..3 {
            eng.state.torpedoes.push(TorpedoSpread {
                id: 7800 + i,
                salvo_id: 7777,
                owner_side: 0,
                source_ship_id: 1,
                pos: obs_pos.step(Facing::new(0)),
                dir: Dir12(6),
                step_parity: 0,
                depth_layer: DepthLayer::Shallow,
                mode: TorpedoSpreadMode::Narrow,
                speed_setting: TorpedoSpeedSetting::Standard,
                speed_hex_per_turn: 1,
                range_remaining: 5,
                distance_traveled: 2,
                armed: true,
                count: 1,
                damage_structure: 100.0,
                damage_buoyancy: 100.0,
                crit_chance: 0.0,
                is_wall: false,
            is_aerial: false,
                is_oxygen: false,
                spotted_by: [true, false],
                active: true,
                trail: vec![obs_pos.step(Facing::new(0))],
                spotted_trail: Default::default(),
                tested_ships: vec![],
            });
        }
        eng.submit_orders(0, TurnOrders::default()).unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        eng.step().unwrap();
        assert_eq!(eng.state.sides[1].spotted_torpedoes_ever.len(), 1);
        assert!(eng.state.sides[1].spotted_torpedoes_ever.contains_key(&7777));
        assert_eq!(eng.state.sides[1].cp, cp_before + 1);
        let wake_triggers = eng.state.last_interrupt_triggers[1]
            .iter()
            .filter(|tr| matches!(tr, InterruptTrigger::TorpedoWakeSpotted { .. }))
            .count();
        assert_eq!(wake_triggers, 1);
    }

    #[test]
    fn gun_salvo_event_masks_unspotted_attacker_pos() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            404,
        )
        .unwrap();
        let att_id = eng.state.ships.iter().find(|s| s.side == 0).unwrap().id;
        let att_pos = eng.state.ships.iter().find(|s| s.side == 0).unwrap().pos;
        let tgt_id = eng.state.ships.iter().find(|s| s.side == 1).unwrap().id;
        let tgt_pos = eng.state.ships.iter().find(|s| s.side == 1).unwrap().pos;

        // Ensure side 1 has NOT spotted attacker (side 0)
        eng.state.intel[1].insert(att_id, crate::spotting::DetectionTier::Undetected);
        eng.state.events.push(PulseEvent {
            turn: 1,
            pulse: 3,
            kind: "gun_salvo".into(),
            message: "test".into(),
            ship_id: Some(att_id),
            target_id: Some(tgt_id),
            detail: "main".into(),
            visible_to_side: None,
            payload: Some(LogEventPayload::GunSalvo {
                attacker_id: att_id,
                target_id: tgt_id,
                attacker_pos: Some(att_pos),
                target_pos: tgt_pos,
                shots: 4,
                hits: 1,
                is_secondary: false,
                caliber_mm: 381,
                shell_type: Some(crate::combat::ShellType::AP),
                citadels: 0,
                bounces: 0,
                overpens: 0,
            }),
        });

        let v0 = eng.view_for(0);
        let v1 = eng.view_for(1);
        match v0.events.last().unwrap().payload.as_ref().unwrap() {
            LogEventPayload::GunSalvo { attacker_pos, .. } => assert_eq!(attacker_pos, &Some(att_pos)),
            other => panic!("unexpected payload: {other:?}"),
        }
        match v1.events.last().unwrap().payload.as_ref().unwrap() {
            LogEventPayload::GunSalvo { attacker_pos, .. } => assert_eq!(attacker_pos, &None),
            other => panic!("unexpected payload: {other:?}"),
        }
    }

    #[test]
    fn physics_aware_shell_selection_handles_ca_ap_and_immune_he() {
        use crate::combat::{select_shell, select_shell_for_context, ShellPreference, ShellType, ShotContext};
        let reg = DataRegistry::load_default().unwrap();
        let gun_203 = reg.gun("gun_203_rn").unwrap();

        // Static fallback: 203mm picks AP vs CA/CL, HE vs DD
        assert_eq!(select_shell(gun_203, ShipClass::CA, ShellPreference::Auto), ShellType::AP);
        assert_eq!(select_shell(gun_203, ShipClass::DD, ShellPreference::Auto), ShellType::HE);

        let base_ctx = ShotContext {
            range_hex: 8,
            attacker_class: ShipClass::CA,
            target_class: ShipClass::CA,
            target_belt_mm: 102.0,
            target_deck_mm: 32.0,
            target_turret_mm: 64.0,
            target_armor_scheme: ArmorScheme::AllOrNothing,
            target_has_fore_turrets: true,
            target_has_aft_turrets: true,
            target_has_loaded_deck_torps: false,
            target_has_oxygen_torps: false,
            target_flash_protection: true,
            target_anti_flash_upgrade: false,
            aspect_obliquity_cos: 0.94,
            incoming_aspect_end: 0,
            straddle_bonus: 0.0,
            air_spot_bonus: 0.0,
            enhanced_fc: false,
            attacker_radar_fc: false,
            weather: WeatherKind::Clear,
            time_of_day: TimeOfDay::Day,
            smoke_acc_penalty: 0.0,
            indirect_island_penalty: 0.0,
            attacker_turning: false,
            attacker_flank: false,
            attacker_fc_damaged: false,
            crossing_t_bonus: false,
            multi_ship_penalty: 0.0,
            target_speed_hex: 2,
            shell_pref: ShellPreference::Auto,
            concentrated_fire: false,
            target_illuminated: false,
            target_midships_burning: false,
        };
        // 203mm penetrates CA belt at 8 hexes -> AP
        assert_eq!(select_shell_for_context(gun_203, &base_ctx), ShellType::AP);

        // Against thick BB belt/deck inside Immunity Zone -> switches to HE
        let bb_ctx = ShotContext {
            range_hex: 12,
            target_class: ShipClass::BB,
            target_belt_mm: 330.0,
            target_deck_mm: 102.0,
            ..base_ctx
        };
        assert_eq!(select_shell_for_context(gun_203, &bb_ctx), ShellType::HE);

        // Thin DD target -> always HE under Auto
        let dd_ctx = ShotContext {
            target_class: ShipClass::DD,
            target_belt_mm: 12.0,
            target_deck_mm: 12.0,
            ..base_ctx
        };
        assert_eq!(select_shell_for_context(gun_203, &dd_ctx), ShellType::HE);
    }

    #[test]
    fn cross_broadside_turret_traverse_delay_and_wing_arcs() {
        use crate::gunnery::{TurretMount, TurretTrainedSide};
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            505,
        )
        .unwrap();

        // Check wing mounts parsed for Emerald (cl_emerald) or Omaha
        let has_wing = eng.state.ships.iter().any(|s| {
            s.main_turrets
                .iter()
                .any(|t| matches!(t.mount, TurretMount::PortWing | TurretMount::StarboardWing))
        });
        assert!(has_wing, "expected at least one hull with wing main gun mounts");

        // BB switches from Port -> Starboard: traverse_pulses_left should become 2 on P1
        let bb_idx = eng
            .state
            .ships
            .iter()
            .position(|s| s.side == 0 && s.design.hull.ship_class == ShipClass::BB)
            .unwrap();
        let tgt_idx = eng
            .state
            .ships
            .iter()
            .position(|s| s.side == 1)
            .unwrap();
        let bb_id = eng.state.ships[bb_idx].id;
        let tgt_id = eng.state.ships[tgt_idx].id;
        eng.state.ships[bb_idx].pos = Hex::from_offset(12, 10);
        eng.state.ships[bb_idx].facing = Facing(0); // North
        eng.state.ships[bb_idx].telegraph = Telegraph::Stop;
        eng.state.ships[bb_idx].speed_hex = 0;
        for t in &mut eng.state.ships[bb_idx].main_turrets {
            t.trained_side = TurretTrainedSide::Port;
            t.traverse_pulses_left = 0;
        }
        // Place target due SE (Starboard broadside of North-facing BB)
        eng.state.ships[tgt_idx].pos = Hex::from_offset(18, 13);
        eng.state.intel[0].insert(tgt_id, crate::spotting::DetectionTier::Tier2Spotted);

        let mut ord = ShipOrder::hold(bb_id);
        ord.telegraph = Some(Telegraph::Stop);
        ord.primary_target = Some(tgt_id);
        eng.submit_orders(
            0,
            TurnOrders {
                ship_orders: vec![ord],
                coordinated_actions: Vec::new(),
            },
        )
        .unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        run_one_turn(&mut eng);
        let bb = eng.state.ships.iter().find(|s| s.id == bb_id).unwrap();
        assert!(
            bb.main_turrets
                .iter()
                .all(|t| t.trained_side == TurretTrainedSide::Starboard),
            "BB turrets should have trained to Starboard by end of turn"
        );
    }

    fn run_one_turn(eng: &mut BattleEngine) {
        let start_turn = eng.state.turn;
        for _ in 0..30 {
            if eng.state.turn > start_turn || matches!(eng.phase(), Phase::Finished { .. }) {
                break;
            }
            match eng.phase().clone() {
                Phase::InterruptPause { pending_sides, .. } => {
                    if pending_sides[0] {
                        eng.submit_interrupt_orders(0, Vec::new()).unwrap();
                    }
                    if pending_sides[1] {
                        eng.submit_interrupt_orders(1, Vec::new()).unwrap();
                    }
                }
                Phase::Planning => break,
                _ => {
                    eng.step().unwrap();
                }
            }
        }
    }

    #[test]
    fn half_salvo_staggers_pulses_and_boosts_straddle() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            606,
        )
        .unwrap();
        eng.state.weather = WeatherKind::Clear;

        let bb_idx = eng
            .state
            .ships
            .iter()
            .position(|s| s.side == 0 && s.design.hull.ship_class == ShipClass::BB)
            .unwrap();
        let tgt_idx = eng
            .state
            .ships
            .iter()
            .position(|s| s.side == 1)
            .unwrap();
        let bb_id = eng.state.ships[bb_idx].id;
        let tgt_id = eng.state.ships[tgt_idx].id;
        eng.state.ships[bb_idx].pos = Hex::from_offset(10, 10);
        eng.state.ships[bb_idx].facing = Facing(0);
        eng.state.ships[bb_idx].telegraph = Telegraph::Stop;
        eng.state.ships[bb_idx].speed_hex = 0;
        eng.state.ships[tgt_idx].pos = Hex::from_offset(18, 12);
        eng.state.ships[tgt_idx].telegraph = Telegraph::Stop;
        eng.state.ships[tgt_idx].speed_hex = 0;
        eng.state.ships[tgt_idx].structure = 5000.0;
        eng.state.ships[tgt_idx].max_structure = 5000.0;
        eng.state.ships[tgt_idx].buoyancy = 5000.0;
        eng.state.ships[tgt_idx].max_buoyancy = 5000.0;
        eng.state.ships[tgt_idx].design.belt_armor_mm = 600.0;
        eng.state.ships[tgt_idx].design.deck_armor_mm = 300.0;
        eng.state.ships[tgt_idx].design.has_anti_flash_upgrade = true;
        eng.state.intel[0].insert(tgt_id, crate::spotting::DetectionTier::Tier2Spotted);

        let mut ord = ShipOrder::hold(bb_id);
        ord.telegraph = Some(Telegraph::Stop);
        ord.primary_target = Some(tgt_id);
        eng.submit_orders(
            0,
            TurnOrders {
                ship_orders: vec![ord],
                coordinated_actions: Vec::new(),
            },
        )
        .unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        run_one_turn(&mut eng);

        let bb_pulses: Vec<u8> = eng
            .state
            .events
            .iter()
            .filter_map(|e| match &e.payload {
                Some(LogEventPayload::GunSalvo {
                    attacker_id,
                    is_secondary: false,
                    ..
                }) if *attacker_id == bb_id => Some(e.pulse),
                _ => None,
            })
            .collect();
        assert_eq!(bb_pulses, vec![3], "BB (>=283mm) should fire on fixed pulse P3");
        let bb = eng.state.ships.iter().find(|s| s.id == bb_id).unwrap();
        assert!(
            bb.straddle_bonus >= 0.039,
            "HalfSalvo should grant +50% straddle step (got {})",
            bb.straddle_bonus
        );
    }

    #[test]
    fn dual_side_secondary_priority_hold_fire_and_turret_jam_repair() {
        use crate::gunnery::{SecondaryStance, TurretStatus};
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            707,
        )
        .unwrap();
        eng.state.weather = WeatherKind::Clear;

        let bb_idx = eng
            .state
            .ships
            .iter()
            .position(|s| s.side == 0 && s.design.hull.ship_class == ShipClass::BB)
            .unwrap();
        let bb_id = eng.state.ships[bb_idx].id;
        let enemies: Vec<usize> = eng
            .state
            .ships
            .iter()
            .enumerate()
            .filter(|(_, s)| s.side == 1)
            .map(|(i, _)| i)
            .take(2)
            .collect();
        let e_port_id = eng.state.ships[enemies[0]].id;
        let e_stbd_id = eng.state.ships[enemies[1]].id;

        eng.state.ships[bb_idx].pos = Hex::from_offset(12, 10);
        eng.state.ships[bb_idx].facing = Facing(0); // North
        eng.state.ships[bb_idx].telegraph = Telegraph::Stop;
        eng.state.ships[bb_idx].speed_hex = 0;
        // Jam turret 0 for 1 turn to confirm DC clears it at end of turn
        eng.state.ships[bb_idx].main_turrets[0].status = TurretStatus::Jammed { turns_left: 1 };
        eng.state.ships[bb_idx].dc_boost_this_turn = true;
        eng.state.ships[bb_idx].dc_priority = crate::combat::DcPriority::PropulsionAndFc;

        // Place one enemy on Port beam (west) and one on Starboard beam (east), both within 4 hexes
        eng.state.ships[enemies[0]].pos = Hex::from_offset(9, 10);
        eng.state.ships[enemies[0]].telegraph = Telegraph::Stop;
        eng.state.ships[enemies[0]].speed_hex = 0;
        eng.state.ships[enemies[1]].pos = Hex::from_offset(15, 10);
        eng.state.ships[enemies[1]].telegraph = Telegraph::Stop;
        eng.state.ships[enemies[1]].speed_hex = 0;
        eng.state.intel[0].insert(e_port_id, crate::spotting::DetectionTier::Tier2Spotted);
        eng.state.intel[0].insert(e_stbd_id, crate::spotting::DetectionTier::Tier2Spotted);

        let mut ord = ShipOrder::hold(bb_id);
        ord.telegraph = Some(Telegraph::Stop);
        ord.secondary_stance = Some(SecondaryStance::Auto);
        eng.submit_orders(
            0,
            TurnOrders {
                ship_orders: vec![ord],
                coordinated_actions: Vec::new(),
            },
        )
        .unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        run_one_turn(&mut eng);

        let sec_targets: std::collections::BTreeSet<u32> = eng
            .state
            .events
            .iter()
            .filter_map(|e| match &e.payload {
                Some(LogEventPayload::GunSalvo {
                    attacker_id,
                    target_id,
                    is_secondary: true,
                    ..
                }) if *attacker_id == bb_id => Some(*target_id),
                _ => None,
            })
            .collect();
        assert!(sec_targets.contains(&e_port_id), "Port secondary should engage port enemy");
        assert!(sec_targets.contains(&e_stbd_id), "Starboard secondary should engage starboard enemy");
        let bb = eng.state.ships.iter().find(|s| s.id == bb_id).unwrap();
        assert_eq!(
            bb.main_turrets[0].status,
            TurretStatus::Operational,
            "Boosted PropulsionAndFc DC should repair 1-turn jammed turret"
        );
    }

    #[test]
    fn review_fixes_fow_damage_logs_cease_fire_and_target_clear() {
        use crate::gunnery::SecondaryStance;
        use crate::model::{EmergencyAction, EmergencyOrder, LogEventPayload};
        use crate::torpedo::TorpedoSide;

        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            808,
        )
        .unwrap();
        eng.state.weather = WeatherKind::Clear;

        // 1. TurretDamaged and SecondaryDamaged are isolated to victim side
        eng.state.events.push(PulseEvent {
            turn: 1,
            pulse: 2,
            kind: "turret_damaged".into(),
            message: "turret jammed".into(),
            ship_id: Some(7),
            target_id: None,
            detail: "jammed".into(),
            visible_to_side: Some(1),
            payload: Some(LogEventPayload::TurretDamaged {
                ship_id: 7,
                turret_label: "A".into(),
                destroyed: false,
            }),
        });
        eng.state.events.push(PulseEvent {
            turn: 1,
            pulse: 2,
            kind: "secondary_damaged".into(),
            message: "sec jammed".into(),
            ship_id: Some(7),
            target_id: None,
            detail: "jammed".into(),
            visible_to_side: Some(1),
            payload: Some(LogEventPayload::SecondaryDamaged {
                ship_id: 7,
                side: TorpedoSide::Port,
                destroyed: false,
            }),
        });
        let v0 = eng.view_for(0);
        let v1 = eng.view_for(1);
        assert!(
            v0.events.iter().all(|e| !matches!(
                e.payload,
                Some(LogEventPayload::TurretDamaged { .. } | LogEventPayload::SecondaryDamaged { .. })
            )),
            "attacker must not see enemy internal turret/secondary damage events"
        );
        assert_eq!(
            v1.events
                .iter()
                .filter(|e| matches!(
                    e.payload,
                    Some(LogEventPayload::TurretDamaged { .. } | LogEventPayload::SecondaryDamaged { .. })
                ))
                .count(),
            2,
            "victim side must see its own turret/secondary damage events"
        );

        // Check engine-emitted TurretDamaged / SecondaryDamaged visibility directly during combat
        let ca_idx = eng
            .state
            .ships
            .iter()
            .position(|s| s.side == 0 && s.design.hull.ship_class == ShipClass::CA)
            .unwrap();
        let enemy_idx = eng.state.ships.iter().position(|s| s.side == 1).unwrap();
        let ca_id = eng.state.ships[ca_idx].id;
        let enemy_id = eng.state.ships[enemy_idx].id;

        // 2. 203mm CA fires on fixed caliber cadence [2, 5]
        eng.state.ships[ca_idx].pos = Hex::from_offset(10, 10);
        eng.state.ships[ca_idx].facing = Facing(0);
        eng.state.ships[ca_idx].telegraph = Telegraph::Stop;
        eng.state.ships[ca_idx].speed_hex = 0;
        eng.state.ships[enemy_idx].pos = Hex::from_offset(16, 12);
        eng.state.ships[enemy_idx].telegraph = Telegraph::Stop;
        eng.state.ships[enemy_idx].speed_hex = 0;
        eng.state.intel[0].insert(enemy_id, crate::spotting::DetectionTier::Tier2Spotted);

        let mut ord = ShipOrder::hold(ca_id);
        ord.telegraph = Some(Telegraph::Stop);
        ord.primary_target = Some(enemy_id);
        ord.secondary_stance = Some(SecondaryStance::PriorityTarget);
        ord.secondary_priority_target = Some(enemy_id);
        eng.submit_orders(
            0,
            TurnOrders {
                ship_orders: vec![ord],
                coordinated_actions: Vec::new(),
            },
        )
        .unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        run_one_turn(&mut eng);

        let ca_pulses: Vec<u8> = eng
            .state
            .events
            .iter()
            .filter_map(|e| match &e.payload {
                Some(LogEventPayload::GunSalvo {
                    attacker_id,
                    is_secondary: false,
                    ..
                }) if *attacker_id == ca_id => Some(e.pulse),
                _ => None,
            })
            .collect();
        assert_eq!(ca_pulses, vec![2, 5], "203mm CA should fire on fixed pulses P2, P5");

        // 3. Explicit clear_primary_target and clear_secondary_priority_target work
        let mut clr = ShipOrder::hold(ca_id);
        clr.clear_primary_target = true;
        clr.clear_secondary_priority_target = true;
        eng.submit_orders(
            0,
            TurnOrders {
                ship_orders: vec![clr],
                coordinated_actions: Vec::new(),
            },
        )
        .unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        let ca = eng.state.ships.iter().find(|s| s.id == ca_id).unwrap();
        assert_eq!(ca.primary_target, None);
        assert_eq!(ca.secondary_priority_target, None);
        assert_eq!(ca.secondary_stance, SecondaryStance::Auto);
        run_one_turn(&mut eng);

        // 4. cease_fire persists without order, and emergency ShiftFire(Some) clears it
        let mut cf = ShipOrder::hold(ca_id);
        cf.cease_fire = true;
        eng.submit_orders(
            0,
            TurnOrders {
                ship_orders: vec![cf],
                coordinated_actions: Vec::new(),
            },
        )
        .unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        assert!(eng.state.ships.iter().find(|s| s.id == ca_id).unwrap().cease_fire_active);
        run_one_turn(&mut eng);

        // Next turn with empty orders -> cease_fire_active stays true
        eng.submit_orders(0, TurnOrders::default()).unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        assert!(eng.state.ships.iter().find(|s| s.id == ca_id).unwrap().cease_fire_active);

        // Trigger emergency ShiftFire(Some(enemy_id)) directly via apply_interrupt_orders
        eng.state.sides[0].cp = 5;
        eng.state.last_interrupt_triggers[0].push(crate::model::InterruptTrigger::NewEnemySpotted {
            enemy_ship_id: enemy_id,
            class: ShipClass::DD,
        });
        eng.state.phase = Phase::InterruptPause {
            pulse: 1,
            pending_sides: [true, false],
        };
        eng.submit_interrupt_orders(
            0,
            vec![EmergencyOrder {
                ship_id: ca_id,
                action: EmergencyAction::ShiftFire(Some(enemy_id)),
            }],
        )
        .unwrap();
        let ca_after = eng.state.ships.iter().find(|s| s.id == ca_id).unwrap();
        assert!(!ca_after.cease_fire_active, "ShiftFire(Some) must clear cease_fire_active");
        assert_eq!(ca_after.primary_target, Some(enemy_id));
    }

    #[test]
    fn ship_sunk_events_logged_for_gunfire_torpedo_and_eot_with_fow() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new_with_budgets(
            reg,
            "meeting",
            &km_raider_squadron_fleet(),
            &mn_force_de_raid_fleet(),
            600,
            600,
            777,
        )
        .unwrap();
        eng.state.weather = WeatherKind::Clear;

        // 1. Spotted gunfire kill -> both sides see ShipSunk with ship_class
        let km_ca_idx = eng
            .state
            .ships
            .iter()
            .position(|s| s.side == 0 && s.design.hull.ship_class == ShipClass::CA)
            .unwrap();
        let mn_dd_idx = eng
            .state
            .ships
            .iter()
            .position(|s| s.side == 1 && s.design.hull.ship_class == ShipClass::DD)
            .unwrap();
        let mn_dd_id = eng.state.ships[mn_dd_idx].id;
        let km_ca_id = eng.state.ships[km_ca_idx].id;
        eng.state.ships[km_ca_idx].pos = Hex::from_offset(10, 10);
        eng.state.ships[km_ca_idx].facing = Facing(1);
        eng.state.ships[km_ca_idx].telegraph = Telegraph::Stop;
        eng.state.ships[km_ca_idx].speed_hex = 0;
        eng.state.ships[mn_dd_idx].pos = Hex::from_offset(12, 10);
        eng.state.ships[mn_dd_idx].telegraph = Telegraph::Stop;
        eng.state.ships[mn_dd_idx].speed_hex = 0;
        eng.state.ships[mn_dd_idx].structure = 1.0;
        eng.state.intel[0].insert(mn_dd_id, crate::spotting::DetectionTier::Tier2Spotted);
        eng.state.sides[0].spotted_ships_ever.insert(mn_dd_id, true);

        let mut ord = ShipOrder::hold(km_ca_id);
        ord.primary_target = Some(mn_dd_id);
        ord.telegraph = Some(Telegraph::Stop);
        eng.submit_orders(
            0,
            TurnOrders {
                ship_orders: vec![ord],
                coordinated_actions: vec![],
            },
        )
        .unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();

        // Advance until mn_dd sinks or turn ends
        for _ in 0..30 {
            if !eng.state.ships.iter().find(|s| s.id == mn_dd_id).unwrap().alive {
                break;
            }
            match eng.phase().clone() {
                Phase::InterruptPause { pending_sides, .. } => {
                    for (s, &p) in pending_sides.iter().enumerate() {
                        if p {
                            eng.submit_interrupt_orders(s, vec![]).unwrap();
                        }
                    }
                }
                Phase::Planning | Phase::Finished { .. } => break,
                _ => {
                    eng.step().unwrap();
                }
            }
        }
        assert!(
            !eng.state.ships.iter().find(|s| s.id == mn_dd_id).unwrap().alive,
            "target DD should have sunk from gunfire"
        );
        let gun_sunk = eng
            .view_for(0)
            .events
            .into_iter()
            .find(|e| matches!(e.payload, Some(LogEventPayload::ShipSunk { ship_id, .. }) if ship_id == mn_dd_id))
            .expect("attacker should see ShipSunk event");
        assert!(matches!(
            gun_sunk.payload,
            Some(LogEventPayload::ShipSunk {
                ship_class: Some(ShipClass::DD),
                ..
            })
        ));

        // 2. Unspotted enemy ShipSunk (blind torpedo) masks ship_class from attacker view
        let mn_dd2_id = eng
            .state
            .ships
            .iter()
            .find(|s| s.side == 1 && s.alive && s.design.hull.ship_class == ShipClass::DD)
            .unwrap()
            .id;
        eng.state.intel[0].remove(&mn_dd2_id);
        eng.state.sides[0].spotted_ships_ever.remove(&mn_dd2_id);
        eng.state.events.push(PulseEvent {
            turn: eng.state.turn,
            pulse: 3,
            kind: "ship_sunk".into(),
            message: "sunk".into(),
            ship_id: Some(mn_dd2_id),
            target_id: Some(mn_dd2_id),
            detail: "torpedo".into(),
            visible_to_side: None,
            payload: Some(LogEventPayload::ShipSunk {
                ship_id: mn_dd2_id,
                ship_class: Some(ShipClass::DD),
                cause: "torpedo".into(),
            }),
        });
        let att_ev = eng
            .view_for(0)
            .events
            .into_iter()
            .find(|e| matches!(e.payload, Some(LogEventPayload::ShipSunk { ship_id: 0, .. })))
            .expect("attacker should still hear blind torpedo sinking");
        assert!(matches!(
            att_ev.payload,
            Some(LogEventPayload::ShipSunk {
                ship_id: 0,
                ship_class: None,
                ..
            })
        ));
        let vic_ev = eng
            .view_for(1)
            .events
            .into_iter()
            .find(|e| matches!(e.payload, Some(LogEventPayload::ShipSunk { ship_id, .. }) if ship_id == mn_dd2_id))
            .expect("victim should see its own ShipSunk event");
        assert!(matches!(
            vic_ev.payload,
            Some(LogEventPayload::ShipSunk {
                ship_class: Some(ShipClass::DD),
                ..
            })
        ));

        // 3. Unspotted EOT flooding sinking is isolated to victim side only
        let mn_cl_idx = eng
            .state
            .ships
            .iter()
            .position(|s| s.side == 1 && s.alive && s.design.hull.ship_class == ShipClass::CL)
            .unwrap();
        let mn_cl_id = eng.state.ships[mn_cl_idx].id;
        eng.state.intel[0].remove(&mn_cl_id);
        eng.state.ships[mn_cl_idx].buoyancy = 1.0;
        eng.state.ships[mn_cl_idx].flooding_severity = 3;
        eng.state.phase = Phase::EndOfTurn;
        eng.step().unwrap();

        assert!(
            eng.view_for(0)
                .events
                .iter()
                .all(|e| !matches!(e.payload, Some(LogEventPayload::ShipSunk { ship_id, .. }) if ship_id == mn_cl_id)),
            "attacker must not see unspotted EOT flooding sinking"
        );
        assert!(
            eng.view_for(1).events.iter().any(|e| matches!(
                &e.payload,
                Some(LogEventPayload::ShipSunk { ship_id, cause, .. })
                    if *ship_id == mn_cl_id && cause == "flooding"
            )),
            "victim must see its own EOT flooding sinking"
        );
    }

    #[test]
    fn cp_rework_flagship_radio_and_backup_rules() {
        let reg = DataRegistry::load_default().unwrap();
        let blue = vec![
            ShipBlueprintConfig::stock("BB Flag", "bb_queen_elizabeth")
                .with_equipment(&["fleet_radio"])
                .as_flagship(),
            ShipBlueprintConfig::stock("CL Backup1", "cl_emerald")
                .with_equipment(&["fleet_radio"]),
            ShipBlueprintConfig::stock("CL Backup2", "cl_emerald")
                .with_equipment(&["fleet_radio"]),
            ShipBlueprintConfig::stock("DD Screen", "dd_v_and_w"),
        ];
        let red = vec![
            ShipBlueprintConfig::stock("Red BB", "bb_nagato").as_flagship(),
            ShipBlueprintConfig::stock("Red DD", "dd_fubuki"),
        ];
        let mut eng = BattleEngine::new(reg, "meeting", &blue, &red, 77).unwrap();

        // Healthy flagship + fleet_radio => cap 8, regen 2; Red healthy flagship w/o radio => cap 6, regen 1
        let st_b = eng.cp_status_for_side(0);
        assert_eq!(st_b.cp_cap, CP_BASE_CAP + CP_RADIO_CAP_BONUS);
        assert_eq!(st_b.regen_preview, 2);
        assert!(st_b.flagship_alive && !st_b.flagship_bridge_damaged && st_b.flagship_has_radio);
        assert!(!st_b.backup_radio_active);

        let st_r = eng.cp_status_for_side(1);
        assert_eq!(st_r.cp_cap, CP_BASE_CAP);
        assert_eq!(st_r.regen_preview, 1);

        // One turn passes: blue 3 + 2 = 5, red 3 + 1 = 4
        eng.submit_orders(0, TurnOrders::default()).unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        run_one_turn(&mut eng);
        assert_eq!(eng.state.sides[0].cp, 5);
        assert_eq!(eng.state.sides[1].cp, 4);

        // Bridge damage on Blue flagship drops cap to 6 and activates backup radio (+1/turn, no stacking)
        let b_flag_idx = eng.state.ships.iter().position(|s| s.side == 0 && s.is_flagship).unwrap();
        eng.state.ships[b_flag_idx].fc_damage_turns = 2;
        let st_b_dmg = eng.cp_status_for_side(0);
        assert_eq!(st_b_dmg.cp_cap, CP_BASE_CAP);
        assert!(st_b_dmg.flagship_bridge_damaged);
        assert!(st_b_dmg.backup_radio_active);
        assert_eq!(st_b_dmg.regen_preview, 1);

        // Over-cap CP is preserved (not deducted) when cap falls from 8 -> 6
        eng.state.sides[0].cp = 7;
        eng.state.phase = Phase::EndOfTurn;
        eng.step().unwrap();
        assert_eq!(eng.state.sides[0].cp, 7, "existing CP above lowered cap must be preserved");

        // Sink Blue flagship (no flagship transfer) and sink Red flagship (no radio backup => 0 regen)
        let b_flag_id = eng.state.ships[b_flag_idx].id;
        eng.state.ships[b_flag_idx].alive = false;
        assert!(
            !eng.state.ships.iter().any(|s| s.side == 0 && s.is_flagship && s.alive),
            "flagship must not transfer upon sinking"
        );
        let st_b_sunk = eng.cp_status_for_side(0);
        assert!(!st_b_sunk.flagship_alive);
        assert!(st_b_sunk.backup_radio_active);
        assert_eq!(st_b_sunk.regen_preview, 1);

        let r_flag_idx = eng.state.ships.iter().position(|s| s.side == 1 && s.is_flagship).unwrap();
        eng.state.ships[r_flag_idx].alive = false;
        let st_r_sunk = eng.cp_status_for_side(1);
        assert!(!st_r_sunk.flagship_alive);
        assert!(!st_r_sunk.backup_radio_active);
        assert_eq!(st_r_sunk.regen_preview, 0);

        let red_cp_before = eng.state.sides[1].cp;
        eng.state.phase = Phase::EndOfTurn;
        eng.step().unwrap();
        assert_eq!(eng.state.sides[1].cp, red_cp_before);
        assert_ne!(b_flag_id, eng.state.ships[r_flag_idx].id);
    }

    #[test]
    fn cp_rework_rewards_coordinated_actions_and_fow_isolation() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            91,
        )
        .unwrap();

        // Tiered costs check
        assert_eq!(CoordinatedAction::EmergencyDcPush { ship_id: 1 }.cp_cost(), 1);
        assert_eq!(
            CoordinatedAction::ConcentratedFire {
                ship_ids: vec![1, 2],
                target_ship_id: 5
            }
            .cp_cost(),
            2
        );
        assert_eq!(
            CoordinatedAction::TorpedoWall {
                ship_ids: vec![1, 2],
                target_ship_id: Some(5),
                target_hex: None,
                pulse: 2,
                speed_setting: crate::torpedo::TorpedoSpeedSetting::Standard,
            }
            .cp_cost(),
            2
        );

        // Intel reward capped at +2/turn, while EnemySunk (+2) & EnemyFlagshipSunk (+3) bypass intel cap
        eng.state.sides[0].cp = 0;
        eng.state.sides[0].intel_cp_earned_turn = 0;
        eng.grant_cp_with_reason(1, 0, 1, CpChangeReason::IntelSpotting, true);
        eng.grant_cp_with_reason(1, 0, 1, CpChangeReason::MainStraddle, true);
        eng.grant_cp_with_reason(1, 0, 1, CpChangeReason::IntelSpotting, true);
        assert_eq!(eng.state.sides[0].cp, 2, "intel+straddle capped at +2 per turn");

        let red_dd_id = eng
            .state
            .ships
            .iter()
            .find(|s| s.side == 1 && !s.is_flagship)
            .unwrap()
            .id;
        let red_flag_id = eng
            .state
            .ships
            .iter()
            .find(|s| s.side == 1 && s.is_flagship)
            .unwrap()
            .id;
        eng.award_sink_cp_for_ship(2, red_dd_id);
        assert_eq!(eng.state.sides[0].cp, 4, "sinking enemy warship grants +2 CP bypassing intel cap");
        eng.state.sides[0].cp = 2;
        eng.award_sink_cp_for_ship(3, red_flag_id);
        assert_eq!(eng.state.sides[0].cp, 5, "sinking enemy flagship grants +3 CP");

        // FoW isolation: Blue's cp_changed events never appear in Red's view_for(1)
        assert!(
            eng.view_for(0).events.iter().any(|e| matches!(e.payload, Some(LogEventPayload::CpChanged { side: 0, .. }))),
            "blue must see its own cp_changed logs"
        );
        assert!(
            eng.view_for(1).events.iter().all(|e| !matches!(e.payload, Some(LogEventPayload::CpChanged { side: 0, .. }))),
            "red must never see blue's cp_changed logs"
        );

        // EmergencyDcPush (1 CP) extinguishes 1 fire stack immediately & boosts EoT DC; dedup blocks double-use
        // ConcentratedFire (2 CP) requires spotted enemy in range, chain <= 4 hexes, and mutually exclusive w/ DC Push
        let blue_bb_idx = eng.state.ships.iter().position(|s| s.side == 0 && s.design.hull.ship_class == ShipClass::BB).unwrap();
        let blue_ca_idx = eng.state.ships.iter().position(|s| s.side == 0 && s.design.hull.ship_class == ShipClass::CA).unwrap();
        let blue_dd_idx = eng.state.ships.iter().position(|s| s.side == 0 && s.design.hull.ship_class == ShipClass::DD).unwrap();
        let blue_bb_id = eng.state.ships[blue_bb_idx].id;
        let blue_ca_id = eng.state.ships[blue_ca_idx].id;
        let blue_dd_id = eng.state.ships[blue_dd_idx].id;
        let target_id = red_dd_id;
        let target_idx = eng.state.ships.iter().position(|s| s.id == target_id).unwrap();

        eng.state.ships[target_idx].pos = Hex::from_offset(14, 10);
        eng.state.intel[0].insert(target_id, crate::spotting::DetectionTier::Tier2Spotted);
        eng.state.ships[blue_bb_idx].pos = Hex::from_offset(6, 10);
        eng.state.ships[blue_bb_idx].fire_stacks = 2;
        eng.state.ships[blue_bb_idx].telegraph = Telegraph::Flank;
        eng.state.ships[blue_ca_idx].pos = Hex::from_offset(8, 10);
        eng.state.ships[blue_ca_idx].straddle_target = Some(target_id);
        eng.state.ships[blue_ca_idx].straddle_bonus = 0.12;
        eng.state.ships[blue_dd_idx].pos = Hex::from_offset(10, 10);
        eng.state.ships[blue_dd_idx].straddle_bonus = 0.0;
        eng.state.sides[0].cp = 5;

        let mut bb_ord = ShipOrder::hold(blue_bb_id);
        bb_ord.telegraph = Some(Telegraph::Flank);
        bb_ord.primary_target = Some(target_id);
        let mut ca_ord = ShipOrder::hold(blue_ca_id);
        ca_ord.cease_fire = true; // must be overridden by ConcentratedFire lock

        eng.submit_orders(
            0,
            TurnOrders {
                ship_orders: vec![bb_ord, ca_ord],
                coordinated_actions: vec![
                    CoordinatedAction::EmergencyDcPush { ship_id: blue_bb_id },
                    CoordinatedAction::EmergencyDcPush { ship_id: blue_bb_id }, // duplicate same-kind ignored
                    CoordinatedAction::ConcentratedFire {
                        ship_ids: vec![blue_bb_id, blue_ca_id], // bb blocked by DC Push -> fails (<2 valid)
                        target_ship_id: target_id,
                    },
                    CoordinatedAction::ConcentratedFire {
                        ship_ids: vec![blue_ca_id, blue_dd_id],
                        target_ship_id: target_id,
                    },
                ],
            },
        )
        .unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();

        assert_eq!(eng.state.sides[0].cp, 2, "5 - 1 (DC) - 2 (ConcFire) = 2");
        assert_eq!(eng.state.ships[blue_bb_idx].fire_stacks, 1, "DC Push immediately removes 1 fire stack");
        assert!(eng.state.ships[blue_bb_idx].dc_boost_this_turn);
        assert!(eng.state.ships[blue_bb_idx].telegraph <= Telegraph::Half, "DC Push clamps telegraph <= Half");
        assert!(!eng.state.ships[blue_bb_idx].cease_fire_active, "DC Push must not leave persistent cease_fire_active");
        assert_eq!(eng.state.ships[blue_bb_idx].primary_target, None, "DC Push clears primary_target");
        assert!(!eng.state.ships[blue_ca_idx].cease_fire_active, "ConcFire lock overrides cease_fire");
        assert_eq!(eng.state.ships[blue_ca_idx].primary_target, Some(target_id));
        assert!(
            (eng.state.ships[blue_dd_idx].straddle_bonus - 0.12).abs() < 1e-6,
            "ConcentratedFire shares highest straddle bonus across participants"
        );
    }

    #[test]
    fn coord_actions_chain_locks_interrupts_and_torpedo_wall_blind_fire_cancel() {
        use crate::engine::{are_ships_chain_connected, COORD_CHAIN_MAX_DIST};
        assert!(are_ships_chain_connected(
            &[Hex::from_offset(2, 2), Hex::from_offset(6, 2), Hex::from_offset(10, 2)],
            COORD_CHAIN_MAX_DIST
        ));
        assert!(!are_ships_chain_connected(
            &[Hex::from_offset(2, 2), Hex::from_offset(7, 2)],
            COORD_CHAIN_MAX_DIST
        ));

        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            123,
        )
        .unwrap();

        let bb_idx = eng.state.ships.iter().position(|s| s.side == 0 && s.design.hull.ship_class == ShipClass::BB).unwrap();
        let ca_idx = eng.state.ships.iter().position(|s| s.side == 0 && s.design.hull.ship_class == ShipClass::CA).unwrap();
        let dd1_idx = eng.state.ships.iter().position(|s| s.side == 0 && s.design.hull.ship_class == ShipClass::DD).unwrap();
        let dd2_idx = eng.state.ships.iter().rposition(|s| s.side == 0 && s.design.hull.ship_class == ShipClass::DD).unwrap();
        let enemy_idx = eng.state.ships.iter().position(|s| s.side == 1).unwrap();
        let bb_id = eng.state.ships[bb_idx].id;
        let ca_id = eng.state.ships[ca_idx].id;
        let dd1_id = eng.state.ships[dd1_idx].id;
        let dd2_id = eng.state.ships[dd2_idx].id;
        let enemy_id = eng.state.ships[enemy_idx].id;

        // Place ships in a chain; enemy spotted in gun range
        eng.state.ships[bb_idx].pos = Hex::from_offset(6, 8);
        eng.state.ships[bb_idx].smoke_charges_left = 1;
        eng.state.ships[ca_idx].pos = Hex::from_offset(9, 8);
        eng.state.ships[ca_idx].smoke_charges_left = 1;
        eng.state.ships[enemy_idx].pos = Hex::from_offset(14, 8);
        eng.state.intel[0].insert(enemy_id, crate::spotting::DetectionTier::Tier2Spotted);
        eng.state.sides[0].spotted_ships_ever.insert(enemy_id, true);

        // Place dd1 broadside to (14, 12) and dd2 pointing straight at (14, 12) (out of broadside arc!)
        eng.state.ships[dd1_idx].pos = Hex::from_offset(10, 12);
        eng.state.ships[dd1_idx].facing = Facing::new(0); // north-east; target East/South is broadside
        eng.state.ships[dd1_idx].telegraph = Telegraph::Stop;
        eng.state.ships[dd1_idx].speed_hex = 0;
        eng.state.ships[dd2_idx].pos = Hex::from_offset(10, 10);
        eng.state.ships[dd2_idx].facing = Facing::new(2); // east; area hex (16, 10) is dead-ahead bow arc
        eng.state.ships[dd2_idx].telegraph = Telegraph::Stop;
        eng.state.ships[dd2_idx].speed_hex = 0;
        let dd2_salvos_before = eng.state.ships[dd2_idx].torpedo_salvos_left;
        eng.state.sides[0].cp = 6;

        eng.submit_orders(
            0,
            TurnOrders {
                ship_orders: vec![],
                coordinated_actions: vec![
                    CoordinatedAction::ConcentratedFire {
                        ship_ids: vec![bb_id, ca_id],
                        target_ship_id: enemy_id,
                    },
                    CoordinatedAction::TorpedoWall {
                        ship_ids: vec![dd1_id, dd2_id],
                        target_ship_id: None,
                        target_hex: Some(Hex::from_offset(16, 10)),
                        pulse: 1,
                        speed_setting: crate::torpedo::TorpedoSpeedSetting::HighSpeed,
                    },
                ],
            },
        )
        .unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        assert_eq!(eng.state.sides[0].cp, 2, "6 - 2 (ConcFire) - 2 (TorpWall) = 2");

        // Test ConcentratedFire emergency restrictions: Turn and ShiftFire blocked (0 CP charged; PopSmoke removed)
        eng.state.phase = Phase::InterruptPause {
            pulse: 1,
            pending_sides: [true, false],
        };
        eng.submit_interrupt_orders(
            0,
            vec![
                EmergencyOrder {
                    ship_id: ca_id,
                    action: EmergencyAction::Turn(TurnCmd::Left),
                },
                EmergencyOrder {
                    ship_id: ca_id,
                    action: EmergencyAction::ShiftFire(None),
                },
            ],
        )
        .unwrap();
        assert_eq!(eng.state.sides[0].cp, 2, "blocked emergency orders must not charge CP on ConcFire ship");
        assert!(!eng.state.ships[ca_idx].smoke_active);
        assert_eq!(eng.state.ships[ca_idx].primary_target, Some(enemy_id));

        // Reset to Resolving pulse 1 so scheduled TorpedoWall executes at P1
        eng.state.phase = Phase::Resolving { pulse: 1 };
        run_one_turn(&mut eng);
        assert_eq!(
            eng.state.ships[dd2_idx].torpedo_salvos_left, dd2_salvos_before,
            "out-of-arc TorpedoWall ship must cancel without spending torpedoes"
        );
        assert!(
            eng.view_for(0).events.iter().any(|e| matches!(
                e.payload,
                Some(LogEventPayload::TorpedoWallShipCanceled { ship_id }) if ship_id == dd2_id
            )),
            "safe arc cancel event must be visible to owning side"
        );
        assert!(
            eng.view_for(1).events.iter().all(|e| !matches!(
                e.payload,
                Some(LogEventPayload::TorpedoWallShipCanceled { .. })
            )),
            "safe arc cancel event must not leak to opponent"
        );
    }

    #[test]
    fn aviation_catapult_caps_and_omnidirectional_cv_launch() {
        let reg = DataRegistry::load_default().unwrap();
        let blue = vec![
            ShipBlueprintConfig::stock("BB Flag", "bb_queen_elizabeth")
                .with_equipment(&["floatplane_rig"]),
            ShipBlueprintConfig::stock("BB Stock", "bb_queen_elizabeth"),
            ShipBlueprintConfig::stock("Myoko Dual", "ca_myoko"),
            ShipBlueprintConfig::stock("Hosho CV", "cv_hosho"),
            ShipBlueprintConfig::stock("Blue DD", "dd_v_and_w"),
        ];
        let red = vec![
            ShipBlueprintConfig::stock("Red BB", "bb_queen_elizabeth"),
            ShipBlueprintConfig::stock("Red DD", "dd_v_and_w"),
        ];
        let mut eng = BattleEngine::new_with_budgets(
            reg,
            "meeting",
            &blue,
            &red,
            2000,
            2000,
            42,
        )
        .unwrap();
        eng.state.weather = WeatherKind::Clear;
        eng.state.wind_dir = Facing::new(0); // Headwind is dir 3

        let (bb_rig_id, bb_stock_id, myoko_id, cv_id, enemy_id) = {
            let b0 = eng.state.ships.iter().find(|s| s.design.name == "BB Flag").unwrap().id;
            let b1 = eng.state.ships.iter().find(|s| s.design.name == "BB Stock").unwrap().id;
            let m = eng.state.ships.iter().find(|s| s.design.name == "Myoko Dual").unwrap().id;
            let c = eng.state.ships.iter().find(|s| s.design.name == "Hosho CV").unwrap().id;
            let e = eng.state.ships.iter().find(|s| s.design.name == "Red BB").unwrap().id;
            (b0, b1, m, c, e)
        };

        // floatplane_rig upgrades bb_queen_elizabeth catapults from 1 -> 2
        assert_eq!(
            eng.state.ships.iter().find(|s| s.id == bb_rig_id).unwrap().design.catapults,
            2
        );
        assert_eq!(
            eng.state.ships.iter().find(|s| s.id == bb_stock_id).unwrap().design.catapults,
            1
        );
        assert_eq!(
            eng.state.ships.iter().find(|s| s.id == myoko_id).unwrap().design.catapults,
            2
        );

        // Place CV downwind (facing dir 0 == wind_dir, 180 deg from headwind)
        for s in &mut eng.state.ships {
            if s.id == cv_id {
                s.facing = Facing::new(0);
                s.telegraph = Telegraph::Half;
                s.sync_speed();
            }
        }
        eng.state.intel[0].insert(enemy_id, crate::spotting::DetectionTier::Tier2Spotted);

        let dest_a = Hex::from_offset(18, 12);
        let dest_b = Hex::from_offset(22, 16);

        let mut ord_myoko = ShipOrder::hold(myoko_id);
        ord_myoko.launch_air_missions = vec![
            crate::aviation::AirMission::SectorRecon { center: dest_a },
            crate::aviation::AirMission::ArtillerySpotting {
                target_ship_id: enemy_id,
                spot_for_ship_id: Some(bb_rig_id), // floatplane must override to mother ship!
            },
        ];

        let mut ord_bb_stock = ShipOrder::hold(bb_stock_id);
        ord_bb_stock.launch_air_missions = vec![
            crate::aviation::AirMission::SectorRecon { center: dest_a },
            crate::aviation::AirMission::SectorRecon { center: dest_b },
        ];

        let mut ord_cv = ShipOrder::hold(cv_id);
        ord_cv.telegraph = Some(Telegraph::Half);
        ord_cv.launch_air_missions = vec![
            crate::aviation::AirMission::ArtillerySpotting {
                target_ship_id: enemy_id,
                spot_for_ship_id: None, // CV defaults to alive flagship bb_rig_id
            },
            crate::aviation::AirMission::FighterIntercept { center: dest_a, escort_ship_id: None }, // capped to 1/turn
        ];

        eng.submit_orders(
            0,
            TurnOrders {
                ship_orders: vec![ord_myoko, ord_bb_stock, ord_cv],
                coordinated_actions: vec![],
            },
        )
        .unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();

        let myoko_flights: Vec<_> = eng
            .state
            .flights
            .iter()
            .filter(|f| f.home_ship_id == myoko_id)
            .collect();
        assert_eq!(myoko_flights.len(), 2, "dual-catapult ca_myoko launches 2 floatplanes in 1 turn");
        let myoko_spot = myoko_flights
            .iter()
            .find(|f| matches!(f.mission, crate::aviation::AirMission::ArtillerySpotting { .. }))
            .unwrap();
        assert_eq!(
            myoko_spot.active_artillery_spot(),
            Some((enemy_id, myoko_id)),
            "floatplane spotting beneficiary must lock to mother ship"
        );
        assert_eq!(myoko_spot.strength, 2);
        assert_eq!(myoko_spot.max_strength, 2);
        assert_eq!(myoko_spot.endurance_turns, 4);

        let bb_stock_flights = eng
            .state
            .flights
            .iter()
            .filter(|f| f.home_ship_id == bb_stock_id)
            .count();
        assert_eq!(bb_stock_flights, 1, "single-catapult stock BB caps at 1 launch/turn");

        let cv_flights: Vec<_> = eng
            .state
            .flights
            .iter()
            .filter(|f| f.home_ship_id == cv_id)
            .collect();
        assert_eq!(cv_flights.len(), 1, "CV launches omnidirectionally downwind and caps at 1/turn");
        assert_eq!(
            cv_flights[0].active_artillery_spot(),
            Some((enemy_id, bb_rig_id)),
            "CV spotting with None beneficiary defaults to alive flagship"
        );

        // Verify CV blocks launch when Slow or Turning without consuming airframes
        let mut eng2 = BattleEngine::new_with_budgets(
            DataRegistry::load_default().unwrap(),
            "meeting",
            &[
                ShipBlueprintConfig::stock("Hosho CV", "cv_hosho"),
                ShipBlueprintConfig::stock("Blue DD", "dd_v_and_w"),
            ],
            &[
                ShipBlueprintConfig::stock("Red BB", "bb_queen_elizabeth"),
                ShipBlueprintConfig::stock("Red DD", "dd_v_and_w"),
            ],
            2000,
            2000,
            7,
        )
        .unwrap();
        let cv2_id = eng2.state.ships.iter().find(|s| s.design.name == "Hosho CV").unwrap().id;
        let recon_before = eng2.state.ships.iter().find(|s| s.id == cv2_id).unwrap().recon_flights_left;
        {
            let cv = eng2.state.ships.iter_mut().find(|s| s.id == cv2_id).unwrap();
            cv.telegraph = Telegraph::Slow;
            cv.sync_speed();
        }
        let mut slow_ord = ShipOrder::hold(cv2_id);
        slow_ord.telegraph = Some(Telegraph::Slow);
        slow_ord.launch_air_missions = vec![crate::aviation::AirMission::SectorRecon { center: dest_a }];
        eng2.submit_orders(0, TurnOrders { ship_orders: vec![slow_ord], coordinated_actions: vec![] }).unwrap();
        eng2.submit_orders(1, TurnOrders::default()).unwrap();
        assert!(eng2.state.flights.is_empty(), "Slow telegraph blocks CV launch");
        assert_eq!(
            eng2.state.ships.iter().find(|s| s.id == cv2_id).unwrap().recon_flights_left,
            recon_before
        );

        let mut eng3 = BattleEngine::new_with_budgets(
            DataRegistry::load_default().unwrap(),
            "meeting",
            &[
                ShipBlueprintConfig::stock("Hosho CV", "cv_hosho"),
                ShipBlueprintConfig::stock("Blue DD", "dd_v_and_w"),
            ],
            &[
                ShipBlueprintConfig::stock("Red BB", "bb_queen_elizabeth"),
                ShipBlueprintConfig::stock("Red DD", "dd_v_and_w"),
            ],
            2000,
            2000,
            8,
        )
        .unwrap();
        let cv3_id = eng3.state.ships.iter().find(|s| s.design.name == "Hosho CV").unwrap().id;
        let recon3_before = eng3.state.ships.iter().find(|s| s.id == cv3_id).unwrap().recon_flights_left;
        let mut turn_ord = ShipOrder::hold(cv3_id);
        turn_ord.telegraph = Some(Telegraph::Half);
        turn_ord.turn = TurnCmd::Left;
        turn_ord.launch_air_missions = vec![crate::aviation::AirMission::SectorRecon { center: dest_a }];
        eng3.submit_orders(0, TurnOrders { ship_orders: vec![turn_ord], coordinated_actions: vec![] }).unwrap();
        eng3.submit_orders(1, TurnOrders::default()).unwrap();
        // Deferred to pulse 3 (rudder lag 2 -> turn completes on P2 -> launch on P3)
        assert!(eng3.state.flights.is_empty(), "turning CV must NOT launch immediately on P1");
        assert_eq!(
            eng3.state.ships.iter().find(|s| s.id == cv3_id).unwrap().pending_air_launch.as_ref().map(|(p, _)| *p),
            Some(3),
            "turning CV schedules deferred launch on P3"
        );
        // Step P1 and P2: still not launched
        let _ = eng3.step();
        let _ = eng3.step();
        assert!(eng3.state.flights.is_empty(), "deferred CV flight must not launch before P3");
        // Step P3: launched with speed 9
        let _ = eng3.step();
        let spawned = eng3.state.flights.iter().find(|f| f.home_ship_id == cv3_id).expect("deferred flight spawns on P3");
        assert_eq!(spawned.speed_hex_per_turn, 9, "carrier flight speed is 9 hex/turn");
        assert_eq!(
            eng3.state.ships.iter().find(|s| s.id == cv3_id).unwrap().recon_flights_left,
            recon3_before - 1
        );
    }

    #[test]
    fn artillery_spotting_beneficiary_smoke_bypass_and_straddle_gain() {
        let reg = DataRegistry::load_default().unwrap();
        let blue = vec![
            ShipBlueprintConfig::stock("Spotter BB", "bb_queen_elizabeth"),
            ShipBlueprintConfig::stock("Sibling BB", "bb_queen_elizabeth"),
            ShipBlueprintConfig::stock("Blue DD", "dd_v_and_w"),
        ];
        let red = vec![
            ShipBlueprintConfig::stock("Target BB", "bb_queen_elizabeth"),
            ShipBlueprintConfig::stock("Red DD", "dd_v_and_w"),
        ];
        let mut eng = BattleEngine::new_with_budgets(reg, "meeting", &blue, &red, 2000, 2000, 55).unwrap();
        eng.state.weather = WeatherKind::Clear;
        let (bb0, bb1, tgt) = {
            let b0 = eng.state.ships.iter().find(|s| s.design.name == "Spotter BB").unwrap().id;
            let b1 = eng.state.ships.iter().find(|s| s.design.name == "Sibling BB").unwrap().id;
            let t = eng.state.ships.iter().find(|s| s.design.name == "Target BB").unwrap().id;
            (b0, b1, t)
        };
        let tpos = Hex::from_offset(20, 18);
        for s in &mut eng.state.ships {
            s.telegraph = Telegraph::Stop;
            s.sync_speed();
            if s.id == bb0 {
                s.pos = Hex::from_offset(12, 18);
                s.facing = Facing::new(0);
            } else if s.id == bb1 {
                s.pos = Hex::from_offset(12, 20);
                s.facing = Facing::new(0);
            } else if s.id == tgt {
                s.pos = tpos;
                s.facing = Facing::new(3);
            } else {
                s.disengaged = true;
            }
        }
        // Light smoke over target: ignored by beneficiary spotting, penalizes sibling
        eng.state.mist.add_smoke(tpos, 1, false);
        eng.state.mist.cells.get_mut(&tpos).unwrap().density = crate::weather::CoverDensity::Light;
        assert_eq!(eng.state.mist.smoke_gunnery_penalty(Hex::from_offset(12, 18), tpos, true), 0.0);
        assert_eq!(eng.state.mist.smoke_gunnery_penalty(Hex::from_offset(12, 20), tpos, false), 0.20);

        eng.state.intel[0].insert(tgt, crate::spotting::DetectionTier::Tier2Spotted);
        let spot_hex = Hex::from_offset(17, 18); // distance 3 from (20,18)
        eng.state.flights.push(crate::aviation::AirFlight {
            id: 700,
            owner_side: 0,
            home_ship_id: bb0,
            is_floatplane: true,
            kind: crate::aviation::AirKind::Recon,
            pos: spot_hex,
            prev_pos: None,
            last_known_dest: tpos,
            speed_hex_per_turn: 8,
            recon_radius: 3,
            endurance_turns: 4,
            mission: crate::aviation::AirMission::ArtillerySpotting {
                target_ship_id: tgt,
                spot_for_ship_id: Some(bb0),
            },
            strength: 2,
            max_strength: 2,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: false,
            active: true,
        });

        let mut o0 = ShipOrder::hold(bb0);
        o0.primary_target = Some(tgt);
        let mut o1 = ShipOrder::hold(bb1);
        o1.primary_target = Some(tgt);
        eng.submit_orders(0, TurnOrders { ship_orders: vec![o0, o1], coordinated_actions: vec![] }).unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        run_one_turn(&mut eng);

        let s0 = eng.state.ships.iter().find(|s| s.id == bb0).unwrap();
        let s1 = eng.state.ships.iter().find(|s| s.id == bb1).unwrap();
        assert!(
            s0.straddle_bonus > s1.straddle_bonus,
            "beneficiary ship ({}) should outpace sibling ({}) in straddle gain",
            s0.straddle_bonus,
            s1.straddle_bonus
        );
    }

    #[test]
    fn air_avoidance_fow_secondary_aa_and_floatplane_lifecycle() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new_with_budgets(
            reg,
            "meeting",
            &[
                ShipBlueprintConfig::stock("Myoko", "ca_myoko"),
                ShipBlueprintConfig::stock("Blue DD", "dd_v_and_w"),
            ],
            &[
                ShipBlueprintConfig::stock("Red BB", "bb_queen_elizabeth"),
                ShipBlueprintConfig::stock("Red CV", "cv_hosho"),
                ShipBlueprintConfig::stock("Red DD", "dd_v_and_w"),
            ],
            2000,
            2000,
            99,
        )
        .unwrap();
        eng.state.weather = WeatherKind::Clear;
        let blue_id = eng.state.ships.iter().find(|s| s.design.name == "Myoko").unwrap().id;
        let red_bb_id = eng.state.ships.iter().find(|s| s.design.name == "Red BB").unwrap().id;
        let red_cv_id = eng.state.ships.iter().find(|s| s.design.name == "Red CV").unwrap().id;

        let blue_pos = Hex::from_offset(10, 18);
        let red_pos = Hex::from_offset(20, 18);
        for s in &mut eng.state.ships {
            s.telegraph = Telegraph::Stop;
            s.sync_speed();
            if s.id == blue_id {
                s.pos = blue_pos;
            } else if s.id == red_bb_id {
                s.pos = red_pos;
                // Cease fire & HoldFire must NOT silence AA!
                s.cease_fire_active = true;
                s.secondary_stance = crate::gunnery::SecondaryStance::HoldFire;
            } else if s.id == red_cv_id {
                s.pos = Hex::from_offset(35, 18);
            } else {
                s.disengaged = true;
            }
        }
        eng.state.intel[0].insert(red_bb_id, crate::spotting::DetectionTier::Tier2Spotted);
        eng.state.intel[0].insert(red_cv_id, crate::spotting::DetectionTier::Undetected);

        // Verify AA power ignores cease_fire / HoldFire
        let red_bb = eng.state.ships.iter().find(|s| s.id == red_bb_id).unwrap();
        let aa_full = eng.ship_secondary_aa_power(red_bb);
        assert!(aa_full > 0.0, "secondary AA must ignore cease_fire and HoldFire");

        // Verify 3-hex avoidance on spotted enemy vs NO avoidance on undetected enemy
        let mut fp_spot = crate::aviation::AirFlight {
            id: 801,
            owner_side: 0,
            home_ship_id: blue_id,
            is_floatplane: true,
            kind: crate::aviation::AirKind::Recon,
            pos: Hex::from_offset(15, 18),
            prev_pos: None,
            last_known_dest: red_pos,
            speed_hex_per_turn: 8,
            recon_radius: 3,
            endurance_turns: 4,
            mission: crate::aviation::AirMission::ArtillerySpotting {
                target_ship_id: red_bb_id,
                spot_for_ship_id: Some(blue_id),
            },
            strength: 2,
            max_strength: 2,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: false,
            active: true,
        };
        BattleEngine::step_flight_avoiding_enemies(&mut fp_spot, red_pos, 6, &[red_pos], 40, 36, false, true, false);
        assert_eq!(fp_spot.pos.distance(red_pos), 3, "ArtillerySpotting holds at 3-hex standoff");

        let mut strike = crate::aviation::AirFlight {
            id: 802,
            owner_side: 0,
            home_ship_id: blue_id,
            is_floatplane: false,
            kind: crate::aviation::AirKind::Torpedo,
            pos: Hex::from_offset(15, 18),
            prev_pos: None,
            last_known_dest: red_pos,
            speed_hex_per_turn: 8,
            recon_radius: 2,
            endurance_turns: 5,
            mission: crate::aviation::AirMission::TorpedoHarassment { target_ship_id: red_bb_id },
            strength: 3,
            max_strength: 3,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: true,
            active: true,
        };
        strike.step_toward(red_pos, 6);
        assert!(strike.pos.distance(red_pos) <= 2, "TorpedoHarassment charges inside 2 hexes");

        // Verify spotted_enemy_flights <= 6 hexes FoW
        eng.state.flights.push(crate::aviation::AirFlight {
            id: 901,
            owner_side: 1,
            home_ship_id: red_cv_id,
            is_floatplane: false,
            kind: crate::aviation::AirKind::Recon,
            pos: Hex::from_offset(16, 18), // distance 6 from blue_pos (10,18)
            prev_pos: None,
            last_known_dest: blue_pos,
            speed_hex_per_turn: 8,
            recon_radius: 5,
            endurance_turns: 5,
            mission: crate::aviation::AirMission::SectorRecon { center: blue_pos },
            strength: 3,
            max_strength: 3,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: false,
            active: true,
        });
        eng.state.flights.push(crate::aviation::AirFlight {
            id: 902,
            owner_side: 1,
            home_ship_id: red_cv_id,
            is_floatplane: true,
            kind: crate::aviation::AirKind::Recon,
            pos: Hex::from_offset(17, 18), // distance 7 from blue_pos (10,18)
            prev_pos: None,
            last_known_dest: red_pos,
            speed_hex_per_turn: 8,
            recon_radius: 5,
            endurance_turns: 4,
            mission: crate::aviation::AirMission::SectorRecon { center: red_pos },
            strength: 2,
            max_strength: 2,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: false,
            active: true,
        });
        let view0 = eng.view_for(0);
        assert!(view0.spotted_enemy_flights.iter().any(|f| f.id == 901));
        assert!(!view0.spotted_enemy_flights.iter().any(|f| f.id == 902));

        // Verify 2-HP floatplane AA: 1st hit damages & forces RTB, 2nd hit shoots down
        eng.state.flights.clear();
        let aa_toward = eng.ship_secondary_aa_power_toward(red_bb, Hex::from_offset(20, 17)).0;
        let aa_hit_p = (aa_toward * 0.018).clamp(0.0, 0.55);
        let aa_hit_seed = (1u64..1000)
            .find(|&sd| crate::rng::DeterministicRng::from_seed(sd).chance(aa_hit_p))
            .unwrap();
        let near_red = Hex::from_offset(20, 17); // dist 1 from red_pos (20,18) -> 1.0x AA
        eng.state.intel[0].insert(red_bb_id, crate::spotting::DetectionTier::Undetected);
        eng.state.flights.push(crate::aviation::AirFlight {
            id: 909,
            owner_side: 0,
            home_ship_id: blue_id,
            is_floatplane: true,
            kind: crate::aviation::AirKind::Recon,
            pos: near_red,
            prev_pos: None,
            last_known_dest: near_red,
            speed_hex_per_turn: 8,
            recon_radius: 5,
            endurance_turns: 4,
            mission: crate::aviation::AirMission::SectorRecon { center: near_red },
            strength: 2,
            max_strength: 2,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: false,
            active: true,
        });
        eng.rng = crate::rng::DeterministicRng::from_seed(aa_hit_seed);
        eng.move_flights_on_pulse(2);
        let f909 = eng.state.flights.iter().find(|f| f.id == 909).unwrap();
        assert_eq!(f909.strength, 1, "first AA hit drops floatplane from 2 -> 1 HP");
        assert!(matches!(f909.mission, crate::aviation::AirMission::ReturnToCarrier));
        assert!(eng.view_for(0).events.iter().any(|e| matches!(
            e.payload,
            Some(LogEventPayload::AirDamagedByAa { flight_id: 909, is_floatplane: true, .. })
        )));
        // Place back inside red_bb AA envelope (still RTB) for 2nd hit -> shot down
        eng.state.flights.iter_mut().find(|f| f.id == 909).unwrap().pos = near_red;
        eng.rng = crate::rng::DeterministicRng::from_seed(aa_hit_seed);
        eng.move_flights_on_pulse(4);
        assert!(eng.state.flights.iter().all(|f| f.id != 909 || !f.active));
        assert!(eng.view_for(0).events.iter().any(|e| matches!(
            e.payload,
            Some(LogEventPayload::AirShotDownByAa { flight_id: 909, is_floatplane: true, .. })
        )));

        // Verify floatplane recovery requires <= Half speed & straight course (Flank blocks, Half recovers into 2-turn rearm)
        eng.state.flights.clear();
        {
            let m = eng.state.ships.iter_mut().find(|s| s.id == blue_id).unwrap();
            m.floatplanes_left = 1;
            m.telegraph = Telegraph::Flank;
            m.turned_sharply_this_turn = true;
            m.fire_stacks = 0;
            m.sync_speed();
        }
        eng.state.flights.push(crate::aviation::AirFlight {
            id: 910,
            owner_side: 0,
            home_ship_id: blue_id,
            is_floatplane: true,
            kind: crate::aviation::AirKind::Recon,
            pos: blue_pos,
            prev_pos: None,
            last_known_dest: blue_pos,
            speed_hex_per_turn: 8,
            recon_radius: 5,
            endurance_turns: 3,
            mission: crate::aviation::AirMission::ReturnToCarrier,
            strength: 1,
            max_strength: 2,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: false,
            active: true,
        });
        eng.state.phase = Phase::EndOfTurn;
        eng.step().unwrap();
        let m_flank = eng.state.ships.iter().find(|s| s.id == blue_id).unwrap();
        assert!(m_flank.rearming_floatplanes.is_empty(), "floatplane must NOT recover at Flank");
        assert!(eng.state.flights.iter().any(|f| f.id == 910 && f.active && f.endurance_turns == 3));

        // Slow to Half with straight course -> recovers cleanly on next EoT
        {
            let m = eng.state.ships.iter_mut().find(|s| s.id == blue_id).unwrap();
            m.telegraph = Telegraph::Half;
            m.turned_sharply_this_turn = false;
            m.pending_turn = None;
            m.turning_cooldown_pulses = 0;
            m.sync_speed();
        }
        eng.state.phase = Phase::EndOfTurn;
        eng.step().unwrap();
        let m_after = eng.state.ships.iter().find(|s| s.id == blue_id).unwrap();
        assert_eq!(m_after.rearming_floatplanes, vec![1], "floatplane recovers at Half straight course into unified 1-turn EoT rearm");
        eng.state.phase = Phase::EndOfTurn;
        eng.step().unwrap();
        let m_rearmed = eng.state.ships.iter().find(|s| s.id == blue_id).unwrap();
        assert!(m_rearmed.rearming_floatplanes.is_empty());
        assert_eq!(m_rearmed.floatplanes_left, 2);

        // 4-fire mother ship: loiter 1 EoT, then ditch with heavy_fire on 2nd EoT
        let hold_fire_seed = (1u64..500)
            .find(|&sd| {
                let mut r = crate::rng::DeterministicRng::from_seed(sd);
                !r.chance(0.06) && !r.chance(0.45 * 0.75)
            })
            .unwrap();
        let m_pos = eng.state.ships.iter().find(|s| s.id == blue_id).unwrap().pos;
        {
            let m = eng.state.ships.iter_mut().find(|s| s.id == blue_id).unwrap();
            m.telegraph = Telegraph::Half;
            m.dc_priority = crate::combat::DcPriority::Flooding;
            m.fire_stacks = 4;
            m.flooding_severity = 0;
            m.sync_speed();
        }
        eng.state.flights.push(crate::aviation::AirFlight {
            id: 911,
            owner_side: 0,
            home_ship_id: blue_id,
            is_floatplane: true,
            kind: crate::aviation::AirKind::Recon,
            pos: m_pos,
            prev_pos: None,
            last_known_dest: m_pos,
            speed_hex_per_turn: 8,
            recon_radius: 5,
            endurance_turns: 2,
            mission: crate::aviation::AirMission::ReturnToCarrier,
            strength: 2,
            max_strength: 2,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: false,
            active: true,
        });
        eng.rng = crate::rng::DeterministicRng::from_seed(hold_fire_seed);
        eng.state.phase = Phase::EndOfTurn;
        eng.step().unwrap();
        assert!(
            eng.state.flights.iter().any(|f| f.id == 911 && f.active && f.waiting_heavy_fire_recovery),
            "floatplane loiters 1 turn over 4-fire mother ship"
        );
        {
            let m = eng.state.ships.iter_mut().find(|s| s.id == blue_id).unwrap();
            m.telegraph = Telegraph::Half;
            m.dc_priority = crate::combat::DcPriority::Flooding;
            m.fire_stacks = 4;
            m.flooding_severity = 0;
            m.sync_speed();
        }
        eng.rng = crate::rng::DeterministicRng::from_seed(hold_fire_seed);
        eng.state.phase = Phase::EndOfTurn;
        eng.step().unwrap();
        assert!(
            eng.state.flights.iter().all(|f| f.id != 911 || !f.active),
            "floatplane ditches after 2nd EoT at 4 fire stacks"
        );
        assert!(eng.view_for(0).events.iter().any(|e| matches!(
            &e.payload,
            Some(LogEventPayload::FlightLost { flight_id: 911, reason, .. }) if reason == "heavy_fire"
        )));

        // Sunk mother ship: continues mission until fuel runs out then ditches with no_home
        for s in &mut eng.state.ships {
            if s.design.name == "Blue DD" {
                s.disengaged = false;
                s.pos = Hex::from_offset(0, 0);
            }
            if s.id == blue_id {
                s.alive = false;
            }
        }
        eng.state.flights.push(crate::aviation::AirFlight {
            id: 912,
            owner_side: 0,
            home_ship_id: blue_id,
            is_floatplane: true,
            kind: crate::aviation::AirKind::Recon,
            pos: Hex::from_offset(12, 12),
            prev_pos: None,
            last_known_dest: Hex::from_offset(12, 12),
            speed_hex_per_turn: 8,
            recon_radius: 5,
            endurance_turns: 2,
            mission: crate::aviation::AirMission::SectorRecon { center: Hex::from_offset(12, 12) },
            strength: 2,
            max_strength: 2,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: false,
            active: true,
        });
        eng.state.phase = Phase::EndOfTurn;
        eng.step().unwrap();
        assert!(
            eng.state.flights.iter().any(|f| f.id == 912 && f.active && f.endurance_turns == 1),
            "sunk home floatplane continues mission while fuel remains"
        );
        eng.state.phase = Phase::EndOfTurn;
        eng.step().unwrap();
        assert!(
            eng.state.flights.iter().all(|f| f.id != 912 || !f.active),
            "sunk home floatplane ditches when fuel expires"
        );
        assert!(eng.view_for(0).events.iter().any(|e| matches!(
            &e.payload,
            Some(LogEventPayload::FlightLost { flight_id: 912, reason, .. }) if reason == "no_home"
        )));
    }

    #[test]
    fn schema_v2_refit_guards_displacement_and_refunds() {
        let reg = DataRegistry::load_default().unwrap();

        // Raw v1 JSON lacking schema_version defaults to 0 and is rejected
        let v1_json = r#"{"name":"Legacy BB","hull_id":"bb_queen_elizabeth"}"#;
        let v1_cfg: ShipBlueprintConfig = serde_json::from_str(v1_json).unwrap();
        assert!(matches!(
            validate_ship_design(&reg, &v1_cfg),
            Err(RefitError::UnsupportedSchemaVersion { found: 0, expected: 2, .. })
        ));

        // Mutex equipment conflict (enhanced_fc vs radar_fc)
        let mutex_bb = ShipBlueprintConfig::stock("Mutex BB", "bb_queen_elizabeth")
            .with_equipment(&["enhanced_fc", "radar_fc"]);
        assert!(matches!(
            validate_ship_design(&reg, &mutex_bb),
            Err(RefitError::ConflictingEquipmentGroup { .. })
        ));

        // Cross-nation main gun forbidden
        let cross_nation =
            ShipBlueprintConfig::stock("Cross CA", "ca_myoko").with_gun("gun_203_rn");
        assert!(matches!(
            validate_ship_design(&reg, &cross_nation),
            Err(RefitError::IncompatibleWeaponNation { .. })
        ));

        // Valid nation-lineage gun swap (IJN 203mm -> 155mm triple) sheds weight & refunds 60% TP
        let stripped = ShipBlueprintConfig::stock("Light Myoko", "ca_myoko")
            .with_gun("gun_155_ijn")
            .with_secondary_package(SecondaryPackage::Removed)
            .with_torpedo_package(TorpedoPackage::Removed);
        let stock_myoko =
            validate_ship_design(&reg, &ShipBlueprintConfig::stock("Stock Myoko", "ca_myoko"))
                .unwrap();
        let light_myoko = validate_ship_design(&reg, &stripped).unwrap();
        assert!(light_myoko.displacement_tons < stock_myoko.displacement_tons);
        assert!(light_myoko.total_tp < stock_myoko.total_tp);
        assert!(
            light_myoko.total_tp >= (stock_myoko.hull.base_tp as f64 * 0.85).ceil() as u32,
            "TP refund must floor at 85% of base_tp"
        );
        assert_eq!(light_myoko.hull.torpedo_tubes, 0);
        assert_eq!(light_myoko.hull.secondary_barrels, 0);

        // Historical secondary fixes on bc_kongo & ca_myoko
        assert_eq!(reg.hull("bc_kongo").unwrap().secondary_gun_id, "gun_140_ijn");
        assert_eq!(reg.hull("ca_myoko").unwrap().secondary_gun_id, "gun_127_ijn");

        // CV air wing reallocation (cv_hosho capacity = 4: 1R + 2F + 1T)
        let cv_ok = validate_ship_design(
            &reg,
            &ShipBlueprintConfig::stock("Strike Hosho", "cv_hosho").with_cv_air_wing(1, 1, 2),
        )
        .unwrap();
        assert_eq!(cv_ok.hull.carrier_recon_flights, 1);
        assert_eq!(cv_ok.hull.carrier_fighter_flights, 1);
        assert_eq!(cv_ok.hull.carrier_torpedo_flights, 2);

        let cv_bad =
            ShipBlueprintConfig::stock("Overfill Hosho", "cv_hosho").with_cv_air_wing(2, 2, 3);
        assert!(matches!(
            validate_ship_design(&reg, &cv_bad),
            Err(RefitError::InvalidCarrierAirWing { .. })
        ));

        // Overweight band reduces speed by 1 hex & buoyancy by 8%; exceeding max_tonnage errors
        let mut ow = ShipBlueprintConfig::stock("Heavy QE", "bb_queen_elizabeth")
            .with_tds(3)
            .with_armor_scheme(ArmorScheme::Distributed)
            .with_propulsion_package(PropulsionPackage::CompartmentalizedRedundancy)
            .with_turret_delta(15.0);
        ow.belt_delta_mm = 30.0;
        ow.deck_delta_mm = 10.0;
        let ow_design = validate_ship_design(&reg, &ow).unwrap();
        assert!(ow_design.is_overweight);
        assert_eq!(ow_design.max_speed_hex, reg.hull("bb_queen_elizabeth").unwrap().max_speed_hex - 1);
        assert!((ow_design.hull.buoyancy - (reg.hull("bb_queen_elizabeth").unwrap().buoyancy * 0.92).round()).abs() < 1e-6);

        let mut redline_bb = ShipBlueprintConfig::stock("Overload DD", "dd_v_and_w")
            .with_propulsion_package(PropulsionPackage::HighPressureBoost)
            .with_secondary_package(SecondaryPackage::CloseInAaBoost)
            .with_equipment(&["torp_reload", "aux_steering"]);
        redline_bb.belt_delta_mm = 20.0;
        redline_bb.deck_delta_mm = 15.0;
        redline_bb.turret_delta_mm = 20.0;
        assert!(matches!(
            validate_ship_design(&reg, &redline_bb),
            Err(RefitError::DisplacementExceeded { .. })
        ));
    }

    #[test]
    fn six_zone_damage_saturation_crit_boundaries_and_fow() {
        use crate::combat::{
            roll_midships_citadel_crit, roll_turret_zone_crit, sample_hit_zone, CritKind,
            ShellType,
        };
        use crate::rng::DeterministicRng;

        let reg = DataRegistry::load_default().unwrap();
        let mut rng = DeterministicRng::from_seed(424242);

        // 1. Waterline-only hits (torpedoes & collisions) NEVER strike Superstructure
        for _ in 0..1000 {
            let z = sample_hit_zone(&mut rng, 0, 0.0, ShellType::AP, true);
            assert_ne!(z, HullZone::Superstructure);
        }

        // 2. IRON RULE: MidshipsCitadel NEVER causes Main Magazine Detonation across 1,000 rolls
        let mut torp_dets = 0usize;
        for _ in 0..1000 {
            let c = roll_midships_citadel_crit(&mut rng, true, true);
            assert_ne!(c, CritKind::MagazineDetonation);
            if c == CritKind::TorpedoMountDetonation {
                torp_dets += 1;
            }
        }
        assert!(torp_dets > 0, "loaded oxygen deck torpedoes can sympathetically detonate");

        // Unloaded / removed deck torpedoes NEVER sympathetically detonate
        for _ in 0..1000 {
            let c = roll_midships_citadel_crit(&mut rng, false, true);
            assert_ne!(c, CritKind::MagazineDetonation);
            assert_ne!(c, CritKind::TorpedoMountDetonation);
        }

        // Fore/Aft turret zone penetrations CAN detonate magazines
        let mut mag_dets = 0usize;
        for _ in 0..1000 {
            if roll_turret_zone_crit(&mut rng, false, false, true) == CritKind::MagazineDetonation {
                mag_dets += 1;
            }
        }
        assert!(mag_dets > 0);

        // 3. 2-stage non-vital saturation (100% -> 40% -> 10%) vs vital (always 100%)
        let bb = validate_ship_design(
            &reg,
            &ShipBlueprintConfig::stock("Test QE", "bb_queen_elizabeth")
                .with_propulsion_package(PropulsionPackage::CompartmentalizedRedundancy)
                .with_equipment(&["aux_steering", "elite_dc"]),
        )
        .unwrap();
        let mut s = ShipState::new(1, 0, bb, Hex::new(5, 5), Facing::new(0));
        let start_struct = s.structure;
        s.zone_hp[HullZone::Superstructure.index()] = 60.0;
        let d1 = s.apply_zone_hit_damage(HullZone::Superstructure, 50.0);
        assert!((d1 - 50.0).abs() < 1e-6);
        s.zone_hp[HullZone::Superstructure.index()] = 30.0;
        let d2 = s.apply_zone_hit_damage(HullZone::Superstructure, 50.0);
        assert!((d2 - 20.0).abs() < 1e-6);
        s.zone_hp[HullZone::Superstructure.index()] = 0.0;
        let d3 = s.apply_zone_hit_damage(HullZone::Superstructure, 50.0);
        assert!((d3 - 5.0).abs() < 1e-6);
        assert!((start_struct - s.structure - 75.0).abs() < 1e-6);

        // 4. Boiler redundancy absorbs first destroyed boiler room; aux steering caps jammed speed at 1
        let base_spd = s.design.max_speed_hex;
        s.boiler_rooms_destroyed = 1;
        assert_eq!(s.effective_max_speed(), base_spd);
        s.boiler_rooms_destroyed = 2;
        assert_eq!(s.effective_max_speed(), base_spd.saturating_sub(1).max(1));
        s.boiler_rooms_destroyed = 0;
        s.rudder_jam_turns = 1;
        assert_eq!(s.effective_max_speed(), 1);

        // 5. Dual-state sealed buoyancy loss permanently caps pumping recovery
        s.record_buoyancy_damage(400.0, 0.35);
        assert!(s.sealed_buoyancy_loss > 0.0);
        assert!(s.effective_max_buoyancy() < s.max_buoyancy);
        // With elite_dc, sealed loss is reduced by 35% (400 * 0.35 * 0.65 = 91.0)
        assert!((s.sealed_buoyancy_loss - 91.0).abs() < 1e-6);

        // 6. FoW anti-leak: SpottedEnemyView exposes optical state & destroyed turrets ONLY (never jammed!)
        let mut eng = BattleEngine::new(
            reg,
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            77,
        )
        .unwrap();
        let enemy_id = eng.state.ships.iter().find(|sh| sh.side == 1).unwrap().id;
        eng.state.intel[0].insert(enemy_id, crate::spotting::DetectionTier::Tier2Spotted);
        if let Some(en) = eng.state.ships.iter_mut().find(|sh| sh.id == enemy_id) {
            en.zone_hp[HullZone::Bow.index()] = 0.0;
            en.zone_hp[HullZone::Superstructure.index()] = 30.0;
            en.fire_zones[FireZone::Fore.index()] = true;
            en.fire_stacks = 1;
            en.buoyancy = en.max_buoyancy * 0.50;
            if en.main_turrets.len() >= 2 {
                en.main_turrets[0].status = crate::gunnery::TurretStatus::Destroyed;
                en.main_turrets[1].status = crate::gunnery::TurretStatus::Jammed { turns_left: 2 };
            }
        }
        let v0 = eng.view_for(0);
        let spotted = v0.spotted_enemies.iter().find(|e| e.id == enemy_id).unwrap();
        assert_eq!(spotted.zone_appearances[HullZone::Bow.index()], ZoneAppearance::Charred);
        assert_eq!(
            spotted.zone_appearances[HullZone::Superstructure.index()],
            ZoneAppearance::Damaged
        );
        assert!(spotted.fire_zones[FireZone::Fore.index()]);
        assert!(spotted.heavy_draft);
        assert_eq!(spotted.destroyed_turret_labels.len(), 1);
    }

    #[test]
    fn engine_order_validation_and_security_fixes() {
        let reg = DataRegistry::load_default().unwrap();

        // 1. Overflow-safe Hex geometry
        let h_min = Hex::new(i32::MIN, 0);
        let h_max = Hex::new(i32::MAX, 0);
        assert!(!h_min.in_bounds(40, 30));
        assert!(!h_max.in_bounds(40, 30));
        let _ = h_min.distance(h_max);
        let _ = h_max + Hex::new(10, 10);
        let _ = h_min - Hex::new(10, 10);

        // 2. Speed 6 torpedo/DD boost schedule returns 6 pulses
        assert_eq!(crate::torpedo::movement_pulses(5), &[1, 2, 3, 5, 6]);
        assert_eq!(crate::torpedo::movement_pulses(6), &[1, 2, 3, 4, 5, 6]);

        // 3. Refit rejections: merchant hull, >1 flagships, HeavyOrOxygen on submerged-only BB, torp_reload without deck mounts, bad name
        let mut merch = ShipBlueprintConfig::stock("Convoy", "mc_hog_islander");
        assert!(matches!(
            validate_ship_design(&reg, &merch),
            Err(RefitError::InvalidSubsystemForHull { subsystem: "merchant_hull", .. })
        ));
        merch.hull_id = "dd_v_and_w".to_string();
        merch.name = "   ".to_string();
        assert!(matches!(
            validate_ship_design(&reg, &merch),
            Err(RefitError::InvalidShipName { .. })
        ));
        let mut nagato = ShipBlueprintConfig::stock("IJN Nagato", "bb_nagato");
        nagato.torpedo_package = TorpedoPackage::HeavyOrOxygen;
        assert!(matches!(
            validate_ship_design(&reg, &nagato),
            Err(RefitError::InvalidSubsystemForHull { subsystem: "torpedo_heavy_on_submerged", .. })
        ));
        let mut dd_no_torp = ShipBlueprintConfig::stock("NoTorp", "dd_v_and_w");
        dd_no_torp.torpedo_package = TorpedoPackage::Removed;
        dd_no_torp.equipment_ids = vec!["torp_reload".to_string()];
        assert!(matches!(
            validate_ship_design(&reg, &dd_no_torp),
            Err(RefitError::EquipmentDisallowedForClass { .. })
        ));
        let mut two_flags = iron_mist_sample_fleet();
        two_flags[1].flagship = true;
        assert!(matches!(
            validate_fleet(&reg, &two_flags, 1000),
            Err(RefitError::TooManyFlagships { count: 2 })
        ));

        // 4. CV wing turrets map to both fore & aft zones
        let cv = ShipState::new(
            99,
            0,
            validate_ship_design(&reg, &ShipBlueprintConfig::stock("HMS Argus", "cv_argus")).unwrap(),
            Hex::from_offset(5, 5),
            Facing(0),
        );
        assert!(cv.has_fore_turrets());
        assert!(cv.has_aft_turrets());

        // 5. Duplicate ship_id in TurnOrders.ship_orders keeps last order only (cannot jump Stop -> Flank)
        let mut eng = BattleEngine::new(
            reg.clone(),
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            2027,
        )
        .unwrap();
        let bb_id = eng.state.ships.iter().find(|s| s.side == 0 && s.design.hull.ship_class == ShipClass::BB).unwrap().id;
        let enemy_id = eng.state.ships.iter().find(|s| s.side == 1).unwrap().id;
        if let Some(bb) = eng.state.ships.iter_mut().find(|s| s.id == bb_id) {
            bb.telegraph = Telegraph::Stop;
            bb.sync_speed();
        }
        let mut o1 = ShipOrder::hold(bb_id);
        o1.telegraph = Some(Telegraph::Half);
        let mut o2 = ShipOrder::hold(bb_id);
        o2.telegraph = Some(Telegraph::Flank);
        o2.primary_target = Some(enemy_id); // unspotted enemy must be rejected
        eng.submit_orders(
            0,
            TurnOrders {
                ship_orders: vec![o1, o2],
                coordinated_actions: vec![],
            },
        )
        .unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        let _ = eng.step();
        let bb_after = eng.state.ships.iter().find(|s| s.id == bb_id).unwrap();
        assert_eq!(bb_after.telegraph, Telegraph::Slow, "BB must step Stop -> Slow once even with duplicate orders");
        assert_eq!(bb_after.primary_target, None);

        // 6. Out-of-bounds / out-of-range night star shell does not spend charges
        let mut n_eng = BattleEngine::new(
            reg.clone(),
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            2028,
        )
        .unwrap();
        n_eng.state.weather = WeatherKind::Night;
        let dd_id = n_eng.state.ships.iter().find(|s| s.side == 0 && s.design.hull.ship_class == ShipClass::DD).unwrap().id;
        let start_shells = n_eng.state.ships.iter().find(|s| s.id == dd_id).unwrap().star_shells_left;
        let mut ss_ord = ShipOrder::hold(dd_id);
        ss_ord.fire_star_shell = Some(Hex::new(999, 999));
        n_eng.submit_orders(0, TurnOrders { ship_orders: vec![ss_ord], coordinated_actions: vec![] }).unwrap();
        n_eng.submit_orders(1, TurnOrders::default()).unwrap();
        let dd_after = n_eng.state.ships.iter().find(|s| s.id == dd_id).unwrap();
        assert_eq!(dd_after.star_shells_left, start_shells);

        // 7. Last order overwrites earlier order in apply_interrupt_orders ([18]); subsequent call on same pulse is blocked
        let mut e_eng = BattleEngine::new(
            reg.clone(),
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            2029,
        )
        .unwrap();
        let sid = e_eng.state.ships.iter().find(|s| s.side == 0 && s.design.hull.ship_class == ShipClass::BB).unwrap().id;
        let eid = e_eng.state.ships.iter().find(|s| s.side == 1).unwrap().id;
        e_eng.state.sides[0].cp = 10;
        e_eng.state.intel[0].insert(eid, crate::spotting::DetectionTier::Tier2Spotted);
        if let Some(s) = e_eng.state.ships.iter_mut().find(|s| s.id == sid) {
            s.primary_target = Some(eid);
            s.cease_fire_active = false;
            s.telegraph = Telegraph::Half;
            s.sync_speed();
        }
        e_eng.state.sides[0].pending_interrupt_orders = vec![
            EmergencyOrder {
                ship_id: sid,
                action: EmergencyAction::ShiftFire(None),
            },
            EmergencyOrder {
                ship_id: sid,
                action: EmergencyAction::ChangeTelegraph(Telegraph::Full),
            },
        ];
        e_eng.apply_interrupt_orders(2);
        let s_after = e_eng.state.ships.iter().find(|s| s.id == sid).unwrap();
        assert!(!s_after.cease_fire_active, "earlier overwritten ShiftFire(None) must not apply");
        assert_eq!(s_after.primary_target, Some(eid));
        assert_eq!(s_after.telegraph, Telegraph::Full, "last emergency order must win");
        assert_eq!(s_after.emergency_used_pulse, Some(2));
        assert!(s_after.emergency_telegraph_used_turn);
        assert_eq!(e_eng.state.sides[0].cp, 9);
        // A second separate call on the same pulse must be blocked by emergency_used_pulse == Some(2)
        e_eng.state.sides[0].pending_interrupt_orders = vec![EmergencyOrder {
            ship_id: sid,
            action: EmergencyAction::ShiftFire(None),
        }];
        e_eng.apply_interrupt_orders(2);
        let s_after2 = e_eng.state.ships.iter().find(|s| s.id == sid).unwrap();
        assert!(!s_after2.cease_fire_active, "second call on same pulse must be blocked");
        assert_eq!(e_eng.state.sides[0].cp, 9);

        // 8. Secondary fire detonation risk doubles without flash_protection
        let p_with = crate::combat::secondary_fire_detonation_chance(3, true, false, false);
        let p_without = crate::combat::secondary_fire_detonation_chance(3, false, false, false);
        assert!((p_without - p_with * 2.0).abs() < 1e-9);
    }

    #[test]
    fn dd_patrol_escort_is_campaign_only_and_chapter_1_stage_1_scripts_work() {
        let reg = DataRegistry::load_default().unwrap();

        // 1. dd_patrol_escort is strictly blocked from PvP/skirmish designs, allowed for campaign NPCs.
        let escort_cfg = ShipBlueprintConfig::stock("哨戒護衛艦", "dd_patrol_escort");
        let err = validate_ship_design(&reg, &escort_cfg).unwrap_err();
        assert!(matches!(err, RefitError::CampaignOnlyHull(_)));
        let err_fleet = validate_fleet(&reg, &[escort_cfg.clone()], 200).unwrap_err();
        assert!(matches!(err_fleet, RefitError::CampaignOnlyHull(_)));
        assert!(crate::refit::validate_campaign_npc_fleet(&reg, &[escort_cfg], 120).is_ok());

        // 2. Chapter 1 title is pure "第一章" (no subtitle), Stage 2 preview is locked.
        let ch1 = reg.campaigns.get("chapter_1").expect("chapter_1 must exist");
        assert_eq!(ch1.name, "第一章");
        assert!(reg.campaign_stages.contains_key("ch1_s02_preview"));
        let locked_err =
            validate_campaign_fleet(&reg, "ch1_s02_preview", &[]).unwrap_err();
        assert!(matches!(locked_err, CampaignValidationError::StageLocked(_)));

        // 3. Stage 1 default blue fleet is solo stock 晴風; renaming to 島風 or adding ships fails.
        let stage = reg
            .campaign_stages
            .get("ch1_s01_mist_contact")
            .expect("ch1_s01_mist_contact stage must exist");
        assert_eq!(stage.name, "第一話：迷霧接觸");
        let default_blue: Vec<ShipBlueprintConfig> = stage
            .initial_blue_fleet
            .iter()
            .map(|s| s.blueprint.clone())
            .collect();
        assert_eq!(default_blue.len(), 1);
        assert_eq!(default_blue[0].name, "晴風");

        let mut renamed = default_blue.clone();
        renamed[0].name = "島風".to_string();
        assert!(matches!(
            validate_campaign_fleet(&reg, &stage.id, &renamed).unwrap_err(),
            CampaignValidationError::IdentityLocked { .. }
        ));

        let mut added = default_blue.clone();
        added.push(ShipBlueprintConfig::stock("Extra", "dd_v_and_w"));
        assert!(matches!(
            validate_campaign_fleet(&reg, &stage.id, &added).unwrap_err(),
            CampaignValidationError::TooManyTotalShips { count: 2, max: 1 }
                | CampaignValidationError::AddShipForbidden { .. }
        ));

        // 4. Launch Stage 1: intro radio modal fires for side 0 only; side 1 sees no transmissions.
        let mut engine =
            BattleEngine::new_campaign(reg.clone(), &stage.id, &default_blue, 193601).unwrap();
        assert_eq!(engine.state.scenario_id, "campaign_ch1_s01");
        assert_eq!(engine.state.map_id, "shattered_archipelago");
        assert_eq!(engine.state.ships.iter().filter(|s| s.side == 0).count(), 1);
        assert_eq!(engine.state.ships.iter().filter(|s| s.side == 1).count(), 1);

        let v0 = engine.view_for(0);
        let v1 = engine.view_for(1);
        assert_eq!(v0.campaign_objective_key.as_deref(), Some("ch1_s01_obj_patrol"));
        assert_eq!(v0.campaign_transmissions.len(), 1);
        assert_eq!(v0.campaign_transmissions[0].text_key, "ch1_s01_comms_intro");
        assert!(v0.campaign_transmissions[0].modal_pause);
        assert!(v1.campaign_objective_key.is_none());
        assert!(v1.campaign_transmissions.is_empty());

        let red_alpha = engine.state.ships.iter().find(|s| s.side == 1).unwrap();
        assert!(matches!(
            red_alpha.ai_directive,
            crate::model::AiDirective::PatrolArea { .. }
        ));

        // 5. Sinking the initial escort before reinforcement does NOT trigger premature victory.
        let red_alpha_id = red_alpha.id;
        engine
            .state
            .ships
            .iter_mut()
            .find(|s| s.id == red_alpha_id)
            .unwrap()
            .alive = false;
        assert!(engine.has_pending_red_reinforcements());
        engine.state.phase = Phase::EndOfTurn;
        let _ = engine.step().unwrap();
        assert!(!matches!(engine.phase(), Phase::Finished { .. }));

        // 6. Advance to Turn 3 -> flanking 2nd escort spawns with RushFlagship & warning modal.
        let mut safety = 0;
        while engine.state.turn < 3 && safety < 40 {
            safety += 1;
            match engine.phase().clone() {
                Phase::Planning => {
                    engine.submit_orders(0, TurnOrders::default()).unwrap();
                    engine.submit_orders(1, TurnOrders::default()).unwrap();
                }
                Phase::InterruptPause { pending_sides, .. } => {
                    for (s, &p) in pending_sides.iter().enumerate() {
                        if p {
                            engine.submit_interrupt_orders(s, vec![]).unwrap();
                        }
                    }
                }
                Phase::Finished { .. } => break,
                _ => {
                    let _ = engine.step().unwrap();
                }
            }
        }
        assert_eq!(engine.state.ships.iter().filter(|s| s.side == 1).count(), 2);
        assert!(!engine.has_pending_red_reinforcements());
        let escort_bravo = engine
            .state
            .ships
            .iter()
            .find(|s| s.script_tag.as_deref() == Some("escort_bravo"))
            .expect("reinforcement escort_bravo must have spawned");
        assert!(matches!(
            escort_bravo.ai_directive,
            crate::model::AiDirective::RushFlagship
        ));
        let v0_t3 = engine.view_for(0);
        assert_eq!(
            v0_t3.campaign_objective_key.as_deref(),
            Some("ch1_s01_obj_annihilate")
        );
        assert!(v0_t3
            .campaign_transmissions
            .iter()
            .any(|t| t.text_key == "ch1_s01_comms_reinforce" && t.modal_pause));
        // FoW-clean event: no raw coordinates in ReinforcementArrived message.
        assert!(v0_t3.events.iter().any(|e| matches!(
            &e.payload,
            Some(crate::model::LogEventPayload::ReinforcementArrived { side: 1, hull_id, .. })
                if hull_id == "dd_patrol_escort"
        )));

        // 7. Sinking both escorts triggers ch1_s01_all_clear and ends battle with Blue victory.
        let bravo_id = escort_bravo.id;
        engine
            .state
            .ships
            .iter_mut()
            .find(|s| s.id == bravo_id)
            .unwrap()
            .alive = false;
        engine.state.phase = Phase::EndOfTurn;
        let _ = engine.step().unwrap();
        match engine.phase() {
            Phase::Finished { winner, reason } => {
                assert_eq!(*winner, Some(0));
                assert_eq!(reason, "campaign_objective_complete");
            }
            other => panic!("expected blue campaign victory, got {other:?}"),
        }

        // 8. Sinking hero ship 晴風 immediately triggers defeat (hero_ship_sunk).
        let mut eng_loss =
            BattleEngine::new_campaign(reg.clone(), &stage.id, &default_blue, 193601).unwrap();
        let hero_id = eng_loss.state.ships.iter().find(|s| s.side == 0).unwrap().id;
        eng_loss
            .state
            .ships
            .iter_mut()
            .find(|s| s.id == hero_id)
            .unwrap()
            .alive = false;
        eng_loss.state.phase = Phase::Resolving { pulse: 1 };
        let _ = eng_loss.step().unwrap();
        match eng_loss.phase() {
            Phase::Finished { winner, reason } => {
                assert_eq!(*winner, Some(1));
                assert_eq!(reason, "hero_ship_sunk");
            }
            other => panic!("expected immediate hero_ship_sunk defeat, got {other:?}"),
        }
    }

    #[test]
    fn campaign_synthetic_stage_enforces_hull_and_equipment_restrictions() {
        let mut reg = DataRegistry::load_default().unwrap();
        let toml = r#"
[[campaign]]
id = "synth"
name = "Synth"
order = 99

[[campaign_stage]]
id = "synth_s1"
campaign_id = "synth"
order = 1
name = "Synth S1"
scenario_id = "meeting"
blue_tp_budget = 520
red_tp_budget = 450
require_screen_ship = true
allow_remove_ships = false
allow_change_initial_hull = false
allow_add_ships = true
max_added_ships = 1
allowed_new_classes = ["DD", "CL"]
forbidden_equipment = ["radar_fc", "torp_reload", "aa_director"]
forbidden_torpedo_packages = ["HeavyOrOxygen"]
new_ship_allowed_equipment = ["heavy_smoke", "star_shells", "aux_steering"]
new_ship_max_equipment_slots = 1
allow_main_gun_swap = true
allow_armor_refit = true

[[campaign_blue_ship]]
stage_id = "synth_s1"
slot_id = "slot_kent"
name = "HMS Kent"
hull_id = "ca_county"
flagship = true
equipment_ids = ["enhanced_fc", "floatplane_rig"]

[[campaign_blue_ship]]
stage_id = "synth_s1"
slot_id = "slot_vampire"
name = "HMS Vampire"
hull_id = "dd_v_and_w"
flagship = false
equipment_ids = ["heavy_smoke"]

[[campaign_red_ship]]
stage_id = "synth_s1"
name = "KMS Hipper"
hull_id = "ca_hipper"
flagship = true
"#;
        let (camps, stages) = crate::campaign::parse_campaigns_toml(toml).unwrap();
        reg.campaigns.extend(camps);
        reg.campaign_stages.extend(stages);
        let stage = reg.campaign_stages.get("synth_s1").unwrap();
        let default_blue: Vec<ShipBlueprintConfig> = stage
            .initial_blue_fleet
            .iter()
            .map(|s| s.blueprint.clone())
            .collect();

        assert!(validate_campaign_fleet(&reg, &stage.id, &default_blue).is_ok());

        let removed_one = vec![default_blue[0].clone()];
        assert!(matches!(
            validate_campaign_fleet(&reg, &stage.id, &removed_one).unwrap_err(),
            CampaignValidationError::InitialShipRemoved { .. }
        ));

        let mut swapped_hull = default_blue.clone();
        swapped_hull[0].hull_id = "ca_myoko".to_string();
        assert!(matches!(
            validate_campaign_fleet(&reg, &stage.id, &swapped_hull).unwrap_err(),
            CampaignValidationError::InitialHullChanged { .. }
        ));

        let mut bad_slot = default_blue.clone();
        bad_slot.push(
            ShipBlueprintConfig::stock("Ghost", "dd_v_and_w").with_campaign_slot("nonexistent"),
        );
        assert!(matches!(
            validate_campaign_fleet(&reg, &stage.id, &bad_slot).unwrap_err(),
            CampaignValidationError::UnknownSlotId { .. }
        ));

        let mut dup_slot = default_blue.clone();
        dup_slot.push(default_blue[1].clone());
        assert!(matches!(
            validate_campaign_fleet(&reg, &stage.id, &dup_slot).unwrap_err(),
            CampaignValidationError::DuplicateSlotId { .. }
        ));

        let mut add_ca = default_blue.clone();
        add_ca.push(ShipBlueprintConfig::stock("HMS Suffolk", "ca_county"));
        assert!(matches!(
            validate_campaign_fleet(&reg, &stage.id, &add_ca).unwrap_err(),
            CampaignValidationError::NewShipClassForbidden { .. }
        ));

        let mut add_one_cl = default_blue.clone();
        add_one_cl.push(
            ShipBlueprintConfig::stock("HMS Emerald", "cl_emerald")
                .with_equipment(&["heavy_smoke"]),
        );
        assert!(validate_campaign_fleet(&reg, &stage.id, &add_one_cl).is_ok());

        let mut add_two = add_one_cl.clone();
        add_two.push(ShipBlueprintConfig::stock("HMS Wessex", "dd_v_and_w"));
        assert!(matches!(
            validate_campaign_fleet(&reg, &stage.id, &add_two).unwrap_err(),
            CampaignValidationError::TooManyAddedShips { added: 2, max: 1 }
        ));

        let mut stage_eq = default_blue.clone();
        stage_eq[0].equipment_ids = vec!["radar_fc".to_string()];
        assert!(matches!(
            validate_campaign_fleet(&reg, &stage.id, &stage_eq).unwrap_err(),
            CampaignValidationError::EquipmentForbiddenOnStage { .. }
        ));

        let mut stage_torp = default_blue.clone();
        stage_torp[1].torpedo_package = TorpedoPackage::HeavyOrOxygen;
        assert!(matches!(
            validate_campaign_fleet(&reg, &stage.id, &stage_torp).unwrap_err(),
            CampaignValidationError::SubsystemForbiddenOnStage { .. }
        ));

        let mut new_bad_eq = default_blue.clone();
        new_bad_eq.push(
            ShipBlueprintConfig::stock("HMS Emerald", "cl_emerald")
                .with_equipment(&["enhanced_fc"]),
        );
        assert!(matches!(
            validate_campaign_fleet(&reg, &stage.id, &new_bad_eq).unwrap_err(),
            CampaignValidationError::EquipmentForbiddenOnNewShip { .. }
        ));

        let mut new_too_many_eq = default_blue.clone();
        new_too_many_eq.push(
            ShipBlueprintConfig::stock("HMS Emerald", "cl_emerald")
                .with_equipment(&["heavy_smoke", "star_shells"]),
        );
        assert!(matches!(
            validate_campaign_fleet(&reg, &stage.id, &new_too_many_eq).unwrap_err(),
            CampaignValidationError::NewShipTooManyEquipment { count: 2, max: 1, .. }
        ));
    }

    #[test]
    fn campaign_cross_ref_rejects_prerequisite_cycles_and_locked_modifications() {
        let cycle_toml = r#"
[[campaign]]
id = "c1"
name = "Cycle Test"
order = 1

[[campaign_stage]]
id = "s1"
campaign_id = "c1"
order = 1
prerequisite_stage_ids = ["s2"]
name = "S1"
scenario_id = "meeting"
blue_tp_budget = 200
red_tp_budget = 200

[[campaign_stage]]
id = "s2"
campaign_id = "c1"
order = 2
prerequisite_stage_ids = ["s1"]
name = "S2"
scenario_id = "meeting"
blue_tp_budget = 200
red_tp_budget = 200

[[campaign_blue_ship]]
stage_id = "s1"
slot_id = "d1"
name = "DD1"
hull_id = "dd_v_and_w"

[[campaign_red_ship]]
stage_id = "s1"
name = "RD1"
hull_id = "dd_raubtier"

[[campaign_blue_ship]]
stage_id = "s2"
slot_id = "d2"
name = "DD2"
hull_id = "dd_v_and_w"

[[campaign_red_ship]]
stage_id = "s2"
name = "RD2"
hull_id = "dd_raubtier"
"#;
        let err = DataRegistry::from_toml_strs_with_campaigns(
            crate::data::DEFAULT_WEAPONS_TOML,
            crate::data::DEFAULT_HULLS_TOML,
            crate::data::DEFAULT_EQUIPMENT_TOML,
            crate::data::DEFAULT_SCENARIOS_TOML,
            cycle_toml,
        )
        .unwrap_err();
        assert!(err.contains("cycle"), "expected cycle error, got: {err}");

        // Explicit empty new_ship_allowed_equipment = [] forbids all equipment on added ships,
        // and locked_fitting forbids modifying initial ships.
        let strict_toml = r#"
[[campaign]]
id = "c2"
name = "Strict Test"
order = 1

[[campaign_stage]]
id = "s_strict"
campaign_id = "c2"
order = 1
name = "Strict"
scenario_id = "meeting"
blue_tp_budget = 400
red_tp_budget = 200
allow_add_ships = true
allow_main_gun_swap = false
allow_armor_refit = false
new_ship_allowed_equipment = []

[[campaign_blue_ship]]
stage_id = "s_strict"
slot_id = "locked_dd"
name = "DD Locked"
hull_id = "dd_v_and_w"
locked_fitting = true

[[campaign_red_ship]]
stage_id = "s_strict"
name = "Enemy DD"
hull_id = "dd_raubtier"
"#;
        let reg = DataRegistry::from_toml_strs_with_campaigns(
            crate::data::DEFAULT_WEAPONS_TOML,
            crate::data::DEFAULT_HULLS_TOML,
            crate::data::DEFAULT_EQUIPMENT_TOML,
            crate::data::DEFAULT_SCENARIOS_TOML,
            strict_toml,
        )
        .unwrap();
        let base = reg.campaign_stages["s_strict"].initial_blue_fleet[0]
            .blueprint
            .clone();
        let mut modified = vec![base.clone()];
        modified[0].equipment_ids = vec!["heavy_smoke".to_string()];
        assert!(matches!(
            validate_campaign_fleet(&reg, "s_strict", &modified),
            Err(CampaignValidationError::LockedShipModified { .. })
        ));
        let with_equipped_new = vec![
            base,
            ShipBlueprintConfig::stock("New DD", "dd_v_and_w").with_equipment(&["heavy_smoke"]),
        ];
        assert!(matches!(
            validate_campaign_fleet(&reg, "s_strict", &with_equipped_new),
            Err(CampaignValidationError::EquipmentForbiddenOnNewShip { .. })
        ));
    }

    #[test]
    fn snapshot_deserialization_and_hex_line_bounds_are_hardened() {
        let reg = DataRegistry::load_default().unwrap();
        let line = Hex::new(i32::MIN, i32::MIN).line_to(Hex::new(i32::MAX, i32::MAX));
        assert_eq!(line.len(), Hex::MAX_LINE_TO_STEPS as usize);

        let blue = iron_mist_sample_fleet();
        let red = swift_shadow_sample_fleet();
        let eng = BattleEngine::new_with_budgets(reg.clone(), "meeting", &blue, &red, 1000, 1000, 42)
            .unwrap();
        let base_snap = eng.to_snapshot();

        let mut bad_side = base_snap.clone();
        bad_side.state.ships[0].side = 2;
        assert!(BattleEngine::from_snapshot(reg.clone(), bad_side).is_err());

        let mut bad_w0 = base_snap.clone();
        bad_w0.state.map_width = 0;
        assert!(BattleEngine::from_snapshot(reg.clone(), bad_w0).is_err());

        let mut bad_w_big = base_snap.clone();
        bad_w_big.state.map_width = 9999;
        assert!(BattleEngine::from_snapshot(reg, bad_w_big).is_err());
    }

    #[test]
    fn terrain_presets_are_symmetric_and_keep_spawns_and_objectives_clear() {
        for map_id in crate::terrain::MAP_PRESET_IDS {
            let width = 48;
            let height = 36;
            let obj = Hex::from_offset(width / 2, height / 2);
            let (resolved, map) = TerrainMap::generate(map_id, width, height, &[obj], 2026);
            assert_eq!(resolved, map_id);
            if map_id == "open_ocean" {
                assert!(map.cells.is_empty());
                continue;
            }
            assert!(!map.cells.is_empty(), "{map_id} should generate terrain");
            assert_eq!(map.kind_at(obj), TerrainKind::DeepWater);
            for (&h, &kind) in &map.cells {
                let (c, r) = h.to_offset();
                assert!(c > 12 && c < width - 13, "{map_id} leaked terrain into spawn lane col={c}");
                assert!(obj.distance(h) > 1, "{map_id} leaked terrain into objective radius 1");
                let sym = Hex::from_offset(width - 1 - c, height - 1 - r);
                assert_eq!(map.kind_at(sym), kind, "{map_id} must be 180-deg symmetric");
            }
        }
    }

    #[test]
    fn terrain_los_gunnery_grounding_and_torpedo_stops_work() {
        let reg = DataRegistry::load_default().unwrap();
        let blue = vec![
            ShipBlueprintConfig::stock("BB-Test", "bb_queen_elizabeth"),
            ShipBlueprintConfig::stock("DD-Test", "dd_v_and_w"),
        ];
        let red = vec![ShipBlueprintConfig::stock("Red-CL", "cl_emerald")];
        let mut eng = BattleEngine::new_with_options(
            reg,
            "meeting",
            &blue,
            &red,
            1000,
            1000,
            7,
            Some("open_ocean"),
            Some("all_day"),
        )
        .unwrap();

        let bb_id = eng.state.ships[0].id;
        let dd_id = eng.state.ships[1].id;
        let red_id = eng.state.ships[2].id;

        // Place BB at (10,18), Red at (16,18) with a LowIsland at (13,18)
        let bb_pos = Hex::from_offset(10, 18);
        let mid_pos = Hex::from_offset(13, 18);
        let red_pos = Hex::from_offset(16, 18);
        eng.state.ships[0].pos = bb_pos;
        eng.state.ships[0].facing = Facing::new(2);
        eng.state.ships[1].pos = Hex::from_offset(10, 16);
        eng.state.ships[2].pos = red_pos;
        eng.state.terrain.set(mid_pos, TerrainKind::LowIsland);
        eng.state.intel[0].insert(red_id, crate::spotting::DetectionTier::Tier2Spotted);

        assert!(eng.state.terrain.blocks_surface_los(bb_pos, red_pos));
        assert_eq!(
            eng.state.terrain.gunnery_line(bb_pos, red_pos),
            GunneryLineResult::LowIslandIndirect
        );

        // Upgrade mid_pos to HighIsland -> blocks all gunfire
        eng.state.terrain.set(mid_pos, TerrainKind::HighIsland);
        assert_eq!(
            eng.state.terrain.gunnery_line(bb_pos, red_pos),
            GunneryLineResult::BlockedByHighIsland
        );

        // Direct island grounding stops BB on previous hex and deals bow damage
        let next_hex = bb_pos.step(Facing::new(2));
        eng.state.terrain = TerrainMap::open();
        eng.state.terrain.set(next_hex, TerrainKind::HighIsland);
        eng.state.ships[2].pos = Hex::from_offset(42, 4);
        eng.state.intel[0].clear();
        eng.state.ships[0].telegraph = Telegraph::Full;
        eng.state.ships[0].sync_speed();
        let before_struct = eng.state.ships[0].structure;
        eng.submit_orders(0, TurnOrders::default()).unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        for _ in 0..20 {
            match eng.state.phase {
                Phase::Resolving { .. } | Phase::EndOfTurn => {
                    let _ = eng.step();
                }
                Phase::InterruptPause { pending_sides, .. } => {
                    if pending_sides[0] {
                        eng.submit_interrupt_orders(0, Vec::new()).unwrap();
                    }
                    if pending_sides[1] {
                        eng.submit_interrupt_orders(1, Vec::new()).unwrap();
                    }
                }
                Phase::Planning | Phase::Finished { .. } => break,
            }
        }
        let bb_after = eng.state.ships.iter().find(|s| s.id == bb_id).unwrap();
        assert_eq!(bb_after.pos, bb_pos, "BB must stop before island");
        assert_eq!(bb_after.telegraph, Telegraph::Stop);
        assert!(bb_after.structure < before_struct);

        // DD passes through shoal without damage; BB slows & scrapes hull
        let dd_pos = eng.state.ships.iter().find(|s| s.id == dd_id).unwrap().pos;
        let dd_next = dd_pos.step(eng.state.ships.iter().find(|s| s.id == dd_id).unwrap().facing);
        eng.state.terrain.set(dd_next, TerrainKind::Shoal);
        assert!(!eng.state.terrain.is_impassable_for(dd_next, ShipClass::DD));
        assert!(eng.state.terrain.is_impassable_for(dd_next, ShipClass::BB));

        // Torpedo entering a shoal deactivates immediately
        let mut t = crate::torpedo::TorpedoSpread {
            id: 900,
            salvo_id: 900,
            owner_side: 0,
            source_ship_id: dd_id,
            pos: dd_pos,
            dir: crate::hex::Dir12::new(2),
            step_parity: 0,
            mode: crate::torpedo::TorpedoSpreadMode::Narrow,
            speed_setting: crate::torpedo::TorpedoSpeedSetting::Standard,
            range_remaining: 10,
            distance_traveled: 0,
            armed: false,
            speed_hex_per_turn: 6,
            count: 3,
            depth_layer: DepthLayer::Shallow,
            damage_structure: 100.0,
            damage_buoyancy: 80.0,
            crit_chance: 0.3,
            is_wall: false,
            is_aerial: false,
            is_oxygen: false,
            spotted_by: [false; 2],
            trail: vec![dd_pos],
            spotted_trail: Default::default(),
            tested_ships: Vec::new(),
            active: true,
        };
        let t_next = t.dir.step_hex(t.pos, t.step_parity);
        t.pos = dd_pos;
        eng.state.terrain.set(t_next, TerrainKind::Shoal);
        eng.state.torpedoes.push(t);
        let mut eng2 = eng;
        eng2.state.phase = Phase::Planning;
        eng2.submit_orders(0, TurnOrders::default()).unwrap();
        eng2.submit_orders(1, TurnOrders::default()).unwrap();
        for _ in 0..10 {
            match eng2.state.phase {
                Phase::Resolving { .. } | Phase::EndOfTurn => {
                    let _ = eng2.step();
                }
                Phase::InterruptPause { pending_sides, .. } => {
                    if pending_sides[0] {
                        eng2.submit_interrupt_orders(0, Vec::new()).unwrap();
                    }
                    if pending_sides[1] {
                        eng2.submit_interrupt_orders(1, Vec::new()).unwrap();
                    }
                }
                Phase::Planning | Phase::Finished { .. } => break,
            }
        }
        let t_after = eng2.state.torpedoes.iter().find(|x| x.id == 900);
        assert!(t_after.map(|x| !x.active).unwrap_or(true));
    }

    #[test]
    fn dual_dimension_weather_squalls_and_tiered_forecast_work() {
        let reg = DataRegistry::load_default().unwrap();
        let sc = reg.scenario("meeting").unwrap();
        let timeline = crate::weather::generate_weather_timeline(sc, "dusk_to_night", 12345, false);
        assert_eq!(timeline.len(), sc.turn_limit as usize);
        assert_eq!(timeline.first().unwrap().time_of_day, TimeOfDay::Day);
        assert!(timeline.iter().any(|p| p.time_of_day == TimeOfDay::Twilight));
        assert_eq!(timeline.last().unwrap().time_of_day, TimeOfDay::Night);

        // Twilight allows recon floatplanes but blocks torpedo bombers
        assert!(crate::aviation::AirFlight::can_operate_in(
            WeatherKind::Clear,
            TimeOfDay::Twilight,
            crate::aviation::AirKind::Recon,
            true
        ));
        assert!(!crate::aviation::AirFlight::can_operate_in(
            WeatherKind::Clear,
            TimeOfDay::Twilight,
            crate::aviation::AirKind::Torpedo,
            false
        ));
        // Night grounds all aircraft
        assert!(!crate::aviation::AirFlight::can_operate_in(
            WeatherKind::Clear,
            TimeOfDay::Night,
            crate::aviation::AirKind::Recon,
            true
        ));

        // Squall gunnery penalty mitigated by radar_fc
        let mut mist = crate::weather::MistField::default();
        let a = Hex::from_offset(10, 10);
        let b = Hex::from_offset(15, 10);
        let mid = Hex::from_offset(12, 10);
        mist.spawn_squall(&[mid], 4);
        assert!((mist.squall_gunnery_penalty(a, b, false) - 0.15).abs() < 1e-6);
        assert!((mist.squall_gunnery_penalty(a, b, true) - 0.06).abs() < 1e-6);

        // Forecast tiers: 0 stations vs 1 station vs 1 station + recon synergy
        let (_l0, trend0, det0, sum0, warn0) =
            crate::weather::build_detailed_forecast(&timeline, 1, sc.turn_limit, 0, 1, false, 7);
        assert_eq!(sum0.tier, 0);
        assert!(trend0.is_some());
        assert!(det0.iter().all(|f| f.weather.is_none() && f.confidence_pct == 0));
        assert!(warn0.is_empty());

        let (_l1, _t1, det1, sum1, _warn1) =
            crate::weather::build_detailed_forecast(&timeline, 1, sc.turn_limit, 1, 1, false, 7);
        assert_eq!(sum1.tier, 1);
        assert_eq!(det1[0].confidence_pct, 100);
        assert_eq!(det1[2].confidence_pct, 70);
        assert!(det1[2].alt_weather.is_some());

        let (_l2, _t2, det2, sum2, _warn2) =
            crate::weather::build_detailed_forecast(&timeline, 1, sc.turn_limit, 1, 1, true, 7);
        assert_eq!(sum2.tier, 2);
        assert!(sum2.air_recon_synergy);
        assert_eq!(det2[3].confidence_pct, 90);
    }

    #[test]
    fn realtime_vp_breakdown_settles_spotted_sinks_and_hides_unspotted_until_end() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new_with_budgets(
            reg,
            "meeting",
            &km_raider_squadron_fleet(),
            &mn_force_de_raid_fleet(),
            600,
            600,
            909,
        )
        .unwrap();
        eng.state.weather = WeatherKind::Clear;
        eng.state.time_of_day = TimeOfDay::Day;

        // 1. Spotted warship sunk by gunfire settles live in attacker's PlayerView & breakdown
        let km_ca_idx = eng
            .state
            .ships
            .iter()
            .position(|s| s.side == 0 && s.design.hull.ship_class == ShipClass::CA)
            .unwrap();
        let mn_dd_idx = eng
            .state
            .ships
            .iter()
            .position(|s| s.side == 1 && s.design.hull.ship_class == ShipClass::DD)
            .unwrap();
        let km_ca_id = eng.state.ships[km_ca_idx].id;
        let mn_dd_id = eng.state.ships[mn_dd_idx].id;
        let mn_dd_expected_vp = BattleEngine::ship_sink_vp_value(&eng.state.ships[mn_dd_idx]);

        eng.state.ships[km_ca_idx].pos = Hex::from_offset(10, 10);
        eng.state.ships[km_ca_idx].facing = Facing(1);
        eng.state.ships[km_ca_idx].telegraph = Telegraph::Stop;
        eng.state.ships[km_ca_idx].speed_hex = 0;
        eng.state.ships[mn_dd_idx].pos = Hex::from_offset(12, 10);
        eng.state.ships[mn_dd_idx].telegraph = Telegraph::Stop;
        eng.state.ships[mn_dd_idx].speed_hex = 0;
        eng.state.ships[mn_dd_idx].structure = 1.0;
        eng.state.intel[0].insert(mn_dd_id, crate::spotting::DetectionTier::Tier2Spotted);

        let mut ord = ShipOrder::hold(km_ca_id);
        ord.primary_target = Some(mn_dd_id);
        ord.telegraph = Some(Telegraph::Stop);
        eng.submit_orders(
            0,
            TurnOrders {
                ship_orders: vec![ord],
                coordinated_actions: vec![],
            },
        )
        .unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();

        for _ in 0..30 {
            if !eng.state.ships.iter().find(|s| s.id == mn_dd_id).unwrap().alive {
                break;
            }
            match eng.phase().clone() {
                Phase::InterruptPause { pending_sides, .. } => {
                    for (s, &p) in pending_sides.iter().enumerate() {
                        if p {
                            eng.submit_interrupt_orders(s, vec![]).unwrap();
                        }
                    }
                }
                Phase::Planning | Phase::Finished { .. } => break,
                _ => {
                    eng.step().unwrap();
                }
            }
        }
        assert!(!eng.state.ships.iter().find(|s| s.id == mn_dd_id).unwrap().alive);

        let v0_after_spotted = eng.view_for(0);
        assert!(v0_after_spotted.vp_breakdown.has_fog_caveat);
        assert_eq!(v0_after_spotted.vp_breakdown.sunk_vp, mn_dd_expected_vp);
        assert_eq!(v0_after_spotted.vp, v0_after_spotted.vp_breakdown.total_vp);
        assert!(v0_after_spotted
            .vp_breakdown
            .sunk_ships
            .iter()
            .any(|e| e.ship_id == mn_dd_id && e.points == mn_dd_expected_vp && e.ship_name.is_none()));

        // 2. Unspotted enemy ship sinking at EOT flooding stays hidden from attacker VP until Finished
        let mn_cl_idx = eng
            .state
            .ships
            .iter()
            .position(|s| s.side == 1 && s.alive && s.design.hull.ship_class == ShipClass::CL)
            .unwrap();
        let mn_cl_id = eng.state.ships[mn_cl_idx].id;
        let mn_cl_expected_vp = BattleEngine::ship_sink_vp_value(&eng.state.ships[mn_cl_idx]);
        eng.state.intel[0].remove(&mn_cl_id);
        eng.state.ships[mn_cl_idx].buoyancy = 1.0;
        eng.state.ships[mn_cl_idx].flooding_severity = 3;
        eng.state.ships[mn_cl_idx].pos = Hex::from_offset(28, 18);
        eng.state.phase = Phase::EndOfTurn;
        eng.step().unwrap();

        let v0_mid = eng.view_for(0);
        let v1_mid = eng.view_for(1);
        let god_mid = eng.god_view();
        assert_eq!(
            v0_mid.vp_breakdown.sunk_vp, mn_dd_expected_vp,
            "unspotted enemy EOT sink must NOT appear in attacker live VP"
        );
        assert!(v0_mid
            .vp_breakdown
            .sunk_ships
            .iter()
            .all(|e| e.ship_id != mn_cl_id));
        assert_eq!(
            v1_mid.enemy_vp_breakdown.sunk_vp,
            mn_dd_expected_vp + mn_cl_expected_vp,
            "victim always sees their own sunk ships without leaking enemy vision"
        );
        assert_eq!(
            god_mid.vp_breakdowns[0].sunk_vp,
            mn_dd_expected_vp + mn_cl_expected_vp
        );

        // 3. Finishing the battle settles all sunk ships + crippled surviving ships with zero double counting
        let mn_alive_idx = eng
            .state
            .ships
            .iter()
            .position(|s| s.side == 1 && s.alive && !s.is_merchant)
            .unwrap();
        let max_s = eng.state.ships[mn_alive_idx].max_structure;
        eng.state.ships[mn_alive_idx].structure = max_s * 0.25;
        let expected_crippled = BattleEngine::ship_crippled_vp_value(&eng.state.ships[mn_alive_idx]);
        assert!(expected_crippled > 0);
        eng.state.turn = eng.state.turn_limit;
        eng.state.phase = Phase::EndOfTurn;
        eng.step().unwrap();
        assert!(matches!(eng.phase(), Phase::Finished { .. }));

        let v0_end = eng.view_for(0);
        assert!(!v0_end.vp_breakdown.has_fog_caveat);
        assert_eq!(
            v0_end.vp_breakdown.sunk_vp,
            mn_dd_expected_vp + mn_cl_expected_vp
        );
        assert_eq!(v0_end.vp_breakdown.crippled_vp, expected_crippled);
        assert_eq!(v0_end.vp, v0_end.vp_breakdown.total_vp);
        assert_eq!(eng.god_view().vp[0], v0_end.vp);
    }

    #[test]
    fn catapult_damage_blocks_floatplane_launch() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new_with_budgets(
            reg,
            "meeting",
            &km_raider_squadron_fleet(),
            &mn_force_de_raid_fleet(),
            600,
            600,
            42,
        )
        .unwrap();
        eng.state.weather = WeatherKind::Clear;
        eng.state.time_of_day = TimeOfDay::Day;

        let ca_idx = eng
            .state
            .ships
            .iter()
            .position(|s| s.side == 0 && s.design.floatplanes > 0 && s.design.hull.ship_class != ShipClass::CV)
            .expect("KM raider fleet should include a floatplane-equipped ship");
        let ca_id = eng.state.ships[ca_idx].id;
        eng.state.ships[ca_idx].flight_deck_damaged_turns = 2;
        let before_fp = eng.state.ships[ca_idx].floatplanes_left;

        let mut ord = ShipOrder::hold(ca_id);
        ord.launch_air = Some(crate::aviation::AirMission::SectorRecon {
            center: Hex::from_offset(15, 10),
        });
        eng.submit_orders(
            0,
            TurnOrders {
                ship_orders: vec![ord],
                coordinated_actions: vec![],
            },
        )
        .unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        eng.step().unwrap();

        let after_fp = eng
            .state
            .ships
            .iter()
            .find(|s| s.id == ca_id)
            .unwrap()
            .floatplanes_left;
        assert_eq!(after_fp, before_fp, "damaged catapult must block floatplane launch");
    }

    #[test]
    fn star_shell_zones_drift_and_searchlight_cones_illuminate_and_negate_night_penalty() {
        use crate::combat::{compute_hit_probability, HullZone, ShellPreference, ShotContext};
        use crate::hex::Dir12;
        use crate::spotting::{effective_spot_range_in, in_searchlight_cone, SpotTargetInfo};
        use crate::terrain::{TerrainKind, TerrainMap};
        use crate::weather::MistField;

        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg.clone(),
            "sea_control",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            404,
        )
        .unwrap();
        eng.state.weather = WeatherKind::Clear;
        eng.state.time_of_day = TimeOfDay::Night;
        eng.state.wind_dir = Facing::new(2); // SE: (1, 0)
        // Pin weather timeline to Clear/Night so EoT stays Night
        for plan in &mut eng.state.weather_timeline {
            plan.weather = WeatherKind::Clear;
            plan.time_of_day = TimeOfDay::Night;
            plan.wind_dir = Facing::new(2);
        }

        // 1. CV must have 0 star shells and no searchlight; CL with star_shells has 4 shells, range 14, radius 3
        let cl_idx = eng.state.ships.iter().position(|s| s.side == 0 && s.design.has_enhanced_illum).unwrap();
        let cl_id = eng.state.ships[cl_idx].id;
        assert_eq!(eng.state.ships[cl_idx].star_shells_left, 4);
        assert_eq!(eng.state.ships[cl_idx].star_shell_range_hex(), 14);
        assert_eq!(eng.state.ships[cl_idx].star_shell_radius(), 3);
        assert_eq!(eng.state.ships[cl_idx].searchlight_range_hex(), 9);
        assert!(eng.state.ships[cl_idx].has_searchlight());

        let bb_idx = eng.state.ships.iter().position(|s| s.side == 0 && !s.design.has_enhanced_illum && s.has_searchlight()).unwrap();
        assert_eq!(eng.state.ships[bb_idx].star_shells_left, 2);
        assert_eq!(eng.state.ships[bb_idx].star_shell_range_hex(), 12);
        assert_eq!(eng.state.ships[bb_idx].star_shell_radius(), 2);
        assert_eq!(eng.state.ships[bb_idx].searchlight_range_hex(), 7);

        // No auto-fire when holding orders
        let cl_before = eng.state.ships[cl_idx].star_shells_left;
        let enemy_idx = eng.state.ships.iter().position(|s| s.side == 1).unwrap();
        let origin = Hex::from_offset(12, 12);
        eng.state.ships[cl_idx].pos = origin;
        eng.state.ships[enemy_idx].pos = Hex::from_offset(18, 12);
        eng.state.intel[0].insert(eng.state.ships[enemy_idx].id, crate::spotting::DetectionTier::Tier1Cue);

        // Manual star shell centered on enemy illuminates both sides within radius, sets muzzle flash >= 2
        let mut ord = ShipOrder::hold(cl_id);
        ord.fire_star_shell = Some(origin);
        ord.searchlight_on = Some(true);
        ord.searchlight_dir = Some(Dir12::from_bearing(origin, eng.state.ships[enemy_idx].pos));
        eng.submit_orders(
            0,
            TurnOrders {
                ship_orders: vec![ord],
                coordinated_actions: vec![],
            },
        )
        .unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        eng.step().unwrap(); // runs planning + pulse 1

        assert_eq!(eng.state.ships[cl_idx].star_shells_left, cl_before - 1);
        assert!(eng.state.ships[cl_idx].fired_flash_pulses >= 1);
        assert_eq!(eng.state.star_shell_zones.len(), 1);
        assert_eq!(eng.state.star_shell_zones[0].radius, 3);
        assert_eq!(eng.state.star_shell_zones[0].turns_left, 2);
        // Bidirectional: caster inside own flare zone is also illuminated
        assert_eq!(eng.state.ships[cl_idx].illuminated_turns, 1);
        // Searchlight cone illuminates enemy 6 hexes away
        assert!(eng.state.ships[cl_idx].searchlight_on);
        assert_eq!(eng.state.ships[enemy_idx].illuminated_turns, 1);

        // Check both sides see the StarShellZone in PlayerView
        assert_eq!(eng.view_for(1).star_shell_zones.len(), 1);

        // Run remaining turn to verify downwind drift & turns_left decrement (2 -> 1)
        let start_center = eng.state.star_shell_zones[0].center;
        while !matches!(eng.phase(), Phase::Planning | Phase::Finished { .. }) {
            if let Phase::InterruptPause { pending_sides, .. } = eng.phase().clone() {
                for (s, &p) in pending_sides.iter().enumerate() {
                    if p {
                        eng.submit_interrupt_orders(s, vec![]).unwrap();
                    }
                }
            } else {
                eng.step().unwrap();
            }
        }
        assert_eq!(eng.state.star_shell_zones.len(), 1);
        assert_eq!(eng.state.star_shell_zones[0].turns_left, 1);
        assert_eq!(
            eng.state.star_shell_zones[0].center,
            Hex::new(start_center.q + 1, start_center.r)
        );

        // Emergency ExtinguishSearchlight works at 0 CP even under concentrated_fire_this_turn
        eng.state.sides[0].cp = 0;
        eng.state.ships[cl_idx].searchlight_on = true;
        eng.state.ships[cl_idx].concentrated_fire_this_turn = true;
        eng.state.ships[cl_idx].emergency_used_pulse = None;
        eng.state.sides[0].pending_interrupt_orders = vec![EmergencyOrder {
            ship_id: cl_id,
            action: EmergencyAction::ExtinguishSearchlight,
        }];
        eng.apply_interrupt_orders(1);
        assert!(!eng.state.ships[cl_idx].searchlight_on);

        // Emergency SweepSearchlight costs 1 CP and turns beam on
        eng.state.sides[0].cp = 1;
        eng.state.ships[cl_idx].emergency_used_pulse = None;
        eng.state.sides[0].pending_interrupt_orders = vec![EmergencyOrder {
            ship_id: cl_id,
            action: EmergencyAction::SweepSearchlight { dir: Dir12(3) },
        }];
        eng.apply_interrupt_orders(2);
        assert!(eng.state.ships[cl_idx].searchlight_on);
        assert_eq!(eng.state.ships[cl_idx].searchlight_dir, Dir12(3));
        assert_eq!(eng.state.sides[0].cp, 0);

        // Forced extinguish when superstructure HP <= 25.0
        eng.state.ships[cl_idx].zone_hp[HullZone::Superstructure.index()] = 25.0;
        eng.refresh_illumination();
        assert!(!eng.state.ships[cl_idx].searchlight_on);

        // Cone helper blocked by island and dense smoke
        let mut terrain = TerrainMap::open();
        let a = Hex::new(5, 5);
        let mid = Hex::new(7, 5);
        let b = Hex::new(9, 5);
        let east_dir = Dir12::from_bearing(a, b);
        assert!(in_searchlight_cone(a, east_dir, 7, b, &terrain, &MistField::default()));
        terrain.cells.insert(mid, TerrainKind::LowIsland);
        assert!(!in_searchlight_cone(a, east_dir, 7, b, &terrain, &MistField::default()));
        let mut mist = MistField::default();
        mist.add_smoke(mid, 3, true);
        assert!(!in_searchlight_cone(a, east_dir, 7, b, &TerrainMap::open(), &mist));

        // Searchlight caster gets +10 hex exposure at Night (non-DenseFog)
        let base_info = SpotTargetInfo {
            pos: a,
            size_spot_mod: 1.0,
            fired_recently: false,
            fire_stacks: 0,
            is_flank_speed: false,
            is_illuminated: false,
            searchlight_on: false,
        };
        let r_dark = effective_spot_range_in(WeatherKind::Clear, TimeOfDay::Night, base_info, &MistField::default(), 0);
        let r_sl = effective_spot_range_in(
            WeatherKind::Clear,
            TimeOfDay::Night,
            SpotTargetInfo { searchlight_on: true, ..base_info },
            &MistField::default(),
            0,
        );
        assert!((r_sl - r_dark - 10.0).abs() < 1e-6);

        // Gunnery darkness negation preserves Rain penalty
        let gun = reg.gun(&eng.state.ships[cl_idx].design.main_gun_id).unwrap();
        let ctx_night_rain = ShotContext {
            range_hex: 8,
            attacker_class: ShipClass::CL,
            target_class: ShipClass::CL,
            target_belt_mm: 50.0,
            target_deck_mm: 25.0,
            target_turret_mm: 50.0,
            target_armor_scheme: ArmorScheme::AllOrNothing,
            target_has_fore_turrets: true,
            target_has_aft_turrets: true,
            target_has_loaded_deck_torps: false,
            target_has_oxygen_torps: false,
            target_flash_protection: true,
            target_anti_flash_upgrade: false,
            aspect_obliquity_cos: 0.94,
            incoming_aspect_end: 0,
            straddle_bonus: 0.0,
            air_spot_bonus: 0.0,
            enhanced_fc: false,
            attacker_radar_fc: false,
            weather: WeatherKind::Rain,
            time_of_day: TimeOfDay::Night,
            smoke_acc_penalty: 0.0,
            indirect_island_penalty: 0.0,
            attacker_turning: false,
            attacker_flank: false,
            attacker_fc_damaged: false,
            crossing_t_bonus: false,
            multi_ship_penalty: 0.0,
            target_speed_hex: 2,
            shell_pref: ShellPreference::Auto,
            concentrated_fire: false,
            target_illuminated: false,
            target_midships_burning: false,
        };
        let p_dark_rain = compute_hit_probability(gun, &ctx_night_rain);
        let p_illum_rain = compute_hit_probability(
            gun,
            &ShotContext { target_illuminated: true, ..ctx_night_rain },
        );
        let p_day_rain = compute_hit_probability(
            gun,
            &ShotContext { time_of_day: TimeOfDay::Day, ..ctx_night_rain },
        );
        assert!(p_illum_rain > p_dark_rain, "illumination must remove Night darkness penalty");
        assert!((p_illum_rain - p_day_rain).abs() < 1e-9, "illumination must match Day+Rain accuracy");
    }

    #[test]
    fn fow_audit_prevents_aircraft_torpedo_starshell_and_log_id_leaks() {
        use crate::aviation::{AirFlight, AirKind, AirMission};
        use crate::combat::ShellType;
        use crate::hex::{DepthLayer, Dir12};
        use crate::model::{CpChangeReason, StarShellZone};
        use crate::spotting::DetectionTier;
        use crate::torpedo::{TorpedoSpeedSetting, TorpedoSpread, TorpedoSpreadMode};

        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new_with_budgets(
            reg,
            "meeting",
            &km_raider_squadron_fleet(),
            &mn_force_de_raid_fleet(),
            600,
            600,
            4242,
        )
        .unwrap();
        eng.state.weather = WeatherKind::Clear;
        eng.state.time_of_day = TimeOfDay::Night;

        let blue_ship_id = eng.state.ships.iter().find(|s| s.side == 0).unwrap().id;
        let blue_pos = eng.state.ships.iter().find(|s| s.side == 0).unwrap().pos;
        let red_flag_idx = eng
            .state
            .ships
            .iter()
            .position(|s| s.side == 1 && s.is_flagship)
            .unwrap();
        let red_flag_id = eng.state.ships[red_flag_idx].id;
        let red_pos = eng.state.ships[red_flag_idx].pos;
        // Move red flagship far from blue so night distance prevents accidental spotting
        eng.state.ships[red_flag_idx].pos = Hex::new(blue_pos.q + 28, blue_pos.r);
        let far_red_pos = eng.state.ships[red_flag_idx].pos;
        eng.state.intel[0].insert(red_flag_id, DetectionTier::Undetected);
        eng.state.intel[1].insert(blue_ship_id, DetectionTier::Undetected);
        eng.state.sides[0].spotted_ships_ever.insert(red_flag_id, true);

        // 1. Enemy aircraft JSON must never expose mission_tag or target metadata
        eng.state.flights.push(AirFlight {
            id: 5001,
            owner_side: 1,
            home_ship_id: red_flag_id,
            is_floatplane: true,
            kind: AirKind::Recon,
            pos: Hex::new(blue_pos.q + 2, blue_pos.r),
            prev_pos: None,
            last_known_dest: blue_pos,
            speed_hex_per_turn: 6,
            recon_radius: 4,
            endurance_turns: 3,
            mission: AirMission::ArtillerySpotting {
                target_ship_id: blue_ship_id,
                spot_for_ship_id: Some(red_flag_id),
            },
            strength: 2,
            max_strength: 2,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: false,
            active: true,
        });

        // 2. Friendly torpedo hides enemy spotted_by & tested_ships; enemy torpedo trail hides launch origin
        eng.state.torpedoes.push(TorpedoSpread {
            id: 6001,
            salvo_id: 6000,
            owner_side: 0,
            source_ship_id: blue_ship_id,
            pos: Hex::new(blue_pos.q + 1, blue_pos.r),
            dir: Dir12(2),
            step_parity: 0,
            depth_layer: DepthLayer::Shallow,
            mode: TorpedoSpreadMode::Narrow,
            speed_setting: TorpedoSpeedSetting::Standard,
            speed_hex_per_turn: 4,
            range_remaining: 10,
            distance_traveled: 2,
            armed: true,
            count: 1,
            damage_structure: 100.0,
            damage_buoyancy: 100.0,
            crit_chance: 0.1,
            is_wall: false,
            is_aerial: false,
            is_oxygen: false,
            spotted_by: [true, true],
            active: true,
            trail: vec![blue_pos, Hex::new(blue_pos.q + 1, blue_pos.r)],
            spotted_trail: [
                vec![blue_pos, Hex::new(blue_pos.q + 1, blue_pos.r)],
                vec![Hex::new(blue_pos.q + 1, blue_pos.r)],
            ],
            tested_ships: vec![red_flag_id],
        });
        let launch_origin = Hex::new(blue_pos.q + 6, blue_pos.r);
        let h1 = Hex::new(blue_pos.q + 5, blue_pos.r);
        let h2 = Hex::new(blue_pos.q + 4, blue_pos.r);
        let h3 = Hex::new(blue_pos.q + 3, blue_pos.r);
        let spotted_hex = Hex::new(blue_pos.q + 2, blue_pos.r);
        let mut enemy_torp_far = TorpedoSpread {
            id: 6002,
            salvo_id: 6003,
            owner_side: 1,
            source_ship_id: red_flag_id,
            pos: spotted_hex,
            dir: Dir12(8),
            step_parity: 0,
            depth_layer: DepthLayer::Shallow,
            mode: TorpedoSpreadMode::Narrow,
            speed_setting: TorpedoSpeedSetting::Standard,
            speed_hex_per_turn: 4,
            range_remaining: 6,
            distance_traveled: 4,
            armed: true,
            count: 1,
            damage_structure: 100.0,
            damage_buoyancy: 100.0,
            crit_chance: 0.1,
            is_wall: false,
            is_aerial: false,
            is_oxygen: false,
            spotted_by: [true, true],
            active: true,
            trail: vec![launch_origin, h1, h2, h3, spotted_hex],
            spotted_trail: [vec![], vec![launch_origin, h1, h2, h3, spotted_hex]],
            tested_ships: vec![],
        };
        enemy_torp_far.seed_spotted_trail(0);
        eng.state.torpedoes.push(enemy_torp_far);

        let short_launch = Hex::new(blue_pos.q + 4, blue_pos.r);
        let short_h1 = Hex::new(blue_pos.q + 3, blue_pos.r);
        let mut enemy_torp_short = TorpedoSpread {
            id: 6004,
            salvo_id: 6005,
            owner_side: 1,
            source_ship_id: red_flag_id,
            pos: spotted_hex,
            dir: Dir12(8),
            step_parity: 0,
            depth_layer: DepthLayer::Shallow,
            mode: TorpedoSpreadMode::Narrow,
            speed_setting: TorpedoSpeedSetting::Standard,
            speed_hex_per_turn: 4,
            range_remaining: 8,
            distance_traveled: 2,
            armed: true,
            count: 1,
            damage_structure: 100.0,
            damage_buoyancy: 100.0,
            crit_chance: 0.1,
            is_wall: false,
            is_aerial: false,
            is_oxygen: false,
            spotted_by: [true, true],
            active: true,
            trail: vec![short_launch, short_h1, spotted_hex],
            spotted_trail: [vec![], vec![short_launch, short_h1, spotted_hex]],
            tested_ships: vec![],
        };
        enemy_torp_short.seed_spotted_trail(0);
        eng.state.torpedoes.push(enemy_torp_short);

        // 3. Friendly sunk_spotted_by_enemy must be masked
        let blue_idx = eng.state.ships.iter().position(|s| s.id == blue_ship_id).unwrap();
        eng.state.ships[blue_idx].sunk_spotted_by_enemy = true;

        // 4. Distant enemy star shell zone & StarShell log must be hidden from blue
        eng.state.star_shell_zones.push(StarShellZone {
            id: 7001,
            owner_side: 1,
            center: far_red_pos,
            radius: 3,
            turns_left: 2,
        });
        eng.state.events.push(PulseEvent {
            turn: 1,
            pulse: 1,
            kind: "star_shell".into(),
            message: "secret flare".into(),
            ship_id: Some(red_flag_id),
            target_id: None,
            detail: String::new(),
            visible_to_side: None,
            payload: Some(LogEventPayload::StarShell {
                ship_id: red_flag_id,
                radius: 3,
            }),
        });

        // 5. Unspotted GunSalvo, TorpedoDud, TorpedoHit, AirShotDownByAa, MagazineDetonation, ShipSunk
        eng.state.events.push(PulseEvent {
            turn: 1,
            pulse: 2,
            kind: "gun_salvo".into(),
            message: "boom".into(),
            ship_id: Some(red_flag_id),
            target_id: Some(blue_ship_id),
            detail: "main".into(),
            visible_to_side: None,
            payload: Some(LogEventPayload::GunSalvo {
                attacker_id: red_flag_id,
                target_id: blue_ship_id,
                attacker_pos: None,
                target_pos: blue_pos,
                shots: 4,
                hits: 1,
                is_secondary: false,
                caliber_mm: 0,
                shell_type: Some(ShellType::AP),
                citadels: 0,
                bounces: 0,
                overpens: 0,
            }),
        });
        eng.state.events.push(PulseEvent {
            turn: 1,
            pulse: 2,
            kind: "torpedo_dud".into(),
            message: "dud".into(),
            ship_id: Some(6000),
            target_id: Some(red_flag_id),
            detail: String::new(),
            visible_to_side: None,
            payload: Some(LogEventPayload::TorpedoDud {
                spread_id: 6000,
                target_ship_id: red_flag_id,
                friendly_fire: false,
            }),
        });
        eng.state.events.push(PulseEvent {
            turn: 1,
            pulse: 2,
            kind: "torpedo_hit".into(),
            message: "hit".into(),
            ship_id: Some(6000),
            target_id: Some(red_flag_id),
            detail: String::new(),
            visible_to_side: None,
            payload: Some(LogEventPayload::TorpedoHit {
                spread_id: 6000,
                target_ship_id: red_flag_id,
                hits: 1,
                friendly_fire: false,
            }),
        });
        eng.state.events.push(PulseEvent {
            turn: 1,
            pulse: 2,
            kind: "air_shot_down_by_aa".into(),
            message: "aa".into(),
            ship_id: Some(5001),
            target_id: Some(red_flag_id),
            detail: String::new(),
            visible_to_side: None,
            payload: Some(LogEventPayload::AirShotDownByAa {
                flight_id: 5001,
                target_ship_id: red_flag_id,
                is_floatplane: true,
            }),
        });
        eng.state.events.push(PulseEvent {
            turn: 1,
            pulse: 2,
            kind: "magazine_detonation".into(),
            message: "mag".into(),
            ship_id: Some(red_flag_id),
            target_id: Some(red_flag_id),
            detail: "hood_event".into(),
            visible_to_side: None,
            payload: Some(LogEventPayload::MagazineDetonation {
                ship_id: red_flag_id,
                ship_name: "SecretFlag".into(),
                attacker_id: Some(red_flag_id),
                from_fire: false,
            }),
        });
        // Ship was previously spotted (spotted_ships_ever == true) but NOT spotted at sinking
        eng.state.ships[red_flag_idx].alive = false;
        eng.state.ships[red_flag_idx].sunk_spotted_by_enemy = false;
        eng.state.events.push(PulseEvent {
            turn: 1,
            pulse: 3,
            kind: "ship_sunk".into(),
            message: "sunk".into(),
            ship_id: Some(red_flag_id),
            target_id: Some(red_flag_id),
            detail: "torpedo".into(),
            visible_to_side: None,
            payload: Some(LogEventPayload::ShipSunk {
                ship_id: red_flag_id,
                ship_class: Some(ShipClass::CA),
                cause: "torpedo".into(),
            }),
        });

        let v0 = eng.view_for(0);
        // 1. Flight view omits mission_tag
        assert_eq!(v0.spotted_enemy_flights.len(), 1);
        let fl_json = serde_json::to_string(&v0.spotted_enemy_flights[0]).unwrap();
        assert!(!fl_json.contains("mission_tag"), "flight JSON must not leak mission_tag: {fl_json}");
        assert!(!fl_json.contains("SPOT"), "flight JSON must not leak mission tag value: {fl_json}");

        // 2. Friendly torpedo hides enemy spotted_by & tested_ships; enemy torpedo trail hides launch origin
        let ft = v0.friendly_torpedoes.iter().find(|t| t.id == 6001).unwrap();
        assert_eq!(ft.spotted_by, [true, false]);
        assert!(ft.tested_ships.is_empty());
        assert!(ft.spotted_trail[1].is_empty());

        let et = v0.spotted_torpedo_details.iter().find(|t| t.id == 6002).unwrap();
        assert_eq!(et.trail, vec![h2, h3, spotted_hex]);
        assert!(!et.trail.contains(&launch_origin));

        let et_short = v0.spotted_torpedo_details.iter().find(|t| t.id == 6004).unwrap();
        assert_eq!(et_short.trail, vec![short_h1, spotted_hex]);
        assert!(!et_short.trail.contains(&short_launch));

        // 3. Friendly ship hides sunk_spotted_by_enemy
        assert!(v0.friendly_ships.iter().all(|s| !s.sunk_spotted_by_enemy));

        // 4. Distant star shell zone is filtered out and StarShell log is sanitized
        assert!(v0.star_shell_zones.is_empty());
        let ss_ev = v0
            .events
            .iter()
            .find(|e| matches!(e.payload, Some(LogEventPayload::StarShell { .. })))
            .unwrap();
        assert_eq!(ss_ev.ship_id, None);
        assert!(matches!(ss_ev.payload, Some(LogEventPayload::StarShell { ship_id: 0, .. })));

        // 5. Combat log event sanitization
        let gs = v0
            .events
            .iter()
            .find(|e| matches!(e.payload, Some(LogEventPayload::GunSalvo { .. })))
            .unwrap();
        assert_eq!(gs.ship_id, None);
        assert!(matches!(
            gs.payload,
            Some(LogEventPayload::GunSalvo {
                attacker_id: 0,
                attacker_pos: None,
                caliber_mm: 0,
                shell_type: None,
                ..
            })
        ));
        assert!(v0
            .events
            .iter()
            .all(|e| !matches!(e.payload, Some(LogEventPayload::TorpedoDud { .. }))));
        let th = v0
            .events
            .iter()
            .find(|e| matches!(e.payload, Some(LogEventPayload::TorpedoHit { .. })))
            .unwrap();
        assert_eq!(th.target_id, None);
        assert!(matches!(
            th.payload,
            Some(LogEventPayload::TorpedoHit { target_ship_id: 0, .. })
        ));
        let aa = v0
            .events
            .iter()
            .find(|e| matches!(e.payload, Some(LogEventPayload::AirShotDownByAa { .. })))
            .unwrap();
        assert_eq!(aa.target_id, None);
        assert!(matches!(
            aa.payload,
            Some(LogEventPayload::AirShotDownByAa { target_ship_id: 0, .. })
        ));
        let md = v0
            .events
            .iter()
            .find(|e| matches!(e.payload, Some(LogEventPayload::MagazineDetonation { .. })))
            .unwrap();
        assert_eq!(md.ship_id, None);
        assert_eq!(md.target_id, None);
        assert!(matches!(
            &md.payload,
            Some(LogEventPayload::MagazineDetonation {
                ship_id: 0,
                ship_name,
                attacker_id: None,
                ..
            }) if ship_name.is_empty()
        ));
        let ss = v0
            .events
            .iter()
            .find(|e| matches!(e.payload, Some(LogEventPayload::ShipSunk { .. })))
            .unwrap();
        assert_eq!(ss.ship_id, None);
        assert!(matches!(
            ss.payload,
            Some(LogEventPayload::ShipSunk {
                ship_id: 0,
                ship_class: None,
                ..
            })
        ));

        // 6. Blind flagship sink emits generic EnemySunk (+2), never EnemyFlagshipSunk (+3)
        let _ = red_pos;
        eng.state.sides[0].cp = 0;
        let red_flag_class = eng.state.ships[red_flag_idx].design.hull.ship_class;
        eng.emit_ship_sunk_ext(4, red_flag_id, 1, red_flag_class, "SecretFlag", "torpedo", false, false);
        assert_eq!(eng.state.sides[0].cp, 2);
        assert!(eng.view_for(0).events.iter().any(|e| matches!(
            e.payload,
            Some(LogEventPayload::CpChanged {
                side: 0,
                delta: 2,
                reason: CpChangeReason::EnemySunk,
                ..
            })
        )));
        assert!(eng.view_for(0).events.iter().all(|e| !matches!(
            e.payload,
            Some(LogEventPayload::CpChanged {
                reason: CpChangeReason::EnemyFlagshipSunk,
                ..
            })
        )));
    }

    #[test]
    fn carrier_rework_hulls_preset_and_deferred_abort() {
        let reg = DataRegistry::load_default().unwrap();
        let argus = reg.hull("cv_argus").unwrap();
        let hosho = reg.hull("cv_hosho").unwrap();
        let langley = reg.hull("cv_langley").unwrap();
        assert_eq!(argus.base_tp, 225);
        assert_eq!(argus.carrier_recon_flights + argus.carrier_fighter_flights + argus.carrier_torpedo_flights, 5);
        assert_eq!(hosho.base_tp, 205);
        assert_eq!(hosho.carrier_recon_flights + hosho.carrier_fighter_flights + hosho.carrier_torpedo_flights, 4);
        assert_eq!(langley.base_tp, 235);
        assert_eq!(langley.carrier_recon_flights + langley.carrier_fighter_flights + langley.carrier_torpedo_flights, 6);

        let ijn = validate_fleet(&reg, &swift_shadow_sample_fleet(), 1000).unwrap();
        let ijn_tp: u32 = ijn.iter().map(|s| s.total_tp).sum();
        assert!(ijn_tp <= 1000, "IJN preset must fit 1000 TP budget, got {ijn_tp}");

        // Deferred launch aborts cleanly without decrementing hangar if deck damaged before P3
        let mut eng = BattleEngine::new_with_budgets(
            reg,
            "meeting",
            &[
                ShipBlueprintConfig::stock("Blue CV", "cv_hosho"),
                ShipBlueprintConfig::stock("Blue DD", "dd_v_and_w"),
            ],
            &[
                ShipBlueprintConfig::stock("Red BB", "bb_queen_elizabeth"),
                ShipBlueprintConfig::stock("Red DD", "dd_v_and_w"),
            ],
            2000,
            2000,
            77,
        )
        .unwrap();
        eng.state.weather = WeatherKind::Clear;
        eng.state.time_of_day = TimeOfDay::Day;
        let cv_id = eng.state.ships.iter().find(|s| s.design.name == "Blue CV").unwrap().id;
        let before = eng.state.ships.iter().find(|s| s.id == cv_id).unwrap().recon_flights_left;
        let mut ord = ShipOrder::hold(cv_id);
        ord.telegraph = Some(Telegraph::Half);
        ord.turn = TurnCmd::Right;
        ord.launch_air_missions = vec![crate::aviation::AirMission::SectorRecon {
            center: Hex::new(14, 8),
        }];
        eng.submit_orders(0, TurnOrders { ship_orders: vec![ord], coordinated_actions: vec![] }).unwrap();
        eng.submit_orders(1, TurnOrders::default()).unwrap();
        // Advance past any P1/P2 interrupts until Resolving pulse 3 is reached
        for _ in 0..12 {
            match eng.state.phase {
                Phase::Resolving { pulse: 3 } => break,
                Phase::InterruptPause { pending_sides, .. } => {
                    if pending_sides[0] {
                        eng.submit_interrupt_orders(0, vec![]).unwrap();
                    }
                    if pending_sides[1] {
                        eng.submit_interrupt_orders(1, vec![]).unwrap();
                    }
                }
                _ => {
                    let _ = eng.step();
                }
            }
        }
        assert!(
            matches!(eng.state.phase, Phase::Resolving { pulse: 3 }),
            "expected to reach P3 before abort check, got {:?}",
            eng.state.phase
        );
        eng.state.ships.iter_mut().find(|s| s.id == cv_id).unwrap().flight_deck_damaged_turns = 2;
        let _ = eng.step(); // P3 (attempts deferred launch -> aborts)
        assert!(eng.state.flights.is_empty(), "damaged deck aborts deferred launch");
        assert_eq!(
            eng.state.ships.iter().find(|s| s.id == cv_id).unwrap().recon_flights_left,
            before,
            "aborted deferred launch preserves hangar count"
        );
        assert!(eng.state.events.iter().any(|e| matches!(
            &e.payload,
            Some(LogEventPayload::FlightLaunchAborted { ship_id, reason }) if *ship_id == cv_id && reason == "flight_deck_damaged"
        )));
    }

    #[test]
    fn carrier_rework_aerial_torp_zero_arming_and_cap_suppression() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new_with_budgets(
            reg,
            "meeting",
            &[
                ShipBlueprintConfig::stock("Blue CV", "cv_langley"),
                ShipBlueprintConfig::stock("Blue BB", "bb_queen_elizabeth"),
                ShipBlueprintConfig::stock("Blue DD", "dd_v_and_w"),
            ],
            &[
                ShipBlueprintConfig::stock("Red CV", "cv_hosho"),
                ShipBlueprintConfig::stock("Red DD", "dd_v_and_w"),
            ],
            2000,
            2000,
            99,
        )
        .unwrap();
        eng.state.weather = WeatherKind::Clear;
        eng.state.time_of_day = TimeOfDay::Day;

        // Aerial torpedo drops armed immediately (zero arming distance)
        let drop_pos = Hex::new(15, 10);
        eng.spawn_aerial_torpedo(0, 9001, drop_pos, crate::hex::Dir12::from_facing(Facing::new(1)), 3, 2, false);
        assert_eq!(eng.state.torpedoes.len(), 3);
        assert!(eng.state.torpedoes.iter().all(|t| t.is_aerial && t.armed));
        eng.state.torpedoes.clear();

        // CAP-suppressed aerial torpedo drops 1 fewer torpedo (3 -> 2)
        eng.spawn_aerial_torpedo(0, 9002, drop_pos, crate::hex::Dir12::from_facing(Facing::new(1)), 3, 2, true);
        assert_eq!(eng.state.torpedoes.len(), 2);
        assert!(eng.state.torpedoes.iter().all(|t| t.is_aerial && t.armed));
        eng.state.torpedoes.clear();

        // Carrier flight speed 9 vs floatplane 8; CAP 5-hex escort tracking & active pursuit
        let blue_bb_id = eng.state.ships.iter().find(|s| s.design.name == "Blue BB").unwrap().id;
        let blue_cv_id = eng.state.ships.iter().find(|s| s.design.name == "Blue CV").unwrap().id;
        let red_cv_id = eng.state.ships.iter().find(|s| s.design.name == "Red CV").unwrap().id;
        let bb_pos = Hex::new(10, 10);
        eng.state.ships.iter_mut().find(|s| s.id == blue_bb_id).unwrap().pos = bb_pos;
        eng.state.ships.iter_mut().find(|s| s.id == blue_cv_id).unwrap().pos = Hex::new(8, 10);

        eng.state.flights.push(crate::aviation::AirFlight {
            id: 7001,
            owner_side: 0,
            home_ship_id: blue_cv_id,
            is_floatplane: false,
            kind: crate::aviation::AirKind::Fighter,
            pos: Hex::new(10, 10),
            prev_pos: None,
            last_known_dest: bb_pos,
            speed_hex_per_turn: 9,
            recon_radius: 5,
            endurance_turns: 5,
            mission: crate::aviation::AirMission::FighterIntercept {
                center: Hex::new(1, 1),
                escort_ship_id: Some(blue_bb_id),
            },
            strength: 3,
            max_strength: 3,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: false,
            active: true,
        });
        let enemy_torp_pos = Hex::new(14, 10); // distance 4 from escorted Blue BB (<= 5 CAP zone)
        eng.state.flights.push(crate::aviation::AirFlight {
            id: 7002,
            owner_side: 1,
            home_ship_id: red_cv_id,
            is_floatplane: false,
            kind: crate::aviation::AirKind::Torpedo,
            pos: enemy_torp_pos,
            prev_pos: None,
            last_known_dest: enemy_torp_pos,
            speed_hex_per_turn: 9,
            recon_radius: 2,
            endurance_turns: 5,
            mission: crate::aviation::AirMission::SectorRecon { center: enemy_torp_pos },
            strength: 3,
            max_strength: 3,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: true,
            active: true,
        });

        eng.move_flights_on_pulse(1);
        let cap = eng.state.flights.iter().find(|f| f.id == 7001).unwrap();
        assert_eq!(cap.last_known_dest, bb_pos, "CAP anchor follows escorted ship");
        assert!(
            cap.pos.distance(enemy_torp_pos) < bb_pos.distance(enemy_torp_pos),
            "CAP actively pursues enemy torpedo flight inside 5-hex escort zone"
        );
    }

    fn make_torp(id: u32, side: usize, pos: Hex, dir: crate::hex::Dir12, sdmg: f64, bdmg: f64) -> crate::torpedo::TorpedoSpread {
        crate::torpedo::TorpedoSpread {
            id,
            salvo_id: id,
            owner_side: side,
            source_ship_id: 999,
            pos,
            dir,
            step_parity: 0,
            depth_layer: DepthLayer::Shallow,
            mode: crate::torpedo::TorpedoSpreadMode::Narrow,
            speed_setting: crate::torpedo::TorpedoSpeedSetting::Standard,
            speed_hex_per_turn: 4,
            range_remaining: 10,
            distance_traveled: 3,
            armed: true,
            count: 1,
            damage_structure: sdmg,
            damage_buoyancy: bdmg,
            crit_chance: 0.0,
            is_wall: false,
            is_aerial: false,
            is_oxygen: false,
            spotted_by: [true, true],
            active: true,
            trail: vec![pos],
            spotted_trail: Default::default(),
            tested_ships: Vec::new(),
        }
    }

    #[test]
    fn audit_fixes_torpedo_tested_ships_and_overkill_passthrough() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new_with_budgets(
            reg,
            "meeting",
            &[ShipBlueprintConfig::stock("Blue DD", "dd_v_and_w")],
            &[ShipBlueprintConfig::stock("Red DD", "dd_v_and_w")],
            2000,
            2000,
            7,
        )
        .unwrap();
        let red_id = eng.state.ships.iter().find(|s| s.side == 1).unwrap().id;
        let tpos = Hex::new(15, 10);
        eng.state.ships.iter_mut().find(|s| s.id == red_id).unwrap().pos = tpos;
        eng.state.ships.iter_mut().find(|s| s.side == 0).unwrap().pos = Hex::new(2, 2);

        // [1] tested_ships pruned when ship is no longer at torpedo hex, and cleared when torpedo moves
        let mut t1 = make_torp(801, 0, tpos, crate::hex::Dir12(3), 5000.0, 5000.0);
        t1.tested_ships.push(red_id);
        eng.state.ships.iter_mut().find(|s| s.id == red_id).unwrap().pos = Hex::new(20, 10);
        eng.state.torpedoes.push(t1);
        eng.check_torpedo_collisions(1);
        assert!(
            eng.state.torpedoes[0].tested_ships.is_empty(),
            "tested_ships must prune ships that left the torpedo hex"
        );
        eng.state.torpedoes[0].tested_ships.push(red_id);
        eng.move_torpedoes_on_pulse(1); // speed 4 moves on P1
        assert!(
            eng.state.torpedoes[0].tested_ships.is_empty(),
            "tested_ships must clear when torpedo advances to a new hex"
        );

        // [2] Two lethal torpedoes on the same pulse: 1st sinks target, 2nd passes through active & hits == 1
        eng.state.torpedoes.clear();
        eng.state.stats.torpedo_hits = 0;
        let red_ship = eng.state.ships.iter_mut().find(|s| s.id == red_id).unwrap();
        red_ship.alive = true;
        red_ship.structure = 1.0;
        red_ship.buoyancy = 100.0;
        red_ship.pos = tpos;
        red_ship.facing = Facing(0);
        red_ship.speed_hex = 0;
        eng.state.torpedoes.push(make_torp(901, 0, tpos, crate::hex::Dir12(3), 5000.0, 5000.0));
        eng.state.torpedoes.push(make_torp(902, 0, tpos, crate::hex::Dir12(3), 5000.0, 5000.0));
        // Seed RNG so both rolls hit (aspect 90 + Stop = 0.48)
        let hit_seed = (1u64..1000)
            .find(|&sd| {
                let mut r = crate::rng::DeterministicRng::from_seed(sd);
                r.chance(0.48) && !r.chance(0.08)
            })
            .unwrap();
        eng.rng = crate::rng::DeterministicRng::from_seed(hit_seed);
        eng.check_torpedo_collisions(2);
        assert!(!eng.state.ships.iter().find(|s| s.id == red_id).unwrap().alive);
        assert_eq!(eng.state.stats.torpedo_hits, 1, "second torpedo must not hit a sunk wreck");
        assert!(!eng.state.torpedoes.iter().find(|t| t.id == 901).unwrap().active);
        assert!(
            eng.state.torpedoes.iter().find(|t| t.id == 902).unwrap().active,
            "second torpedo must remain active and pass through the wreck"
        );
    }

    #[test]
    fn audit_fixes_aviation_cap_lead_rtb_and_emergency_abort() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new_with_budgets(
            reg,
            "meeting",
            &[
                ShipBlueprintConfig::stock("Blue CV", "cv_hosho"),
                ShipBlueprintConfig::stock("Blue BB", "bb_queen_elizabeth"),
                ShipBlueprintConfig::stock("Blue DD", "dd_v_and_w"),
            ],
            &[
                ShipBlueprintConfig::stock("Red CV", "cv_hosho"),
                ShipBlueprintConfig::stock("Red BB", "bb_queen_elizabeth"),
                ShipBlueprintConfig::stock("Red DD", "dd_v_and_w"),
            ],
            2000,
            2000,
            42,
        )
        .unwrap();
        eng.state.weather = WeatherKind::Clear;
        eng.state.time_of_day = TimeOfDay::Day;

        let blue_cv = eng.state.ships.iter().find(|s| s.design.name == "Blue CV").unwrap().id;
        let blue_bb = eng.state.ships.iter().find(|s| s.design.name == "Blue BB").unwrap().id;
        let red_bb = eng.state.ships.iter().find(|s| s.design.name == "Red BB").unwrap().id;
        let red_cv = eng.state.ships.iter().find(|s| s.design.name == "Red CV").unwrap().id;

        // Place Blue BB far from Blue CV, Red BB near center spotted by Blue
        let rpos = Hex::new(20, 12);
        let bbb_pos = Hex::new(19, 12);
        for s in &mut eng.state.ships {
            s.telegraph = Telegraph::Stop;
            s.sync_speed();
            if s.id == blue_cv {
                s.pos = Hex::new(4, 12);
                s.telegraph = Telegraph::Half;
                s.sync_speed();
            } else if s.id == blue_bb {
                s.pos = bbb_pos;
            } else if s.id == red_bb {
                s.pos = rpos;
                s.facing = Facing(0);
                s.telegraph = Telegraph::Full;
                s.sync_speed();
            } else if s.id == red_cv {
                s.pos = Hex::new(38, 12);
            } else {
                s.disengaged = true;
            }
        }
        eng.state.intel[0].insert(red_bb, crate::spotting::DetectionTier::Tier2Spotted);
        eng.state.intel[1].insert(blue_bb, crate::spotting::DetectionTier::Tier2Spotted);

        // [3] & [6] Torpedo bomber starting 2 hexes away never lands on distance 0 and computes Dir12 lead
        let mut striker = crate::aviation::AirFlight {
            id: 5001,
            owner_side: 0,
            home_ship_id: blue_cv,
            is_floatplane: false,
            kind: crate::aviation::AirKind::Torpedo,
            pos: Hex::new(22, 12), // distance 2 East of Red BB
            prev_pos: None,
            last_known_dest: rpos,
            speed_hex_per_turn: 9,
            recon_radius: 2,
            endurance_turns: 5,
            mission: crate::aviation::AirMission::TorpedoHarassment { target_ship_id: red_bb },
            strength: 3,
            max_strength: 3,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: true,
            active: true,
        };
        BattleEngine::step_torpedo_attack_run(
            &mut striker,
            rpos,
            Facing(0),
            3,
            1,
            2,
            48,
            36,
            &eng.state.terrain,
        );
        assert!(striker.pos.distance(rpos) >= 1 && striker.pos.distance(rpos) <= 2);
        let lead = BattleEngine::compute_aerial_torpedo_lead_hex(
            striker.pos,
            rpos,
            Facing(0),
            3,
            1,
            48,
            36,
            &eng.state.terrain,
        );
        assert_ne!(lead, rpos, "aerial torpedo should lead a moving target");

        // [4] Distant CAP (pos 4,12 escorting 19,12) does NOT suppress enemy torpedo drop on (19,12)
        eng.state.flights.clear();
        eng.state.torpedoes.clear();
        eng.state.flights.push(crate::aviation::AirFlight {
            id: 5010,
            owner_side: 0,
            home_ship_id: blue_cv,
            is_floatplane: false,
            kind: crate::aviation::AirKind::Fighter,
            pos: Hex::new(4, 12), // 15 hexes away from escorted Blue BB!
            prev_pos: None,
            last_known_dest: bbb_pos,
            speed_hex_per_turn: 9,
            recon_radius: 5,
            endurance_turns: 5,
            mission: crate::aviation::AirMission::FighterIntercept {
                center: bbb_pos,
                escort_ship_id: Some(blue_bb),
            },
            strength: 3,
            max_strength: 3,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: false,
            active: true,
        });
        eng.state.flights.push(crate::aviation::AirFlight {
            id: 5011,
            owner_side: 1,
            home_ship_id: red_cv,
            is_floatplane: false,
            kind: crate::aviation::AirKind::Torpedo,
            pos: Hex::new(19, 10), // dist 2 from Blue BB
            prev_pos: None,
            last_known_dest: bbb_pos,
            speed_hex_per_turn: 9,
            recon_radius: 2,
            endurance_turns: 5,
            mission: crate::aviation::AirMission::TorpedoHarassment { target_ship_id: blue_bb },
            strength: 3,
            max_strength: 3,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: true,
            active: true,
        });
        // Disable Blue BB AA momentarily so torpedo always drops; unsuppressed strength 3 drops 3 torpedoes!
        {
            let bb = eng.state.ships.iter_mut().find(|s| s.id == blue_bb).unwrap();
            bb.secondary_battery.port.operational = 0;
            bb.secondary_battery.starboard.operational = 0;
            bb.aa_damage_stacks = 10;
        }
        eng.rng = crate::rng::DeterministicRng::from_seed(1);
        eng.move_flights_on_pulse(1);
        assert_eq!(
            eng.state.torpedoes.len(),
            3,
            "distant CAP must NOT suppress torpedo drop (would be 2 if suppressed)"
        );

        // [5] CAP pursuit avoids entering 0-2 hex AA bubble around spotted enemy ship
        eng.state.flights.clear();
        eng.state.intel[0].insert(red_bb, crate::spotting::DetectionTier::Tier2Spotted);
        eng.state.flights.push(crate::aviation::AirFlight {
            id: 5020,
            owner_side: 0,
            home_ship_id: blue_cv,
            is_floatplane: false,
            kind: crate::aviation::AirKind::Fighter,
            pos: Hex::new(17, 12), // dist 3 from Red BB at (20,12)
            prev_pos: None,
            last_known_dest: Hex::new(17, 12),
            speed_hex_per_turn: 9,
            recon_radius: 5,
            endurance_turns: 5,
            mission: crate::aviation::AirMission::FighterIntercept {
                center: Hex::new(17, 12),
                escort_ship_id: None,
            },
            strength: 3,
            max_strength: 3,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: false,
            active: true,
        });
        eng.state.flights.push(crate::aviation::AirFlight {
            id: 5021,
            owner_side: 1,
            home_ship_id: red_cv,
            is_floatplane: false,
            kind: crate::aviation::AirKind::Recon,
            pos: Hex::new(21, 12), // dist 4 (>3) from CAP anchor (17,12), inside Red BB AA bubble!
            prev_pos: None,
            last_known_dest: Hex::new(21, 12),
            speed_hex_per_turn: 9,
            recon_radius: 5,
            endurance_turns: 5,
            mission: crate::aviation::AirMission::SectorRecon { center: Hex::new(21, 12) },
            strength: 3,
            max_strength: 3,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: false,
            active: true,
        });
        eng.move_flights_on_pulse(1);
        let cap_after = eng.state.flights.iter().find(|f| f.id == 5020).unwrap();
        assert!(
            cap_after.pos.distance(rpos) >= 3,
            "CAP pursuit must stay outside 3-hex enemy AA bubble, got dist {}",
            cap_after.pos.distance(rpos)
        );

        // [7] Strike flight RTBs immediately when target is known sunk and no other enemy spotted
        eng.state.flights.clear();
        {
            let r = eng.state.ships.iter_mut().find(|s| s.id == red_bb).unwrap();
            r.alive = false;
            r.sunk_spotted_by_enemy = true;
        }
        eng.state.intel[0].clear();
        eng.state.flights.push(crate::aviation::AirFlight {
            id: 5030,
            owner_side: 0,
            home_ship_id: blue_cv,
            is_floatplane: false,
            kind: crate::aviation::AirKind::Torpedo,
            pos: Hex::new(12, 12),
            prev_pos: None,
            last_known_dest: rpos,
            speed_hex_per_turn: 9,
            recon_radius: 2,
            endurance_turns: 5,
            mission: crate::aviation::AirMission::TorpedoHarassment { target_ship_id: red_bb },
            strength: 3,
            max_strength: 3,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: true,
            active: true,
        });
        eng.move_flights_on_pulse(1);
        assert!(matches!(
            eng.state.flights.iter().find(|f| f.id == 5030).unwrap().mission,
            crate::aviation::AirMission::ReturnToCarrier
        ));

        // [8] Persistent prev_pos prevents cross-pulse ping-pong
        let mut f_osc = crate::aviation::AirFlight {
            id: 5035,
            owner_side: 0,
            home_ship_id: blue_cv,
            is_floatplane: true,
            kind: crate::aviation::AirKind::Recon,
            pos: Hex::new(15, 10),
            prev_pos: None,
            last_known_dest: Hex::new(22, 10),
            speed_hex_per_turn: 8,
            recon_radius: 5,
            endurance_turns: 4,
            mission: crate::aviation::AirMission::SectorRecon { center: Hex::new(22, 10) },
            strength: 2,
            max_strength: 2,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: false,
            active: true,
        };
        let obstacle = [Hex::new(18, 10)];
        let start = f_osc.pos;
        BattleEngine::step_flight_avoiding_enemies(&mut f_osc, Hex::new(22, 10), 1, &obstacle, 48, 36, false, false, false);
        let p1 = f_osc.pos;
        assert_eq!(f_osc.prev_pos, Some(start));
        BattleEngine::step_flight_avoiding_enemies(&mut f_osc, Hex::new(22, 10), 1, &obstacle, 48, 36, false, false, false);
        assert_ne!(f_osc.pos, start, "flight must not bounce back to start on next pulse");
        assert_eq!(f_osc.prev_pos, Some(p1));

        // [9] RTB flight burns no fuel while home carrier is alive; ditches with no_home if home CV sunk
        eng.state.flights.clear();
        eng.state.flights.push(crate::aviation::AirFlight {
            id: 5040,
            owner_side: 0,
            home_ship_id: blue_cv,
            is_floatplane: false,
            kind: crate::aviation::AirKind::Recon,
            pos: Hex::new(30, 12),
            prev_pos: None,
            last_known_dest: Hex::new(4, 12),
            speed_hex_per_turn: 9,
            recon_radius: 5,
            endurance_turns: 1,
            mission: crate::aviation::AirMission::ReturnToCarrier,
            strength: 3,
            max_strength: 3,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: false,
            active: true,
        });
        eng.state.phase = Phase::EndOfTurn;
        eng.step().unwrap();
        assert!(
            eng.state.flights.iter().any(|f| f.id == 5040 && f.active),
            "RTB flight must stay active with live home carrier without burning fuel"
        );
        if let Some(cv) = eng.state.ships.iter_mut().find(|s| s.id == blue_cv) {
            cv.alive = false;
        }
        eng.state.phase = Phase::EndOfTurn;
        eng.step().unwrap();
        assert!(eng.state.flights.iter().all(|f| f.id != 5040 || !f.active));
        assert!(eng.state.events.iter().any(|e| matches!(
            &e.payload,
            Some(LogEventPayload::FlightLost { flight_id: 5040, reason, .. }) if reason == "no_home"
        )));
        if let Some(cv) = eng.state.ships.iter_mut().find(|s| s.id == blue_cv) {
            cv.alive = true;
        }

        // [10] Emergency ChangeTelegraph(Slow) immediately aborts CV pending_air_launch (PopSmoke removed)
        eng.state.sides[0].cp = 5;
        {
            let cv = eng.state.ships.iter_mut().find(|s| s.id == blue_cv).unwrap();
            cv.pending_air_launch = Some((4, crate::aviation::AirMission::SectorRecon { center: Hex::new(10, 10) }));
            cv.emergency_used_pulse = None;
            cv.emergency_telegraph_used_turn = false;
            cv.telegraph = Telegraph::Half;
            cv.sync_speed();
        }
        eng.state.sides[0].pending_interrupt_orders = vec![EmergencyOrder {
            ship_id: blue_cv,
            action: EmergencyAction::ChangeTelegraph(Telegraph::Slow),
        }];
        eng.apply_interrupt_orders(2);
        assert!(eng.state.ships.iter().find(|s| s.id == blue_cv).unwrap().pending_air_launch.is_none());
        assert!(eng.state.events.iter().any(|e| matches!(
            &e.payload,
            Some(LogEventPayload::FlightLaunchAborted { ship_id, reason }) if *ship_id == blue_cv && reason == "cv_speed"
        )));
    }

    #[test]
    fn audit_fixes_gunnery_aa_dc_movement_and_scenarios() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new_with_budgets(
            reg.clone(),
            "convoy",
            &[
                ShipBlueprintConfig::stock("Blue BB", "bb_queen_elizabeth"),
                ShipBlueprintConfig::stock("Blue DD", "dd_v_and_w"),
            ],
            &[
                ShipBlueprintConfig::stock("Red BB", "bb_queen_elizabeth"),
                ShipBlueprintConfig::stock("Red CA", "ca_myoko"),
                ShipBlueprintConfig::stock("Red DD", "dd_v_and_w"),
            ],
            2000,
            2000,
            19,
        )
        .unwrap();
        eng.state.weather = WeatherKind::Clear;
        let b_bb = eng.state.ships.iter().find(|s| s.design.name == "Blue BB").unwrap().id;
        let b_dd = eng.state.ships.iter().find(|s| s.design.name == "Blue DD").unwrap().id;
        let r_bb = eng.state.ships.iter().find(|s| s.design.name == "Red BB").unwrap().id;
        let r_ca = eng.state.ships.iter().find(|s| s.design.name == "Red CA").unwrap().id;

        // [14] Non-Fire extinguish prioritizes Fore/Aft magazine fires before Superstructure on gunships
        {
            let s = eng.state.ships.iter_mut().find(|s| s.id == b_bb).unwrap();
            s.fire_zones = [true, true, false, false]; // Fore + Superstructure
            s.fire_stacks = 2;
            s.extinguish_fire_zones(1, false);
            assert!(!s.fire_zones[0], "magazine zone Fore must be extinguished first");
            assert!(s.fire_zones[1], "Superstructure waits until magazine is out");
        }

        // [11] tick_turret_traverse skips HighIsland-blocked primary (no fallback secondary_target)
        let b_pos = Hex::new(20, 18);
        let p_pos = Hex::new(14, 18); // port / NW-W of facing 0
        let sec_pos = Hex::new(26, 18); // starboard / E of facing 0
        for s in &mut eng.state.ships {
            if s.id == b_bb {
                s.pos = b_pos;
                s.facing = Facing(0);
                s.primary_target = Some(r_bb);
                s.straddle_target = Some(r_bb);
                s.straddle_bonus = 0.12;
                for t in &mut s.main_turrets {
                    t.trained_side = crate::gunnery::TurretTrainedSide::Starboard;
                    t.traverse_pulses_left = 0;
                }
            } else if s.id == r_bb {
                s.pos = p_pos;
            } else if s.id == r_ca {
                s.pos = sec_pos;
            } else if s.is_merchant {
                s.disengaged = true;
            } else {
                s.pos = Hex::new(2, 2);
            }
        }
        eng.state.intel[0].insert(r_bb, crate::spotting::DetectionTier::Tier2Spotted);
        eng.state.intel[0].insert(r_ca, crate::spotting::DetectionTier::Tier2Spotted);
        for mid in b_pos.line_to(p_pos) {
            if mid != p_pos {
                eng.state.terrain.set(mid, TerrainKind::HighIsland);
            }
        }
        eng.tick_turret_traverse();
        let bb_after_trav = eng.state.ships.iter().find(|s| s.id == b_bb).unwrap();
        assert!(
            bb_after_trav
                .main_turrets
                .iter()
                .all(|t| t.trained_side == crate::gunnery::TurretTrainedSide::Starboard),
            "turrets must not traverse toward HighIsland-blocked primary target"
        );

        // [13] Secondary AA uses facing broadside only (port/stbd independent)
        let bb_ref = eng.state.ships.iter().find(|s| s.id == b_bb).unwrap().clone();
        let mut bb_stbd_only = bb_ref.clone();
        bb_stbd_only.secondary_battery.port.operational = 0;
        let (stbd_aa, stbd_eng) = eng.ship_secondary_aa_power_toward(&bb_stbd_only, sec_pos);
        let (port_aa, port_eng) = eng.ship_secondary_aa_power_toward(&bb_stbd_only, p_pos);
        assert!(stbd_eng[1] && !stbd_eng[0] && stbd_aa > port_aa);
        assert!(!port_eng[0] && !port_eng[1]);

        // [15] Smoke-laying ship smokes its departure hex ONLY when moving
        let dd_start = Hex::new(10, 10);
        let dd_dest = dd_start.step(Facing(2));
        {
            let dd = eng.state.ships.iter_mut().find(|s| s.id == b_dd).unwrap();
            dd.pos = dd_start;
            dd.facing = Facing(2);
            dd.telegraph = Telegraph::Half;
            dd.smoke_active = true;
            dd.sync_speed();
        }
        eng.move_ships_on_pulse(2);
        assert_eq!(eng.state.ships.iter().find(|s| s.id == b_dd).unwrap().pos, dd_dest);
        assert!(eng.state.mist.density_at(dd_start).is_some(), "smoke must cover departure hex");
        assert!(eng.state.mist.density_at(dd_dest).is_none(), "moving smoke must not cover destination hex");

        // [16] Large ship (BB) stops before Shoal at Telegraph::Stop instead of entering it
        let shoal_hex = b_pos.step(Facing(0));
        eng.state.terrain.set(shoal_hex, TerrainKind::Shoal);
        {
            let bb = eng.state.ships.iter_mut().find(|s| s.id == b_bb).unwrap();
            bb.pos = b_pos;
            bb.facing = Facing(0);
            bb.telegraph = Telegraph::Half;
            bb.sync_speed();
        }
        eng.move_ships_on_pulse(2);
        let bb_after_shoal = eng.state.ships.iter().find(|s| s.id == b_bb).unwrap();
        assert_eq!(bb_after_shoal.pos, b_pos, "BB must NOT enter a Shoal hex");
        assert_eq!(bb_after_shoal.telegraph, Telegraph::Stop);

        // [17] Collided ship receives collision_stun_pulses and cannot move on next pulse
        {
            let bb = eng.state.ships.iter_mut().find(|s| s.id == b_bb).unwrap();
            bb.telegraph = Telegraph::Full;
            bb.sync_speed();
            bb.collision_stun_pulses = 2;
        }
        eng.move_ships_on_pulse(1);
        assert_eq!(eng.state.ships.iter().find(|s| s.id == b_bb).unwrap().pos, b_pos);

        // [18] apply_interrupt_orders obeys last-order-wins when called directly
        eng.state.sides[0].cp = 5;
        {
            let dd = eng.state.ships.iter_mut().find(|s| s.id == b_dd).unwrap();
            dd.emergency_used_pulse = None;
            dd.emergency_telegraph_used_turn = false;
            dd.telegraph = Telegraph::Half;
            dd.sync_speed();
            dd.primary_target = None;
        }
        eng.state.sides[0].pending_interrupt_orders = vec![
            EmergencyOrder {
                ship_id: b_dd,
                action: EmergencyAction::ChangeTelegraph(Telegraph::Full),
            },
            EmergencyOrder {
                ship_id: b_dd,
                action: EmergencyAction::ShiftFire(Some(r_ca)),
            },
        ];
        eng.apply_interrupt_orders(3);
        let dd_int = eng.state.ships.iter().find(|s| s.id == b_dd).unwrap();
        assert_eq!(dd_int.primary_target, Some(r_ca), "last emergency order must win");
        assert_eq!(dd_int.telegraph, Telegraph::Half, "first overwritten order must not apply");

        // [19] Convoy mode disables objective zone VP completely
        assert_eq!(eng.state.objective_vp_per_turn, 0);
        assert!(eng.state.objective_hexes.is_empty());
    }

    #[test]
    fn audit_fixes_bot_ai_decisions() {
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new_with_budgets(
            reg,
            "meeting",
            &[
                ShipBlueprintConfig::stock("Blue CV", "cv_hosho"),
                ShipBlueprintConfig::stock("Blue BB", "bb_queen_elizabeth"),
                ShipBlueprintConfig::stock("Blue DD", "dd_v_and_w"),
            ],
            &[
                ShipBlueprintConfig::stock("Red BB", "bb_queen_elizabeth"),
                ShipBlueprintConfig::stock("Red DD", "dd_v_and_w"),
            ],
            2000,
            2000,
            101,
        )
        .unwrap();
        let b_cv = eng.state.ships.iter().find(|s| s.design.name == "Blue CV").unwrap().id;
        let b_bb = eng.state.ships.iter().find(|s| s.design.name == "Blue BB").unwrap().id;
        let r_bb = eng.state.ships.iter().find(|s| s.design.name == "Red BB").unwrap().id;
        let r_dd = eng.state.ships.iter().find(|s| s.design.name == "Red DD").unwrap().id;

        // [20] Rain blocks torpedo planes, but bot CV still launches Recon/CAP instead of short-circuiting!
        eng.state.weather = WeatherKind::Rain;
        eng.state.time_of_day = TimeOfDay::Day;
        eng.state.sides[0].cp = 4;
        for s in &mut eng.state.ships {
            s.pos = match s.id {
                id if id == b_cv => Hex::new(6, 18),
                id if id == b_bb => Hex::new(14, 18),
                id if id == r_bb => Hex::new(26, 18),
                id if id == r_dd => Hex::new(24, 18),
                _ => Hex::new(10, 18),
            };
        }
        eng.state.intel[0].insert(r_bb, crate::spotting::DetectionTier::Tier2Spotted);
        eng.state.intel[0].insert(r_dd, crate::spotting::DetectionTier::Tier2Spotted);
        // [21] Straddle-locked BB must keep targeting Red BB even though Red DD is closer!
        // [23] Healthy straddle-locked BB with 2 fires must NOT trigger EmergencyDcPush!
        {
            let bb = eng.state.ships.iter_mut().find(|s| s.id == b_bb).unwrap();
            bb.primary_target = Some(r_bb);
            bb.straddle_target = Some(r_bb);
            bb.straddle_bonus = 0.12;
            bb.fire_zones = [false, true, true, false];
            bb.fire_stacks = 2;
        }
        let orders = bot::plan_orders(&eng, 0);
        let cv_ord = orders.ship_orders.iter().find(|o| o.ship_id == b_cv).unwrap();
        assert!(!cv_ord.launch_air_missions.is_empty(), "CV must fall back to Recon/CAP in Rain");
        assert!(!matches!(
            cv_ord.launch_air_missions[0],
            crate::aviation::AirMission::TorpedoHarassment { .. }
        ));
        let bb_ord = orders.ship_orders.iter().find(|o| o.ship_id == b_bb).unwrap();
        assert_eq!(bb_ord.primary_target, Some(r_bb), "Bot BB must retain straddled enemy BB");
        assert!(
            !orders.coordinated_actions.iter().any(|a| matches!(a, CoordinatedAction::EmergencyDcPush { ship_id } if *ship_id == b_bb)),
            "Bot must not disarm a healthy straddle-locked BB for 2 fires"
        );

        // [24] respond_interrupt avoids turning blindly into a torpedo; picks evasion only for threatened ship
        eng.state.phase = Phase::InterruptPause {
            pulse: 1,
            pending_sides: [true, false],
        };
        eng.state.last_interrupt_triggers[0] = vec![InterruptTrigger::TorpedoWakeSpotted { spread_id: 777 }];
        {
            let bb = eng.state.ships.iter_mut().find(|s| s.id == b_bb).unwrap();
            bb.pos = Hex::new(20, 10);
            bb.facing = Facing(0);
            bb.telegraph = Telegraph::Slow; // P4 -> (20, 9)
            bb.sync_speed();
        }
        // Broadside SE torpedo (Dir12(4) = Facing(2)) at (19, 9) speed 2 -> P2 (20,9), P5 (21,9) OR speed 1 -> P4 (20,9) exact impact!
        let mut t = make_torp(777, 1, Hex::new(19, 9), crate::hex::Dir12(4), 200.0, 200.0);
        t.speed_hex_per_turn = 1; // P4 -> (20, 9) directly hits Slow BB at P4!
        t.spotted_by = [true, true];
        eng.state.torpedoes = vec![t];
        let resp = bot::respond_interrupt(&eng, 0);
        assert!(
            !resp.is_empty(),
            "Bot must issue an evasion order when a spotted torpedo directly threatens BB"
        );
        assert_eq!(resp[0].ship_id, b_bb);
    }

    #[test]
    fn pr46_rules_revision_regressions() {
        let reg = DataRegistry::load_default().unwrap();

        // 1. Open-water collision stun, pending_turn freeze, torpedo cancel, CV launch abort, emergency block
        {
            let mut eng = BattleEngine::new_with_budgets(
                reg.clone(),
                "meeting",
                &[
                    ShipBlueprintConfig::stock("Blue CV", "cv_hosho"),
                    ShipBlueprintConfig::stock("Blue DD", "dd_v_and_w"),
                ],
                &[ShipBlueprintConfig::stock("Red DD", "dd_v_and_w")],
                2000,
                2000,
                4601,
            )
            .unwrap();
            let cv_id = eng.state.ships.iter().find(|s| s.design.name == "Blue CV").unwrap().id;
            let dd_id = eng.state.ships.iter().find(|s| s.design.name == "Blue DD").unwrap().id;
            let r_dd = eng.state.ships.iter().find(|s| s.design.name == "Red DD").unwrap().id;
            let hp_before = eng.state.ships.iter().find(|s| s.id == dd_id).unwrap().structure;
            let salvos_before = eng.state.ships.iter().find(|s| s.id == dd_id).unwrap().torpedo_salvos_left;
            for s in &mut eng.state.ships {
                if s.id == cv_id {
                    s.pending_air_launch = Some((3, crate::aviation::AirMission::SectorRecon { center: Hex::new(15, 10) }));
                } else if s.id == dd_id {
                    s.pending_turn = Some((TurnCmd::Right, 2));
                }
            }
            eng.state.scheduled_torpedoes.push(crate::model::ScheduledTorpedo {
                source_ship_id: dd_id,
                dir: crate::hex::Dir12(2),
                mode: crate::torpedo::TorpedoSpreadMode::Narrow,
                speed_setting: crate::torpedo::TorpedoSpeedSetting::Standard,
                salvo_mode: crate::torpedo::TorpedoSalvoMode::FullBroadside,
                mount_id: None,
                launch_pulse: 2,
                is_wall: false,
                wall_target_ship_id: None,
                wall_target_hex: None,
                wall_slot_index: 0,
            });
            eng.apply_collision(1, cv_id, dd_id);
            let cv_after = eng.state.ships.iter().find(|s| s.id == cv_id).unwrap();
            let dd_after = eng.state.ships.iter().find(|s| s.id == dd_id).unwrap();
            assert_eq!(cv_after.collision_stun_pulses, 2);
            assert_eq!(dd_after.collision_stun_pulses, 2);
            assert!(cv_after.pending_air_launch.is_none(), "collision must abort CV pending_air_launch");
            assert!(dd_after.structure <= hp_before);

            // While stunned, run_pulse_pre_interrupt freezes pending_turn and cancels scheduled torpedoes without spending ammo
            eng.run_pulse_pre_interrupt(2);
            let dd_pre = eng.state.ships.iter().find(|s| s.id == dd_id).unwrap();
            assert_eq!(dd_pre.pending_turn, Some((TurnCmd::Right, 2)), "stun must freeze pending_turn countdown");
            assert!(eng.state.scheduled_torpedoes.is_empty(), "stun must cancel scheduled torpedoes");
            assert_eq!(dd_pre.torpedo_salvos_left, salvos_before, "canceled torpedoes must not spend ammo");

            // Emergency interrupt rejected for stunned ship
            eng.state.sides[0].cp = 5;
            eng.state.intel[0].insert(r_dd, crate::spotting::DetectionTier::Tier2Spotted);
            eng.state.sides[0].pending_interrupt_orders = vec![EmergencyOrder {
                ship_id: dd_id,
                action: EmergencyAction::ShiftFire(Some(r_dd)),
            }];
            eng.apply_interrupt_orders(2);
            assert_eq!(eng.state.sides[0].cp, 5, "stunned ship emergency action must be rejected with 0 CP spent");
        }

        // 2. Map-border braking: halts at Stop, 0 hull dmg, aborts CV pending_air_launch ("cv_speed")
        {
            let mut eng = BattleEngine::new_with_budgets(
                reg.clone(),
                "meeting",
                &[
                    ShipBlueprintConfig::stock("Blue CV", "cv_hosho"),
                    ShipBlueprintConfig::stock("Blue DD", "dd_v_and_w"),
                ],
                &[ShipBlueprintConfig::stock("Red DD", "dd_v_and_w")],
                2000,
                2000,
                4602,
            )
            .unwrap();
            let cv_id = eng.state.ships.iter().find(|s| s.design.name == "Blue CV").unwrap().id;
            let orig_hp = eng.state.ships.iter().find(|s| s.id == cv_id).unwrap().structure;
            {
                let cv = eng.state.ships.iter_mut().find(|s| s.id == cv_id).unwrap();
                cv.pos = Hex::from_offset(0, 10);
                cv.facing = Facing(0);
                cv.telegraph = Telegraph::Half;
                cv.sync_speed();
                cv.pending_air_launch = Some((4, crate::aviation::AirMission::SectorRecon { center: Hex::new(10, 10) }));
                // Guarantee the step ahead is off-map by heading West? No, Facing(4)/Facing(5) from col 0 goes off map!
                cv.facing = Facing(5);
            }
            eng.move_ships_on_pulse(2);
            let cv_after = eng.state.ships.iter().find(|s| s.id == cv_id).unwrap();
            assert_eq!(cv_after.telegraph, Telegraph::Stop);
            assert_eq!(cv_after.structure, orig_hp, "border braking must deal 0 hull damage");
            assert!(cv_after.pending_air_launch.is_none());
            assert!(eng.state.events.iter().any(|e| matches!(
                &e.payload,
                Some(LogEventPayload::FlightLaunchAborted { ship_id, reason }) if *ship_id == cv_id && reason == "cv_speed"
            )));
        }

        // 3. Convoy merchant direct Blue control & Blue Bot Eastward Half autopilot
        {
            let mut eng = BattleEngine::new_with_budgets(
                reg.clone(),
                "convoy",
                &[ShipBlueprintConfig::stock("Blue DD", "dd_v_and_w")],
                &[ShipBlueprintConfig::stock("Red DD", "dd_v_and_w")],
                2000,
                2000,
                4603,
            )
            .unwrap();
            let merchants: Vec<(u32, Telegraph, Facing)> = eng
                .state
                .ships
                .iter()
                .filter(|s| s.is_merchant)
                .map(|s| (s.id, s.telegraph, s.facing))
                .collect();
            assert!(!merchants.is_empty());
            for (idx, (_, tel, fac)) in merchants.iter().enumerate() {
                assert_eq!(*tel, Telegraph::Half);
                assert_eq!(*fac, if idx % 2 == 0 { Facing(1) } else { Facing(2) });
            }
            let m_id = merchants[0].0;
            let r_dd = eng.state.ships.iter().find(|s| s.side == 1).unwrap().id;
            eng.state.intel[0].insert(r_dd, crate::spotting::DetectionTier::Tier2Spotted);
            let bot_orders = bot::plan_orders(&eng, 0);
            let bot_m = bot_orders.ship_orders.iter().find(|o| o.ship_id == m_id).unwrap();
            assert_eq!(bot_m.telegraph, Some(Telegraph::Half));

            let mut m_ord = ShipOrder::hold(m_id);
            m_ord.telegraph = Some(Telegraph::Slow);
            m_ord.dc_priority = Some(crate::combat::DcPriority::Fire);
            m_ord.primary_target = Some(r_dd);
            m_ord.emit_smoke = Some(true);
            eng.submit_orders(0, TurnOrders { ship_orders: vec![m_ord], coordinated_actions: vec![] }).unwrap();
            eng.submit_orders(1, TurnOrders::default()).unwrap();
            eng.apply_planning_orders();
            let m_after = eng.state.ships.iter().find(|s| s.id == m_id).unwrap();
            assert_eq!(m_after.telegraph, Telegraph::Slow);
            assert_eq!(m_after.dc_priority, crate::combat::DcPriority::Fire);
            assert_eq!(m_after.primary_target, None, "merchant must ignore weapon targets");
            assert!(!m_after.smoke_active, "merchant must ignore smoke orders");

            eng.state.sides[0].cp = 5;
            eng.state.sides[0].pending_interrupt_orders = vec![EmergencyOrder {
                ship_id: m_id,
                action: EmergencyAction::ChangeTelegraph(Telegraph::Half),
            }];
            eng.apply_interrupt_orders(2);
            assert_eq!(eng.state.sides[0].cp, 5, "merchant emergency interrupt must be rejected");
        }

        // 4. Fleet wipeout runs to End-of-Turn (no mid-turn early exit)
        {
            let mut eng = BattleEngine::new_with_budgets(
                reg.clone(),
                "meeting",
                &[
                    ShipBlueprintConfig::stock("Blue BB", "bb_queen_elizabeth"),
                    ShipBlueprintConfig::stock("Blue DD", "dd_v_and_w"),
                ],
                &[ShipBlueprintConfig::stock("Red DD", "dd_v_and_w")],
                2000,
                2000,
                4604,
            )
            .unwrap();
            let b_bb = eng.state.ships.iter().find(|s| s.side == 0).unwrap().id;
            let r_dd = eng.state.ships.iter().find(|s| s.side == 1).unwrap().id;
            for s in &mut eng.state.ships {
                if s.id == r_dd {
                    s.alive = false;
                    s.structure = 0.0;
                } else if s.id == b_bb {
                    s.telegraph = Telegraph::Stop;
                    s.sync_speed();
                }
            }
            eng.state.phase = Phase::Resolving { pulse: 1 };
            let next_phase = eng.step().unwrap();
            assert!(
                !matches!(next_phase, Phase::Finished { .. }),
                "wipeout must not terminate mid-turn before EndOfTurn"
            );
            eng.state.phase = Phase::EndOfTurn;
            let eot_phase = eng.step().unwrap();
            assert!(matches!(eot_phase, Phase::Finished { winner: Some(0), .. }));
        }

        // 5. CV thin-hull Auto->HE, hangar detonation, and CV DC priority
        {
            let gun_203 = reg.gun("gun_203_rn").unwrap();
            let cv_ctx = crate::combat::ShotContext {
                range_hex: 6,
                attacker_class: ShipClass::CA,
                target_class: ShipClass::CV,
                target_belt_mm: 76.0,
                target_deck_mm: 25.0,
                target_turret_mm: 25.0,
                target_armor_scheme: ArmorScheme::AllOrNothing,
                target_has_fore_turrets: false,
                target_has_aft_turrets: false,
                target_has_loaded_deck_torps: false,
                target_has_oxygen_torps: false,
                target_flash_protection: false,
                target_anti_flash_upgrade: false,
                aspect_obliquity_cos: 0.94,
                incoming_aspect_end: 0,
                straddle_bonus: 0.0,
                air_spot_bonus: 0.0,
                enhanced_fc: false,
                attacker_radar_fc: false,
                weather: WeatherKind::Clear,
                time_of_day: TimeOfDay::Day,
                smoke_acc_penalty: 0.0,
                indirect_island_penalty: 0.0,
                attacker_turning: false,
                attacker_flank: false,
                attacker_fc_damaged: false,
                crossing_t_bonus: false,
                multi_ship_penalty: 0.0,
                target_speed_hex: 2,
                shell_pref: crate::combat::ShellPreference::Auto,
                concentrated_fire: false,
                target_illuminated: false,
                target_midships_burning: true,
            };
            assert_eq!(crate::combat::select_shell_for_context(gun_203, &cv_ctx), crate::combat::ShellType::HE);

            let mut eng = BattleEngine::new_with_budgets(
                reg.clone(),
                "meeting",
                &[
                    ShipBlueprintConfig::stock("Blue CV", "cv_hosho"),
                    ShipBlueprintConfig::stock("Blue DD", "dd_v_and_w"),
                ],
                &[ShipBlueprintConfig::stock("Red DD", "dd_v_and_w")],
                2000,
                2000,
                4605,
            )
            .unwrap();
            let cv = eng.state.ships.iter_mut().find(|s| s.design.hull.ship_class == ShipClass::CV).unwrap();
            cv.fire_zones = [true, true, true, true];
            cv.fire_stacks = 4;
            cv.extinguish_fire_zones(1, false);
            assert!(!cv.fire_zones[2], "CV must extinguish Midships hangar fire first");
            cv.extinguish_fire_zones(1, false);
            assert!(!cv.fire_zones[1], "CV must extinguish Superstructure fire second");
            cv.extinguish_fire_zones(1, false);
            assert!(!cv.fire_zones[0], "CV must extinguish Fore fire third");
            assert!(cv.fire_zones[3], "CV must extinguish Aft fire last");
        }

        // 6. DP main-gun directional AA, squall 0.65x AA, and FighterIntercept before TorpedoHarassment
        {
            let mut eng = BattleEngine::new_with_budgets(
                reg.clone(),
                "meeting",
                &[
                    ShipBlueprintConfig::stock("Blue CV", "cv_hosho"),
                    ShipBlueprintConfig::stock("Blue BB", "bb_queen_elizabeth"),
                    ShipBlueprintConfig::stock("Blue DD", "dd_v_and_w"),
                ],
                &[
                    ShipBlueprintConfig::stock("Red CV", "cv_hosho"),
                    ShipBlueprintConfig::stock("Red DD", "dd_v_and_w"),
                ],
                2000,
                2000,
                4606,
            )
            .unwrap();
            eng.state.weather = WeatherKind::Clear;
            let b_bb = eng.state.ships.iter().find(|s| s.design.name == "Blue BB").unwrap().id;
            let r_cv = eng.state.ships.iter().find(|s| s.design.name == "Red CV").unwrap().id;
            let bb_pos = Hex::new(20, 18);
            let air_pos = Hex::new(22, 18);
            let bb_snap = {
                let bb = eng.state.ships.iter_mut().find(|s| s.id == b_bb).unwrap();
                bb.pos = bb_pos;
                bb.facing = Facing(0);
                bb.clone()
            };
            let (base_aa, _) = eng.ship_secondary_aa_power_toward(&bb_snap, air_pos);
            let mut dp_bb = bb_snap.clone();
            dp_bb.design.main_gun_id = "gun_127_ijn".to_string();
            let (dp_aa, _) = eng.ship_secondary_aa_power_toward(&dp_bb, air_pos);
            assert!(dp_aa > base_aa, "dual-purpose main guns must boost directional AA");
            eng.state.mist.spawn_squall(&[air_pos], 3);
            let (squall_aa, _) = eng.ship_secondary_aa_power_toward(&dp_bb, air_pos);
            assert!((squall_aa - dp_aa * 0.65).abs() < 1e-6, "squall must scale AA by 0.65x");

            // FighterIntercept executes BEFORE TorpedoHarassment drop on same pulse
            eng.state.mist.squall_cells.clear();
            let cap_id = 9101;
            let strike_id = 9102;
            eng.state.flights.push(crate::aviation::AirFlight {
                id: cap_id,
                owner_side: 0,
                home_ship_id: eng.state.ships.iter().find(|s| s.design.name == "Blue CV").unwrap().id,
                is_floatplane: false,
                kind: crate::aviation::AirKind::Fighter,
                pos: Hex::new(21, 18),
                prev_pos: None,
                last_known_dest: bb_pos,
                speed_hex_per_turn: 10,
                recon_radius: 4,
                endurance_turns: 4,
                mission: crate::aviation::AirMission::FighterIntercept {
                    center: bb_pos,
                    escort_ship_id: Some(b_bb),
                },
                strength: 3,
                max_strength: 3,
                waiting_heavy_fire_recovery: false,
                torpedo_loaded: false,
                active: true,
            });
            eng.state.flights.push(crate::aviation::AirFlight {
                id: strike_id,
                owner_side: 1,
                home_ship_id: r_cv,
                is_floatplane: false,
                kind: crate::aviation::AirKind::Torpedo,
                pos: Hex::new(21, 18),
                prev_pos: None,
                last_known_dest: bb_pos,
                speed_hex_per_turn: 9,
                recon_radius: 2,
                endurance_turns: 4,
                mission: crate::aviation::AirMission::TorpedoHarassment { target_ship_id: b_bb },
                strength: 3,
                max_strength: 3,
                waiting_heavy_fire_recovery: false,
                torpedo_loaded: true,
                active: true,
            });
            eng.state.intel[1].insert(b_bb, crate::spotting::DetectionTier::Tier2Spotted);
            eng.move_flights_on_pulse(2);
            let intercept_idx = eng.state.events.iter().position(|e| {
                matches!(
                    &e.payload,
                    Some(
                        LogEventPayload::FighterShotDownFlight { fighter_id, target_flight_id }
                        | LogEventPayload::FighterDroveOffFlight { fighter_id, target_flight_id }
                    ) if *fighter_id == cap_id && *target_flight_id == strike_id
                )
            });
            let drop_idx = eng.state.events.iter().position(|e| {
                matches!(&e.payload, Some(LogEventPayload::TorpedoLaunch { .. }))
            });
            assert!(intercept_idx.is_some(), "CAP fighter must intercept incoming torpedo strike");
            if let (Some(i_idx), Some(d_idx)) = (intercept_idx, drop_idx) {
                assert!(i_idx < d_idx, "FighterIntercept must execute before TorpedoHarassment drop");
            }
        }

        // 7. TorpedoWall requires >=2 eligible ships for is_wall; EmergencyDcPush hazard + single-step; unspotted EoT fire detonation FoW
        {
            let mut eng = BattleEngine::new_with_budgets(
                reg.clone(),
                "meeting",
                &[
                    ShipBlueprintConfig::stock("Blue DD1", "dd_v_and_w"),
                    ShipBlueprintConfig::stock("Blue DD2", "dd_v_and_w"),
                    ShipBlueprintConfig::stock("Blue BB", "bb_queen_elizabeth"),
                ],
                &[
                    ShipBlueprintConfig::stock("Red BB", "bb_queen_elizabeth"),
                    ShipBlueprintConfig::stock("Red DD", "dd_v_and_w"),
                ],
                2000,
                2000,
                4607,
            )
            .unwrap();
            let dd1 = eng.state.ships.iter().find(|s| s.design.name == "Blue DD1").unwrap().id;
            let dd2 = eng.state.ships.iter().find(|s| s.design.name == "Blue DD2").unwrap().id;
            let b_bb = eng.state.ships.iter().find(|s| s.design.name == "Blue BB").unwrap().id;
            let r_bb = eng.state.ships.iter().find(|s| s.design.name == "Red BB").unwrap().id;
            eng.state.intel[0].insert(r_bb, crate::spotting::DetectionTier::Tier2Spotted);
            for s in &mut eng.state.ships {
                match s.id {
                    id if id == dd1 => { s.pos = Hex::new(10, 12); s.facing = Facing(0); }
                    id if id == dd2 => { s.pos = Hex::new(10, 14); s.facing = Facing(0); }
                    id if id == r_bb => { s.pos = Hex::new(14, 12); s.facing = Facing(0); }
                    _ => { s.pos = Hex::new(2, 2); }
                }
            }
            // Single ready ship in TorpedoWall -> is_wall == false
            eng.state.sides[0].cp = 10;
            eng.state.phase = Phase::Planning;
            eng.submit_orders(0, TurnOrders {
                ship_orders: vec![],
                coordinated_actions: vec![CoordinatedAction::TorpedoWall {
                    ship_ids: vec![dd1],
                    target_ship_id: Some(r_bb),
                    target_hex: None,
                    pulse: 2,
                    speed_setting: crate::torpedo::TorpedoSpeedSetting::Standard,
                }],
            }).unwrap();
            eng.submit_orders(1, TurnOrders::default()).unwrap();
            eng.run_pulse_pre_interrupt(2);
            assert!(eng.state.torpedoes.iter().all(|t| !t.is_wall), "single ship TorpedoWall must not set is_wall=true");

            // Two ready ships in TorpedoWall -> is_wall == true
            eng.state.torpedoes.clear();
            eng.state.scheduled_torpedoes.clear();
            for s in &mut eng.state.ships {
                if s.id == dd1 || s.id == dd2 {
                    s.torpedo_salvos_left = 2;
                    for m in &mut s.torpedo_mounts {
                        m.loaded = true;
                        m.reload_progress = 0;
                    }
                }
            }
            eng.state.sides[0].cp = 10;
            eng.state.phase = Phase::Planning;
            eng.submit_orders(0, TurnOrders {
                ship_orders: vec![],
                coordinated_actions: vec![CoordinatedAction::TorpedoWall {
                    ship_ids: vec![dd1, dd2],
                    target_ship_id: Some(r_bb),
                    target_hex: None,
                    pulse: 3,
                    speed_setting: crate::torpedo::TorpedoSpeedSetting::Standard,
                }],
            }).unwrap();
            eng.submit_orders(1, TurnOrders::default()).unwrap();
            eng.run_pulse_pre_interrupt(3);
            assert!(
                !eng.state.torpedoes.is_empty() && eng.state.torpedoes.iter().all(|t| t.is_wall),
                "two ready ships in TorpedoWall must set is_wall=true"
            );

            // EmergencyDcPush rejected on undamaged BB; accepted on burning Flank BB and steps down once to Half
            eng.state.sides[0].cp = 5;
            eng.state.phase = Phase::Planning;
            eng.submit_orders(0, TurnOrders {
                ship_orders: vec![],
                coordinated_actions: vec![CoordinatedAction::EmergencyDcPush { ship_id: b_bb }],
            }).unwrap();
            eng.submit_orders(1, TurnOrders::default()).unwrap();
            assert_eq!(eng.state.sides[0].cp, 5, "EmergencyDcPush on undamaged ship must be rejected");
            {
                let bb = eng.state.ships.iter_mut().find(|s| s.id == b_bb).unwrap();
                bb.fire_zones = [false, true, false, false];
                bb.fire_stacks = 1;
                bb.telegraph = Telegraph::Flank;
                bb.sync_speed();
            }
            let mut slow_ord = ShipOrder::hold(b_bb);
            slow_ord.telegraph = Some(Telegraph::Slow);
            eng.state.phase = Phase::Planning;
            eng.submit_orders(0, TurnOrders {
                ship_orders: vec![slow_ord],
                coordinated_actions: vec![CoordinatedAction::EmergencyDcPush { ship_id: b_bb }],
            }).unwrap();
            eng.submit_orders(1, TurnOrders::default()).unwrap();
            assert_eq!(eng.state.sides[0].cp, 4);
            assert_eq!(
                eng.state.ships.iter().find(|s| s.id == b_bb).unwrap().telegraph,
                Telegraph::Half,
                "EmergencyDcPush must consume telegraph step forcing Half (no second ShipOrder step)"
            );

            // Unspotted EoT fire detonation hides ShipSunk & EnemySunk CP from opponent view_for
            eng.state.intel[0].remove(&r_bb);
            eng.state.sides[0].cp = 0;
            let r_cls = eng.state.ships.iter().find(|s| s.id == r_bb).unwrap().design.hull.ship_class;
            eng.emit_ship_sunk_ext(5, r_bb, 1, r_cls, "SecretRedBB", "magazine_detonation", false, true);
            assert_eq!(eng.state.sides[0].cp, 0, "unspotted EoT fire detonation must not award immediate EnemySunk CP");
            let v0 = eng.view_for(0);
            assert!(v0.events.iter().all(|e| !matches!(
                e.payload,
                Some(LogEventPayload::ShipSunk { ship_id, .. }) if ship_id == r_bb
            )), "unspotted EoT fire detonation must stay hidden from opponent");
        }
    }

    #[test]
    fn oxygen_torpedo_low_wake_reduces_ship_and_air_spotting_and_shortens_wake_trail() {
        use crate::aviation::{AirFlight, AirKind, AirMission};
        use crate::hex::Dir12;
        use crate::torpedo::{TorpedoSpeedSetting, TorpedoSpread, TorpedoSpreadMode};
        use crate::weather::{combined_weather_modifiers, MistField};

        // 1. Verify weather modifiers table for normal vs oxygen wake detection ranges.
        let cases = [
            (WeatherKind::Clear, TimeOfDay::Day, (2, 4), (1, 2)),
            (WeatherKind::Clear, TimeOfDay::Twilight, (2, 3), (1, 1)),
            (WeatherKind::LightMist, TimeOfDay::Day, (2, 3), (1, 1)),
            (WeatherKind::LightMist, TimeOfDay::Twilight, (2, 2), (1, 1)),
            (WeatherKind::Rough, TimeOfDay::Day, (1, 3), (0, 1)),
            (WeatherKind::Rough, TimeOfDay::Twilight, (1, 2), (0, 1)),
            (WeatherKind::Rain, TimeOfDay::Day, (1, 2), (0, 1)),
            (WeatherKind::Rain, TimeOfDay::Twilight, (1, 1), (0, 0)),
            (WeatherKind::DenseFog, TimeOfDay::Day, (1, 0), (0, 0)),
            (WeatherKind::Clear, TimeOfDay::Night, (1, 0), (0, 0)),
            (WeatherKind::Rough, TimeOfDay::Night, (1, 0), (0, 0)),
        ];
        for (wx, tod, normal, oxygen) in cases {
            let wm = combined_weather_modifiers(wx, tod);
            assert_eq!(
                (
                    wm.effective_torpedo_spot_ship_hex(false),
                    wm.effective_torpedo_spot_air_hex(false),
                ),
                normal,
                "normal wake spot mismatch for ({wx:?}, {tod:?})"
            );
            assert_eq!(
                (
                    wm.effective_torpedo_spot_ship_hex(true),
                    wm.effective_torpedo_spot_air_hex(true),
                ),
                oxygen,
                "oxygen wake spot mismatch for ({wx:?}, {tod:?})"
            );
        }

        // 2. Clear + Day: ship and aircraft spotting thresholds + wake trail cap.
        let reg = DataRegistry::load_default().unwrap();
        let mut eng = BattleEngine::new(
            reg.clone(),
            "meeting",
            &iron_mist_sample_fleet(),
            &swift_shadow_sample_fleet(),
            909,
        )
        .unwrap();
        eng.state.weather = WeatherKind::Clear;
        eng.state.time_of_day = TimeOfDay::Day;
        eng.state.terrain = TerrainMap::open();
        eng.state.mist = MistField::default();

        // Keep only a single side-0 observer ship in open water so distances are exact.
        let obs_id = eng.state.ships.iter().find(|s| s.side == 0).unwrap().id;
        let obs_pos = Hex::new(20, 20);
        eng.state.ships.retain(|s| s.id == obs_id || s.side == 1);
        for s in &mut eng.state.ships {
            if s.id == obs_id {
                s.pos = obs_pos;
            } else {
                s.pos = Hex::new(45, 45);
            }
        }
        eng.state.flights.clear();
        eng.state.torpedoes.clear();

        let mk_torp = |id: u32, pos: Hex, is_oxygen: bool| {
            let trail = vec![
                Hex::new(pos.q + 4, pos.r),
                Hex::new(pos.q + 3, pos.r),
                Hex::new(pos.q + 2, pos.r),
                Hex::new(pos.q + 1, pos.r),
                pos,
            ];
            TorpedoSpread {
                id,
                salvo_id: id,
                owner_side: 1,
                source_ship_id: 999,
                pos,
                dir: Dir12(9),
                step_parity: 0,
                depth_layer: DepthLayer::Shallow,
                mode: TorpedoSpreadMode::Narrow,
                speed_setting: TorpedoSpeedSetting::Standard,
                speed_hex_per_turn: 5,
                range_remaining: 8,
                distance_traveled: 4,
                armed: true,
                count: 1,
                damage_structure: 310.0,
                damage_buoyancy: 495.0,
                crit_chance: 0.2,
                is_wall: false,
                is_aerial: false,
                is_oxygen,
                spotted_by: [false, true],
                active: true,
                trail,
                spotted_trail: Default::default(),
                tested_ships: Vec::new(),
            }
        };

        // Surface ship observer at (20, 20): distance 2 spots normal, does NOT spot oxygen.
        eng.state.torpedoes.push(mk_torp(9101, Hex::new(22, 20), false));
        eng.state.torpedoes.push(mk_torp(9102, Hex::new(22, 20), true));
        eng.refresh_spotting(1, true, false);
        assert!(eng.state.torpedoes.iter().find(|t| t.id == 9101).unwrap().spotted_by[0]);
        assert!(!eng.state.torpedoes.iter().find(|t| t.id == 9102).unwrap().spotted_by[0]);

        // Move oxygen torpedo to distance 1 -> spotted, wake trail capped at 2 hexes.
        {
            let o2 = eng.state.torpedoes.iter_mut().find(|t| t.id == 9102).unwrap();
            o2.pos = Hex::new(21, 20);
            o2.trail.push(o2.pos);
        }
        eng.refresh_spotting(2, true, false);
        let o2_spotted = eng.state.torpedoes.iter().find(|t| t.id == 9102).unwrap();
        assert!(o2_spotted.spotted_by[0]);
        let v0 = eng.view_for(0);
        let o2_view = v0.spotted_torpedo_details.iter().find(|t| t.id == 9102).unwrap();
        assert!(o2_view.is_oxygen);
        assert!(
            o2_view.trail.len() <= 2,
            "oxygen torpedo wake trail must stay <= 2 hexes, got {}",
            o2_view.trail.len()
        );
        let norm_view = v0.spotted_torpedo_details.iter().find(|t| t.id == 9101).unwrap();
        assert!(!norm_view.is_oxygen);
        assert_eq!(norm_view.trail.len(), 3);

        // Moving the already-spotted oxygen torpedo further keeps spotted_trail capped at 2.
        {
            let o2 = eng.state.torpedoes.iter_mut().find(|t| t.id == 9102).unwrap();
            o2.pos = Hex::new(20, 21);
            o2.seed_spotted_trail(0);
            o2.pos = Hex::new(19, 21);
            o2.seed_spotted_trail(0);
            assert!(o2.spotted_trail[0].len() <= 2);
        }

        // Recon flight observer at (5, 5): distance 4 spots normal, distance 3 does NOT spot oxygen, distance 2 DOES spot oxygen.
        let air_pos = Hex::new(5, 5);
        eng.state.flights.push(AirFlight {
            id: 9200,
            owner_side: 0,
            home_ship_id: obs_id,
            is_floatplane: true,
            kind: AirKind::Recon,
            pos: air_pos,
            prev_pos: None,
            last_known_dest: air_pos,
            speed_hex_per_turn: 4,
            recon_radius: 5,
            endurance_turns: 4,
            mission: AirMission::SectorRecon { center: air_pos },
            strength: 2,
            max_strength: 2,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: false,
            active: true,
        });
        eng.state.torpedoes.push(mk_torp(9103, Hex::new(9, 5), false)); // dist 4
        eng.state.torpedoes.push(mk_torp(9104, Hex::new(8, 5), true)); // dist 3
        eng.refresh_spotting(3, true, false);
        assert!(eng.state.torpedoes.iter().find(|t| t.id == 9103).unwrap().spotted_by[0]);
        assert!(!eng.state.torpedoes.iter().find(|t| t.id == 9104).unwrap().spotted_by[0]);

        eng.state.torpedoes.iter_mut().find(|t| t.id == 9104).unwrap().pos = Hex::new(7, 5); // dist 2
        eng.refresh_spotting(4, true, false);
        assert!(eng.state.torpedoes.iter().find(|t| t.id == 9104).unwrap().spotted_by[0]);

        // 3. Night & Rough (ship_spot_hex == 0): oxygen torpedo at dist 1 stays unspotted and triggers AmbushedByUnseen on impact.
        for (wx, tod) in [
            (WeatherKind::Clear, TimeOfDay::Night),
            (WeatherKind::Rough, TimeOfDay::Day),
        ] {
            let mut neng = BattleEngine::new(
                reg.clone(),
                "meeting",
                &iron_mist_sample_fleet(),
                &swift_shadow_sample_fleet(),
                1234,
            )
            .unwrap();
            neng.state.weather = wx;
            neng.state.time_of_day = tod;
            neng.state.terrain = TerrainMap::open();
            neng.state.mist = MistField::default();
            neng.state.flights.clear();
            neng.state.torpedoes.clear();
            let tgt_id = neng.state.ships.iter().find(|s| s.side == 0).unwrap().id;
            let tgt_pos = Hex::new(20, 20);
            neng.state.ships.retain(|s| s.id == tgt_id || s.side == 1);
            for s in &mut neng.state.ships {
                if s.id == tgt_id {
                    s.pos = tgt_pos;
                    s.facing = Facing::new(0);
                    s.telegraph = Telegraph::Stop;
                    s.sync_speed();
                    s.structure = 5000.0;
                    s.max_structure = 5000.0;
                    s.buoyancy = 5000.0;
                    s.max_buoyancy = 5000.0;
                } else {
                    s.pos = Hex::new(45, 45);
                }
            }
            neng.state.torpedoes.push(mk_torp(9301, Hex::new(21, 20), true));
            neng.refresh_spotting(1, true, false);
            assert!(
                !neng.state.torpedoes[0].spotted_by[0],
                "oxygen torpedo at dist 1 must not be spotted in ({wx:?}, {tod:?})"
            );
            assert!(
                !neng.state.last_interrupt_triggers[0]
                    .iter()
                    .any(|tr| matches!(tr, InterruptTrigger::TorpedoWakeSpotted { .. })),
                "no TorpedoWakeSpotted trigger expected for unspotted oxygen torpedo in ({wx:?}, {tod:?})"
            );

            // Spawn multiple armed unspotted oxygen torpedoes on the target's hex to guarantee impact.
            neng.state.torpedoes.clear();
            for i in 0..20 {
                let mut t = mk_torp(9400 + i, tgt_pos, true);
                t.dir = Dir12(3); // beam aspect for max hit chance
                t.crit_chance = 0.0;
                neng.state.torpedoes.push(t);
            }
            neng.refresh_spotting(2, true, false);
            assert!(
                neng.state.torpedoes.iter().all(|t| !t.spotted_by[0]),
                "oxygen torpedoes at dist 0 must remain unspotted when ship_spot_hex == 0"
            );
            neng.check_torpedo_collisions(2);
            assert!(
                neng.state.last_interrupt_triggers[0]
                    .iter()
                    .any(|tr| matches!(tr, InterruptTrigger::AmbushedByUnseen { victim_ship_id } if *victim_ship_id == tgt_id)),
                "unspotted oxygen torpedo hit must emit AmbushedByUnseen in ({wx:?}, {tod:?})"
            );
        }
    }

    #[test]
    fn shimakaze_easter_egg_validation_locking_uniqueness_and_campaign() {
        use crate::campaign::{parse_campaigns_toml, validate_campaign_fleet};
        use crate::refit::is_shimakaze_easter_egg_name;

        let reg = DataRegistry::load_default().unwrap();
        let hull = reg.hull("dd_shimakaze").unwrap();
        assert!(hull.hidden);
        assert!(hull.locked_refit);
        assert!(hull.unique_per_fleet);
        assert_eq!(hull.equipment_slots, 3);
        assert_eq!(hull.torpedo_tubes, 15);
        assert_eq!(hull.torpedo_mounts.len(), 3);
        assert!(hull.torpedo_mounts.iter().all(|m| m.tubes == 5));
        assert_eq!(hull.default_equipment_ids.len(), 3);

        // Strict pure-name matcher across all 4 locales
        for ok_name in ["島風", "岛风", "しまかぜ", "シマカゼ", "Shimakaze", " shimakaze ", "SHIMAKAZE"] {
            assert!(is_shimakaze_easter_egg_name(ok_name), "expected match for '{ok_name}'");
        }
        for bad_name in ["IJN Shimakaze", "島風號", "岛风号", "駆逐艦島風", "吹雪", "Fubuki", ""] {
            assert!(!is_shimakaze_easter_egg_name(bad_name), "expected reject for '{bad_name}'");
        }

        // Valid locked Shimakaze preset
        let shima = ShipBlueprintConfig::locked_preset("島風", hull);
        let d = validate_ship_design(&reg, &shima).unwrap();
        assert_eq!(d.total_tp, 175);
        assert_eq!(d.displacement_tons, 2567);
        assert!(!d.is_overweight);
        assert_eq!(d.max_speed_hex, 6);
        assert_eq!(d.boiler_redundancy, 1);
        assert!(!d.has_high_pressure_machinery);
        assert!(d.has_radar_fc);
        assert!(d.has_aa_director);
        assert!(d.has_torpedo_director);
        assert_eq!(d.hull.main_gun_id, "gun_127_ijn_d");
        assert_eq!(d.hull.torpedo_id, "torp_610_type93_ijn");
        assert_eq!(d.hull.torpedo_salvos, 1);
        assert_eq!(d.hull.torpedo_tubes, 15);

        // Any mutation on locked Shimakaze fails with LockedHullModified
        let mut bad_name = shima.clone();
        bad_name.name = "Fubuki".into();
        assert!(matches!(validate_ship_design(&reg, &bad_name), Err(RefitError::LockedHullModified { .. })));

        let mut bad_gun = shima.clone();
        bad_gun.main_gun_override = Some("gun_127_ijn".into());
        assert!(matches!(validate_ship_design(&reg, &bad_gun), Err(RefitError::LockedHullModified { .. })));

        let mut bad_sub = shima.clone();
        bad_sub.propulsion_package = PropulsionPackage::HighPressureBoost;
        assert!(matches!(validate_ship_design(&reg, &bad_sub), Err(RefitError::LockedHullModified { .. })));

        let mut bad_armor = shima.clone();
        bad_armor.belt_delta_mm = 5.0;
        assert!(matches!(validate_ship_design(&reg, &bad_armor), Err(RefitError::LockedHullModified { .. })));

        let mut bad_eq = shima.clone();
        bad_eq.equipment_ids.pop();
        assert!(matches!(validate_ship_design(&reg, &bad_eq), Err(RefitError::LockedHullModified { .. })));

        // Hidden gun & equipment forbidden on normal Fubuki
        let mut fubuki_hidden_gun = ShipBlueprintConfig::stock("IJN Fubuki", "dd_fubuki");
        fubuki_hidden_gun.main_gun_override = Some("gun_127_ijn_d".into());
        assert!(matches!(
            validate_ship_design(&reg, &fubuki_hidden_gun),
            Err(RefitError::InvalidSubsystemForHull { subsystem: "main_gun", .. })
        ));

        let mut fubuki_hidden_eq = ShipBlueprintConfig::stock("IJN Fubuki", "dd_fubuki");
        fubuki_hidden_eq.equipment_ids = vec!["shimakaze_radar".into()];
        assert!(matches!(
            validate_ship_design(&reg, &fubuki_hidden_eq),
            Err(RefitError::EquipmentDisallowedForClass { .. })
        ));

        // Unique per fleet enforced on backend
        let dup_fleet = vec![
            ShipBlueprintConfig::locked_preset("島風", hull).as_flagship(),
            ShipBlueprintConfig::locked_preset("Shimakaze", hull),
        ];
        assert!(matches!(
            validate_fleet(&reg, &dup_fleet, 1000),
            Err(RefitError::DuplicateUniqueHull { ref hull_id, count: 2 }) if hull_id == "dd_shimakaze"
        ));

        // Single Shimakaze passes normal fleet validation
        assert!(validate_fleet(&reg, &[shima.clone().as_flagship()], 600).is_ok());

        // Campaign rules: open IJN DD stage allows Shimakaze; restricted slot/whitelist rejects it
        let toml_open = r#"
[[campaign]]
id = "c_test"
name = "Test"
order = 1

[[campaign_stage]]
id = "s_open"
campaign_id = "c_test"
order = 1
name = "Open"
scenario_id = "meeting"
blue_tp_budget = 600
allow_add_ships = true
allowed_new_classes = ["DD"]
allowed_new_nations = ["IJN"]

[[campaign_red_ship]]
stage_id = "s_open"
name = "Target"
hull_id = "dd_v_and_w"
"#;
        let toml_capped = r#"
[[campaign]]
id = "c_test2"
name = "Test2"
order = 1

[[campaign_stage]]
id = "s_cap"
campaign_id = "c_test2"
order = 1
name = "Capped"
scenario_id = "meeting"
blue_tp_budget = 600
allow_add_ships = true
allowed_new_classes = ["DD"]
allowed_new_nations = ["IJN"]
new_ship_max_equipment_slots = 2

[[campaign_red_ship]]
stage_id = "s_cap"
name = "Target"
hull_id = "dd_v_and_w"
"#;
        let mut reg_open = reg.clone();
        let (c1, s1) = parse_campaigns_toml(toml_open).unwrap();
        reg_open.campaigns = c1;
        reg_open.campaign_stages = s1;
        assert!(validate_campaign_fleet(&reg_open, "s_open", &[shima.clone()]).is_ok());

        let mut reg_cap = reg.clone();
        let (c2, s2) = parse_campaigns_toml(toml_capped).unwrap();
        reg_cap.campaigns = c2;
        reg_cap.campaign_stages = s2;
        assert!(validate_campaign_fleet(&reg_cap, "s_cap", &[shima]).is_err());
    }

    #[test]
    fn shimakaze_moves_six_hexes_at_flank_and_director_improves_torp_hits() {
        use crate::model::Telegraph;
        use crate::torpedo::movement_pulses;

        assert_eq!(Telegraph::Flank.speed_hex(6), 6);
        assert_eq!(Telegraph::Full.speed_hex(6), 5);
        assert_eq!(movement_pulses(6), &[1, 2, 3, 4, 5, 6]);

        let reg = DataRegistry::load_default().unwrap();
        let shima_hull = reg.hull("dd_shimakaze").unwrap();
        let shima_cfg = ShipBlueprintConfig::locked_preset("島風", shima_hull).as_flagship();
        let fubuki_cfg = ShipBlueprintConfig::stock("IJN Fubuki", "dd_fubuki").as_flagship();
        let target_cfg = ShipBlueprintConfig::stock("HMS Warspite", "bb_queen_elizabeth").as_flagship();
        let screen_cfg = ShipBlueprintConfig::stock("HMS Vampire", "dd_v_and_w");

        let count_hits = |seed: u64, dd_cfg: ShipBlueprintConfig| -> (u64, u64) {
            let mut eng = BattleEngine::new(
                reg.clone(),
                "meeting",
                &[dd_cfg],
                &[target_cfg.clone(), screen_cfg.clone()],
                seed,
            )
            .unwrap();
            let dd_id = eng.state.ships.iter().find(|s| s.side == 0).unwrap().id;
            let bb_id = eng
                .state
                .ships
                .iter()
                .find(|s| s.side == 1 && s.design.hull.ship_class == ShipClass::BB)
                .unwrap()
                .id;
            let target_pos = Hex::new(20, 15);
            {
                let bb = eng.state.ships.iter_mut().find(|s| s.id == bb_id).unwrap();
                bb.pos = target_pos;
                bb.facing = Facing(0);
                bb.speed_hex = 0;
                bb.structure = 100_000.0;
                bb.max_structure = 100_000.0;
                bb.buoyancy = 100_000.0;
                bb.max_buoyancy = 100_000.0;
            }
            for i in 0..40u32 {
                let mut t = make_torp(9000 + i, 0, target_pos, crate::hex::Dir12(3), 100.0, 100.0);
                t.source_ship_id = dd_id;
                t.armed = true;
                t.tested_ships.clear();
                eng.state.torpedoes.push(t);
            }
            eng.state.stats.torpedo_hits = 0;
            eng.check_torpedo_collisions(1);
            let duds = eng.state.events.iter().filter(|e| e.kind == "torpedo_dud").count() as u64;
            (eng.state.stats.torpedo_hits, duds)
        };

        let mut shima_hits = 0;
        let mut fubuki_hits = 0;
        let mut shima_duds = 0;
        let mut fubuki_duds = 0;
        for seed in 1..=25u64 {
            let (h1, d1) = count_hits(seed, shima_cfg.clone());
            let (h2, d2) = count_hits(seed, fubuki_cfg.clone());
            shima_hits += h1;
            shima_duds += d1;
            fubuki_hits += h2;
            fubuki_duds += d2;
        }
        assert!(
            shima_hits > fubuki_hits,
            "Shimakaze torpedo director should score more hits ({shima_hits}) than stock Fubuki ({fubuki_hits})"
        );
        assert!(
            shima_duds <= fubuki_duds,
            "Shimakaze halved dud rate should produce fewer duds ({shima_duds}) than stock Fubuki ({fubuki_duds})"
        );
    }
}
