import type {
  CatalogData,
  EmergencyAction,
  Hex,
  ShipOrder,
  ShipState,
  SpottedEnemyView,
  Telegraph,
  TorpedoDef,
  TorpedoSpreadMode,
  TurnCmd,
} from "@som/protocol";
import {
  hexDistance,
  hexToWorld,
  inMapBounds,
  normalizeFacing,
  relativeArc,
  stepHex,
  turnFacing,
  type FiringArcKind,
} from "./hexMath";

export const TELEGRAPH_ORDER: ReadonlyArray<Telegraph> = ["Stop", "Slow", "Half", "Full", "Flank"];

export function telegraphToIndex(t: Telegraph): number {
  return TELEGRAPH_ORDER.indexOf(t);
}

export function indexToTelegraph(idx: number): Telegraph {
  const clamped = Math.max(0, Math.min(TELEGRAPH_ORDER.length - 1, Math.trunc(idx)));
  return TELEGRAPH_ORDER[clamped];
}

// Exact match to Telegraph::step_toward in crates/som-core/src/model.rs.
export function stepTelegraph(cur: Telegraph, target: Telegraph, maxDelta: number): Telegraph {
  const curIdx = telegraphToIndex(cur);
  const tgtIdx = telegraphToIndex(target);
  const delta = Math.max(-maxDelta, Math.min(maxDelta, tgtIdx - curIdx));
  let next = indexToTelegraph(curIdx + delta);
  // Ch. 04 L32: Entering Flank requires already being at Full telegraph.
  if (next === "Flank" && curIdx < telegraphToIndex("Full")) {
    next = "Full";
  }
  return next;
}

export function planningMaxDelta(ship: ShipState): number {
  return ship.design.hull.ship_class === "DD" ? 2 : 1;
}

// Exact match to ShipState::effective_max_speed in crates/som-core/src/model.rs.
export function effectiveMaxSpeed(ship: ShipState): number {
  if (ship.fire_stacks >= 4) return 0;
  const buoyRatio = ship.buoyancy / Math.max(1, ship.max_buoyancy);
  if (buoyRatio < 0.15) return 0;
  let maxS = ship.design.max_speed_hex;
  if (buoyRatio < 0.6) maxS = Math.max(0, maxS - 1);
  if (buoyRatio < 0.3) maxS = Math.max(0, maxS - 1);
  if (ship.boiler_damage_turns > 0) maxS = Math.max(0, maxS - 1);
  return Math.max(1, maxS);
}

// Exact match to Telegraph::speed_hex in crates/som-core/src/model.rs.
export function telegraphSpeedHex(telegraph: Telegraph, shipMaxSpeed: number): number {
  switch (telegraph) {
    case "Stop":
      return 0;
    case "Slow":
      return Math.min(1, shipMaxSpeed);
    case "Half":
      return Math.min(2, shipMaxSpeed);
    case "Full":
      return Math.max(Math.min(2, shipMaxSpeed), Math.max(0, shipMaxSpeed - 1));
    case "Flank":
      return shipMaxSpeed;
  }
}

// Exact match to movement_pulses in crates/som-core/src/torpedo.rs.
export function movementPulses(speedHex: number): ReadonlyArray<number> {
  switch (speedHex) {
    case 0:
      return [];
    case 1:
      return [4];
    case 2:
      return [2, 5];
    case 3:
      return [2, 4, 6];
    case 4:
      return [1, 3, 4, 6];
    default:
      return [1, 2, 3, 5, 6];
  }
}

// Exact match to ShipState::effective_turn_interval in crates/som-core/src/model.rs.
export function effectiveTurnInterval(ship: ShipState, telegraph: Telegraph = ship.telegraph): number {
  let interval = ship.design.hull.turn_interval_pulses;
  const sevPen = ship.design.severe_turn_penalty_pulses;
  const buoyRatio = ship.buoyancy / Math.max(1, ship.max_buoyancy);
  const flankPen = telegraph === "Flank" && ship.design.hull.ship_class !== "DD";
  if (buoyRatio < 0.3 || flankPen) {
    interval += sevPen;
  }
  if (ship.rudder_damaged_turns > 0) {
    interval += sevPen;
  }
  return interval;
}

