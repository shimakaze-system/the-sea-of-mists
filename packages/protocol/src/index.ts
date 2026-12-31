export type ShipClass = "BB" | "BC" | "CA" | "CL" | "DD" | "CV" | "Merchant";
export type ScenarioMode =
  | "Meeting"
  | "Convoy"
  | "Breakthrough"
  | "SeaControl"
  | "meeting"
  | "convoy"
  | "breakthrough"
  | "sea_control";
export type WeatherKind = "Clear" | "LightMist" | "DenseFog" | "Rain" | "Rough" | "Night";
export type CoverDensity = "Dense" | "Light";
export type Telegraph = "Stop" | "Slow" | "Half" | "Full" | "Flank";
export type TurnCmd = "None" | "Left" | "Right";
export type ShellPreference = "Auto" | "PreferAP" | "PreferHE";
export type DcPriority = "Balanced" | "Flooding" | "Fire" | "PropulsionAndFc";
export type TorpedoSpreadMode = "Narrow" | "Wide";
export type TorpedoSide = "Port" | "Starboard";
export type TorpedoMountKind =
  | "Centerline"
  | "Port"
  | "Starboard"
  | "SubmergedPort"
  | "SubmergedStarboard";
export type TorpedoSpeedSetting = "Standard" | "HighSpeed";
export type TorpedoSalvoMode = "SingleMount" | "FullBroadside";

export interface TorpedoMountSpec {
  kind: TorpedoMountKind;
  tubes: number;
}

export interface TorpedoMountState {
  id: number;
  kind: TorpedoMountKind;
  tubes: number;
  loaded: boolean;
  reload_progress: number;
  reload_used: boolean;
}

export interface TorpedoLaunchOrder {
  dir: number;
  mode: TorpedoSpreadMode;
  speed_setting?: TorpedoSpeedSetting;
  salvo_mode?: TorpedoSalvoMode;
  mount_id?: number | null;
  pulse: number;
}

export type ShellType = "AP" | "HE";
export type TurretMount = "Fore" | "Aft" | "Midship" | "PortWing" | "StarboardWing";
export type TurretTrainedSide = "Center" | "Port" | "Starboard";
export type TurretStatus = "Operational" | { Jammed: { turns_left: number } } | "Destroyed";
export type SecondaryStance = "Auto" | "PriorityTarget" | "HoldFire";

export interface MainTurretSpec {
  label: string;
  mount: TurretMount;
  barrels: number;
}

export interface MainTurretState {
  id: number;
  label: string;
  mount: TurretMount;
  barrels: number;
  trained_side?: TurretTrainedSide;
  traverse_pulses_left?: number;
  status?: TurretStatus;
}

export interface SecondaryBatterySideState {
  total_barrels: number;
  operational: number;
  jammed: number;
  destroyed: number;
  jam_repair_turns: number;
}

export interface SecondaryBatteryState {
  port: SecondaryBatterySideState;
  starboard: SecondaryBatterySideState;
}
export const BLUEPRINT_SCHEMA_VERSION = 2 as const;

export type ArmorScheme = "AllOrNothing" | "Distributed";
export type SecondaryPackage =
  | "Stock"
  | "HeavyAntiSurface"
  | "DualPurposeAa"
  | "CloseInAaBoost"
  | "Removed";
export type TorpedoPackage = "Stock" | "HeavyOrOxygen" | "Removed";
export type PropulsionPackage =
  | "Stock"
  | "HighPressureBoost"
  | "CompartmentalizedRedundancy";

export interface CvAirWingConfig {
  recon: number;
  fighter: number;
  torpedo: number;
}

export type HullZone =
  | "Bow"
  | "ForeTurrets"
  | "Superstructure"
  | "MidshipsCitadel"
  | "AftTurrets"
  | "Stern";
export type FireZone = "Fore" | "Superstructure" | "Midships" | "Aft";
export type ZoneAppearance = "Intact" | "Damaged" | "Charred";

export type CritKind =
  | "MagazineDetonation"
  | "TurretBurnout"
  | "TorpedoMountDetonation"
  | "RudderJam"
  | "PropellerShaftHit"
  | "BoilerRupture"
  | "BoilerRoomDestroyed"
  | "BridgeFcHit"
  | "WaterlineBreach"
  | "StandardCitadel";

export interface Hex {
  q: number;
  r: number;
}

export interface GunDef {
  id: string;
  name: string;
  nation?: string;
  caliber_mm: number;
  shell_mass_kg: number;
  muzzle_vel_mps: number;
  drag_coeff: number;
  krupp_factor: number;
  max_range_hex: number;
  base_acc_near: number;
  base_acc_mid: number;
  base_acc_far: number;
  ap_damage: number;
  he_damage: number;
  he_fire_chance: number;
  reload_turns: number;
  shots_per_barrel: number;
  is_heavy: boolean;
  is_dual_purpose?: boolean;
  hidden?: boolean;
}

export interface TorpedoDef {
  id: string;
  name: string;
  nation?: string;
  speed_hex_per_turn: number;
  range_hex: number;
  damage_structure: number;
  damage_buoyancy: number;
  crit_chance: number;
  is_oxygen?: boolean;
}

