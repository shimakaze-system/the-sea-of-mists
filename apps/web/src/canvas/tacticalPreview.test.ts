import { describe, expect, it } from "vitest";
import type {
  CatalogData,
  GunDef,
  PlayerView,
  ShipState,
  SpottedEnemyView,
  TorpedoDef,
  TorpedoMountState,
  TorpedoSpread,
} from "@som/protocol";
import {
  HEX_DIRS,
  hexLineTo,
  hexToOffset,
  hexToWorld,
  isCrossingT,
  offsetToHex,
  relativeArc,
  stepHex,
  vectorToFacing,
  worldToHex,
} from "./hexMath";
import {
  buildTurnWeatherTransition,
  canTurretFireArc,
  collectVisibleTorpedoes,
  computeBallistics,
  computeCombinedWeatherEffects,
  computeEmergencyOptions,
  computeEmergencyPreview,
  computeReachableMoves,
  computeSearchlightConeHexes,
  computeTorpedoPreview,
  effectiveMaxSpeed,
  emergencyActionCpCost,
  estimateGunneryHit,
  evaluateArmorZone,
  evaluateCarrierFlightDeck,
  evaluateCarrierMissionBlockReasons,
  evaluateCountdownHalfAlert,
  evaluateFloatplaneBlockReasons,
  evaluateIlluminationBlockReasons,
  findShipTorpedoDef,
  getEligibleMountsForDir12,
  groupTorpedoMounts,
  movementPulses,
  normalizeGodTorpedoes,
  secondaryEffectiveRange,
  simulateTorpedoInterceptAnimation,
  stepTelegraph,
  type CanvasTorpedo,
} from "./tacticalPreview";

function makeShip(overrides: Partial<ShipState> = {}): ShipState {
  const hullClass = overrides.design?.hull.ship_class ?? "DD";
  const isDd = hullClass === "DD";
  const base: ShipState = {
    id: 1,
    side: 0,
    design: {
      name: isDd ? "Fubuki" : "Nagato",
      hull: {
        id: isDd ? "dd_fubuki" : "bb_nagato",
        name: isDd ? "Fubuki" : "Nagato",
        ship_class: hullClass,
        base_tp: 100,
        tonnage: isDd ? 2000 : 33000,
        max_speed_hex: isDd ? 5 : 3,
        cruise_knots: isDd ? 35 : 25,
        turn_interval_pulses: isDd ? 1 : 2,
        rudder_lag_pulses: isDd ? 0 : 2,
        structure: 100,
        buoyancy: 100,
        belt_armor_mm: 50,
        deck_armor_mm: 25,
        torpedo_defense: 10,
        main_gun_id: "gun_127_ijn",
        fore_turrets: 1,
        aft_turrets: 2,
        barrels_per_turret: 2,
        secondary_gun_id: "gun_127_ijn",
        secondary_barrels: 0,
        torpedo_id: "torp_610_ijn",
        torpedo_tubes: isDd ? 9 : 4,
        torpedo_salvos: 2,
        aa_rating: 1,
        floatplanes: 0,
        carrier_recon_flights: 0,
        carrier_torpedo_flights: 0,
        carrier_fighter_flights: 0,
        smoke_charges: 2,
        default_flash_protection: false,
        size_spot_mod: 0,
        equipment_slots: 2,
      },
      main_gun_id: "gun_127_ijn",
      belt_armor_mm: 50,
      deck_armor_mm: 25,
      max_speed_hex: isDd ? 5 : 3,
      cruise_knots: isDd ? 35 : 25,
      severe_turn_penalty_pulses: 1,
      torpedo_defense: 10,
      flash_protection: false,
      has_anti_flash_upgrade: false,
      floatplanes: 0,
      smoke_charges: 2,
      extra_smoke_duration: 0,
      has_met_station: false,
      has_enhanced_fc: false,
      has_deck_reload: false,
      has_enhanced_illum: false,
      is_flagship: false,
      total_tp: 100,
    },
    pos: offsetToHex(12, 10),
    facing: 1, // NE
    depth_layer: "Surface",
    is_flagship: false,
    is_merchant: false,
    telegraph: "Half",
    speed_hex: 2,
    last_positions: [],
    structure: 100,
    max_structure: 100,
    buoyancy: 100,
    max_buoyancy: 100,
    flooding_severity: 0,
    fire_stacks: 0,
    alive: true,
    disengaged: false,
    magazine_detonated: false,
    fore_turrets_ok: 1,
    aft_turrets_ok: 2,
    rudder_jam_turns: 0,
    rudder_jam_dir: "None",
    rudder_damaged_turns: 0,
    boiler_damage_turns: 0,
    fc_damage_turns: 0,
    flight_deck_damaged_turns: 0,
    pulses_since_turn: 6,
    pending_turn: null,
    turning_cooldown_pulses: 0,
    primary_target: null,
    straddle_target: null,
    straddle_bonus: 0,
    shell_pref: "Auto",
    fired_recently: false,
    torpedo_salvos_left: 2,
    torpedo_reload_progress: 0,
    deck_reload_used: false,
    smoke_charges_left: 2,
    smoke_active: false,
    smoke_turns_left: 0,
    star_shells_left: 0,
    illuminated_turns: 0,
    floatplanes_left: 0,
    recon_flights_left: 0,
    torpedo_flights_left: 0,
    fighter_flights_left: 0,
    rearming_flights: [],
    dc_priority: "Balanced",
    dc_boost_this_turn: false,
    concentrated_fire_this_turn: false,
  };
  return { ...base, ...overrides };
}

const TORP_DEF: TorpedoDef = {
  id: "torp_610_ijn",
  name: "IJN 61cm",
  speed_hex_per_turn: 5,
  range_hex: 8,
  damage_structure: 40,
  damage_buoyancy: 45,
  crit_chance: 0.25,
};

const CATALOG: CatalogData = {
  guns: [],
  torpedoes: [TORP_DEF],
  redlines: [],
  hulls: [],
  equipment: [],
  scenarios: [],
  presets: [],
};

describe("flat-top odd-q hexMath", () => {
  it("round-trips offset <-> axial and world <-> axial", () => {
    for (let col = 0; col < 24; col++) {
      for (let row = 0; row < 18; row++) {
        const h = offsetToHex(col, row);
        expect(hexToOffset(h)).toEqual({ col, row });
        const w = hexToWorld(h, 22);
        expect(worldToHex(w.x, w.y, 22)).toEqual(h);
      }
    }
  });

  it("maps all 6 direction vectors via vectorToFacing", () => {
    for (let dir = 0; dir < 6; dir++) {
      const w = hexToWorld(HEX_DIRS[dir], 10);
      expect(vectorToFacing(w.x, w.y)).toBe(dir);
    }
  });

  it("computes broadside firing arcs matching som-core", () => {
    expect(relativeArc(0, 0)).toBe("Bow");
    expect(relativeArc(0, 1)).toBe("Starboard");
    expect(relativeArc(0, 2)).toBe("Starboard");
    expect(relativeArc(0, 3)).toBe("Aft");
    expect(relativeArc(0, 4)).toBe("Port");
    expect(relativeArc(0, 5)).toBe("Port");
  });
});