export function canTurnNow(
  ship: ShipState,
  telegraph: Telegraph = ship.telegraph,
  speedHex: number = ship.speed_hex,
): boolean {
  return (
    ship.alive &&
    !ship.disengaged &&
    ship.fire_stacks < 4 &&
    telegraph !== "Stop" &&
    speedHex > 0 &&
    ship.rudder_jam_turns === 0 &&
    ship.pending_turn == null &&
    ship.pulses_since_turn >= effectiveTurnInterval(ship, telegraph)
  );
}

export function canEmergencyTurnNow(ship: ShipState): boolean {
  return (
    ship.alive &&
    !ship.disengaged &&
    ship.fire_stacks < 4 &&
    ship.telegraph !== "Stop" &&
    ship.speed_hex > 0 &&
    ship.rudder_jam_turns === 0 &&
    ship.pulses_since_turn >= effectiveTurnInterval(ship, ship.telegraph)
  );
}

export function emergencyActionCpCost(action: EmergencyAction): number {
  if (typeof action === "object" && "EmergencyTorpedo" in action) return 2;
  return 1;
}

export interface SimulatedShipPath {
  path: Hex[];
  pulseStates: Map<number, { pos: Hex; facing: number }>;
  endHex: Hex;
  endFacing: number;
  effectiveTelegraph: Telegraph;
  effectiveSpeed: number;
  turned: boolean;
  lagPulses: number;
}

export interface SimulatePathOptions {
  telegraph?: Telegraph | null;
  turn?: TurnCmd;
  startPulse?: number;
  isEmergency?: boolean;
  mapWidth: number;
  mapHeight: number;
}

export function simulateShipPath(ship: ShipState, opts: SimulatePathOptions): SimulatedShipPath {
  const startPulse = Math.max(1, opts.startPulse ?? 1);
  const maxDelta = opts.isEmergency ? 1 : planningMaxDelta(ship);
  const effectiveTelegraph = opts.telegraph
    ? stepTelegraph(ship.telegraph, opts.telegraph, maxDelta)
    : ship.telegraph;
  const effMax = effectiveMaxSpeed(ship);
  const effectiveSpeed = telegraphSpeedHex(effectiveTelegraph, effMax);
  const moveSet = new Set(movementPulses(effectiveSpeed));

  let pos: Hex = { q: ship.pos.q, r: ship.pos.r };
  let facing = normalizeFacing(ship.facing);
  let pendingTurn: [TurnCmd, number] | null = ship.pending_turn
    ? [ship.pending_turn[0], ship.pending_turn[1]]
    : null;
  let turned = false;
  let lagPulses = 0;

  const turnCmd = opts.turn ?? "None";
  const allowTurn = opts.isEmergency
    ? canEmergencyTurnNow(ship)
    : canTurnNow(ship, effectiveTelegraph, effectiveSpeed);

  if (turnCmd !== "None" && allowTurn) {
    lagPulses = ship.design.hull.rudder_lag_pulses;
    turned = true;
    if (lagPulses === 0) {
      facing = turnFacing(facing, turnCmd);
      pendingTurn = null;
    } else {
      pendingTurn = [turnCmd, lagPulses];
    }
  }

  const path: Hex[] = [{ q: pos.q, r: pos.r }];
  const pulseStates = new Map<number, { pos: Hex; facing: number }>();

  for (let pulse = startPulse; pulse <= 6; pulse++) {
    // Advance pending turn countdown before movement (matches run_pulse_pre_interrupt).
    if (pendingTurn) {
      const [cmd, rem] = pendingTurn;
      if (rem <= 1) {
        if (ship.fire_stacks < 4 && ship.rudder_jam_turns === 0 && effectiveSpeed > 0) {
          facing = turnFacing(facing, cmd);
        }
        pendingTurn = null;
      } else {
        pendingTurn = [cmd, rem - 1];
      }
    }

    // Jammed rudder forces a turn on pulse 3 while underway.
    if (ship.rudder_jam_turns > 0 && pulse === 3 && effectiveSpeed > 0 && ship.fire_stacks < 4) {
      const jamDir: TurnCmd = ship.rudder_jam_dir === "None" ? "Right" : ship.rudder_jam_dir;
      facing = turnFacing(facing, jamDir);
    }

    if (moveSet.has(pulse)) {
      const next = stepHex(pos, facing);
      if (inMapBounds(next, opts.mapWidth, opts.mapHeight)) {
        pos = next;
        path.push({ q: pos.q, r: pos.r });
      }
    }

    pulseStates.set(pulse, { pos: { q: pos.q, r: pos.r }, facing });
  }

  return {
    path,
    pulseStates,
    endHex: pos,
    endFacing: facing,
    effectiveTelegraph,
    effectiveSpeed,
    turned,
    lagPulses,
  };
}