export interface ClassRedline {
  ship_class: ShipClass;
  caliber_min_mm: number;
  caliber_max_mm: number;
  belt_min_mm: number;
  belt_max_mm: number;
  deck_min_mm: number;
  deck_max_mm: number;
  turret_min_mm: number;
  turret_max_mm: number;
  max_tds_level: number;
  min_speed_hex: number;
  max_speed_hex: number;
  equipment_slots: number;
  min_turn_interval_pulses: number;
  rudder_lag_pulses: number;
  severe_turn_penalty_pulses: number;
}

export interface HullDef {
  id: string;
  name: string;
  nation?: string;
  ship_class: ShipClass;
  base_tp: number;
  tonnage: number;
  overweight_tonnage?: number;
  max_tonnage?: number;
  max_speed_hex: number;
  cruise_knots: number;
  turn_interval_pulses: number;
  rudder_lag_pulses: number;
  structure: number;
  buoyancy: number;
  belt_armor_mm: number;
  deck_armor_mm: number;
  turret_armor_mm?: number;
  torpedo_defense: number;
  stock_tds_level?: number;
  main_gun_id: string;
  fore_turrets: number;
  aft_turrets: number;
  barrels_per_turret: number;
  main_turrets?: MainTurretSpec[];
  secondary_gun_id: string;
  secondary_barrels: number;
  torpedo_id: string;
  torpedo_tubes: number;
  torpedo_salvos: number;
  torpedo_mounts?: TorpedoMountSpec[];
  aa_rating: number;
  floatplanes: number;
  catapults?: number;
  carrier_recon_flights: number;
  carrier_torpedo_flights: number;
  carrier_fighter_flights: number;
  smoke_charges: number;
  default_flash_protection: boolean;
  size_spot_mod: number;
  equipment_slots: number;
  hidden?: boolean;
  campaign_only?: boolean;
  locked_refit?: boolean;
  unique_per_fleet?: boolean;
  default_equipment_ids?: string[];
}

export interface EquipmentDef {
  id: string;
  name: string;
  tp_cost: number;
  tonnage_cost?: number;
  mutex_group?: string | null;
  allowed_classes: ShipClass[];
  effect: string;
  hidden?: boolean;
}

export interface WeatherKeyframe {
  turn: number;
  weather: WeatherKind;
}

export interface ScenarioDef {
  id: string;
  name: string;
  mode: ScenarioMode;
  map_width: number;
  map_height: number;
  turn_limit: number;
  tp_budget: number;
  blue_tp_budget: number;
  red_tp_budget: number;
  convoy_merchants: number;
  wind_dir: number;
  wind_strength: number;
  objective_vp_per_turn: number;
  weather_schedule: WeatherKeyframe[];
}

export interface ShipBlueprintConfig {
  schema_version: number;
  name: string;
  hull_id: string;
  main_gun_override: string | null;
  secondary_package?: SecondaryPackage;
  torpedo_package?: TorpedoPackage;
  propulsion_package?: PropulsionPackage;
  cv_air_wing?: CvAirWingConfig | null;
  belt_delta_mm: number;
  deck_delta_mm: number;
  turret_delta_mm?: number;
  tds_level?: number | null;
  armor_scheme?: ArmorScheme;
  equipment_ids: string[];
  flagship: boolean;
  campaign_slot_id?: string | null;
}

export interface CampaignDef {
  id: string;
  name: string;
  description: string;
  order: number;
}

export interface CampaignStageReward {
  supply_points: number;
  unlock_tp_cap?: number | null;
  unlock_dockyard: boolean;
  unlock_hulls: string[];
  unlock_equipment: string[];
}

export interface CampaignRadioTransmission {
  seq: number;
  turn: number;
  pulse: number;
  speaker_key: string;
  text_key: string;
  tone: string;
  modal_pause: boolean;
}

export interface CampaignStageRules {
  require_screen_ship: boolean;
  allow_add_ships: boolean;
  max_added_ships: number | null;
  max_sortie_ships?: number | null;
  allow_remove_ships: boolean;
  allow_change_initial_hull: boolean;
  allowed_new_hulls: string[];
  allowed_new_classes: ShipClass[];
  allowed_new_nations: string[];
  allowed_equipment: string[] | null;
  forbidden_equipment: string[];
  new_ship_allowed_equipment: string[] | null;
  new_ship_forbidden_equipment: string[];
  new_ship_max_equipment_slots: number | null;
  forbidden_secondary_packages: SecondaryPackage[];
  forbidden_torpedo_packages: TorpedoPackage[];
  forbidden_propulsion_packages: PropulsionPackage[];
  allow_main_gun_swap: boolean;
  allow_armor_refit: boolean;
}

export interface CampaignShipSlot {
  slot_id: string;
  blueprint: ShipBlueprintConfig;
  removable: boolean | null;
  locked_fitting: boolean;
  locked_identity?: boolean;
  is_hero?: boolean;
}