describe("tacticalPreview rules parity", () => {
  it("enforces Flank requires already being at Full telegraph", () => {
    expect(stepTelegraph("Half", "Flank", 2)).toBe("Full");
    expect(stepTelegraph("Full", "Flank", 1)).toBe("Flank");
    expect(stepTelegraph("Stop", "Full", 1)).toBe("Slow");
    expect(stepTelegraph("Stop", "Full", 2)).toBe("Half");
  });

  it("enumerates DD reachable moves with max_delta=2 and zero rudder lag", () => {
    const dd = makeShip({ telegraph: "Half", facing: 0 });
    const opts = computeReachableMoves(dd, 28, 20);
    // Stop, Slow, Half, Full (Flank capped to Full from Half)
    const stopOpt = opts.find((o) => o.telegraph === "Stop");
    expect(stopOpt).toBeTruthy();
    expect(opts.filter((o) => o.telegraph === "Stop")).toHaveLength(1); // Cannot turn when stopped

    const fullRight = opts.find((o) => o.telegraph === "Full" && o.turn === "Right");
    expect(fullRight).toBeTruthy();
    expect(fullRight!.lagPulses).toBe(0);
    expect(fullRight!.endFacing).toBe(1); // Immediately turned North->NE
    expect(fullRight!.path.length).toBe(5); // origin + 4 hexes at speed 4
  });

  it("models BB rudder lag=2 pulses before turning and max_delta=1", () => {
    const bbBase = makeShip();
    bbBase.design.hull.ship_class = "BB";
    bbBase.design.hull.rudder_lag_pulses = 2;
    bbBase.design.hull.max_speed_hex = 3;
    bbBase.design.max_speed_hex = 3;
    bbBase.telegraph = "Full";
    bbBase.speed_hex = 2;
    bbBase.facing = 0; // North

    const opts = computeReachableMoves(bbBase, 28, 20);
    expect(opts.some((o) => o.telegraph === "Slow")).toBe(false); // max_delta = 1 from Full
    const flankLeft = opts.find((o) => o.telegraph === "Flank" && o.turn === "Left");
    expect(flankLeft).toBeTruthy();
    expect(flankLeft!.lagPulses).toBe(2);
    // Speed 3 pulses: [2, 4, 6]. Lag=2 turns before pulse 2 moves!
    expect(flankLeft!.endFacing).toBe(5); // NW
    expect(flankLeft!.path[1]).toEqual(stepHex(bbBase.pos, 5));
  });

  it("blocks turns when rudder is jammed", () => {
    const dd = makeShip({ rudder_jam_turns: 1 });
    const opts = computeReachableMoves(dd, 28, 20);
    expect(opts.every((o) => o.turn === "None")).toBe(true);
  });

  it("validates 12-dir broadside torpedo arcs, arming distance, HighSpeed gear, and Wide fan lanes", () => {
    const origin = offsetToHex(10, 10);
    const bow = computeTorpedoPreview(origin, 0, 0, "Narrow", TORP_DEF, 6, 28, 20);
    expect(bow.valid).toBe(false);
    expect(bow.arc).toBe("Bow");

    const aft = computeTorpedoPreview(origin, 0, 6, "Narrow", TORP_DEF, 6, 28, 20);
    expect(aft.valid).toBe(false);
    expect(aft.arc).toBe("Aft");

    // Dir12=4 is SE (rel 4 = Starboard broadside of ship facing 0=N)
    const stbdWide = computeTorpedoPreview(origin, 0, 4, "Wide", TORP_DEF, 6, 28, 20);
    expect(stbdWide.valid).toBe(true);
    expect(stbdWide.arc).toBe("Starboard");
    expect(stbdWide.centerRay.length).toBe(8);
    expect(stbdWide.lanes).toHaveLength(3); // [center, center-1, center+1]
    expect(stbdWide.unarmedHexes.length).toBeGreaterThan(0);
    expect(stbdWide.armedHexes.length).toBeGreaterThan(0);
    expect(stbdWide.flankHexes.length).toBeGreaterThan(0);

    // HighSpeed gear increases speed (capped at 5) and reduces range to ceil(range * 0.65)
    const slowDef: TorpedoDef = { ...TORP_DEF, speed_hex_per_turn: 4, range_hex: 10 };
    const hiSpeed = computeTorpedoPreview(origin, 0, 3, "Narrow", slowDef, 4, 28, 20, 2, {
      speedSetting: "HighSpeed",
    });
    expect(hiSpeed.valid).toBe(true);
    expect(hiSpeed.speedHex).toBe(5);
    expect(hiSpeed.rangeHex).toBe(7);

    // Friendly fire hazard flagged only on armed hexes (distance >= 2), not distance 1
    const adjFriendly = {
      shipId: 2,
      label: "Escort",
      isFriendly: true,
      startPos: offsetToHex(11, 10), // 1 hex SE/NE? Let's test Dir12=4 exact centerRay[0] and [2]
      steps: [],
    };
    const safeAdj = computeTorpedoPreview(origin, 0, 4, "Narrow", TORP_DEF, 3, 28, 20, 1, {
      friendlyTracks: [{ ...adjFriendly, startPos: stbdWide.centerRay[0] }],
    });
    expect(safeAdj.friendlyHazards).toHaveLength(0);

    const hazard = computeTorpedoPreview(origin, 0, 4, "Narrow", TORP_DEF, 3, 28, 20, 1, {
      friendlyTracks: [{ ...adjFriendly, startPos: stbdWide.centerRay[2] }],
    });
    expect(hazard.friendlyHazards).toHaveLength(1);
    expect(hazard.friendlyHazards[0].shipId).toBe(2);
  });

  it("generates map previews for all 5 emergency actions", () => {
    const dd = makeShip({ facing: 0, telegraph: "Full", speed_hex: 4 });
    const enemies: SpottedEnemyView[] = [
      { id: 99, ship_class: "CA", pos: offsetToHex(15, 6), facing: 3, approx_speed_hex: 2, visible_fire: false },
    ];

    const turnP = computeEmergencyPreview(dd, { Turn: "Right" }, 2, CATALOG, enemies, 28, 20, true);
    expect(turnP?.kind).toBe("path");
    expect(turnP?.endFacing).toBe(1);

    const teleP = computeEmergencyPreview(dd, { ChangeTelegraph: "Flank" }, 2, CATALOG, enemies, 28, 20);
    expect(teleP?.kind).toBe("path");
    expect(teleP?.path?.length).toBeGreaterThan(1);

    const shiftP = computeEmergencyPreview(dd, { ShiftFire: 99 }, 2, CATALOG, enemies, 28, 20);
    expect(shiftP?.kind).toBe("shift_fire");
    expect(shiftP?.targetHex).toEqual(enemies[0].pos);

    const torpP = computeEmergencyPreview(
      dd,
      { EmergencyTorpedo: { dir: 4, mode: "Narrow", speed_setting: "HighSpeed" } },
      2,
      CATALOG,
      enemies,
      28,
      20,
    );
    expect(torpP?.kind).toBe("torpedo");
    expect(torpP?.torpedo?.valid).toBe(true);
    expect(torpP?.torpedo?.speedSetting).toBe("HighSpeed");
  });

  it("computes LOS hex lines and Crossing-T geometry", () => {
    const a = offsetToHex(10, 10);
    const b = offsetToHex(10, 6); // due North
    const line = hexLineTo(a, b);
    expect(line).toHaveLength(4);
    expect(line[3]).toEqual(b);

    // Attacker facing SE (2) fires Port broadside (0=N is rel 4 from 2) against bow-on target facing 3 (S)
    expect(isCrossingT(a, 2, b, 3)).toBe(true);
    expect(isCrossingT(a, 0, b, 3)).toBe(false);
  });

  it("estimates gunnery hit chance including range, Crossing-T, weather, and smoke", () => {
    const gun: GunDef = {
      id: "gun_381_rn",
      name: "RN 15\"",
      caliber_mm: 381,
      shell_mass_kg: 879,
      muzzle_vel_mps: 785,
      drag_coeff: 0.04,
      krupp_factor: 2200,
      max_range_hex: 16,
      base_acc_near: 0.45,
      base_acc_mid: 0.3,
      base_acc_far: 0.14,
      ap_damage: 100,
      he_damage: 50,
      he_fire_chance: 0.15,
      reload_turns: 1,
      shots_per_barrel: 1,
      is_heavy: true,
    };
    const att = makeShip({ pos: offsetToHex(10, 10), facing: 2 });
    const nearTgt: SpottedEnemyView = {
      id: 50,
      ship_class: "BB",
      pos: offsetToHex(10, 6), // range 4, Crossing-T
      facing: 3,
      approx_speed_hex: 2,
      visible_fire: false,
    };
    const clearEst = estimateGunneryHit(att, gun, nearTgt, "Clear", [], []);
    expect(clearEst.inRange).toBe(true);
    expect(clearEst.crossingT).toBe(true);
    expect(clearEst.rangeHex).toBe(4);

    const smokeEst = estimateGunneryHit(att, gun, nearTgt, "Clear", [[offsetToHex(10, 8), "Dense"]], []);
    expect(smokeEst.smokePenalty).toBeCloseTo(0.35, 5);
    expect(smokeEst.hitChance).toBeLessThan(clearEst.hitChance);

    const farTgt: SpottedEnemyView = {
      ...nearTgt,
      pos: offsetToHex(28, 10),
    };
    const outEst = estimateGunneryHit(att, gun, farTgt, "Clear", [], []);
    expect(outEst.inRange).toBe(false);
    expect(outEst.hitChance).toBe(0);
  });

  it("predicts whole-salvo 12-dir torpedo intercept including friendly fire and diagonal lanes", () => {
    const baseTorp: CanvasTorpedo = {
      id: 77,
      salvoId: 700,
      ownerSide: 0,
      isMine: true,
      pos: offsetToHex(10, 10),
      dir: 0, // Dir12=0 (North)
      stepParity: 0,
      mode: "Narrow",
      speedSetting: "Standard",
      speedHexPerTurn: 5, // moves on [1, 2, 3, 5, 6]
      armed: false,
      distanceTraveled: 0,
      isWall: false,
      count: 1,
      rangeRemaining: 10,
      trail: [offsetToHex(10, 10)],
    };
    const stationaryTarget: SpottedEnemyView = {
      id: 88,
      ship_class: "BB",
      pos: offsetToHex(10, 7), // 3 hexes North
      facing: 2,
      approx_speed_hex: 0,
      visible_fire: false,
    };
    const predHit = simulateTorpedoInterceptAnimation(baseTorp, 0, [], [stationaryTarget], 28, 20, 12, 0);
    expect(predHit.salvoId).toBe(700);
    expect(predHit.impact).toBeTruthy();
    expect(predHit.impact?.targetShipId).toBe(88);
    expect(predHit.impact?.friendlyFire).toBe(false);
    expect(predHit.impact?.pulsesAhead).toBe(3);

    // Friendly fire detection when an armed torpedo crosses a friendly ship
    const ally = makeShip({
      id: 12,
      side: 0,
      pos: offsetToHex(10, 8), // 2 hexes North (armed)
      speed_hex: 0,
      telegraph: "Stop",
    });
    const predFf = simulateTorpedoInterceptAnimation(baseTorp, 0, [ally], [], 28, 20, 12, 0);
    expect(predFf.impact?.targetShipId).toBe(12);
    expect(predFf.impact?.friendlyFire).toBe(true);

    // Whole-salvo multi-torpedo animation catches a target along a flanking lane (Dir12=11 NNW)
    const flankUnit: CanvasTorpedo = { ...baseTorp, id: 78, dir: 10 }; // NW
    const flankTarget: SpottedEnemyView = {
      ...stationaryTarget,
      id: 89,
      pos: stepHex(stepHex(offsetToHex(10, 10), 5), 5), // 2 hexes NW
    };
    const predSalvo = simulateTorpedoInterceptAnimation([baseTorp, flankUnit], 0, [], [flankTarget], 28, 20, 12, 0);
    expect(predSalvo.count).toBe(2);
    expect(predSalvo.impact?.targetShipId).toBe(89);

    // Target clears out of path -> no impact
    const farTarget: SpottedEnemyView = { ...stationaryTarget, id: 90, pos: offsetToHex(20, 2) };
    const predMiss = simulateTorpedoInterceptAnimation(baseTorp, 0, [], [farTarget], 28, 20, 8, 0);
    expect(predMiss.impact).toBeNull();
  });

  it("computes ballistics, armor zones, secondary range, turret arcs, and enriched hit estimates", () => {
    const gun381: GunDef = {
      id: "gun_381_rn",
      name: "RN 15\"",
      caliber_mm: 381,
      shell_mass_kg: 879,
      muzzle_vel_mps: 785,
      drag_coeff: 0.04,
      krupp_factor: 2200,
      max_range_hex: 20,
      base_acc_near: 0.45,
      base_acc_mid: 0.3,
      base_acc_far: 0.14,
      ap_damage: 100,
      he_damage: 50,
      he_fire_chance: 0.15,
      reload_turns: 1,
      shots_per_barrel: 1,
      is_heavy: true,
    };
    const sec152: GunDef = {
      ...gun381,
      id: "gun_152_rn",
      name: "RN 6\"",
      caliber_mm: 152,
      max_range_hex: 12,
      is_heavy: false,
    };

    const nearB = computeBallistics(gun381, 4);
    const farB = computeBallistics(gun381, 19);
    expect(nearB.beltPenMm).toBeGreaterThan(farB.beltPenMm);
    expect(farB.angleOfFallDeg).toBeGreaterThan(nearB.angleOfFallDeg);

    expect(evaluateArmorZone(gun381, 4, 300, 120, 0.94)).toBe("belt");
    expect(evaluateArmorZone(gun381, 12, 420, 260, 0.7)).toBe("immune");
    expect(evaluateArmorZone(gun381, 19, 380, 60, 0.94)).toBe("deck");

    expect(secondaryEffectiveRange(152, 12)).toBe(6);
    expect(secondaryEffectiveRange(127, 10)).toBe(5);
    expect(secondaryEffectiveRange(102, 8)).toBe(4);
    expect(secondaryEffectiveRange(152, 4)).toBe(4);

    expect(canTurretFireArc("Fore", "Bow")).toBe(true);
    expect(canTurretFireArc("Fore", "Aft")).toBe(false);
    expect(canTurretFireArc("Aft", "Aft")).toBe(true);
    expect(canTurretFireArc("Midship", "Port")).toBe(true);
    expect(canTurretFireArc("Midship", "Bow")).toBe(false);
    expect(canTurretFireArc("PortWing", "Port")).toBe(true);
    expect(canTurretFireArc("PortWing", "Starboard")).toBe(false);
    expect(canTurretFireArc("StarboardWing", "Starboard")).toBe(true);

    const bb = makeShip({
      pos: offsetToHex(10, 10),
      facing: 0,
      main_turrets: [
        { id: 0, label: "A", mount: "Fore", barrels: 2, trained_side: "Starboard", traverse_pulses_left: 0, status: "Operational" },
        { id: 1, label: "X", mount: "Aft", barrels: 2, trained_side: "Port", traverse_pulses_left: 2, status: "Operational" },
      ],
      secondary_battery: {
        port: { total_barrels: 6, operational: 6, jammed: 0, destroyed: 0, jam_repair_turns: 0 },
        starboard: { total_barrels: 6, operational: 5, jammed: 1, destroyed: 0, jam_repair_turns: 1 },
      },
    });
    bb.design.hull.secondary_barrels = 12;

    // Bearing 2 (SE) is Starboard broadside, distance 4 (inside 152mm secondary range 6)
    const tgtBb: SpottedEnemyView = {
      id: 60,
      ship_class: "BB",
      pos: offsetToHex(14, 12),
      facing: 0,
      approx_speed_hex: 2,
      visible_fire: false,
    };
    const estBb = estimateGunneryHit(bb, gun381, tgtBb, "Clear", [], [], sec152);
    expect(estBb.expectedShell).toBe("AP");
    expect(estBb.armorZone).toBe("belt");
    expect(estBb.readyTurrets).toBe(1);
    expect(estBb.totalOperationalTurrets).toBe(2);
    expect(estBb.traversingTurrets).toBe(1);
    expect(estBb.inSecondaryRange).toBe(true);
    expect(estBb.secondarySide).toBe("Starboard");
    expect(estBb.secondaryBarrelsReady).toBe(5);

    const tgtDd: SpottedEnemyView = {
      ...tgtBb,
      id: 61,
      ship_class: "DD",
    };
    const estDd = estimateGunneryHit(bb, gun381, tgtDd, "Clear", [], [], sec152);
    expect(estDd.expectedShell).toBe("HE");
    expect(estDd.armorZone).toBe("he");
  });

  it("groups torpedo mounts by launcher side and targets explicit mountId in SingleMount previews", () => {
    const mounts: TorpedoMountState[] = [
      { id: 0, kind: "Port", tubes: 3, loaded: true, reload_progress: 0, reload_used: false },
      { id: 1, kind: "Port", tubes: 3, loaded: false, reload_progress: 2, reload_used: false },
      { id: 2, kind: "Starboard", tubes: 3, loaded: true, reload_progress: 0, reload_used: false },
      { id: 3, kind: "Centerline", tubes: 4, loaded: true, reload_progress: 0, reload_used: false },
    ];
    const groups = groupTorpedoMounts(mounts);
    expect(groups.map((g) => g.key)).toEqual(["Centerline", "Port", "Starboard"]);
    expect(groups[0].items.map((x) => x.mount.id)).toEqual([3]);
    expect(groups[1].items.map((x) => [x.mount.id, x.groupIndex])).toEqual([
      [0, 1],
      [1, 2],
    ]);
    expect(groups[2].items.map((x) => x.mount.id)).toEqual([2]);

    // Facing 0 (North): Starboard beam is dir12=3 (East); Port mount #0 cannot fire East
    expect(getEligibleMountsForDir12(mounts, 0, 3, "SingleMount", 0)).toEqual([]);
    expect(getEligibleMountsForDir12(mounts, 0, 3, "SingleMount", 2).map((m) => m.id)).toEqual([2]);
    expect(getEligibleMountsForDir12(mounts, 0, 3, "SingleMount", 3).map((m) => m.id)).toEqual([3]);

    const tdef: TorpedoDef = {
      id: "torp_610",
      name: "610mm",
      speed_hex_per_turn: 4,
      range_hex: 12,
      damage_structure: 120,
      damage_buoyancy: 140,
      crit_chance: 0.25,
    };
    const centerPreview = computeTorpedoPreview(
      offsetToHex(10, 10),
      0,
      3,
      "Narrow",
      tdef,
      10,
      30,
      20,
      2,
      { salvoMode: "SingleMount", mountId: 3, mounts },
    );
    expect(centerPreview.valid).toBe(true);
    expect(centerPreview.mountCount).toBe(1);
    expect(centerPreview.tubeCount).toBe(4);

    const wrongSidePreview = computeTorpedoPreview(
      offsetToHex(10, 10),
      0,
      3,
      "Narrow",
      tdef,
      10,
      30,
      20,
      2,
      { salvoMode: "SingleMount", mountId: 0, mounts },
    );
    expect(wrongSidePreview.valid).toBe(false);
    expect(wrongSidePreview.mountCount).toBe(0);
  });

  it("matches Rust speed-6 movement schedule, heavy torpedo upgrade, and 4-fire emergency block", () => {
    expect(movementPulses(5)).toEqual([1, 2, 3, 5, 6]);
    expect(movementPulses(6)).toEqual([1, 2, 3, 4, 5, 6]);

    const baseTorp: TorpedoDef = {
      id: "torp_test",
      name: "Test Torp",
      speed_hex_per_turn: 4,
      range_hex: 8,
      damage_structure: 100,
      damage_buoyancy: 200,
      crit_chance: 0.25,
      is_oxygen: false,
    };
    const mockCatalog = {
      guns: [],
      torpedoes: [baseTorp],
      redlines: [],
      hulls: [],
      equipment: [],
      scenarios: [],
      presets: [],
    } satisfies CatalogData;
    const ship = makeShip({
      fire_stacks: 4,
      smoke_charges_left: 2,
      torpedo_salvos_left: 2,
      design: {
        ...makeShip().design,
        has_heavy_torpedo_upgrade: true,
        hull: { ...makeShip().design.hull, torpedo_id: "torp_test", torpedo_tubes: 4 },
      },
    });
    const upgraded = findShipTorpedoDef(ship, mockCatalog);
    expect(upgraded?.range_hex).toBe(9);
    expect(upgraded?.damage_structure).toBeCloseTo(115, 5);
    expect(upgraded?.damage_buoyancy).toBeCloseTo(230, 5);

    const opts = computeEmergencyOptions(ship, 10, 0, mockCatalog);
    expect(opts.canShiftFire.enabled).toBe(false);
    expect(opts.canTorpedo.enabled).toBe(false);
  });

  it("explains floatplane and carrier launch unavailability reasons", () => {
    const baseHull = makeShip().design.hull;
    const fpShip = makeShip({
      floatplanes_left: 2,
      flight_deck_damaged_turns: 0,
      design: { ...makeShip().design, catapults: 1, floatplanes: 2, hull: { ...baseHull, catapults: 1, floatplanes: 2 } },
    });

    expect(
      evaluateFloatplaneBlockReasons({
        ship: fpShip,
        weather: "Clear",
        timeOfDay: "Day",
        canEdit: true,
        dcLocked: false,
        queuedCount: 0,
        spottedEnemyCount: 1,
        mission: "recon",
      }),
    ).toEqual([]);

    expect(
      evaluateFloatplaneBlockReasons({
        ship: fpShip,
        weather: "Clear",
        timeOfDay: "Night",
        canEdit: true,
        dcLocked: false,
        queuedCount: 0,
        spottedEnemyCount: 1,
        mission: "recon",
      }),
    ).toContain("night");

    expect(
      evaluateFloatplaneBlockReasons({
        ship: fpShip,
        weather: "DenseFog",
        timeOfDay: "Day",
        canEdit: true,
        dcLocked: false,
        queuedCount: 0,
        spottedEnemyCount: 1,
        mission: "recon",
      }),
    ).toContain("weather_dense_fog");

    expect(
      evaluateFloatplaneBlockReasons({
        ship: { ...fpShip, flight_deck_damaged_turns: 2 },
        weather: "Clear",
        timeOfDay: "Day",
        canEdit: true,
        dcLocked: false,
        queuedCount: 0,
        spottedEnemyCount: 1,
        mission: "recon",
      }),
    ).toContain("catapult_damaged");

    expect(
      evaluateFloatplaneBlockReasons({
        ship: fpShip,
        weather: "Clear",
        timeOfDay: "Day",
        canEdit: true,
        dcLocked: false,
        queuedCount: 1,
        spottedEnemyCount: 0,
        mission: "spotting",
      }),
    ).toEqual(["catapult_cap_reached", "no_spotted_enemy"]);

    const cvShip = makeShip({
      telegraph: "Half",
      recon_flights_left: 2,
      fighter_flights_left: 2,
      torpedo_flights_left: 2,
      flight_deck_damaged_turns: 0,
      design: { ...makeShip().design, hull: { ...baseHull, ship_class: "CV" } },
    });

    expect(
      evaluateCarrierMissionBlockReasons({
        ship: cvShip,
        order: undefined,
        weather: "Clear",
        timeOfDay: "Night",
        canEdit: true,
        dcLocked: false,
        spottedEnemyCount: 1,
        mission: "recon",
      }),
    ).toContain("night");

    expect(
      evaluateCarrierMissionBlockReasons({
        ship: cvShip,
        order: undefined,
        weather: "Clear",
        timeOfDay: "Twilight",
        canEdit: true,
        dcLocked: false,
        spottedEnemyCount: 1,
        mission: "strike",
      }),
    ).toContain("twilight_torpedo");

    expect(
      evaluateCarrierMissionBlockReasons({
        ship: cvShip,
        order: undefined,
        weather: "Rough",
        timeOfDay: "Day",
        canEdit: true,
        dcLocked: false,
        spottedEnemyCount: 1,
        mission: "cap",
      }),
    ).toContain("weather_rough");

    expect(
      evaluateCarrierMissionBlockReasons({
        ship: cvShip,
        order: undefined,
        weather: "Rain",
        timeOfDay: "Day",
        canEdit: true,
        dcLocked: false,
        spottedEnemyCount: 1,
        mission: "strike",
      }),
    ).toContain("weather_rain_torpedo");

    expect(
      evaluateCarrierMissionBlockReasons({
        ship: { ...cvShip, flight_deck_damaged_turns: 2, telegraph: "Stop", pending_turn: ["Left", 6] },
        order: { ship_id: cvShip.id },
        weather: "Clear",
        timeOfDay: "Day",
        canEdit: true,
        dcLocked: false,
        spottedEnemyCount: 1,
        mission: "recon",
      }),
    ).toEqual(expect.arrayContaining(["flight_deck_damaged", "cv_speed", "cv_turning"]));
  });

  it("triggers halfway countdown alert at 50% and urgent alert at 25%", () => {
    expect(evaluateCountdownHalfAlert(50_000, 90_000, true).show).toBe(false);
    expect(evaluateCountdownHalfAlert(45_000, 90_000, true)).toEqual({
      show: true,
      ratio: 0.5,
      urgent: false,
    });
    expect(evaluateCountdownHalfAlert(20_000, 90_000, true).urgent).toBe(true);
    expect(evaluateCountdownHalfAlert(10_000, 20_000, true)).toEqual({
      show: true,
      ratio: 0.5,
      urgent: false,
    });
    expect(evaluateCountdownHalfAlert(4_000, 20_000, true).urgent).toBe(true);
    expect(evaluateCountdownHalfAlert(5_000, 90_000, false).show).toBe(false);
  });

  it("computes combined weather/time effects matching som-core and detects turn transitions", () => {
    const clearDay = computeCombinedWeatherEffects("Clear", "Day");
    expect(clearDay.baseVisHex).toBe(24);
    expect(clearDay.gunAccMod).toBe(0);
    expect(clearDay.allowTorpedoPlanes).toBe(true);
    expect(clearDay.oxygenTorpedoSpotShipHex).toBe(1);
    expect(clearDay.oxygenTorpedoSpotAirHex).toBe(2);

    const clearTwilight = computeCombinedWeatherEffects("Clear", "Twilight");
    expect(clearTwilight.baseVisHex).toBe(16);
    expect(clearTwilight.gunAccMod).toBe(-0.08);
    expect(clearTwilight.allowTorpedoPlanes).toBe(false);
    expect(clearTwilight.torpedoSpotAirHex).toBe(3);
    expect(clearTwilight.oxygenTorpedoSpotShipHex).toBe(1);
    expect(clearTwilight.oxygenTorpedoSpotAirHex).toBe(1);

    const mistTwilight = computeCombinedWeatherEffects("LightMist", "Twilight");
    expect(mistTwilight.oxygenTorpedoSpotShipHex).toBe(1);
    expect(mistTwilight.oxygenTorpedoSpotAirHex).toBe(1);

    const fogDay = computeCombinedWeatherEffects("DenseFog", "Day");
    expect(fogDay.baseVisHex).toBe(6);
    expect(fogDay.allowCarrierLaunch).toBe(false);
    expect(fogDay.allowFloatplaneLaunch).toBe(false);
    expect(fogDay.oxygenTorpedoSpotShipHex).toBe(0);
    expect(fogDay.oxygenTorpedoSpotAirHex).toBe(0);

    const rainDay = computeCombinedWeatherEffects("Rain", "Day");
    expect(rainDay.smokeDurationDelta).toBe(-1);
    expect(rainDay.fireDcMult).toBe(1.25);
    expect(rainDay.allowTorpedoPlanes).toBe(false);
    expect(rainDay.oxygenTorpedoSpotShipHex).toBe(0);
    expect(rainDay.oxygenTorpedoSpotAirHex).toBe(1);

    const rainTwilight = computeCombinedWeatherEffects("Rain", "Twilight");
    expect(rainTwilight.oxygenTorpedoSpotShipHex).toBe(0);
    expect(rainTwilight.oxygenTorpedoSpotAirHex).toBe(0);

    const roughDay = computeCombinedWeatherEffects("Rough", "Day");
    expect(roughDay.ddGunAccMod).toBe(-0.25);
    expect(roughDay.torpedoRoughDeviation).toBe(true);
    expect(roughDay.allowCarrierLaunch).toBe(false);
    expect(roughDay.allowFloatplaneLaunch).toBe(true);
    expect(roughDay.oxygenTorpedoSpotShipHex).toBe(0);
    expect(roughDay.oxygenTorpedoSpotAirHex).toBe(1);

    const legacyNight = computeCombinedWeatherEffects("Night", "Day");
    expect(legacyNight.effectiveWeather).toBe("Clear");
    expect(legacyNight.effectiveTime).toBe("Night");
    expect(legacyNight.baseVisHex).toBe(7);
    expect(legacyNight.allowFloatplaneLaunch).toBe(false);
    expect(legacyNight.oxygenTorpedoSpotShipHex).toBe(0);
    expect(legacyNight.oxygenTorpedoSpotAirHex).toBe(0);

    const rainNight = computeCombinedWeatherEffects("Rain", "Night");
    expect(rainNight.baseVisHex).toBe(4);
    expect(rainNight.gunAccMod).toBe(-0.3);
    expect(rainNight.oxygenTorpedoSpotShipHex).toBe(0);
    expect(rainNight.oxygenTorpedoSpotAirHex).toBe(0);

    const t1 = buildTurnWeatherTransition(
      null,
      { turn: 1, weather: "LightMist", timeOfDay: "Twilight", windDir: 1, windStrength: 1 },
      1,
    );
    expect(t1.prev).toBeNull();
    expect(t1.weatherChanged).toBe(false);

    const t2Same = buildTurnWeatherTransition(
      t1.curr,
      { turn: 2, weather: "LightMist", timeOfDay: "Twilight", windDir: 1, windStrength: 1 },
      2,
    );
    expect(t2Same.weatherChanged).toBe(false);
    expect(t2Same.timeChanged).toBe(false);
    expect(t2Same.windChanged).toBe(false);

    const t3Shift = buildTurnWeatherTransition(
      t2Same.curr,
      { turn: 3, weather: "Rain", timeOfDay: "Day", windDir: 2, windStrength: 2 },
      3,
    );
    expect(t3Shift.weatherChanged).toBe(true);
    expect(t3Shift.timeChanged).toBe(true);
    expect(t3Shift.windChanged).toBe(true);
  });

  it("handles star shell / searchlight block reasons, cone clipping, darkness negation, and 0-CP extinguish", () => {
    expect(emergencyActionCpCost("ExtinguishSearchlight")).toBe(0);
    expect(emergencyActionCpCost({ SweepSearchlight: { dir: 3 } })).toBe(1);

    const cl = makeShip({
      id: 7,
      pos: { q: 5, r: 5 },
      star_shells_left: 4,
      searchlight_on: true,
      zone_hp: [100, 100, 100, 100, 100, 100],
      design: {
        ...makeShip().design,
        has_enhanced_illum: true,
        hull: { ...makeShip().design.hull, ship_class: "CL" },
      },
    });
    const evalNight = evaluateIlluminationBlockReasons(cl, "Clear", "Night", false);
    expect(evalNight.illumOpsAllowed).toBe(true);
    expect(evalNight.starShellRange).toBe(14);
    expect(evalNight.starShellRadius).toBe(3);
    expect(evalNight.searchlightRange).toBe(9);
    expect(evalNight.starShellBlockReasons).toEqual([]);
    expect(evalNight.searchlightBlockReasons).toEqual([]);

    const evalFog = evaluateIlluminationBlockReasons(cl, "DenseFog", "Night", false);
    expect(evalFog.illumOpsAllowed).toBe(false);
    expect(evalFog.starShellBlockReasons).toContain("denseFog");
    expect(evalFog.searchlightBlockReasons).toContain("denseFog");

    const evalDay = evaluateIlluminationBlockReasons(cl, "Clear", "Day", false);
    expect(evalDay.starShellBlockReasons).toContain("day");

    const damaged = makeShip({
      ...cl,
      zone_hp: [100, 100, 25, 100, 100, 100],
    });
    expect(
      evaluateIlluminationBlockReasons(damaged, "Clear", "Night", false).searchlightBlockReasons,
    ).toContain("superstructureDamaged");

    const optsZeroCp = computeEmergencyOptions(cl, 0, 0, {
      guns: [],
      torpedoes: [],
      redlines: [],
      hulls: [],
      equipment: [],
      scenarios: [],
      presets: [],
    }, "Clear", "Night");
    expect(optsZeroCp.canExtinguishSearchlight.enabled).toBe(true);
    expect(optsZeroCp.canExtinguishSearchlight.cpCost).toBe(0);
    expect(optsZeroCp.canSweepSearchlight.enabled).toBe(false);

    const optsWithCp = computeEmergencyOptions(cl, 1, 0, {
      guns: [],
      torpedoes: [],
      redlines: [],
      hulls: [],
      equipment: [],
      scenarios: [],
      presets: [],
    }, "Clear", "Night");
    expect(optsWithCp.canSweepSearchlight.enabled).toBe(true);

    // Cone clipping: East (dir12=3) from (5,5) to (9,5) blocked by LowIsland or Dense smoke at (7,5)
    const open = computeSearchlightConeHexes({ q: 5, r: 5 }, 3, 7, 25, 25, null, null);
    expect(open.some((h) => h.q === 9 && h.r === 5)).toBe(true);
    const blockedIsland = computeSearchlightConeHexes(
      { q: 5, r: 5 },
      3,
      7,
      25,
      25,
      new Map([["7,5", "LowIsland"]]),
      null,
    );
    expect(blockedIsland.some((h) => h.q === 9 && h.r === 5)).toBe(false);
    const blockedSmoke = computeSearchlightConeHexes(
      { q: 5, r: 5 },
      3,
      7,
      25,
      25,
      null,
      new Map([["7,5", "Dense"]]),
    );
    expect(blockedSmoke.some((h) => h.q === 9 && h.r === 5)).toBe(false);

    // estimateGunneryHit negates Night darkness penalty when targetIlluminated=true (preserving Rain penalty)
    const gun: GunDef = {
      id: "gun_152_cl",
      name: "CL 6\"",
      caliber_mm: 152,
      shell_mass_kg: 50,
      muzzle_vel_mps: 840,
      drag_coeff: 0.045,
      krupp_factor: 2100,
      max_range_hex: 14,
      base_acc_near: 0.45,
      base_acc_mid: 0.3,
      base_acc_far: 0.14,
      ap_damage: 40,
      he_damage: 25,
      he_fire_chance: 0.08,
      reload_turns: 1,
      shots_per_barrel: 1,
      is_heavy: false,
    };
    const target: SpottedEnemyView = {
      id: 99,
      ship_class: "CL",
      pos: { q: 12, r: 5 },
      facing: 0,
      approx_speed_hex: 2,
      visible_fire: false,
    };
    const darkRain = estimateGunneryHit(cl, gun, target, "Rain", [], [], null, null, undefined, undefined, "Night", false);
    const illumRain = estimateGunneryHit(cl, gun, target, "Rain", [], [], null, null, undefined, undefined, "Night", true);
    const dayRain = estimateGunneryHit(cl, gun, target, "Rain", [], [], null, null, undefined, undefined, "Day", false);
    expect(illumRain.hitChance).toBeGreaterThan(darkRain.hitChance);
    expect(illumRain.hitChance).toBeCloseTo(dayRain.hitChance, 6);
  });

  it("evaluates deferred CV launch windows after turns and predicted telegraph changes", () => {
    const cv = {
      id: 1,
      side: 0,
      is_flagship: false,
      is_merchant: false,
      alive: true,
      disengaged: false,
      pos: { q: 5, r: 5 },
      facing: 0,
      telegraph: "Slow",
      speed_hex: 1,
      flight_deck_damaged_turns: 0,
      fire_stacks: 0,
      fire_zones: [false, false, false, false],
      smoke_active: false,
      pending_turn: null,
      pulses_since_turn: 6,
      rudder_jam_turns: 0,
      rudder_damaged_turns: 0,
      collision_stun_pulses: 0,
      buoyancy: 100,
      max_buoyancy: 100,
      recon_flights_left: 1,
      fighter_flights_left: 2,
      torpedo_flights_left: 1,
      design: {
        max_speed_hex: 3,
        severe_turn_penalty_pulses: 1,
        hull: {
          ship_class: "CV",
          rudder_lag_pulses: 2,
          turn_interval_pulses: 3,
        },
      },
    } as unknown as ShipState;

    // Switching Slow -> Half + ordering a turn (lag 2) schedules deferred launch on P3
    const turningDeck = evaluateCarrierFlightDeck(
      cv,
      { ship_id: 1, telegraph: "Half", turn: "Right" },
      "Clear",
      "Day",
    );
    expect(turningDeck.speedOk).toBe(true);
    expect(turningDeck.launchPulse).toBe(3);
    expect(turningDeck.hasLaunchWindow).toBe(true);
    expect(turningDeck.canLaunchAny).toBe(true);

    // [27] CV with unmet min turn interval ignores turn in engine -> frontend predicts P1 launch
    const cooldownCv = { ...cv, telegraph: "Half", speed_hex: 2, pulses_since_turn: 1 } as unknown as ShipState;
    const cooldownDeck = evaluateCarrierFlightDeck(
      cooldownCv,
      { ship_id: 1, turn: "Right" },
      "Clear",
      "Day",
    );
    expect(cooldownDeck.launchPulse).toBe(1);
    expect(cooldownDeck.hasLaunchWindow).toBe(true);

    // Pending turn finishing too late (rem=6 -> pulse 7 > 6) blocks launch with cv_turning
    const overflowCv = { ...cv, telegraph: "Half", pending_turn: ["Left", 6] } as unknown as ShipState;
    const overflowDeck = evaluateCarrierFlightDeck(overflowCv, undefined, "Clear", "Day");
    expect(overflowDeck.launchPulse).toBeNull();
    expect(overflowDeck.hasLaunchWindow).toBe(false);
    expect(overflowDeck.canLaunchAny).toBe(false);
    const reasons = evaluateCarrierMissionBlockReasons({
      ship: overflowCv,
      order: undefined,
      weather: "Clear",
      timeOfDay: "Day",
      canEdit: true,
      dcLocked: false,
      spottedEnemyCount: 1,
      mission: "cap",
    });
    expect(reasons).toContain("cv_turning");
  });

  it("fixes torpedo intercept prediction for head-on swaps [25], aerial arming [26], and terrain [28]", () => {
    // [25] Head-on ship/torpedo hex swap (A <-> B) caught by Step 2b collision check.
    const southTorp: CanvasTorpedo = {
      id: 901,
      salvoId: 900,
      ownerSide: 0,
      isMine: true,
      pos: { q: 10, r: 5 },
      dir: 6, // South (+0, +1)
      stepParity: 0,
      mode: "Narrow",
      speedSetting: "Standard",
      speedHexPerTurn: 4, // moves on [1, 3, 4, 6]
      armed: true,
      isAerial: false,
      distanceTraveled: 3,
      isWall: false,
      count: 1,
      rangeRemaining: 8,
      trail: [{ q: 10, r: 5 }],
    };
    const headOnEnemy: SpottedEnemyView = {
      id: 501,
      ship_class: "DD",
      pos: { q: 10, r: 6 },
      facing: 0, // North (0, -1), moves on [1, 3, 4, 6] at speed 4
      approx_speed_hex: 4,
      visible_fire: false,
    };
    const swapPred = simulateTorpedoInterceptAnimation(southTorp, 0, [], [headOnEnemy], 28, 20, 4, 0);
    expect(swapPred.impact).toBeTruthy();
    expect(swapPred.impact?.targetShipId).toBe(501);
    expect(swapPred.impact?.pulsesAhead).toBe(1);

    // [26] Aerial torpedo stays armed at distanceTraveled = 1 and hits a ship 1 hex away.
    const airTorp: CanvasTorpedo = {
      ...southTorp,
      id: 902,
      salvoId: 902,
      speedHexPerTurn: 3, // moves on [2, 4, 6]
      armed: true,
      isAerial: true,
      distanceTraveled: 0,
      rangeRemaining: 5,
    };
    const oneHexTarget: SpottedEnemyView = {
      id: 502,
      ship_class: "BB",
      pos: { q: 10, r: 6 },
      facing: 2,
      approx_speed_hex: 0,
      visible_fire: false,
    };
    const airPred = simulateTorpedoInterceptAnimation(airTorp, 0, [], [oneHexTarget], 28, 20, 4, 0);
    expect(airPred.impact).toBeTruthy();
    expect(airPred.impact?.targetShipId).toBe(502);
    expect(airPred.impact?.pulsesAhead).toBe(2);

    // [28] Torpedo hitting LowIsland, HighIsland, or Shoal stops before reaching a ship behind it.
    const behindShip: SpottedEnemyView = {
      id: 503,
      ship_class: "BB",
      pos: { q: 10, r: 8 },
      facing: 2,
      approx_speed_hex: 0,
      visible_fire: false,
    };
    for (const blocker of ["LowIsland", "HighIsland", "Shoal"] as const) {
      const blockedPred = simulateTorpedoInterceptAnimation(
        southTorp,
        0,
        [],
        [behindShip],
        28,
        20,
        10,
        0,
        [[{ q: 10, r: 6 }, blocker]],
      );
      expect(blockedPred.impact).toBeNull();
    }
  });

  it("syncs estimateGunneryHit with Night cap, ready barrels, queued ConcFire, CV thin-hull, and planned telegraph", () => {
    const gun203: GunDef = {
      id: "gun_203_test",
      name: "203mm",
      nation: "RN",
      caliber_mm: 203,
      shell_mass_kg: 116,
      muzzle_vel_mps: 850,
      drag_coeff: 0.045,
      krupp_factor: 2400,
      max_range_hex: 16,
      base_acc_near: 0.45,
      base_acc_mid: 0.35,
      base_acc_far: 0.25,
      ap_damage: 20,
      he_damage: 12,
      he_fire_chance: 0.12,
      reload_turns: 1,
      shots_per_barrel: 2,
      is_heavy: true,
    };
    const attacker = makeShip({
      id: 1,
      pos: { q: 5, r: 10 },
      facing: 1,
      telegraph: "Half",
      speed_hex: 2,
      design: {
        ...makeShip().design,
        has_radar_fc: false,
        hull: { ...makeShip().design.hull, ship_class: "CA", max_speed_hex: 4 },
      },
      main_turrets: [
        { id: 0, label: "A", mount: "Fore", barrels: 2, status: "Operational", trained_side: "Port", traverse_pulses_left: 0 },
        { id: 1, label: "B", mount: "Fore", barrels: 2, status: "Operational", trained_side: "Starboard", traverse_pulses_left: 2 },
      ],
    });
    const enemyCv: SpottedEnemyView = {
      id: 2,
      ship_class: "CV",
      pos: { q: 9, r: 8 },
      facing: 1,
      approx_speed_hex: 2,
      visible_fire: false,
    };
    const autoEst = estimateGunneryHit(attacker, gun203, enemyCv, "Clear", [], [], null, null, [], [], "Night", false);
    expect(autoEst.activeBarrels).toBe(2);
    expect(autoEst.expectedShell).toBe("HE");

    const apEst = estimateGunneryHit(
      { ...attacker, shell_pref: "PreferAP" },
      gun203,
      enemyCv,
      "Rain",
      [],
      [],
      null,
      null,
      [],
      [],
      "Night",
      false,
      { ship_id: 1, telegraph: "Flank" },
      true,
    );
    expect(apEst.armorZone).toBe("overpen");
    // Planned Half -> Flank steps only to Full for CA, so no Flank penalty; queued ConcFire adds +0.15 over Night+Rain capped at -0.35.
    const dayBaseline = estimateGunneryHit(
      { ...attacker, shell_pref: "PreferAP" },
      gun203,
      enemyCv,
      "Clear",
      [],
      [],
      null,
      null,
      [],
      [],
      "Day",
      false,
      { ship_id: 1, telegraph: "Full" },
      false,
    );
    expect(apEst.hitChance - (dayBaseline.hitChance + 0.15)).toBeGreaterThanOrEqual(-0.36);
  });

  it("blocks propulsion on 3 destroyed boiler rooms, blocks emergency on stunned ships/merchants, and blocks air launch on stun/catapult loss", () => {
    const crippled = makeShip({ boiler_rooms_destroyed: 3 });
    expect(effectiveMaxSpeed(crippled)).toBe(0);

    const mockCatalog: CatalogData = {
      hulls: [],
      guns: [],
      torpedoes: [],
      redlines: [],
      equipment: [],
      presets: [],
      scenarios: [],
    };
    const stunned = makeShip({ collision_stun_pulses: 1, smoke_charges_left: 2 });
    const stunOpts = computeEmergencyOptions(stunned, 10, 0, mockCatalog);
    expect(stunOpts.canPort.enabled).toBe(false);
    expect(stunOpts.canShiftFire.enabled).toBe(false);
    expect(stunOpts.canTorpedo.enabled).toBe(false);

    const merchantOpts = computeEmergencyOptions(makeShip({ is_merchant: true }), 10, 0, mockCatalog);
    expect(merchantOpts.canPort.enabled).toBe(false);
    expect(merchantOpts.canAccel.enabled).toBe(false);

    const fpDestroyed = makeShip({
      floatplanes_left: 1,
      zone_hp: [100, 100, 20, 100, 100, 100],
      design: {
        ...makeShip().design,
        catapults: 1,
        floatplanes: 1,
        hull: { ...makeShip().design.hull, ship_class: "CA", catapults: 1, floatplanes: 1 },
      },
    });
    expect(
      evaluateFloatplaneBlockReasons({
        ship: fpDestroyed,
        weather: "Clear",
        timeOfDay: "Day",
        canEdit: true,
        dcLocked: false,
        queuedCount: 0,
        spottedEnemyCount: 1,
        mission: "recon",
      }),
    ).toContain("catapult_damaged");

    const cvStunned = makeShip({
      collision_stun_pulses: 1,
      telegraph: "Half",
      speed_hex: 2,
      recon_flights_left: 1,
      design: {
        ...makeShip().design,
        hull: { ...makeShip().design.hull, ship_class: "CV", rudder_lag_pulses: 2, turn_interval_pulses: 3 },
      },
    });
    expect(evaluateCarrierFlightDeck(cvStunned, undefined, "Clear", "Day").launchPulse).toBeNull();
  });

  it("maps is_oxygen to CanvasTorpedo.isOxygen for god view, friendly torps, spotted details, and legacy tuples", () => {
    const baseTorp: TorpedoSpread = {
      id: 1,
      salvo_id: 10,
      owner_side: 0,
      source_ship_id: 100,
      pos: { q: 5, r: 5 },
      dir: 3,
      depth_layer: "Shallow",
      mode: "Narrow",
      speed_hex_per_turn: 5,
      range_remaining: 10,
      count: 1,
      damage_structure: 310,
      damage_buoyancy: 495,
      crit_chance: 0.2,
      spotted_by: [true, false],
      active: true,
      trail: [{ q: 4, r: 5 }, { q: 5, r: 5 }],
    };

    const god = normalizeGodTorpedoes(
      [
        { ...baseTorp, id: 1, is_oxygen: true },
        { ...baseTorp, id: 2, is_oxygen: false },
      ],
      0,
    );
    expect(god.find((t) => t.id === 1)?.isOxygen).toBe(true);
    expect(god.find((t) => t.id === 2)?.isOxygen).toBe(false);

    const view = {
      friendly_torpedoes: [{ ...baseTorp, id: 101, is_oxygen: true }],
      spotted_torpedo_details: [
        {
          id: 201,
          salvo_id: 20,
          pos: { q: 7, r: 5 },
          dir: 9,
          mode: "Narrow",
          speed_hex_per_turn: 5,
          is_oxygen: true,
          count: 1,
          trail: [{ q: 8, r: 5 }, { q: 7, r: 5 }],
        },
        {
          id: 202,
          salvo_id: 21,
          pos: { q: 9, r: 5 },
          dir: 9,
          mode: "Narrow",
          speed_hex_per_turn: 4,
          count: 1,
          trail: [{ q: 10, r: 5 }, { q: 9, r: 5 }],
        },
      ],
      spotted_enemy_torpedoes: [[301, { q: 11, r: 5 }, 9]],
    } as unknown as PlayerView;

    const visible = collectVisibleTorpedoes(view, 0);
    expect(visible.find((t) => t.id === 101)?.isOxygen).toBe(true);
    expect(visible.find((t) => t.id === 201)?.isOxygen).toBe(true);
    expect(visible.find((t) => t.id === 202)?.isOxygen).toBe(false);
    expect(visible.find((t) => t.id === 301)?.isOxygen).toBe(false);
  });
});