export interface ReachableMoveOption {
  key: string;
  telegraph: Telegraph;
  turn: TurnCmd;
  path: Hex[];
  endHex: Hex;
  endFacing: number;
  effectiveSpeed: number;
  lagPulses: number;
  canTurn: boolean;
}

export function computeReachableMoves(
  ship: ShipState,
  mapWidth: number,
  mapHeight: number,
): ReachableMoveOption[] {
  if (!ship.alive || ship.disengaged) return [];
  const maxDelta = planningMaxDelta(ship);
  const seenTele = new Set<Telegraph>();
  const telegraphs: Telegraph[] = [];
  for (const cand of TELEGRAPH_ORDER) {
    const eff = stepTelegraph(ship.telegraph, cand, maxDelta);
    if (!seenTele.has(eff)) {
      seenTele.add(eff);
      telegraphs.push(eff);
    }
  }

  const effMax = effectiveMaxSpeed(ship);
  const options: ReachableMoveOption[] = [];
  for (const tele of telegraphs) {
    const spd = telegraphSpeedHex(tele, effMax);
    const turnAllowed = canTurnNow(ship, tele, spd);
    const turns: TurnCmd[] = turnAllowed ? ["None", "Left", "Right"] : ["None"];
    for (const turn of turns) {
      const sim = simulateShipPath(ship, {
        telegraph: tele,
        turn,
        startPulse: 1,
        isEmergency: false,
        mapWidth,
        mapHeight,
      });
      options.push({
        key: `${tele}:${turn}`,
        telegraph: tele,
        turn,
        path: sim.path,
        endHex: sim.endHex,
        endFacing: sim.endFacing,
        effectiveSpeed: sim.effectiveSpeed,
        lagPulses: sim.lagPulses,
        canTurn: turnAllowed,
      });
    }
  }

  return options;
}