export interface CampaignStageDef {
  id: string;
  campaign_id: string;
  order: number;
  prerequisite_stage_ids: string[];
  name: string;
  briefing: string;
  scenario_id: string;
  map_id?: string;
  time_schedule_id?: string;
  blue_tp_budget: number;
  red_tp_budget: number;
  seed: number | null;
  hero_slot_id?: string | null;
  hero_defeat_on_sink?: boolean;
  require_all_red_eliminated?: boolean;
  initial_objective_key?: string | null;
  placeholder_locked?: boolean;
  rewards?: CampaignStageReward;
  rules: CampaignStageRules;
  initial_blue_fleet: CampaignShipSlot[];
  red_fleet: ShipBlueprintConfig[];
}

export interface ValidatedShipDesign {
  schema_version?: number;
  name: string;
  hull: HullDef;
  main_gun_id: string;
  belt_armor_mm: number;
  deck_armor_mm: number;
  turret_armor_mm?: number;
  tds_level?: number;
  armor_scheme?: ArmorScheme;
  secondary_package?: SecondaryPackage;
  torpedo_package?: TorpedoPackage;
  propulsion_package?: PropulsionPackage;
  displacement_tons?: number;
  is_overweight?: boolean;
  boiler_redundancy?: number;
  has_high_pressure_machinery?: boolean;
  has_oxygen_torpedoes?: boolean;
  has_heavy_torpedo_upgrade?: boolean;
  max_speed_hex: number;
  cruise_knots: number;
  severe_turn_penalty_pulses: number;
  torpedo_defense: number;
  flash_protection: boolean;
  has_anti_flash_upgrade: boolean;
  floatplanes: number;
  catapults?: number;
  smoke_charges: number;
  extra_smoke_duration: number;
  has_met_station: boolean;
  has_enhanced_fc: boolean;
  has_radar_fc?: boolean;
  has_aa_director?: boolean;
  has_elite_dc?: boolean;
  has_aux_steering?: boolean;
  has_deck_reload: boolean;
  has_enhanced_illum: boolean;
  has_fleet_radio?: boolean;
  has_torpedo_director?: boolean;
  is_flagship: boolean;
  total_tp: number;
}

export interface PresetFleet {
  id: string;
  tp_budget: number;
  ships: ShipBlueprintConfig[];
}

export type TerrainKind = "DeepWater" | "Shoal" | "LowIsland" | "HighIsland";
export type TimeOfDay = "Day" | "Twilight" | "Night";
export type LocalClusterKind = "FogBank" | "Squall";
export type AirOpsForecast = "open" | "restricted" | "grounded";

export interface MapPresetDef {
  id: string;
  ranked_pool: boolean;
}

export interface TimeScheduleDef {
  id: string;
}

export type TurnTimerId = "fast_45" | "standard_90" | "relaxed_180" | "long_300" | "unlimited";

export interface TurnTimerPreset {
  id: TurnTimerId;
  planning_ms: number | null;
  interrupt_ms: number | null;
}

export const TURN_TIMER_IDS: readonly TurnTimerId[] = [
  "fast_45",
  "standard_90",
  "relaxed_180",
  "long_300",
  "unlimited",
] as const;

export const TURN_TIMER_PRESETS: Record<TurnTimerId, TurnTimerPreset> = {
  fast_45: { id: "fast_45", planning_ms: 45_000, interrupt_ms: 15_000 },
  standard_90: { id: "standard_90", planning_ms: 90_000, interrupt_ms: 20_000 },
  relaxed_180: { id: "relaxed_180", planning_ms: 180_000, interrupt_ms: 35_000 },
  long_300: { id: "long_300", planning_ms: 300_000, interrupt_ms: 45_000 },
  unlimited: { id: "unlimited", planning_ms: null, interrupt_ms: null },
};

export interface ForecastTurnView {
  turn: number;
  time_of_day: TimeOfDay;
  weather: WeatherKind | null;
  alt_weather: WeatherKind | null;
  confidence_pct: number;
  wind_dir: number | null;
  wind_strength: number | null;
  air_ops: AirOpsForecast | null;
}

export interface IncomingWeatherWarning {
  arrival_turn: number;
  kind: LocalClusterKind;
  hexes: Hex[];
}

export interface MetIntelSummary {
  tier: number;
  surviving_stations: number;
  total_stations: number;
  air_recon_synergy: boolean;
  degraded: boolean;
}

export interface CatalogData {
  guns: GunDef[];
  torpedoes: TorpedoDef[];
  redlines: ClassRedline[];
  hulls: HullDef[];
  equipment: EquipmentDef[];
  scenarios: ScenarioDef[];
  campaigns?: CampaignDef[];
  campaign_stages?: CampaignStageDef[];
  presets: PresetFleet[];
  map_presets?: MapPresetDef[];
  time_schedules?: TimeScheduleDef[];
}

export interface BallisticRow {
  range_hex: number;
  striking_vel_mps: number;
  angle_of_fall_deg: number;
  belt_pen_mm: number;
  deck_pen_mm: number;
  turret_pen_mm?: number;
  base_acc: number;
  zone: "belt_pen" | "deck_pen" | "immune";
  turret_pen?: boolean;
}

export interface BallisticsResult {
  gun_id: string;
  belt_mm: number;
  deck_mm: number;
  turret_mm?: number;
  immunity_zone: [number, number] | null;
  turret_immunity_zone?: [number, number] | null;
  rows: BallisticRow[];
}

