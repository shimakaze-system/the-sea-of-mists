import { describe, expect, it } from "vitest";
import type { CatalogData, ShipState, SpottedEnemyView, TorpedoDef } from "@som/protocol";
import {
  HEX_DIRS,
  hexToOffset,
  hexToWorld,
  offsetToHex,
  relativeArc,
  stepHex,
  vectorToFacing,
  worldToHex,
} from "./hexMath";
import {
  computeEmergencyPreview,
  computeReachableMoves,
  computeTorpedoPreview,
  stepTelegraph,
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
        max_refit_points: 20,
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
      has_torpedo_bulge: false,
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
    secondary_target: null,
    straddle_target: null,
    straddle_bonus: 0,
    shell_pref: "Auto",
    fired_recently: false,
    follow_leader_id: null,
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

  it("validates broadside torpedo arcs and Wide spread flanks", () => {
    const origin = offsetToHex(10, 10);
    const bow = computeTorpedoPreview(origin, 0, 0, "Narrow", TORP_DEF, 6, 28, 20);
    expect(bow.valid).toBe(false);
    expect(bow.arc).toBe("Bow");

    const aft = computeTorpedoPreview(origin, 0, 3, "Narrow", TORP_DEF, 6, 28, 20);
    expect(aft.valid).toBe(false);
    expect(aft.arc).toBe("Aft");

    const stbdWide = computeTorpedoPreview(origin, 0, 2, "Wide", TORP_DEF, 6, 28, 20);
    expect(stbdWide.valid).toBe(true);
    expect(stbdWide.arc).toBe("Starboard");
    expect(stbdWide.centerRay.length).toBe(8);
    expect(stbdWide.flankHexes.length).toBeGreaterThan(0);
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

    const smokeP = computeEmergencyPreview(dd, "PopSmoke", 2, CATALOG, enemies, 28, 20);
    expect(smokeP?.kind).toBe("smoke");
    expect(smokeP?.smokeHexes?.length).toBe(7);

    const shiftP = computeEmergencyPreview(dd, { ShiftFire: 99 }, 2, CATALOG, enemies, 28, 20);
    expect(shiftP?.kind).toBe("shift_fire");
    expect(shiftP?.targetHex).toEqual(enemies[0].pos);

    const torpP = computeEmergencyPreview(
      dd,
      { EmergencyTorpedo: { dir: 2, mode: "Narrow" } },
      2,
      CATALOG,
      enemies,
      28,
      20,
    );
    expect(torpP?.kind).toBe("torpedo");
    expect(torpP?.torpedo?.valid).toBe(true);
  });
});