export function pickClosestReachableMove(
  options: ReadonlyArray<ReachableMoveOption>,
  cursorWorld: { x: number; y: number },
  hoveredHex: Hex,
  shipWorld: { x: number; y: number },
  hexRadius: number,
): ReachableMoveOption | null {
  if (options.length === 0) return null;

  const turnBias = (t: TurnCmd) => (t === "None" ? 0 : 1);
  const cursorAngle = Math.atan2(cursorWorld.y - shipWorld.y, cursorWorld.x - shipWorld.x);
  const angleScore = (opt: ReachableMoveOption): number => {
    const endW = hexToWorld(opt.endHex, hexRadius);
    const dx = endW.x - shipWorld.x;
    const dy = endW.y - shipWorld.y;
    if (Math.hypot(dx, dy) < 1e-3) return 0;
    const optAngle = Math.atan2(dy, dx);
    let diff = Math.abs(optAngle - cursorAngle);
    if (diff > Math.PI) diff = 2 * Math.PI - diff;
    return diff;
  };

  // Prefer exact hex match on destination.
  const exact = options.filter((o) => o.endHex.q === hoveredHex.q && o.endHex.r === hoveredHex.r);
  if (exact.length > 0) {
    exact.sort((a, b) => {
      const td = turnBias(a.turn) - turnBias(b.turn);
      if (td !== 0) return td;
      return angleScore(a) - angleScore(b);
    });
    return exact[0];
  }

  // Fallback to nearest endpoint within 3.2 hex radii for smooth magnetic snapping.
  const maxDist = hexRadius * 3.2;
  let best: ReachableMoveOption | null = null;
  let bestDist = Infinity;
  for (const opt of options) {
    const endW = hexToWorld(opt.endHex, hexRadius);
    const d = Math.hypot(endW.x - cursorWorld.x, endW.y - cursorWorld.y);
    if (d <= maxDist && (d < bestDist - 1 || (Math.abs(d - bestDist) <= 1 && turnBias(opt.turn) < turnBias(best!.turn)))) {
      best = opt;
      bestDist = d;
    }
  }
  return best;
}

export function getPredictedLaunchPose(
  ship: ShipState,
  order: ShipOrder | undefined,
  launchPulse: number,
  mapWidth: number,
  mapHeight: number,
): { pos: Hex; facing: number } {
  const clampedPulse = Math.max(1, Math.min(6, Math.trunc(launchPulse)));
  const sim = simulateShipPath(ship, {
    telegraph: order?.telegraph ?? ship.telegraph,
    turn: order?.turn ?? "None",
    startPulse: 1,
    isEmergency: false,
    mapWidth,
    mapHeight,
  });
  return sim.pulseStates.get(clampedPulse) ?? { pos: ship.pos, facing: ship.facing };
}

export interface TorpedoPreview {
  origin: Hex;
  dir: number;
  mode: TorpedoSpreadMode;
  arc: FiringArcKind;
  valid: boolean;
  rangeHex: number;
  centerRay: Hex[];
  flankHexes: Hex[];
  pulse?: number;
}

// Exact match to broadside arc enforcement & TorpedoSpread::occupied_hexes in som-core.
export function computeTorpedoPreview(
  originPos: Hex,
  originFacing: number,
  aimDir: number,
  mode: TorpedoSpreadMode,
  torpedoDef: TorpedoDef,
  tubes: number,
  mapWidth: number,
  mapHeight: number,
  pulse?: number,
): TorpedoPreview {
  const dir = normalizeFacing(aimDir);
  const arc = relativeArc(originFacing, dir);
  const valid = arc === "Port" || arc === "Starboard";
  const rangeHex = Math.max(1, torpedoDef.range_hex);

  const centerRay: Hex[] = [];
  const flankHexes: Hex[] = [];
  const flankSeen = new Set<string>();
  const portFlankDir = normalizeFacing(dir - 2);
  const stbdFlankDir = normalizeFacing(dir + 2);

  let cur: Hex = { q: originPos.q, r: originPos.r };
  for (let i = 1; i <= rangeHex; i++) {
    const next = stepHex(cur, dir);
    if (!inMapBounds(next, mapWidth, mapHeight)) break;
    cur = next;
    centerRay.push({ q: cur.q, r: cur.r });

    if (mode === "Wide" && tubes >= 2) {
      const pf = stepHex(cur, portFlankDir);
      if (inMapBounds(pf, mapWidth, mapHeight)) {
        const pk = `${pf.q},${pf.r}`;
        if (!flankSeen.has(pk)) {
          flankSeen.add(pk);
          flankHexes.push(pf);
        }
      }
      if (tubes >= 4) {
        const sf = stepHex(cur, stbdFlankDir);
        if (inMapBounds(sf, mapWidth, mapHeight)) {
          const sk = `${sf.q},${sf.r}`;
          if (!flankSeen.has(sk)) {
            flankSeen.add(sk);
            flankHexes.push(sf);
          }
        }
      }
    }
  }

  return {
    origin: { q: originPos.q, r: originPos.r },
    dir,
    mode,
    arc,
    valid,
    rangeHex,
    centerRay,
    flankHexes,
    pulse,
  };
}