export type AirKind = "Recon" | "Fighter" | "Torpedo";
export type AirMission =
  | { SectorRecon: { center: Hex } }
  | { ArtillerySpotting: { target_ship_id: number; spot_for_ship_id?: number | null } }
  | { FighterIntercept: { center: Hex; escort_ship_id?: number | null } }
  | { TorpedoHarassment: { target_ship_id: number } }
  | "ReturnToCarrier";

export interface AirFlight {
  id: number;
  owner_side: number;
  home_ship_id: number;
  is_floatplane: boolean;
  kind: AirKind;
  pos: Hex;
  prev_pos?: Hex | null;
  last_known_dest: Hex;
  speed_hex_per_turn: number;
  recon_radius: number;
  endurance_turns: number;
  mission: AirMission;
  strength: number;
  max_strength?: number;
  waiting_heavy_fire_recovery?: boolean;
  torpedo_loaded: boolean;
  active: boolean;
}

export interface TorpedoSpread {
  id: number;
  salvo_id?: number;
  owner_side: number;
  source_ship_id: number;
  pos: Hex;
  dir: number;
  step_parity?: number;
  depth_layer: string;
  mode: TorpedoSpreadMode;
  speed_setting?: TorpedoSpeedSetting;
  speed_hex_per_turn: number;
  range_remaining: number;
  distance_traveled?: number;
  armed?: boolean;
  count: number;
  damage_structure: number;
  damage_buoyancy: number;
  crit_chance: number;
  is_wall?: boolean;
  is_aerial?: boolean;
  is_oxygen?: boolean;
  spotted_by: [boolean, boolean];
  active: boolean;
  trail?: Hex[];
  tested_ships?: number[];
}

export interface ShipState {
  id: number;
  side: number;
  design: ValidatedShipDesign;
  pos: Hex;
  facing: number;
  depth_layer: string;
  is_flagship: boolean;
  is_merchant: boolean;
  telegraph: Telegraph;
  speed_hex: number;
  last_positions: Hex[];
  structure: number;
  max_structure: number;
  buoyancy: number;
  max_buoyancy: number;
  sealed_buoyancy_loss?: number;
  zone_hp?: [number, number, number, number, number, number];
  flooding_severity: number;
  fire_stacks: number;
  fire_zones?: [boolean, boolean, boolean, boolean];
  alive: boolean;
  disengaged: boolean;
  magazine_detonated: boolean;
  fore_turrets_ok: number;
  aft_turrets_ok: number;
  rudder_jam_turns: number;
  rudder_jam_dir: TurnCmd;
  rudder_damaged_turns: number;
  boiler_damage_turns: number;
  boiler_rooms_destroyed?: number;
  shafts_damaged?: number;
  bow_trim_penalty?: boolean;
  aa_damage_stacks?: number;
  fc_damage_turns: number;
  flight_deck_damaged_turns: number;
  pulses_since_turn: number;
  pending_turn: [TurnCmd, number] | null;
  turning_cooldown_pulses: number;
  collision_stun_pulses?: number;
  primary_target: number | null;
  straddle_target: number | null;
  straddle_bonus: number;
  shell_pref: ShellPreference;
  fired_recently: boolean;
  last_fired_target?: number | null;
  main_turrets?: MainTurretState[];
  secondary_battery?: SecondaryBatteryState;
  secondary_stance?: SecondaryStance;
  secondary_priority_target?: number | null;
  last_secondary_targets?: number[];
  cease_fire_active?: boolean;
  torpedo_salvos_left: number;
  torpedo_reload_progress: number;
  deck_reload_used: boolean;
  torpedo_mounts?: TorpedoMountState[];
  smoke_charges_left: number;
  smoke_active: boolean;
  smoke_turns_left: number;
  star_shells_left: number;
  illuminated_turns: number;
  searchlight_on?: boolean;
  searchlight_dir?: number;
  floatplanes_left: number;
  recon_flights_left: number;
  torpedo_flights_left: number;
  fighter_flights_left: number;
  rearming_flights: [AirKind, number][];
  rearming_floatplanes?: number[];
  pending_air_launch?: [number, AirMission] | null;
  dc_priority: DcPriority;
  dc_boost_this_turn: boolean;
  concentrated_fire_this_turn: boolean;
  concentrated_fire_group_id?: number | null;
  emergency_used_pulse?: number | null;
  emergency_telegraph_used_turn?: boolean;
  turned_sharply_this_turn?: boolean;
}

export interface StarShellZone {
  id: number;
  owner_side: number;
  center: Hex;
  radius: number;
  turns_left: number;
}

export interface SearchlightBeamView {
  ship_id: number;
  owner_side: number;
  origin: Hex;
  dir: number;
  range_hex: number;
}

export interface SpottedEnemyView {
  id: number;
  ship_class: ShipClass;
  hull_id?: string;
  pos: Hex;
  facing: number;
  approx_speed_hex: number;
  visible_fire: boolean;
  fire_zones?: [boolean, boolean, boolean, boolean];
  zone_appearances?: [
    ZoneAppearance,
    ZoneAppearance,
    ZoneAppearance,
    ZoneAppearance,
    ZoneAppearance,
    ZoneAppearance,
  ];
  heavy_draft?: boolean;
  destroyed_turret_labels?: string[];
  visible_attack_target?: number | null;
  illuminated?: boolean;
  searchlight_on?: boolean;
  searchlight_dir?: number | null;
  searchlight_range_hex?: number;
}

