//! `som-sim` — Ballistics analyzer, Monte Carlo balance runner, and skirmish CLI.

use som_core::bot;

use som_core::ballistics::{
    base_range_accuracy, compute_ballistics, compute_immunity_zone, evaluate_armor_zone,
    ArmorZoneResult,
};
use som_core::combat::{
    resolve_shell, secondary_fire_detonation_chance, CritKind, ShellPreference, ShotContext,
};
use som_core::json::json_escape;
use som_core::rng::DeterministicRng;
use som_core::{
    iron_mist_sample_fleet, swift_shadow_sample_fleet, BattleEngine, DataRegistry, Phase, ToJson,
    WeatherKind,
};

fn arg_val(args: &[String], flag: &str) -> Option<String> {
    args.windows(2).find(|w| w[0] == flag).map(|w| w[1].clone())
}

fn has_flag(args: &[String], flag: &str) -> bool {
    args.iter().any(|a| a == flag)
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let reg = match DataRegistry::load_default() {
        Ok(r) => r,
        Err(e) => {
            eprintln!("Failed to load default TOML data: {e}");
            std::process::exit(1);
        }
    };

    let cmd = args
        .iter()
        .find(|a| !a.starts_with('-'))
        .map(|s| s.as_str())
        .unwrap_or("ballistics");
    let as_json = has_flag(&args, "--json");

    match cmd {
        "ballistics" => run_ballistics(&reg, &args, as_json),
        "monte-carlo" => run_monte_carlo(&reg, &args, as_json),
        "skirmish" => run_skirmish(&reg, &args, as_json),
        _ => {
            eprintln!(
                "Usage:\n  som-sim ballistics [--gun gun_381_rn] [--target bb_queen_elizabeth] [--json]\n  som-sim monte-carlo [--attacker bb_queen_elizabeth] [--defender bc_kongo] [--range 14] [--battles 1000] [--seed 42] [--flash-doors] [--json]\n  som-sim skirmish [--scenario meeting] [--seed 2026] [--json]"
            );
            std::process::exit(2);
        }
    }
}

fn run_ballistics(reg: &DataRegistry, args: &[String], as_json: bool) {
    let gun_id = arg_val(args, "--gun").unwrap_or_else(|| "gun_381_rn".into());
    let target_id = arg_val(args, "--target").unwrap_or_else(|| "bb_queen_elizabeth".into());
    let gun = reg.gun(&gun_id).unwrap_or_else(|e| {
        eprintln!("{e}");
        std::process::exit(1);
    });
    let target = reg.hull(&target_id).unwrap_or_else(|e| {
        eprintln!("{e}");
        std::process::exit(1);
    });
    let iz = compute_immunity_zone(gun, target.belt_armor_mm, target.deck_armor_mm);

    if as_json {
        let mut rows = Vec::new();
        for r in (2..=gun.max_range_hex).step_by(2) {
            let b = compute_ballistics(gun, r);
            let z = evaluate_armor_zone(gun, r, target.belt_armor_mm, target.deck_armor_mm, 0.94);
            let zs = match z {
                ArmorZoneResult::BeltPenetrated => "belt_pen",
                ArmorZoneResult::DeckPenetrated => "deck_pen",
                ArmorZoneResult::Immune => "immune",
            };
            rows.push(format!(
                "{{\"range\":{r},\"vel\":{:.1},\"fall_deg\":{:.1},\"belt_pen\":{:.1},\"deck_pen\":{:.1},\"zone\":\"{zs}\"}}",
                b.striking_vel_mps, b.angle_of_fall_deg, b.belt_pen_mm, b.deck_pen_mm
            ));
        }
        let iz_str = iz
            .map(|(a, b)| format!("[{a},{b}]"))
            .unwrap_or_else(|| "null".into());
        println!(
            "{{\"gun\":{},\"target\":{},\"immunity_zone\":{iz_str},\"rows\":[{}]}}",
            json_escape(&gun.id),
            json_escape(&target.id),
            rows.join(",")
        );
        return;
    }

    println!(
        "Ballistics: {} ({:.0}mm, v0={:.0}m/s) vs {} (belt {:.0}mm / deck {:.0}mm)",
        gun.name, gun.caliber_mm, gun.muzzle_vel_mps, target.name, target.belt_armor_mm, target.deck_armor_mm
    );
    match iz {
        Some((a, b)) => println!("Immunity Zone (broadside): {a}–{b} hexes"),
        None => println!("Immunity Zone (broadside): NONE (vulnerable at all ranges)"),
    }
    println!(
        "{:>5} {:>8} {:>8} {:>9} {:>9} {:>8}  Result",
        "Hex", "Vel(m/s)", "Fall°", "BeltPen", "DeckPen", "BaseAcc"
    );
    for r in (2..=gun.max_range_hex).step_by(2) {
        let b = compute_ballistics(gun, r);
        let acc = base_range_accuracy(gun, r) * 100.0;
        let z = evaluate_armor_zone(gun, r, target.belt_armor_mm, target.deck_armor_mm, 0.94);
        let label = match z {
            ArmorZoneResult::BeltPenetrated => "BELT PEN",
            ArmorZoneResult::DeckPenetrated => "DECK PEN",
            ArmorZoneResult::Immune => "IMMUNE",
        };
        println!(
            "{:>5} {:>8.1} {:>8.1} {:>9.1} {:>9.1} {:>7.1}%  {}",
            r, b.striking_vel_mps, b.angle_of_fall_deg, b.belt_pen_mm, b.deck_pen_mm, acc, label
        );
    }
}