export interface EmergencyMapPreview {
  shipId: number;
  kind: "path" | "smoke" | "shift_fire" | "torpedo";
  isHovered: boolean;
  path?: Hex[];
  ghostPath?: Hex[];
  endFacing?: number;
  smokeHexes?: Hex[];
  targetHex?: Hex | null;
  targetShipId?: number | null;
  originHex?: Hex;
  torpedo?: TorpedoPreview;
}

export function findShipTorpedoDef(ship: ShipState, catalog: CatalogData): TorpedoDef | null {
  const tid = ship.design.hull.torpedo_id;
  if (!tid) return null;
  return catalog.torpedoes.find((t) => t.id === tid) ?? null;
}

export function getNextTelegraphUp(cur: Telegraph): Telegraph | null {
  const idx = telegraphToIndex(cur);
  if (idx >= TELEGRAPH_ORDER.length - 1) return null;
  return TELEGRAPH_ORDER[idx + 1];
}

export function getNextTelegraphDown(cur: Telegraph): Telegraph | null {
  const idx = telegraphToIndex(cur);
  if (idx <= 0) return null;
  return TELEGRAPH_ORDER[idx - 1];
}

export interface EmergencyMenuOption {
  id: string;
  action: EmergencyAction | null;
  cpCost: number;
  enabled: boolean;
  disabledReason?: "cp" | "turn" | "telegraph_used" | "no_smoke" | "no_torpedo";
}

export function computeEmergencyOptions(
  ship: ShipState,
  currentCp: number,
  plannedOtherCp: number,
  catalog: CatalogData,
): {
  canPort: EmergencyMenuOption;
  canStarboard: EmergencyMenuOption;
  canAccel: EmergencyMenuOption;
  canDecel: EmergencyMenuOption;
  canSmoke: EmergencyMenuOption;
  canShiftFire: EmergencyMenuOption;
  canTorpedo: EmergencyMenuOption;
} {
  const availCp = Math.max(0, currentCp - plannedOtherCp);
  const turnOk = canEmergencyTurnNow(ship);
  const teleUsed = Boolean(ship.emergency_telegraph_used_turn);
  const up = getNextTelegraphUp(ship.telegraph);
  const down = getNextTelegraphDown(ship.telegraph);
  const torpDef = findShipTorpedoDef(ship, catalog);
  const hasTorp = ship.torpedo_salvos_left > 0 && torpDef !== null && ship.fire_stacks < 4;

  const makeTurn = (dir: TurnCmd, id: string): EmergencyMenuOption => {
    const cost = 1;
    if (!turnOk) return { id, action: { Turn: dir }, cpCost: cost, enabled: false, disabledReason: "turn" };
    if (availCp < cost) return { id, action: { Turn: dir }, cpCost: cost, enabled: false, disabledReason: "cp" };
    return { id, action: { Turn: dir }, cpCost: cost, enabled: true };
  };

  const makeTele = (tgt: Telegraph | null, id: string): EmergencyMenuOption => {
    const cost = 1;
    if (!tgt || teleUsed) {
      return { id, action: tgt ? { ChangeTelegraph: tgt } : null, cpCost: cost, enabled: false, disabledReason: "telegraph_used" };
    }
    if (availCp < cost) {
      return { id, action: { ChangeTelegraph: tgt }, cpCost: cost, enabled: false, disabledReason: "cp" };
    }
    return { id, action: { ChangeTelegraph: tgt }, cpCost: cost, enabled: true };
  };

  return {
    canPort: makeTurn("Left", "port"),
    canStarboard: makeTurn("Right", "starboard"),
    canAccel: makeTele(up, "accel"),
    canDecel: makeTele(down, "decel"),
    canSmoke:
      ship.smoke_charges_left <= 0
        ? { id: "smoke", action: "PopSmoke", cpCost: 1, enabled: false, disabledReason: "no_smoke" }
        : availCp < 1
          ? { id: "smoke", action: "PopSmoke", cpCost: 1, enabled: false, disabledReason: "cp" }
          : { id: "smoke", action: "PopSmoke", cpCost: 1, enabled: true },
    canShiftFire:
      availCp < 1
        ? { id: "shift_fire", action: null, cpCost: 1, enabled: false, disabledReason: "cp" }
        : { id: "shift_fire", action: null, cpCost: 1, enabled: true },
    canTorpedo: !hasTorp
      ? { id: "torpedo", action: null, cpCost: 2, enabled: false, disabledReason: "no_torpedo" }
      : availCp < 2
        ? { id: "torpedo", action: null, cpCost: 2, enabled: false, disabledReason: "cp" }
        : { id: "torpedo", action: null, cpCost: 2, enabled: true },
  };
}