export interface ContactCueView {
  cue_center: Hex;
  radius_hex: number;
}

export type InterruptTrigger =
  | { NewEnemySpotted: { enemy_ship_id: number; class: ShipClass } }
  | { TorpedoWakeSpotted: { spread_id: number } }
  | { AmbushedByUnseen: { victim_ship_id: number } }
  | { CriticalModuleHit: { ship_id: number; crit: CritKind } }
  | { FireDangerWarning: { ship_id: number; fire_stacks: number } };

export type LogEventPayload =
  | { type: "star_shell"; ship_id: number; radius: number }
  | { type: "searchlight_toggled"; ship_id: number; on: boolean; dir?: number | null }
  | { type: "emergency_order"; side: number; ship_id: number; action: EmergencyAction; cp_cost: number }
  | { type: "formation_detached"; ship_id: number }
  | { type: "convoy_escaped"; ship_id: number; ship_name: string; vp: number }
  | { type: "breakthrough_escaped"; ship_id: number; ship_name: string }
  | { type: "disengaged"; ship_id: number; ship_name: string }
  | { type: "collision"; ship_a_id: number; ship_b_id: number }
  | { type: "torpedo_launch"; ship_id: number; spread_id: number; count?: number; speed_setting?: TorpedoSpeedSetting }
  | { type: "aerial_torpedo_drop"; flight_id: number; spread_id: number; count?: number }
  | { type: "torpedo_hit"; spread_id: number; target_ship_id: number; hits: number; friendly_fire?: boolean }
  | { type: "torpedo_dud"; spread_id: number; target_ship_id: number; friendly_fire?: boolean }
  | {
      type: "gun_salvo";
      attacker_id: number;
      target_id: number;
      attacker_pos?: Hex | null;
      target_pos: Hex;
      shots: number;
      hits: number;
      is_secondary?: boolean;
      caliber_mm?: number;
      shell_type?: ShellType | null;
      citadels?: number;
      bounces?: number;
      overpens?: number;
    }
  | { type: "turret_damaged"; ship_id: number; turret_label: string; destroyed: boolean }
  | { type: "secondary_damaged"; ship_id: number; side: TorpedoSide; destroyed: boolean }
  | { type: "air_shot_down_by_aa"; flight_id: number; target_ship_id: number; is_floatplane?: boolean }
  | { type: "air_damaged_by_aa"; flight_id: number; target_ship_id: number; is_floatplane?: boolean }
  | { type: "air_repelled_by_aa"; flight_id: number; target_ship_id: number; is_floatplane?: boolean }
  | { type: "flight_launched"; ship_id: number; flight_id: number; is_floatplane: boolean; mission_kind: string }
  | { type: "flight_recovered"; ship_id: number; flight_id: number; is_floatplane: boolean }
  | { type: "flight_lost"; ship_id?: number | null; flight_id: number; is_floatplane: boolean; reason: string }
  | { type: "flight_launch_aborted"; ship_id: number; reason: string }
  | { type: "fighter_shot_down_flight"; fighter_id: number; target_flight_id: number }
  | { type: "fighter_drove_off_flight"; fighter_id: number; target_flight_id: number }
  | {
      type: "magazine_detonation";
      ship_id: number;
      ship_name: string;
      attacker_id: number | null;
      from_fire: boolean;
    }
  | {
      type: "ship_sunk";
      ship_id: number;
      ship_class?: ShipClass | null;
      cause?: string;
    }
  | {
      type: "cp_changed";
      side: number;
      delta: number;
      cp_after: number;
      cp_cap: number;
      reason: CpChangeReason;
    }
  | {
      type: "coordinated_action_executed";
      side: number;
      action_kind: string;
      ship_ids: number[];
      target_ship_id?: number | null;
      target_hex?: Hex | null;
    }
  | {
      type: "torpedo_wall_ship_canceled";
      ship_id: number;
    }
  | {
      type: "grounding";
      ship_id: number;
      terrain: TerrainKind;
      damage: number;
    }
  | {
      type: "weather_shift";
      weather: WeatherKind;
      time_of_day: TimeOfDay;
      wind_dir: number;
      wind_strength: number;
    }
  | {
      type: "campaign_comms";
      speaker_key: string;
      text_key: string;
    }
  | {
      type: "reinforcement_arrived";
      side: number;
      ship_name: string;
      hull_id: string;
    };

export type CpChangeReason =
  | "flagship_turn_regen"
  | "flagship_radio_regen"
  | "backup_radio_regen"
  | "intel_spotting"
  | "main_straddle"
  | "enemy_sunk"
  | "enemy_flagship_sunk"
  | "coordinated_action"
  | "emergency_order";

export interface CpStatusSummary {
  cp_cap: number;
  regen_preview: number;
  flagship_alive: boolean;
  flagship_bridge_damaged: boolean;
  flagship_has_radio: boolean;
  backup_radio_active: boolean;
  intel_cp_earned_turn: number;
  intel_cp_cap_turn: number;
}