fn run_monte_carlo(reg: &DataRegistry, args: &[String], as_json: bool) {
    let att_id = arg_val(args, "--attacker").unwrap_or_else(|| "bb_queen_elizabeth".into());
    let def_id = arg_val(args, "--defender").unwrap_or_else(|| "bc_kongo".into());
    let range: u32 = arg_val(args, "--range")
        .and_then(|s| s.parse().ok())
        .unwrap_or(14);
    let battles: u64 = arg_val(args, "--battles")
        .and_then(|s| s.parse().ok())
        .unwrap_or(1000);
    let seed: u64 = arg_val(args, "--seed")
        .and_then(|s| s.parse().ok())
        .unwrap_or(42);
    let anti_flash_upgrade = has_flag(args, "--flash-doors");

    let att = reg.hull(&att_id).unwrap_or_else(|e| {
        eprintln!("{e}");
        std::process::exit(1);
    });
    let def = reg.hull(&def_id).unwrap_or_else(|e| {
        eprintln!("{e}");
        std::process::exit(1);
    });
    let gun = reg.gun(&att.main_gun_id).unwrap();
    let barrels: u32 = if att.main_turrets.is_empty() {
        (att.fore_turrets + att.aft_turrets) * att.barrels_per_turret
    } else {
        att.main_turrets
            .iter()
            .filter(|t| t.mount.can_fire_arc(som_core::hex::FiringArc::Starboard))
            .map(|t| t.barrels)
            .sum()
    };
    let pulses_per_turn = (1u8..=6)
        .filter(|&p| {
            som_core::gunnery::main_firing_group_for_pulse(
                gun.caliber_mm,
                som_core::gunnery::SalvoMode::FullSalvo,
                att.main_turrets.len(),
                p,
            )
            .is_some()
        })
        .count() as u32;
    let flash_prot = def.default_flash_protection;

    let mut rng = DeterministicRng::from_seed(seed);
    let mut total_turns = 0u64;
    let mut total_shots = 0u64;
    let mut total_hits = 0u64;
    let mut total_cits = 0u64;
    let mut detonations = 0u64;
    let mut sunk_by_flood = 0u64;

    for _ in 0..battles {
        let mut structure = def.structure;
        let mut buoyancy = def.buoyancy;
        let mut fire_stacks = 0u8;
        let mut flooding = 0u8;
        let mut straddle = 0.0_f64;

        for turn in 1..=60u32 {
            let ctx = ShotContext {
                range_hex: range,
                attacker_class: att.ship_class,
                target_class: def.ship_class,
                target_belt_mm: def.belt_armor_mm,
                target_deck_mm: def.deck_armor_mm,
                target_turret_mm: def.turret_armor_mm,
                target_armor_scheme: som_core::refit::ArmorScheme::AllOrNothing,
                target_has_fore_turrets: def.fore_turrets > 0,
                target_has_aft_turrets: def.aft_turrets > 0,
                target_has_loaded_deck_torps: false,
                target_has_oxygen_torps: false,
                target_flash_protection: flash_prot,
                target_anti_flash_upgrade: anti_flash_upgrade,
                aspect_obliquity_cos: 0.94,
                incoming_aspect_end: 0,
                straddle_bonus: straddle,
                air_spot_bonus: 0.0,
                enhanced_fc: false,
                attacker_radar_fc: false,
                weather: WeatherKind::Clear,
                time_of_day: som_core::data::TimeOfDay::Day,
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
            };

            let mut det_now = false;
            for _ in 0..(barrels * pulses_per_turn) {
                total_shots += 1;
                let res = resolve_shell(&mut rng, gun, &ctx);
                if res.hit {
                    total_hits += 1;
                    structure -= res.structure_dmg;
                    buoyancy -= res.buoyancy_dmg;
                    fire_stacks = fire_stacks.saturating_add(res.fire_added).min(4);
                    if let Some(crit) = res.crit {
                        if res.outcome == som_core::ballistics::PenOutcome::CitadelPenetration {
                            total_cits += 1;
                        }
                        if crit == CritKind::WaterlineBreach {
                            flooding = (flooding + 1).min(4);
                        }
                        if crit == CritKind::MagazineDetonation {
                            det_now = true;
                            break;
                        }
                    }
                }
            }
            straddle = (straddle + 0.04).min(0.16);

            if !det_now {
                if flooding > 0 {
                    buoyancy -= def.buoyancy * 0.04 * flooding as f64;
                }
                if fire_stacks > 0 {
                    structure -= fire_stacks as f64 * (def.structure * 0.02);
                }
                if structure > 0.0 && buoyancy > 0.0 && fire_stacks > 0 {
                    let p_sec = secondary_fire_detonation_chance(
                        fire_stacks,
                        def.default_flash_protection,
                        anti_flash_upgrade,
                        false,
                    );
                    if p_sec > 0.0 && rng.chance(p_sec) {
                        det_now = true;
                    }
                    if !det_now && rng.chance(0.45) {
                        fire_stacks -= 1;
                    }
                }
                if !det_now && buoyancy > 0.0 {
                    if flooding > 0 && rng.chance(0.45) {
                        flooding -= 1;
                    }
                    buoyancy = (buoyancy + def.buoyancy * 0.045).min(def.buoyancy);
                }
            }

            if det_now {
                detonations += 1;
                total_turns += turn as u64;
                break;
            }
            if buoyancy <= 0.0 {
                sunk_by_flood += 1;
                total_turns += turn as u64;
                break;
            }
            if structure <= 0.0 || turn == 60 {
                total_turns += turn as u64;
                break;
            }
        }
    }

    let denom = battles.max(1) as f64;
    let avg_ttk = if battles == 0 {
        0.0
    } else {
        total_turns as f64 / denom
    };
    let hit_rate = (total_hits as f64 / total_shots.max(1) as f64) * 100.0;
    let cit_rate = (total_cits as f64 / total_hits.max(1) as f64) * 100.0;
    let det_rate = if battles == 0 {
        0.0
    } else {
        (detonations as f64 / denom) * 100.0
    };

    if as_json {
        println!(
            "{{\"attacker\":{},\"defender\":{},\"range\":{range},\"battles\":{battles},\"flash_protection\":{flash_prot},\"anti_flash_upgrade\":{anti_flash_upgrade},\"avg_ttk_turns\":{avg_ttk:.2},\"hit_rate_pct\":{hit_rate:.2},\"cit_per_hit_pct\":{cit_rate:.2},\"detonation_rate_pct\":{det_rate:.2},\"sunk_by_flood\":{sunk_by_flood}}}",
            json_escape(&att.id),
            json_escape(&def.id)
        );
        return;
    }

    println!(
        "Monte Carlo ({battles} battles, seed={seed}): {} -> {} @ {range} hex (stock_flash={flash_prot}, anti_flash_upgrade={anti_flash_upgrade})",
        att.id, def.id
    );
    println!("  Avg TTK (turns):         {avg_ttk:.2} ({:.1} min)", avg_ttk * 3.5);
    println!("  Overall Hit Rate:        {hit_rate:.2}% ({total_hits}/{total_shots})");
    println!("  Citadels / Hit:          {cit_rate:.2}% ({total_cits})");
    println!("  Magazine Detonations:    {det_rate:.2}% ({detonations}/{battles})");
    println!("  Sunk by Flooding:        {sunk_by_flood}");
}

