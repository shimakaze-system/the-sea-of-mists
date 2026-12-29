import type { CoordinatedAction, ShipBlueprintConfig, ShipOrder } from "@som/protocol";

export const TUTORIAL_SCENARIO_ID = "tutorial";
export const TUTORIAL_TP_BUDGET = 1200;

export const TUTORIAL_BLUE_FLEET: ShipBlueprintConfig[] = [
  {
    schema_version: 2,
    name: "HMS 訓練旗艦",
    hull_id: "bb_queen_elizabeth",
    main_gun_override: null,
    secondary_package: "Stock",
    torpedo_package: "Stock",
    propulsion_package: "Stock",
    belt_delta_mm: 0,
    deck_delta_mm: 0,
    turret_delta_mm: 0,
    armor_scheme: "AllOrNothing",
    equipment_ids: ["met_station", "fleet_radio", "star_shells"],
    flagship: true,
  },
  {
    schema_version: 2,
    name: "妙高型教學巡洋艦",
    hull_id: "ca_myoko",
    main_gun_override: null,
    secondary_package: "Stock",
    torpedo_package: "Stock",
    propulsion_package: "Stock",
    belt_delta_mm: 0,
    deck_delta_mm: 0,
    turret_delta_mm: 0,
    armor_scheme: "AllOrNothing",
    equipment_ids: ["floatplane_rig", "star_shells"],
    flagship: false,
  },
  {
    schema_version: 2,
    name: "吹雪型教學驅逐艦",
    hull_id: "dd_fubuki",
    main_gun_override: null,
    secondary_package: "Stock",
    torpedo_package: "Stock",
    propulsion_package: "Stock",
    belt_delta_mm: 0,
    deck_delta_mm: 0,
    turret_delta_mm: 0,
    armor_scheme: "AllOrNothing",
    equipment_ids: ["torp_reload"],
    flagship: false,
  },
  {
    schema_version: 2,
    name: "鳳翔型教學空母",
    hull_id: "cv_hosho",
    main_gun_override: null,
    secondary_package: "Stock",
    torpedo_package: "Stock",
    propulsion_package: "Stock",
    belt_delta_mm: 0,
    deck_delta_mm: 0,
    turret_delta_mm: 0,
    tds_level: 2,
    armor_scheme: "AllOrNothing",
    equipment_ids: ["aa_director"],
    flagship: false,
  },
];

export const TUTORIAL_RED_FLEET: ShipBlueprintConfig[] = [
  {
    schema_version: 2,
    name: "標靶巡戰·金剛",
    hull_id: "bc_kongo",
    main_gun_override: null,
    secondary_package: "Stock",
    torpedo_package: "Stock",
    propulsion_package: "Stock",
    belt_delta_mm: 0,
    deck_delta_mm: 0,
    turret_delta_mm: 0,
    armor_scheme: "AllOrNothing",
    equipment_ids: [],
    flagship: true,
  },
  {
    schema_version: 2,
    name: "標靶輕巡·奧馬哈",
    hull_id: "cl_omaha",
    main_gun_override: null,
    secondary_package: "Stock",
    torpedo_package: "Stock",
    propulsion_package: "Stock",
    belt_delta_mm: 0,
    deck_delta_mm: 0,
    turret_delta_mm: 0,
    armor_scheme: "AllOrNothing",
    equipment_ids: [],
    flagship: false,
  },
  {
    schema_version: 2,
    name: "標靶驅逐·先鋒",
    hull_id: "dd_v_and_w",
    main_gun_override: null,
    secondary_package: "Stock",
    torpedo_package: "Stock",
    propulsion_package: "Stock",
    belt_delta_mm: 0,
    deck_delta_mm: 0,
    turret_delta_mm: 0,
    armor_scheme: "AllOrNothing",
    equipment_ids: [],
    flagship: false,
  },
];