export interface PulseEvent {
  turn: number;
  pulse: number;
  kind: string;
  message: string;
  ship_id: number | null;
  target_id: number | null;
  detail: string;
  visible_to_side: number | null;
  payload?: LogEventPayload | null;
}

export interface BattleStats {
  shots_fired: number;
  hits: number;
  citadels: number;
  magazine_detonations: number;
  torpedoes_launched: number;
  torpedo_hits: number;
  collisions: number;
  interrupts_triggered: number;
  ships_sunk: [number, number];
  ships_disengaged: [number, number];
}

export type PhaseValue =
  | "Planning"
  | "EndOfTurn"
  | { Resolving: { pulse: number } }
  | { InterruptPause: { pulse: number; pending_sides: [boolean, boolean] } }
  | { Finished: { winner: number | null; reason: string } };

export interface SpottedTorpedoView {
  id: number;
  salvo_id?: number;
  pos: Hex;
  dir: number;
  step_parity?: number;
  mode: TorpedoSpreadMode;
  speed_setting?: TorpedoSpeedSetting;
  speed_hex_per_turn: number;
  armed?: boolean;
  is_aerial?: boolean;
  is_oxygen?: boolean;
  count: number;
  trail?: Hex[];
}

export interface SpottedEnemyFlightView {
  id: number;
  owner_side: number;
  pos: Hex;
  is_floatplane: boolean;
  kind: AirKind;
  strength: number;
  max_strength: number;
  heading_to?: Hex | null;
}

export interface VpSunkEntry {
  ship_id: number;
  ship_class: ShipClass | null;
  hull_id?: string | null;
  ship_name?: string | null;
  points: number;
  is_merchant?: boolean;
  bonus_flagship_or_cv?: boolean;
}

export interface VpCrippledEntry {
  ship_id: number;
  ship_class: ShipClass;
  hull_id?: string;
  ship_name?: string | null;
  points: number;
}

export interface VpBreakdownSideView {
  total_vp: number;
  objective_vp: number;
  sunk_vp: number;
  convoy_vp: number;
  breakthrough_vp: number;
  crippled_vp: number;
  sunk_ships?: VpSunkEntry[];
  crippled_ships?: VpCrippledEntry[];
  has_fog_caveat?: boolean;
}

export interface PlayerView {
  side: number;
  turn: number;
  turn_limit: number;
  scenario_mode?: ScenarioMode;
  map_id?: string;
  time_schedule_id?: string;
  map_width: number;
  map_height: number;
  phase_label: string;
  cp: number;
  cp_cap?: number;
  cp_regen_preview?: number;
  cp_status?: CpStatusSummary;
  vp: number;
  enemy_vp: number;
  vp_breakdown?: VpBreakdownSideView;
  enemy_vp_breakdown?: VpBreakdownSideView;
  weather: WeatherKind;
  time_of_day?: TimeOfDay;
  wind_dir: number;
  wind_strength?: number;
  objective_hex: Hex;
  objective_hexes: Hex[];
  forecast: [number, WeatherKind][];
  forecast_trend: string | null;
  detailed_forecast?: ForecastTurnView[];
  met_intel?: MetIntelSummary;
  incoming_weather_warnings?: IncomingWeatherWarning[];
  terrain_cells?: [Hex, TerrainKind][];
  squall_cells?: Hex[];
  friendly_ships: ShipState[];
  friendly_flights: AirFlight[];
  friendly_torpedoes?: TorpedoSpread[];
  spotted_enemies: SpottedEnemyView[];
  spotted_enemy_flights?: SpottedEnemyFlightView[];
  contact_cues: ContactCueView[];
  spotted_enemy_torpedoes: [number, Hex, number][];
  spotted_torpedo_details?: SpottedTorpedoView[];
  smoke_cells: [Hex, CoverDensity][];
  star_shell_zones?: StarShellZone[];
  searchlight_beams?: SearchlightBeamView[];
  interrupt_pending_for_me: boolean;
  interrupt_post_gunnery?: boolean;
  my_interrupt_triggers: InterruptTrigger[];
  events: PulseEvent[];
  finished: [number | null, string] | null;
  campaign_objective_key?: string | null;
  campaign_transmissions?: CampaignRadioTransmission[];
}

export interface GodView {
  scenario_id: string;
  scenario_mode?: ScenarioMode;
  map_id?: string;
  time_schedule_id?: string;
  turn: number;
  turn_limit: number;
  map_width: number;
  map_height: number;
  phase: PhaseValue;
  weather: WeatherKind;
  time_of_day?: TimeOfDay;
  wind_dir: number;
  wind_strength?: number;
  objective_hex: Hex;
  objective_hexes: Hex[];
  terrain_cells?: [Hex, TerrainKind][];
  squall_cells?: Hex[];
  cp: [number, number];
  cp_cap?: [number, number];
  vp: [number, number];
  vp_breakdowns?: [VpBreakdownSideView, VpBreakdownSideView];
  ships: ShipState[];
  torpedoes: TorpedoSpread[];
  flights: AirFlight[];
  smoke_cells: [Hex, CoverDensity][];
  star_shell_zones?: StarShellZone[];
  searchlight_beams?: SearchlightBeamView[];
  events: PulseEvent[];
  stats: BattleStats;
}

