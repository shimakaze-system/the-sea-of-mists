import type {
  AirFlight,
  CatalogData,
  CoverDensity,
  EmergencyAction,
  GunDef,
  Hex,
  PlayerView,
  ShipClass,
  ShipOrder,
  ShipState,
  SpottedEnemyView,
  Telegraph,
  TorpedoDef,
  TorpedoSpread,
  TorpedoSpreadMode,
  TurnCmd,
  WeatherKind,
} from "@som/protocol";
import {
  hexBearingTo,
  hexDistance,
  hexLineTo,
  hexToWorld,
  inMapBounds,
  isCrossingT,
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

// ---------------------------------------------------------------------------
// Gunnery Hit-Rate Estimator (matches som-core ballistics.rs / weather.rs / combat.rs)
// ---------------------------------------------------------------------------

export interface GunneryHitEstimate {
  rangeHex: number;
  maxRangeHex: number;
  inRange: boolean;
  hitChance: number;
  activeBarrels: number;
  crossingT: boolean;
  smokePenalty: number;
  straddleBonus: number;
  airSpotted: boolean;
}

function isFullShipState(s: ShipState | SpottedEnemyView): s is ShipState {
  return "design" in s;
}

function baseRangeAccuracy(gun: GunDef, rangeHex: number): number {
  if (rangeHex <= 0 || rangeHex > gun.max_range_hex) return 0;
  const ratio = Math.max(0, Math.min(1, rangeHex / Math.max(1, gun.max_range_hex)));
  if (ratio <= 0.45) {
    const t = ratio / 0.45;
    return gun.base_acc_near + (gun.base_acc_mid - gun.base_acc_near) * t;
  }
  const t = Math.max(0, Math.min(1, (ratio - 0.45) / 0.55));
  return gun.base_acc_mid + (gun.base_acc_far - gun.base_acc_mid) * t;
}

function weatherGunMod(weather: WeatherKind, attackerClass: ShipClass): number {
  switch (weather) {
    case "Clear":
      return 0;
    case "LightMist":
      return -0.1;
    case "DenseFog":
      return -0.25;
    case "Rain":
      return -0.15;
    case "Rough":
      return attackerClass === "DD" ? -0.25 : -0.15;
    case "Night":
      return -0.2;
  }
}

function smokeGunneryPenalty(
  from: Hex,
  to: Hex,
  smokeCells: ReadonlyArray<[Hex, CoverDensity]>,
  airSpotted: boolean,
): number {
  if (hexDistance(from, to) <= 1) return 0;
  const map = new Map<string, CoverDensity>();
  for (const [h, d] of smokeCells) {
    map.set(`${h.q},${h.r}`, d);
  }
  const line = hexLineTo(from, to);
  let denseBlocked = map.get(`${from.q},${from.r}`) === "Dense";
  let hasLight = map.get(`${from.q},${from.r}`) === "Light" || map.get(`${to.q},${to.r}`) === "Light";
  for (const h of line) {
    const d = map.get(`${h.q},${h.r}`);
    if (d === "Dense") {
      denseBlocked = true;
      break;
    }
    if (d === "Light") {
      hasLight = true;
    }
  }
  if (denseBlocked) {
    return airSpotted ? 0.2 : 0.35;
  }
  return hasLight ? 0.2 : 0;
}

export function estimateGunneryHit(
  attacker: ShipState,
  gun: GunDef,
  target: SpottedEnemyView | ShipState,
  weather: WeatherKind,
  smokeCells: ReadonlyArray<[Hex, CoverDensity]>,
  friendlyFlights: ReadonlyArray<AirFlight>,
): GunneryHitEstimate {
  const rangeHex = hexDistance(attacker.pos, target.pos);
  const maxRangeHex = gun.max_range_hex;
  const arc = relativeArc(attacker.facing, hexBearingTo(attacker.pos, target.pos));
  const activeTurrets =
    arc === "Bow"
      ? attacker.fore_turrets_ok
      : arc === "Aft"
        ? attacker.aft_turrets_ok
        : attacker.fore_turrets_ok + attacker.aft_turrets_ok;
  const activeBarrels = activeTurrets * attacker.design.hull.barrels_per_turret;

  const straddleBonus =
    attacker.straddle_target === target.id || attacker.straddle_target == null
      ? attacker.straddle_bonus
      : 0;
  const airSpotted = friendlyFlights.some(
    (f) => f.active && hexDistance(f.pos, target.pos) <= Math.max(1, f.recon_radius),
  );
  const crossingT = isCrossingT(attacker.pos, attacker.facing, target.pos, target.facing);
  const smokePenalty = smokeGunneryPenalty(attacker.pos, target.pos, smokeCells, airSpotted);

  if (rangeHex <= 0 || rangeHex > maxRangeHex) {
    return {
      rangeHex,
      maxRangeHex,
      inRange: false,
      hitChance: 0,
      activeBarrels,
      crossingT,
      smokePenalty,
      straddleBonus,
      airSpotted,
    };
  }

  const base = baseRangeAccuracy(gun, rangeHex);
  const weatherMod = weatherGunMod(weather, attacker.design.hull.ship_class);
  const turnMod = attacker.turning_cooldown_pulses > 0 ? -0.1 : 0;
  const flankMod = attacker.telegraph === "Flank" ? -0.05 : 0;
  const fcDmgMod = attacker.fc_damage_turns > 0 ? -0.15 : 0;
  const fcEqMod = attacker.design.has_enhanced_fc ? 0.03 : 0;
  const crossTMod = crossingT ? 0.15 : 0;
  const airSpotBonus = airSpotted ? 0.06 : 0;
  const targetSpeed = isFullShipState(target) ? target.speed_hex : target.approx_speed_hex;
  const speedMod =
    targetSpeed === 0
      ? 0.08
      : targetSpeed <= 2
        ? 0
        : targetSpeed === 3
          ? -0.03
          : targetSpeed === 4
            ? -0.06
            : -0.1;

  const raw =
    base +
    straddleBonus +
    airSpotBonus +
    weatherMod +
    turnMod +
    flankMod +
    fcDmgMod +
    fcEqMod +
    crossTMod +
    speedMod -
    Math.max(0, smokePenalty);

  return {
    rangeHex,
    maxRangeHex,
    inRange: true,
    hitChance: Math.max(0.01, Math.min(0.65, raw)),
    activeBarrels,
    crossingT,
    smokePenalty,
    straddleBonus,
    airSpotted,
  };
}

// ---------------------------------------------------------------------------
// High-Visibility Torpedoes & Looping Intercept Prediction Animation
// ---------------------------------------------------------------------------

export interface CanvasTorpedo {
  id: number;
  ownerSide: number;
  isMine: boolean;
  pos: Hex;
  dir: number;
  mode: TorpedoSpreadMode;
  speedHexPerTurn: number;
  count: number;
  rangeRemaining: number | null;
  trail: Hex[];
}

export function torpedoFootprint(pos: Hex, dir: number, mode: TorpedoSpreadMode, count: number): Hex[] {
  const out: Hex[] = [{ q: pos.q, r: pos.r }];
  if (mode === "Wide" && count >= 2) {
    const portFlank = normalizeFacing(dir - 2);
    const stbdFlank = normalizeFacing(dir + 2);
    out.push(stepHex(pos, portFlank));
    if (count >= 4) {
      out.push(stepHex(pos, stbdFlank));
    }
  }
  return out;
}

export function normalizeGodTorpedoes(
  torpedoes: ReadonlyArray<TorpedoSpread>,
  mySide: number,
): CanvasTorpedo[] {
  return torpedoes
    .filter((t) => t.active)
    .map((t) => ({
      id: t.id,
      ownerSide: t.owner_side,
      isMine: t.owner_side === mySide,
      pos: { q: t.pos.q, r: t.pos.r },
      dir: normalizeFacing(t.dir),
      mode: t.mode,
      speedHexPerTurn: t.speed_hex_per_turn,
      count: t.count,
      rangeRemaining: t.range_remaining,
      trail: t.trail && t.trail.length > 0 ? t.trail : [{ q: t.pos.q, r: t.pos.r }],
    }));
}

export function collectVisibleTorpedoes(view: PlayerView, mySide: number): CanvasTorpedo[] {
  const out: CanvasTorpedo[] = [];
  const seen = new Set<number>();

  for (const t of view.friendly_torpedoes ?? []) {
    if (!t.active) continue;
    seen.add(t.id);
    out.push({
      id: t.id,
      ownerSide: t.owner_side,
      isMine: true,
      pos: { q: t.pos.q, r: t.pos.r },
      dir: normalizeFacing(t.dir),
      mode: t.mode,
      speedHexPerTurn: t.speed_hex_per_turn,
      count: t.count,
      rangeRemaining: t.range_remaining,
      trail: t.trail && t.trail.length > 0 ? t.trail : [{ q: t.pos.q, r: t.pos.r }],
    });
  }

  for (const t of view.spotted_torpedo_details ?? []) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    out.push({
      id: t.id,
      ownerSide: 1 - mySide,
      isMine: false,
      pos: { q: t.pos.q, r: t.pos.r },
      dir: normalizeFacing(t.dir),
      mode: t.mode,
      speedHexPerTurn: t.speed_hex_per_turn,
      count: t.count,
      rangeRemaining: null,
      trail: t.trail && t.trail.length > 0 ? t.trail : [{ q: t.pos.q, r: t.pos.r }],
    });
  }

  // Fallback for legacy tuple list if spotted_torpedo_details is absent.
  for (const [id, pos, dir] of view.spotted_enemy_torpedoes ?? []) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      ownerSide: 1 - mySide,
      isMine: false,
      pos: { q: pos.q, r: pos.r },
      dir: normalizeFacing(dir),
      mode: "Narrow",
      speedHexPerTurn: 4,
      count: 3,
      rangeRemaining: null,
      trail: [{ q: pos.q, r: pos.r }],
    });
  }

  return out;
}