fn run_skirmish(reg: &DataRegistry, args: &[String], as_json: bool) {
    let scenario = arg_val(args, "--scenario").unwrap_or_else(|| "meeting".into());
    let seed: u64 = arg_val(args, "--seed")
        .and_then(|s| s.parse().ok())
        .unwrap_or(2026);

    let mut eng = match BattleEngine::new(
        reg.clone(),
        &scenario,
        &iron_mist_sample_fleet(),
        &swift_shadow_sample_fleet(),
        seed,
    ) {
        Ok(e) => e,
        Err(e) => {
            eprintln!("Failed to initialize skirmish: {e}");
            std::process::exit(1);
        }
    };

    while !matches!(eng.phase(), Phase::Finished { .. }) {
        match eng.phase().clone() {
            Phase::Planning => {
                let o0 = bot::plan_orders(&eng, 0);
                let o1 = bot::plan_orders(&eng, 1);
                eng.submit_orders(0, o0).unwrap();
                eng.submit_orders(1, o1).unwrap();
            }
            Phase::InterruptPause { pending_sides, .. } => {
                for (side, &is_pending) in pending_sides.iter().enumerate() {
                    if is_pending {
                        let eo = bot::respond_interrupt(&eng, side);
                        eng.submit_interrupt_orders(side, eo).unwrap();
                    }
                }
            }
            Phase::Resolving { .. } | Phase::EndOfTurn => {
                eng.step().unwrap();
            }
            Phase::Finished { .. } => break,
        }
    }

    let (winner, reason) = match &eng.state.phase {
        Phase::Finished { winner, reason } => (*winner, reason.as_str()),
        _ => (None, "unfinished"),
    };
    let st = &eng.state.stats;

    if as_json {
        println!(
            "{{\"scenario\":{},\"seed\":{seed},\"turns\":{},\"winner\":{},\"reason\":{},\"shots\":{},\"hits\":{},\"citadels\":{},\"detonations\":{},\"torp_launched\":{},\"torp_hits\":{},\"interrupts\":{},\"sunk\":[{},{}],\"blue_view\":{}}}",
            json_escape(&scenario),
            eng.state.turn,
            winner.map(|w| w.to_string()).unwrap_or_else(|| "null".into()),
            json_escape(reason),
            st.shots_fired,
            st.hits,
            st.citadels,
            st.magazine_detonations,
            st.torpedoes_launched,
            st.torpedo_hits,
            st.interrupts_triggered,
            st.ships_sunk[0],
            st.ships_sunk[1],
            eng.view_for(0).to_json()
        );
        return;
    }

    println!("Skirmish finished: scenario={scenario}, seed={seed}, turns={}", eng.state.turn);
    println!("  Outcome:       {reason} (winner={winner:?})");
    println!("  Shots / Hits:  {} / {}", st.shots_fired, st.hits);
    println!(
        "  Citadels / Mag Detonations: {} / {}",
        st.citadels, st.magazine_detonations
    );
    println!(
        "  Torpedoes Launched / Hits:  {} / {}",
        st.torpedoes_launched, st.torpedo_hits
    );
    println!("  CP Interrupts Triggered:    {}", st.interrupts_triggered);
    println!(
        "  Ships Sunk (Blue / Red):    {} / {}",
        st.ships_sunk[0], st.ships_sunk[1]
    );
}