export interface ShipOrder {
  ship_id: number;
  telegraph?: Telegraph | null;
  turn?: TurnCmd;
  primary_target?: number | null;
  clear_primary_target?: boolean;
  cease_fire?: boolean;
  shell_pref?: ShellPreference | null;
  secondary_stance?: SecondaryStance | null;
  secondary_priority_target?: number | null;
  clear_secondary_priority_target?: boolean;
  launch_torpedo?: [number, TorpedoSpreadMode, number] | null;
  launch_torpedoes?: TorpedoLaunchOrder[];
  emit_smoke?: boolean | null;
  dc_priority?: DcPriority | null;
  launch_air?: AirMission | null;
  launch_air_missions?: AirMission[];
  fire_star_shell?: Hex | null;
  searchlight_on?: boolean | null;
  searchlight_dir?: number | null;
}

export type CoordinatedAction =
  | {
      TorpedoWall: {
        ship_ids: number[];
        target_ship_id?: number | null;
        target_hex?: Hex | null;
        pulse: number;
        speed_setting?: TorpedoSpeedSetting;
      };
    }
  | { ConcentratedFire: { ship_ids: number[]; target_ship_id: number } }
  | { EmergencyDcPush: { ship_id: number } };

export interface TurnOrders {
  ship_orders: ShipOrder[];
  coordinated_actions: CoordinatedAction[];
}

export type EmergencyAction =
  | { Turn: TurnCmd }
  | { ChangeTelegraph: Telegraph }
  | { ShiftFire: number | null }
  | { EmergencyTorpedo: { dir: number; mode: TorpedoSpreadMode; speed_setting?: TorpedoSpeedSetting } }
  | "ExtinguishSearchlight"
  | { SweepSearchlight: { dir: number } };

export interface EmergencyOrder {
  ship_id: number;
  action: EmergencyAction;
}

// --- Auth, Lobby, Matchmaking, Replay & Room Protocol ---

export interface PasskeySummary {
  id: string;
  device_name: string;
  created_at: number;
  last_used_at: number | null;
}

export interface UserProfile {
  id: string;
  display_name: string;
  is_guest: boolean;
  elo: number;
  wins: number;
  losses: number;
  draws: number;
  passkeys?: PasskeySummary[];
}

export interface BlueprintRecord {
  id: string;
  share_code: string;
  owner_id: string;
  owner_name?: string;
  name: string;
  tp_budget: number;
  total_tp: number;
  config_json: ShipBlueprintConfig[];
  is_public: boolean;
  created_at: number;
  updated_at: number;
}

export interface RoomSummary {
  room_id: string;
  title: string;
  scenario_id: string;
  map_id?: string;
  time_schedule_id?: string;
  turn_timer_id?: TurnTimerId;
  tp_budget: number;
  is_ranked: boolean;
  has_password: boolean;
  invite_code: string;
  host_name: string;
  host_user_id?: string;
  is_public?: boolean;
  players_count: number;
  status: "waiting" | "active" | "finished";
  created_at: number;
  expires_at?: number | null;
}

export interface MatchSummary {
  id: string;
  room_id: string;
  scenario_id: string;
  tp_budget: number;
  is_ranked: boolean;
  blue_user_id: string;
  red_user_id: string;
  blue_name: string;
  red_name: string;
  winner_side: number | null;
  result_reason: string;
  turns: number;
  blue_vp: number;
  red_vp: number;
  blue_elo_delta: number;
  red_elo_delta: number;
  replay_storage: string;
  finished_at: number;
}

export interface ReplayCommandEntry {
  seq: number;
  turn: number;
  pulse: number;
  kind: "turn_orders" | "interrupt_orders" | "timeout_auto";
  side: number;
  payload: unknown;
}

export interface ReplayArchive {
  version: number;
  match_id?: string;
  scenario_id: string;
  map_id?: string;
  time_schedule_id?: string;
  tp_budget: number;
  seed: string;
  blue_name: string;
  red_name: string;
  blue_fleet: ShipBlueprintConfig[];
  red_fleet: ShipBlueprintConfig[];
  commands: ReplayCommandEntry[];
  result: {
    winner: number | null;
    reason: string;
    turns: number;
    blue_vp: number;
    red_vp: number;
  };
  created_at: number;
}

export type ClientToRoomMsg =
  | { type: "select_fleet"; fleet: ShipBlueprintConfig[] }
  | { type: "set_ready"; ready: boolean }
  | { type: "submit_orders"; orders: TurnOrders }
  | { type: "submit_interrupt"; orders: EmergencyOrder[] }
  | { type: "disband_room" }
  | { type: "forfeit" }
  | { type: "ping" };

export interface RoomMemberState {
  user_id: string;
  display_name: string;
  side: 0 | 1 | null;
  ready: boolean;
  connected: boolean;
  fleet_valid: boolean;
  fleet_tp: number;
  submitted_this_phase: boolean;
}