export interface PredictedShipFrame {
  id: number;
  pos: Hex;
  facing: number;
  shipClass: ShipClass;
  faction: "blue" | "red" | "merchant";
  label: string;
}

export interface TorpedoPredictionFrame {
  pulse: number;
  pulsesAhead: number;
  torpPos: Hex;
  footprint: Hex[];
  shipPositions: PredictedShipFrame[];
}

export interface TorpedoPredictionAnim {
  torpedoId: number;
  isMine: boolean;
  dir: number;
  mode: TorpedoSpreadMode;
  count: number;
  frames: TorpedoPredictionFrame[];
  impact: {
    frameIndex: number;
    hex: Hex;
    targetShipId: number;
    targetLabel: string;
    pulsesAhead: number;
  } | null;
}

export function simulateTorpedoInterceptAnimation(
  torpedo: CanvasTorpedo,
  currentPulse: number,
  friendlyShips: ReadonlyArray<ShipState>,
  enemyShips: ReadonlyArray<ShipState | SpottedEnemyView>,
  mapWidth: number,
  mapHeight: number,
  maxPulses = 12,
  mySide = 0,
): TorpedoPredictionAnim {
  interface SimShip {
    id: number;
    side: number;
    pos: Hex;
    facing: number;
    speedHex: number;
    pendingTurn: [TurnCmd, number] | null;
    rudderJamTurns: number;
    rudderJamDir: TurnCmd;
    fireStacks: number;
    shipClass: ShipClass;
    faction: "blue" | "red" | "merchant";
    label: string;
  }

  const ships: SimShip[] = [];
  for (const s of friendlyShips) {
    if (!s.alive || s.disengaged) continue;
    ships.push({
      id: s.id,
      side: s.side,
      pos: { q: s.pos.q, r: s.pos.r },
      facing: normalizeFacing(s.facing),
      speedHex: s.speed_hex,
      pendingTurn: s.pending_turn ? [s.pending_turn[0], s.pending_turn[1]] : null,
      rudderJamTurns: s.rudder_jam_turns,
      rudderJamDir: s.rudder_jam_dir,
      fireStacks: s.fire_stacks,
      shipClass: s.design.hull.ship_class,
      faction: s.is_merchant ? "merchant" : s.side === 0 ? "blue" : "red",
      label: s.design.name,
    });
  }
  for (const e of enemyShips) {
    if (isFullShipState(e)) {
      if (!e.alive || e.disengaged) continue;
      ships.push({
        id: e.id,
        side: e.side,
        pos: { q: e.pos.q, r: e.pos.r },
        facing: normalizeFacing(e.facing),
        speedHex: e.speed_hex,
        pendingTurn: e.pending_turn ? [e.pending_turn[0], e.pending_turn[1]] : null,
        rudderJamTurns: e.rudder_jam_turns,
        rudderJamDir: e.rudder_jam_dir,
        fireStacks: e.fire_stacks,
        shipClass: e.design.hull.ship_class,
        faction: e.is_merchant ? "merchant" : e.side === 0 ? "blue" : "red",
        label: e.design.name,
      });
    } else {
      ships.push({
        id: e.id,
        side: 1 - mySide,
        pos: { q: e.pos.q, r: e.pos.r },
        facing: normalizeFacing(e.facing),
        speedHex: e.approx_speed_hex,
        pendingTurn: null,
        rudderJamTurns: 0,
        rudderJamDir: "None",
        fireStacks: 0,
        shipClass: e.ship_class,
        faction: mySide === 0 ? "red" : "blue",
        label: `${e.ship_class}#${e.id}`,
      });
    }
  }

  let torpPos: Hex = { q: torpedo.pos.q, r: torpedo.pos.r };
  let remRange = torpedo.rangeRemaining;
  const torpMoveSet = new Set(movementPulses(torpedo.speedHexPerTurn));

  const snapshot = (pulse: number, pulsesAhead: number): TorpedoPredictionFrame => ({
    pulse,
    pulsesAhead,
    torpPos: { q: torpPos.q, r: torpPos.r },
    footprint: torpedoFootprint(torpPos, torpedo.dir, torpedo.mode, torpedo.count),
    shipPositions: ships.map((s) => ({
      id: s.id,
      pos: { q: s.pos.q, r: s.pos.r },
      facing: s.facing,
      shipClass: s.shipClass,
      faction: s.faction,
      label: s.label,
    })),
  });

  const frames: TorpedoPredictionFrame[] = [snapshot(currentPulse, 0)];
  let impact: TorpedoPredictionAnim["impact"] = null;
  let pulse = Math.max(0, Math.min(6, Math.trunc(currentPulse)));

  for (let step = 1; step <= maxPulses; step++) {
    pulse = (pulse % 6) + 1;

    // 1. Ships continue current orders (turns + movement on pulse).
    for (const s of ships) {
      if (s.pendingTurn) {
        const [cmd, rem] = s.pendingTurn;
        if (rem <= 1) {
          if (s.fireStacks < 4 && s.rudderJamTurns === 0 && s.speedHex > 0) {
            s.facing = turnFacing(s.facing, cmd);
          }
          s.pendingTurn = null;
        } else {
          s.pendingTurn = [cmd, rem - 1];
        }
      }
      if (s.rudderJamTurns > 0 && pulse === 3 && s.speedHex > 0 && s.fireStacks < 4) {
        s.facing = turnFacing(s.facing, s.rudderJamDir === "None" ? "Right" : s.rudderJamDir);
      }
      if (s.speedHex > 0 && movementPulses(s.speedHex).includes(pulse)) {
        const next = stepHex(s.pos, s.facing);
        if (inMapBounds(next, mapWidth, mapHeight)) {
          s.pos = next;
        }
      }
    }

    // 2. Torpedo advances on its pulse schedule (stops at map edge or known range remaining).
    if (torpMoveSet.has(pulse)) {
      if (remRange !== null && remRange <= 0) {
        frames.push(snapshot(pulse, step));
        break;
      }
      const nextTorp = stepHex(torpPos, torpedo.dir);
      if (remRange !== null) remRange -= 1;
      if (!inMapBounds(nextTorp, mapWidth, mapHeight)) {
        frames.push(snapshot(pulse, step));
        break;
      }
      torpPos = nextTorp;
    }

    const frame = snapshot(pulse, step);
    frames.push(frame);

    // 3. Check guaranteed hit upon footprint overlap with opposing ship.
    const hitShip = ships.find(
      (s) =>
        s.side !== torpedo.ownerSide &&
        frame.footprint.some((h) => h.q === s.pos.q && h.r === s.pos.r),
    );
    if (hitShip) {
      impact = {
        frameIndex: frames.length - 1,
        hex: { q: hitShip.pos.q, r: hitShip.pos.r },
        targetShipId: hitShip.id,
        targetLabel: hitShip.label,
        pulsesAhead: step,
      };
      break;
    }
  }

  return {
    torpedoId: torpedo.id,
    isMine: torpedo.isMine,
    dir: torpedo.dir,
    mode: torpedo.mode,
    count: torpedo.count,
    frames,
    impact,
  };
}
