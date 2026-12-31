//! Non-blocking deterministic 6-sub-pulse WEGO state machine with batched PvP interrupts,
//! rudder lag, sub-pulse turn intervals, two-tier spotting, high-variance combat,
//! secondary batteries, night illumination, early aviation, scenarios, and auto DC.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

use crate::aviation::{AirFlight, AirKind, AirMission};
use crate::campaign::{
    parse_telegraph, validate_campaign_fleet, CampaignRuntimeState, CampaignSpawnSpec,
};
use crate::combat::{
    is_severe_fire_shutdown, resolve_shell, sample_hit_zone, secondary_fire_detonation_chance,
    CritKind, DcPriority, FireZone, HullZone, ShellPreference, ShellType, ShotContext,
};
use crate::data::{DataRegistry, ScenarioMode, ShipClass, TimeOfDay, WeatherKind};
use crate::gunnery::{
    main_firing_group_for_pulse, secondary_effective_range, secondary_fires_on_pulse,
    traverse_delay_pulses, SecondaryStance, TurretStatus, TurretTrainedSide,
};
use crate::hex::{DepthLayer, Dir12, Facing, FiringArc, Hex};
use crate::model::*;
use crate::refit::{
    validate_campaign_npc_fleet, validate_fleet, validate_ship_design_with_options, ArmorScheme,
    PropulsionPackage, RefitError, SecondaryPackage, ShipBlueprintConfig, TorpedoPackage,
    ValidatedShipDesign, BLUEPRINT_SCHEMA_VERSION,
};
use crate::rng::DeterministicRng;
use crate::spotting::{
    detect_from_aircraft_in, detect_from_ship_in, in_searchlight_cone, DetectionTier, SpotTargetInfo,
};
use crate::terrain::{is_shoal_restricted, GunneryLineResult, TerrainKind, TerrainMap};
use crate::torpedo::{
    broadside_side_for_dir12, movement_pulses, spread_launch_plan, TorpedoSalvoMode, TorpedoSide,
    TorpedoSpeedSetting, TorpedoSpread, TorpedoSpreadMode,
};
use crate::weather::{
    build_detailed_forecast, combined_weather_modifiers, generate_weather_timeline,
    CoverDensity, LocalClusterKind, MistField,
};

pub const SNAPSHOT_VERSION: u32 = 1;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct EngineSnapshot {
    pub version: u32,
    pub state: BattleState,
    pub rng: DeterministicRng,
}