export type TutorialStepId =
  | "movement"
  | "gunnery"
  | "secondary"
  | "torpedo_multi"
  | "smoke_spotting"
  | "aviation"
  | "damage_control"
  | "cp_coord"
  | "interrupt_resolve"
  | "weather_victory";

export const TUTORIAL_STEPS: ReadonlyArray<{
  id: TutorialStepId;
  recommendedShipClass?: "BB" | "CA" | "DD" | "CV";
}> = [
  { id: "movement", recommendedShipClass: "DD" },
  { id: "gunnery", recommendedShipClass: "BB" },
  { id: "secondary", recommendedShipClass: "BB" },
  { id: "torpedo_multi", recommendedShipClass: "DD" },
  { id: "smoke_spotting", recommendedShipClass: "DD" },
  { id: "aviation", recommendedShipClass: "CV" },
  { id: "damage_control", recommendedShipClass: "BB" },
  { id: "cp_coord" },
  { id: "interrupt_resolve" },
  { id: "weather_victory" },
];

export interface TutorialProgressContext {
  shipOrders: Record<number, ShipOrder>;
  coordActions: CoordinatedAction[];
  turn: number;
  touchedMove: boolean;
  touchedGunnery: boolean;
  touchedSecondary: boolean;
  touchedTorpedoMulti: boolean;
  touchedSmoke: boolean;
  touchedAviation: boolean;
  touchedDc: boolean;
  touchedCoord: boolean;
  submittedTurn: boolean;
  hadInterrupt: boolean;
  inspectedTorpedo: boolean;
  firedStarShell: boolean;
}

export function evaluateTutorialProgress(
  ctx: TutorialProgressContext,
): Record<TutorialStepId, boolean> {
  const orders = Object.values(ctx.shipOrders);
  const hasMoveOrder = orders.some(
    (o) =>
      (o.telegraph !== undefined && o.telegraph !== null) ||
      (o.turn !== undefined && o.turn !== "None"),
  );
  const hasGunneryOrder = orders.some(
    (o) =>
      (o.primary_target !== undefined && o.primary_target !== null) ||
      (o.shell_pref !== undefined && o.shell_pref !== null) ||
      (o.salvo_mode !== undefined && o.salvo_mode !== null),
  );
  const hasSecondaryOrder = orders.some(
    (o) =>
      (o.secondary_stance !== undefined && o.secondary_stance !== null) ||
      (o.secondary_priority_target !== undefined && o.secondary_priority_target !== null),
  );
  const hasMultiSingleTorp = orders.some((o) => {
    const list = o.launch_torpedoes ?? [];
    const singles = list.filter((t) => (t.salvo_mode ?? "FullBroadside") === "SingleMount");
    return singles.length >= 2;
  });
  const hasSmokeOrder = orders.some((o) => Boolean(o.emit_smoke));
  const hasAviationOrder = orders.some(
    (o) =>
      (o.launch_air !== undefined && o.launch_air !== null) ||
      (o.launch_air_missions?.length ?? 0) > 0,
  );
  const hasDcOrder = orders.some((o) => o.dc_priority !== undefined && o.dc_priority !== null);
  const hasStarShell = orders.some((o) => Boolean(o.fire_star_shell));

  return {
    movement: ctx.touchedMove || hasMoveOrder,
    gunnery: ctx.touchedGunnery || hasGunneryOrder,
    secondary: ctx.touchedSecondary || hasSecondaryOrder,
    torpedo_multi: ctx.touchedTorpedoMulti || hasMultiSingleTorp,
    smoke_spotting: ctx.touchedSmoke || hasSmokeOrder,
    aviation: ctx.touchedAviation || hasAviationOrder,
    damage_control: ctx.touchedDc || hasDcOrder,
    cp_coord: ctx.touchedCoord || ctx.coordActions.length > 0,
    interrupt_resolve: ctx.submittedTurn || ctx.hadInterrupt || ctx.turn >= 2,
    weather_victory: ctx.firedStarShell || hasStarShell || ctx.inspectedTorpedo || ctx.turn >= 5,
  };
}