export function computeEmergencyPreview(
  ship: ShipState,
  action: EmergencyAction,
  currentPulse: number,
  catalog: CatalogData,
  spottedEnemies: ReadonlyArray<SpottedEnemyView>,
  mapWidth: number,
  mapHeight: number,
  isHovered = false,
): EmergencyMapPreview | null {
  const startPulse = Math.max(1, currentPulse + 1);
  const ghost = simulateShipPath(ship, {
    startPulse,
    isEmergency: true,
    mapWidth,
    mapHeight,
  });

  if (action === "PopSmoke") {
    const ring: Hex[] = [{ q: ship.pos.q, r: ship.pos.r }];
    for (let d = 0; d < 6; d++) {
      const h = stepHex(ship.pos, d);
      if (inMapBounds(h, mapWidth, mapHeight) && hexDistance(ship.pos, h) === 1) {
        ring.push(h);
      }
    }
    return {
      shipId: ship.id,
      kind: "smoke",
      isHovered,
      originHex: { q: ship.pos.q, r: ship.pos.r },
      smokeHexes: ring,
    };
  }

  if ("Turn" in action) {
    const sim = simulateShipPath(ship, {
      turn: action.Turn,
      startPulse,
      isEmergency: true,
      mapWidth,
      mapHeight,
    });
    return {
      shipId: ship.id,
      kind: "path",
      isHovered,
      path: sim.path,
      ghostPath: ghost.path,
      endFacing: sim.endFacing,
    };
  }

  if ("ChangeTelegraph" in action) {
    const sim = simulateShipPath(ship, {
      telegraph: action.ChangeTelegraph,
      startPulse,
      isEmergency: true,
      mapWidth,
      mapHeight,
    });
    return {
      shipId: ship.id,
      kind: "path",
      isHovered,
      path: sim.path,
      ghostPath: ghost.path,
      endFacing: sim.endFacing,
    };
  }

  if ("ShiftFire" in action) {
    const tid = action.ShiftFire;
    const tgt = tid != null ? spottedEnemies.find((e) => e.id === tid) ?? null : null;
    return {
      shipId: ship.id,
      kind: "shift_fire",
      isHovered,
      originHex: { q: ship.pos.q, r: ship.pos.r },
      targetHex: tgt ? { q: tgt.pos.q, r: tgt.pos.r } : null,
      targetShipId: tid,
    };
  }

  if ("EmergencyTorpedo" in action) {
    const torpDef = findShipTorpedoDef(ship, catalog);
    if (!torpDef) return null;
    const preview = computeTorpedoPreview(
      ship.pos,
      ship.facing,
      action.EmergencyTorpedo.dir,
      action.EmergencyTorpedo.mode,
      torpDef,
      ship.design.hull.torpedo_tubes,
      mapWidth,
      mapHeight,
    );
    return {
      shipId: ship.id,
      kind: "torpedo",
      isHovered,
      originHex: { q: ship.pos.q, r: ship.pos.r },
      torpedo: preview,
    };
  }

  return null;
}