#[derive(Clone)]
struct ShipAaSnap {
    side: usize,
    pos: Hex,
    facing: Facing,
    port_op: u8,
    stbd_op: u8,
    cal_factor: f64,
    dp_main_cal_factor: f64,
    dp_main_turrets: Vec<(crate::gunnery::TurretMount, u32)>,
    light_aa: f64,
    dir_mult: f64,
    aa_active: bool,
    in_squall: bool,
}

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
        Self::new_with_budgets(
            reg,
            scenario_id,
            fleet_blue,
            fleet_red,
            scenario.blue_tp_budget,
            scenario.red_tp_budget,
            seed,
        )
    }

    pub fn new_with_budgets(
        reg: DataRegistry,
        scenario_id: &str,
        fleet_blue: &[ShipBlueprintConfig],
        fleet_red: &[ShipBlueprintConfig],
        blue_tp_budget: u32,
        red_tp_budget: u32,
        seed: u64,
    ) -> Result<Self, String> {
        Self::new_with_options(
            reg,
            scenario_id,
            fleet_blue,
            fleet_red,
            blue_tp_budget,
            red_tp_budget,
            seed,
            Some("open_ocean"),
            Some("default"),
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn new_with_options(
        reg: DataRegistry,
        scenario_id: &str,
        fleet_blue: &[ShipBlueprintConfig],
        fleet_red: &[ShipBlueprintConfig],
        blue_tp_budget: u32,
        red_tp_budget: u32,
        seed: u64,
        map_id: Option<&str>,
        time_schedule_id: Option<&str>,
    ) -> Result<Self, String> {
        let scenario = reg.scenario(scenario_id)?.clone();
        let blue_designs = validate_fleet(&reg, fleet_blue, blue_tp_budget)
            .map_err(|e: RefitError| format!("Blue fleet invalid: {e}"))?;
        let red_designs = validate_fleet(&reg, fleet_red, red_tp_budget)
            .map_err(|e: RefitError| format!("Red fleet invalid: {e}"))?;
        let req_map = map_id.unwrap_or("open_ocean");
        let req_time = time_schedule_id.unwrap_or("default");
        Self::from_validated_designs(
            reg,
            &scenario,
            blue_designs,
            red_designs,
            seed,
            req_map,
            req_time,
            false,
        )
    }

    pub fn new_campaign(
        reg: DataRegistry,
        stage_id: &str,
        fleet_blue: &[ShipBlueprintConfig],
        seed: u64,
    ) -> Result<Self, String> {
        let stage = reg
            .campaign_stages
            .get(stage_id)
            .ok_or_else(|| format!("UnknownStage: unknown campaign stage '{stage_id}'"))?
            .clone();
        if stage.placeholder_locked {
            return Err(format!(
                "StageLocked: campaign stage '{stage_id}' is not yet available"
            ));
        }
        let scenario = reg.scenario(&stage.scenario_id)?.clone();
        let blue_designs = validate_campaign_fleet(&reg, stage_id, fleet_blue)
            .map_err(|e| format!("{e}"))?;
        let red_designs =
            validate_campaign_npc_fleet(&reg, &stage.red_fleet, stage.red_tp_budget)
                .map_err(|e: RefitError| format!("Red fleet invalid: {e}"))?;
        let blue_count = blue_designs.len();
        let red_count = red_designs.len();
        let mut engine = Self::from_validated_designs(
            reg,
            &scenario,
            blue_designs,
            red_designs,
            seed,
            &stage.map_id,
            &stage.time_schedule_id,
            true,
        )?;

        // Apply custom spawn positions, facing, initial telegraph, script tags, and AI directives.
        let mut spawn_specs: Vec<Option<CampaignSpawnSpec>> = vec![None; engine.state.ships.len()];
        let mut hero_ship_id: Option<u32> = None;
        for (idx, cfg) in fleet_blue.iter().take(blue_count).enumerate() {
            if let Some(slot_id) = cfg.campaign_slot_id.as_deref() {
                if let Some(slot) = stage
                    .initial_blue_fleet
                    .iter()
                    .find(|s| s.slot_id == slot_id)
                {
                    if idx < spawn_specs.len() {
                        spawn_specs[idx] = slot.spawn.clone();
                    }
                    if slot.is_hero
                        || stage.hero_slot_id.as_deref() == Some(slot_id)
                    {
                        hero_ship_id = Some(engine.state.ships[idx].id);
                    }
                }
            }
        }
        for idx in 0..red_count {
            let ship_idx = blue_count + idx;
            if ship_idx < spawn_specs.len() {
                spawn_specs[ship_idx] = stage.red_spawns.get(idx).cloned().flatten();
            }
        }

        let has_any_custom_spawn = spawn_specs.iter().any(|s| s.is_some());
        if has_any_custom_spawn {
            let map_w = engine.state.map_width;
            let map_h = engine.state.map_height;
            let mut used: BTreeSet<Hex> = BTreeSet::new();
            let terrain = engine.state.terrain.clone();

            // Place ships with explicit coordinates first to guarantee zero overlap.
            for (idx, spec_opt) in spawn_specs.iter().enumerate() {
                if let Some(spec) = spec_opt {
                    if let (Some(col), Some(row)) = (spec.col, spec.row) {
                        let preferred = Hex::from_offset(
                            col.clamp(1, map_w - 2),
                            row.clamp(1, map_h - 2),
                        );
                        let pos = find_free_deploy_hex(preferred, map_w, map_h, &mut used, &terrain);
                        engine.state.ships[idx].pos = pos;
                    }
                    if let Some(facing) = spec.facing {
                        engine.state.ships[idx].facing = Facing::new(facing % 6);
                    }
                    if let Some(ref tg) = spec.telegraph {
                        if let Ok(telegraph) = parse_telegraph(tg) {
                            engine.state.ships[idx].telegraph = telegraph;
                            engine.state.ships[idx].sync_speed();
                        }
                    }
                    engine.state.ships[idx].script_tag = spec.script_tag.clone();
                    engine.state.ships[idx].ai_directive = spec.ai_directive.clone();
                }
            }
            for (idx, spec_opt) in spawn_specs.iter().enumerate() {
                let has_explicit_xy = spec_opt
                    .as_ref()
                    .map(|s| s.col.is_some() && s.row.is_some())
                    .unwrap_or(false);
                if !has_explicit_xy {
                    let preferred = engine.state.ships[idx].pos;
                    let pos = find_free_deploy_hex(preferred, map_w, map_h, &mut used, &terrain);
                    engine.state.ships[idx].pos = pos;
                }
            }
        }

        engine.state.campaign_runtime = Some(CampaignRuntimeState {
            stage_id: stage.id,
            hero_ship_id,
            hero_defeat_on_sink: stage.hero_defeat_on_sink,
            require_all_red_eliminated: stage.require_all_red_eliminated,
            objective_key: stage.initial_objective_key,
            fired_script_ids: BTreeSet::new(),
            flags: BTreeSet::new(),
            transmissions: Vec::new(),
            next_transmission_seq: 1,
            scripts: stage.scripts,
        });

        engine.refresh_spotting(0, false, false);
        engine.evaluate_campaign_scripts(true, 0);
        Ok(engine)
    }

    #[allow(clippy::too_many_arguments)]
    fn from_validated_designs(
        reg: DataRegistry,
        scenario: &crate::data::ScenarioDef,
        blue_designs: Vec<ValidatedShipDesign>,
        red_designs: Vec<ValidatedShipDesign>,
        seed: u64,
        requested_map_id: &str,
        requested_time_schedule: &str,
        force_scripted_weather: bool,
    ) -> Result<Self, String> {
        let obj_center = Hex::from_offset(scenario.map_width / 2, scenario.map_height / 2);
        let objective_hexes = match scenario.mode {
            ScenarioMode::SeaControl => vec![
                Hex::from_offset(scenario.map_width / 2, (scenario.map_height / 4).max(3)),
                obj_center,
                Hex::from_offset(
                    scenario.map_width / 2,
                    (scenario.map_height * 3 / 4).min(scenario.map_height - 4),
                ),
            ],
            ScenarioMode::Meeting => vec![obj_center],
            ScenarioMode::Convoy | ScenarioMode::Breakthrough => Vec::new(),
        };
        let objective_vp_per_turn = if matches!(
            scenario.mode,
            ScenarioMode::Meeting | ScenarioMode::SeaControl
        ) {
            scenario.objective_vp_per_turn
        } else {
            0
        };
        let terrain_keepout = if objective_hexes.is_empty() {
            vec![obj_center]
        } else {
            objective_hexes.clone()
        };

        let (map_id, terrain) = TerrainMap::generate(
            requested_map_id,
            scenario.map_width,
            scenario.map_height,
            &terrain_keepout,
            seed,
        );

        let is_scripted_weather = force_scripted_weather
            || scenario.id == "tutorial"
            || scenario.id.starts_with("campaign_")
            || requested_map_id == "open_ocean" && requested_time_schedule == "default";
        let time_schedule_id = if crate::data::TIME_SCHEDULE_IDS.contains(&requested_time_schedule) {
            requested_time_schedule.to_string()
        } else {
            "default".to_string()
        };
        let weather_timeline =
            generate_weather_timeline(scenario, &time_schedule_id, seed, is_scripted_weather);
        let first_plan = weather_timeline.first().cloned();
        let initial_weather = first_plan
            .as_ref()
            .map(|p| p.weather)
            .unwrap_or(WeatherKind::Clear);
        let initial_time_of_day = first_plan
            .as_ref()
            .map(|p| p.time_of_day)
            .unwrap_or(TimeOfDay::Day);
        let initial_wind_dir = first_plan
            .as_ref()
            .map(|p| p.wind_dir)
            .unwrap_or(scenario.wind_dir);
        let initial_wind_strength = first_plan
            .as_ref()
            .map(|p| p.wind_strength)
            .unwrap_or(scenario.wind_strength);

        let mut ships = Vec::new();
        let mut used_hexes: BTreeSet<Hex> = BTreeSet::new();
        let mut next_id = 1u32;

        // Deploy Blue on the West edge facing SE (2), Red on the East edge facing NW (5),
        // strictly guaranteeing 1 ship per hex and avoiding islands/shoals.
        let mid_row = scenario.map_height / 2;
        let blue_start_idx = ships.len();
        for (idx, d) in blue_designs.into_iter().enumerate() {
            let col = (10 + (idx as i32 % 2) * 2).clamp(2, scenario.map_width - 3);
            let row = (mid_row + (idx as i32 - 2) * 2).clamp(2, scenario.map_height - 3);
            let pos = find_free_deploy_hex(
                Hex::from_offset(col, row),
                scenario.map_width,
                scenario.map_height,
                &mut used_hexes,
                &terrain,
            );
            ships.push(ShipState::new(next_id, 0, d, pos, Facing::new(2)));
            next_id += 1;
        }
        ensure_flagship(&mut ships[blue_start_idx..]);

        let red_start_idx = ships.len();
        for (idx, d) in red_designs.into_iter().enumerate() {
            let col = (scenario.map_width - 11 - (idx as i32 % 2) * 2)
                .clamp(2, scenario.map_width - 3);
            let row = (mid_row + (idx as i32 - 2) * 2).clamp(2, scenario.map_height - 3);
            let pos = find_free_deploy_hex(
                Hex::from_offset(col, row),
                scenario.map_width,
                scenario.map_height,
                &mut used_hexes,
                &terrain,
            );
            ships.push(ShipState::new(next_id, 1, d, pos, Facing::new(5)));
            next_id += 1;
        }
        ensure_flagship(&mut ships[red_start_idx..]);

        // Convoy Escort: spawn merchant ships for Blue (defender) sailing East at Half speed.
        if scenario.mode == ScenarioMode::Convoy && scenario.convoy_merchants > 0 {
            if let Ok(mc_hull) = reg.hull("mc_hog_islander").cloned() {
                for idx in 0..scenario.convoy_merchants {
                    let col = (6 + (idx as i32 % 2) * 2).clamp(2, scenario.map_width - 3);
                    let row = (mid_row + (idx as i32 - (scenario.convoy_merchants as i32 / 2)) * 2)
                        .clamp(2, scenario.map_height - 3);
                    let pos = find_free_deploy_hex(
                        Hex::from_offset(col, row),
                        scenario.map_width,
                        scenario.map_height,
                        &mut used_hexes,
                        &terrain,
                    );
                    let design = merchant_validated_design(
                        format!("商船-{}", idx + 1),
                        mc_hull.clone(),
                    );
                    let facing = Facing::new(if idx % 2 == 0 { 1 } else { 2 });
                    let mut m = ShipState::new(next_id, 0, design, pos, facing);
                    m.telegraph = Telegraph::Half;
                    m.sync_speed();
                    ships.push(m);
                    next_id += 1;
                }
            }
        }

        let breakthrough_initial_tonnage: u64 = ships
            .iter()
            .filter(|s| s.side == 0 && !s.is_merchant)
            .map(|s| s.design.hull.tonnage as u64)
            .sum();

        let mut sides = [SideState::default(), SideState::default()];
        sides[0].cp = if scenario.id == "tutorial" {
            CP_INITIAL + 4
        } else {
            CP_INITIAL
        };
        sides[1].cp = CP_INITIAL;

        // Seed 2 drifting natural mist banks near the center of the battlefield
        let mut mist = MistField::default();
        mist.add_smoke(
            Hex::from_offset(scenario.map_width / 2 - 2, (mid_row - 3).max(2)),
            25,
            true,
        );
        mist.add_smoke(
            Hex::from_offset(scenario.map_width / 2 + 2, (mid_row + 3).min(scenario.map_height - 3)),
            25,
            true,
        );

        let state = BattleState {
            scenario_id: scenario.id.clone(),
            scenario_mode: scenario.mode,
            map_id,
            time_schedule_id,
            map_width: scenario.map_width,
            map_height: scenario.map_height,
            turn_limit: scenario.turn_limit,
            turn: 1,
            phase: Phase::Planning,
            interrupt_post_gunnery: false,
            weather: initial_weather,
            time_of_day: initial_time_of_day,
            wind_dir: initial_wind_dir,
            wind_strength: initial_wind_strength,
            terrain,
            weather_timeline,
            objective_hex: obj_center,
            objective_hexes,
            objective_vp_per_turn,
            breakthrough_initial_tonnage,
            breakthrough_escaped_tonnage: 0,
            breakthrough_bonus_awarded: false,
            convoy_escaped_count: 0,
            convoy_sunk_count: 0,
            cue_seed: seed ^ 0x517c_c1b7_2722_0a95,
            mist,
            star_shell_zones: Vec::new(),
            sides,
            ships,
            torpedoes: Vec::new(),
            scheduled_torpedoes: Vec::new(),
            flights: Vec::new(),
            turn_capital_targets: BTreeMap::new(),
            new_spotted_this_turn: [BTreeSet::new(), BTreeSet::new()],
            intel: [BTreeMap::new(), BTreeMap::new()],
            last_interrupt_triggers: [Vec::new(), Vec::new()],
            next_entity_id: next_id,
            events: Vec::new(),
            stats: BattleStats::default(),
            campaign_runtime: None,
        };

        let mut engine = Self {
            reg,
            rng: DeterministicRng::from_seed(seed),
            state,
        };
        engine.refresh_spotting(0, false, false);
        Ok(engine)
    }

    pub fn phase(&self) -> &Phase {
        &self.state.phase
    }

    pub fn to_snapshot(&self) -> EngineSnapshot {
        EngineSnapshot {
            version: SNAPSHOT_VERSION,
            state: self.state.clone(),
            rng: self.rng.clone(),
        }
    }

    pub fn from_snapshot(reg: DataRegistry, snap: EngineSnapshot) -> Result<Self, String> {
        if snap.version != SNAPSHOT_VERSION {
            return Err(format!(
                "unsupported snapshot version {} (expected {})",
                snap.version, SNAPSHOT_VERSION
            ));
        }
        let st = &snap.state;
        if !(8..=256).contains(&st.map_width) || !(8..=256).contains(&st.map_height) {
            return Err(format!(
                "invalid snapshot map dimensions {}x{}",
                st.map_width, st.map_height
            ));
        }
        if !(1..=200).contains(&st.turn_limit) || !(1..=201).contains(&st.turn) {
            return Err(format!(
                "invalid snapshot turn state {}/{}",
                st.turn, st.turn_limit
            ));
        }
        if st.ships.len() > 64 || st.torpedoes.len() > 512 || st.flights.len() > 256 {
            return Err("snapshot entity count exceeds safety bounds".into());
        }
        if st.ships.iter().any(|s| s.side > 1) {
            return Err("invalid snapshot ship side index".into());
        }
        if st.torpedoes.iter().any(|t| t.owner_side > 1) {
            return Err("invalid snapshot torpedo owner_side index".into());
        }
        if st.flights.iter().any(|f| f.owner_side > 1) {
            return Err("invalid snapshot flight owner_side index".into());
        }
        if st.terrain.cells.len() > (st.map_width as usize * st.map_height as usize) {
            return Err("invalid snapshot terrain cell count".into());
        }
        if st.weather_timeline.len() > 256 {
            return Err("invalid snapshot weather timeline length".into());
        }
        if st.star_shell_zones.len() > 256
            || st.star_shell_zones.iter().any(|z| z.owner_side > 1)
        {
            return Err("invalid snapshot star_shell_zones".into());
        }
        Ok(Self {
            reg,
            rng: snap.rng,
            state: snap.state,
        })
    }

    pub fn god_view(&self) -> GodView {
        let smoke_cells = self
            .state
            .mist
            .cells
            .values()
            .map(|c| (c.pos, c.density))
            .collect();
        let squall_cells: Vec<Hex> = self.state.mist.squall_cells.keys().copied().collect();
        let vp_b0 = self.vp_breakdown_for_side(0, None, false);
        let vp_b1 = self.vp_breakdown_for_side(1, None, false);
        let searchlight_beams: Vec<SearchlightBeamView> = if self.can_use_illumination() {
            self.state
                .ships
                .iter()
                .filter(|s| {
                    s.alive
                        && !s.disengaged
                        && s.has_searchlight()
                        && s.searchlight_on
                        && !s.searchlight_damaged()
                })
                .map(|s| SearchlightBeamView {
                    ship_id: s.id,
                    owner_side: s.side,
                    origin: s.pos,
                    dir: s.searchlight_dir,
                    range_hex: s.searchlight_range_hex(),
                })
                .collect()
        } else {
            Vec::new()
        };
        GodView {
            scenario_id: self.state.scenario_id.clone(),
            scenario_mode: self.state.scenario_mode,
            map_id: self.state.map_id.clone(),
            time_schedule_id: self.state.time_schedule_id.clone(),
            turn: self.state.turn,
            turn_limit: self.state.turn_limit,
            map_width: self.state.map_width,
            map_height: self.state.map_height,
            phase: self.state.phase.clone(),
            weather: self.state.weather,
            time_of_day: self.state.time_of_day,
            wind_dir: self.state.wind_dir,
            wind_strength: self.state.wind_strength,
            objective_hex: self.state.objective_hex,
            objective_hexes: self.state.objective_hexes.clone(),
            terrain_cells: self.state.terrain.to_cells_vec(),
            squall_cells,
            cp: [self.state.sides[0].cp, self.state.sides[1].cp],
            cp_cap: [
                self.cp_status_for_side(0).cp_cap,
                self.cp_status_for_side(1).cp_cap,
            ],
            vp: [vp_b0.total_vp, vp_b1.total_vp],
            vp_breakdowns: [vp_b0, vp_b1],
            ships: self.state.ships.clone(),
            torpedoes: self.state.torpedoes.clone(),
            flights: self.state.flights.clone(),
            smoke_cells,
            star_shell_zones: self.state.star_shell_zones.clone(),
            searchlight_beams,
            events: self.state.events.clone(),
            stats: self.state.stats.clone(),
        }
    }

    pub fn ship_sink_vp_value(s: &ShipState) -> u32 {
        if s.is_merchant {
            if s.side == 0 { 150 } else { 0 }
        } else {
            let mult = if s.is_flagship || s.design.hull.ship_class == ShipClass::CV {
                1.1
            } else {
                1.0
            };
            ((s.design.total_tp as f64) * mult).round() as u32
        }
    }

    pub fn ship_crippled_vp_value(s: &ShipState) -> u32 {
        if s.alive && !s.is_merchant && s.is_crippled() {
            ((s.design.total_tp as f64) * 0.45).round() as u32
        } else {
            0
        }
    }

    pub fn vp_breakdown_for_side(
        &self,
        scored_side: usize,
        viewer_side: Option<usize>,
        force_finished: bool,
    ) -> VpBreakdownSideView {
        let is_finished = force_finished || matches!(self.state.phase, Phase::Finished { .. });
        let omniscient = is_finished || viewer_side.is_none();
        let objective_vp = self.state.sides[scored_side].objective_vp;
        let convoy_vp = if scored_side == 0 {
            self.state.sides[0].convoy_vp
        } else {
            0
        };
        let breakthrough_vp = if scored_side == 0 {
            self.state.sides[0].breakthrough_vp
        } else {
            0
        };
        let mut sunk_vp = 0u32;
        let mut crippled_vp = 0u32;
        let mut sunk_ships = Vec::new();
        let mut crippled_ships = Vec::new();

        for s in &self.state.ships {
            if s.side != 1 - scored_side {
                continue;
            }
            if !s.alive {
                let (include, reveal_custom_name) = if omniscient {
                    (true, true)
                } else if viewer_side == Some(scored_side) {
                    // Viewer sees enemy ships sunk while in viewer's Tier-2 vision; custom name stays hidden mid-match.
                    (s.sunk_spotted_by_enemy, false)
                } else {
                    // Viewer always knows their own lost ships (prevents leaking enemy vision status).
                    (true, true)
                };
                if include {
                    let points = Self::ship_sink_vp_value(s);
                    if points > 0 {
                        sunk_vp = sunk_vp.saturating_add(points);
                        sunk_ships.push(VpSunkEntry {
                            ship_id: s.id,
                            ship_class: Some(s.design.hull.ship_class),
                            hull_id: Some(s.design.hull.id.clone()),
                            ship_name: reveal_custom_name.then(|| s.design.name.clone()),
                            points,
                            is_merchant: s.is_merchant,
                            bonus_flagship_or_cv: !s.is_merchant
                                && (s.is_flagship || s.design.hull.ship_class == ShipClass::CV),
                        });
                    }
                }
            } else if is_finished {
                let points = Self::ship_crippled_vp_value(s);
                if points > 0 {
                    crippled_vp = crippled_vp.saturating_add(points);
                    crippled_ships.push(VpCrippledEntry {
                        ship_id: s.id,
                        ship_class: s.design.hull.ship_class,
                        hull_id: s.design.hull.id.clone(),
                        ship_name: Some(s.design.name.clone()),
                        points,
                    });
                }
            }
        }

        let total_vp = objective_vp
            .saturating_add(convoy_vp)
            .saturating_add(breakthrough_vp)
            .saturating_add(sunk_vp)
            .saturating_add(crippled_vp);
        let has_fog_caveat = !omniscient && viewer_side == Some(scored_side);
        VpBreakdownSideView {
            total_vp,
            objective_vp,
            sunk_vp,
            convoy_vp,
            breakthrough_vp,
            crippled_vp,
            sunk_ships,
            crippled_ships,
            has_fog_caveat,
        }
    }

    fn sync_true_vp(&mut self) {
        self.state.sides[0].vp = self.vp_breakdown_for_side(0, None, false).total_vp;
        self.state.sides[1].vp = self.vp_breakdown_for_side(1, None, false).total_vp;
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
            Phase::InterruptPause {
                pulse,
                pending_sides,
            } => (*pulse, *pending_sides),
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
            if self.state.interrupt_post_gunnery {
                self.state.interrupt_post_gunnery = false;
                self.advance_after_pulse(pulse);
            } else {
                self.state.phase = Phase::Resolving { pulse };
                self.finish_pulse_gunnery(pulse);
            }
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
            Phase::InterruptPause { .. } => Err("waiting for pending interrupt orders".into()),
            Phase::Finished { .. } => Ok(&self.state.phase),
            Phase::Resolving { pulse } => {
                self.run_pulse_pre_interrupt(pulse);
                if self.check_hero_ship_sunk() {
                    let _ = self.compute_final_vp_result();
                    self.state.flights.retain(|f| f.active);
                    self.state.phase = Phase::Finished {
                        winner: Some(1),
                        reason: "hero_ship_sunk".into(),
                    };
                    return Ok(&self.state.phase);
                }
                for side in 0..2 {
                    self.state.last_interrupt_triggers[side].retain(|tr| {
                        let tid = match tr {
                            InterruptTrigger::CriticalModuleHit { ship_id, .. }
                            | InterruptTrigger::FireDangerWarning { ship_id, .. } => Some(*ship_id),
                            InterruptTrigger::AmbushedByUnseen { victim_ship_id, .. } => {
                                Some(*victim_ship_id)
                            }
                            _ => None,
                        };
                        match tid {
                            Some(id) => self
                                .state
                                .ships
                                .iter()
                                .any(|s| s.id == id && s.alive && !s.disengaged),
                            None => true,
                        }
                    });
                }
                let t0 = !self.state.last_interrupt_triggers[0].is_empty();
                let t1 = !self.state.last_interrupt_triggers[1].is_empty();
                if t0 || t1 {
                    self.state.stats.interrupts_triggered += 1;
                    self.state.interrupt_post_gunnery = false;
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

    /// Builds a strictly isolated Fog-of-War projection for `side` (0 or 1).
    pub fn view_for(&self, side: usize) -> PlayerView {
        assert!(side <= 1, "invalid side index {side}");
        let enemy_side = 1 - side;
        let friendlies: Vec<ShipState> = self
            .state
            .ships
            .iter()
            .filter(|s| s.side == side)
            .cloned()
            .map(|mut s| {
                s.sunk_spotted_by_enemy = false;
                s
            })
            .collect();

        // Ch. 03 L90: Bridge/FC damage disrupts meteorological station forecasting.
        let total_met_stations = friendlies
            .iter()
            .filter(|s| s.design.has_met_station)
            .count();
        let met_stations = friendlies
            .iter()
            .filter(|s| {
                s.alive && !s.disengaged && s.design.has_met_station && s.fc_damage_turns == 0
            })
            .count();
        let air_recon_synergy = self.state.flights.iter().any(|f| {
            f.active
                && f.owner_side == side
                && matches!(
                    f.mission,
                    AirMission::SectorRecon { .. } | AirMission::ArtillerySpotting { .. }
                )
        });

        let (
            forecast,
            forecast_trend,
            detailed_forecast,
            met_intel,
            incoming_weather_warnings,
        ) = if !self.state.weather_timeline.is_empty() {
            build_detailed_forecast(
                &self.state.weather_timeline,
                self.state.turn,
                self.state.turn_limit,
                met_stations,
                total_met_stations,
                air_recon_synergy,
                self.state.cue_seed ^ (side as u64).wrapping_mul(0x9E37),
            )
        } else {
            (Vec::new(), None, Vec::new(), Default::default(), Vec::new())
        };

        let pulse_salt = match self.state.phase {
            Phase::Resolving { pulse } | Phase::InterruptPause { pulse, .. } => pulse as u64,
            Phase::EndOfTurn => 7,
            Phase::Planning => 0,
            Phase::Finished { .. } => 8,
        };

        let mut spotted_enemies = Vec::new();
        let mut contact_cues = Vec::new();
        for enemy in self
            .state
            .ships
            .iter()
            .filter(|s| s.side == enemy_side && s.alive && !s.disengaged)
        {
            let tier = self.state.intel[side]
                .get(&enemy.id)
                .copied()
                .unwrap_or(DetectionTier::Undetected);
            match tier {
                DetectionTier::Tier2Spotted => {
                    let visible_attack_target = if enemy.fired_recently {
                        enemy.last_fired_target.filter(|tid| {
                            self.state.ships.iter().any(|s| {
                                s.id == *tid
                                    && s.alive
                                    && !s.disengaged
                                    && (s.side == side
                                        || self.state.intel[side]
                                            .get(tid)
                                            .copied()
                                            .unwrap_or(DetectionTier::Undetected)
                                            == DetectionTier::Tier2Spotted)
                            })
                        })
                    } else {
                        None
                    };
                    let destroyed_turret_labels: Vec<String> = enemy
                        .main_turrets
                        .iter()
                        .filter(|t| t.status == TurretStatus::Destroyed)
                        .map(|t| t.label.clone())
                        .collect();
                    let mut fz = enemy.fire_zones;
                    if enemy.fire_stacks > 0 && !fz.iter().any(|&b| b) {
                        fz[FireZone::Superstructure.index()] = true;
                    }
                    let sl_active = self.can_use_illumination()
                        && enemy.has_searchlight()
                        && enemy.searchlight_on
                        && !enemy.searchlight_damaged();
                    spotted_enemies.push(SpottedEnemyView {
                        id: enemy.id,
                        ship_class: enemy.design.hull.ship_class,
                        hull_id: enemy.design.hull.id.clone(),
                        pos: enemy.pos,
                        facing: enemy.facing,
                        approx_speed_hex: enemy.speed_hex,
                        visible_fire: enemy.fire_stacks > 0 || fz.iter().any(|&b| b),
                        fire_zones: fz,
                        zone_appearances: enemy.zone_appearances(),
                        heavy_draft: (enemy.buoyancy / enemy.max_buoyancy.max(1.0)) < 0.65,
                        destroyed_turret_labels,
                        visible_attack_target,
                        illuminated: enemy.illuminated_turns > 0 && self.can_use_illumination(),
                        searchlight_on: sl_active,
                        searchlight_dir: if sl_active {
                            Some(enemy.searchlight_dir)
                        } else {
                            None
                        },
                        searchlight_range_hex: if sl_active {
                            enemy.searchlight_range_hex()
                        } else {
                            0
                        },
                    });
                }
                DetectionTier::Tier1Cue => {
                    // Seeded per-pulse hash offset so clients cannot invert exact hex or velocity.
                    let h = splitmix64(
                        self.state.cue_seed
                            ^ ((enemy.id as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15))
                            ^ ((self.state.turn as u64) << 16)
                            ^ (pulse_salt << 8)
                            ^ (side as u64),
                    );
                    let off_q = (h % 3) as i32 - 1;
                    let off_r = ((h >> 8) % 3) as i32 - 1;
                    let candidate = Hex::new(enemy.pos.q + off_q, enemy.pos.r + off_r);
                    let cue_center = if candidate.in_bounds(self.state.map_width, self.state.map_height)
                    {
                        candidate
                    } else {
                        enemy.pos
                    };
                    contact_cues.push(ContactCueView {
                        cue_center,
                        radius_hex: 2,
                    });
                }
                DetectionTier::Undetected => {}
            }
        }
        // Sort contact cues spatially so emission order does not leak enemy ship IDs.
        contact_cues.sort_by_key(|c| (c.cue_center.q, c.cue_center.r));

        let friendly_torpedoes: Vec<TorpedoSpread> = self
            .state
            .torpedoes
            .iter()
            .filter(|t| t.active && t.owner_side == side)
            .cloned()
            .map(|mut ft| {
                ft.spotted_by = [side == 0, side == 1];
                ft.tested_ships.clear();
                ft.spotted_trail[enemy_side].clear();
                ft
            })
            .collect();

        let spotted_enemy_torpedoes = self
            .state
            .torpedoes
            .iter()
            .filter(|t| t.active && t.owner_side == enemy_side && t.spotted_by[side])
            .map(|t| (t.id, t.pos, t.dir))
            .collect();

        let spotted_torpedo_details: Vec<SpottedTorpedoView> = self
            .state
            .torpedoes
            .iter()
            .filter(|t| t.active && t.owner_side == enemy_side && t.spotted_by[side])
            .map(|t| SpottedTorpedoView {
                id: t.id,
                salvo_id: t.salvo_id,
                pos: t.pos,
                dir: t.dir,
                step_parity: t.step_parity,
                mode: t.mode,
                speed_setting: t.speed_setting,
                speed_hex_per_turn: t.speed_hex_per_turn,
                armed: t.armed,
                is_aerial: t.is_aerial,
                is_oxygen: t.is_oxygen,
                count: t.count,
                trail: if t.spotted_trail[side].is_empty() {
                    t.initial_foamed_wake_slice()
                } else {
                    t.spotted_trail[side].clone()
                },
            })
            .collect();

        let friendly_flights: Vec<AirFlight> = self
            .state
            .flights
            .iter()
            .filter(|f| f.active && f.owner_side == side)
            .cloned()
            .collect();

        let friendly_air_observers: Vec<Hex> = self
            .state
            .ships
            .iter()
            .filter(|s| s.side == side && s.alive && !s.disengaged)
            .map(|s| s.pos)
            .chain(friendly_flights.iter().map(|f| f.pos))
            .collect();

        let spotted_enemy_flights: Vec<SpottedEnemyFlightView> = self
            .state
            .flights
            .iter()
            .filter(|f| f.active && f.owner_side == enemy_side)
            .filter(|f| friendly_air_observers.iter().any(|op| op.distance(f.pos) <= 6))
            .map(|f| SpottedEnemyFlightView {
                id: f.id,
                owner_side: f.owner_side,
                is_floatplane: f.is_floatplane,
                kind: f.kind,
                pos: f.pos,
                strength: f.strength,
                max_strength: f.max_strength,
            })
            .collect();

        let wm_vis = combined_weather_modifiers(self.state.weather, self.state.time_of_day).base_vis_hex;
        let smoke_vis_range = wm_vis + 4;
        let friendly_observers: Vec<Hex> = friendlies
            .iter()
            .filter(|s| s.alive && !s.disengaged)
            .map(|s| s.pos)
            .chain(
                self.state
                    .flights
                    .iter()
                    .filter(|f| f.active && f.owner_side == side && f.strength > 0)
                    .map(|f| f.pos),
            )
            .collect();
        let smoke_cells: Vec<(Hex, CoverDensity)> = self
            .state
            .mist
            .cells
            .values()
            .filter(|c| {
                c.is_permanent_mist
                    || friendly_observers
                        .iter()
                        .any(|obs| obs.distance(c.pos) <= smoke_vis_range)
            })
            .map(|c| (c.pos, c.density))
            .collect();

        let events: Vec<PulseEvent> = self
            .state
            .events
            .iter()
            .filter(|e| e.visible_to_side.is_none() || e.visible_to_side == Some(side))
            .filter_map(|e| {
                let ship_is_enemy = |sid: u32| {
                    self.state
                        .ships
                        .iter()
                        .find(|s| s.id == sid)
                        .map(|s| s.side == enemy_side)
                        .unwrap_or(false)
                };
                let ship_is_spotted_now = |sid: u32| {
                    !ship_is_enemy(sid)
                        || self.state.intel[side]
                            .get(&sid)
                            .copied()
                            .unwrap_or(DetectionTier::Undetected)
                            == DetectionTier::Tier2Spotted
                };
                let ship_spotted_at_sunk = |sid: u32| {
                    if !ship_is_enemy(sid) {
                        return true;
                    }
                    let currently_spotted = self.state.intel[side]
                        .get(&sid)
                        .copied()
                        .unwrap_or(DetectionTier::Undetected)
                        == DetectionTier::Tier2Spotted;
                    let sunk_in_sight = self
                        .state
                        .ships
                        .iter()
                        .find(|s| s.id == sid)
                        .map(|s| s.sunk_spotted_by_enemy)
                        .unwrap_or(false);
                    currently_spotted || sunk_in_sight
                };
                match &e.payload {
                    Some(LogEventPayload::GunSalvo {
                        attacker_id,
                        target_id,
                        attacker_pos: _,
                        target_pos,
                        shots,
                        hits,
                        is_secondary,
                        caliber_mm: _,
                        shell_type: _,
                        citadels,
                        bounces,
                        overpens,
                    }) if !ship_is_spotted_now(*attacker_id) => {
                        let mut sanitized = e.clone();
                        sanitized.ship_id = None;
                        sanitized.message =
                            "Incoming shell splashes from unseen bearing!".to_string();
                        sanitized.payload = Some(LogEventPayload::GunSalvo {
                            attacker_id: 0,
                            target_id: *target_id,
                            attacker_pos: None,
                            target_pos: *target_pos,
                            shots: *shots,
                            hits: *hits,
                            is_secondary: *is_secondary,
                            caliber_mm: 0,
                            shell_type: None,
                            citadels: *citadels,
                            bounces: *bounces,
                            overpens: *overpens,
                        });
                        Some(sanitized)
                    }
                    Some(LogEventPayload::TorpedoDud {
                        target_ship_id,
                        friendly_fire,
                        ..
                    }) if ship_is_enemy(*target_ship_id)
                        && (*friendly_fire || !ship_is_spotted_now(*target_ship_id)) =>
                    {
                        None
                    }
                    Some(LogEventPayload::TorpedoHit {
                        spread_id,
                        target_ship_id,
                        hits,
                        friendly_fire,
                    }) if ship_is_enemy(*target_ship_id) && !ship_is_spotted_now(*target_ship_id) =>
                    {
                        if *friendly_fire {
                            None
                        } else {
                            let mut sanitized = e.clone();
                            sanitized.target_id = None;
                            sanitized.message = format!(
                                "Torpedo from salvo #{spread_id} detonated on an unseen contact!"
                            );
                            sanitized.payload = Some(LogEventPayload::TorpedoHit {
                                spread_id: *spread_id,
                                target_ship_id: 0,
                                hits: *hits,
                                friendly_fire: false,
                            });
                            Some(sanitized)
                        }
                    }
                    Some(LogEventPayload::AirShotDownByAa {
                        flight_id,
                        target_ship_id,
                        is_floatplane,
                    }) if !ship_is_spotted_now(*target_ship_id) => {
                        let mut sanitized = e.clone();
                        sanitized.target_id = None;
                        sanitized.payload = Some(LogEventPayload::AirShotDownByAa {
                            flight_id: *flight_id,
                            target_ship_id: 0,
                            is_floatplane: *is_floatplane,
                        });
                        Some(sanitized)
                    }
                    Some(LogEventPayload::AirDamagedByAa {
                        flight_id,
                        target_ship_id,
                        is_floatplane,
                    }) if !ship_is_spotted_now(*target_ship_id) => {
                        let mut sanitized = e.clone();
                        sanitized.target_id = None;
                        sanitized.payload = Some(LogEventPayload::AirDamagedByAa {
                            flight_id: *flight_id,
                            target_ship_id: 0,
                            is_floatplane: *is_floatplane,
                        });
                        Some(sanitized)
                    }
                    Some(LogEventPayload::AirRepelledByAa {
                        flight_id,
                        target_ship_id,
                        is_floatplane,
                    }) if !ship_is_spotted_now(*target_ship_id) => {
                        let mut sanitized = e.clone();
                        sanitized.target_id = None;
                        sanitized.payload = Some(LogEventPayload::AirRepelledByAa {
                            flight_id: *flight_id,
                            target_ship_id: 0,
                            is_floatplane: *is_floatplane,
                        });
                        Some(sanitized)
                    }
                    Some(LogEventPayload::StarShell { ship_id, radius })
                        if !ship_is_spotted_now(*ship_id) =>
                    {
                        let mut sanitized = e.clone();
                        sanitized.ship_id = None;
                        sanitized.payload = Some(LogEventPayload::StarShell {
                            ship_id: 0,
                            radius: *radius,
                        });
                        Some(sanitized)
                    }
                    Some(LogEventPayload::ShipSunk {
                        ship_id,
                        ship_class: _,
                        cause,
                    }) if !ship_spotted_at_sunk(*ship_id) => {
                        let mut sanitized = e.clone();
                        sanitized.ship_id = None;
                        sanitized.target_id = None;
                        sanitized.message = format!("Distant explosion heard ({cause}).");
                        sanitized.payload = Some(LogEventPayload::ShipSunk {
                            ship_id: 0,
                            ship_class: None,
                            cause: cause.clone(),
                        });
                        Some(sanitized)
                    }
                    Some(LogEventPayload::MagazineDetonation {
                        ship_id,
                        ship_name,
                        attacker_id,
                        from_fire,
                    }) => {
                        let victim_ok = ship_spotted_at_sunk(*ship_id);
                        let masked_attacker = attacker_id.filter(|aid| ship_is_spotted_now(*aid));
                        if !victim_ok || masked_attacker != *attacker_id {
                            let mut sanitized = e.clone();
                            if !victim_ok {
                                sanitized.ship_id = None;
                                sanitized.target_id = None;
                                sanitized.message =
                                    "Unknown Contact suffered catastrophic MAGAZINE DETONATION!"
                                        .to_string();
                            }
                            sanitized.payload = Some(LogEventPayload::MagazineDetonation {
                                ship_id: if victim_ok { *ship_id } else { 0 },
                                ship_name: if victim_ok {
                                    ship_name.clone()
                                } else {
                                    String::new()
                                },
                                attacker_id: masked_attacker,
                                from_fire: *from_fire,
                            });
                            Some(sanitized)
                        } else {
                            Some(e.clone())
                        }
                    }
                    _ => Some(e.clone()),
                }
            })
            .collect();

        let (phase_label, interrupt_pending_for_me) = match &self.state.phase {
            Phase::Planning => ("Planning".into(), false),
            Phase::Resolving { pulse } => (format!("Resolving:P{pulse}"), false),
            Phase::InterruptPause {
                pulse,
                pending_sides,
            } => {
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

        let finished = match &self.state.phase {
            Phase::Finished { winner, reason } => Some((*winner, reason.clone())),
            _ => None,
        };

        let squall_cells: Vec<Hex> = self
            .state
            .mist
            .squall_cells
            .keys()
            .copied()
            .filter(|h| {
                friendly_observers
                    .iter()
                    .any(|obs| obs.distance(*h) <= smoke_vis_range)
            })
            .collect();
        let searchlight_beams: Vec<SearchlightBeamView> = if self.can_use_illumination() {
            let mut beams: Vec<SearchlightBeamView> = friendlies
                .iter()
                .filter(|s| s.alive && !s.disengaged && s.has_searchlight() && s.searchlight_on && !s.searchlight_damaged())
                .map(|s| SearchlightBeamView {
                    ship_id: s.id,
                    owner_side: s.side,
                    origin: s.pos,
                    dir: s.searchlight_dir,
                    range_hex: s.searchlight_range_hex(),
                })
                .collect();
            for e in &spotted_enemies {
                if e.searchlight_on {
                    if let Some(dir) = e.searchlight_dir {
                        beams.push(SearchlightBeamView {
                            ship_id: e.id,
                            owner_side: enemy_side,
                            origin: e.pos,
                            dir,
                            range_hex: e.searchlight_range_hex,
                        });
                    }
                }
            }
            beams
        } else {
            Vec::new()
        };
        let star_shell_zones = if self.can_use_illumination() {
            self.state
                .star_shell_zones
                .iter()
                .filter(|z| {
                    z.owner_side == side
                        || friendly_observers
                            .iter()
                            .any(|obs| obs.distance(z.center) <= smoke_vis_range + z.radius + 6)
                })
                .cloned()
                .collect()
        } else {
            Vec::new()
        };
        let cp_status = self.cp_status_for_side(side);
        let vp_breakdown = self.vp_breakdown_for_side(side, Some(side), false);
        let enemy_vp_breakdown = self.vp_breakdown_for_side(enemy_side, Some(side), false);
        PlayerView {
            side,
            turn: self.state.turn,
            turn_limit: self.state.turn_limit,
            scenario_mode: self.state.scenario_mode,
            map_id: self.state.map_id.clone(),
            time_schedule_id: self.state.time_schedule_id.clone(),
            map_width: self.state.map_width,
            map_height: self.state.map_height,
            phase_label,
            cp: self.state.sides[side].cp,
            cp_cap: cp_status.cp_cap,
            cp_regen_preview: cp_status.regen_preview,
            cp_status,
            vp: vp_breakdown.total_vp,
            enemy_vp: enemy_vp_breakdown.total_vp,
            vp_breakdown,
            enemy_vp_breakdown,
            weather: self.state.weather,
            time_of_day: self.state.time_of_day,
            wind_dir: self.state.wind_dir,
            wind_strength: self.state.wind_strength,
            objective_hex: self.state.objective_hex,
            objective_hexes: self.state.objective_hexes.clone(),
            forecast,
            forecast_trend,
            detailed_forecast,
            met_intel,
            incoming_weather_warnings,
            terrain_cells: self.state.terrain.to_cells_vec(),
            squall_cells,
            friendly_ships: friendlies,
            friendly_flights,
            spotted_enemy_flights,
            friendly_torpedoes,
            spotted_enemies,
            contact_cues,
            spotted_enemy_torpedoes,
            spotted_torpedo_details,
            smoke_cells,
            star_shell_zones,
            searchlight_beams,
            interrupt_pending_for_me,
            interrupt_post_gunnery: interrupt_pending_for_me && self.state.interrupt_post_gunnery,
            my_interrupt_triggers: if interrupt_pending_for_me {
                self.state.last_interrupt_triggers[side].clone()
            } else {
                Vec::new()
            },
            events,
            finished,
            campaign_objective_key: if side == 0 {
                self.state
                    .campaign_runtime
                    .as_ref()
                    .and_then(|rt| rt.objective_key.clone())
            } else {
                None
            },
            campaign_transmissions: if side == 0 {
                self.state
                    .campaign_runtime
                    .as_ref()
                    .map(|rt| rt.transmissions.clone())
                    .unwrap_or_default()
            } else {
                Vec::new()
            },
        }
    }

    // -----------------------------------------------------------------------
    // Internal Planning & Execution Helpers
    // -----------------------------------------------------------------------

    pub fn can_use_illumination(&self) -> bool {
        (self.state.time_of_day != TimeOfDay::Day || self.state.weather == WeatherKind::Night)
            && self.state.weather != WeatherKind::DenseFog
    }

    pub(crate) fn refresh_illumination(&mut self) {
        let illum_ok = self.can_use_illumination();
        for s in &mut self.state.ships {
            if s.searchlight_on
                && (!s.alive
                    || s.disengaged
                    || !s.has_searchlight()
                    || s.searchlight_damaged()
                    || s.fire_stacks >= 4
                    || s.dc_boost_this_turn
                    || !illum_ok)
            {
                s.searchlight_on = false;
            }
        }

        if !illum_ok {
            for s in &mut self.state.ships {
                s.illuminated_turns = 0;
            }
            return;
        }

        let active_beams: Vec<(u32, Hex, Dir12, u32)> = self
            .state
            .ships
            .iter()
            .filter(|s| {
                s.alive
                    && !s.disengaged
                    && s.has_searchlight()
                    && s.searchlight_on
                    && !s.searchlight_damaged()
            })
            .map(|s| (s.id, s.pos, s.searchlight_dir, s.searchlight_range_hex()))
            .collect();

        let zones: Vec<(Hex, u32)> = self
            .state
            .star_shell_zones
            .iter()
            .filter(|z| z.turns_left > 0)
            .map(|z| (z.center, z.radius))
            .collect();

        for s in &mut self.state.ships {
            if !s.alive || s.disengaged {
                s.illuminated_turns = 0;
                continue;
            }
            let in_zone = zones.iter().any(|(center, radius)| s.pos.distance(*center) <= *radius);
            let in_beam = active_beams.iter().any(|(caster_id, origin, dir, range)| {
                *caster_id != s.id
                    && in_searchlight_cone(
                        *origin,
                        *dir,
                        *range,
                        s.pos,
                        &self.state.terrain,
                        &self.state.mist,
                    )
            });
            s.illuminated_turns = if in_zone || in_beam { 1 } else { 0 };
        }
    }

    pub(crate) fn apply_planning_orders(&mut self) {
        self.state.scheduled_torpedoes.clear();
        self.state.turn_capital_targets.clear();
        self.state.new_spotted_this_turn[0].clear();
        self.state.new_spotted_this_turn[1].clear();
        let mut turned_ship_ids: Vec<u32> = Vec::new();
        let mut star_shell_orders: Vec<(u32, usize, Hex, bool)> = Vec::new();
        let mut searchlight_toggles: Vec<(u32, usize, bool, Option<Dir12>)> = Vec::new();

        for side in 0..2 {
            self.state.sides[side].orders_submitted = false;
            self.state.sides[side].air_spot_bonus_used_turn = false;
            self.state.sides[side].straddle_cp_used_turn = false;
            self.state.sides[side].cue_cp_used_turn = false;
            self.state.sides[side].intel_cp_earned_turn = 0;

            let orders = std::mem::take(&mut self.state.sides[side].pending_orders);
            // Reset per-turn flags (keep fired_flash_pulses / fired_recently intact across turn boundary!)
            for s in self.state.ships.iter_mut().filter(|s| s.side == side) {
                s.dc_boost_this_turn = false;
                s.concentrated_fire_this_turn = false;
                s.concentrated_fire_group_id = None;
                s.straddled_this_turn = false;
                s.turned_this_planning = false;
                s.turned_sharply_this_turn = false;
                s.emergency_used_pulse = None;
                s.emergency_telegraph_used_turn = false;
                s.pending_air_launch = None;
            }

            // Apply coordinated CP actions first (multiple non-conflicting allowed; no duplicate same-kind per ship)
            let mut used_dc_ships: BTreeSet<u32> = BTreeSet::new();
            let mut dc_stepped_ships: BTreeSet<u32> = BTreeSet::new();
            let mut used_conc_ships: BTreeSet<u32> = BTreeSet::new();
            let mut used_wall_ships: BTreeSet<u32> = BTreeSet::new();
            let mut next_conc_group_id: u32 = (side as u32 + 1) * 100 + 1;
            for act in orders.coordinated_actions {
                let cost = act.cp_cost();
                if self.state.sides[side].cp < cost {
                    continue;
                }
                match act {
                    CoordinatedAction::EmergencyDcPush { ship_id } => {
                        if used_dc_ships.contains(&ship_id)
                            || used_conc_ships.contains(&ship_id)
                            || used_wall_ships.contains(&ship_id)
                        {
                            continue;
                        }
                        let mut stepped_tel = false;
                        let applied = if let Some(s) = self.state.ships.iter_mut().find(|s| {
                            s.id == ship_id
                                && s.side == side
                                && s.alive
                                && !s.disengaged
                                && !s.is_merchant
                        }) {
                            let has_hazard = s.fire_stacks > 0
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
                            if !has_hazard {
                                false
                            } else {
                                if s.fire_stacks > 0 || s.burning_zone_count() > 0 {
                                    s.extinguish_fire_zones(1, true);
                                } else if s.flooding_severity > 0 {
                                    s.flooding_severity -= 1;
                                }
                                s.dc_boost_this_turn = true;
                                if s.telegraph > Telegraph::Half {
                                    s.telegraph = Telegraph::Half;
                                    s.sync_speed();
                                    stepped_tel = true;
                                }
                                // DC push suppresses firing via dc_boost_this_turn this turn only (no persistent cease_fire/HoldFire).
                                s.primary_target = None;
                                s.straddle_bonus = 0.0;
                                s.straddle_target = None;
                                true
                            }
                        } else {
                            false
                        };
                        if applied {
                            used_dc_ships.insert(ship_id);
                            if stepped_tel {
                                dc_stepped_ships.insert(ship_id);
                            }
                            self.spend_cp(0, side, cost, CpChangeReason::CoordinatedAction);
                            self.log_event(
                                0,
                                "coordinated_action_executed",
                                format!("Emergency DC push ordered on #{ship_id}"),
                                Some(ship_id),
                                None,
                                "emergency_dc_push",
                                Some(side),
                                Some(LogEventPayload::CoordinatedActionExecuted {
                                    side,
                                    action_kind: "emergency_dc_push".into(),
                                    ship_ids: vec![ship_id],
                                    target_ship_id: None,
                                    target_hex: None,
                                }),
                            );
                        }
                    }
                    CoordinatedAction::ConcentratedFire {
                        ship_ids,
                        target_ship_id,
                    } => {
                        // Strict PvP FoW check: target MUST be Tier2Spotted alive enemy
                        let is_spotted = self.state.intel[side]
                            .get(&target_ship_id)
                            .copied()
                            .unwrap_or(DetectionTier::Undetected)
                            == DetectionTier::Tier2Spotted;
                        let Some(target_pos) = is_spotted
                            .then(|| {
                                self.state
                                    .ships
                                    .iter()
                                    .find(|s| {
                                        s.id == target_ship_id
                                            && s.side != side
                                            && s.alive
                                            && !s.disengaged
                                    })
                                    .map(|s| s.pos)
                            })
                            .flatten()
                        else {
                            continue;
                        };
                        let mut seen = BTreeSet::new();
                        let valid: Vec<u32> = ship_ids
                            .into_iter()
                            .filter(|id| {
                                seen.insert(*id)
                                    && !used_conc_ships.contains(id)
                                    && !used_dc_ships.contains(id)
                            })
                            .filter(|id| {
                                self.state.ships.iter().any(|s| {
                                    if s.id != *id
                                        || s.side != side
                                        || !s.alive
                                        || s.disengaged
                                        || s.is_merchant
                                        || s.fire_stacks >= 4
                                    {
                                        return false;
                                    }
                                    let has_gun = s.main_turrets.is_empty()
                                        || s.main_turrets
                                            .iter()
                                            .any(|t| t.status == TurretStatus::Operational);
                                    let max_range = self
                                        .reg
                                        .gun(&s.design.main_gun_id)
                                        .map(|g| g.max_range_hex)
                                        .unwrap_or(0);
                                    has_gun && s.pos.distance(target_pos) <= max_range
                                })
                            })
                            .take(4)
                            .collect();
                        let valid_positions: Vec<Hex> = valid
                            .iter()
                            .filter_map(|id| {
                                self.state
                                    .ships
                                    .iter()
                                    .find(|s| s.id == *id)
                                    .map(|s| s.pos)
                            })
                            .collect();
                        if valid.len() >= 2
                            && are_ships_chain_connected(&valid_positions, COORD_CHAIN_MAX_DIST)
                        {
                            let group_id = next_conc_group_id;
                            next_conc_group_id += 1;
                            // Share highest existing straddle bonus against this target across participants
                            let shared_straddle = valid
                                .iter()
                                .filter_map(|id| {
                                    self.state.ships.iter().find(|s| s.id == *id).and_then(|s| {
                                        if s.straddle_target == Some(target_ship_id) {
                                            Some(s.straddle_bonus)
                                        } else {
                                            None
                                        }
                                    })
                                })
                                .fold(0.0f64, f64::max);
                            for id in &valid {
                                if let Some(s) = self.state.ships.iter_mut().find(|s| s.id == *id) {
                                    let own = if s.straddle_target == Some(target_ship_id) {
                                        s.straddle_bonus
                                    } else {
                                        0.0
                                    };
                                    s.cease_fire_active = false;
                                    s.primary_target = Some(target_ship_id);
                                    s.straddle_target = Some(target_ship_id);
                                    s.straddle_bonus = own.max(shared_straddle);
                                    s.concentrated_fire_this_turn = true;
                                    s.concentrated_fire_group_id = Some(group_id);
                                }
                                used_conc_ships.insert(*id);
                            }
                            self.spend_cp(0, side, cost, CpChangeReason::CoordinatedAction);
                            self.log_event(
                                0,
                                "coordinated_action_executed",
                                format!(
                                    "Concentrated fire ordered by {:?} on #{target_ship_id}",
                                    valid
                                ),
                                valid.first().copied(),
                                Some(target_ship_id),
                                "concentrated_fire",
                                Some(side),
                                Some(LogEventPayload::CoordinatedActionExecuted {
                                    side,
                                    action_kind: "concentrated_fire".into(),
                                    ship_ids: valid,
                                    target_ship_id: Some(target_ship_id),
                                    target_hex: None,
                                }),
                            );
                        }
                    }
                    CoordinatedAction::TorpedoWall {
                        ship_ids,
                        target_ship_id,
                        target_hex,
                        pulse,
                        speed_setting,
                    } => {
                        let resolved_target: Option<(Option<u32>, Option<Hex>)> =
                            if let Some(tid) = target_ship_id {
                                let is_spotted = self.state.intel[side]
                                    .get(&tid)
                                    .copied()
                                    .unwrap_or(DetectionTier::Undetected)
                                    == DetectionTier::Tier2Spotted;
                                if is_spotted {
                                    self.state
                                        .ships
                                        .iter()
                                        .find(|s| {
                                            s.id == tid && s.side != side && s.alive && !s.disengaged
                                        })
                                        .map(|s| (Some(tid), Some(s.pos)))
                                } else {
                                    None
                                }
                            } else if let Some(h) = target_hex {
                                if h.in_bounds(self.state.map_width, self.state.map_height) {
                                    Some((None, Some(h)))
                                } else {
                                    None
                                }
                            } else {
                                None
                            };

                        if let Some((wall_tid, wall_hex)) = resolved_target {
                            let mut seen = BTreeSet::new();
                            let valid: Vec<u32> = ship_ids
                                .into_iter()
                                .filter(|id| {
                                    seen.insert(*id)
                                        && !used_wall_ships.contains(id)
                                        && !used_dc_ships.contains(id)
                                })
                                .filter(|id| {
                                    self.state.ships.iter().any(|s| {
                                        s.id == *id
                                            && s.side == side
                                            && s.alive
                                            && !s.disengaged
                                            && !s.is_merchant
                                            && s.fire_stacks < 4
                                            && s.torpedo_salvos_left > 0
                                            && !s.design.hull.torpedo_id.is_empty()
                                            && (s.torpedo_mounts.is_empty()
                                                || s.torpedo_mounts.iter().any(|m| m.loaded))
                                    })
                                })
                                .take(4)
                                .collect();
                            let valid_positions: Vec<Hex> = valid
                                .iter()
                                .filter_map(|id| {
                                    self.state
                                        .ships
                                        .iter()
                                        .find(|s| s.id == *id)
                                        .map(|s| s.pos)
                                })
                                .collect();
                            if valid.len() >= 2
                                && are_ships_chain_connected(&valid_positions, COORD_CHAIN_MAX_DIST)
                            {
                                self.spend_cp(0, side, cost, CpChangeReason::CoordinatedAction);
                                let launch_pulse = pulse.clamp(1, 6);
                                for (idx, id) in valid.iter().enumerate() {
                                    used_wall_ships.insert(*id);
                                    let (ship_pos, ship_facing) = self
                                        .state
                                        .ships
                                        .iter()
                                        .find(|s| s.id == *id)
                                        .map(|s| (s.pos, s.facing))
                                        .unwrap();
                                    let initial_dir = wall_hex
                                        .map(|h| Dir12::from_bearing(ship_pos, h))
                                        .unwrap_or_else(|| Dir12::from_facing(ship_facing));
                                    self.state.scheduled_torpedoes.push(ScheduledTorpedo {
                                        source_ship_id: *id,
                                        dir: initial_dir,
                                        mode: TorpedoSpreadMode::Wide,
                                        speed_setting,
                                        salvo_mode: TorpedoSalvoMode::FullBroadside,
                                        mount_id: None,
                                        launch_pulse,
                                        is_wall: true,
                                        wall_target_ship_id: wall_tid,
                                        wall_target_hex: wall_hex,
                                        wall_slot_index: idx as u8,
                                    });
                                }
                                self.log_event(
                                    0,
                                    "coordinated_action_executed",
                                    format!("Torpedo wall ordered by {:?} (P{launch_pulse})", valid),
                                    valid.first().copied(),
                                    wall_tid,
                                    "torpedo_wall",
                                    Some(side),
                                    Some(LogEventPayload::CoordinatedActionExecuted {
                                        side,
                                        action_kind: "torpedo_wall".into(),
                                        ship_ids: valid,
                                        target_ship_id: wall_tid,
                                        target_hex: wall_hex,
                                    }),
                                );
                            }
                        }
                    }
                }
            }

            // Apply individual ship orders (deduplicated by ship_id, keeping last order per ship)
            let mut dedup_orders: Vec<ShipOrder> = Vec::with_capacity(orders.ship_orders.len());
            let mut order_index: BTreeMap<u32, usize> = BTreeMap::new();
            for so in orders.ship_orders {
                if let Some(&existing_idx) = order_index.get(&so.ship_id) {
                    dedup_orders[existing_idx] = so;
                } else {
                    order_index.insert(so.ship_id, dedup_orders.len());
                    dedup_orders.push(so);
                }
            }
            let mut air_to_spawn: Vec<(u32, AirMission)> = Vec::new();
            let spotted_alive_enemies: BTreeSet<u32> = self
                .state
                .ships
                .iter()
                .filter(|s| {
                    s.side != side
                        && s.alive
                        && !s.disengaged
                        && self.state.intel[side]
                            .get(&s.id)
                            .copied()
                            .unwrap_or(DetectionTier::Undetected)
                            == DetectionTier::Tier2Spotted
                })
                .map(|s| s.id)
                .collect();
            let star_shell_ranges: BTreeMap<u32, u32> = self
                .state
                .ships
                .iter()
                .filter(|s| s.side == side && s.alive && !s.disengaged && !s.is_merchant)
                .map(|s| (s.id, s.star_shell_range_hex()))
                .collect();

            for so in dedup_orders {
                if let Some(ship) = self.state.ships.iter_mut().find(|s| {
                    s.id == so.ship_id && s.side == side && s.alive && !s.disengaged
                }) {
                    if let Some(dc) = so.dc_priority {
                        ship.dc_priority = dc;
                    }
                    // 4-stack Severe Fire shuts down propulsion, steering, guns, torpedoes, aviation!
                    if is_severe_fire_shutdown(ship.fire_stacks) {
                        continue;
                    }
                    let max_delta = if ship.design.hull.ship_class == ShipClass::DD {
                        2
                    } else {
                        1
                    };
                    if let Some(tgt_tele) = so.telegraph {
                        if !dc_stepped_ships.contains(&ship.id) {
                            let clamped = if ship.dc_boost_this_turn && tgt_tele > Telegraph::Half {
                                Telegraph::Half
                            } else {
                                tgt_tele
                            };
                            ship.telegraph = ship.telegraph.step_toward(clamped, max_delta);
                            if ship.dc_boost_this_turn && ship.telegraph > Telegraph::Half {
                                ship.telegraph = Telegraph::Half;
                            }
                            ship.sync_speed();
                        }
                    }
                    if so.turn != TurnCmd::None && ship.can_turn_now() {
                        let lag = ship.design.hull.rudder_lag_pulses;
                        if lag == 0 {
                            apply_heading_turn(ship, so.turn);
                            ship.turned_this_planning = true;
                            turned_ship_ids.push(ship.id);
                        } else {
                            ship.pending_turn = Some((so.turn, lag));
                        }
                    }
                    // Convoy merchants only accept telegraph, turn, and dc_priority.
                    if ship.is_merchant {
                        continue;
                    }
                    if let Some(pref) = so.shell_pref {
                        ship.shell_pref = pref;
                    }
                    ship.last_secondary_targets.clear();
                    if ship.dc_boost_this_turn {
                        // Emergency DC Push suppresses firing via dc_boost_this_turn this turn & clears straddle without persistent flags
                        ship.primary_target = None;
                        ship.straddle_bonus = 0.0;
                        ship.straddle_target = None;
                    } else if ship.concentrated_fire_this_turn {
                        // Concentrated Fire locks main target and forbids cease-fire override
                        ship.cease_fire_active = false;
                    } else {
                        ship.cease_fire_active = so.cease_fire;
                        if so.cease_fire {
                            ship.primary_target = None;
                            ship.straddle_bonus = 0.0;
                            ship.straddle_target = None;
                            ship.concentrated_fire_this_turn = false;
                        } else if let Some(tgt) = so.primary_target {
                            if spotted_alive_enemies.contains(&tgt) {
                                if ship.primary_target != Some(tgt) {
                                    ship.straddle_bonus = 0.0;
                                    ship.straddle_target = None;
                                    ship.concentrated_fire_this_turn = false;
                                }
                                ship.primary_target = Some(tgt);
                            }
                        } else if so.clear_primary_target {
                            ship.primary_target = None;
                            ship.straddle_bonus = 0.0;
                            ship.straddle_target = None;
                            ship.concentrated_fire_this_turn = false;
                        }
                    }
                    if !ship.dc_boost_this_turn {
                        if let Some(stance) = so.secondary_stance {
                            ship.secondary_stance = stance;
                            if stance != SecondaryStance::PriorityTarget {
                                ship.secondary_priority_target = None;
                            }
                        }
                        if let Some(ptgt) = so.secondary_priority_target {
                            if spotted_alive_enemies.contains(&ptgt) {
                                ship.secondary_priority_target = Some(ptgt);
                                if so.secondary_stance != Some(SecondaryStance::HoldFire) {
                                    ship.secondary_stance = SecondaryStance::PriorityTarget;
                                }
                            }
                        } else if so.clear_secondary_priority_target {
                            ship.secondary_priority_target = None;
                            if ship.secondary_stance == SecondaryStance::PriorityTarget
                                && so.secondary_stance.is_none()
                            {
                                ship.secondary_stance = SecondaryStance::Auto;
                            }
                        }
                    }
                    if let Some(smoke_on) = so.emit_smoke {
                        if smoke_on
                            && !ship.dc_boost_this_turn
                            && !ship.smoke_active
                            && ship.smoke_charges_left > 0
                        {
                            ship.smoke_active = true;
                            ship.smoke_turns_left = 1;
                            ship.smoke_charges_left -= 1;
                            self.state.mist.add_smoke(
                                ship.pos,
                                3 + ship.design.extra_smoke_duration,
                                false,
                            );
                        } else if !smoke_on {
                            ship.smoke_active = false;
                            ship.smoke_turns_left = 0;
                        }
                    }
                    let torpedo_orders: Vec<crate::torpedo::TorpedoLaunchOrder> =
                        if ship.dc_boost_this_turn {
                            Vec::new()
                        } else if !so.launch_torpedoes.is_empty() {
                            so.launch_torpedoes
                                .iter()
                                .cloned()
                                .map(|mut o| {
                                    o.dir = Dir12::new(o.dir.0);
                                    o
                                })
                                .collect()
                        } else if let Some((dir, mode, pulse)) = so.launch_torpedo {
                            vec![crate::torpedo::TorpedoLaunchOrder {
                                dir: Dir12::from_facing(Facing::new(dir.0)),
                                mode,
                                speed_setting: TorpedoSpeedSetting::Standard,
                                salvo_mode: TorpedoSalvoMode::FullBroadside,
                                mount_id: None,
                                pulse,
                            }]
                        } else {
                            Vec::new()
                        };
                    if !torpedo_orders.is_empty() && !used_wall_ships.contains(&ship.id) {
                        let max_orders = ship.torpedo_mounts.len().max(2);
                        let loaded_count = ship.torpedo_mounts.iter().filter(|m| m.loaded).count();
                        let mut used_mount_ids: BTreeSet<u8> = self
                            .state
                            .scheduled_torpedoes
                            .iter()
                            .filter(|st| st.source_ship_id == ship.id)
                            .filter_map(|st| st.mount_id)
                            .collect();
                        let mut single_mount_count: usize = self
                            .state
                            .scheduled_torpedoes
                            .iter()
                            .filter(|st| {
                                st.source_ship_id == ship.id
                                    && st.salvo_mode == TorpedoSalvoMode::SingleMount
                            })
                            .count();
                        let mut port_full_scheduled = self.state.scheduled_torpedoes.iter().any(|st| {
                            st.source_ship_id == ship.id
                                && st.salvo_mode == TorpedoSalvoMode::FullBroadside
                                && matches!(
                                    broadside_side_for_dir12(ship.facing, st.dir, false),
                                    Some(crate::torpedo::TorpedoSide::Port)
                                )
                        });
                        let mut stbd_full_scheduled = self.state.scheduled_torpedoes.iter().any(|st| {
                            st.source_ship_id == ship.id
                                && st.salvo_mode == TorpedoSalvoMode::FullBroadside
                                && matches!(
                                    broadside_side_for_dir12(ship.facing, st.dir, false),
                                    Some(crate::torpedo::TorpedoSide::Starboard)
                                )
                        });
                        let mut accepted_orders = 0usize;
                        for tord in torpedo_orders {
                            if accepted_orders >= max_orders {
                                break;
                            }
                            let allow = match tord.salvo_mode {
                                TorpedoSalvoMode::FullBroadside => {
                                    let side_opt = broadside_side_for_dir12(ship.facing, tord.dir, false);
                                    match side_opt {
                                        Some(crate::torpedo::TorpedoSide::Port) => {
                                            if port_full_scheduled {
                                                false
                                            } else {
                                                port_full_scheduled = true;
                                                true
                                            }
                                        }
                                        Some(crate::torpedo::TorpedoSide::Starboard) => {
                                            if stbd_full_scheduled {
                                                false
                                            } else {
                                                stbd_full_scheduled = true;
                                                true
                                            }
                                        }
                                        // Allow scheduling in case ship turns before launch_pulse
                                        None => !port_full_scheduled || !stbd_full_scheduled,
                                    }
                                }
                                TorpedoSalvoMode::SingleMount => {
                                    if let Some(mid) = tord.mount_id {
                                        let is_loaded = ship
                                            .torpedo_mounts
                                            .iter()
                                            .any(|m| m.id == mid && m.loaded);
                                        if is_loaded && !used_mount_ids.contains(&mid) {
                                            used_mount_ids.insert(mid);
                                            single_mount_count += 1;
                                            true
                                        } else {
                                            false
                                        }
                                    } else if single_mount_count < loaded_count {
                                        single_mount_count += 1;
                                        true
                                    } else {
                                        false
                                    }
                                }
                            };
                            if allow {
                                accepted_orders += 1;
                                self.state.scheduled_torpedoes.push(ScheduledTorpedo {
                                    source_ship_id: ship.id,
                                    dir: tord.dir,
                                    mode: tord.mode,
                                    speed_setting: tord.speed_setting,
                                    salvo_mode: tord.salvo_mode,
                                    mount_id: tord.mount_id,
                                    launch_pulse: tord.pulse.clamp(1, 6),
                                    is_wall: false,
                                    wall_target_ship_id: None,
                                    wall_target_hex: None,
                                    wall_slot_index: 0,
                                });
                            }
                        }
                    }
                    let illum_ok = (self.state.time_of_day != TimeOfDay::Day
                        || self.state.weather == WeatherKind::Night)
                        && self.state.weather != WeatherKind::DenseFog;
                    if let Some(hex) = so.fire_star_shell {
                        let max_ss_range = star_shell_ranges.get(&ship.id).copied().unwrap_or(12);
                        let has_gun = ship
                            .main_turrets
                            .iter()
                            .any(|t| t.status == TurretStatus::Operational)
                            || ship.secondary_battery.port.operational > 0
                            || ship.secondary_battery.starboard.operational > 0;
                        let los_ok = self.state.terrain.gunnery_line(ship.pos, hex)
                            != GunneryLineResult::BlockedByHighIsland;
                        if illum_ok
                            && has_gun
                            && los_ok
                            && ship.design.hull.ship_class != ShipClass::CV
                            && ship.star_shells_left > 0
                            && !ship.dc_boost_this_turn
                            && !is_severe_fire_shutdown(ship.fire_stacks)
                            && hex.in_bounds(self.state.map_width, self.state.map_height)
                            && ship.pos.distance(hex) <= max_ss_range
                        {
                            ship.star_shells_left -= 1;
                            ship.fired_flash_pulses = ship.fired_flash_pulses.max(2);
                            star_shell_orders.push((
                                ship.id,
                                side,
                                hex,
                                ship.design.has_enhanced_illum,
                            ));
                        }
                    }
                    if let Some(sl_on) = so.searchlight_on {
                        if sl_on {
                            if illum_ok
                                && ship.has_searchlight()
                                && !ship.searchlight_damaged()
                                && !ship.dc_boost_this_turn
                                && !is_severe_fire_shutdown(ship.fire_stacks)
                            {
                                let next_dir = so
                                    .searchlight_dir
                                    .map(|d| Dir12::new(d.0))
                                    .unwrap_or(ship.searchlight_dir);
                                let changed = !ship.searchlight_on || ship.searchlight_dir != next_dir;
                                ship.searchlight_on = true;
                                ship.searchlight_dir = next_dir;
                                if changed {
                                    searchlight_toggles.push((ship.id, side, true, Some(next_dir)));
                                }
                            }
                        } else if ship.searchlight_on {
                            ship.searchlight_on = false;
                            searchlight_toggles.push((ship.id, side, false, None));
                        }
                    } else if let Some(dir) = so.searchlight_dir {
                        if ship.has_searchlight() && !ship.searchlight_damaged() {
                            let next_dir = Dir12::new(dir.0);
                            if ship.searchlight_dir != next_dir {
                                ship.searchlight_dir = next_dir;
                                if ship.searchlight_on {
                                    searchlight_toggles.push((ship.id, side, true, Some(next_dir)));
                                }
                            }
                        }
                    }
                    let missions: Vec<AirMission> = if ship.dc_boost_this_turn {
                        Vec::new()
                    } else if !so.launch_air_missions.is_empty() {
                        so.launch_air_missions.clone()
                    } else if let Some(mission) = so.launch_air {
                        vec![mission]
                    } else {
                        Vec::new()
                    };
                    if !missions.is_empty() {
                        let is_cv = ship.design.hull.ship_class == ShipClass::CV;
                        let max_launches = if is_cv {
                            1usize
                        } else {
                            ship.design
                                .catapults
                                .max(u8::from(ship.design.floatplanes > 0))
                                as usize
                        };
                        if is_cv {
                            let launch_pulse: Option<u8> = if let Some((_, rem)) = ship.pending_turn
                            {
                                let p = rem.max(1).saturating_add(1);
                                if p <= 6 { Some(p) } else { None }
                            } else {
                                Some(1)
                            };
                            if let Some(mission) = missions.into_iter().next() {
                                match launch_pulse {
                                    Some(1) => air_to_spawn.push((ship.id, mission)),
                                    Some(p) => {
                                        // Store deferred launch; re-validated right before spawning at pulse `p`
                                        ship.pending_air_launch = Some((p, mission));
                                    }
                                    None => {}
                                }
                            }
                        } else {
                            for mission in missions.into_iter().take(max_launches) {
                                air_to_spawn.push((ship.id, mission));
                            }
                        }
                    }
                }
            }

            for (sid, mission) in air_to_spawn {
                self.spawn_flight(sid, mission, 1, false);
            }
        }

        // Halve attackers' straddle bonuses targeting ships that turned immediately (DDs)
        for tid in turned_ship_ids {
            self.halve_attackers_straddle(tid);
        }

        // Resolve manual star-shell illumination zones (bidirectional, 2-turn persistent drift)
        for (sid, side, center, enhanced) in star_shell_orders {
            let radius = if enhanced { 3 } else { 2 };
            let zone_id = self.state.next_entity_id;
            self.state.next_entity_id += 1;
            self.state.star_shell_zones.push(StarShellZone {
                id: zone_id,
                owner_side: side,
                center,
                radius,
                turns_left: 2,
            });
            self.log_event(
                1,
                "star_shell",
                format!("Ship #{sid} fired star shells illuminating radius {radius}"),
                Some(sid),
                None,
                "",
                Some(side),
                Some(LogEventPayload::StarShell {
                    ship_id: sid,
                    radius,
                }),
            );
        }

        for (sid, side, on, dir) in searchlight_toggles {
            self.log_event(
                1,
                "searchlight_toggled",
                if on {
                    format!("Ship #{sid} turned searchlight ON")
                } else {
                    format!("Ship #{sid} extinguished searchlight")
                },
                Some(sid),
                None,
                "",
                Some(side),
                Some(LogEventPayload::SearchlightToggled {
                    ship_id: sid,
                    on,
                    dir,
                }),
            );
        }

        self.refresh_illumination();
    }

    pub(crate) fn apply_interrupt_orders(&mut self, pulse: u8) {
        let mut turned_ship_ids: Vec<u32> = Vec::new();
        let mut aborted_launches: Vec<(u32, usize, &'static str)> = Vec::new();
        let mut illumination_changed = false;
        let illum_ok = self.can_use_illumination();
        for side in 0..2 {
            let spotted_alive_enemies: BTreeSet<u32> = self
                .state
                .ships
                .iter()
                .filter(|s| {
                    s.side != side
                        && s.alive
                        && !s.disengaged
                        && self.state.intel[side]
                            .get(&s.id)
                            .copied()
                            .unwrap_or(DetectionTier::Undetected)
                            == DetectionTier::Tier2Spotted
                })
                .map(|s| s.id)
                .collect();
            let raw_orders = std::mem::take(&mut self.state.sides[side].pending_interrupt_orders);
            // Enforce last-order-wins per ship even when apply_interrupt_orders is called directly.
            let mut orders: Vec<EmergencyOrder> = Vec::with_capacity(raw_orders.len());
            let mut last_idx_by_ship: BTreeMap<u32, usize> = BTreeMap::new();
            for ord in raw_orders {
                if let Some(&idx) = last_idx_by_ship.get(&ord.ship_id) {
                    orders[idx] = ord;
                } else {
                    last_idx_by_ship.insert(ord.ship_id, orders.len());
                    orders.push(ord);
                }
            }
            for ord in orders {
                let cost = ord.action.cp_cost();
                if cost > 0 && self.state.sides[side].cp < cost {
                    continue;
                }
                let mut torp_spawn: Option<(u32, Dir12, TorpedoSpreadMode, TorpedoSpeedSetting)> =
                    None;
                let mut charged = false;

                if let Some(ship) = self.state.ships.iter_mut().find(|s| {
                    s.id == ord.ship_id
                        && s.side == side
                        && s.alive
                        && !s.disengaged
                        && !s.is_merchant
                }) {
                    if ship.emergency_used_pulse == Some(pulse)
                        || is_severe_fire_shutdown(ship.fire_stacks)
                        || ship.dc_boost_this_turn
                        || ship.collision_stun_pulses > 0
                    {
                        continue;
                    }
                    if ship.concentrated_fire_this_turn
                        && matches!(
                            ord.action,
                            EmergencyAction::Turn(_)
                                | EmergencyAction::ChangeTelegraph(_)
                                | EmergencyAction::ShiftFire(_)
                        )
                    {
                        continue;
                    }
                    match ord.action {
                        EmergencyAction::Turn(cmd) => {
                            // Emergency turns can override pending_turn, but CANNOT bypass min turn interval!
                            if cmd != TurnCmd::None && ship.can_emergency_turn_now() {
                                let lag = ship.design.hull.rudder_lag_pulses;
                                ship.pending_turn = None;
                                if ship.pending_air_launch.take().is_some() {
                                    aborted_launches.push((ship.id, ship.side, "emergency_turn"));
                                }
                                if lag == 0 {
                                    apply_heading_turn(ship, cmd);
                                    turned_ship_ids.push(ship.id);
                                } else {
                                    ship.pending_turn = Some((cmd, lag));
                                }
                                ship.emergency_used_pulse = Some(pulse);
                                charged = true;
                            }
                        }
                        EmergencyAction::ChangeTelegraph(tgt) => {
                            // Ch. 02 L71: Once per turn per ship, and reject no-op changes.
                            if !ship.emergency_telegraph_used_turn && tgt != ship.telegraph {
                                let next = ship.telegraph.step_toward(tgt, 1);
                                if next != ship.telegraph {
                                    ship.telegraph = next;
                                    ship.sync_speed();
                                    if ship.design.hull.ship_class == ShipClass::CV
                                        && !matches!(ship.telegraph, Telegraph::Half | Telegraph::Full)
                                        && ship.pending_air_launch.take().is_some()
                                    {
                                        aborted_launches.push((ship.id, ship.side, "cv_speed"));
                                    }
                                    ship.emergency_used_pulse = Some(pulse);
                                    ship.emergency_telegraph_used_turn = true;
                                    charged = true;
                                }
                            }
                        }
                        EmergencyAction::ShiftFire(tgt) => {
                            let valid = match tgt {
                                None => !ship.cease_fire_active || ship.primary_target.is_some(),
                                Some(tid) => {
                                    spotted_alive_enemies.contains(&tid)
                                        && (ship.primary_target != Some(tid)
                                            || ship.cease_fire_active)
                                }
                            };
                            if valid {
                                ship.primary_target = tgt;
                                ship.cease_fire_active = tgt.is_none();
                                ship.straddle_bonus = 0.0;
                                ship.straddle_target = None;
                                ship.concentrated_fire_this_turn = false;
                                ship.emergency_used_pulse = Some(pulse);
                                charged = true;
                            }
                        }
                        EmergencyAction::EmergencyTorpedo {
                            dir,
                            mode,
                            speed_setting,
                        } => {
                            let norm_dir = Dir12::new(dir.0);
                            let has_ready_mount = ship
                                .torpedo_mounts
                                .iter()
                                .any(|m| m.loaded && m.kind.can_fire_dir(ship.facing, norm_dir));
                            if has_ready_mount && !ship.design.hull.torpedo_id.is_empty() {
                                torp_spawn = Some((ship.id, norm_dir, mode, speed_setting));
                                ship.emergency_used_pulse = Some(pulse);
                                charged = true;
                            }
                        }
                        EmergencyAction::ExtinguishSearchlight => {
                            if ship.searchlight_on {
                                ship.searchlight_on = false;
                                ship.emergency_used_pulse = Some(pulse);
                                illumination_changed = true;
                                charged = true;
                            }
                        }
                        EmergencyAction::SweepSearchlight { dir } => {
                            if illum_ok
                                && ship.has_searchlight()
                                && !ship.searchlight_damaged()
                            {
                                ship.searchlight_on = true;
                                ship.searchlight_dir = Dir12::new(dir.0);
                                ship.emergency_used_pulse = Some(pulse);
                                illumination_changed = true;
                                charged = true;
                            }
                        }
                    }
                }
                if charged {
                    if cost > 0 {
                        self.spend_cp(pulse, side, cost, CpChangeReason::EmergencyOrder);
                    }
                    self.log_event(
                        pulse,
                        "emergency_order",
                        format!(
                            "Side {side} executed emergency order {:?} (cost {cost} CP)",
                            ord.action
                        ),
                        Some(ord.ship_id),
                        None,
                        "",
                        Some(side),
                        Some(LogEventPayload::EmergencyOrder {
                            side,
                            ship_id: ord.ship_id,
                            action: ord.action,
                            cp_cost: cost,
                        }),
                    );
                }
                if let Some((sid, dir, mode, speed_setting)) = torp_spawn {
                    self.spawn_torpedo_spread(
                        sid,
                        dir,
                        mode,
                        speed_setting,
                        TorpedoSalvoMode::SingleMount,
                        None,
                        pulse,
                        false,
                        true,
                    );
                }
            }
        }
        for (sid, side, reason) in aborted_launches {
            self.log_event(
                pulse,
                "flight_launch_aborted",
                format!("Carrier #{sid} deferred air launch aborted ({reason})"),
                Some(sid),
                None,
                reason,
                Some(side),
                Some(LogEventPayload::FlightLaunchAborted {
                    ship_id: sid,
                    reason: reason.to_string(),
                }),
            );
        }
        for tid in turned_ship_ids {
            self.halve_attackers_straddle(tid);
        }
        if illumination_changed {
            self.refresh_illumination();
            self.refresh_spotting(pulse, false, false);
        }
    }

    pub(crate) fn run_pulse_pre_interrupt(&mut self, pulse: u8) {
        self.state.last_interrupt_triggers[0].clear();
        self.state.last_interrupt_triggers[1].clear();

        // 1. Advance rudder lag timers, complete queued turns & jammed rudder circling
        let mut turned_ship_ids: Vec<u32> = Vec::new();
        let mut stunned_aborted_launches: Vec<(u32, usize, &'static str)> = Vec::new();
        for ship in &mut self.state.ships {
            if !ship.alive || ship.disengaged {
                continue;
            }
            if ship.collision_stun_pulses > 0 {
                ship.collision_stun_pulses -= 1;
            }
            if ship.turned_this_planning && pulse == 1 {
                ship.turned_this_planning = false;
            } else {
                ship.pulses_since_turn = ship.pulses_since_turn.saturating_add(1);
                if ship.turning_cooldown_pulses > 0 {
                    ship.turning_cooldown_pulses -= 1;
                }
            }
            // Freeze pending_turn countdown while collision_stun_pulses remains active.
            if ship.collision_stun_pulses == 0 {
                if let Some((cmd, rem)) = ship.pending_turn {
                    if rem <= 1 {
                        if !is_severe_fire_shutdown(ship.fire_stacks)
                            && ship.rudder_jam_turns == 0
                            && ship.speed_hex > 0
                        {
                            apply_heading_turn(ship, cmd);
                            turned_ship_ids.push(ship.id);
                        }
                        ship.pending_turn = None;
                    } else {
                        ship.pending_turn = Some((cmd, rem - 1));
                    }
                }
            } else if ship.pending_air_launch.take().is_some() {
                stunned_aborted_launches.push((ship.id, ship.side, "cv_speed"));
            }
            if ship.rudder_jam_turns > 0 && ship.pending_air_launch.take().is_some() {
                stunned_aborted_launches.push((ship.id, ship.side, "cv_turning"));
            }
            // Ch. 05 L76: Rudder jammed forces ship to circle while underway unless Auxiliary Steering Gear holds Slow straight course
            if ship.rudder_jam_turns > 0
                && !ship.design.has_aux_steering
                && pulse == 3
                && ship.speed_hex > 0
                && ship.collision_stun_pulses == 0
                && !is_severe_fire_shutdown(ship.fire_stacks)
            {
                let jam_dir = if ship.rudder_jam_dir == TurnCmd::None {
                    TurnCmd::Right
                } else {
                    ship.rudder_jam_dir
                };
                apply_heading_turn(ship, jam_dir);
                turned_ship_ids.push(ship.id);
            }
        }
        for tid in turned_ship_ids {
            self.halve_attackers_straddle(tid);
        }
        for (sid, side, reason) in stunned_aborted_launches {
            self.log_event(
                pulse,
                "flight_launch_aborted",
                format!("Carrier #{sid} deferred air launch aborted ({reason})"),
                Some(sid),
                None,
                reason,
                Some(side),
                Some(LogEventPayload::FlightLaunchAborted {
                    ship_id: sid,
                    reason: reason.to_string(),
                }),
            );
        }

        // 1b. Deferred CV air launches scheduled for the pulse after completing a turn
        let mut deferred_launches: Vec<(u32, AirMission)> = Vec::new();
        for ship in &mut self.state.ships {
            if let Some((scheduled_pulse, _)) = ship.pending_air_launch {
                if scheduled_pulse == pulse {
                    if let Some((_, mission)) = ship.pending_air_launch.take() {
                        deferred_launches.push((ship.id, mission));
                    }
                }
            }
        }
        for (sid, mission) in deferred_launches {
            self.spawn_flight(sid, mission, pulse, true);
        }

        // 2. Movement & full same-pulse collision checks (moving, stationary, head-on, 3+ pileups)
        self.move_ships_on_pulse(pulse);

        // 2b. Two-way torpedo collision: ships stepping onto armed torpedo hexes trigger resolution
        self.check_torpedo_collisions(pulse);

        // 3. Execute scheduled planning-phase torpedo launches for this exact sub-pulse
        let due_torps: Vec<ScheduledTorpedo> = self
            .state
            .scheduled_torpedoes
            .iter()
            .filter(|st| st.launch_pulse == pulse)
            .cloned()
            .collect();
        self.state
            .scheduled_torpedoes
            .retain(|st| st.launch_pulse != pulse);

        let mut wall_ready: Vec<(ScheduledTorpedo, usize, Dir12)> = Vec::new();
        let mut wall_group_counts: BTreeMap<(usize, Option<u32>, Option<Hex>), usize> =
            BTreeMap::new();
        let mut single_torps: Vec<ScheduledTorpedo> = Vec::new();

        for st in due_torps {
            if st.is_wall {
                let ship_info = self
                    .state
                    .ships
                    .iter()
                    .find(|s| s.id == st.source_ship_id && s.alive && !s.disengaged)
                    .map(|s| {
                        (
                            s.side,
                            s.pos,
                            s.facing,
                            s.collision_stun_pulses,
                            s.design.hull.torpedo_id.clone(),
                            s.design.has_heavy_torpedo_upgrade,
                            s.torpedo_mounts
                                .iter()
                                .filter(|m| m.loaded)
                                .map(|m| m.kind)
                                .collect::<Vec<_>>(),
                        )
                    });
                let Some((ship_side, ship_pos, ship_facing, stun, torp_id, heavy, loaded_kinds)) =
                    ship_info
                else {
                    continue;
                };
                if stun > 0 {
                    self.log_event(
                        pulse,
                        "torpedo_wall_ship_canceled",
                        format!(
                            "Ship #{} Torpedo Wall canceled (collision stun at P{pulse})",
                            st.source_ship_id
                        ),
                        Some(st.source_ship_id),
                        None,
                        "stunned",
                        Some(ship_side),
                        Some(LogEventPayload::TorpedoWallShipCanceled {
                            ship_id: st.source_ship_id,
                        }),
                    );
                    continue;
                }
                if loaded_kinds.is_empty() {
                    self.log_event(
                        pulse,
                        "torpedo_wall_ship_canceled",
                        format!(
                            "Ship #{} Torpedo Wall canceled (no loaded mounts)",
                            st.source_ship_id
                        ),
                        Some(st.source_ship_id),
                        None,
                        "no_mounts",
                        Some(ship_side),
                        Some(LogEventPayload::TorpedoWallShipCanceled {
                            ship_id: st.source_ship_id,
                        }),
                    );
                    continue;
                }
                let slot = st.wall_slot_index;
                let aim_hex = if let Some(tid) = st.wall_target_ship_id {
                    let is_spotted = self.state.intel[ship_side]
                        .get(&tid)
                        .copied()
                        .unwrap_or(DetectionTier::Undetected)
                        == DetectionTier::Tier2Spotted;
                    let tgt = is_spotted
                        .then(|| {
                            self.state
                                .ships
                                .iter()
                                .find(|s| s.id == tid && s.alive && !s.disengaged)
                                .map(|s| (s.pos, s.facing, s.speed_hex))
                        })
                        .flatten();
                    if let Some((tp, tfacing, tspeed)) = tgt {
                        let dist = ship_pos.distance(tp);
                        let torp_spd = self
                            .reg
                            .torpedo(&torp_id)
                            .map(|tdef| {
                                let base_range = tdef.range_hex + u32::from(heavy);
                                st.speed_setting
                                    .apply(tdef.speed_hex_per_turn, base_range)
                                    .0
                            })
                            .unwrap_or(4);
                        let travel_turns = (dist as f64 / (torp_spd as f64).max(1.0)).clamp(0.0, 2.0);
                        let lead_steps = (tspeed as f64 * travel_turns).round() as i32;
                        let stagger = match slot {
                            0 => lead_steps,
                            1 => (lead_steps - 1).max(0),
                            2 => lead_steps + 1,
                            _ => (lead_steps - 2).max(0),
                        };
                        let mut h = tp;
                        for _ in 0..stagger {
                            let next = h.step(tfacing);
                            if next.in_bounds(self.state.map_width, self.state.map_height) {
                                h = next;
                            }
                        }
                        h
                    } else if let Some(fallback) = st.wall_target_hex {
                        fallback
                    } else {
                        continue;
                    }
                } else if let Some(base_hex) = st.wall_target_hex {
                    // Area blind-fire mode: lateral stagger perpendicular to bearing [0, -1, +1, -2]
                    let axis = Dir12::from_bearing(ship_pos, base_hex);
                    let lat_dir = match slot {
                        1 => axis.rotate(9),
                        2 => axis.rotate(3),
                        3 => axis.rotate(9),
                        _ => axis,
                    };
                    let steps = match slot {
                        0 => 0,
                        1 | 2 => 1,
                        _ => 2,
                    };
                    let mut h = base_hex;
                    for _ in 0..steps {
                        let next = h.step(Facing::new(lat_dir.index() / 2));
                        if next.in_bounds(self.state.map_width, self.state.map_height) {
                            h = next;
                        }
                    }
                    h
                } else {
                    continue;
                };
                let dir = Dir12::from_bearing(ship_pos, aim_hex);
                let in_arc = loaded_kinds
                    .iter()
                    .any(|kind| kind.can_fire_dir(ship_facing, dir));
                if !in_arc {
                    // Safe cancel: keep torpedoes, never snap into empty ocean!
                    self.log_event(
                        pulse,
                        "torpedo_wall_ship_canceled",
                        format!(
                            "Ship #{} Torpedo Wall canceled (out of arc at P{pulse})",
                            st.source_ship_id
                        ),
                        Some(st.source_ship_id),
                        None,
                        "out_of_arc",
                        Some(ship_side),
                        Some(LogEventPayload::TorpedoWallShipCanceled {
                            ship_id: st.source_ship_id,
                        }),
                    );
                    continue;
                }
                *wall_group_counts
                    .entry((ship_side, st.wall_target_ship_id, st.wall_target_hex))
                    .or_insert(0) += 1;
                wall_ready.push((st, ship_side, dir));
            } else {
                single_torps.push(st);
            }
        }

        for (st, ship_side, dir) in wall_ready {
            let group_count = wall_group_counts
                .get(&(ship_side, st.wall_target_ship_id, st.wall_target_hex))
                .copied()
                .unwrap_or(0);
            let is_wall = group_count >= 2;
            self.spawn_torpedo_spread(
                st.source_ship_id,
                dir,
                st.mode,
                st.speed_setting,
                st.salvo_mode,
                st.mount_id,
                pulse,
                is_wall,
                true,
            );
        }

        for st in single_torps {
            let stunned = self
                .state
                .ships
                .iter()
                .find(|s| s.id == st.source_ship_id)
                .map_or(false, |s| s.collision_stun_pulses > 0);
            if stunned {
                continue;
            }
            self.spawn_torpedo_spread(
                st.source_ship_id,
                st.dir,
                st.mode,
                st.speed_setting,
                st.salvo_mode,
                st.mount_id,
                pulse,
                false,
                true,
            );
        }

        // 4. Move torpedoes & check hits
        self.move_torpedoes_on_pulse(pulse);

        // 5. Move biplane flights & resolve fighter intercept / aerial torpedo drops
        self.move_flights_on_pulse(pulse);

        // 6. Refresh illumination & spotting, queue interrupt triggers + award bonus CP (tick muzzle flash timer)
        self.refresh_illumination();
        self.refresh_spotting(pulse, true, true);
    }

    fn finish_pulse_gunnery(&mut self, pulse: u8) {
        self.state.last_interrupt_triggers[0].clear();
        self.state.last_interrupt_triggers[1].clear();

        // Tick cross-broadside turret traverse and resolve multi-pulse main & secondary batteries every pulse (P1..P6)
        self.tick_turret_traverse();
        self.resolve_gunnery(pulse);

        // Immediately refresh spotting so gunfire muzzle flashes reveal shooters right away (no flash tick).
        self.refresh_spotting(pulse, true, false);

        self.evaluate_campaign_scripts(false, pulse);
        if matches!(self.state.phase, Phase::Finished { .. }) {
            return;
        }

        // Filter out dead or disengaged victims so sunk ships do not trigger post-gunnery interrupts.
        let alive_ships: BTreeSet<u32> = self
            .state
            .ships
            .iter()
            .filter(|s| s.alive && !s.disengaged)
            .map(|s| s.id)
            .collect();
        for side in 0..2 {
            self.state.last_interrupt_triggers[side].retain(|tr| match tr {
                InterruptTrigger::CriticalModuleHit { ship_id, .. }
                | InterruptTrigger::AmbushedByUnseen {
                    victim_ship_id: ship_id,
                }
                | InterruptTrigger::FireDangerWarning { ship_id, .. } => {
                    alive_ships.contains(ship_id)
                }
                _ => true,
            });
        }

        // Check gunnery-generated interrupt triggers (AmbushedByUnseen, CriticalModuleHit, FireDangerWarning, NewEnemySpotted)
        let t0 = !self.state.last_interrupt_triggers[0].is_empty();
        let t1 = !self.state.last_interrupt_triggers[1].is_empty();
        if t0 || t1 {
            self.state.stats.interrupts_triggered += 1;
            self.state.interrupt_post_gunnery = true;
            self.state.phase = Phase::InterruptPause {
                pulse,
                pending_sides: [t0, t1],
            };
            return;
        }

        self.advance_after_pulse(pulse);
    }

    fn advance_after_pulse(&mut self, pulse: u8) {
        if pulse >= 6 {
            self.state.phase = Phase::EndOfTurn;
        } else {
            self.state.phase = Phase::Resolving { pulse: pulse + 1 };
        }
    }

    pub(crate) fn move_ships_on_pulse(&mut self, pulse: u8) {
        // Build proposed moves (only mission escapes may exit the map edge; other borders force Stop braking).
        let mut proposed: BTreeMap<u32, Hex> = BTreeMap::new();
        let mut border_stopped: Vec<u32> = Vec::new();

        for ship in &self.state.ships {
            if !ship.alive
                || ship.disengaged
                || ship.speed_hex == 0
                || ship.collision_stun_pulses > 0
            {
                continue;
            }
            if movement_pulses(ship.speed_hex).contains(&pulse) {
                let next = ship.pos.step(ship.facing);
                if next.in_bounds(self.state.map_width, self.state.map_height) {
                    proposed.insert(ship.id, next);
                } else {
                    let is_east_exit = next.q >= self.state.map_width;
                    let is_mission_escape = is_east_exit
                        && ship.side == 0
                        && ((self.state.scenario_mode == ScenarioMode::Convoy && ship.is_merchant)
                            || (self.state.scenario_mode == ScenarioMode::Breakthrough
                                && !ship.is_merchant));
                    if is_mission_escape {
                        proposed.insert(ship.id, next);
                    } else {
                        border_stopped.push(ship.id);
                    }
                }
            }
        }

        let mut aborted_launches: Vec<(u32, usize)> = Vec::new();
        for sid in border_stopped {
            if let Some(ship) = self.state.ships.iter_mut().find(|s| s.id == sid && s.alive) {
                ship.telegraph = Telegraph::Stop;
                ship.sync_speed();
                if ship.pending_air_launch.take().is_some() {
                    aborted_launches.push((ship.id, ship.side));
                }
            }
        }

        // Complete collision detection:
        // (1) Same-destination pileups (2+ moving ships)
        // (2) Head-on hex swaps (A: H1->H2, B: H2->H1)
        // (3) Moving into an occupied hex whose occupant is stationary or blocked (iterated to fixed point)
        let current_pos: BTreeMap<u32, Hex> = self
            .state
            .ships
            .iter()
            .filter(|s| s.alive && !s.disengaged)
            .map(|s| (s.id, s.pos))
            .collect();

        let mut blocked: BTreeSet<u32> = BTreeSet::new();
        let mut collided_pairs: BTreeSet<(u32, u32)> = BTreeSet::new();
        let record_pair = |pairs: &mut BTreeSet<(u32, u32)>, a: u32, b: u32| {
            if a != b {
                pairs.insert(if a < b { (a, b) } else { (b, a) });
            }
        };

        // (1) Multiple moving ships targeting the exact same in-bounds hex
        let mut dest_counts: BTreeMap<Hex, Vec<u32>> = BTreeMap::new();
        for (&sid, &h) in &proposed {
            if h.in_bounds(self.state.map_width, self.state.map_height) {
                dest_counts.entry(h).or_default().push(sid);
            }
        }
        for ids in dest_counts.values() {
            if ids.len() >= 2 {
                for &id in ids {
                    blocked.insert(id);
                }
                for i in 0..ids.len() {
                    for j in (i + 1)..ids.len() {
                        record_pair(&mut collided_pairs, ids[i], ids[j]);
                    }
                }
            }
        }

        // (2) Head-on hex swaps
        let prop_vec: Vec<(u32, Hex)> = proposed.iter().map(|(&k, &v)| (k, v)).collect();
        for i in 0..prop_vec.len() {
            let (id_a, dest_a) = prop_vec[i];
            let Some(&pos_a) = current_pos.get(&id_a) else {
                continue;
            };
            for &(id_b, dest_b) in &prop_vec[(i + 1)..] {
                if let Some(&pos_b) = current_pos.get(&id_b) {
                    if dest_a == pos_b && dest_b == pos_a {
                        blocked.insert(id_a);
                        blocked.insert(id_b);
                        record_pair(&mut collided_pairs, id_a, id_b);
                    }
                }
            }
        }

        // (3) Fixed-point propagation: moving into a hex occupied by a non-moving or blocked ship
        loop {
            let mut changed = false;
            let mut static_occ: BTreeMap<Hex, u32> = BTreeMap::new();
            for (&sid, &pos) in &current_pos {
                if !proposed.contains_key(&sid) || blocked.contains(&sid) {
                    static_occ.insert(pos, sid);
                }
            }
            for (&sid, &dest) in &proposed {
                if blocked.contains(&sid)
                    || !dest.in_bounds(self.state.map_width, self.state.map_height)
                {
                    continue;
                }
                if let Some(&occ_id) = static_occ.get(&dest) {
                    if occ_id != sid {
                        blocked.insert(sid);
                        record_pair(&mut collided_pairs, sid, occ_id);
                        changed = true;
                    }
                }
            }
            if !changed {
                break;
            }
        }

        for (a, b) in collided_pairs {
            self.apply_collision(pulse, a, b);
        }

        // Apply unblocked movements, terrain groundings, and mission edge exits
        let mut exit_logs: Vec<(u32, usize, String, &'static str)> = Vec::new();
        let mut grounding_logs: Vec<(u32, usize, TerrainKind, f64)> = Vec::new();
        let mut grounding_sunk: Vec<(u32, usize, ShipClass, String)> = Vec::new();
        for (&sid, &dest) in &proposed {
            if blocked.contains(&sid) {
                continue;
            }
            let mut escaped_breakthrough_tonnage = 0u64;
            let mut escaped_merchant = false;
            if let Some(ship) = self.state.ships.iter_mut().find(|s| s.id == sid && s.alive) {
                if !dest.in_bounds(self.state.map_width, self.state.map_height) {
                    ship.disengaged = true;
                    self.state.stats.ships_disengaged[ship.side] += 1;
                    if dest.q >= self.state.map_width && ship.side == 0 {
                        if self.state.scenario_mode == ScenarioMode::Convoy && ship.is_merchant {
                            escaped_merchant = true;
                        } else if self.state.scenario_mode == ScenarioMode::Breakthrough
                            && !ship.is_merchant
                        {
                            escaped_breakthrough_tonnage = ship.design.hull.tonnage as u64;
                        }
                    }
                    let kind = if escaped_merchant {
                        "convoy_escaped"
                    } else if escaped_breakthrough_tonnage > 0 {
                        "breakthrough_escaped"
                    } else {
                        "disengaged"
                    };
                    exit_logs.push((sid, ship.side, ship.design.name.clone(), kind));
                    continue;
                }
                let terrain_kind = self.state.terrain.kind_at(dest);
                if terrain_kind.is_island() {
                    // Hard grounding: stop in previous deep-water hex, bow crush damage + flooding
                    let dmg = (ship.max_structure * (0.09 + 0.04 * ship.speed_hex.max(1) as f64))
                        .clamp(12.0, 260.0);
                    ship.apply_zone_hit_damage(HullZone::Bow, dmg);
                    if ship.zone_hp[HullZone::Bow.index()] < 50.0 {
                        ship.bow_trim_penalty = true;
                    }
                    ship.structure = ship.structure.max(0.0);
                    ship.record_buoyancy_damage(dmg * 0.65, 0.30);
                    ship.buoyancy = ship.buoyancy.max(0.0);
                    ship.flooding_severity = (ship.flooding_severity + 1).min(4);
                    ship.telegraph = Telegraph::Stop;
                    ship.sync_speed();
                    ship.turning_cooldown_pulses = ship.turning_cooldown_pulses.max(2);
                    ship.pulses_since_turn = 0;
                    if ship.pending_air_launch.take().is_some() {
                        aborted_launches.push((ship.id, ship.side));
                    }
                    grounding_logs.push((sid, ship.side, terrain_kind, dmg));
                    if ship.structure <= 0.0 || ship.buoyancy <= 0.0 {
                        ship.alive = false;
                        self.state.stats.ships_sunk[ship.side] += 1;
                        if ship.is_merchant {
                            self.state.convoy_sunk_count += 1;
                        }
                        grounding_sunk.push((
                            ship.id,
                            ship.side,
                            ship.design.hull.ship_class,
                            ship.design.name.clone(),
                        ));
                    }
                    continue;
                }
                if terrain_kind.is_shoal() && is_shoal_restricted(ship.design.hull.ship_class) {
                    // Capital/CA/CV/Merchant halted before shoal: hull scrape, flooding risk, stopped in previous hex
                    // Preserve pulses_since_turn so ship can turn promptly to back out.
                    let dmg = (ship.max_structure * (0.045 + 0.02 * ship.speed_hex.max(1) as f64))
                        .clamp(6.0, 130.0);
                    ship.apply_zone_hit_damage(HullZone::MidshipsCitadel, dmg);
                    ship.structure = ship.structure.max(0.0);
                    ship.record_buoyancy_damage(dmg * 0.55, 0.25);
                    ship.buoyancy = ship.buoyancy.max(0.0);
                    if self.rng.chance(0.45) {
                        ship.flooding_severity = (ship.flooding_severity + 1).min(4);
                    }
                    ship.telegraph = Telegraph::Stop;
                    ship.sync_speed();
                    ship.turning_cooldown_pulses = ship.turning_cooldown_pulses.max(1);
                    if ship.pending_air_launch.take().is_some() {
                        aborted_launches.push((ship.id, ship.side));
                    }
                    grounding_logs.push((sid, ship.side, terrain_kind, dmg));
                    if ship.structure <= 0.0 || ship.buoyancy <= 0.0 {
                        ship.alive = false;
                        self.state.stats.ships_sunk[ship.side] += 1;
                        if ship.is_merchant {
                            self.state.convoy_sunk_count += 1;
                        }
                        grounding_sunk.push((
                            ship.id,
                            ship.side,
                            ship.design.hull.ship_class,
                            ship.design.name.clone(),
                        ));
                    }
                    continue;
                }
                if ship.smoke_active {
                    // Lay smoke ONLY on departure hex so the smoking ship clears into open water ahead of the wall.
                    let dur = 3 + ship.design.extra_smoke_duration;
                    self.state.mist.add_smoke(ship.pos, dur, false);
                }
                ship.pos = dest;
                ship.last_positions.push(dest);
                if ship.last_positions.len() > 8 {
                    ship.last_positions.remove(0);
                }
            }
            if escaped_merchant {
                self.state.convoy_escaped_count += 1;
                self.state.sides[0].convoy_vp += 120;
                self.sync_true_vp();
            }
            if escaped_breakthrough_tonnage > 0 {
                self.state.breakthrough_escaped_tonnage += escaped_breakthrough_tonnage;
                if !self.state.breakthrough_bonus_awarded
                    && self.state.breakthrough_initial_tonnage > 0
                    && self.state.breakthrough_escaped_tonnage * 2
                        >= self.state.breakthrough_initial_tonnage
                {
                    self.state.breakthrough_bonus_awarded = true;
                    self.state.sides[0].breakthrough_vp += 350;
                    self.sync_true_vp();
                }
            }
        }

        for (sid, side) in aborted_launches {
            self.log_event(
                pulse,
                "flight_launch_aborted",
                format!("Carrier #{sid} deferred air launch aborted (cv_speed)"),
                Some(sid),
                None,
                "cv_speed",
                Some(side),
                Some(LogEventPayload::FlightLaunchAborted {
                    ship_id: sid,
                    reason: "cv_speed".into(),
                }),
            );
        }

        for (sid, side, tk, dmg) in grounding_logs {
            self.log_event(
                pulse,
                "grounding",
                format!("Ship #{sid} grounded on {:?} (-{dmg:.0})", tk),
                Some(sid),
                None,
                "",
                Some(side),
                Some(LogEventPayload::Grounding {
                    ship_id: sid,
                    terrain: tk,
                    damage: dmg.round() as u32,
                }),
            );
        }
        for (sid, s_side, s_cls, s_name) in grounding_sunk {
            self.emit_ship_sunk(pulse, sid, s_side, s_cls, &s_name, "grounding");
        }

        for (sid, side, name, kind) in exit_logs {
            let msg = match kind {
                "convoy_escaped" => format!("{name} safely reached the convoy evacuation edge (+120 VP)"),
                "breakthrough_escaped" => format!("{name} broke through the blockade edge"),
                _ => format!("{name} safely disengaged under cover"),
            };
            let vis = if kind == "disengaged" {
                Some(side)
            } else {
                None
            };
            let payload = match kind {
                "convoy_escaped" => LogEventPayload::ConvoyEscaped {
                    ship_id: sid,
                    ship_name: name,
                    vp: 120,
                },
                "breakthrough_escaped" => LogEventPayload::BreakthroughEscaped {
                    ship_id: sid,
                    ship_name: name,
                },
                _ => LogEventPayload::Disengaged {
                    ship_id: sid,
                    ship_name: name,
                },
            };
            self.log_event(pulse, kind, msg, Some(sid), None, "", vis, Some(payload));
        }
    }

    pub(crate) fn apply_collision(&mut self, pulse: u8, id_a: u32, id_b: u32) {
        self.state.stats.collisions += 1;
        let info = {
            let a = self.state.ships.iter().find(|s| s.id == id_a);
            let b = self.state.ships.iter().find(|s| s.id == id_b);
            match (a, b) {
                (Some(sa), Some(sb)) => Some((
                    sa.side,
                    sb.side,
                    sa.design.hull.tonnage as f64,
                    sb.design.hull.tonnage as f64,
                    sa.speed_hex as f64,
                    sb.speed_hex as f64,
                    sa.facing,
                    sb.facing,
                )),
                _ => None,
            }
        };
        let Some((side_a, side_b, ton_a, ton_b, spd_a, spd_b, fac_a, fac_b)) = info else {
            return;
        };

        // Relative speed factor from speeds & angle between headings (Ch. 04 L66)
        let angle_deg = fac_a.angle_diff_deg(fac_b);
        let rel_speed = match angle_deg {
            180 => (spd_a + spd_b).max(1.0),
            120 => (spd_a + spd_b) * 0.75,
            60 => (spd_a + spd_b) * 0.5,
            _ => (spd_a - spd_b).abs().max(0.5),
        }
        .clamp(0.5, 4.0);
        let min_t = ton_a.min(ton_b);
        let base_dmg = (min_t * rel_speed / 1000.0) * 18.0;

        let mut sunk_ships: Vec<(u32, usize, ShipClass, String)> = Vec::new();
        let mut aborted_launches: Vec<(u32, usize)> = Vec::new();
        for (sid, own_t, other_t) in [(id_a, ton_a, ton_b), (id_b, ton_b, ton_a)] {
            let ratio_mult = (other_t / own_t).powf(0.65).clamp(0.4, 4.0);
            let dmg = base_dmg * ratio_mult;
            let mut sunk_merchant = false;
            if let Some(s) = self.state.ships.iter_mut().find(|s| s.id == sid && s.alive) {
                let zone = sample_hit_zone(&mut self.rng, 1, 0.0, ShellType::AP, true);
                s.apply_zone_hit_damage(zone, dmg);
                s.structure = s.structure.max(0.0);
                s.record_buoyancy_damage(dmg * 0.7, 0.30);
                s.buoyancy = s.buoyancy.max(0.0);
                s.telegraph = Telegraph::Slow;
                s.sync_speed();
                // Post-collision loss of control: blocks movement, steering, and firing on the next pulse.
                s.turning_cooldown_pulses = s.turning_cooldown_pulses.max(2);
                s.collision_stun_pulses = s.collision_stun_pulses.max(2);
                s.pulses_since_turn = 0;
                if s.pending_air_launch.take().is_some() {
                    aborted_launches.push((s.id, s.side));
                }
                if self.rng.chance(0.25) {
                    s.rudder_damaged_turns = s.rudder_damaged_turns.max(2);
                    s.flooding_severity = (s.flooding_severity + 1).min(4);
                    if zone == HullZone::Bow && s.zone_hp[HullZone::Bow.index()] < 50.0 {
                        s.bow_trim_penalty = true;
                    }
                }
                if s.structure <= 0.0 || s.buoyancy <= 0.0 {
                    s.alive = false;
                    self.state.stats.ships_sunk[s.side] += 1;
                    sunk_merchant = s.is_merchant;
                    sunk_ships.push((
                        s.id,
                        s.side,
                        s.design.hull.ship_class,
                        s.design.name.clone(),
                    ));
                }
            }
            if sunk_merchant {
                self.state.convoy_sunk_count += 1;
            }
        }
        for (sid, side) in aborted_launches {
            self.log_event(
                pulse,
                "flight_launch_aborted",
                format!("Carrier #{sid} deferred air launch aborted (cv_speed)"),
                Some(sid),
                None,
                "cv_speed",
                Some(side),
                Some(LogEventPayload::FlightLaunchAborted {
                    ship_id: sid,
                    reason: "cv_speed".into(),
                }),
            );
        }

        let vis = if side_a == side_b { Some(side_a) } else { None };
        self.log_event(
            pulse,
            "collision",
            format!("Collision between ship #{id_a} and ship #{id_b}"),
            Some(id_a),
            Some(id_b),
            "",
            vis,
            Some(LogEventPayload::Collision {
                ship_a_id: id_a,
                ship_b_id: id_b,
            }),
        );
        for (sid, s_side, s_cls, s_name) in sunk_ships {
            self.emit_ship_sunk(pulse, sid, s_side, s_cls, &s_name, "collision");
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn spawn_torpedo_spread(
        &mut self,
        source_ship_id: u32,
        dir: Dir12,
        mode: TorpedoSpreadMode,
        speed_setting: TorpedoSpeedSetting,
        salvo_mode: TorpedoSalvoMode,
        mount_id: Option<u8>,
        pulse: u8,
        is_wall: bool,
        enforce_broadside_arc: bool,
    ) {
        let info = self
            .state
            .ships
            .iter()
            .find(|s| s.id == source_ship_id && s.alive && !s.disengaged)
            .map(|s| {
                (
                    s.side,
                    s.pos,
                    s.facing,
                    s.fire_stacks,
                    s.design.hull.torpedo_id.clone(),
                    s.design.has_heavy_torpedo_upgrade,
                    s.torpedo_mounts.clone(),
                )
            });
        let Some((side, pos, facing, fires, tid, heavy_torp, mounts)) = info else {
            return;
        };
        if tid.is_empty() || is_severe_fire_shutdown(fires) {
            return;
        }
        let Ok(tdef) = self.reg.torpedo(&tid).cloned() else {
            return;
        };

        // Select ready mounts able to bear on `dir`: prefer fixed wing mounts matching side first,
        // then rotatable centerline mounts (so wing arcs aren't wasted before centerline reserves).
        let mut eligible: Vec<usize> = mounts
            .iter()
            .enumerate()
            .filter(|(_, m)| {
                m.loaded
                    && (!enforce_broadside_arc || m.kind.can_fire_dir(facing, dir))
            })
            .map(|(idx, _)| idx)
            .collect();
        if eligible.is_empty() {
            return;
        }
        eligible.sort_by_key(|&idx| if mounts[idx].kind.is_centerline() { 1 } else { 0 });

        let chosen_indices: Vec<usize> = match salvo_mode {
            TorpedoSalvoMode::SingleMount => {
                if let Some(mid) = mount_id {
                    match eligible.iter().copied().find(|&idx| mounts[idx].id == mid) {
                        Some(idx) => vec![idx],
                        None => return,
                    }
                } else {
                    vec![eligible[0]]
                }
            }
            TorpedoSalvoMode::FullBroadside => eligible,
        };
        let total_tubes: usize = chosen_indices
            .iter()
            .map(|&idx| mounts[idx].tubes as usize)
            .sum();
        if total_tubes == 0 {
            return;
        }

        if let Some(s) = self.state.ships.iter_mut().find(|s| s.id == source_ship_id) {
            for &idx in &chosen_indices {
                if let Some(m) = s.torpedo_mounts.get_mut(idx) {
                    m.loaded = false;
                    m.reload_progress = 0;
                }
            }
            s.torpedo_salvos_left = s.torpedo_mounts.iter().filter(|m| m.loaded).count() as u8;
            s.torpedo_reload_progress = s
                .torpedo_mounts
                .iter()
                .filter(|m| !m.loaded && !m.reload_used)
                .map(|m| m.reload_progress)
                .max()
                .unwrap_or(0);
        }

        let salvo_id = self.state.next_entity_id;
        self.state.next_entity_id += 1;
        let base_range = tdef.range_hex + u32::from(heavy_torp);
        let dmg_mult = if heavy_torp { 1.15 } else { 1.0 };
        let (speed_hex, range_hex) = speed_setting.apply(tdef.speed_hex_per_turn, base_range);
        let plan = spread_launch_plan(dir, mode, total_tubes);

        for (tdir, init_parity) in plan {
            let id = self.state.next_entity_id;
            self.state.next_entity_id += 1;
            let mut spotted_by = [false; 2];
            spotted_by[side] = true;
            let mut spotted_trail: [Vec<Hex>; 2] = [Vec::new(), Vec::new()];
            spotted_trail[side].push(pos);

            self.state.torpedoes.push(TorpedoSpread {
                id,
                salvo_id,
                owner_side: side,
                source_ship_id,
                pos,
                dir: tdir,
                step_parity: init_parity,
                depth_layer: DepthLayer::Shallow,
                mode,
                speed_setting,
                speed_hex_per_turn: speed_hex,
                range_remaining: range_hex,
                distance_traveled: 0,
                armed: false,
                count: 1,
                damage_structure: tdef.damage_structure * dmg_mult,
                damage_buoyancy: tdef.damage_buoyancy * dmg_mult,
                crit_chance: tdef.crit_chance,
                is_wall,
                is_aerial: false,
                is_oxygen: tdef.is_oxygen,
                spotted_by,
                active: true,
                trail: vec![pos],
                spotted_trail,
                tested_ships: Vec::new(),
            });
        }
        self.state.stats.torpedoes_launched += total_tubes as u64;
        self.log_event(
            pulse,
            "torpedo_launch",
            format!("Ship #{source_ship_id} launched torpedo salvo #{salvo_id} ({total_tubes}x)"),
            Some(source_ship_id),
            None,
            "",
            Some(side),
            Some(LogEventPayload::TorpedoLaunch {
                ship_id: source_ship_id,
                spread_id: salvo_id,
                count: total_tubes as u8,
                speed_setting,
            }),
        );
    }

    pub(crate) fn spawn_aerial_torpedo(
        &mut self,
        owner_side: usize,
        source_flight_id: u32,
        pos: Hex,
        dir: Dir12,
        flight_strength: u8,
        pulse: u8,
        cap_suppressed: bool,
    ) {
        let Ok(tdef) = self.reg.torpedo("torp_450_air").cloned() else {
            return;
        };
        let base_count: usize = if flight_strength >= 2 { 3 } else { 2 };
        let count: usize = if cap_suppressed {
            base_count.saturating_sub(1).max(1)
        } else {
            base_count
        };
        let mode = if count >= 3 {
            TorpedoSpreadMode::Wide
        } else {
            TorpedoSpreadMode::Narrow
        };
        let salvo_id = self.state.next_entity_id;
        self.state.next_entity_id += 1;
        let plan = spread_launch_plan(dir, mode, count);
        for (tdir, init_parity) in plan {
            let id = self.state.next_entity_id;
            self.state.next_entity_id += 1;
            let mut spotted_by = [false; 2];
            spotted_by[owner_side] = true;
            let mut spotted_trail: [Vec<Hex>; 2] = [Vec::new(), Vec::new()];
            spotted_trail[owner_side].push(pos);
            self.state.torpedoes.push(TorpedoSpread {
                id,
                salvo_id,
                owner_side,
                source_ship_id: source_flight_id,
                pos,
                dir: tdir,
                step_parity: init_parity,
                depth_layer: DepthLayer::Shallow,
                mode,
                speed_setting: TorpedoSpeedSetting::Standard,
                speed_hex_per_turn: tdef.speed_hex_per_turn,
                range_remaining: tdef.range_hex,
                distance_traveled: 0,
                armed: true,
                count: 1,
                damage_structure: tdef.damage_structure,
                damage_buoyancy: tdef.damage_buoyancy,
                crit_chance: tdef.crit_chance,
                is_wall: false,
                is_aerial: true,
                is_oxygen: tdef.is_oxygen,
                spotted_by,
                active: true,
                trail: vec![pos],
                spotted_trail,
                tested_ships: Vec::new(),
            });
        }
        self.state.stats.torpedoes_launched += count as u64;
        self.log_event(
            pulse,
            "aerial_torpedo_drop",
            format!("Torpedo flight #{source_flight_id} dropped {count}x light torpedoes (#{salvo_id})"),
            Some(source_flight_id),
            None,
            "",
            None,
            Some(LogEventPayload::AerialTorpedoDrop {
                flight_id: source_flight_id,
                spread_id: salvo_id,
                count: count as u8,
            }),
        );
    }

    pub(crate) fn move_torpedoes_on_pulse(&mut self, pulse: u8) {
        for t in &mut self.state.torpedoes {
            if !t.active || !t.moves_on_pulse(pulse) {
                continue;
            }
            if t.range_remaining == 0 {
                t.active = false;
                continue;
            }
            t.pos = t.dir.step_hex(t.pos, t.step_parity);
            t.tested_ships.clear();
            t.step_parity ^= 1;
            t.range_remaining -= 1;
            t.distance_traveled += 1;
            // Surface torpedoes require 1-hex arming distance; aerial torpedoes arm immediately.
            t.armed = t.is_aerial || t.distance_traveled >= 2;
            if !t.pos.in_bounds(self.state.map_width, self.state.map_height) {
                t.active = false;
                continue;
            }
            if self.state.terrain.kind_at(t.pos) != TerrainKind::DeepWater {
                t.trail.push(t.pos);
                let max_spotted = if t.is_oxygen { 2 } else { 6 };
                for s in 0..2 {
                    if t.spotted_by[s] {
                        t.spotted_trail[s].push(t.pos);
                        if t.spotted_trail[s].len() > max_spotted {
                            let overflow = t.spotted_trail[s].len() - max_spotted;
                            t.spotted_trail[s].drain(0..overflow);
                        }
                    }
                }
                t.active = false;
                continue;
            }
            t.trail.push(t.pos);
            if t.trail.len() > 6 {
                let overflow = t.trail.len() - 6;
                t.trail.drain(0..overflow);
            }
            let max_spotted = if t.is_oxygen { 2 } else { 6 };
            for s in 0..2 {
                if t.spotted_by[s] {
                    t.spotted_trail[s].push(t.pos);
                    if t.spotted_trail[s].len() > max_spotted {
                        let overflow = t.spotted_trail[s].len() - max_spotted;
                        t.spotted_trail[s].drain(0..overflow);
                    }
                }
            }
        }

        // Resolve hits & friendly fire after advancing all moving torpedoes on this pulse
        self.check_torpedo_collisions(pulse);

        // Deactivate immediately upon exhausting fuel so zero-fuel ghost wakes never persist
        for t in &mut self.state.torpedoes {
            if t.active && t.range_remaining == 0 {
                t.active = false;
            }
        }
    }

    /// Two-way per-tube torpedo collision check (called both after ship movement and after torpedo movement).
    /// Supports aspect-angle hit probability, real friendly fire after 1-hex arming distance,
    /// 8% dud rate (torpedo removed & logged), and pass-through on miss.
    pub(crate) fn check_torpedo_collisions(&mut self, pulse: u8) {
        let wm = combined_weather_modifiers(self.state.weather, self.state.time_of_day);
        let torp_len = self.state.torpedoes.len();

        for ti in 0..torp_len {
            if !self.state.torpedoes[ti].active || !self.state.torpedoes[ti].armed {
                continue;
            }
            let (
                t_pos,
                t_owner_side,
                t_source_ship_id,
                t_dir,
                t_salvo_id,
                t_sdmg,
                t_bdmg,
                t_crit_p,
                t_is_wall,
                t_is_aerial,
                t_spotted_by,
            ) = {
                let t = &self.state.torpedoes[ti];
                (
                    t.pos,
                    t.owner_side,
                    t.source_ship_id,
                    t.dir,
                    t.salvo_id,
                    t.damage_structure,
                    t.damage_buoyancy,
                    t.crit_chance,
                    t.is_wall,
                    t.is_aerial,
                    t.spotted_by,
                )
            };
            let has_torp_director = !t_is_aerial
                && self
                    .state
                    .ships
                    .iter()
                    .any(|s| s.id == t_source_ship_id && s.design.has_torpedo_director);

            let candidates: Vec<(u32, usize, Facing, u8, f64)> = self
                .state
                .ships
                .iter()
                .filter(|s| s.alive && !s.disengaged && s.pos == t_pos)
                .map(|s| {
                    (
                        s.id,
                        s.side,
                        s.facing,
                        s.speed_hex,
                        s.design.hull.size_spot_mod,
                    )
                })
                .collect();

            // Retain only ships currently sharing this torpedo's hex so departing ships
            // can be tested again if paths later re-converge, while avoiding double-rolls
            // between Step 2b (ship move) and Step 4 (torpedo move) at the same hex.
            self.state.torpedoes[ti]
                .tested_ships
                .retain(|sid| candidates.iter().any(|c| c.0 == *sid));

            for (sid, sside, sfacing, sspeed, size_spot_mod) in candidates {
                let still_alive = self
                    .state
                    .ships
                    .iter()
                    .any(|s| s.id == sid && s.alive && !s.disengaged && s.pos == t_pos);
                if !still_alive {
                    continue;
                }
                if self.state.torpedoes[ti].tested_ships.contains(&sid) {
                    continue;
                }
                self.state.torpedoes[ti].tested_ships.push(sid);
                let friendly_fire = sside == t_owner_side;
                let aspect_base = match t_dir.impact_aspect_deg(sfacing) {
                    90 => 0.38,
                    60 => 0.32,
                    30 => 0.18,
                    _ => 0.07,
                };
                let speed_mod = match sspeed {
                    0 => 0.10,
                    1..=2 => 0.03,
                    3 => -0.03,
                    _ => -0.08,
                };
                let size_mod = (size_spot_mod - 1.0) * 0.18;
                let rough_mod = if wm.torpedo_rough_deviation { -0.08 } else { 0.0 };
                let wall_mod = if t_is_wall { 0.14 } else { 0.0 };
                let director_mod = if has_torp_director { 0.08 } else { 0.0 };
                let hit_prob = (aspect_base + speed_mod + size_mod + rough_mod + wall_mod + director_mod)
                    .clamp(0.04, 0.72);

                if !self.rng.chance(hit_prob) {
                    continue;
                }

                self.state.torpedoes[ti].active = false;
                // 8% interwar torpedo dud rate (halved to 4% with Zero-Shiki torpedo director)
                let dud_rate = if has_torp_director { 0.04 } else { 0.08 };
                if self.rng.chance(dud_rate) {
                    let visible_to_side = if friendly_fire { Some(sside) } else { None };
                    self.log_event(
                        pulse,
                        "torpedo_dud",
                        format!("Torpedo from salvo #{t_salvo_id} struck ship #{sid} (DUD)"),
                        Some(t_salvo_id),
                        Some(sid),
                        if friendly_fire { "friendly_fire" } else { "" },
                        visible_to_side,
                        Some(LogEventPayload::TorpedoDud {
                            spread_id: t_salvo_id,
                            target_ship_id: sid,
                            friendly_fire,
                        }),
                    );
                    break;
                }

                let unseen = !friendly_fire && !t_spotted_by[sside];
                let mut sunk_side: Option<usize> = None;
                let mut sunk_merchant = false;
                let mut sunk_ship: Option<(u32, usize, ShipClass, String)> = None;
                let mut sunk_cause = "torpedo";
                let mut torp_mag_det: Option<(u32, Hex, f64, String)> = None;
                let mut torp_turret_dmg: Option<(usize, String, bool)> = None;
                let target_side_opt: Option<usize>;

                if let Some(s) = self.state.ships.iter_mut().find(|s| s.id == sid && s.alive) {
                    self.state.stats.torpedo_hits += 1;
                    target_side_opt = Some(s.side);
                    let mit = 1.0 - s.design.torpedo_defense;
                    let aspect_end = torp_impact_aspect_end(t_dir, s.facing);
                    let zone = sample_hit_zone(&mut self.rng, aspect_end, 0.0, ShellType::AP, true);
                    s.apply_zone_hit_damage(zone, t_sdmg * mit);
                    s.structure = s.structure.max(0.0);
                    s.record_buoyancy_damage(t_bdmg * mit, 0.35);
                    s.buoyancy = s.buoyancy.max(0.0);
                    // Torpedo hits induce active flooding (extra leak if submerged torpedo room struck)
                    let flood_add = 1 + u8::from(
                        matches!(zone, HullZone::MidshipsCitadel | HullZone::ForeTurrets)
                            && s.has_submerged_torpedo_rooms(),
                    );
                    s.flooding_severity = s.flooding_severity.saturating_add(flood_add).min(4);
                    s.sync_speed();

                    match zone {
                        HullZone::ForeTurrets | HullZone::AftTurrets => {
                            let has_t = if zone == HullZone::ForeTurrets {
                                s.has_fore_turrets()
                            } else {
                                s.has_aft_turrets()
                            };
                            if has_t && s.design.hull.ship_class != ShipClass::CV {
                                let mag_p = (0.035
                                    * mit
                                    * if s.design.flash_protection { 1.0 } else { 2.0 }
                                    * if s.design.has_anti_flash_upgrade { 0.45 } else { 1.0 })
                                    .clamp(0.0, 0.50);
                                if self.rng.chance(mag_p) {
                                    s.structure = 0.0;
                                    s.magazine_detonated = true;
                                    self.state.stats.magazine_detonations += 1;
                                    sunk_cause = "magazine_detonation";
                                    torp_mag_det = Some((
                                        s.id,
                                        s.pos,
                                        s.max_structure,
                                        s.design.name.clone(),
                                    ));
                                } else if self.rng.chance(t_crit_p) && !s.main_turrets.is_empty() {
                                    let want_fore = zone == HullZone::ForeTurrets;
                                    if let Some(t) = s.main_turrets.iter_mut().find(|t| {
                                        t.status == TurretStatus::Operational
                                            && if want_fore {
                                                t.counts_as_fore()
                                            } else {
                                                t.counts_as_aft()
                                            }
                                    }) {
                                        t.status = TurretStatus::Jammed { turns_left: 2 };
                                        t.traverse_pulses_left = 0;
                                        let label = t.label.clone();
                                        s.sync_turret_counts();
                                        torp_turret_dmg = Some((s.side, label, false));
                                    }
                                }
                            } else if !s.main_turrets.is_empty() && self.rng.chance(t_crit_p) {
                                let want_fore = zone == HullZone::ForeTurrets;
                                if let Some(t) = s.main_turrets.iter_mut().find(|t| {
                                    t.status == TurretStatus::Operational
                                        && if want_fore {
                                            t.counts_as_fore()
                                        } else {
                                            t.counts_as_aft()
                                        }
                                }) {
                                    t.status = TurretStatus::Jammed { turns_left: 2 };
                                    t.traverse_pulses_left = 0;
                                    let label = t.label.clone();
                                    s.sync_turret_counts();
                                    torp_turret_dmg = Some((s.side, label, false));
                                }
                            }
                        }
                        HullZone::MidshipsCitadel => {
                            let cv_hangar_det = s.design.hull.ship_class == ShipClass::CV
                                && s.fire_zones[FireZone::Midships.index()]
                                && s.fire_stacks >= 3
                                && self.rng.chance((0.035 * mit).clamp(0.0, 0.50));
                            if cv_hangar_det {
                                s.structure = 0.0;
                                s.magazine_detonated = true;
                                self.state.stats.magazine_detonations += 1;
                                sunk_cause = "magazine_detonation";
                                torp_mag_det = Some((
                                    s.id,
                                    s.pos,
                                    s.max_structure,
                                    s.design.name.clone(),
                                ));
                            } else if self.rng.chance(t_crit_p) {
                                if self.rng.chance(0.35) {
                                    s.boiler_rooms_destroyed =
                                        (s.boiler_rooms_destroyed + 1).min(3);
                                    s.boiler_damage_turns = s.boiler_damage_turns.max(1);
                                    if s.telegraph > Telegraph::Slow {
                                        s.telegraph = s.telegraph.step_toward(Telegraph::Slow, 1);
                                    }
                                    s.sync_speed();
                                    push_trigger_dedup(
                                        &mut self.state.last_interrupt_triggers[s.side],
                                        InterruptTrigger::CriticalModuleHit {
                                            ship_id: sid,
                                            crit: CritKind::BoilerRoomDestroyed,
                                        },
                                    );
                                } else {
                                    s.boiler_damage_turns = s.boiler_damage_turns.max(2);
                                    if s.telegraph > Telegraph::Slow {
                                        s.telegraph = s.telegraph.step_toward(Telegraph::Slow, 1);
                                    }
                                    s.sync_speed();
                                    push_trigger_dedup(
                                        &mut self.state.last_interrupt_triggers[s.side],
                                        InterruptTrigger::CriticalModuleHit {
                                            ship_id: sid,
                                            crit: CritKind::BoilerRupture,
                                        },
                                    );
                                }
                            }
                        }
                        HullZone::Stern => {
                            if self.rng.chance(t_crit_p) {
                                if self.rng.chance(0.60) {
                                    let jam_turns = if s.design.has_aux_steering {
                                        1
                                    } else {
                                        1 + self.rng.range_u32(0, 1) as u8
                                    };
                                    s.rudder_jam_turns = s.rudder_jam_turns.max(jam_turns);
                                    s.rudder_jam_dir = if self.rng.chance(0.5) {
                                        TurnCmd::Left
                                    } else {
                                        TurnCmd::Right
                                    };
                                    s.sync_speed();
                                    push_trigger_dedup(
                                        &mut self.state.last_interrupt_triggers[s.side],
                                        InterruptTrigger::CriticalModuleHit {
                                            ship_id: sid,
                                            crit: CritKind::RudderJam,
                                        },
                                    );
                                } else {
                                    s.shafts_damaged = (s.shafts_damaged + 1).min(2);
                                    s.sync_speed();
                                    push_trigger_dedup(
                                        &mut self.state.last_interrupt_triggers[s.side],
                                        InterruptTrigger::CriticalModuleHit {
                                            ship_id: sid,
                                            crit: CritKind::PropellerShaftHit,
                                        },
                                    );
                                }
                            }
                        }
                        HullZone::Bow => {
                            if s.zone_hp[HullZone::Bow.index()] < 50.0 {
                                s.bow_trim_penalty = true;
                            }
                        }
                        HullZone::Superstructure => {}
                    }
                    if unseen {
                        push_trigger_dedup(
                            &mut self.state.last_interrupt_triggers[s.side],
                            InterruptTrigger::AmbushedByUnseen {
                                victim_ship_id: sid,
                            },
                        );
                    }
                    if s.structure <= 0.0 || s.buoyancy <= 0.0 {
                        s.alive = false;
                        sunk_side = Some(s.side);
                        sunk_merchant = s.is_merchant;
                        sunk_ship = Some((
                            s.id,
                            s.side,
                            s.design.hull.ship_class,
                            s.design.name.clone(),
                        ));
                    }
                } else {
                    // Ship died earlier in this same pulse — restore torpedo so it passes through the wreck.
                    self.state.torpedoes[ti].active = true;
                    continue;
                }

                if let Some(side) = sunk_side {
                    self.state.stats.ships_sunk[side] += 1;
                }
                if sunk_merchant {
                    self.state.convoy_sunk_count += 1;
                }
                let ff_spotted_by_opp = target_side_opt
                    .map(|ts| {
                        self.state.intel[1 - ts]
                            .get(&sid)
                            .copied()
                            .unwrap_or(DetectionTier::Undetected)
                            == DetectionTier::Tier2Spotted
                    })
                    .unwrap_or(false);
                let hit_vis = if friendly_fire { target_side_opt } else { None };
                self.log_event(
                    pulse,
                    "torpedo_hit",
                    if friendly_fire {
                        format!("FRIENDLY FIRE: Torpedo from salvo #{t_salvo_id} hit ship #{sid}")
                    } else {
                        format!("Torpedo from salvo #{t_salvo_id} hit ship #{sid}")
                    },
                    Some(t_salvo_id),
                    Some(sid),
                    if friendly_fire { "friendly_fire" } else { "" },
                    hit_vis,
                    Some(LogEventPayload::TorpedoHit {
                        spread_id: t_salvo_id,
                        target_ship_id: sid,
                        hits: 1,
                        friendly_fire,
                    }),
                );
                if let Some((t_side, label, destroyed)) = torp_turret_dmg {
                    self.log_event(
                        pulse,
                        "turret_damaged",
                        format!("Ship #{sid} turret {label} jammed"),
                        Some(sid),
                        None,
                        if destroyed { "destroyed" } else { "jammed" },
                        Some(t_side),
                        Some(LogEventPayload::TurretDamaged {
                            ship_id: sid,
                            turret_label: label,
                            destroyed,
                        }),
                    );
                }
                if let Some((tid, pos, max_s, name)) = torp_mag_det {
                    self.apply_magazine_shockwave(pulse, tid, pos, max_s);
                    let mag_vis = if friendly_fire && !ff_spotted_by_opp {
                        target_side_opt
                    } else {
                        None
                    };
                    self.log_event(
                        pulse,
                        "magazine_detonation",
                        format!("{name} suffered catastrophic MAGAZINE DETONATION!"),
                        Some(t_salvo_id),
                        Some(tid),
                        "hood_event",
                        mag_vis,
                        Some(LogEventPayload::MagazineDetonation {
                            ship_id: tid,
                            ship_name: name,
                            attacker_id: None,
                            from_fire: false,
                        }),
                    );
                }
                if let Some((tid, s_side, s_cls, s_name)) = sunk_ship {
                    self.emit_ship_sunk_ext(
                        pulse,
                        tid,
                        s_side,
                        s_cls,
                        &s_name,
                        sunk_cause,
                        friendly_fire,
                        false,
                    );
                }
                break;
            }
        }
    }

    pub(crate) fn ship_aa_cal_and_mults(&self, s: &ShipState) -> (f64, f64, f64) {
        let cal_factor = self
            .reg
            .gun(&s.design.hull.secondary_gun_id)
            .map(|g| {
                if g.is_dual_purpose
                    || s.design.secondary_package == SecondaryPackage::DualPurposeAa
                {
                    1.45
                } else if g.caliber_mm <= 130.0 {
                    1.20
                } else {
                    0.60
                }
            })
            .unwrap_or(0.80);
        let attr_mult = (1.0 - 0.18 * f64::from(s.aa_damage_stacks)).max(0.25);
        let light_aa = s.design.hull.aa_rating * 0.20 * attr_mult;
        let dir_mult = if s.design.has_aa_director && s.fc_damage_turns == 0 {
            1.30
        } else {
            1.0
        };
        (cal_factor, light_aa, dir_mult)
    }

    /// Bearing-aware secondary + DP main-gun AA power toward `target_pos`, plus which broadsides `[port, starboard]` are engaged.
    #[allow(dead_code)]
    pub(crate) fn ship_secondary_aa_power_toward(
        &self,
        s: &ShipState,
        target_pos: Hex,
    ) -> (f64, [bool; 2]) {
        if !s.alive || s.disengaged || s.is_merchant || is_severe_fire_shutdown(s.fire_stacks) {
            return (0.0, [false, false]);
        }
        let port = s.secondary_battery.port.operational;
        let stbd = s.secondary_battery.starboard.operational;
        let (barrels, engaged) = if target_pos == s.pos {
            ((port + stbd) as f64 * 0.5, [port > 0, stbd > 0])
        } else {
            let rel = Dir12::from_bearing(s.pos, target_pos).relative_to_ship(s.facing);
            match rel {
                2..=4 => (stbd as f64, [false, stbd > 0]),
                8..=10 => (port as f64, [port > 0, false]),
                1 | 5 => (stbd as f64 * 0.5, [false, stbd > 0]),
                7 | 11 => (port as f64 * 0.5, [port > 0, false]),
                _ => ((port + stbd) as f64 * 0.35, [port > 0, stbd > 0]),
            }
        };
        let dp_cal = self
            .reg
            .gun(&s.design.main_gun_id)
            .ok()
            .filter(|g| g.is_dual_purpose)
            .map(|_| 1.45)
            .unwrap_or(0.0);
        let dp_barrels = if dp_cal > 0.0 {
            if target_pos == s.pos {
                s.main_turrets
                    .iter()
                    .filter(|t| t.status == TurretStatus::Operational)
                    .map(|t| t.barrels as u32)
                    .sum::<u32>() as f64
                    * 0.5
            } else {
                let arc = FiringArc::from_relative(s.facing, s.pos.bearing_to(target_pos));
                s.main_turrets
                    .iter()
                    .filter(|t| t.status == TurretStatus::Operational && t.mount.can_fire_arc(arc))
                    .map(|t| t.barrels as u32)
                    .sum::<u32>() as f64
            }
        } else {
            0.0
        };
        let (cal_factor, light_aa, dir_mult) = self.ship_aa_cal_and_mults(s);
        let squall_mult =
            if self.state.mist.is_in_squall(s.pos) || self.state.mist.is_in_squall(target_pos) {
                0.65
            } else {
                1.0
            };
        let power = (barrels * cal_factor + dp_barrels * dp_cal + light_aa) * dir_mult * squall_mult;
        (power, engaged)
    }

    /// Nominal single-broadside AA power (used for UI/compatibility checks).
    #[allow(dead_code)]
    pub(crate) fn ship_secondary_aa_power(&self, s: &ShipState) -> f64 {
        if !s.alive || s.disengaged || s.is_merchant || is_severe_fire_shutdown(s.fire_stacks) {
            return 0.0;
        }
        // AA never ceases fire (ignores cease_fire_active and SecondaryStance::HoldFire).
        let op_barrels = s
            .secondary_battery
            .port
            .operational
            .max(s.secondary_battery.starboard.operational);
        let dp_cal = self
            .reg
            .gun(&s.design.main_gun_id)
            .ok()
            .filter(|g| g.is_dual_purpose)
            .map(|_| 1.45)
            .unwrap_or(0.0);
        let dp_barrels = if dp_cal > 0.0 {
            let port_dp: u32 = s
                .main_turrets
                .iter()
                .filter(|t| {
                    t.status == TurretStatus::Operational && t.mount.can_fire_arc(FiringArc::Port)
                })
                .map(|t| t.barrels as u32)
                .sum();
            let stbd_dp: u32 = s
                .main_turrets
                .iter()
                .filter(|t| {
                    t.status == TurretStatus::Operational
                        && t.mount.can_fire_arc(FiringArc::Starboard)
                })
                .map(|t| t.barrels as u32)
                .sum();
            port_dp.max(stbd_dp) as f64
        } else {
            0.0
        };
        let (cal_factor, light_aa, dir_mult) = self.ship_aa_cal_and_mults(s);
        let squall_mult = if self.state.mist.is_in_squall(s.pos) {
            0.65
        } else {
            1.0
        };
        ((op_barrels as f64) * cal_factor + dp_barrels * dp_cal + light_aa)
            * dir_mult
            * squall_mult
    }

    fn weighted_aa_at(
        pos: Hex,
        owner_side: usize,
        flight_in_squall: bool,
        ship_aa_map: &BTreeMap<u32, ShipAaSnap>,
    ) -> (f64, Option<u32>) {
        let mut total = 0.0f64;
        let mut best_contrib = 0.0f64;
        let mut credit_ship = None;
        for (&sid, snap) in ship_aa_map {
            if snap.side == owner_side || !snap.aa_active {
                continue;
            }
            let d = pos.distance(snap.pos);
            let w = if d <= 2 {
                1.0
            } else if d <= 4 {
                0.28
            } else {
                continue;
            };
            let barrels = if pos == snap.pos {
                (snap.port_op + snap.stbd_op) as f64 * 0.5
            } else {
                let rel = Dir12::from_bearing(snap.pos, pos).relative_to_ship(snap.facing);
                match rel {
                    2..=4 => snap.stbd_op as f64,
                    8..=10 => snap.port_op as f64,
                    1 | 5 => snap.stbd_op as f64 * 0.5,
                    7 | 11 => snap.port_op as f64 * 0.5,
                    _ => (snap.port_op + snap.stbd_op) as f64 * 0.35,
                }
            };
            let dp_barrels = if snap.dp_main_cal_factor > 0.0 {
                if pos == snap.pos {
                    snap.dp_main_turrets.iter().map(|&(_, b)| b).sum::<u32>() as f64 * 0.5
                } else {
                    let arc = FiringArc::from_relative(snap.facing, snap.pos.bearing_to(pos));
                    snap.dp_main_turrets
                        .iter()
                        .filter(|&&(mount, _)| mount.can_fire_arc(arc))
                        .map(|&(_, b)| b)
                        .sum::<u32>() as f64
                }
            } else {
                0.0
            };
            let squall_mult = if snap.in_squall || flight_in_squall {
                0.65
            } else {
                1.0
            };
            let power = (barrels * snap.cal_factor
                + dp_barrels * snap.dp_main_cal_factor
                + snap.light_aa)
                * snap.dir_mult
                * squall_mult;
            if power > 0.0 {
                let contrib = power * w;
                total += contrib;
                if contrib > best_contrib {
                    best_contrib = contrib;
                    credit_ship = Some(sid);
                }
            }
        }
        (total, credit_ship)
    }

    pub(crate) fn compute_aerial_torpedo_lead_hex(
        drop_pos: Hex,
        tpos: Hex,
        tfacing: Facing,
        tspeed: u8,
        pulse: u8,
        map_w: i32,
        map_h: i32,
        terrain: &TerrainMap,
    ) -> Hex {
        let mut sim_ship = tpos;
        let mut p = pulse;
        let mut torp_steps = 0u32;
        let mut best_hex = if drop_pos != tpos { tpos } else { tpos.step(tfacing) };
        let mut best_gap = u32::MAX;
        for _ in 1..=8 {
            p = (p % 6) + 1;
            if tspeed > 0 && movement_pulses(tspeed).contains(&p) {
                let next = sim_ship.step(tfacing);
                if next.in_bounds(map_w, map_h) && !terrain.is_island(next) {
                    sim_ship = next;
                }
            }
            if movement_pulses(3).contains(&p) {
                torp_steps = torp_steps.saturating_add(1);
            }
            let d = drop_pos.distance(sim_ship);
            if d > 0 && d <= torp_steps && d <= 5 {
                return sim_ship;
            }
            if d > 0 && d <= 5 {
                let gap = d.abs_diff(torp_steps);
                if gap < best_gap {
                    best_gap = gap;
                    best_hex = sim_ship;
                }
            }
        }
        best_hex
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn step_torpedo_attack_run(
        f: &mut AirFlight,
        tpos: Hex,
        tfacing: Facing,
        tspeed: u8,
        pulse: u8,
        steps: u32,
        map_w: i32,
        map_h: i32,
        terrain: &TerrainMap,
    ) {
        let lead_from = |pos: Hex| {
            Self::compute_aerial_torpedo_lead_hex(pos, tpos, tfacing, tspeed, pulse, map_w, map_h, terrain)
        };
        let neighbors_for = |pos: Hex| -> Vec<Hex> {
            (0u8..6)
                .map(|i| pos.step(Facing::new(i)))
                .filter(|n| n.in_bounds(map_w, map_h))
                .collect()
        };
        for _ in 0..steps {
            let neighbors = neighbors_for(f.pos);
            if neighbors.is_empty() {
                break;
            }
            if f.pos == tpos {
                // Step off the target ship's hex onto the best broadside deep-water launch cell.
                if let Some(n) = neighbors.into_iter().max_by_key(|n| {
                    let lead = lead_from(*n);
                    let asp = if *n != lead {
                        Dir12::from_bearing(*n, lead).impact_aspect_deg(tfacing)
                    } else {
                        0
                    };
                    let deep = u8::from(terrain.kind_at(*n) == TerrainKind::DeepWater);
                    (asp, deep)
                }) {
                    f.prev_pos = Some(f.pos);
                    f.pos = n;
                }
                break;
            }
            let d = f.pos.distance(tpos);
            if d == 1 {
                // Never fly onto the target hex (distance 0 causes north-facing blind drops).
                break;
            }
            let lead = lead_from(f.pos);
            if d == 2 {
                let cur_asp = if f.pos != lead {
                    Dir12::from_bearing(f.pos, lead).impact_aspect_deg(tfacing)
                } else {
                    0
                };
                if cur_asp >= 60 {
                    let better_close = neighbors
                        .into_iter()
                        .filter(|n| *n != tpos && n.distance(tpos) == 1)
                        .filter(|n| {
                            let l = lead_from(*n);
                            let asp = if *n != l {
                                Dir12::from_bearing(*n, l).impact_aspect_deg(tfacing)
                            } else {
                                0
                            };
                            asp >= cur_asp && terrain.kind_at(*n) == TerrainKind::DeepWater
                        })
                        .max_by_key(|n| {
                            let l = lead_from(*n);
                            Dir12::from_bearing(*n, l).impact_aspect_deg(tfacing)
                        });
                    if let Some(n) = better_close {
                        f.prev_pos = Some(f.pos);
                        f.pos = n;
                    }
                    break;
                }
                if let Some(n) = neighbors
                    .into_iter()
                    .filter(|n| *n != tpos && n.distance(tpos) <= 2)
                    .max_by_key(|n| {
                        let l = lead_from(*n);
                        let asp = if *n != l {
                            Dir12::from_bearing(*n, l).impact_aspect_deg(tfacing)
                        } else {
                            0
                        };
                        let deep = u8::from(terrain.kind_at(*n) == TerrainKind::DeepWater);
                        let not_prev = u8::from(Some(*n) != f.prev_pos);
                        (asp, deep, not_prev, -(n.distance(tpos) as i32))
                    })
                {
                    f.prev_pos = Some(f.pos);
                    f.pos = n;
                } else {
                    break;
                }
                continue;
            }
            // Outside 2 hexes: aim for the closer port/starboard beam flank 2 hexes off the lead point.
            let stbd_beam = lead.step(tfacing.turn(2)).step(tfacing.turn(2));
            let port_beam = lead.step(tfacing.turn(-2)).step(tfacing.turn(-2));
            let stbd_ok = stbd_beam.in_bounds(map_w, map_h);
            let port_ok = port_beam.in_bounds(map_w, map_h);
            let flank = match (stbd_ok, port_ok) {
                (true, true) => {
                    if f.pos.distance(stbd_beam) <= f.pos.distance(port_beam) {
                        stbd_beam
                    } else {
                        port_beam
                    }
                }
                (true, false) => stbd_beam,
                (false, true) => port_beam,
                (false, false) => lead,
            };
            let target_pt = if flank == tpos { lead } else { flank };
            let cur_target_d = f.pos.distance(target_pt);
            let next_opt = neighbors
                .into_iter()
                .filter(|n| *n != tpos)
                .min_by_key(|n| {
                    let not_prev = u8::from(Some(*n) == f.prev_pos);
                    (
                        n.distance(target_pt),
                        not_prev,
                        n.distance(tpos).abs_diff(2),
                    )
                });
            if let Some(n) = next_opt {
                if n.distance(target_pt) <= cur_target_d || d > 3 {
                    f.prev_pos = Some(f.pos);
                    f.pos = n;
                } else {
                    break;
                }
            } else {
                break;
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn step_flight_avoiding_enemies(
        f: &mut AirFlight,
        dest: Hex,
        steps: u32,
        spotted_enemies: &[Hex],
        map_width: i32,
        map_height: i32,
        is_rtb: bool,
        hold_at_spot_dist_3: bool,
        allow_inner_aa: bool,
    ) {
        if allow_inner_aa {
            f.step_toward(dest, steps);
            return;
        }
        let min_enemy_dist = |h: Hex| -> u32 {
            spotted_enemies
                .iter()
                .map(|ep| h.distance(*ep))
                .min()
                .unwrap_or(99)
        };
        for _ in 0..steps {
            let cur_min = min_enemy_dist(f.pos);
            if is_rtb {
                if f.pos == dest {
                    break;
                }
                if f.pos.distance(dest) <= 1 {
                    f.prev_pos = Some(f.pos);
                    f.pos = dest;
                    break;
                }
            } else {
                if f.pos == dest && cur_min >= 3 {
                    break;
                }
                if hold_at_spot_dist_3 && f.pos.distance(dest) == 3 && cur_min >= 3 {
                    break;
                }
            }
            let cur_dist_dest = f.pos.distance(dest);
            let desired_dir = f.pos.bearing_to(dest);
            let neighbors: Vec<Hex> = (0u8..6)
                .map(|i| f.pos.step(Facing::new(i)))
                .filter(|n| n.in_bounds(map_width, map_height))
                .collect();
            if neighbors.is_empty() {
                break;
            }

            if cur_min < 3 {
                // Retreat toward >= 3 hex standoff while minimizing extra distance to dest
                let best = neighbors
                    .iter()
                    .copied()
                    .max_by_key(|n| {
                        (
                            min_enemy_dist(*n),
                            u8::from(Some(*n) != f.prev_pos),
                            -(n.distance(dest) as i32),
                        )
                    });
                if let Some(n) = best {
                    if min_enemy_dist(n) > cur_min
                        || (min_enemy_dist(n) == cur_min && n.distance(dest) < cur_dist_dest)
                    {
                        f.prev_pos = Some(f.pos);
                        f.pos = n;
                    } else {
                        break;
                    }
                } else {
                    break;
                }
            } else {
                // Bounded BFS over safe hexes (min_enemy_dist >= 3) to route cleanly around enemy AA bubbles.
                let safe: Vec<Hex> = neighbors
                    .into_iter()
                    .filter(|n| min_enemy_dist(*n) >= 3)
                    .collect();
                if safe.is_empty() {
                    break;
                }
                let mut bfs_next: Option<Hex> = None;
                let mut queue = std::collections::VecDeque::new();
                let mut visited: BTreeSet<Hex> = BTreeSet::new();
                let mut first_step: BTreeMap<Hex, Hex> = BTreeMap::new();
                visited.insert(f.pos);
                let mut best_hex = f.pos;
                let mut best_key = (cur_dist_dest, 0usize);
                for n in &safe {
                    if visited.insert(*n) {
                        first_step.insert(*n, *n);
                        queue.push_back((*n, 1usize));
                    }
                }
                while let Some((cur, depth)) = queue.pop_front() {
                    let d = cur.distance(dest);
                    let reached = if hold_at_spot_dist_3 {
                        d == 3
                    } else {
                        cur == dest
                    };
                    if reached {
                        bfs_next = first_step.get(&cur).copied();
                        break;
                    }
                    if (d, depth) < best_key {
                        best_key = (d, depth);
                        best_hex = cur;
                    }
                    if visited.len() >= 160 {
                        continue;
                    }
                    let origin = first_step[&cur];
                    for i in 0u8..6 {
                        let nb = cur.step(Facing::new(i));
                        if nb.in_bounds(map_width, map_height)
                            && min_enemy_dist(nb) >= 3
                            && visited.len() < 160
                            && visited.insert(nb)
                        {
                            first_step.insert(nb, origin);
                            queue.push_back((nb, depth + 1));
                        }
                    }
                }
                if let Some(chosen) = bfs_next {
                    f.prev_pos = Some(f.pos);
                    f.pos = chosen;
                    continue;
                }
                if best_hex != f.pos {
                    if let Some(&chosen) = first_step.get(&best_hex) {
                        f.prev_pos = Some(f.pos);
                        f.pos = chosen;
                        continue;
                    }
                }
                // Fallback tangential orbit using persisted f.prev_pos
                let side_step = safe
                    .iter()
                    .copied()
                    .filter(|n| n.distance(dest) == cur_dist_dest && Some(*n) != f.prev_pos)
                    .min_by_key(|n| f.pos.bearing_to(*n).angle_diff_deg(desired_dir));
                if let Some(n) = side_step {
                    if hold_at_spot_dist_3 && cur_dist_dest <= 3 {
                        break;
                    }
                    f.prev_pos = Some(f.pos);
                    f.pos = n;
                } else if !hold_at_spot_dist_3 || cur_dist_dest > 3 {
                    let detour = safe
                        .into_iter()
                        .filter(|n| n.distance(dest) == cur_dist_dest + 1 && Some(*n) != f.prev_pos)
                        .min_by_key(|n| f.pos.bearing_to(*n).angle_diff_deg(desired_dir));
                    if let Some(n) = detour {
                        f.prev_pos = Some(f.pos);
                        f.pos = n;
                    } else {
                        break;
                    }
                } else {
                    break;
                }
            }
        }
    }

    fn spawn_flight(
        &mut self,
        home_ship_id: u32,
        mut mission: AirMission,
        launch_pulse: u8,
        is_deferred: bool,
    ) {
        let kind = match mission {
            AirMission::SectorRecon { .. } | AirMission::ArtillerySpotting { .. } => AirKind::Recon,
            AirMission::FighterIntercept { .. } => AirKind::Fighter,
            AirMission::TorpedoHarassment { .. } => AirKind::Torpedo,
            AirMission::ReturnToCarrier => return,
        };

        let Some(ship_snap) = self
            .state
            .ships
            .iter()
            .find(|s| s.id == home_ship_id)
            .cloned()
        else {
            return;
        };

        let abort_deferred = |eng: &mut Self, reason: &str| {
            if is_deferred {
                eng.log_event(
                    launch_pulse,
                    "flight_launch_aborted",
                    format!("Carrier #{home_ship_id} deferred air launch aborted ({reason})"),
                    Some(home_ship_id),
                    None,
                    reason,
                    Some(ship_snap.side),
                    Some(LogEventPayload::FlightLaunchAborted {
                        ship_id: home_ship_id,
                        reason: reason.to_string(),
                    }),
                );
            }
        };

        if !ship_snap.alive || ship_snap.disengaged {
            return;
        }
        if is_severe_fire_shutdown(ship_snap.fire_stacks) {
            abort_deferred(self, "severe_fire");
            return;
        }

        let is_carrier = ship_snap.design.hull.ship_class == ShipClass::CV;
        let is_floatplane = !is_carrier;

        if is_floatplane {
            if kind != AirKind::Recon {
                return;
            }
            if ship_snap.design.catapults == 0
                || ship_snap.design.floatplanes == 0
                || ship_snap.flight_deck_damaged_turns > 0
                || ship_snap.catapult_destroyed()
                || ship_snap.collision_stun_pulses > 0
            {
                return;
            }
        }

        if !AirFlight::can_operate_in(
            self.state.weather,
            self.state.time_of_day,
            kind,
            is_floatplane,
        ) {
            abort_deferred(self, "weather");
            return;
        }

        // Early carrier flight-deck constraints (deferred launch skips turned_sharply_this_turn because its turn just completed)
        if is_carrier {
            if ship_snap.flight_deck_damaged_turns > 0 {
                abort_deferred(self, "flight_deck_damaged");
                return;
            }
            if ship_snap.fire_zones[FireZone::Superstructure.index()]
                || ship_snap.fire_zones[FireZone::Midships.index()]
                || ship_snap.fire_stacks >= 2
                || ship_snap.smoke_active
            {
                abort_deferred(self, "cv_fire_or_smoke");
                return;
            }
            if ship_snap.collision_stun_pulses > 0 {
                abort_deferred(self, "cv_speed");
                return;
            }
            if ship_snap.rudder_jam_turns > 0 {
                abort_deferred(self, "cv_turning");
                return;
            }
            if !is_deferred && ship_snap.turned_sharply_this_turn {
                return;
            }
            if ship_snap.pending_turn.is_some() {
                abort_deferred(self, "cv_turning");
                return;
            }
            if !matches!(ship_snap.telegraph, Telegraph::Half | Telegraph::Full) {
                abort_deferred(self, "cv_speed");
                return;
            }
        }

        // Strict target validation & spot_for_ship_id normalization (do NOT consume airframe on invalid target!)
        let initial_dest = match &mut mission {
            AirMission::SectorRecon { center } => {
                if !center.in_bounds(self.state.map_width, self.state.map_height) {
                    abort_deferred(self, "invalid_target");
                    return;
                }
                *center
            }
            AirMission::FighterIntercept {
                center,
                escort_ship_id,
            } => {
                if let Some(eid) = *escort_ship_id {
                    let Some(epos) = self
                        .state
                        .ships
                        .iter()
                        .find(|s| {
                            s.id == eid
                                && s.side == ship_snap.side
                                && s.alive
                                && !s.disengaged
                        })
                        .map(|s| s.pos)
                    else {
                        abort_deferred(self, "invalid_target");
                        return;
                    };
                    *center = epos;
                    epos
                } else {
                    if !center.in_bounds(self.state.map_width, self.state.map_height) {
                        abort_deferred(self, "invalid_target");
                        return;
                    }
                    *center
                }
            }
            AirMission::ArtillerySpotting {
                target_ship_id,
                spot_for_ship_id,
            } => {
                let spotted = self.state.intel[ship_snap.side]
                    .get(target_ship_id)
                    .copied()
                    .unwrap_or(DetectionTier::Undetected)
                    == DetectionTier::Tier2Spotted;
                if !spotted {
                    abort_deferred(self, "invalid_target");
                    return;
                }
                let Some(tpos) = self
                    .state
                    .ships
                    .iter()
                    .find(|s| {
                        s.id == *target_ship_id
                            && s.side != ship_snap.side
                            && s.alive
                            && !s.disengaged
                    })
                    .map(|s| s.pos)
                else {
                    abort_deferred(self, "invalid_target");
                    return;
                };
                if is_floatplane {
                    *spot_for_ship_id = Some(home_ship_id);
                } else {
                    let valid_ben = spot_for_ship_id.and_then(|bid| {
                        self.state
                            .ships
                            .iter()
                            .find(|s| {
                                s.id == bid
                                    && s.side == ship_snap.side
                                    && s.alive
                                    && !s.disengaged
                                    && !s.is_merchant
                            })
                            .map(|s| s.id)
                    });
                    let default_flag = self
                        .state
                        .ships
                        .iter()
                        .find(|s| {
                            s.side == ship_snap.side
                                && s.is_flagship
                                && s.alive
                                && !s.disengaged
                                && !s.is_merchant
                        })
                        .map(|s| s.id)
                        .unwrap_or(home_ship_id);
                    *spot_for_ship_id = Some(valid_ben.unwrap_or(default_flag));
                }
                tpos
            }
            AirMission::TorpedoHarassment { target_ship_id } => {
                let spotted = self.state.intel[ship_snap.side]
                    .get(target_ship_id)
                    .copied()
                    .unwrap_or(DetectionTier::Undetected)
                    == DetectionTier::Tier2Spotted;
                if !spotted {
                    abort_deferred(self, "invalid_target");
                    return;
                }
                let Some(tpos) = self
                    .state
                    .ships
                    .iter()
                    .find(|s| {
                        s.id == *target_ship_id
                            && s.side != ship_snap.side
                            && s.alive
                            && !s.disengaged
                    })
                    .map(|s| s.pos)
                else {
                    abort_deferred(self, "invalid_target");
                    return;
                };
                tpos
            }
            AirMission::ReturnToCarrier => return,
        };

        let Some(ship) = self.state.ships.iter_mut().find(|s| s.id == home_ship_id) else {
            return;
        };
        let can_launch = if is_floatplane {
            if ship.floatplanes_left > 0 {
                ship.floatplanes_left -= 1;
                true
            } else {
                false
            }
        } else {
            match kind {
                AirKind::Recon => {
                    if ship.recon_flights_left > 0 {
                        ship.recon_flights_left -= 1;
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
            }
        };
        if !can_launch {
            abort_deferred(self, "no_aircraft");
            return;
        }
        let id = self.state.next_entity_id;
        self.state.next_entity_id += 1;
        let side = ship.side;
        let pos = ship.pos;
        let recon_radius = match mission {
            AirMission::SectorRecon { .. } => 5,
            AirMission::ArtillerySpotting { .. } => 3,
            AirMission::FighterIntercept { .. } => 5,
            AirMission::TorpedoHarassment { .. } => 2,
            AirMission::ReturnToCarrier => 0,
        };
        let speed_hex_per_turn = if is_floatplane { 8 } else { 9 };
        let max_strength = if is_floatplane { 2 } else { 3 };
        let endurance_turns = if is_floatplane { 4 } else { 5 };
        let mission_kind = match mission {
            AirMission::SectorRecon { .. } => "recon",
            AirMission::ArtillerySpotting { .. } => "spotting",
            AirMission::FighterIntercept { .. } => "cap",
            AirMission::TorpedoHarassment { .. } => "strike",
            AirMission::ReturnToCarrier => "rtb",
        };
        self.state.flights.push(AirFlight {
            id,
            owner_side: side,
            home_ship_id,
            is_floatplane,
            kind,
            pos,
            prev_pos: None,
            last_known_dest: initial_dest,
            speed_hex_per_turn,
            recon_radius,
            endurance_turns,
            mission,
            strength: max_strength,
            max_strength,
            waiting_heavy_fire_recovery: false,
            torpedo_loaded: kind == AirKind::Torpedo,
            active: true,
        });
        self.log_event(
            launch_pulse,
            "flight_launched",
            format!("Ship #{home_ship_id} launched {mission_kind} flight #{id}"),
            Some(home_ship_id),
            Some(id),
            mission_kind,
            Some(side),
            Some(LogEventPayload::FlightLaunched {
                ship_id: home_ship_id,
                flight_id: id,
                is_floatplane,
                mission_kind: mission_kind.into(),
            }),
        );
    }

    pub(crate) fn move_flights_on_pulse(&mut self, pulse: u8) {
        let mut ship_aa_map: BTreeMap<u32, ShipAaSnap> = BTreeMap::new();
        let ship_pos_map: BTreeMap<u32, (usize, Hex, Facing, u8, bool, bool, u8)> = self
            .state
            .ships
            .iter()
            .filter(|s| s.alive && !s.disengaged)
            .map(|s| {
                let (cal_factor, light_aa, dir_mult) = self.ship_aa_cal_and_mults(s);
                let aa_active = !s.is_merchant && !is_severe_fire_shutdown(s.fire_stacks);
                let dp_main_cal_factor = self
                    .reg
                    .gun(&s.design.main_gun_id)
                    .ok()
                    .filter(|g| g.is_dual_purpose)
                    .map(|_| 1.45)
                    .unwrap_or(0.0);
                let dp_main_turrets: Vec<(crate::gunnery::TurretMount, u32)> =
                    if dp_main_cal_factor > 0.0 {
                        s.main_turrets
                            .iter()
                            .filter(|t| t.status == TurretStatus::Operational)
                            .map(|t| (t.mount, t.barrels as u32))
                            .collect()
                    } else {
                        Vec::new()
                    };
                let in_squall = self.state.mist.is_in_squall(s.pos);
                ship_aa_map.insert(
                    s.id,
                    ShipAaSnap {
                        side: s.side,
                        pos: s.pos,
                        facing: s.facing,
                        port_op: s.secondary_battery.port.operational,
                        stbd_op: s.secondary_battery.starboard.operational,
                        cal_factor,
                        dp_main_cal_factor,
                        dp_main_turrets,
                        light_aa,
                        dir_mult,
                        aa_active,
                        in_squall,
                    },
                );
                let can_recover_cv = s.design.hull.ship_class == ShipClass::CV
                    && s.flight_deck_damaged_turns == 0
                    && !s.fire_zones[FireZone::Superstructure.index()]
                    && !s.fire_zones[FireZone::Midships.index()]
                    && !s.smoke_active
                    && s.fire_stacks < 4
                    && matches!(s.telegraph, Telegraph::Slow | Telegraph::Half | Telegraph::Full)
                    && s.pending_turn.is_none()
                    && s.turning_cooldown_pulses == 0
                    && s.collision_stun_pulses == 0;
                let can_recover_fp = s.fire_stacks < 4
                    && s.flight_deck_damaged_turns == 0
                    && !s.catapult_destroyed()
                    && matches!(s.telegraph, Telegraph::Stop | Telegraph::Slow | Telegraph::Half)
                    && s.pending_turn.is_none()
                    && s.turning_cooldown_pulses == 0
                    && s.collision_stun_pulses == 0;
                (
                    s.id,
                    (
                        s.side,
                        s.pos,
                        s.facing,
                        s.speed_hex,
                        can_recover_cv,
                        can_recover_fp,
                        s.fire_stacks,
                    ),
                )
            })
            .collect();

        let known_sunk_ships: BTreeSet<u32> = self
            .state
            .ships
            .iter()
            .filter(|s| !s.alive && s.sunk_spotted_by_enemy)
            .map(|s| s.id)
            .collect();

        let ship_primary_targets: BTreeMap<u32, Option<u32>> = self
            .state
            .ships
            .iter()
            .filter(|s| s.alive && !s.disengaged)
            .map(|s| (s.id, s.primary_target))
            .collect();

        // FoW-safe list of spotted enemy positions/classes per observing side for avoidance and retargeting.
        let spotted_enemy_ships: [Vec<(u32, Hex, ShipClass)>; 2] = [
            self.state
                .ships
                .iter()
                .filter(|s| {
                    s.side == 1
                        && s.alive
                        && !s.disengaged
                        && self.state.intel[0]
                            .get(&s.id)
                            .copied()
                            .unwrap_or(DetectionTier::Undetected)
                            == DetectionTier::Tier2Spotted
                })
                .map(|s| (s.id, s.pos, s.design.hull.ship_class))
                .collect(),
            self.state
                .ships
                .iter()
                .filter(|s| {
                    s.side == 0
                        && s.alive
                        && !s.disengaged
                        && self.state.intel[1]
                            .get(&s.id)
                            .copied()
                            .unwrap_or(DetectionTier::Undetected)
                            == DetectionTier::Tier2Spotted
                })
                .map(|s| (s.id, s.pos, s.design.hull.ship_class))
                .collect(),
        ];
        let spotted_enemies_for_side: [Vec<Hex>; 2] = [
            spotted_enemy_ships[0].iter().map(|e| e.1).collect(),
            spotted_enemy_ships[1].iter().map(|e| e.1).collect(),
        ];

        struct AirLogEntry {
            kind: &'static str,
            msg: String,
            sid: Option<u32>,
            tid: Option<u32>,
            vis: Option<usize>,
            payload: LogEventPayload,
        }
        let mut recovered_carrier: Vec<(u32, u32, AirKind, usize)> = Vec::new();
        let mut recovered_floatplanes: Vec<(u32, u32, usize)> = Vec::new();
        let mut torp_drops: Vec<(usize, u32, Hex, Dir12, u8, bool)> = Vec::new();
        let mut air_logs: Vec<AirLogEntry> = Vec::new();
        let mut engaged_attack_aa: BTreeSet<u32> = BTreeSet::new();
        let map_w = self.state.map_width;
        let map_h = self.state.map_height;
        let terrain_snap = self.state.terrain.clone();
        let cur_weather = self.state.weather;
        let cur_time = self.state.time_of_day;

        // Snapshot active flights & friendly sensor positions before movement for CAP detection.
        let active_flights_snap: Vec<(u32, usize, Hex, AirKind)> = self
            .state
            .flights
            .iter()
            .filter(|f| f.active)
            .map(|f| (f.id, f.owner_side, f.pos, f.kind))
            .collect();
        let friendly_ship_positions: [Vec<Hex>; 2] = [
            ship_pos_map
                .values()
                .filter(|v| v.0 == 0)
                .map(|v| v.1)
                .collect(),
            ship_pos_map
                .values()
                .filter(|v| v.0 == 1)
                .map(|v| v.1)
                .collect(),
        ];

        // (a) Move all active flights & check mid-pulse RTB recovery
        for f in &mut self.state.flights {
            if !f.active {
                continue;
            }
            let mut cap_pursuit_dest: Option<(Hex, Hex)> = None; // (enemy_pos, anchor)
            let mut attack_target_info: Option<(Hex, Facing, u8)> = None;
            let dest = match &mut f.mission {
                AirMission::SectorRecon { center } => {
                    f.last_known_dest = *center;
                    *center
                }
                AirMission::FighterIntercept {
                    center,
                    escort_ship_id,
                } => {
                    let anchor = if let Some(eid) = *escort_ship_id {
                        if let Some(&(_, epos, _, _, _, _, _)) =
                            ship_pos_map.get(&eid).filter(|v| v.0 == f.owner_side)
                        {
                            *center = epos;
                            epos
                        } else {
                            // Escorted ship sunk or disengaged -> hold last position
                            *escort_ship_id = None;
                            *center
                        }
                    } else {
                        *center
                    };
                    f.last_known_dest = anchor;
                    // Scan 5-hex CAP zone for enemy flights detected <= 6 hexes from any friendly ship or active flight.
                    let owner = f.owner_side;
                    let best_enemy = active_flights_snap
                        .iter()
                        .filter(|&&(_, eside, epos, _)| {
                            if eside == owner || epos.distance(anchor) > 5 {
                                return false;
                            }
                            let near_ship = friendly_ship_positions[owner]
                                .iter()
                                .any(|sp| sp.distance(epos) <= 6);
                            let near_flight = active_flights_snap.iter().any(|&(_, fside, fpos, _)| {
                                fside == owner && fpos.distance(epos) <= 6
                            });
                            near_ship || near_flight
                        })
                        .min_by_key(|&&(eid, _, epos, ekind)| {
                            let prio = match ekind {
                                AirKind::Torpedo => 0u8,
                                AirKind::Recon => 1u8,
                                AirKind::Fighter => 2u8,
                            };
                            (prio, epos.distance(f.pos), eid)
                        })
                        .map(|&(_, _, epos, _)| epos);
                    if let Some(ep) = best_enemy {
                        cap_pursuit_dest = Some((ep, anchor));
                    }
                    anchor
                }
                AirMission::ArtillerySpotting {
                    target_ship_id,
                    spot_for_ship_id,
                } => {
                    let old_tid = *target_ship_id;
                    let spotted = self.state.intel[f.owner_side]
                        .get(&old_tid)
                        .copied()
                        .unwrap_or(DetectionTier::Undetected)
                        == DetectionTier::Tier2Spotted;
                    if spotted {
                        if let Some(&(_, pos, _, _, _, _, _)) = ship_pos_map.get(&old_tid) {
                            f.last_known_dest = pos;
                        }
                    }
                    // Mid-turn: only retarget/RTB when target is known sunk; otherwise orbit last_known_dest until EoT.
                    if known_sunk_ships.contains(&old_tid) {
                        let ben_id = if f.is_floatplane {
                            f.home_ship_id
                        } else {
                            spot_for_ship_id.unwrap_or(f.home_ship_id)
                        };
                        let ben_primary = ship_primary_targets
                            .get(&ben_id)
                            .copied()
                            .flatten()
                            .filter(|&ptid| ptid != old_tid)
                            .and_then(|ptid| {
                                spotted_enemy_ships[f.owner_side]
                                    .iter()
                                    .find(|e| e.0 == ptid)
                                    .copied()
                            });
                        let fallback = ben_primary.or_else(|| {
                            spotted_enemy_ships[f.owner_side]
                                .iter()
                                .filter(|e| e.0 != old_tid && e.1.distance(f.pos) <= 10)
                                .min_by_key(|e| (e.1.distance(f.pos), e.0))
                                .copied()
                        });
                        if let Some((new_tid, new_pos, _)) = fallback {
                            *target_ship_id = new_tid;
                            f.last_known_dest = new_pos;
                            new_pos
                        } else {
                            f.mission = AirMission::ReturnToCarrier;
                            ship_pos_map
                                .get(&f.home_ship_id)
                                .map(|&(_, pos, _, _, _, _, _)| pos)
                                .unwrap_or(f.pos)
                        }
                    } else {
                        f.last_known_dest
                    }
                }
                AirMission::TorpedoHarassment { target_ship_id } => {
                    let old_tid = *target_ship_id;
                    let spotted = self.state.intel[f.owner_side]
                        .get(&old_tid)
                        .copied()
                        .unwrap_or(DetectionTier::Undetected)
                        == DetectionTier::Tier2Spotted;
                    if spotted {
                        if let Some(&(_, pos, facing, spd, _, _, _)) = ship_pos_map.get(&old_tid) {
                            f.last_known_dest = pos;
                            attack_target_info = Some((pos, facing, spd));
                        }
                    }
                    let target_gone = !f.torpedo_loaded
                        || known_sunk_ships.contains(&old_tid)
                        || ((!spotted || !ship_pos_map.contains_key(&old_tid))
                            && f.pos.distance(f.last_known_dest) <= 2);
                    if target_gone {
                        let new_tgt = if f.torpedo_loaded {
                            spotted_enemy_ships[f.owner_side]
                                .iter()
                                .filter(|e| e.0 != old_tid && e.1.distance(f.pos) <= 10)
                                .min_by_key(|e| {
                                    let prio = match e.2 {
                                        ShipClass::BB | ShipClass::BC | ShipClass::CV => 0u8,
                                        ShipClass::CA => 1u8,
                                        ShipClass::CL => 2u8,
                                        _ => 3u8,
                                    };
                                    (prio, e.1.distance(f.pos), e.0)
                                })
                                .copied()
                        } else {
                            None
                        };
                        if let Some((new_tid, new_pos, _)) = new_tgt {
                            *target_ship_id = new_tid;
                            f.last_known_dest = new_pos;
                            if let Some(&(_, pos, facing, spd, _, _, _)) = ship_pos_map.get(&new_tid)
                            {
                                attack_target_info = Some((pos, facing, spd));
                            }
                            new_pos
                        } else {
                            attack_target_info = None;
                            f.mission = AirMission::ReturnToCarrier;
                            ship_pos_map
                                .get(&f.home_ship_id)
                                .map(|&(_, pos, _, _, _, _, _)| pos)
                                .unwrap_or(f.pos)
                        }
                    } else {
                        f.last_known_dest
                    }
                }
                AirMission::ReturnToCarrier => ship_pos_map
                    .get(&f.home_ship_id)
                    .map(|&(_, pos, _, _, _, _, _)| pos)
                    .unwrap_or(f.pos),
            };

            let is_rtb = matches!(f.mission, AirMission::ReturnToCarrier);
            let is_attack_run = matches!(f.mission, AirMission::TorpedoHarassment { .. });
            let is_spotting_tracked = matches!(f.mission, AirMission::ArtillerySpotting { .. });

            let steps = f.steps_on_pulse(pulse);
            if let Some((pdest, anchor)) = cap_pursuit_dest {
                let allow_inner_aa = pdest.distance(anchor) <= 3;
                Self::step_flight_avoiding_enemies(
                    f,
                    pdest,
                    steps,
                    &spotted_enemies_for_side[f.owner_side],
                    map_w,
                    map_h,
                    false,
                    false,
                    allow_inner_aa,
                );
            } else if is_attack_run {
                if let Some((tpos, tfacing, tspeed)) = attack_target_info {
                    Self::step_torpedo_attack_run(
                        f,
                        tpos,
                        tfacing,
                        tspeed,
                        pulse,
                        steps,
                        map_w,
                        map_h,
                        &terrain_snap,
                    );
                } else {
                    f.step_toward(dest, steps);
                }
            } else {
                Self::step_flight_avoiding_enemies(
                    f,
                    dest,
                    steps,
                    &spotted_enemies_for_side[f.owner_side],
                    map_w,
                    map_h,
                    is_rtb,
                    is_spotting_tracked,
                    false,
                );
            }

            // Recovery check on ReturnToCarrier
            if is_rtb {
                let can_fly =
                    AirFlight::can_operate_in(cur_weather, cur_time, f.kind, f.is_floatplane);
                if let Some(&(_, home_pos, _, _, can_recover_cv, can_recover_fp, fire_stacks)) =
                    ship_pos_map.get(&f.home_ship_id)
                {
                    if f.pos == home_pos && can_fly {
                        if f.is_floatplane {
                            if can_recover_fp && f.strength > 0 {
                                f.active = false;
                                recovered_floatplanes.push((f.home_ship_id, f.id, f.owner_side));
                            }
                        } else if can_recover_cv && fire_stacks < 4 && f.strength > 0 {
                            f.active = false;
                            recovered_carrier.push((f.home_ship_id, f.id, f.kind, f.owner_side));
                        }
                    }
                } else if f.endurance_turns == 0 {
                    f.active = false;
                    air_logs.push(AirLogEntry {
                        kind: "flight_lost",
                        msg: format!("Flight #{} lost (home ship unavailable)", f.id),
                        sid: Some(f.home_ship_id),
                        tid: Some(f.id),
                        vis: Some(f.owner_side),
                        payload: LogEventPayload::FlightLost {
                            ship_id: Some(f.home_ship_id),
                            flight_id: f.id,
                            is_floatplane: f.is_floatplane,
                            reason: "no_home".into(),
                        },
                    });
                }
            }
        }

        // (b) Fighter Intercept engagement (runs BEFORE TorpedoHarassment AA & drops; re-checks live fighter state)
        let fighter_indices: Vec<usize> = self
            .state
            .flights
            .iter()
            .enumerate()
            .filter(|(_, f)| {
                f.active
                    && f.strength > 0
                    && f.kind == AirKind::Fighter
                    && matches!(f.mission, AirMission::FighterIntercept { .. })
            })
            .map(|(i, _)| i)
            .collect();

        for fidx in fighter_indices {
            let (fid, fside, fpos, fstr, f_active) = {
                let ff = &self.state.flights[fidx];
                (ff.id, ff.owner_side, ff.pos, ff.strength, ff.active)
            };
            if !f_active
                || fstr == 0
                || !matches!(
                    self.state.flights[fidx].mission,
                    AirMission::FighterIntercept { .. }
                )
            {
                continue;
            }
            let best_idx = self
                .state
                .flights
                .iter()
                .enumerate()
                .filter(|(_, t)| t.active && t.owner_side != fside && t.pos.distance(fpos) <= 2)
                .min_by_key(|(_, t)| {
                    let prio = match t.kind {
                        AirKind::Torpedo => 0u8,
                        AirKind::Recon => 1u8,
                        AirKind::Fighter => 2u8,
                    };
                    (prio, t.pos.distance(fpos), t.id)
                })
                .map(|(idx, _)| idx);
            if let Some(tidx) = best_idx {
                let target = &mut self.state.flights[tidx];
                let hit_p = (0.28 + fstr as f64 * 0.12).clamp(0.25, 0.75);
                if self.rng.chance(hit_p) {
                    target.strength = target.strength.saturating_sub(1);
                    if target.strength == 0 {
                        target.active = false;
                        air_logs.push(AirLogEntry {
                            kind: "fighter_shot_down_flight",
                            msg: format!(
                                "Fighter flight #{fid} shot down enemy flight #{}",
                                target.id
                            ),
                            sid: Some(fid),
                            tid: Some(target.id),
                            vis: None,
                            payload: LogEventPayload::FighterShotDownFlight {
                                fighter_id: fid,
                                target_flight_id: target.id,
                            },
                        });
                    } else if target.kind != AirKind::Fighter {
                        // Force enemy recon/torpedo flight to abort mission and RTB; damaged fighters stay on CAP.
                        target.torpedo_loaded = false;
                        target.mission = AirMission::ReturnToCarrier;
                        air_logs.push(AirLogEntry {
                            kind: "fighter_drove_off_flight",
                            msg: format!(
                                "Fighter flight #{fid} drove off enemy flight #{}",
                                target.id
                            ),
                            sid: Some(fid),
                            tid: Some(target.id),
                            vis: None,
                            payload: LogEventPayload::FighterDroveOffFlight {
                                fighter_id: fid,
                                target_flight_id: target.id,
                            },
                        });
                    }
                }
            }
        }

        // Snapshot live surviving CAP zones after movement & intercept
        let mut active_cap_zones: [Vec<(Hex, Hex)>; 2] = [Vec::new(), Vec::new()];
        for f in &self.state.flights {
            if !f.active || f.kind != AirKind::Fighter {
                continue;
            }
            if let AirMission::FighterIntercept {
                center,
                escort_ship_id,
            } = f.mission
            {
                let anchor = escort_ship_id
                    .and_then(|eid| {
                        ship_pos_map
                            .get(&eid)
                            .filter(|v| v.0 == f.owner_side)
                            .map(|v| v.1)
                    })
                    .unwrap_or(center);
                active_cap_zones[f.owner_side].push((f.pos, anchor));
            }
        }

        // (c) Torpedo Harassment attack run AA & torpedo drops (killed/driven-off bombers drop nothing)
        for f in &mut self.state.flights {
            if !f.active || !f.torpedo_loaded {
                continue;
            }
            if let AirMission::TorpedoHarassment { target_ship_id } = f.mission {
                let spotted = self.state.intel[f.owner_side]
                    .get(&target_ship_id)
                    .copied()
                    .unwrap_or(DetectionTier::Undetected)
                    == DetectionTier::Tier2Spotted;
                if spotted {
                    if let Some(&(_, tpos, tfacing, tspeed, _, _, _)) =
                        ship_pos_map.get(&target_ship_id)
                    {
                        let d_tgt = f.pos.distance(tpos);
                        let flight_in_squall = self.state.mist.is_in_squall(f.pos);
                        let tgt_in_squall = self.state.mist.is_in_squall(tpos);
                        if (1..=2).contains(&d_tgt) && !tgt_in_squall && !flight_in_squall {
                            engaged_attack_aa.insert(f.id);
                            let (eff_aa, credit_opt) = Self::weighted_aa_at(
                                f.pos,
                                f.owner_side,
                                flight_in_squall,
                                &ship_aa_map,
                            );
                            let credit_id = credit_opt.unwrap_or(target_ship_id);
                            let shootdown_p = (eff_aa * 0.045).clamp(0.0, 0.72);
                            if self.rng.chance(shootdown_p) {
                                f.strength = f.strength.saturating_sub(1);
                                if f.strength == 0 {
                                    f.active = false;
                                    air_logs.push(AirLogEntry {
                                        kind: "air_shot_down_by_aa",
                                        msg: format!(
                                            "Torpedo flight #{} shot down by AA fire",
                                            f.id
                                        ),
                                        sid: Some(f.id),
                                        tid: Some(credit_id),
                                        vis: None,
                                        payload: LogEventPayload::AirShotDownByAa {
                                            flight_id: f.id,
                                            target_ship_id: credit_id,
                                            is_floatplane: false,
                                        },
                                    });
                                    continue;
                                } else {
                                    air_logs.push(AirLogEntry {
                                        kind: "air_damaged_by_aa",
                                        msg: format!(
                                            "Torpedo flight #{} damaged by AA fire",
                                            f.id
                                        ),
                                        sid: Some(f.id),
                                        tid: Some(credit_id),
                                        vis: None,
                                        payload: LogEventPayload::AirDamagedByAa {
                                            flight_id: f.id,
                                            target_ship_id: credit_id,
                                            is_floatplane: false,
                                        },
                                    });
                                }
                            }
                            let cap_suppressed = active_cap_zones[1 - f.owner_side]
                                .iter()
                                .any(|&(cap_pos, anchor)| {
                                    cap_pos.distance(f.pos) <= 5
                                        || (cap_pos.distance(anchor) <= 5
                                            && (f.pos.distance(anchor) <= 5
                                                || tpos.distance(anchor) <= 5))
                                });
                            let repel_p = (eff_aa * 0.032
                                + if cap_suppressed { 0.25 } else { 0.0 })
                            .clamp(0.0, 0.80);
                            if self.rng.chance(repel_p) {
                                f.torpedo_loaded = false;
                                f.mission = AirMission::ReturnToCarrier;
                                air_logs.push(AirLogEntry {
                                    kind: "air_repelled_by_aa",
                                    msg: format!("Torpedo flight #{} repelled by AA fire", f.id),
                                    sid: Some(f.id),
                                    tid: Some(credit_id),
                                    vis: None,
                                    payload: LogEventPayload::AirRepelledByAa {
                                        flight_id: f.id,
                                        target_ship_id: credit_id,
                                        is_floatplane: false,
                                    },
                                });
                            } else {
                                let aim_hex = Self::compute_aerial_torpedo_lead_hex(
                                    f.pos,
                                    tpos,
                                    tfacing,
                                    tspeed,
                                    pulse,
                                    map_w,
                                    map_h,
                                    &terrain_snap,
                                );
                                let drop_dir = if f.pos != aim_hex {
                                    Dir12::from_bearing(f.pos, aim_hex)
                                } else {
                                    Dir12::from_bearing(f.pos, tpos)
                                };
                                torp_drops.push((
                                    f.owner_side,
                                    f.id,
                                    f.pos,
                                    drop_dir,
                                    f.strength,
                                    cap_suppressed,
                                ));
                                f.torpedo_loaded = false;
                                f.mission = AirMission::ReturnToCarrier;
                            }
                        }
                    }
                }
            }
        }

        // (d) Ambient AA on even pulses (P2, P4, P6) for all active flights <= 4 hexes
        if pulse % 2 == 0 {
            for f in &mut self.state.flights {
                if !f.active || engaged_attack_aa.contains(&f.id) {
                    continue;
                }
                let flight_in_squall = self.state.mist.is_in_squall(f.pos);
                let (eff_aa, credit_opt) =
                    Self::weighted_aa_at(f.pos, f.owner_side, flight_in_squall, &ship_aa_map);
                let Some(credit_id) = credit_opt else {
                    continue;
                };
                if eff_aa <= 0.0 {
                    continue;
                }
                let hit_p = (eff_aa * 0.018).clamp(0.0, 0.55);
                if self.rng.chance(hit_p) {
                    f.strength = f.strength.saturating_sub(1);
                    if f.strength == 0 {
                        f.active = false;
                        air_logs.push(AirLogEntry {
                            kind: "air_shot_down_by_aa",
                            msg: format!("Flight #{} shot down by AA fire", f.id),
                            sid: Some(f.id),
                            tid: Some(credit_id),
                            vis: None,
                            payload: LogEventPayload::AirShotDownByAa {
                                flight_id: f.id,
                                target_ship_id: credit_id,
                                is_floatplane: f.is_floatplane,
                            },
                        });
                    } else if f.is_floatplane {
                        // First hit on floatplane (2 -> 1 HP): damaged & forced RTB (auto-recoverable)
                        f.mission = AirMission::ReturnToCarrier;
                        air_logs.push(AirLogEntry {
                            kind: "air_damaged_by_aa",
                            msg: format!("Floatplane #{} damaged by AA fire, returning", f.id),
                            sid: Some(f.id),
                            tid: Some(credit_id),
                            vis: None,
                            payload: LogEventPayload::AirDamagedByAa {
                                flight_id: f.id,
                                target_ship_id: credit_id,
                                is_floatplane: true,
                            },
                        });
                    } else {
                        air_logs.push(AirLogEntry {
                            kind: "air_damaged_by_aa",
                            msg: format!("Flight #{} damaged by AA fire", f.id),
                            sid: Some(f.id),
                            tid: Some(credit_id),
                            vis: None,
                            payload: LogEventPayload::AirDamagedByAa {
                                flight_id: f.id,
                                target_ship_id: credit_id,
                                is_floatplane: false,
                            },
                        });
                        if f.kind != AirKind::Fighter
                            && !matches!(f.mission, AirMission::ReturnToCarrier)
                            && self.rng.chance((eff_aa * 0.025).clamp(0.0, 0.50))
                        {
                            f.torpedo_loaded = false;
                            f.mission = AirMission::ReturnToCarrier;
                            air_logs.push(AirLogEntry {
                                kind: "air_repelled_by_aa",
                                msg: format!("Flight #{} repelled by AA fire", f.id),
                                sid: Some(f.id),
                                tid: Some(credit_id),
                                vis: None,
                                payload: LogEventPayload::AirRepelledByAa {
                                    flight_id: f.id,
                                    target_ship_id: credit_id,
                                    is_floatplane: false,
                                },
                            });
                        }
                    }
                }
            }
        }

        // Queue carrier & floatplane rearming (unified 1 full turn -> push 2 mid-pulse)
        for (home_id, fid, kind, owner_side) in recovered_carrier {
            if let Some(s) = self.state.ships.iter_mut().find(|s| s.id == home_id && s.alive) {
                s.rearming_flights.push((kind, 2));
            }
            air_logs.push(AirLogEntry {
                kind: "flight_recovered",
                msg: format!("Carrier flight #{fid} recovered by ship #{home_id}"),
                sid: Some(home_id),
                tid: Some(fid),
                vis: Some(owner_side),
                payload: LogEventPayload::FlightRecovered {
                    ship_id: home_id,
                    flight_id: fid,
                    is_floatplane: false,
                },
            });
        }
        for (home_id, fid, owner_side) in recovered_floatplanes {
            if let Some(s) = self.state.ships.iter_mut().find(|s| s.id == home_id && s.alive) {
                s.rearming_floatplanes.push(2);
            }
            air_logs.push(AirLogEntry {
                kind: "flight_recovered",
                msg: format!("Floatplane #{fid} recovered by ship #{home_id}"),
                sid: Some(home_id),
                tid: Some(fid),
                vis: Some(owner_side),
                payload: LogEventPayload::FlightRecovered {
                    ship_id: home_id,
                    flight_id: fid,
                    is_floatplane: true,
                },
            });
        }

        // Spawn aerial torpedoes
        for (side, fid, pos, dir, strength, cap_suppressed) in torp_drops {
            self.spawn_aerial_torpedo(side, fid, pos, dir, strength, pulse, cap_suppressed);
        }

        for entry in air_logs {
            self.log_event(
                pulse,
                entry.kind,
                entry.msg,
                entry.sid,
                entry.tid,
                "",
                entry.vis,
                Some(entry.payload),
            );
        }
    }

    pub(crate) fn refresh_spotting(&mut self, pulse: u8, emit_interrupts: bool, tick_flash: bool) {
        let wm = combined_weather_modifiers(self.state.weather, self.state.time_of_day);

        for obs_side in 0..2 {
            let tgt_side = 1 - obs_side;
            let live_enemy_ids: BTreeSet<u32> = self
                .state
                .ships
                .iter()
                .filter(|s| s.side == tgt_side && s.alive && !s.disengaged)
                .map(|s| s.id)
                .collect();
            self.state.intel[obs_side].retain(|id, _| live_enemy_ids.contains(id));

            let obs_positions: Vec<Hex> = self
                .state
                .ships
                .iter()
                .filter(|s| s.side == obs_side && s.alive && !s.disengaged)
                .map(|s| s.pos)
                .collect();
            // Only active non-RTB Recon flights perform full aerial recon spotting.
            let air_positions: Vec<(Hex, u32)> = self
                .state
                .flights
                .iter()
                .filter(|f| {
                    f.active
                        && f.owner_side == obs_side
                        && f.kind == AirKind::Recon
                        && !matches!(f.mission, AirMission::ReturnToCarrier)
                })
                .map(|f| (f.pos, f.recon_radius))
                .collect();
            let artillery_spotters: Vec<(Hex, u32)> = self
                .state
                .flights
                .iter()
                .filter_map(|f| {
                    if f.active && f.owner_side == obs_side {
                        f.active_artillery_spot().map(|(tid, _)| (f.pos, tid))
                    } else {
                        None
                    }
                })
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
                            fired_recently: s.fired_flash_pulses > 0 || s.fired_recently,
                            fire_stacks: s.fire_stacks,
                            is_flank_speed: s.telegraph == Telegraph::Flank,
                            is_illuminated: s.illuminated_turns > 0,
                            searchlight_on: s.searchlight_on,
                        },
                    )
                })
                .collect();

            for (eid, eclass, info) in enemy_infos {
                let prev = self.state.intel[obs_side]
                    .get(&eid)
                    .copied()
                    .unwrap_or(DetectionTier::Undetected);
                let mut surface_best = DetectionTier::Undetected;
                for op in &obs_positions {
                    let t = detect_from_ship_in(
                        *op,
                        info,
                        self.state.weather,
                        self.state.time_of_day,
                        &self.state.mist,
                        &self.state.terrain,
                    );
                    if t > surface_best {
                        surface_best = t;
                    }
                }
                let mut best = surface_best;
                let mut spotted_by_air = false;
                let beacon = info.fired_recently
                    || info.fire_stacks >= 2
                    || info.is_illuminated
                    || info.searchlight_on;
                let target_in_squall = self.state.mist.is_in_squall(info.pos);
                for (ap, ar) in &air_positions {
                    let in_squall = self.state.mist.is_in_squall(*ap) || target_in_squall;
                    if detect_from_aircraft_in(
                        *ap,
                        info.pos,
                        *ar,
                        self.state.weather,
                        self.state.time_of_day,
                        info.size_spot_mod,
                        beacon,
                        in_squall,
                    ) {
                        best = DetectionTier::Tier2Spotted;
                        spotted_by_air = true;
                        break;
                    }
                }
                if !spotted_by_air && wm.air_recon_mult > 0.0 {
                    for (ap, tid) in &artillery_spotters {
                        if *tid != eid {
                            continue;
                        }
                        let in_squall = self.state.mist.is_in_squall(*ap) || target_in_squall;
                        if detect_from_aircraft_in(
                            *ap,
                            info.pos,
                            3,
                            self.state.weather,
                            self.state.time_of_day,
                            info.size_spot_mod,
                            beacon,
                            in_squall,
                        ) {
                            best = DetectionTier::Tier2Spotted;
                            spotted_by_air = true;
                            break;
                        }
                    }
                }

                self.state.intel[obs_side].insert(eid, best);

                // Lazy unseen-turn straddle halving: apply pending turn penalty when regaining Tier2Spotted.
                if best == DetectionTier::Tier2Spotted {
                    let pending_halve = self
                        .state
                        .ships
                        .iter_mut()
                        .find(|s| s.id == eid)
                        .map(|s| {
                            let p = s.unseen_turn_pending_halve[obs_side];
                            s.unseen_turn_pending_halve[obs_side] = false;
                            p
                        })
                        .unwrap_or(false);
                    if pending_halve {
                        for s in &mut self.state.ships {
                            if s.alive
                                && !s.disengaged
                                && s.side == obs_side
                                && (s.primary_target == Some(eid)
                                    || s.straddle_target == Some(eid))
                            {
                                s.straddle_bonus *= 0.5;
                            }
                        }
                    }
                }

                if emit_interrupts {
                    // Tier 1 Cue CP: only once per newly cued enemy not already Tier 2 spotted (no flickering farm)
                    if best == DetectionTier::Tier1Cue
                        && !self.state.sides[obs_side].cued_ships_ever.contains_key(&eid)
                        && !self.state.sides[obs_side].spotted_ships_ever.contains_key(&eid)
                        && !self.state.sides[obs_side].cue_cp_used_turn
                    {
                        self.state.sides[obs_side].cued_ships_ever.insert(eid, true);
                        self.state.sides[obs_side].cue_cp_used_turn = true;
                        self.grant_cp_with_reason(
                            pulse,
                            obs_side,
                            1,
                            CpChangeReason::IntelSpotting,
                            true,
                        );
                    }

                    // Tier 2 first sighting (also handles Turn 1 P1 when Turn 0 Clear spotting already saw it!)
                    let first_ever = !self.state.sides[obs_side]
                        .spotted_ships_ever
                        .contains_key(&eid);
                    if best == DetectionTier::Tier2Spotted
                        && (prev != DetectionTier::Tier2Spotted || first_ever)
                    {
                        if first_ever {
                            self.state.sides[obs_side]
                                .spotted_ships_ever
                                .insert(eid, true);
                            if eclass.is_capital_or_cv() {
                                self.grant_cp_with_reason(
                                    pulse,
                                    obs_side,
                                    1,
                                    CpChangeReason::IntelSpotting,
                                    true,
                                );
                            }
                        }
                        if (prev != DetectionTier::Tier2Spotted || first_ever)
                            && self.state.new_spotted_this_turn[obs_side].insert(eid)
                        {
                            push_trigger_dedup(
                                &mut self.state.last_interrupt_triggers[obs_side],
                                InterruptTrigger::NewEnemySpotted {
                                    enemy_ship_id: eid,
                                    class: eclass,
                                },
                            );
                        }
                    }

                    // Air-spot CP only when discovering a ship NOT already surface-spotted (Ch. 02 L57)
                    if spotted_by_air
                        && surface_best != DetectionTier::Tier2Spotted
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
                            self.grant_cp_with_reason(
                                pulse,
                                obs_side,
                                1,
                                CpChangeReason::IntelSpotting,
                                true,
                            );
                        }
                    }
                }
            }

            // Torpedo wake detection (interrupts & CP bonuses deduplicated per salvo_id)
            let mut newly_spotted_torps: Vec<(u32, u32, bool)> = Vec::new();
            for t in &mut self.state.torpedoes {
                if !t.active || t.owner_side == obs_side || t.spotted_by[obs_side] {
                    continue;
                }
                let fp = t.footprint();
                let ship_spot_hex = wm.effective_torpedo_spot_ship_hex(t.is_oxygen);
                let air_spot_hex = wm.effective_torpedo_spot_air_hex(t.is_oxygen);
                let by_ship = ship_spot_hex > 0
                    && obs_positions.iter().any(|op| {
                        fp.iter().any(|fh| {
                            op.distance(*fh) <= ship_spot_hex
                                && !self.state.terrain.blocks_surface_los(*op, *fh)
                                && self.state.mist.los_penalty(*op, *fh).is_some()
                        })
                    });
                let by_air = air_spot_hex > 0
                    && air_positions.iter().any(|(ap, _)| {
                        fp.iter()
                            .any(|fh| ap.distance(*fh) <= air_spot_hex)
                    });
                if by_ship || by_air {
                    t.spotted_by[obs_side] = true;
                    t.seed_spotted_trail(obs_side);
                    // Ch. 02 L83: Interrupt triggers when wake is within 3 hexes of any friendly ship
                    let near_friendly = obs_positions
                        .iter()
                        .any(|op| fp.iter().any(|fh| op.distance(*fh) <= 3));
                    newly_spotted_torps.push((t.id, t.salvo_id, near_friendly));
                }
            }
            if pulse > 0 {
                for (tid, salvo_id, near_friendly) in newly_spotted_torps {
                    let key = if salvo_id != 0 { salvo_id } else { tid };
                    if let std::collections::btree_map::Entry::Vacant(e) =
                        self.state.sides[obs_side].spotted_torpedoes_ever.entry(key)
                    {
                        e.insert(true);
                        self.grant_cp_with_reason(
                            pulse,
                            obs_side,
                            1,
                            CpChangeReason::IntelSpotting,
                            true,
                        );
                        if emit_interrupts && near_friendly {
                            push_trigger_dedup(
                                &mut self.state.last_interrupt_triggers[obs_side],
                                InterruptTrigger::TorpedoWakeSpotted { spread_id: tid },
                            );
                        }
                    }
                }
            }
        }

        // Decrement muzzle flash pulse timer only on pre-interrupt pulse tick (lasts current + next pulse)
        if tick_flash && pulse > 0 {
            for s in &mut self.state.ships {
                if s.fired_flash_pulses > 0 {
                    s.fired_flash_pulses -= 1;
                }
                s.fired_recently = s.fired_flash_pulses > 0;
            }
        }
    }

    pub(crate) fn tick_turret_traverse(&mut self) {
        let ship_snap: Vec<ShipState> = self.state.ships.clone();
        for ship in &mut self.state.ships {
            for t in &mut ship.main_turrets {
                if t.status == TurretStatus::Operational && t.traverse_pulses_left > 0 {
                    t.traverse_pulses_left -= 1;
                }
            }
            if !ship.alive
                || ship.disengaged
                || ship.is_merchant
                || ship.dc_boost_this_turn
                || ship.cease_fire_active
                || ship.collision_stun_pulses > 0
                || is_severe_fire_shutdown(ship.fire_stacks)
                || ship.main_turrets.is_empty()
            {
                continue;
            }
            let Ok(gun) = self.reg.gun(&ship.design.main_gun_id) else {
                continue;
            };
            let chosen_tid = ship.primary_target.filter(|&tid| {
                let Some(tgt) = ship_snap
                    .iter()
                    .find(|s| s.id == tid && s.side != ship.side && s.alive && !s.disengaged)
                else {
                    return false;
                };
                let tier = self.state.intel[ship.side]
                    .get(&tid)
                    .copied()
                    .unwrap_or(DetectionTier::Undetected);
                if tier != DetectionTier::Tier2Spotted {
                    return false;
                }
                let d = ship.pos.distance(tgt.pos);
                if d == 0 || d > gun.max_range_hex {
                    return false;
                }
                match self.state.terrain.gunnery_line(ship.pos, tgt.pos) {
                    GunneryLineResult::BlockedByHighIsland => return false,
                    GunneryLineResult::LowIslandIndirect
                        if ship.design.hull.ship_class == ShipClass::DD =>
                    {
                        return false;
                    }
                    _ => {}
                }
                true
            });
            let Some(tid) = chosen_tid else {
                continue;
            };
            let Some(tgt) = ship_snap.iter().find(|s| s.id == tid) else {
                continue;
            };
            let arc = FiringArc::from_relative(ship.facing, ship.pos.bearing_to(tgt.pos));
            let desired = TurretTrainedSide::from_arc(arc);
            for t in &mut ship.main_turrets {
                if t.status == TurretStatus::Operational
                    && t.mount.can_fire_arc(arc)
                    && t.trained_side != desired
                {
                    let delay = traverse_delay_pulses(gun.caliber_mm, t.trained_side, desired);
                    t.trained_side = desired;
                    if delay > 0 {
                        t.traverse_pulses_left = t.traverse_pulses_left.max(delay);
                    }
                }
            }
        }
    }

    pub(crate) fn resolve_gunnery(&mut self, pulse: u8) {
        let wm = combined_weather_modifiers(self.state.weather, self.state.time_of_day);
        let shooters: Vec<ShipState> = self.state.ships.clone();

        // First identify which ships will actually fire main battery this pulse and at whom,
        // and update turn-wide capital target counts so Multi_Ship_Penalty counts across the entire turn.
        let mut planned_main_shots: Vec<(usize, u32, u32, u32, bool, f64)> = Vec::new(); // (idx, tid, range, barrels, air_spotted, indirect_island_pen)

        for (idx, att) in shooters.iter().enumerate() {
            if !att.alive
                || att.disengaged
                || att.is_merchant
                || att.dc_boost_this_turn
                || att.cease_fire_active
                || att.collision_stun_pulses > 0
                || is_severe_fire_shutdown(att.fire_stacks)
                || att.gun_reload_cooldown > 0
            {
                continue;
            }
            let Ok(gun) = self.reg.gun(&att.design.main_gun_id) else {
                continue;
            };
            let Some(group_opt) = main_firing_group_for_pulse(gun.caliber_mm, pulse) else {
                continue;
            };
            let chosen_tid = att.primary_target.filter(|&tid| {
                let Some(tgt) = shooters
                    .iter()
                    .find(|s| s.id == tid && s.side != att.side && s.alive && !s.disengaged)
                else {
                    return false;
                };
                let tier = self.state.intel[att.side]
                    .get(&tid)
                    .copied()
                    .unwrap_or(DetectionTier::Undetected);
                if tier != DetectionTier::Tier2Spotted {
                    return false;
                }
                let range = att.pos.distance(tgt.pos);
                if range == 0 || range > gun.max_range_hex {
                    return false;
                }
                match self.state.terrain.gunnery_line(att.pos, tgt.pos) {
                    GunneryLineResult::BlockedByHighIsland => return false,
                    GunneryLineResult::LowIslandIndirect
                        if att.design.hull.ship_class == ShipClass::DD =>
                    {
                        return false;
                    }
                    _ => {}
                }
                let arc = FiringArc::from_relative(att.facing, att.pos.bearing_to(tgt.pos));
                if att.main_turrets.is_empty() {
                    arc.active_turrets(att.fore_turrets_ok, att.aft_turrets_ok) > 0
                } else {
                    att.main_turrets.iter().any(|t| {
                        t.status == TurretStatus::Operational
                            && t.traverse_pulses_left == 0
                            && t.mount.can_fire_arc(arc)
                            && group_opt.map_or(true, |g| t.id % 2 == g)
                    })
                }
            });
            let Some(tid) = chosen_tid else {
                continue;
            };
            let tgt = shooters.iter().find(|s| s.id == tid).unwrap();
            let range = att.pos.distance(tgt.pos);
            let indirect_pen = match self.state.terrain.gunnery_line(att.pos, tgt.pos) {
                GunneryLineResult::LowIslandIndirect => 0.15,
                _ => 0.0,
            };
            let arc = FiringArc::from_relative(att.facing, att.pos.bearing_to(tgt.pos));
            let barrels = if att.main_turrets.is_empty() {
                arc.active_turrets(att.fore_turrets_ok, att.aft_turrets_ok)
                    * att.design.hull.barrels_per_turret
            } else {
                att.main_turrets
                    .iter()
                    .filter(|t| {
                        t.status == TurretStatus::Operational
                            && t.traverse_pulses_left == 0
                            && t.mount.can_fire_arc(arc)
                            && group_opt.map_or(true, |g| t.id % 2 == g)
                    })
                    .map(|t| t.barrels)
                    .sum()
            };
            if barrels == 0 {
                continue;
            }
            // Ch. 06 L53: Artillery spotting requires air_recon_mult > 0.0 (disabled in DenseFog/Night)
            let air_spotted = wm.air_recon_mult > 0.0
                && self.state.flights.iter().any(|f| {
                    f.active
                        && f.owner_side == att.side
                        && f.active_artillery_spot() == Some((tid, att.id))
                        && f.pos.distance(tgt.pos) <= 4
                });

            if att.design.hull.ship_class.is_capital_or_cv() && !att.concentrated_fire_this_turn {
                self.state
                    .turn_capital_targets
                    .entry(tid)
                    .or_default()
                    .insert(att.id);
            }
            planned_main_shots.push((idx, tid, range, barrels, air_spotted, indirect_pen));
        }

        let mut damage_queue: Vec<(u32, u32, usize, Hex, crate::combat::ShellHitResult)> =
            Vec::new();
        let mut shooters_fired: Vec<(u32, u32, bool, bool, u8)> = Vec::new(); // (sid, tid, air_spotted, tgt_in_light_smoke, reload_turns)
        let mut salvo_events: Vec<(
            u32,
            u32,
            Hex,
            Hex,
            u8,
            u8,
            bool,
            u32,
            Option<ShellType>,
            u8,
            u8,
            u8,
        )> = Vec::new();

        // Resolve main battery salvos
        for (idx, tid, range, barrels, air_spotted, indirect_island_penalty) in planned_main_shots {
            let att = &shooters[idx];
            let tgt = shooters.iter().find(|s| s.id == tid).unwrap();
            let gun = self.reg.gun(&att.design.main_gun_id).unwrap();

            let multi_count = self
                .state
                .turn_capital_targets
                .get(&tid)
                .map(|set| set.len())
                .unwrap_or(0);
            let multi_pen = if att.concentrated_fire_this_turn
                || !att.design.hull.ship_class.is_capital_or_cv()
                || multi_count <= 2
            {
                0.0
            } else {
                (multi_count - 2) as f64 * 0.03
            };

            let radar_active = att.design.has_radar_fc && att.fc_damage_turns == 0;
            let smoke_pen = self
                .state
                .mist
                .smoke_gunnery_penalty(att.pos, tgt.pos, air_spotted)
                + self
                    .state
                    .mist
                    .squall_gunnery_penalty(att.pos, tgt.pos, radar_active);
            let tgt_in_light_smoke = matches!(
                self.state.mist.density_at(tgt.pos),
                Some(CoverDensity::Light)
            );

            let effective_straddle =
                if att.straddle_target == Some(tid) || att.straddle_target.is_none() {
                    att.straddle_bonus
                } else {
                    0.0
                };

            let super_fire_pen = if att.fire_zones[FireZone::Superstructure.index()] {
                0.05
            } else {
                0.0
            };
            let ctx = ShotContext {
                range_hex: range,
                attacker_class: att.design.hull.ship_class,
                target_class: tgt.design.hull.ship_class,
                target_belt_mm: tgt.design.belt_armor_mm,
                target_deck_mm: tgt.design.deck_armor_mm,
                target_turret_mm: tgt.design.turret_armor_mm,
                target_armor_scheme: tgt.design.armor_scheme,
                target_has_fore_turrets: tgt.has_fore_turrets(),
                target_has_aft_turrets: tgt.has_aft_turrets(),
                target_has_loaded_deck_torps: tgt.has_loaded_deck_torpedoes(),
                target_has_oxygen_torps: tgt.design.has_oxygen_torpedoes,
                target_flash_protection: tgt.design.flash_protection,
                target_anti_flash_upgrade: tgt.design.has_anti_flash_upgrade,
                aspect_obliquity_cos: FiringArc::aspect_obliquity_cos(
                    tgt.facing,
                    tgt.pos.bearing_to(att.pos),
                ),
                incoming_aspect_end: incoming_aspect_end(tgt.facing, tgt.pos, att.pos),
                straddle_bonus: effective_straddle,
                air_spot_bonus: if air_spotted { 0.08 } else { 0.0 },
                enhanced_fc: att.design.has_enhanced_fc,
                attacker_radar_fc: att.design.has_radar_fc,
                weather: self.state.weather,
                time_of_day: self.state.time_of_day,
                smoke_acc_penalty: smoke_pen + super_fire_pen,
                indirect_island_penalty,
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
                concentrated_fire: att.concentrated_fire_this_turn,
                target_illuminated: (tgt.illuminated_turns > 0 || tgt.searchlight_on)
                    && self.state.weather != WeatherKind::DenseFog,
                target_midships_burning: tgt.design.hull.ship_class == ShipClass::CV
                    && tgt.fire_zones[FireZone::Midships.index()]
                    && tgt.fire_stacks >= 3,
            };

            shooters_fired.push((att.id, tid, air_spotted, tgt_in_light_smoke, gun.reload_turns));
            let mut volley_hits: u8 = 0;
            let mut volley_shell: Option<ShellType> = None;
            let mut citadels: u8 = 0;
            let mut bounces: u8 = 0;
            let mut overpens: u8 = 0;
            for _ in 0..barrels {
                self.state.stats.shots_fired += 1;
                let res = resolve_shell(&mut self.rng, gun, &ctx);
                if volley_shell.is_none() {
                    volley_shell = Some(res.shell_type);
                }
                if res.hit {
                    volley_hits = volley_hits.saturating_add(1);
                    match res.outcome {
                        crate::ballistics::PenOutcome::CitadelPenetration => {
                            citadels = citadels.saturating_add(1);
                        }
                        crate::ballistics::PenOutcome::BounceOrShatter => {
                            bounces = bounces.saturating_add(1);
                        }
                        crate::ballistics::PenOutcome::Overpenetration => {
                            overpens = overpens.saturating_add(1);
                        }
                        _ => {}
                    }
                    damage_queue.push((att.id, tid, att.side, att.pos, res));
                }
            }
            if barrels > 0 {
                salvo_events.push((
                    att.id,
                    tid,
                    att.pos,
                    tgt.pos,
                    barrels.min(255) as u8,
                    volley_hits,
                    false,
                    gun.caliber_mm.round() as u32,
                    volley_shell,
                    citadels,
                    bounces,
                    overpens,
                ));
            }
        }

        // Resolve independent Port/Starboard secondary batteries on P2, P4, P6 (no AA barrel throttling)
        let mut secondary_shooters: Vec<(u32, Vec<u32>)> = Vec::new();
        if secondary_fires_on_pulse(pulse) {
            for att in &shooters {
                if !att.alive
                    || att.disengaged
                    || att.is_merchant
                    || att.dc_boost_this_turn
                    || att.cease_fire_active
                    || att.collision_stun_pulses > 0
                    || att.secondary_stance == SecondaryStance::HoldFire
                    || is_severe_fire_shutdown(att.fire_stacks)
                    || att.design.hull.secondary_gun_id.is_empty()
                {
                    continue;
                }
                let Ok(sec_gun) = self.reg.gun(&att.design.hull.secondary_gun_id) else {
                    continue;
                };
                let sec_range = secondary_effective_range(sec_gun.caliber_mm, sec_gun.max_range_hex);
                let mut engaged_targets: Vec<u32> = Vec::new();

                for (side, side_barrels) in [
                    (TorpedoSide::Port, att.secondary_battery.port.operational),
                    (
                        TorpedoSide::Starboard,
                        att.secondary_battery.starboard.operational,
                    ),
                ] {
                    if side_barrels == 0 {
                        continue;
                    }
                    let candidates: Vec<&ShipState> = shooters
                        .iter()
                        .filter(|e| {
                            e.side != att.side
                                && e.alive
                                && !e.disengaged
                                && self.state.intel[att.side]
                                    .get(&e.id)
                                    .copied()
                                    .unwrap_or(DetectionTier::Undetected)
                                    == DetectionTier::Tier2Spotted
                                && {
                                    let d = att.pos.distance(e.pos);
                                    d > 0 && d <= sec_range
                                }
                                && self.state.terrain.gunnery_line(att.pos, e.pos)
                                    == GunneryLineResult::Clear
                                && broadside_side_for_dir12(
                                    att.facing,
                                    Dir12::from_bearing(att.pos, e.pos),
                                    false,
                                ) == Some(side)
                        })
                        .collect();
                    let priority_tgt = if att.secondary_stance == SecondaryStance::PriorityTarget {
                        att.secondary_priority_target
                            .and_then(|pid| candidates.iter().copied().find(|e| e.id == pid))
                    } else {
                        None
                    };
                    let chosen = priority_tgt.or_else(|| {
                        candidates.into_iter().min_by_key(|e| {
                            let prio = match e.design.hull.ship_class {
                                ShipClass::DD => 0u32,
                                ShipClass::CL => 1,
                                _ => 2,
                            };
                            (prio, att.pos.distance(e.pos))
                        })
                    });
                    let Some(tgt) = chosen else {
                        continue;
                    };
                    let range = att.pos.distance(tgt.pos);
                    let smoke_pen = self.state.mist.smoke_gunnery_penalty(att.pos, tgt.pos, false)
                        + self.state.mist.squall_gunnery_penalty(att.pos, tgt.pos, false);
                    let sec_super_fire_pen = if att.fire_zones[FireZone::Superstructure.index()] {
                        0.05
                    } else {
                        0.0
                    };
                    let ctx = ShotContext {
                        range_hex: range,
                        attacker_class: att.design.hull.ship_class,
                        target_class: tgt.design.hull.ship_class,
                        target_belt_mm: tgt.design.belt_armor_mm,
                        target_deck_mm: tgt.design.deck_armor_mm,
                        target_turret_mm: tgt.design.turret_armor_mm,
                        target_armor_scheme: tgt.design.armor_scheme,
                        target_has_fore_turrets: tgt.has_fore_turrets(),
                        target_has_aft_turrets: tgt.has_aft_turrets(),
                        target_has_loaded_deck_torps: tgt.has_loaded_deck_torpedoes(),
                        target_has_oxygen_torps: tgt.design.has_oxygen_torpedoes,
                        target_flash_protection: tgt.design.flash_protection,
                        target_anti_flash_upgrade: tgt.design.has_anti_flash_upgrade,
                        aspect_obliquity_cos: FiringArc::aspect_obliquity_cos(
                            tgt.facing,
                            tgt.pos.bearing_to(att.pos),
                        ),
                        incoming_aspect_end: incoming_aspect_end(tgt.facing, tgt.pos, att.pos),
                        straddle_bonus: 0.0,
                        air_spot_bonus: 0.0,
                        enhanced_fc: false,
                        attacker_radar_fc: false,
                        weather: self.state.weather,
                        time_of_day: self.state.time_of_day,
                        smoke_acc_penalty: smoke_pen + sec_super_fire_pen,
                        indirect_island_penalty: 0.0,
                        attacker_turning: att.turning_cooldown_pulses > 0,
                        attacker_flank: att.telegraph == Telegraph::Flank,
                        attacker_fc_damaged: att.fc_damage_turns > 0,
                        crossing_t_bonus: false,
                        multi_ship_penalty: 0.0,
                        target_speed_hex: tgt.speed_hex,
                        shell_pref: ShellPreference::Auto,
                        concentrated_fire: false,
                        target_illuminated: (tgt.illuminated_turns > 0 || tgt.searchlight_on)
                            && self.state.weather != WeatherKind::DenseFog,
                        target_midships_burning: tgt.design.hull.ship_class == ShipClass::CV
                            && tgt.fire_zones[FireZone::Midships.index()]
                            && tgt.fire_stacks >= 3,
                    };
                    if !engaged_targets.contains(&tgt.id) {
                        engaged_targets.push(tgt.id);
                    }
                    let mut sec_hits: u8 = 0;
                    let mut sec_shell: Option<ShellType> = None;
                    let mut sec_cit: u8 = 0;
                    let mut sec_bounce: u8 = 0;
                    let mut sec_over: u8 = 0;
                    for _ in 0..side_barrels {
                        self.state.stats.shots_fired += 1;
                        let res = resolve_shell(&mut self.rng, sec_gun, &ctx);
                        if sec_shell.is_none() {
                            sec_shell = Some(res.shell_type);
                        }
                        if res.hit {
                            sec_hits = sec_hits.saturating_add(1);
                            match res.outcome {
                                crate::ballistics::PenOutcome::CitadelPenetration => {
                                    sec_cit = sec_cit.saturating_add(1);
                                }
                                crate::ballistics::PenOutcome::BounceOrShatter => {
                                    sec_bounce = sec_bounce.saturating_add(1);
                                }
                                crate::ballistics::PenOutcome::Overpenetration => {
                                    sec_over = sec_over.saturating_add(1);
                                }
                                _ => {}
                            }
                            damage_queue.push((att.id, tgt.id, att.side, att.pos, res));
                        }
                    }
                    salvo_events.push((
                        att.id,
                        tgt.id,
                        att.pos,
                        tgt.pos,
                        side_barrels,
                        sec_hits,
                        true,
                        sec_gun.caliber_mm.round() as u32,
                        sec_shell,
                        sec_cit,
                        sec_bounce,
                        sec_over,
                    ));
                }

                if !engaged_targets.is_empty() {
                    secondary_shooters.push((att.id, engaged_targets));
                }
            }
        }

        // Emit structured GunSalvo events for VFX (sanitized per side in view_for)
        for (
            att_id,
            tgt_id,
            att_pos,
            tgt_pos,
            shots,
            hits,
            is_secondary,
            caliber_mm,
            shell_type,
            citadels,
            bounces,
            overpens,
        ) in salvo_events
        {
            self.log_event(
                pulse,
                "gun_salvo",
                format!("Ship #{att_id} fired at #{tgt_id} ({hits}/{shots})"),
                Some(att_id),
                Some(tgt_id),
                if is_secondary { "secondary" } else { "main" },
                None,
                Some(LogEventPayload::GunSalvo {
                    attacker_id: att_id,
                    target_id: tgt_id,
                    attacker_pos: Some(att_pos),
                    target_pos: tgt_pos,
                    shots,
                    hits,
                    is_secondary,
                    caliber_mm,
                    shell_type,
                    citadels,
                    bounces,
                    overpens,
                }),
            );
        }

        // Update straddle bonuses (once per turn!) & firing flash (lasts current + next pulse)
        for (sid, tid, air_spotted, tgt_in_light_smoke, reload_turns) in shooters_fired {
            let mut award_straddle_cp: Option<usize> = None;
            let mut sync_group_straddle: Option<(u32, u32, f64)> = None;
            if let Some(s) = self.state.ships.iter_mut().find(|s| s.id == sid) {
                s.fired_flash_pulses = 2;
                s.fired_recently = true;
                s.last_fired_target = Some(tid);
                if reload_turns > 1 {
                    s.gun_reload_cooldown = reload_turns - 1;
                }
                if s.straddle_target != Some(tid) {
                    s.straddle_bonus = 0.0;
                    s.straddle_target = Some(tid);
                }
                if !s.straddled_this_turn {
                    s.straddled_this_turn = true;
                    let base_step = if s.design.has_enhanced_fc { 0.05 } else { 0.04 };
                    let air_mult = if air_spotted { 2.0 } else { 1.0 };
                    let conc_mult = if s.concentrated_fire_this_turn { 1.10 } else { 1.0 };
                    let step = base_step * air_mult * conc_mult;
                    let prev = s.straddle_bonus;
                    let mut next_bonus = (prev + step).min(0.16);
                    if tgt_in_light_smoke && !air_spotted {
                        next_bonus *= 0.5;
                    }
                    s.straddle_bonus = next_bonus;
                    if let Some(gid) = s.concentrated_fire_group_id {
                        sync_group_straddle = Some((gid, tid, s.straddle_bonus));
                    }
                    if air_spotted && prev < 0.08 && s.straddle_bonus >= 0.08 {
                        award_straddle_cp = Some(s.side);
                    }
                }
            }
            if let Some((gid, tid, bonus)) = sync_group_straddle {
                for other in &mut self.state.ships {
                    if other.alive
                        && !other.disengaged
                        && other.concentrated_fire_group_id == Some(gid)
                    {
                        other.straddle_target = Some(tid);
                        other.straddle_bonus = other.straddle_bonus.max(bonus);
                    }
                }
            }
            if let Some(side) = award_straddle_cp {
                if !self.state.sides[side].straddle_cp_used_turn {
                    self.state.sides[side].straddle_cp_used_turn = true;
                    self.grant_cp_with_reason(
                        pulse,
                        side,
                        1,
                        CpChangeReason::MainStraddle,
                        true,
                    );
                }
            }
        }
        for (sid, targets) in secondary_shooters {
            if let Some(s) = self.state.ships.iter_mut().find(|s| s.id == sid) {
                s.fired_flash_pulses = s.fired_flash_pulses.max(2);
                s.fired_recently = true;
                s.last_secondary_targets = targets;
            }
        }

        // Apply all hits simultaneously
        let mut mag_det_events: Vec<(u32, u32, usize, ShipClass, Hex, f64, String)> = Vec::new();
        let mut boiler_smoke_hexes: Vec<Hex> = Vec::new();
        let mut turret_dmg_events: Vec<(usize, u32, String, bool)> = Vec::new();
        let mut secondary_dmg_events: Vec<(usize, u32, TorpedoSide, bool)> = Vec::new();
        let mut gun_sunk_events: Vec<(u32, usize, ShipClass, String)> = Vec::new();
        let mut extra_crit_logs: Vec<(usize, u32, u32, &'static str, String)> = Vec::new();
        for (att_id, tid, _att_side, att_pos, res) in damage_queue {
            self.state.stats.hits += 1;
            let mut sunk_side: Option<usize> = None;
            let mut sunk_merchant = false;
            if let Some(tgt) = self.state.ships.iter_mut().find(|s| s.id == tid && s.alive) {
                let was_unseen = self.state.intel[tgt.side]
                    .get(&att_id)
                    .copied()
                    .unwrap_or(DetectionTier::Undetected)
                    != DetectionTier::Tier2Spotted;
                if was_unseen {
                    push_trigger_dedup(
                        &mut self.state.last_interrupt_triggers[tgt.side],
                        InterruptTrigger::AmbushedByUnseen {
                            victim_ship_id: tid,
                        },
                    );
                }

                tgt.reconcile_fire_state();
                let prev_fires = tgt.fire_stacks;
                tgt.apply_zone_hit_damage(res.zone, res.structure_dmg);
                tgt.structure = tgt.structure.max(0.0);
                tgt.record_buoyancy_damage(res.buoyancy_dmg, 0.25);
                tgt.buoyancy = tgt.buoyancy.max(0.0);
                tgt.ignite_fire_zone(res.zone.associated_fire_zone(), res.fire_added);

                // Heavy hits or meaningful Superstructure/Midships penetration disable carrier flight decks / catapults
                if tgt.design.hull.ship_class == ShipClass::CV {
                    if res.structure_dmg >= 60.0
                        || (matches!(res.zone, HullZone::Superstructure | HullZone::MidshipsCitadel)
                            && res.structure_dmg >= 25.0)
                    {
                        tgt.flight_deck_damaged_turns = tgt.flight_deck_damaged_turns.max(2);
                    }
                } else if (tgt.design.catapults > 0 || tgt.design.floatplanes > 0)
                    && matches!(res.zone, HullZone::Superstructure | HullZone::MidshipsCitadel)
                    && res.structure_dmg >= 18.0
                    && tgt.zone_hp[HullZone::Superstructure.index()] > 25.0
                {
                    tgt.flight_deck_damaged_turns = tgt.flight_deck_damaged_turns.max(2);
                }

                // Ch. 02 L85: Magazine fire danger warning interrupt when crossing into 3+ fire stacks
                if prev_fires < 3 && tgt.fire_stacks >= 3 {
                    push_trigger_dedup(
                        &mut self.state.last_interrupt_triggers[tgt.side],
                        InterruptTrigger::FireDangerWarning {
                            ship_id: tid,
                            fire_stacks: tgt.fire_stacks,
                        },
                    );
                }

                let mut burned_out_turret = false;
                if let Some(crit) = res.crit {
                    if res.outcome == crate::ballistics::PenOutcome::CitadelPenetration {
                        self.state.stats.citadels += 1;
                    }
                    match crit {
                        CritKind::MagazineDetonation => {
                            tgt.structure = 0.0;
                            tgt.alive = false;
                            tgt.magazine_detonated = true;
                            self.state.stats.magazine_detonations += 1;
                            sunk_side = Some(tgt.side);
                            sunk_merchant = tgt.is_merchant;
                            mag_det_events.push((
                                att_id,
                                tid,
                                tgt.side,
                                tgt.design.hull.ship_class,
                                tgt.pos,
                                tgt.max_structure,
                                tgt.design.name.clone(),
                            ));
                        }
                        CritKind::TurretBurnout => {
                            burned_out_turret = true;
                            let want_fore = res.zone == HullZone::ForeTurrets;
                            if tgt.main_turrets.is_empty() {
                                if want_fore && tgt.fore_turrets_ok > 0 {
                                    tgt.fore_turrets_ok -= 1;
                                } else if !want_fore && tgt.aft_turrets_ok > 0 {
                                    tgt.aft_turrets_ok -= 1;
                                }
                            } else {
                                let matches_zone = |t: &crate::gunnery::MainTurretState| {
                                    if want_fore {
                                        t.counts_as_fore()
                                    } else {
                                        t.counts_as_aft()
                                    }
                                };
                                let op_indices: Vec<usize> = tgt
                                    .main_turrets
                                    .iter()
                                    .enumerate()
                                    .filter(|(_, t)| {
                                        t.status == TurretStatus::Operational && matches_zone(t)
                                    })
                                    .map(|(i, _)| i)
                                    .collect();
                                let candidate_indices = if !op_indices.is_empty() {
                                    op_indices
                                } else {
                                    tgt.main_turrets
                                        .iter()
                                        .enumerate()
                                        .filter(|(_, t)| {
                                            matches!(t.status, TurretStatus::Jammed { .. })
                                                && matches_zone(t)
                                        })
                                        .map(|(i, _)| i)
                                        .collect()
                                };
                                if !candidate_indices.is_empty() {
                                    let pick = candidate_indices[self
                                        .rng
                                        .range_u32(0, (candidate_indices.len() - 1) as u32)
                                        as usize];
                                    let label = tgt.main_turrets[pick].label.clone();
                                    let destroyed = self.rng.chance(0.45);
                                    if destroyed {
                                        tgt.main_turrets[pick].status = TurretStatus::Destroyed;
                                    } else {
                                        tgt.main_turrets[pick].status =
                                            TurretStatus::Jammed { turns_left: 2 };
                                    }
                                    tgt.main_turrets[pick].traverse_pulses_left = 0;
                                    tgt.sync_turret_counts();
                                    turret_dmg_events.push((tgt.side, tid, label, destroyed));
                                }
                            }
                            push_trigger_dedup(
                                &mut self.state.last_interrupt_triggers[tgt.side],
                                InterruptTrigger::CriticalModuleHit {
                                    ship_id: tid,
                                    crit,
                                },
                            );
                        }
                        CritKind::TorpedoMountDetonation => {
                            if let Some(m) = tgt
                                .torpedo_mounts
                                .iter_mut()
                                .find(|m| !m.kind.is_submerged() && m.loaded && m.tubes > 0)
                            {
                                m.loaded = false;
                                m.tubes = 0;
                                m.reload_used = true;
                                m.reload_progress = 0;
                                tgt.torpedo_salvos_left =
                                    tgt.torpedo_mounts.iter().filter(|tm| tm.loaded).count() as u8;
                                let blast = if tgt.design.has_oxygen_torpedoes {
                                    155.0
                                } else {
                                    105.0
                                };
                                tgt.apply_zone_hit_damage(HullZone::MidshipsCitadel, blast * 0.65);
                                tgt.apply_zone_hit_damage(HullZone::Superstructure, blast * 0.35);
                                tgt.structure = tgt.structure.max(0.0);
                                tgt.ignite_fire_zone(FireZone::Midships, 1);
                                tgt.ignite_fire_zone(FireZone::Superstructure, 1);
                                extra_crit_logs.push((
                                    tgt.side,
                                    att_id,
                                    tid,
                                    crit.as_str(),
                                    format!(
                                        "{} suffered a sympathetic deck torpedo mount detonation!",
                                        tgt.design.name
                                    ),
                                ));
                                push_trigger_dedup(
                                    &mut self.state.last_interrupt_triggers[tgt.side],
                                    InterruptTrigger::CriticalModuleHit {
                                        ship_id: tid,
                                        crit,
                                    },
                                );
                            }
                        }
                        CritKind::RudderJam => {
                            let jam_turns = if tgt.design.has_aux_steering {
                                1
                            } else {
                                1 + self.rng.range_u32(0, 2) as u8
                            };
                            tgt.rudder_jam_turns = tgt.rudder_jam_turns.max(jam_turns);
                            tgt.rudder_jam_dir = if self.rng.chance(0.5) {
                                TurnCmd::Left
                            } else {
                                TurnCmd::Right
                            };
                            tgt.sync_speed();
                            push_trigger_dedup(
                                &mut self.state.last_interrupt_triggers[tgt.side],
                                InterruptTrigger::CriticalModuleHit {
                                    ship_id: tid,
                                    crit,
                                },
                            );
                        }
                        CritKind::PropellerShaftHit => {
                            tgt.shafts_damaged = (tgt.shafts_damaged + 1).min(2);
                            tgt.sync_speed();
                            extra_crit_logs.push((
                                tgt.side,
                                att_id,
                                tid,
                                crit.as_str(),
                                format!("{} suffered propeller shaft damage!", tgt.design.name),
                            ));
                            push_trigger_dedup(
                                &mut self.state.last_interrupt_triggers[tgt.side],
                                InterruptTrigger::CriticalModuleHit {
                                    ship_id: tid,
                                    crit,
                                },
                            );
                        }
                        CritKind::BoilerRoomDestroyed => {
                            tgt.boiler_rooms_destroyed =
                                (tgt.boiler_rooms_destroyed + 1).min(3);
                            tgt.boiler_damage_turns = tgt.boiler_damage_turns.max(1);
                            if tgt.telegraph > Telegraph::Slow {
                                tgt.telegraph = tgt.telegraph.step_toward(Telegraph::Slow, 1);
                            }
                            tgt.sync_speed();
                            boiler_smoke_hexes.push(tgt.pos);
                            extra_crit_logs.push((
                                tgt.side,
                                att_id,
                                tid,
                                crit.as_str(),
                                format!("{} lost a boiler room!", tgt.design.name),
                            ));
                            push_trigger_dedup(
                                &mut self.state.last_interrupt_triggers[tgt.side],
                                InterruptTrigger::CriticalModuleHit {
                                    ship_id: tid,
                                    crit,
                                },
                            );
                        }
                        CritKind::BoilerRupture => {
                            tgt.boiler_damage_turns = tgt.boiler_damage_turns.max(3);
                            if tgt.telegraph > Telegraph::Slow {
                                let drop = 1 + self.rng.range_u32(0, 1) as u8;
                                tgt.telegraph = tgt.telegraph.step_toward(Telegraph::Slow, drop);
                            }
                            tgt.sync_speed();
                            boiler_smoke_hexes.push(tgt.pos);
                            push_trigger_dedup(
                                &mut self.state.last_interrupt_triggers[tgt.side],
                                InterruptTrigger::CriticalModuleHit {
                                    ship_id: tid,
                                    crit,
                                },
                            );
                        }
                        CritKind::BridgeFcHit => {
                            tgt.fc_damage_turns = tgt.fc_damage_turns.max(2);
                            tgt.straddle_bonus = 0.0;
                            tgt.aa_damage_stacks = (tgt.aa_damage_stacks + 1).min(4);
                            if tgt.floatplanes_left > 0 && self.rng.chance(0.25) {
                                tgt.floatplanes_left -= 1;
                            }
                            push_trigger_dedup(
                                &mut self.state.last_interrupt_triggers[tgt.side],
                                InterruptTrigger::CriticalModuleHit {
                                    ship_id: tid,
                                    crit,
                                },
                            );
                        }
                        CritKind::WaterlineBreach => {
                            let flood_add = 1 + u8::from(
                                matches!(res.zone, HullZone::MidshipsCitadel | HullZone::ForeTurrets)
                                    && tgt.has_submerged_torpedo_rooms(),
                            );
                            tgt.flooding_severity = tgt.flooding_severity.saturating_add(flood_add).min(4);
                            if res.zone == HullZone::Bow
                                && tgt.zone_hp[HullZone::Bow.index()] < 50.0
                            {
                                tgt.bow_trim_penalty = true;
                            }
                            push_trigger_dedup(
                                &mut self.state.last_interrupt_triggers[tgt.side],
                                InterruptTrigger::CriticalModuleHit {
                                    ship_id: tid,
                                    crit,
                                },
                            );
                        }
                        CritKind::StandardCitadel => {}
                    }
                }

                // Non-catastrophic temporary turret jam strictly in struck Fore/Aft turret zone
                if tgt.alive {
                    let is_he = res.shell_type == ShellType::HE;
                    let is_normal_pen =
                        res.outcome == crate::ballistics::PenOutcome::NormalPenetration;
                    if !burned_out_turret
                        && !tgt.main_turrets.is_empty()
                        && matches!(res.zone, HullZone::ForeTurrets | HullZone::AftTurrets)
                        && ((is_he && self.rng.chance(0.05))
                            || (!is_he && is_normal_pen && self.rng.chance(0.07)))
                    {
                        let want_fore = res.zone == HullZone::ForeTurrets;
                        let op_indices: Vec<usize> = tgt
                            .main_turrets
                            .iter()
                            .enumerate()
                            .filter(|(_, t)| {
                                t.status == TurretStatus::Operational
                                    && if want_fore {
                                        t.counts_as_fore()
                                    } else {
                                        t.counts_as_aft()
                                    }
                            })
                            .map(|(i, _)| i)
                            .collect();
                        if !op_indices.is_empty() {
                            let pick = op_indices
                                [self.rng.range_u32(0, (op_indices.len() - 1) as u32) as usize];
                            let jam_turns = 1 + self.rng.range_u32(0, 1) as u8;
                            let label = tgt.main_turrets[pick].label.clone();
                            tgt.main_turrets[pick].status = TurretStatus::Jammed {
                                turns_left: jam_turns,
                            };
                            tgt.main_turrets[pick].traverse_pulses_left = 0;
                            tgt.sync_turret_counts();
                            turret_dmg_events.push((tgt.side, tid, label, false));
                        }
                    }

                    // Secondary battery attrition strictly from Midships or Superstructure hits
                    let sec_hit_chance = if !matches!(
                        res.zone,
                        HullZone::MidshipsCitadel | HullZone::Superstructure
                    ) {
                        0.0
                    } else if is_he {
                        0.16
                    } else if is_normal_pen {
                        0.10
                    } else {
                        0.0
                    };
                    if sec_hit_chance > 0.0 && self.rng.chance(sec_hit_chance) {
                        let struck_side = broadside_side_for_dir12(
                            tgt.facing,
                            Dir12::from_bearing(tgt.pos, att_pos),
                            false,
                        );
                        let chosen_side = match struck_side {
                            Some(s) => s,
                            None if tgt.secondary_battery.port.operational > 0 => TorpedoSide::Port,
                            None => TorpedoSide::Starboard,
                        };
                        let side_state = match chosen_side {
                            TorpedoSide::Port => &mut tgt.secondary_battery.port,
                            TorpedoSide::Starboard => &mut tgt.secondary_battery.starboard,
                        };
                        if side_state.operational > 0 {
                            side_state.operational -= 1;
                            let destroyed = !self.rng.chance(0.65);
                            if destroyed {
                                side_state.destroyed = side_state.destroyed.saturating_add(1);
                            } else {
                                side_state.jammed = side_state.jammed.saturating_add(1);
                                let repair_t = 1 + self.rng.range_u32(0, 1) as u8;
                                side_state.jam_repair_turns =
                                    side_state.jam_repair_turns.max(repair_t);
                            }
                            secondary_dmg_events.push((tgt.side, tid, chosen_side, destroyed));
                        }
                    }
                }

                tgt.sync_speed();
                if tgt.alive && (tgt.structure <= 0.0 || tgt.buoyancy <= 0.0) {
                    tgt.alive = false;
                    sunk_side = Some(tgt.side);
                    sunk_merchant = tgt.is_merchant;
                    gun_sunk_events.push((
                        tid,
                        tgt.side,
                        tgt.design.hull.ship_class,
                        tgt.design.name.clone(),
                    ));
                }
            }
            if let Some(side) = sunk_side {
                self.state.stats.ships_sunk[side] += 1;
            }
            if sunk_merchant {
                self.state.convoy_sunk_count += 1;
            }
        }

        for (tgt_side, att_id, ship_id, detail_str, msg) in extra_crit_logs {
            self.log_event(
                pulse,
                "critical_hit",
                msg,
                Some(att_id),
                Some(ship_id),
                detail_str,
                Some(tgt_side),
                None,
            );
        }

        for (tgt_side, ship_id, turret_label, destroyed) in turret_dmg_events {
            self.log_event(
                pulse,
                "turret_damaged",
                format!(
                    "Ship #{ship_id} turret {turret_label} {}",
                    if destroyed { "destroyed" } else { "jammed" }
                ),
                Some(ship_id),
                None,
                if destroyed { "destroyed" } else { "jammed" },
                Some(tgt_side),
                Some(LogEventPayload::TurretDamaged {
                    ship_id,
                    turret_label,
                    destroyed,
                }),
            );
        }
        for (tgt_side, ship_id, side, destroyed) in secondary_dmg_events {
            self.log_event(
                pulse,
                "secondary_damaged",
                format!(
                    "Ship #{ship_id} {:?} secondary {}",
                    side,
                    if destroyed { "destroyed" } else { "jammed" }
                ),
                Some(ship_id),
                None,
                if destroyed { "destroyed" } else { "jammed" },
                Some(tgt_side),
                Some(LogEventPayload::SecondaryDamaged {
                    ship_id,
                    side,
                    destroyed,
                }),
            );
        }

        for h in boiler_smoke_hexes {
            self.state.mist.add_smoke(h, 2, false);
        }

        for (att_id, tid, s_side, s_cls, pos, max_struct, name) in mag_det_events {
            self.apply_magazine_shockwave(pulse, tid, pos, max_struct);
            self.log_event(
                pulse,
                "magazine_detonation",
                format!("{name} suffered catastrophic MAGAZINE DETONATION!"),
                Some(att_id),
                Some(tid),
                "hood_event",
                None,
                Some(LogEventPayload::MagazineDetonation {
                    ship_id: tid,
                    ship_name: name.clone(),
                    attacker_id: Some(att_id),
                    from_fire: false,
                }),
            );
            self.emit_ship_sunk(pulse, tid, s_side, s_cls, &name, "magazine_detonation");
        }
        for (tid, s_side, s_cls, s_name) in gun_sunk_events {
            self.emit_ship_sunk(pulse, tid, s_side, s_cls, &s_name, "gunfire");
        }
    }

    /// Ch. 05 L74: Magazine detonation projects a 1-hex shockwave damaging adjacent vessels.
    fn apply_magazine_shockwave(&mut self, pulse: u8, source_id: u32, center: Hex, source_max_struct: f64) {
        let wave_dmg = (source_max_struct * 0.08).clamp(25.0, 95.0);
        let mut sunk_ships: Vec<(u32, usize, bool, ShipClass, String)> = Vec::new();
        for s in &mut self.state.ships {
            if !s.alive || s.disengaged || s.id == source_id {
                continue;
            }
            if s.pos.distance(center) == 1 {
                s.structure = (s.structure - wave_dmg).max(0.0);
                if self.rng.chance(0.40) {
                    s.ignite_fire_zone(FireZone::Superstructure, 1);
                }
                s.sync_speed();
                if s.structure <= 0.0 {
                    s.alive = false;
                    sunk_ships.push((
                        s.id,
                        s.side,
                        s.is_merchant,
                        s.design.hull.ship_class,
                        s.design.name.clone(),
                    ));
                }
            }
        }
        for (sid, side, is_m, cls, name) in sunk_ships {
            self.state.stats.ships_sunk[side] += 1;
            if is_m {
                self.state.convoy_sunk_count += 1;
            }
            self.emit_ship_sunk(pulse, sid, side, cls, &name, "shockwave");
        }
    }

    fn halve_attackers_straddle(&mut self, turned_target_id: u32) {
        let Some(tgt_side) = self
            .state
            .ships
            .iter()
            .find(|s| s.id == turned_target_id)
            .map(|s| s.side)
        else {
            return;
        };
        let opp_side = 1 - tgt_side;
        let spotted_now = self.state.intel[opp_side]
            .get(&turned_target_id)
            .copied()
            .unwrap_or(DetectionTier::Undetected)
            == DetectionTier::Tier2Spotted;
        if spotted_now {
            // Ch. 05 L29: When a spotted target turns 60°, attackers' straddle bonus targeting it is halved.
            for s in &mut self.state.ships {
                if s.alive
                    && !s.disengaged
                    && s.side == opp_side
                    && (s.primary_target == Some(turned_target_id)
                        || s.straddle_target == Some(turned_target_id))
                {
                    s.straddle_bonus *= 0.5;
                }
            }
            if let Some(t) = self
                .state
                .ships
                .iter_mut()
                .find(|s| s.id == turned_target_id)
            {
                t.unseen_turn_pending_halve[opp_side] = false;
            }
        } else if let Some(t) = self
            .state
            .ships
            .iter_mut()
            .find(|s| s.id == turned_target_id)
        {
            t.unseen_turn_pending_halve[opp_side] = true;
        }
    }

    fn run_end_of_turn(&mut self) {
        let wm = combined_weather_modifiers(self.state.weather, self.state.time_of_day);
        let wind_dir = self.state.wind_dir;
        let squall_snap = self.state.mist.squall_cells.clone();

        // Snapshot positions for straddle LOS decay check (Ch. 05 L29)
        let ship_pos_snap: BTreeMap<u32, Hex> = self
            .state
            .ships
            .iter()
            .filter(|s| s.alive && !s.disengaged)
            .map(|s| (s.id, s.pos))
            .collect();

        // 1. Automatic Damage Control, 4-zone Fire / Sealed Flooding ticks, Flank overheat & deck torpedo reload
        let mut sunk_events: Vec<(usize, bool)> = Vec::new();
        let mut eot_sunk_logs: Vec<(u32, usize, ShipClass, String, &'static str)> = Vec::new();
        let mut eot_detonations: Vec<(u32, usize, ShipClass, Hex, f64, String)> = Vec::new();
        for s in &mut self.state.ships {
            if !s.alive || s.disengaged {
                continue;
            }
            s.reconcile_fire_state();
            if s.gun_reload_cooldown > 0 {
                s.gun_reload_cooldown -= 1;
            }

            // Ch. 04 L32: Flank speed boiler overheat check (higher with HP machinery or Midships fire)
            let overheat_p = 0.08
                + if s.design.has_high_pressure_machinery { 0.04 } else { 0.0 }
                + if s.fire_zones[FireZone::Midships.index()] { 0.06 } else { 0.0 };
            if s.telegraph == Telegraph::Flank && self.rng.chance(overheat_p) {
                s.boiler_damage_turns = s.boiler_damage_turns.max(1);
                s.telegraph = Telegraph::Full;
                s.sync_speed();
            }

            let dc_passes = if s.dc_boost_this_turn { 2 } else { 1 };
            let elite_dc_mult = if s.design.has_elite_dc { 1.20 } else { 1.0 };
            let (flood_mult, fire_mult, mod_mult) = match s.dc_priority {
                DcPriority::Balanced => (1.0, 1.0, 1.0),
                DcPriority::Flooding => (1.5, 0.75, 0.75),
                DcPriority::Fire => (0.85, 1.5, 0.85),
                DcPriority::PropulsionAndFc => (0.85, 0.85, 1.6),
            };

            // Ongoing active flooding buoyancy drain (30% permanent sealed loss, reduced by Elite DC)
            if s.flooding_severity > 0 {
                let leak = s.max_buoyancy * 0.04 * s.flooding_severity as f64;
                s.record_buoyancy_damage(leak, 0.30);
                s.buoyancy = s.buoyancy.max(0.0);
            }

            // Ongoing 4-zone fire damage (structure + local zone wear)
            if s.fire_stacks > 0 {
                let fire_dmg = s.fire_stacks as f64 * (s.max_structure * 0.02);
                s.structure = (s.structure - fire_dmg).max(0.0);
                for fz in FireZone::ALL {
                    if s.fire_zones[fz.index()] {
                        let hz = match fz {
                            FireZone::Fore => HullZone::ForeTurrets,
                            FireZone::Superstructure => HullZone::Superstructure,
                            FireZone::Midships => HullZone::MidshipsCitadel,
                            FireZone::Aft => HullZone::AftTurrets,
                        };
                        s.zone_hp[hz.index()] = (s.zone_hp[hz.index()] - 4.0).max(0.0);
                    }
                }
            }

            // Check fire/flooding death immediately before detonation/DC/reload
            if s.structure <= 0.0 || s.buoyancy <= 0.0 {
                s.alive = false;
                let cause = if s.buoyancy <= 0.0
                    && (s.structure > 0.0 || s.flooding_severity >= s.fire_stacks)
                {
                    "flooding"
                } else {
                    "fire"
                };
                sunk_events.push((s.side, s.is_merchant));
                eot_sunk_logs.push((
                    s.id,
                    s.side,
                    s.design.hull.ship_class,
                    s.design.name.clone(),
                    cause,
                ));
                continue;
            }

            // EoT Magazine / Hangar Detonation:
            // - CVs only risk hangar detonation when Midships is burning with >= 3 stacks (1.0x baseline risk).
            // - Gunships risk magazine detonation when Fore (with fore turrets) or Aft (with aft turrets) is burning.
            if s.fire_stacks > 0 {
                let (mag_zone_burning, flash_prot, anti_flash) =
                    if s.design.hull.ship_class == ShipClass::CV {
                        (
                            s.fire_zones[FireZone::Midships.index()] && s.fire_stacks >= 3,
                            true,
                            false,
                        )
                    } else {
                        (
                            (s.fire_zones[FireZone::Fore.index()] && s.has_fore_turrets())
                                || (s.fire_zones[FireZone::Aft.index()] && s.has_aft_turrets()),
                            s.design.flash_protection,
                            s.design.has_anti_flash_upgrade,
                        )
                    };
                if mag_zone_burning {
                    let det_p = secondary_fire_detonation_chance(
                        s.fire_stacks,
                        flash_prot,
                        anti_flash,
                        s.dc_priority == DcPriority::Fire,
                    );
                    if det_p > 0.0 && self.rng.chance(det_p) {
                        s.structure = 0.0;
                        s.alive = false;
                        s.magazine_detonated = true;
                        sunk_events.push((s.side, s.is_merchant));
                        eot_detonations.push((
                            s.id,
                            s.side,
                            s.design.hull.ship_class,
                            s.pos,
                            s.max_structure,
                            s.design.name.clone(),
                        ));
                        continue;
                    }
                }
                // 4-stack Severe Fire forces telegraph down 1 step/turn toward Stop (DC stays active!)
                if is_severe_fire_shutdown(s.fire_stacks) {
                    s.telegraph = s.telegraph.step_toward(Telegraph::Stop, 1);
                }
            }

            let stop_bonus = if s.telegraph == Telegraph::Stop { 1.1 } else { 1.0 };
            let eff_fire_dc_mult = if squall_snap.contains_key(&s.pos) {
                wm.fire_dc_mult.max(1.25)
            } else {
                wm.fire_dc_mult
            };
            for _pass in 0..dc_passes {
                // Extinguish attempt vs downwind fire spread (spread only on pass 0)
                if s.fire_stacks > 0 {
                    let ext_prob = (0.45_f64 * fire_mult * elite_dc_mult * eff_fire_dc_mult)
                        .clamp(0.1, 0.95);
                    if self.rng.chance(ext_prob) {
                        s.extinguish_fire_zones(1, s.dc_priority == DcPriority::Fire);
                    } else if _pass == 0 && s.fire_stacks < 4 {
                        let spread_p = (0.18 / eff_fire_dc_mult)
                            * if s.dc_priority == DcPriority::Fire { 0.45 } else { 1.0 };
                        if self.rng.chance(spread_p) {
                            let step_aft = wind_dir.angle_diff_deg(s.facing) <= 90;
                            for i in 0..4usize {
                                let src = if step_aft { i } else { 3 - i };
                                let dst = if step_aft { i + 1 } else { 2usize.wrapping_sub(i) };
                                if dst < 4 && s.fire_zones[src] && !s.fire_zones[dst] {
                                    s.fire_zones[dst] = true;
                                    break;
                                }
                            }
                            s.fire_stacks = s.burning_zone_count();
                        }
                    }
                }

                // Buoyancy recovery & active flooding containment (capped strictly by effective_max_buoyancy!)
                if s.flooding_severity > 0 {
                    let plug_prob =
                        (0.45_f64 * flood_mult * elite_dc_mult * stop_bonus).clamp(0.1, 0.95);
                    if self.rng.chance(plug_prob) {
                        s.flooding_severity -= 1;
                    }
                }
                let eff_max_buoy = s.effective_max_buoyancy();
                if s.buoyancy < eff_max_buoy {
                    let pump = s.max_buoyancy * 0.045 * flood_mult * elite_dc_mult * stop_bonus;
                    s.buoyancy = (s.buoyancy + pump).min(eff_max_buoy);
                }

                // Module repair timers — ALL respect DC priority & Elite DC multiplier
                let repair_step = |rng: &mut DeterministicRng, turns: &mut u8, base_p: f64| {
                    if *turns == 0 {
                        return;
                    }
                    let eff_p = base_p * mod_mult * elite_dc_mult;
                    if eff_p >= 1.0 {
                        *turns = turns.saturating_sub(1);
                        if *turns > 0 && rng.chance((eff_p - 1.0).clamp(0.0, 0.85)) {
                            *turns = turns.saturating_sub(1);
                        }
                    } else if rng.chance(eff_p.clamp(0.1, 0.99)) {
                        *turns = turns.saturating_sub(1);
                    }
                };
                repair_step(&mut self.rng, &mut s.rudder_jam_turns, 0.65);
                repair_step(&mut self.rng, &mut s.rudder_damaged_turns, 0.85);
                repair_step(&mut self.rng, &mut s.boiler_damage_turns, 0.85);
                repair_step(&mut self.rng, &mut s.fc_damage_turns, 0.85);
                repair_step(&mut self.rng, &mut s.flight_deck_damaged_turns, 0.80);

                // Repair jammed main turrets (DC PropulsionAndFc priority accelerates repair)
                let mut turret_repaired = false;
                for t in &mut s.main_turrets {
                    if let TurretStatus::Jammed { turns_left } = &mut t.status {
                        repair_step(&mut self.rng, turns_left, 0.80);
                        if *turns_left == 0 {
                            t.status = TurretStatus::Operational;
                            turret_repaired = true;
                        }
                    }
                }
                if turret_repaired {
                    s.sync_turret_counts();
                }

                // Repair jammed secondary battery barrels per broadside
                for side_state in [&mut s.secondary_battery.port, &mut s.secondary_battery.starboard] {
                    if side_state.jammed > 0 {
                        repair_step(&mut self.rng, &mut side_state.jam_repair_turns, 0.85);
                        if side_state.jam_repair_turns == 0 {
                            side_state.operational =
                                side_state.operational.saturating_add(side_state.jammed);
                            side_state.jammed = 0;
                        }
                    }
                }
            }

            // Auto-expire ship smoke generator after its active turn (fixes infinite smoke bug!)
            if s.smoke_active {
                if s.smoke_turns_left <= 1 {
                    s.smoke_active = false;
                    s.smoke_turns_left = 0;
                } else {
                    s.smoke_turns_left -= 1;
                }
            }

            // Carrier rearming queue tick (unified 1 full turn -> return to hangar)
            let mut still_rearming = Vec::new();
            for (kind, rem) in std::mem::take(&mut s.rearming_flights) {
                if rem <= 1 {
                    match kind {
                        AirKind::Recon => {
                            s.recon_flights_left = s
                                .recon_flights_left
                                .saturating_add(1)
                                .min(s.design.hull.carrier_recon_flights)
                        }
                        AirKind::Fighter => {
                            s.fighter_flights_left = s
                                .fighter_flights_left
                                .saturating_add(1)
                                .min(s.design.hull.carrier_fighter_flights)
                        }
                        AirKind::Torpedo => {
                            s.torpedo_flights_left = s
                                .torpedo_flights_left
                                .saturating_add(1)
                                .min(s.design.hull.carrier_torpedo_flights)
                        }
                    }
                } else {
                    still_rearming.push((kind, rem - 1));
                }
            }
            s.rearming_flights = still_rearming;

            // Floatplane rearming queue tick (unified 1 full turn -> return to ship)
            let mut still_rearming_fp = Vec::new();
            for rem in std::mem::take(&mut s.rearming_floatplanes) {
                if rem <= 1 {
                    s.floatplanes_left = s
                        .floatplanes_left
                        .saturating_add(1)
                        .min(s.design.floatplanes);
                } else {
                    still_rearming_fp.push(rem - 1);
                }
            }
            s.rearming_floatplanes = still_rearming_fp;
            s.pending_air_launch = None;

            // Optional per-mount single-use slow deck torpedo reload:
            // Prioritize highest-progress mount; pause on Rough/Squall/Midships fire/DC boost/Half+/turn/stun; wipe only at 4-stack fire.
            if s.design.has_deck_reload && !is_severe_fire_shutdown(s.fire_stacks) {
                let can_advance = s.telegraph.as_u8() <= Telegraph::Slow.as_u8()
                    && !s.turned_sharply_this_turn
                    && !s.dc_boost_this_turn
                    && !s.fire_zones[FireZone::Midships.index()]
                    && self.state.weather != WeatherKind::Rough
                    && !squall_snap.contains_key(&s.pos)
                    && s.collision_stun_pulses == 0;
                if let Some(m) = s
                    .torpedo_mounts
                    .iter_mut()
                    .filter(|m| !m.loaded && !m.reload_used)
                    .max_by_key(|m| (m.reload_progress, std::cmp::Reverse(m.id)))
                {
                    if can_advance {
                        m.reload_progress = m.reload_progress.saturating_add(1);
                        if m.reload_progress >= 4 {
                            m.loaded = true;
                            m.reload_used = true;
                            m.reload_progress = 0;
                        }
                    }
                    s.torpedo_reload_progress = m.reload_progress;
                } else {
                    s.torpedo_reload_progress = 0;
                }
                s.torpedo_salvos_left = s.torpedo_mounts.iter().filter(|m| m.loaded).count() as u8;
                s.deck_reload_used = s
                    .torpedo_mounts
                    .iter()
                    .all(|m| m.loaded || m.reload_used);
            } else {
                s.torpedo_reload_progress = 0;
                for m in &mut s.torpedo_mounts {
                    if !m.loaded {
                        m.reload_progress = 0;
                    }
                }
            }

            // Ch. 05 L29: Decay straddle bonus by -6%/turn when target LOS is blocked without air spotting
            if s.straddle_bonus > 0.0 {
                if let Some(tid) = s.primary_target {
                    let spotted = self.state.intel[s.side]
                        .get(&tid)
                        .copied()
                        .unwrap_or(DetectionTier::Undetected)
                        == DetectionTier::Tier2Spotted;
                    let los_blocked = ship_pos_snap
                        .get(&tid)
                        .map(|&tpos| self.state.mist.los_penalty(s.pos, tpos).is_none())
                        .unwrap_or(true);
                    let has_air_spot = wm.air_recon_mult > 0.0
                        && ship_pos_snap.get(&tid).map_or(false, |&tpos| {
                            self.state.flights.iter().any(|f| {
                                f.active
                                    && f.owner_side == s.side
                                    && f.active_artillery_spot() == Some((tid, s.id))
                                    && f.pos.distance(tpos) <= 4
                            })
                        });
                    if (!spotted || los_blocked) && !has_air_spot {
                        s.straddle_bonus = (s.straddle_bonus - 0.06).max(0.0);
                    }
                }
            }

            // Always sync speed after EOT flooding/fire/boiler changes
            s.sync_speed();
        }

        for (side, is_m) in sunk_events {
            self.state.stats.ships_sunk[side] += 1;
            if is_m {
                self.state.convoy_sunk_count += 1;
            }
        }
        for (sid, side, cls, name, cause) in eot_sunk_logs {
            self.emit_ship_sunk(6, sid, side, cls, &name, cause);
        }
        for (sid, s_side, s_cls, pos, max_struct, name) in eot_detonations {
            self.state.stats.magazine_detonations += 1;
            self.apply_magazine_shockwave(6, sid, pos, max_struct);
            let spotted_by_opp = self.state.intel[1 - s_side]
                .get(&sid)
                .copied()
                .unwrap_or(DetectionTier::Undetected)
                == DetectionTier::Tier2Spotted;
            self.log_event(
                6,
                "magazine_detonation",
                format!("{name} suffered secondary fire MAGAZINE DETONATION!"),
                Some(sid),
                Some(sid),
                "fire_detonation",
                if spotted_by_opp { None } else { Some(s_side) },
                Some(LogEventPayload::MagazineDetonation {
                    ship_id: sid,
                    ship_name: name.clone(),
                    attacker_id: None,
                    from_fire: true,
                }),
            );
            self.emit_ship_sunk_ext(
                6,
                sid,
                s_side,
                s_cls,
                &name,
                "magazine_detonation",
                false,
                true,
            );
        }

        // 2. Smoke & mist wind drift (honoring wind_strength)
        self.state.mist.drift_and_decay(
            self.state.wind_dir,
            self.state.wind_strength,
            self.state.weather,
            self.state.map_width,
            self.state.map_height,
        );

        // 3. Objective VP tick across all scenario objective zones (applies to every mode with objective_vp_per_turn > 0)
        if self.state.objective_vp_per_turn > 0 && !self.state.objective_hexes.is_empty() {
            let zones = self.state.objective_hexes.clone();
            let mut objective_changed = false;
            for obj_hex in zones {
                let mut near_obj = [0usize; 2];
                for s in &self.state.ships {
                    if s.alive && !s.disengaged && !s.is_merchant && s.pos.distance(obj_hex) <= 4 {
                        near_obj[s.side] += 1;
                    }
                }
                if near_obj[0] > near_obj[1] {
                    self.state.sides[0].objective_vp += self.state.objective_vp_per_turn;
                    objective_changed = true;
                } else if near_obj[1] > near_obj[0] {
                    self.state.sides[1].objective_vp += self.state.objective_vp_per_turn;
                    objective_changed = true;
                }
            }
            if objective_changed {
                self.sync_true_vp();
            }
        }

        // 4. Refresh CP via flagship / fleet_radio rules (no transfer on flagship loss)
        for side in 0..2 {
            let st = self.cp_status_for_side(side);
            if st.regen_preview > 0 {
                let reason = if st.backup_radio_active {
                    CpChangeReason::BackupRadioRegen
                } else if st.flagship_has_radio {
                    CpChangeReason::FlagshipRadioRegen
                } else {
                    CpChangeReason::FlagshipTurnRegen
                };
                self.grant_cp_with_reason(6, side, st.regen_preview, reason, false);
            }
        }

        // 5. Prune inactive torpedoes (flights are pruned after EoT Step 7 recovery/ditching)
        self.state.torpedoes.retain(|t| t.active);

        // 6. Check campaign scripts, early victory, and turn limit
        self.evaluate_campaign_scripts(false, 6);
        if matches!(self.state.phase, Phase::Finished { .. }) {
            self.state.flights.retain(|f| f.active);
            return;
        }
        if let Some((early_winner, early_reason)) = self.check_early_victory() {
            self.state.flights.retain(|f| f.active);
            if self.state.campaign_runtime.is_some() {
                let _ = self.compute_final_vp_result();
                let final_reason = if early_reason == "hero_ship_sunk" {
                    early_reason
                } else if early_winner == Some(0) {
                    "campaign_objective_complete".into()
                } else {
                    early_reason
                };
                self.state.phase = Phase::Finished {
                    winner: early_winner,
                    reason: final_reason,
                };
            } else {
                let (winner, reason) = self.compute_final_vp_result();
                self.state.phase = Phase::Finished { winner, reason };
            }
            return;
        }
        if self.state.turn >= self.state.turn_limit {
            self.state.flights.retain(|f| f.active);
            let require_elim = self
                .state
                .campaign_runtime
                .as_ref()
                .map(|rt| rt.require_all_red_eliminated)
                .unwrap_or(false);
            let red_remaining = self
                .state
                .ships
                .iter()
                .any(|s| s.side == 1 && s.alive && !s.disengaged)
                || self.has_pending_red_reinforcements();
            if require_elim && red_remaining {
                let _ = self.compute_final_vp_result();
                self.state.phase = Phase::Finished {
                    winner: Some(1),
                    reason: "mission_timeout".into(),
                };
            } else {
                let (winner, reason) = self.compute_final_vp_result();
                self.state.phase = Phase::Finished { winner, reason };
            }
            return;
        }

        // 7. Advance turn & dual-dimension weather/time/wind timeline FIRST, then spawn clusters & recall aircraft
        self.state.turn += 1;
        let prev_weather = self.state.weather;
        let prev_time = self.state.time_of_day;
        let prev_wind = self.state.wind_dir;
        let prev_strength = self.state.wind_strength;
        if let Some(plan) = self
            .state
            .weather_timeline
            .iter()
            .find(|p| p.turn == self.state.turn)
            .cloned()
        {
            self.state.weather = plan.weather;
            self.state.time_of_day = plan.time_of_day;
            self.state.wind_dir = plan.wind_dir;
            self.state.wind_strength = plan.wind_strength;
            if let Some(cluster) = plan.spawn_cluster {
                match cluster.kind {
                    LocalClusterKind::FogBank => {
                        self.state.mist.spawn_fog_bank(&cluster.hexes, 6);
                    }
                    LocalClusterKind::Squall => {
                        self.state.mist.spawn_squall(&cluster.hexes, 5);
                    }
                }
            }
        }
        if self.state.weather != prev_weather
            || self.state.time_of_day != prev_time
            || self.state.wind_dir != prev_wind
            || self.state.wind_strength != prev_strength
        {
            self.log_event(
                6,
                "weather_shift",
                format!(
                    "Weather shifted to {:?} / {:?}, wind {} (str {})",
                    self.state.time_of_day,
                    self.state.weather,
                    self.state.wind_dir.index(),
                    self.state.wind_strength
                ),
                None,
                None,
                "weather",
                None,
                Some(LogEventPayload::WeatherShift {
                    weather: self.state.weather,
                    time_of_day: self.state.time_of_day,
                    wind_dir: self.state.wind_dir.index(),
                    wind_strength: self.state.wind_strength,
                }),
            );
        }
        let drift_steps = match prev_strength {
            0 => 0,
            1..=2 => 1,
            _ => 2,
        };
        let map_w = self.state.map_width;
        let map_h = self.state.map_height;
        for z in &mut self.state.star_shell_zones {
            for _ in 0..drift_steps {
                z.center = z.center.step(prev_wind);
            }
            z.turns_left = z.turns_left.saturating_sub(1);
        }
        self.state.star_shell_zones.retain(|z| {
            let r = z.radius as i32;
            z.turns_left > 0
                && z.center.q >= -r
                && z.center.q < map_w + r
                && z.center.r >= -r
                && z.center.r < map_h + r
        });
        self.refresh_illumination();
        let next_weather = self.state.weather;
        let next_time = self.state.time_of_day;
        let home_info: BTreeMap<u32, (bool, bool, Hex, u8, bool, bool)> = self
            .state
            .ships
            .iter()
            .map(|s| {
                let can_recover_cv = s.design.hull.ship_class == ShipClass::CV
                    && s.flight_deck_damaged_turns == 0
                    && !s.fire_zones[FireZone::Superstructure.index()]
                    && !s.fire_zones[FireZone::Midships.index()]
                    && !s.smoke_active
                    && s.fire_stacks < 4
                    && matches!(s.telegraph, Telegraph::Slow | Telegraph::Half | Telegraph::Full)
                    && s.pending_turn.is_none()
                    && s.turning_cooldown_pulses == 0
                    && s.collision_stun_pulses == 0;
                let can_recover_fp = s.fire_stacks < 4
                    && s.flight_deck_damaged_turns == 0
                    && !s.catapult_destroyed()
                    && matches!(s.telegraph, Telegraph::Stop | Telegraph::Slow | Telegraph::Half)
                    && s.pending_turn.is_none()
                    && s.turning_cooldown_pulses == 0
                    && s.collision_stun_pulses == 0;
                (
                    s.id,
                    (
                        s.alive,
                        s.disengaged,
                        s.pos,
                        s.fire_stacks,
                        can_recover_cv,
                        can_recover_fp,
                    ),
                )
            })
            .collect();
        let mut eot_recovered_fp: Vec<(u32, u32, usize)> = Vec::new();
        let mut eot_recovered_cv: Vec<(u32, u32, AirKind, usize)> = Vec::new();
        let mut eot_lost_logs: Vec<(Option<u32>, u32, usize, bool, &'static str)> = Vec::new();

        for f in &mut self.state.flights {
            if !f.active {
                continue;
            }
            let home_opt = home_info.get(&f.home_ship_id).copied();
            let home_alive = home_opt.map_or(false, |(alive, dis, _, _, _, _)| alive && !dis);
            let can_fly =
                AirFlight::can_operate_in(next_weather, next_time, f.kind, f.is_floatplane);

            if matches!(f.mission, AirMission::ReturnToCarrier) {
                if !home_alive {
                    if f.endurance_turns <= 1 {
                        f.endurance_turns = 0;
                        f.active = false;
                        eot_lost_logs.push((
                            Some(f.home_ship_id),
                            f.id,
                            f.owner_side,
                            f.is_floatplane,
                            "no_home",
                        ));
                    } else {
                        f.endurance_turns -= 1;
                    }
                    continue;
                }
                if let Some((_, _, home_pos, fire_stacks, can_recover_cv, can_recover_fp)) = home_opt
                {
                    if f.pos == home_pos {
                        if fire_stacks >= 4 {
                            if f.waiting_heavy_fire_recovery {
                                f.active = false;
                                eot_lost_logs.push((
                                    Some(f.home_ship_id),
                                    f.id,
                                    f.owner_side,
                                    f.is_floatplane,
                                    "heavy_fire",
                                ));
                            } else {
                                f.waiting_heavy_fire_recovery = true;
                            }
                            continue;
                        }
                        f.waiting_heavy_fire_recovery = false;
                        if f.is_floatplane && can_recover_fp && can_fly && f.strength > 0 {
                            f.active = false;
                            eot_recovered_fp.push((f.home_ship_id, f.id, f.owner_side));
                            continue;
                        } else if !f.is_floatplane && can_recover_cv && can_fly && f.strength > 0 {
                            f.active = false;
                            eot_recovered_cv.push((f.home_ship_id, f.id, f.kind, f.owner_side));
                            continue;
                        }
                    } else {
                        f.waiting_heavy_fire_recovery = false;
                    }
                }
                // ReturnToCarrier does NOT consume fuel or ditch out_of_fuel.
                continue;
            }

            if !can_fly {
                // Forced recall in severe weather carries crash risk; orphaned flights ditch.
                if (matches!(next_weather, WeatherKind::DenseFog | WeatherKind::Night)
                    || next_time == TimeOfDay::Night)
                    && self.rng.chance(0.20)
                {
                    f.strength = f.strength.saturating_sub(1);
                    if f.strength == 0 {
                        f.active = false;
                        eot_lost_logs.push((
                            Some(f.home_ship_id),
                            f.id,
                            f.owner_side,
                            f.is_floatplane,
                            "weather",
                        ));
                        continue;
                    }
                }
                f.endurance_turns = f.endurance_turns.saturating_sub(1);
                if home_alive {
                    f.mission = AirMission::ReturnToCarrier;
                } else {
                    f.active = false;
                    eot_lost_logs.push((
                        Some(f.home_ship_id),
                        f.id,
                        f.owner_side,
                        f.is_floatplane,
                        "no_home",
                    ));
                }
            } else {
                f.endurance_turns = f.endurance_turns.saturating_sub(1);
                if f.endurance_turns == 0 {
                    if home_alive {
                        f.mission = AirMission::ReturnToCarrier;
                    } else {
                        f.active = false;
                        eot_lost_logs.push((
                            Some(f.home_ship_id),
                            f.id,
                            f.owner_side,
                            f.is_floatplane,
                            "no_home",
                        ));
                    }
                }
            }
        }

        for (home_id, fid, owner_side) in eot_recovered_fp {
            if let Some(s) = self.state.ships.iter_mut().find(|s| s.id == home_id && s.alive) {
                // EoT recovery queues 1 full turn of rearming (ready on Turn T+2).
                s.rearming_floatplanes.push(1);
            }
            self.log_event(
                6,
                "flight_recovered",
                format!("Floatplane #{fid} recovered by ship #{home_id}"),
                Some(home_id),
                Some(fid),
                "aviation",
                Some(owner_side),
                Some(LogEventPayload::FlightRecovered {
                    ship_id: home_id,
                    flight_id: fid,
                    is_floatplane: true,
                }),
            );
        }
        for (home_id, fid, kind, owner_side) in eot_recovered_cv {
            if let Some(s) = self.state.ships.iter_mut().find(|s| s.id == home_id && s.alive) {
                // EoT recovery queues 1 full turn of rearming (ready on Turn T+2).
                s.rearming_flights.push((kind, 1));
            }
            self.log_event(
                6,
                "flight_recovered",
                format!("Carrier flight #{fid} recovered by ship #{home_id}"),
                Some(home_id),
                Some(fid),
                "aviation",
                Some(owner_side),
                Some(LogEventPayload::FlightRecovered {
                    ship_id: home_id,
                    flight_id: fid,
                    is_floatplane: false,
                }),
            );
        }
        for (home_id, fid, owner_side, is_floatplane, reason) in eot_lost_logs {
            self.log_event(
                6,
                "flight_lost",
                format!("Flight #{fid} lost ({reason})"),
                home_id,
                Some(fid),
                "aviation",
                Some(owner_side),
                Some(LogEventPayload::FlightLost {
                    ship_id: home_id,
                    flight_id: fid,
                    is_floatplane,
                    reason: reason.to_string(),
                }),
            );
        }

        // Prune inactive flights AFTER EoT step 7 so no ghost FoW observers survive into Planning.
        self.state.flights.retain(|f| f.active);

        // Refresh spotting for next turn's Planning phase (new weather/time/smoke/flights)
        self.refresh_spotting(0, false, false);

        // EoT retarget/RTB check for ArtillerySpotting flights whose target is unspotted or sunk
        let spotted_enemies_eot: [Vec<(u32, Hex)>; 2] = [
            self.state
                .ships
                .iter()
                .filter(|s| {
                    s.side == 1
                        && s.alive
                        && !s.disengaged
                        && self.state.intel[0]
                            .get(&s.id)
                            .copied()
                            .unwrap_or(DetectionTier::Undetected)
                            == DetectionTier::Tier2Spotted
                })
                .map(|s| (s.id, s.pos))
                .collect(),
            self.state
                .ships
                .iter()
                .filter(|s| {
                    s.side == 0
                        && s.alive
                        && !s.disengaged
                        && self.state.intel[1]
                            .get(&s.id)
                            .copied()
                            .unwrap_or(DetectionTier::Undetected)
                            == DetectionTier::Tier2Spotted
                })
                .map(|s| (s.id, s.pos))
                .collect(),
        ];
        for f in &mut self.state.flights {
            if !f.active {
                continue;
            }
            if let AirMission::ArtillerySpotting {
                target_ship_id,
                spot_for_ship_id: _,
            } = &mut f.mission
            {
                let old_tid = *target_ship_id;
                let still_spotted = self.state.intel[f.owner_side]
                    .get(&old_tid)
                    .copied()
                    .unwrap_or(DetectionTier::Undetected)
                    == DetectionTier::Tier2Spotted;
                if !still_spotted {
                    if let Some((new_tid, new_pos)) = spotted_enemies_eot[f.owner_side]
                        .iter()
                        .filter(|&&(eid, epos)| eid != old_tid && epos.distance(f.pos) <= 10)
                        .min_by_key(|&&(eid, epos)| (epos.distance(f.pos), eid))
                        .copied()
                    {
                        *target_ship_id = new_tid;
                        f.last_known_dest = new_pos;
                    } else {
                        f.mission = AirMission::ReturnToCarrier;
                    }
                }
            }
        }

        self.state.phase = Phase::Planning;
        self.evaluate_campaign_scripts(false, 0);
    }

    pub(crate) fn check_hero_ship_sunk(&self) -> bool {
        let Some(rt) = &self.state.campaign_runtime else {
            return false;
        };
        if !rt.hero_defeat_on_sink {
            return false;
        }
        let Some(hid) = rt.hero_ship_id else {
            return false;
        };
        self.state
            .ships
            .iter()
            .find(|s| s.id == hid)
            .map(|s| !s.alive)
            .unwrap_or(false)
    }

    fn has_pending_red_reinforcements_excluding(&self, exclude_script_id: Option<&str>) -> bool {
        let Some(rt) = &self.state.campaign_runtime else {
            return false;
        };
        rt.scripts.iter().any(|rule| {
            if Some(rule.id.as_str()) == exclude_script_id {
                return false;
            }
            !rt.fired_script_ids.contains(&rule.id)
                && rule.spawns.iter().any(|sp| sp.side == 1)
        })
    }

    pub(crate) fn has_pending_red_reinforcements(&self) -> bool {
        self.has_pending_red_reinforcements_excluding(None)
    }

    fn evaluate_campaign_scripts(&mut self, is_battle_start: bool, current_pulse: u8) {
        if self.state.campaign_runtime.is_none()
            || matches!(self.state.phase, Phase::Finished { .. })
        {
            return;
        }
        if self.check_hero_ship_sunk() {
            let _ = self.compute_final_vp_result();
            self.state.flights.retain(|f| f.active);
            self.state.phase = Phase::Finished {
                winner: Some(1),
                reason: "hero_ship_sunk".into(),
            };
            return;
        }

        for _pass in 0..8 {
            let rules = match &self.state.campaign_runtime {
                Some(rt) => rt.scripts.clone(),
                None => return,
            };
            let mut fired_any = false;
            for rule in rules {
                if matches!(self.state.phase, Phase::Finished { .. }) {
                    return;
                }
                if rule.on_battle_start != is_battle_start {
                    continue;
                }
                let (already_fired, flags_ok) = match &self.state.campaign_runtime {
                    Some(rt) => (
                        !rule.repeatable && rt.fired_script_ids.contains(&rule.id),
                        rule.required_flags.iter().all(|f| rt.flags.contains(f)),
                    ),
                    None => return,
                };
                if already_fired || !flags_ok {
                    continue;
                }

                let has_trigger = rule.on_battle_start
                    || rule.min_turn.is_some()
                    || rule.min_pulse.is_some()
                    || rule.on_any_enemy_spotted
                    || rule.min_turn_or_spotted.is_some()
                    || rule.red_sunk_at_least.is_some()
                    || rule.tag_sunk.is_some()
                    || rule.tag_hp_below_pct.is_some()
                    || (rule.ship_entered_hex_col.is_some() && rule.ship_entered_hex_row.is_some())
                    || rule.all_red_eliminated;
                if !has_trigger {
                    continue;
                }

                let any_enemy_spotted = self.state.ships.iter().any(|s| {
                    s.side == 1
                        && s.alive
                        && !s.disengaged
                        && self.state.intel[0]
                            .get(&s.id)
                            .copied()
                            .unwrap_or(DetectionTier::Undetected)
                            == DetectionTier::Tier2Spotted
                });

                let mut matched = true;
                if let Some(min_turn) = rule.min_turn {
                    matched &= self.state.turn >= min_turn;
                }
                if let Some(min_pulse) = rule.min_pulse {
                    matched &= current_pulse >= min_pulse;
                }
                if rule.on_any_enemy_spotted {
                    matched &= any_enemy_spotted;
                }
                if let Some(min_t) = rule.min_turn_or_spotted {
                    matched &= self.state.turn >= min_t || any_enemy_spotted;
                }
                if let Some(n) = rule.red_sunk_at_least {
                    let red_sunk = self
                        .state
                        .ships
                        .iter()
                        .filter(|s| s.side == 1 && !s.alive)
                        .count() as u32;
                    matched &= red_sunk >= n;
                }
                if let Some(ref tag) = rule.tag_sunk {
                    let tagged: Vec<&ShipState> = self
                        .state
                        .ships
                        .iter()
                        .filter(|s| s.script_tag.as_deref() == Some(tag.as_str()))
                        .collect();
                    matched &= !tagged.is_empty() && tagged.iter().all(|s| !s.alive);
                }
                if let Some(ref hp_spec) = rule.tag_hp_below_pct {
                    let mut ok = false;
                    if let Some((tag, pct_str)) = hp_spec.split_once(':') {
                        if let Ok(pct) = pct_str.trim().parse::<f64>() {
                            ok = self.state.ships.iter().any(|s| {
                                s.script_tag.as_deref() == Some(tag.trim())
                                    && (!s.alive
                                        || (s.structure / s.max_structure.max(1.0)) * 100.0 <= pct)
                            });
                        }
                    }
                    matched &= ok;
                }
                if let (Some(col), Some(row)) =
                    (rule.ship_entered_hex_col, rule.ship_entered_hex_row)
                {
                    let target = Hex::from_offset(col, row);
                    let radius = rule.ship_entered_radius.unwrap_or(2).max(0) as u32;
                    let req_side = rule.ship_entered_side.unwrap_or(0) as usize;
                    matched &= self.state.ships.iter().any(|s| {
                        s.side == req_side
                            && s.alive
                            && !s.disengaged
                            && s.pos.distance(target) <= radius
                    });
                }
                if rule.all_red_eliminated {
                    let any_red_alive = self
                        .state
                        .ships
                        .iter()
                        .any(|s| s.side == 1 && s.alive && !s.disengaged);
                    matched &= !any_red_alive
                        && !self.has_pending_red_reinforcements_excluding(Some(&rule.id));
                }

                if !matched {
                    continue;
                }

                fired_any = true;
                if let Some(rt) = &mut self.state.campaign_runtime {
                    rt.fired_script_ids.insert(rule.id.clone());
                    if let Some(ref flag) = rule.set_flag {
                        rt.flags.insert(flag.clone());
                    }
                    if let Some(ref obj_key) = rule.set_objective_key {
                        rt.objective_key = Some(obj_key.clone());
                    }
                }

                let mut spawned_any = false;
                for sp in &rule.spawns {
                    let Ok(design) =
                        validate_ship_design_with_options(&self.reg, &sp.blueprint, true)
                    else {
                        continue;
                    };
                    let mut used: BTreeSet<Hex> = self
                        .state
                        .ships
                        .iter()
                        .filter(|s| s.alive && !s.disengaged)
                        .map(|s| s.pos)
                        .collect();
                    let map_w = self.state.map_width;
                    let map_h = self.state.map_height;
                    let default_col = if sp.side == 0 { 3 } else { map_w - 4 };
                    let pref_col = sp.spawn.col.unwrap_or(default_col).clamp(1, map_w - 2);
                    let pref_row = sp.spawn.row.unwrap_or(map_h / 2).clamp(1, map_h - 2);
                    let pos = find_free_deploy_hex(
                        Hex::from_offset(pref_col, pref_row),
                        map_w,
                        map_h,
                        &mut used,
                        &self.state.terrain,
                    );
                    let facing = Facing::new(
                        sp.spawn
                            .facing
                            .unwrap_or(if sp.side == 0 { 1 } else { 5 })
                            % 6,
                    );
                    let id = self.state.next_entity_id;
                    self.state.next_entity_id += 1;
                    let ship_name = design.name.clone();
                    let hull_id = design.hull.id.clone();
                    let mut ship = ShipState::new(id, sp.side, design, pos, facing);
                    if let Some(ref tg) = sp.spawn.telegraph {
                        if let Ok(telegraph) = parse_telegraph(tg) {
                            ship.telegraph = telegraph;
                            ship.sync_speed();
                        }
                    }
                    ship.script_tag = sp.spawn.script_tag.clone();
                    ship.ai_directive = sp.spawn.ai_directive.clone();
                    let has_flagship = self
                        .state
                        .ships
                        .iter()
                        .any(|s| s.side == sp.side && s.is_flagship);
                    if !has_flagship {
                        ship.is_flagship = true;
                    }
                    self.state.ships.push(ship);
                    spawned_any = true;
                    // FoW-clean log: never include unseen coordinates or entity IDs.
                    self.log_event(
                        current_pulse,
                        "reinforcement_arrived",
                        format!("Reinforcement arrived: {ship_name}"),
                        None,
                        None,
                        "",
                        Some(0),
                        Some(LogEventPayload::ReinforcementArrived {
                            side: sp.side as u8,
                            ship_name,
                            hull_id,
                        }),
                    );
                }
                if spawned_any {
                    self.refresh_spotting(current_pulse, false, false);
                }

                if let Some(cp_gain) = rule.grant_blue_cp {
                    if cp_gain > 0 {
                        self.grant_cp_with_reason(
                            current_pulse,
                            0,
                            cp_gain,
                            CpChangeReason::IntelSpotting,
                            false,
                        );
                    }
                }

                if let Some(ref w_str) = rule.shift_weather {
                    if let Ok(wk) = WeatherKind::parse(w_str) {
                        self.state.weather = wk;
                        self.log_event(
                            current_pulse,
                            "weather_shift",
                            format!("Weather shifted to {:?}", wk),
                            None,
                            None,
                            "weather",
                            None,
                            Some(LogEventPayload::WeatherShift {
                                weather: self.state.weather,
                                time_of_day: self.state.time_of_day,
                                wind_dir: self.state.wind_dir.index(),
                                wind_strength: self.state.wind_strength,
                            }),
                        );
                        self.refresh_spotting(current_pulse, false, false);
                    }
                }

                if let (Some(ref speaker_key), Some(ref text_key)) =
                    (&rule.radio_speaker_key, &rule.radio_text_key)
                {
                    if let Some(rt) = &mut self.state.campaign_runtime {
                        let seq = rt.next_transmission_seq;
                        rt.next_transmission_seq += 1;
                        rt.transmissions.push(CampaignRadioTransmission {
                            seq,
                            turn: self.state.turn,
                            pulse: current_pulse,
                            speaker_key: speaker_key.clone(),
                            text_key: text_key.clone(),
                            tone: rule.radio_tone.clone(),
                            modal_pause: rule.radio_modal_pause,
                        });
                    }
                    self.log_event(
                        current_pulse,
                        "campaign_comms",
                        format!("[{speaker_key}] {text_key}"),
                        None,
                        None,
                        "",
                        Some(0),
                        Some(LogEventPayload::CampaignComms {
                            speaker_key: speaker_key.clone(),
                            text_key: text_key.clone(),
                        }),
                    );
                }

                if let Some(ref fw) = rule.finish_winner {
                    let winner = match fw.as_str() {
                        "blue" => Some(0),
                        "red" => Some(1),
                        _ => None,
                    };
                    let reason = rule
                        .finish_reason
                        .clone()
                        .unwrap_or_else(|| "campaign_objective_complete".into());
                    let _ = self.compute_final_vp_result();
                    self.state.flights.retain(|f| f.active);
                    self.state.phase = Phase::Finished { winner, reason };
                    return;
                }
            }
            if !fired_any {
                break;
            }
        }
    }

    fn check_early_victory(&self) -> Option<(Option<usize>, String)> {
        if self.check_hero_ship_sunk() {
            return Some((Some(1), "hero_ship_sunk".into()));
        }
        let alive_0 = self
            .state
            .ships
            .iter()
            .any(|s| s.side == 0 && s.alive && !s.disengaged);
        let alive_1 = self
            .state
            .ships
            .iter()
            .any(|s| s.side == 1 && s.alive && !s.disengaged);
        if !alive_0 && !alive_1 {
            if self.has_pending_red_reinforcements() {
                Some((Some(1), "enemy_fleet_neutralized".into()))
            } else {
                Some((None, "mutual_destruction".into()))
            }
        } else if !alive_1 {
            if self.has_pending_red_reinforcements() {
                None
            } else {
                Some((Some(0), "enemy_fleet_neutralized".into()))
            }
        } else if !alive_0 {
            Some((Some(1), "enemy_fleet_neutralized".into()))
        } else {
            None
        }
    }

    fn compute_final_vp_result(&mut self) -> (Option<usize>, String) {
        let totals = [
            self.vp_breakdown_for_side(0, None, true).total_vp,
            self.vp_breakdown_for_side(1, None, true).total_vp,
        ];
        self.state.sides[0].vp = totals[0];
        self.state.sides[1].vp = totals[1];

        // Ch. 07 L76: >= 30% Major Victory, 10%–29% Minor Victory, < 10% Draw
        let max_vp = totals[0].max(totals[1]).max(1) as f64;
        let diff_ratio = (totals[0] as f64 - totals[1] as f64).abs() / max_vp;
        if diff_ratio < 0.10 {
            (None, format!("draw ({}:{})", totals[0], totals[1]))
        } else {
            let tier = if diff_ratio >= 0.30 {
                "major_victory"
            } else {
                "minor_victory"
            };
            if totals[0] > totals[1] {
                (Some(0), format!("blue_{tier} ({}:{})", totals[0], totals[1]))
            } else {
                (Some(1), format!("red_{tier} ({}:{})", totals[0], totals[1]))
            }
        }
    }

    pub fn cp_status_for_side(&self, side: usize) -> CpStatusSummary {
        let flagship = self
            .state
            .ships
            .iter()
            .find(|s| s.side == side && s.is_flagship);
        let flagship_alive = flagship.map(|s| s.alive && !s.disengaged).unwrap_or(false);
        let flagship_bridge_damaged = flagship
            .map(|s| s.alive && !s.disengaged && s.fc_damage_turns > 0)
            .unwrap_or(false);
        let flagship_healthy = flagship_alive && !flagship_bridge_damaged;
        let flagship_has_radio = flagship.map(|s| s.design.has_fleet_radio).unwrap_or(false);
        let backup_radio_available = self.state.ships.iter().any(|s| {
            s.side == side
                && !s.is_flagship
                && s.alive
                && !s.disengaged
                && s.fc_damage_turns == 0
                && s.design.has_fleet_radio
        });
        let cp_cap = CP_BASE_CAP
            + if flagship_healthy && flagship_has_radio {
                CP_RADIO_CAP_BONUS
            } else {
                0
            };
        let backup_radio_active = !flagship_healthy && backup_radio_available;
        let regen_preview = if flagship_healthy {
            1 + u32::from(flagship_has_radio)
        } else if backup_radio_active {
            1
        } else {
            0
        };
        CpStatusSummary {
            cp_cap,
            regen_preview,
            flagship_alive,
            flagship_bridge_damaged,
            flagship_has_radio,
            backup_radio_active,
            intel_cp_earned_turn: self.state.sides[side].intel_cp_earned_turn,
            intel_cp_cap_turn: CP_INTEL_REWARD_CAP_PER_TURN,
        }
    }

    pub(crate) fn grant_cp_with_reason(
        &mut self,
        pulse: u8,
        side: usize,
        amount: u32,
        reason: CpChangeReason,
        subject_to_intel_cap: bool,
    ) {
        let cap = self.cp_status_for_side(side).cp_cap;
        let allowed = if subject_to_intel_cap {
            amount.min(CP_INTEL_REWARD_CAP_PER_TURN.saturating_sub(self.state.sides[side].intel_cp_earned_turn))
        } else {
            amount
        };
        if allowed == 0 {
            return;
        }
        let cur = self.state.sides[side].cp;
        // Preserve existing CP if above lowered cap; only block new gains above cap.
        let target = if cur >= cap {
            cur
        } else {
            (cur + allowed).min(cap)
        };
        let actual = target.saturating_sub(cur);
        if actual == 0 {
            return;
        }
        self.state.sides[side].cp = target;
        if subject_to_intel_cap {
            self.state.sides[side].intel_cp_earned_turn = self.state.sides[side]
                .intel_cp_earned_turn
                .saturating_add(actual);
        }
        self.log_event(
            pulse,
            "cp_changed",
            format!("CP +{actual} ({reason:?}) -> {target}/{cap}"),
            None,
            None,
            "",
            Some(side),
            Some(LogEventPayload::CpChanged {
                side,
                delta: actual as i32,
                cp_after: target,
                cp_cap: cap,
                reason,
            }),
        );
    }

    fn spend_cp(&mut self, pulse: u8, side: usize, cost: u32, reason: CpChangeReason) -> bool {
        if self.state.sides[side].cp < cost {
            return false;
        }
        let cap = self.cp_status_for_side(side).cp_cap;
        self.state.sides[side].cp -= cost;
        let cp_after = self.state.sides[side].cp;
        self.log_event(
            pulse,
            "cp_changed",
            format!("CP -{cost} ({reason:?}) -> {cp_after}/{cap}"),
            None,
            None,
            "",
            Some(side),
            Some(LogEventPayload::CpChanged {
                side,
                delta: -(cost as i32),
                cp_after,
                cp_cap: cap,
                reason,
            }),
        );
        true
    }

    pub(crate) fn award_sink_cp_for_ship(&mut self, pulse: u8, ship_id: u32) {
        let info = self
            .state
            .ships
            .iter()
            .find(|s| s.id == ship_id)
            .map(|s| (s.side, s.is_merchant, s.is_flagship));
        let Some((ship_side, is_merchant, is_flagship)) = info else {
            return;
        };
        if is_merchant {
            return;
        }
        let opp = 1 - ship_side;
        if is_flagship {
            self.grant_cp_with_reason(pulse, opp, 3, CpChangeReason::EnemyFlagshipSunk, false);
        } else {
            self.grant_cp_with_reason(pulse, opp, 2, CpChangeReason::EnemySunk, false);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn log_event(
        &mut self,
        pulse: u8,
        kind: &str,
        message: String,
        ship_id: Option<u32>,
        target_id: Option<u32>,
        detail: &str,
        visible_to_side: Option<usize>,
        payload: Option<LogEventPayload>,
    ) {
        self.state.events.push(PulseEvent {
            turn: self.state.turn,
            pulse,
            kind: kind.to_string(),
            message,
            ship_id,
            target_id,
            detail: detail.to_string(),
            visible_to_side,
            payload,
        });
    }

    fn emit_ship_sunk(
        &mut self,
        pulse: u8,
        ship_id: u32,
        ship_side: usize,
        ship_class: ShipClass,
        ship_name: &str,
        cause: &str,
    ) {
        self.emit_ship_sunk_ext(pulse, ship_id, ship_side, ship_class, ship_name, cause, false, false);
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn emit_ship_sunk_ext(
        &mut self,
        pulse: u8,
        ship_id: u32,
        ship_side: usize,
        ship_class: ShipClass,
        ship_name: &str,
        cause: &str,
        friendly_fire: bool,
        from_eot_fire: bool,
    ) {
        let opp = 1 - ship_side;
        let spotted_by_opp = self.state.intel[opp]
            .get(&ship_id)
            .copied()
            .unwrap_or(DetectionTier::Undetected)
            == DetectionTier::Tier2Spotted;
        let mut is_merchant = false;
        if let Some(s) = self.state.ships.iter_mut().find(|s| s.id == ship_id) {
            s.sunk_spotted_by_enemy = spotted_by_opp;
            is_merchant = s.is_merchant;
        }
        self.sync_true_vp();
        let visible_to_side = if friendly_fire && !spotted_by_opp {
            Some(ship_side)
        } else if matches!(cause, "gunfire" | "torpedo" | "shockwave")
            || (cause == "magazine_detonation" && !from_eot_fire)
            || spotted_by_opp
        {
            None
        } else {
            Some(ship_side)
        };
        self.log_event(
            pulse,
            "ship_sunk",
            format!("{ship_name} (#{ship_id}) sunk ({cause})!"),
            Some(ship_id),
            Some(ship_id),
            cause,
            visible_to_side,
            Some(LogEventPayload::ShipSunk {
                ship_id,
                ship_class: Some(ship_class),
                cause: cause.to_string(),
            }),
        );
        if !friendly_fire && visible_to_side.is_none() {
            if spotted_by_opp {
                self.award_sink_cp_for_ship(pulse, ship_id);
            } else if !is_merchant {
                // Blind kill in fog: award generic +2 EnemySunk so CP delta/reason never reveals flagship status.
                self.grant_cp_with_reason(pulse, opp, 2, CpChangeReason::EnemySunk, false);
            }
        }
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
    ship.turned_sharply_this_turn = true;
    ship.straddle_bonus *= 0.5;
}

fn push_trigger_dedup(list: &mut Vec<InterruptTrigger>, trigger: InterruptTrigger) {
    if !list.contains(&trigger) {
        list.push(trigger);
    }
}

fn splitmix64(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9e37_79b9_7f4a_7c15);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

fn ensure_flagship(side_ships: &mut [ShipState]) {
    let mut found = false;
    for s in side_ships.iter_mut() {
        if s.is_merchant {
            s.is_flagship = false;
        } else if s.is_flagship {
            if found {
                s.is_flagship = false;
            } else {
                found = true;
            }
        }
    }
    if found {
        return;
    }
    if let Some(best) = side_ships
        .iter_mut()
        .filter(|s| !s.is_merchant)
        .max_by_key(|s| s.design.total_tp)
    {
        best.is_flagship = true;
    }
}

pub const COORD_CHAIN_MAX_DIST: u32 = 4;

pub fn are_ships_chain_connected(positions: &[Hex], max_link_dist: u32) -> bool {
    if positions.len() < 2 {
        return false;
    }
    let mut visited = vec![false; positions.len()];
    let mut stack = vec![0usize];
    visited[0] = true;
    let mut count = 1usize;
    while let Some(u) = stack.pop() {
        for v in 0..positions.len() {
            if !visited[v] && positions[u].distance(positions[v]) <= max_link_dist {
                visited[v] = true;
                count += 1;
                stack.push(v);
            }
        }
    }
    count == positions.len()
}

fn find_free_deploy_hex(
    preferred: Hex,
    width: i32,
    height: i32,
    used: &mut BTreeSet<Hex>,
    terrain: &TerrainMap,
) -> Hex {
    if preferred.in_bounds(width, height)
        && terrain.kind_at(preferred) == TerrainKind::DeepWater
        && used.insert(preferred)
    {
        return preferred;
    }
    for radius in 1..=8 {
        for dq in -radius..=radius {
            for dr in -radius..=radius {
                let candidate = Hex::new(preferred.q + dq, preferred.r + dr);
                if candidate.in_bounds(width, height)
                    && terrain.kind_at(candidate) == TerrainKind::DeepWater
                    && used.insert(candidate)
                {
                    return candidate;
                }
            }
        }
    }
    preferred
}

fn incoming_aspect_end(target_facing: Facing, target_pos: Hex, source_pos: Hex) -> i8 {
    let incoming_bearing = target_pos.bearing_to(source_pos);
    let diff = target_facing.angle_diff_deg(incoming_bearing);
    if diff <= 60 {
        1
    } else if diff >= 120 {
        -1
    } else {
        0
    }
}

fn torp_impact_aspect_end(torp_dir: Dir12, target_facing: Facing) -> i8 {
    let rev = Dir12::new((torp_dir.index() + 6) % 12);
    let bow = Dir12::from_facing(target_facing);
    let diff = (rev.index() as i32 - bow.index() as i32).rem_euclid(12);
    let deg = diff.min(12 - diff) * 30;
    if deg <= 60 {
        1
    } else if deg >= 120 {
        -1
    } else {
        0
    }
}

fn merchant_validated_design(name: String, hull: crate::data::HullDef) -> ValidatedShipDesign {
    ValidatedShipDesign {
        schema_version: BLUEPRINT_SCHEMA_VERSION,
        name,
        main_gun_id: hull.main_gun_id.clone(),
        belt_armor_mm: hull.belt_armor_mm,
        deck_armor_mm: hull.deck_armor_mm,
        turret_armor_mm: hull.turret_armor_mm,
        tds_level: hull.stock_tds_level,
        armor_scheme: ArmorScheme::AllOrNothing,
        secondary_package: SecondaryPackage::Stock,
        torpedo_package: TorpedoPackage::Stock,
        propulsion_package: PropulsionPackage::Stock,
        displacement_tons: hull.tonnage,
        is_overweight: false,
        boiler_redundancy: 0,
        has_high_pressure_machinery: false,
        has_oxygen_torpedoes: false,
        has_heavy_torpedo_upgrade: false,
        max_speed_hex: hull.max_speed_hex,
        cruise_knots: hull.cruise_knots,
        severe_turn_penalty_pulses: hull.ship_class.severe_turn_penalty_pulses(),
        torpedo_defense: hull.torpedo_defense,
        flash_protection: hull.default_flash_protection,
        has_anti_flash_upgrade: false,
        floatplanes: 0,
        catapults: 0,
        smoke_charges: 0,
        extra_smoke_duration: 0,
        has_met_station: false,
        has_enhanced_fc: false,
        has_radar_fc: false,
        has_aa_director: false,
        has_elite_dc: false,
        has_aux_steering: false,
        has_deck_reload: false,
        has_enhanced_illum: false,
        has_fleet_radio: false,
        has_torpedo_director: false,
        is_flagship: false,
        total_tp: hull.base_tp,
        hull,
    }
}