export type RoomToClientMsg =
  | {
      type: "room_state";
      room_id: string;
      title: string;
      scenario_id: string;
      map_id?: string;
      time_schedule_id?: string;
      turn_timer_id?: TurnTimerId;
      tp_budget: number;
      is_ranked: boolean;
      invite_code: string;
      host_user_id?: string;
      status: "waiting" | "active" | "finished";
      my_side: number | null;
      members: RoomMemberState[];
      deadline_ms: number | null;
      match_id: string | null;
      view: PlayerView | null;
      sync_mask: boolean;
      opponent_connected: boolean;
    }
  | {
      type: "pulse_frame";
      turn: number;
      pulse: number;
      view: PlayerView;
      deadline_ms: number | null;
      sync_mask: boolean;
      jitter_ms: number;
    }
  | {
      type: "planning_ready";
      turn: number;
      view: PlayerView;
      deadline_ms: number | null;
    }
  | {
      type: "match_finished";
      match_id: string;
      winner: number | null;
      reason: string;
      blue_vp: number;
      red_vp: number;
      elo_delta: number;
      view: PlayerView;
    }
  | { type: "room_closed"; reason: "waiting_timeout" | "empty_timeout" | "disbanded" }
  | { type: "error"; message: string }
  | { type: "pong" };

export type LobbyServerMsg =
  | { type: "rooms_update"; rooms: RoomSummary[]; online: number }
  | { type: "pong" };

export type MatchmakerClientMsg =
  | {
      type: "enqueue";
      mode: "casual" | "ranked";
      tp_budget: number;
      scenarios: string[];
      fleet: ShipBlueprintConfig[];
    }
  | { type: "cancel" }
  | { type: "ping" };

export type MatchmakerServerMsg =
  | {
      type: "queued";
      mode: "casual" | "ranked";
      position: number;
      enqueued_at: number;
      expires_at: number;
    }
  | { type: "timed_out"; waited_ms: number }
  | { type: "cancelled" }
  | {
      type: "match_found";
      room_id: string;
      scenario_id: string;
      map_id?: string;
      tp_budget: number;
      is_ranked: boolean;
    }
  | { type: "error"; message: string }
  | { type: "pong" };

// --- Authoritative Single-Player Campaign Progression & Economy ---

export const CAMPAIGN_SUBSYSTEM_UNLOCK_COST = 15;
export const CAMPAIGN_MAX_ROSTER_SHIPS = 8;

export function computeHullRecruitCost(baseTp: number): number {
  return Math.max(25, Math.round(baseTp * 0.8));
}

export function computeHullRepairCost(baseTp: number): number {
  return Math.ceil(computeHullRecruitCost(baseTp) * 0.5);
}

export function computeEquipmentPurchaseCost(tpCost: number): number {
  return Math.max(15, tpCost * 2);
}

export interface CampaignUnlockedSubsystems {
  secondary_packages: SecondaryPackage[];
  torpedo_packages: TorpedoPackage[];
  propulsion_packages: PropulsionPackage[];
}

export interface CampaignRosterShip {
  ship_id: string;
  slot_id: string | null;
  is_hero: boolean;
  locked_identity: boolean;
  needs_repair: boolean;
  blueprint: ShipBlueprintConfig;
  unlocked_subsystems: CampaignUnlockedSubsystems;
}

export interface CampaignStageRecord {
  completed: boolean;
  best_turns: number;
  best_vp: number;
  completed_at: number;
}

export interface CampaignClearProof {
  stage_id: string;
  seed: string;
  blue_fleet: ShipBlueprintConfig[];
  sortie_roster_ids?: string[];
  commands: ReplayCommandEntry[];
  claimed_turns: number;
  claimed_vp: number;
  recorded_at: number;
}

export interface CampaignSaveState {
  version: 2;
  campaign_id: string;
  supply_points: number;
  tp_cap: number;
  dockyard_unlocked: boolean;
  unlocked_hulls: string[];
  unlocked_equipment: string[];
  warehouse_equipment: Record<string, number>;
  roster: CampaignRosterShip[];
  stages: Record<string, CampaignStageRecord>;
  updated_at: number;
}

export type CampaignActionRequest =
  | { kind: "recruit_ship"; hull_id: string; name: string }
  | { kind: "dismiss_ship"; ship_id: string }
  | { kind: "repair_ship"; ship_id: string }
  | { kind: "buy_equipment"; equipment_id: string; quantity?: number }
  | {
      kind: "unlock_subsystem";
      ship_id: string;
      category: "secondary" | "torpedo" | "propulsion";
      package_id: string;
    }
  | { kind: "refit_ship"; ship_id: string; blueprint: ShipBlueprintConfig }
  | { kind: "reset_campaign" };

export interface CampaignCompleteStageRequest {
  stage_id: string;
  seed: string;
  blue_fleet: ShipBlueprintConfig[];
  sortie_roster_ids?: string[];
  commands: ReplayCommandEntry[];
}

export interface CampaignRewardSummary {
  first_clear: boolean;
  supply_awarded: number;
  tp_cap_unlocked: number | null;
  dockyard_unlocked_now: boolean;
  hulls_unlocked: string[];
  equipment_unlocked: string[];
  ships_marked_damaged: string[];
}

export interface CampaignCompleteStageResponse {
  save: CampaignSaveState;
  rewards: CampaignRewardSummary;
  verified_turns: number;
  verified_vp: number;
}

