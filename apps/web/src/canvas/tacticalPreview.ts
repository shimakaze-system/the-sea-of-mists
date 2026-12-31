import type {
  AirFlight,
  CatalogData,
  CoverDensity,
  EmergencyAction,
  GunDef,
  Hex,
  MainTurretState,
  PlayerView,
  SecondaryBatteryState,
  ShellType,
  ShipClass,
  ShipOrder,
  ShipState,
  SpottedEnemyView,
  Telegraph,
  TerrainKind,
  TimeOfDay,
  TorpedoDef,
  TorpedoMountKind,
  TorpedoMountState,
  TorpedoSalvoMode,
  TorpedoSpeedSetting,
  TorpedoSpread,
  TorpedoSpreadMode,
  TurnCmd,
  TurretMount,
  WeatherKind,
} from "@som/protocol";
import {
  applyTorpedoSpeedSetting,
  broadsideSideForDir12,
  hexBearingTo,
  hexBearingToDir12,
  hexDistance,
  hexLineTo,
  hexToWorld,
  inMapBounds,
  isCrossingT,
  normalizeDir12,
  normalizeFacing,
  relativeArc,
  rotateDir12,
  spreadDir12Plan,
  stepHex,
  stepHexDir12,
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
  const activeFires = ship.fire_zones
    ? ship.fire_zones.filter(Boolean).length
    : ship.fire_stacks;
  if (ship.fire_stacks >= 4 || activeFires >= 4 || (ship.boiler_rooms_destroyed ?? 0) >= 3) return 0;
  const buoyRatio = ship.buoyancy / Math.max(1, ship.max_buoyancy);
  if (buoyRatio < 0.15) return 0;
  let maxS = ship.design.max_speed_hex;
  if (buoyRatio < 0.65) maxS = Math.max(0, maxS - 1);
  if (buoyRatio < 0.35) maxS = Math.max(0, maxS - 1);
  if (ship.boiler_damage_turns > 0) maxS = Math.max(0, maxS - 1);
  const permBoilerPen = Math.max(
    0,
    (ship.boiler_rooms_destroyed ?? 0) - (ship.design.boiler_redundancy ?? 0),
  );
  if (permBoilerPen > 0) maxS = Math.max(0, maxS - permBoilerPen);
  if ((ship.shafts_damaged ?? 0) > 0) maxS = Math.max(0, maxS - 1);
  if (ship.rudder_jam_turns > 0 && ship.design.has_aux_steering) {
    maxS = Math.min(maxS, 1);
  }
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
    case 5:
      return [1, 2, 3, 5, 6];
    default:
      return [1, 2, 3, 4, 5, 6];
  }
}

// Exact match to ShipState::effective_turn_interval in crates/som-core/src/model.rs.
export function effectiveTurnInterval(ship: ShipState, telegraph: Telegraph = ship.telegraph): number {
  let interval = ship.design.hull.turn_interval_pulses ?? 0;
  const sevPen = ship.design.severe_turn_penalty_pulses ?? 0;
  const buoyRatio = (ship.buoyancy ?? 100) / Math.max(1, ship.max_buoyancy ?? 100);
  const flankPen = telegraph === "Flank" && ship.design.hull.ship_class !== "DD";
  if (buoyRatio < 0.35 || flankPen) {
    interval += sevPen;
  }
  if ((ship.rudder_damaged_turns ?? 0) > 0) {
    interval += sevPen;
  }
  if (ship.bow_trim_penalty) {
    interval += 1;
  }
  return interval;
}

export function canTurnNow(
  ship: ShipState,
  telegraph: Telegraph = ship.telegraph,
  speedHex: number = ship.speed_hex,
): boolean {
  return (
    ship.alive !== false &&
    !ship.disengaged &&
    ship.fire_stacks < 4 &&
    telegraph !== "Stop" &&
    speedHex > 0 &&
    (ship.rudder_jam_turns ?? 0) === 0 &&
    (ship.collision_stun_pulses ?? 0) === 0 &&
    ship.pending_turn == null &&
    (ship.pulses_since_turn ?? 6) >= effectiveTurnInterval(ship, telegraph)
  );
}

export function canEmergencyTurnNow(ship: ShipState): boolean {
  return (
    ship.alive !== false &&
    !ship.disengaged &&
    ship.fire_stacks < 4 &&
    ship.telegraph !== "Stop" &&
    ship.speed_hex > 0 &&
    (ship.rudder_jam_turns ?? 0) === 0 &&
    (ship.collision_stun_pulses ?? 0) === 0 &&
    (ship.pulses_since_turn ?? 6) >= effectiveTurnInterval(ship, ship.telegraph)
  );
}

export function emergencyActionCpCost(action: EmergencyAction): number {
  if (action === "ExtinguishSearchlight") return 0;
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

    // Jammed rudder forces a turn on pulse 3 while underway unless aux steering holds straight course.
    if (
      ship.rudder_jam_turns > 0 &&
      !ship.design.has_aux_steering &&
      pulse === 3 &&
      effectiveSpeed > 0 &&
      ship.fire_stacks < 4
    ) {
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

export function isShoalRestrictedClass(shipClass: ShipClass): boolean {
  return shipClass !== "DD" && shipClass !== "CL";
}

export function buildTerrainLookup(
  terrainCells?: ReadonlyArray<[Hex, TerrainKind]>,
): Map<string, TerrainKind> {
  const m = new Map<string, TerrainKind>();
  if (!terrainCells) return m;
  for (const [h, k] of terrainCells) {
    m.set(`${h.q},${h.r}`, k);
  }
  return m;
}

export function terrainAt(
  lookup: Map<string, TerrainKind> | undefined,
  h: Hex,
): TerrainKind {
  if (!lookup || lookup.size === 0) return "DeepWater";
  return lookup.get(`${h.q},${h.r}`) ?? "DeepWater";
}

export function isTerrainBlockedForShip(
  shipClass: ShipClass,
  kind: TerrainKind,
): boolean {
  if (kind === "HighIsland" || kind === "LowIsland") return true;
  if (kind === "Shoal" && isShoalRestrictedClass(shipClass)) return true;
  return false;
}

export function gunneryLineTerrain(
  from: Hex,
  to: Hex,
  terrainCells?: ReadonlyArray<[Hex, TerrainKind]>,
): "clear" | "indirect_low" | "blocked_high" {
  if (!terrainCells || terrainCells.length === 0) return "clear";
  const lookup = buildTerrainLookup(terrainCells);
  const line = hexLineTo(from, to);
  let sawLow = false;
  for (let i = 0; i < line.length - 1; i++) {
    const k = terrainAt(lookup, line[i]);
    if (k === "HighIsland") return "blocked_high";
    if (k === "LowIsland") sawLow = true;
  }
  return sawLow ? "indirect_low" : "clear";
}

export function computeReachableMoves(
  ship: ShipState,
  mapWidth: number,
  mapHeight: number,
  terrainCells?: ReadonlyArray<[Hex, TerrainKind]>,
): ReachableMoveOption[] {
  if (!ship.alive || ship.disengaged) return [];
  const tLookup = buildTerrainLookup(terrainCells);
  const startTerrain = terrainAt(tLookup, ship.pos);
  const onShoal = startTerrain === "Shoal";
  const shipClass = ship.design.hull.ship_class;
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
      if (tLookup.size > 0) {
        let blocked = false;
        for (let i = 1; i < sim.path.length; i++) {
          const stepK = terrainAt(tLookup, sim.path[i]);
          if (stepK === "HighIsland" || stepK === "LowIsland") {
            blocked = true;
            break;
          }
          if (stepK === "Shoal" && isShoalRestrictedClass(shipClass)) {
            blocked = true;
            break;
          }
        }
        if (blocked && !(onShoal && tele === "Slow" && sim.path.length >= 2 && terrainAt(tLookup, sim.path[1]) === "DeepWater")) {
          continue;
        }
      }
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

export function isMountSubmerged(kind: TorpedoMountKind): boolean {
  return kind === "SubmergedPort" || kind === "SubmergedStarboard";
}

export function canMountFireDir12(
  kind: TorpedoMountKind,
  shipFacing: number,
  dir12: number,
): boolean {
  const side = broadsideSideForDir12(shipFacing, dir12, isMountSubmerged(kind));
  if (!side) return false;
  if (kind === "Centerline") return true;
  if (kind === "Port" || kind === "SubmergedPort") return side === "Port";
  return side === "Starboard";
}

export function getShipTorpedoMounts(ship: ShipState): TorpedoMountState[] {
  if (ship.torpedo_mounts && ship.torpedo_mounts.length > 0) {
    return ship.torpedo_mounts;
  }
  const spec = ship.design.hull.torpedo_mounts;
  if (spec && spec.length > 0) {
    return spec.map((m, idx) => ({
      id: idx,
      kind: m.kind,
      tubes: m.tubes,
      loaded: ship.torpedo_salvos_left > 0,
      reload_progress: 0,
      reload_used: false,
    }));
  }
  return [];
}

export function getEligibleMountsForDir12(
  mounts: ReadonlyArray<TorpedoMountState>,
  shipFacing: number,
  dir12: number,
  salvoMode: TorpedoSalvoMode = "FullBroadside",
  mountId?: number | null,
): TorpedoMountState[] {
  const ready = mounts.filter((m) => m.loaded && canMountFireDir12(m.kind, shipFacing, dir12));
  ready.sort((a, b) => (a.kind === "Centerline" ? 1 : 0) - (b.kind === "Centerline" ? 1 : 0));
  if (salvoMode === "SingleMount") {
    if (mountId !== undefined && mountId !== null) {
      const target = ready.find((m) => m.id === mountId);
      return target ? [target] : [];
    }
    return ready.length > 0 ? [ready[0]] : [];
  }
  return ready;
}

export type TorpedoMountGroupKey = "Centerline" | "Port" | "Starboard";

export interface TorpedoMountDisplayItem {
  mount: TorpedoMountState;
  groupIndex: number;
  globalIndex: number;
}

export interface TorpedoMountGroup {
  key: TorpedoMountGroupKey;
  items: TorpedoMountDisplayItem[];
}

export function getTorpedoMountGroupKey(kind: TorpedoMountState["kind"]): TorpedoMountGroupKey {
  if (kind === "Centerline") return "Centerline";
  if (kind === "Port" || kind === "SubmergedPort") return "Port";
  return "Starboard";
}

export function groupTorpedoMounts(mounts: ReadonlyArray<TorpedoMountState>): TorpedoMountGroup[] {
  const buckets: Record<TorpedoMountGroupKey, TorpedoMountDisplayItem[]> = {
    Centerline: [],
    Port: [],
    Starboard: [],
  };
  mounts.forEach((mount, idx) => {
    const key = getTorpedoMountGroupKey(mount.kind);
    buckets[key].push({
      mount,
      groupIndex: buckets[key].length + 1,
      globalIndex: idx + 1,
    });
  });
  const order: TorpedoMountGroupKey[] = ["Centerline", "Port", "Starboard"];
  return order
    .filter((k) => buckets[k].length > 0)
    .map((key) => ({ key, items: buckets[key] }));
}

export interface PredictedTrack {
  shipId: number;
  label: string;
  isFriendly: boolean;
  startPos: Hex;
  steps: Hex[];
}

export function computePredictedTracks(
  friendlyShips: ReadonlyArray<ShipState>,
  enemyShips: ReadonlyArray<ShipState | SpottedEnemyView>,
  excludeShipId: number | null,
  mapWidth: number,
  mapHeight: number,
  plannedMovePaths?: ReadonlyMap<number, Hex[]>,
  stepsAhead = 8,
): { enemyTracks: PredictedTrack[]; friendlyTracks: PredictedTrack[] } {
  const enemyTracks: PredictedTrack[] = [];
  const friendlyTracks: PredictedTrack[] = [];

  for (const s of friendlyShips) {
    if (!s.alive || s.disengaged || s.id === excludeShipId) continue;
    const planned = plannedMovePaths?.get(s.id);
    const steps: Hex[] = [];
    if (planned && planned.length > 1) {
      for (let i = 1; i < planned.length && steps.length < stepsAhead; i++) {
        steps.push({ q: planned[i].q, r: planned[i].r });
      }
      const last = steps[steps.length - 1] ?? s.pos;
      let cur = { q: last.q, r: last.r };
      while (steps.length < stepsAhead && s.speed_hex > 0) {
        const next = stepHex(cur, s.facing);
        if (!inMapBounds(next, mapWidth, mapHeight)) break;
        cur = next;
        steps.push({ q: cur.q, r: cur.r });
      }
    } else if (s.speed_hex > 0) {
      let cur = { q: s.pos.q, r: s.pos.r };
      const maxSteps = Math.min(stepsAhead, Math.max(2, s.speed_hex * 2));
      for (let i = 0; i < maxSteps; i++) {
        const next = stepHex(cur, s.facing);
        if (!inMapBounds(next, mapWidth, mapHeight)) break;
        cur = next;
        steps.push({ q: cur.q, r: cur.r });
      }
    }
    friendlyTracks.push({
      shipId: s.id,
      label: s.design.name,
      isFriendly: true,
      startPos: { q: s.pos.q, r: s.pos.r },
      steps,
    });
  }

  for (const e of enemyShips) {
    const isFull = isFullShipState(e);
    if (isFull && (!e.alive || e.disengaged)) continue;
    const speed = isFull ? e.speed_hex : e.approx_speed_hex;
    const steps: Hex[] = [];
    if (speed > 0) {
      let cur = { q: e.pos.q, r: e.pos.r };
      const maxSteps = Math.min(stepsAhead, Math.max(2, speed * 2));
      for (let i = 0; i < maxSteps; i++) {
        const next = stepHex(cur, e.facing);
        if (!inMapBounds(next, mapWidth, mapHeight)) break;
        cur = next;
        steps.push({ q: cur.q, r: cur.r });
      }
    }
    enemyTracks.push({
      shipId: e.id,
      label: isFull ? e.design.name : `${e.ship_class}#${e.id}`,
      isFriendly: false,
      startPos: { q: e.pos.q, r: e.pos.r },
      steps,
    });
  }

  return { enemyTracks, friendlyTracks };
}

export interface TorpedoPreviewLane {
  dir12: number;
  unarmedHex: Hex | null;
  armedHexes: Hex[];
}

export interface TorpedoHazard {
  hex: Hex;
  shipId: number;
  label: string;
  isFriendly: boolean;
}

export interface TorpedoPreview {
  origin: Hex;
  dir: number; // Dir12 (0..11)
  mode: TorpedoSpreadMode;
  speedSetting: TorpedoSpeedSetting;
  salvoMode: TorpedoSalvoMode;
  side: "Port" | "Starboard" | null;
  arc: FiringArcKind;
  valid: boolean;
  speedHex: number;
  rangeHex: number;
  tubeCount: number;
  mountCount: number;
  lanes: TorpedoPreviewLane[];
  centerRay: Hex[];
  flankHexes: Hex[];
  unarmedHexes: Hex[];
  armedHexes: Hex[];
  enemyIntercepts: TorpedoHazard[];
  friendlyHazards: TorpedoHazard[];
  pulse?: number;
}

// Exact match to 12-direction broadside mount rules, arming distance, and speed/range settings in som-core.
export function computeTorpedoPreview(
  originPos: Hex,
  originFacing: number,
  aimDir12: number,
  mode: TorpedoSpreadMode,
  torpedoDef: TorpedoDef,
  tubes: number,
  mapWidth: number,
  mapHeight: number,
  pulse?: number,
  options?: {
    speedSetting?: TorpedoSpeedSetting;
    salvoMode?: TorpedoSalvoMode;
    mountId?: number | null;
    mounts?: ReadonlyArray<TorpedoMountState>;
    enemyTracks?: ReadonlyArray<PredictedTrack>;
    friendlyTracks?: ReadonlyArray<PredictedTrack>;
    terrainCells?: ReadonlyArray<[Hex, TerrainKind]>;
  },
): TorpedoPreview {
  const tLookup = buildTerrainLookup(options?.terrainCells);
  const dir = normalizeDir12(aimDir12);
  const speedSetting = options?.speedSetting ?? "Standard";
  const salvoMode = options?.salvoMode ?? "FullBroadside";
  const deckSide = broadsideSideForDir12(originFacing, dir, false);
  const arc: FiringArcKind =
    deckSide === "Starboard"
      ? "Starboard"
      : deckSide === "Port"
        ? "Port"
        : relativeArc(originFacing, Math.floor(dir / 2));

  const mounts = options?.mounts ?? [];
  const eligible =
    mounts.length > 0
      ? getEligibleMountsForDir12(mounts, originFacing, dir, salvoMode, options?.mountId)
      : [];
  const valid = mounts.length > 0 ? eligible.length > 0 : deckSide !== null;
  const tubeCount =
    mounts.length > 0 ? eligible.reduce((sum, m) => sum + m.tubes, 0) : Math.max(0, tubes);
  const mountCount = mounts.length > 0 ? eligible.length : valid ? 1 : 0;

  const { speed: speedHex, range: rawRange } = applyTorpedoSpeedSetting(
    torpedoDef.speed_hex_per_turn,
    torpedoDef.range_hex,
    speedSetting,
  );
  const rangeHex = Math.max(1, rawRange);

  const plan = spreadDir12Plan(dir, mode, Math.max(1, tubeCount || 1));
  const laneDirs: number[] = [];
  const seenDir = new Set<number>();
  for (const p of plan) {
    if (!seenDir.has(p.dir)) {
      seenDir.add(p.dir);
      laneDirs.push(p.dir);
    }
  }

  const lanes: TorpedoPreviewLane[] = [];
  const centerRay: Hex[] = [];
  const flankHexes: Hex[] = [];
  const unarmedHexes: Hex[] = [];
  const armedHexes: Hex[] = [];
  const seenFlank = new Set<string>();
  const seenUnarmed = new Set<string>();
  const seenArmed = new Set<string>();
  const armedSet = new Set<string>();

  for (const ld of laneDirs) {
    let cur: Hex = { q: originPos.q, r: originPos.r };
    let parity = 0;
    let unarmedHex: Hex | null = null;
    const laneArmed: Hex[] = [];
    for (let i = 1; i <= rangeHex; i++) {
      const next = stepHexDir12(cur, ld, parity);
      parity ^= 1;
      if (!inMapBounds(next, mapWidth, mapHeight)) break;
      if (tLookup.size > 0 && terrainAt(tLookup, next) !== "DeepWater") break;
      cur = next;
      const cell = { q: cur.q, r: cur.r };
      const key = `${cell.q},${cell.r}`;
      if (ld === dir) {
        centerRay.push(cell);
      } else if (!seenFlank.has(key)) {
        seenFlank.add(key);
        flankHexes.push(cell);
      }
      if (i === 1) {
        unarmedHex = cell;
        if (!seenUnarmed.has(key)) {
          seenUnarmed.add(key);
          unarmedHexes.push(cell);
        }
      } else {
        laneArmed.push(cell);
        armedSet.add(key);
        if (!seenArmed.has(key)) {
          seenArmed.add(key);
          armedHexes.push(cell);
        }
      }
    }
    lanes.push({ dir12: ld, unarmedHex, armedHexes: laneArmed });
  }

  // Check overlap between armed torpedo lanes and predicted enemy/friendly ship tracks.
  const enemyIntercepts: TorpedoHazard[] = [];
  const friendlyHazards: TorpedoHazard[] = [];
  const checkTracks = (tracks: ReadonlyArray<PredictedTrack> | undefined, out: TorpedoHazard[]) => {
    if (!tracks) return;
    for (const tr of tracks) {
      const allPts = [tr.startPos, ...tr.steps];
      const hit = allPts.find((p) => armedSet.has(`${p.q},${p.r}`));
      if (hit) {
        out.push({
          hex: { q: hit.q, r: hit.r },
          shipId: tr.shipId,
          label: tr.label,
          isFriendly: tr.isFriendly,
        });
      }
    }
  };
  checkTracks(options?.enemyTracks, enemyIntercepts);
  checkTracks(options?.friendlyTracks, friendlyHazards);

  return {
    origin: { q: originPos.q, r: originPos.r },
    dir,
    mode,
    speedSetting,
    salvoMode,
    side: deckSide,
    arc,
    valid,
    speedHex,
    rangeHex,
    tubeCount,
    mountCount,
    lanes,
    centerRay,
    flankHexes,
    unarmedHexes,
    armedHexes,
    enemyIntercepts,
    friendlyHazards,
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
  const def = catalog.torpedoes.find((t) => t.id === tid) ?? null;
  if (!def) return null;
  if (ship.design.has_heavy_torpedo_upgrade) {
    return {
      ...def,
      range_hex: def.range_hex + 1,
      damage_structure: def.damage_structure * 1.15,
      damage_buoyancy: def.damage_buoyancy * 1.15,
    };
  }
  return def;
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
  disabledReason?: "cp" | "turn" | "telegraph_used" | "no_smoke" | "no_torpedo" | "illumination";
}

export function computeEmergencyOptions(
  ship: ShipState,
  currentCp: number,
  plannedOtherCp: number,
  catalog: CatalogData,
  weather?: WeatherKind,
  timeOfDay?: TimeOfDay,
): {
  canPort: EmergencyMenuOption;
  canStarboard: EmergencyMenuOption;
  canAccel: EmergencyMenuOption;
  canDecel: EmergencyMenuOption;
  canShiftFire: EmergencyMenuOption;
  canTorpedo: EmergencyMenuOption;
  canExtinguishSearchlight: EmergencyMenuOption;
  canSweepSearchlight: EmergencyMenuOption;
} {
  const availCp = Math.max(0, currentCp - plannedOtherCp);
  const turnOk = canEmergencyTurnNow(ship);
  const teleUsed = Boolean(ship.emergency_telegraph_used_turn);
  const up = getNextTelegraphUp(ship.telegraph);
  const down = getNextTelegraphDown(ship.telegraph);
  const torpDef = findShipTorpedoDef(ship, catalog);
  const shutdown =
    ship.is_merchant ||
    (ship.collision_stun_pulses ?? 0) > 0 ||
    ship.fire_stacks >= 4 ||
    ship.dc_boost_this_turn;
  const hasTorp = ship.torpedo_salvos_left > 0 && torpDef !== null && !shutdown;
  const hasSearchlight = !ship.is_merchant && ship.design.hull.ship_class !== "CV";
  const superstructureDamaged = (ship.zone_hp?.[2] ?? 100) <= 25;
  const illumAllowed =
    weather != null &&
    weather !== "DenseFog" &&
    ((timeOfDay != null && timeOfDay !== "Day") || weather === "Night");

  const makeTurn = (dir: TurnCmd, id: string): EmergencyMenuOption => {
    const cost = 1;
    if (!turnOk || shutdown) return { id, action: { Turn: dir }, cpCost: cost, enabled: false, disabledReason: "turn" };
    if (availCp < cost) return { id, action: { Turn: dir }, cpCost: cost, enabled: false, disabledReason: "cp" };
    return { id, action: { Turn: dir }, cpCost: cost, enabled: true };
  };

  const makeTele = (tgt: Telegraph | null, id: string): EmergencyMenuOption => {
    const cost = 1;
    if (!tgt || teleUsed || shutdown) {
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
    canShiftFire:
      shutdown
        ? { id: "shift_fire", action: null, cpCost: 1, enabled: false, disabledReason: "turn" }
        : availCp < 1
          ? { id: "shift_fire", action: null, cpCost: 1, enabled: false, disabledReason: "cp" }
          : { id: "shift_fire", action: null, cpCost: 1, enabled: true },
    canTorpedo: !hasTorp
      ? { id: "torpedo", action: null, cpCost: 2, enabled: false, disabledReason: "no_torpedo" }
      : availCp < 2
        ? { id: "torpedo", action: null, cpCost: 2, enabled: false, disabledReason: "cp" }
        : { id: "torpedo", action: null, cpCost: 2, enabled: true },
    canExtinguishSearchlight:
      !ship.searchlight_on || shutdown
        ? {
            id: "extinguish_light",
            action: "ExtinguishSearchlight",
            cpCost: 0,
            enabled: false,
            disabledReason: "illumination",
          }
        : { id: "extinguish_light", action: "ExtinguishSearchlight", cpCost: 0, enabled: true },
    canSweepSearchlight:
      !hasSearchlight || superstructureDamaged || shutdown || !illumAllowed
        ? { id: "sweep_light", action: null, cpCost: 1, enabled: false, disabledReason: "illumination" }
        : availCp < 1
          ? { id: "sweep_light", action: null, cpCost: 1, enabled: false, disabledReason: "cp" }
          : { id: "sweep_light", action: null, cpCost: 1, enabled: true },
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

  if (action === "ExtinguishSearchlight" || "SweepSearchlight" in action) {
    return null;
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
      undefined,
      {
        speedSetting: action.EmergencyTorpedo.speed_setting ?? "Standard",
        salvoMode: "SingleMount",
        mounts: getShipTorpedoMounts(ship),
      },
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

export type GunneryArmorZone = "belt" | "deck" | "immune" | "overpen" | "he";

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
  expectedShell: ShellType;
  armorZone: GunneryArmorZone;
  readyTurrets: number;
  totalOperationalTurrets: number;
  traversingTurrets: number;
  inSecondaryRange: boolean;
  secondaryRangeHex: number;
  secondarySide: "Port" | "Starboard" | null;
  secondaryBarrelsReady: number;
  terrainBlocked?: boolean;
  indirectFire?: boolean;
  squallPenalty?: number;
}

const DEFAULT_CLASS_ARMOR: Record<ShipClass, { belt: number; deck: number }> = {
  BB: { belt: 330, deck: 100 },
  BC: { belt: 230, deck: 65 },
  CA: { belt: 105, deck: 35 },
  CL: { belt: 76, deck: 25 },
  DD: { belt: 12, deck: 10 },
  CV: { belt: 20, deck: 18 },
  Merchant: { belt: 10, deck: 10 },
};

export function computeBallistics(
  gun: GunDef,
  rangeHex: number,
): { strikingVelMps: number; angleOfFallDeg: number; beltPenMm: number; deckPenMm: number } {
  const maxR = Math.max(1, gun.max_range_hex);
  const ratio = Math.max(0, Math.min(1.25, rangeHex / maxR));
  const strikingVelMps = gun.muzzle_vel_mps * Math.exp(-gun.drag_coeff * rangeHex);
  const angleOfFallDeg = Math.max(2, Math.min(45, 2 + 34 * Math.pow(ratio, 1.85)));
  const theta = (angleOfFallDeg * Math.PI) / 180;
  const totalPenMm =
    (0.215 *
      (gun.krupp_factor / 2200) *
      Math.pow(gun.shell_mass_kg, 0.714) *
      Math.pow(strikingVelMps, 1.428)) /
    Math.pow(gun.caliber_mm, 1.071);
  return {
    strikingVelMps,
    angleOfFallDeg,
    beltPenMm: totalPenMm * Math.pow(Math.cos(theta), 1.4),
    deckPenMm: totalPenMm * Math.pow(Math.sin(theta), 1.35) * 1.15,
  };
}

export function evaluateArmorZone(
  gun: GunDef,
  rangeHex: number,
  beltMm: number,
  deckMm: number,
  aspectCos: number,
): "belt" | "deck" | "immune" {
  const b = computeBallistics(gun, rangeHex);
  const effBelt = beltMm / Math.max(0.45, Math.min(1, aspectCos));
  const beltHits = b.angleOfFallDeg <= 26 && b.beltPenMm >= effBelt;
  const deckHits = b.angleOfFallDeg >= 12 && b.deckPenMm >= deckMm;
  if (b.angleOfFallDeg >= 20 && deckHits) return "deck";
  if (beltHits) return "belt";
  if (deckHits) return "deck";
  return "immune";
}

export function secondaryEffectiveRange(caliberMm: number, gunMaxRange: number): number {
  const cap = caliberMm >= 140 ? 6 : caliberMm >= 120 ? 5 : 4;
  return Math.min(cap, gunMaxRange);
}

export function canTurretFireArc(mount: TurretMount, arc: FiringArcKind): boolean {
  switch (mount) {
    case "Fore":
      return arc === "Bow" || arc === "Port" || arc === "Starboard";
    case "Aft":
      return arc === "Aft" || arc === "Port" || arc === "Starboard";
    case "Midship":
      return arc === "Port" || arc === "Starboard";
    case "PortWing":
      return arc === "Port";
    case "StarboardWing":
      return arc === "Starboard";
  }
}

export function getShipMainTurrets(ship: ShipState): MainTurretState[] {
  if (ship.main_turrets && ship.main_turrets.length > 0) {
    return ship.main_turrets;
  }
  const spec = ship.design.hull.main_turrets;
  if (spec && spec.length > 0) {
    return spec.map((m, idx) => ({
      id: idx,
      label: m.label,
      mount: m.mount,
      barrels: m.barrels,
      trained_side: "Center",
      traverse_pulses_left: 0,
      status: "Operational",
    }));
  }
  const out: MainTurretState[] = [];
  const bpt = ship.design.hull.barrels_per_turret;
  if (bpt <= 0) return out;
  for (let i = 0; i < ship.design.hull.fore_turrets; i++) {
    out.push({
      id: out.length,
      label: `F${i + 1}`,
      mount: "Fore",
      barrels: bpt,
      trained_side: "Center",
      traverse_pulses_left: 0,
      status: i < ship.fore_turrets_ok ? "Operational" : "Destroyed",
    });
  }
  for (let i = 0; i < ship.design.hull.aft_turrets; i++) {
    out.push({
      id: out.length,
      label: `A${i + 1}`,
      mount: "Aft",
      barrels: bpt,
      trained_side: "Center",
      traverse_pulses_left: 0,
      status: i < ship.aft_turrets_ok ? "Operational" : "Destroyed",
    });
  }
  return out;
}

export function getShipSecondaryState(ship: ShipState): SecondaryBatteryState {
  if (ship.secondary_battery) return ship.secondary_battery;
  const total = Math.max(0, Math.min(255, ship.design.hull.secondary_barrels));
  const port = Math.floor((total + 1) / 2);
  const stbd = Math.floor(total / 2);
  return {
    port: { total_barrels: port, operational: port, jammed: 0, destroyed: 0, jam_repair_turns: 0 },
    starboard: { total_barrels: stbd, operational: stbd, jammed: 0, destroyed: 0, jam_repair_turns: 0 },
  };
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
  return hasLight ? (airSpotted ? 0 : 0.2) : 0;
}

export function isArtillerySpottingFor(
  flight: AirFlight,
  targetId: number,
  attackerId: number,
): boolean {
  if (!flight.active || typeof flight.mission !== "object" || !("ArtillerySpotting" in flight.mission)) {
    return false;
  }
  const spec = flight.mission.ArtillerySpotting;
  if (spec.target_ship_id !== targetId) {
    return false;
  }
  const beneficiaryId = spec.spot_for_ship_id ?? flight.home_ship_id;
  return beneficiaryId === attackerId;
}

export function estimateGunneryHit(
  attacker: ShipState,
  gun: GunDef,
  target: SpottedEnemyView | ShipState,
  weather: WeatherKind,
  smokeCells: ReadonlyArray<[Hex, CoverDensity]>,
  friendlyFlights: ReadonlyArray<AirFlight>,
  secondaryGun?: GunDef | null,
  catalog?: CatalogData | null,
  terrainCells?: ReadonlyArray<[Hex, TerrainKind]>,
  squallCells?: ReadonlyArray<Hex>,
  timeOfDay?: TimeOfDay,
  targetIlluminated?: boolean,
  order?: ShipOrder | null,
  queuedConcFire = false,
): GunneryHitEstimate {
  const rangeHex = hexDistance(attacker.pos, target.pos);
  const maxRangeHex = gun.max_range_hex;
  const bearing = hexBearingTo(attacker.pos, target.pos);
  const arc = relativeArc(attacker.facing, bearing);

  const turrets = getShipMainTurrets(attacker);
  const bearingTurrets = turrets.filter((t) => canTurretFireArc(t.mount, arc));
  const opTurrets = bearingTurrets.filter((t) => (t.status ?? "Operational") === "Operational");
  const readyTurretsList = opTurrets.filter((t) => (t.traverse_pulses_left ?? 0) === 0);
  const traversingTurrets = opTurrets.length - readyTurretsList.length;
  const activeBarrels =
    turrets.length > 0
      ? readyTurretsList.reduce((sum, t) => sum + t.barrels, 0)
      : (arc === "Bow"
          ? attacker.fore_turrets_ok
          : arc === "Aft"
            ? attacker.aft_turrets_ok
            : attacker.fore_turrets_ok + attacker.aft_turrets_ok) *
        attacker.design.hull.barrels_per_turret;

  const targetClass = isFullShipState(target) ? target.design.hull.ship_class : target.ship_class;
  const spottedHullDef =
    !isFullShipState(target) && target.hull_id && catalog
      ? catalog.hulls.find((h) => h.id === target.hull_id)
      : undefined;
  const armor = isFullShipState(target)
    ? { belt: target.design.belt_armor_mm, deck: target.design.deck_armor_mm }
    : spottedHullDef
      ? { belt: spottedHullDef.belt_armor_mm, deck: spottedHullDef.deck_armor_mm }
      : DEFAULT_CLASS_ARMOR[targetClass];
  const relIncoming = (hexBearingTo(target.pos, attacker.pos) + 6 - normalizeFacing(target.facing)) % 6;
  const aspectCos = relIncoming === 0 || relIncoming === 3 ? 0.65 : 0.94;
  const physZone = evaluateArmorZone(gun, Math.max(1, rangeHex), armor.belt, armor.deck, aspectCos);
  const isThin = targetClass === "DD" || targetClass === "Merchant" || targetClass === "CV" || armor.belt <= 25;

  let expectedShell: ShellType = "HE";
  if (attacker.shell_pref === "PreferAP") {
    expectedShell = "AP";
  } else if (attacker.shell_pref === "PreferHE") {
    expectedShell = "HE";
  } else {
    expectedShell = isThin ? "HE" : physZone === "immune" ? "HE" : "AP";
  }
  const armorZone: GunneryArmorZone =
    expectedShell === "HE"
      ? "he"
      : isThin && gun.caliber_mm >= 150
        ? "overpen"
        : physZone;

  const lineTerrain = gunneryLineTerrain(attacker.pos, target.pos, terrainCells);
  const isIndirectEligible = attacker.design.hull.ship_class !== "DD";
  const terrainBlocked =
    lineTerrain === "blocked_high" || (lineTerrain === "indirect_low" && !isIndirectEligible);
  const indirectFire = lineTerrain === "indirect_low" && isIndirectEligible;

  const secRangeHex =
    secondaryGun && attacker.design.hull.secondary_barrels > 0
      ? secondaryEffectiveRange(secondaryGun.caliber_mm, secondaryGun.max_range_hex)
      : 0;
  const secSide = broadsideSideForDir12(attacker.facing, bearing * 2, false);
  const secState = getShipSecondaryState(attacker);
  const secondaryBarrelsReady =
    secSide === "Port"
      ? secState.port.operational
      : secSide === "Starboard"
        ? secState.starboard.operational
        : 0;
  const inSecondaryRange =
    lineTerrain === "clear" &&
    secRangeHex > 0 &&
    rangeHex > 0 &&
    rangeHex <= secRangeHex &&
    secSide !== null;

  const straddleBonus =
    attacker.straddle_target === target.id || attacker.straddle_target == null
      ? attacker.straddle_bonus
      : 0;
  const airReconAllowed =
    weather !== "DenseFog" && weather !== "Night" && timeOfDay !== "Night";
  const airSpotted =
    airReconAllowed &&
    friendlyFlights.some(
      (f) => isArtillerySpottingFor(f, target.id, attacker.id) && hexDistance(f.pos, target.pos) <= 4,
    );
  const crossingT = isCrossingT(attacker.pos, attacker.facing, target.pos, target.facing);
  const smokePenalty = smokeGunneryPenalty(attacker.pos, target.pos, smokeCells, airSpotted);

  if (terrainBlocked || rangeHex <= 0 || rangeHex > maxRangeHex) {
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
      expectedShell,
      armorZone,
      readyTurrets: readyTurretsList.length,
      totalOperationalTurrets: opTurrets.length,
      traversingTurrets,
      inSecondaryRange: false,
      secondaryRangeHex: secRangeHex,
      secondarySide: secSide,
      secondaryBarrelsReady,
      terrainBlocked,
      indirectFire: false,
      squallPenalty: 0,
    };
  }

  const base = baseRangeAccuracy(gun, rangeHex);
  const effWeather: WeatherKind = weather === "Night" ? "Clear" : weather;
  const effTime: TimeOfDay =
    targetIlluminated && effWeather !== "DenseFog"
      ? "Day"
      : weather === "Night"
        ? "Night"
        : timeOfDay ?? "Day";
  let weatherMod = weatherGunMod(effWeather, attacker.design.hull.ship_class);
  const radarActive = Boolean(attacker.design.has_radar_fc) && attacker.fc_damage_turns === 0;
  let timeMod = 0;
  if (effTime === "Twilight") {
    timeMod = -0.08;
  } else if (effTime === "Night") {
    const nightTotal = Math.max(-0.35, Math.min(-0.20, weatherMod - 0.15));
    timeMod = nightTotal - weatherMod;
  }
  const combinedMod = weatherMod + timeMod;
  if (
    radarActive &&
    combinedMod < 0 &&
    (effTime !== "Day" || effWeather === "LightMist" || effWeather === "DenseFog" || effWeather === "Rain")
  ) {
    weatherMod *= 0.4;
    timeMod *= 0.4;
  }

  let squallPenalty = 0;
  if (squallCells && squallCells.length > 0) {
    const sqSet = new Set<string>(squallCells.map((h) => `${h.q},${h.r}`));
    const hitsSquall =
      sqSet.has(`${attacker.pos.q},${attacker.pos.r}`) ||
      sqSet.has(`${target.pos.q},${target.pos.r}`) ||
      hexLineTo(attacker.pos, target.pos).some((h) => sqSet.has(`${h.q},${h.r}`));
    if (hitsSquall) {
      squallPenalty = radarActive ? 0.06 : 0.15;
    }
  }

  const indirectMod = indirectFire ? -0.15 : 0;
  const turnMod = attacker.turning_cooldown_pulses > 0 ? -0.1 : 0;
  const effTel = order?.telegraph
    ? stepTelegraph(attacker.telegraph, order.telegraph, planningMaxDelta(attacker))
    : attacker.telegraph;
  const flankMod = effTel === "Flank" ? -0.05 : 0;
  const fcDmgMod =
    (attacker.fc_damage_turns > 0 ? -0.15 : 0) +
    (attacker.fire_zones?.[1] ? -0.05 : 0);
  const fcEqMod =
    attacker.fc_damage_turns === 0 && attacker.design.has_enhanced_fc
      ? 0.03
      : radarActive
        ? 0.02
        : 0;
  const crossTMod = crossingT ? 0.15 : 0;
  const isConc = Boolean(attacker.concentrated_fire_this_turn || queuedConcFire);
  const concMod = isConc ? 0.15 : 0;
  const hitCap = isConc ? 0.75 : 0.65;
  const airSpotBonus = airSpotted ? 0.08 : 0;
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
    timeMod +
    indirectMod +
    turnMod +
    flankMod +
    fcDmgMod +
    fcEqMod +
    crossTMod +
    concMod +
    speedMod -
    squallPenalty -
    Math.max(0, smokePenalty);

  return {
    rangeHex,
    maxRangeHex,
    inRange: true,
    hitChance: Math.max(0.01, Math.min(hitCap, raw)),
    activeBarrels,
    crossingT,
    smokePenalty,
    straddleBonus,
    airSpotted,
    expectedShell,
    armorZone,
    readyTurrets: readyTurretsList.length,
    totalOperationalTurrets: opTurrets.length,
    traversingTurrets,
    inSecondaryRange,
    secondaryRangeHex: secRangeHex,
    secondarySide: secSide,
    secondaryBarrelsReady,
    terrainBlocked: false,
    indirectFire,
    squallPenalty,
  };
}

// ---------------------------------------------------------------------------
// High-Visibility Torpedoes & Looping Intercept Prediction Animation
// ---------------------------------------------------------------------------

export interface CanvasTorpedo {
  id: number;
  salvoId: number;
  ownerSide: number;
  isMine: boolean;
  pos: Hex;
  dir: number; // Dir12 (0..11)
  stepParity: number;
  mode: TorpedoSpreadMode;
  speedSetting: TorpedoSpeedSetting;
  speedHexPerTurn: number;
  armed: boolean;
  isAerial?: boolean;
  isOxygen?: boolean;
  distanceTraveled: number;
  isWall: boolean;
  count: number;
  rangeRemaining: number | null;
  trail: Hex[];
}

export function torpedoFootprint(pos: Hex, _dir: number, _mode: TorpedoSpreadMode, _count: number): Hex[] {
  return [{ q: pos.q, r: pos.r }];
}

export function normalizeGodTorpedoes(
  torpedoes: ReadonlyArray<TorpedoSpread>,
  mySide: number,
): CanvasTorpedo[] {
  return torpedoes
    .filter((t) => t.active)
    .map((t) => ({
      id: t.id,
      salvoId: t.salvo_id ?? t.id,
      ownerSide: t.owner_side,
      isMine: t.owner_side === mySide,
      pos: { q: t.pos.q, r: t.pos.r },
      dir: normalizeDir12(t.dir),
      stepParity: t.step_parity ?? 0,
      mode: t.mode,
      speedSetting: t.speed_setting ?? "Standard",
      speedHexPerTurn: t.speed_hex_per_turn,
      armed: Boolean(t.armed ?? (t.is_aerial || (t.distance_traveled ?? 0) >= 2)),
      isAerial: Boolean(t.is_aerial),
      isOxygen: Boolean(t.is_oxygen),
      distanceTraveled: t.distance_traveled ?? 0,
      isWall: t.is_wall ?? false,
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
      salvoId: t.salvo_id ?? t.id,
      ownerSide: t.owner_side,
      isMine: true,
      pos: { q: t.pos.q, r: t.pos.r },
      dir: normalizeDir12(t.dir),
      stepParity: t.step_parity ?? 0,
      mode: t.mode,
      speedSetting: t.speed_setting ?? "Standard",
      speedHexPerTurn: t.speed_hex_per_turn,
      armed: Boolean(t.armed ?? (t.is_aerial || (t.distance_traveled ?? 0) >= 2)),
      isAerial: Boolean(t.is_aerial),
      isOxygen: Boolean(t.is_oxygen),
      distanceTraveled: t.distance_traveled ?? 0,
      isWall: t.is_wall ?? false,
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
      salvoId: t.salvo_id ?? t.id,
      ownerSide: 1 - mySide,
      isMine: false,
      pos: { q: t.pos.q, r: t.pos.r },
      dir: normalizeDir12(t.dir),
      stepParity: t.step_parity ?? 0,
      mode: t.mode,
      speedSetting: t.speed_setting ?? "Standard",
      speedHexPerTurn: t.speed_hex_per_turn,
      armed: Boolean(t.armed ?? true),
      isAerial: Boolean(t.is_aerial),
      isOxygen: Boolean(t.is_oxygen),
      distanceTraveled: t.armed === false ? 1 : 2,
      isWall: false,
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
      salvoId: id,
      ownerSide: 1 - mySide,
      isMine: false,
      pos: { q: pos.q, r: pos.r },
      dir: normalizeDir12(dir),
      stepParity: 0,
      mode: "Narrow",
      speedSetting: "Standard",
      speedHexPerTurn: 4,
      armed: true,
      isAerial: false,
      isOxygen: false,
      distanceTraveled: 2,
      isWall: false,
      count: 1,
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
  hullId?: string;
  label: string;
}

export interface PredictedTorpUnit {
  id: number;
  pos: Hex;
  dir: number;
  armed: boolean;
  active: boolean;
}

export interface TorpedoPredictionFrame {
  pulse: number;
  pulsesAhead: number;
  torpPos: Hex;
  torpedoes: PredictedTorpUnit[];
  footprint: Hex[];
  shipPositions: PredictedShipFrame[];
}

export interface TorpedoPredictionAnim {
  torpedoId: number;
  salvoId: number;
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
    friendlyFire: boolean;
  } | null;
}

export function simulateTorpedoInterceptAnimation(
  torpedoOrSalvo: CanvasTorpedo | ReadonlyArray<CanvasTorpedo>,
  currentPulse: number,
  friendlyShips: ReadonlyArray<ShipState>,
  enemyShips: ReadonlyArray<ShipState | SpottedEnemyView>,
  mapWidth: number,
  mapHeight: number,
  maxPulses = 12,
  mySide = 0,
  terrainCells?: ReadonlyArray<[Hex, TerrainKind]>,
): TorpedoPredictionAnim {
  const salvoUnits = Array.isArray(torpedoOrSalvo) ? torpedoOrSalvo : [torpedoOrSalvo];
  const lead = salvoUnits[0];
  const tLookup = buildTerrainLookup(terrainCells);
  interface SimShip {
    id: number;
    side: number;
    pos: Hex;
    facing: number;
    speedHex: number;
    pendingTurn: [TurnCmd, number] | null;
    rudderJamTurns: number;
    rudderJamDir: TurnCmd;
    collisionStunPulses: number;
    fireStacks: number;
    shipClass: ShipClass;
    hullId?: string;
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
      collisionStunPulses: s.collision_stun_pulses ?? 0,
      fireStacks: s.fire_stacks,
      shipClass: s.design.hull.ship_class,
      hullId: s.design.hull.id,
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
        collisionStunPulses: e.collision_stun_pulses ?? 0,
        fireStacks: e.fire_stacks,
        shipClass: e.design.hull.ship_class,
        hullId: e.design.hull.id,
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
        collisionStunPulses: 0,
        fireStacks: 0,
        shipClass: e.ship_class,
        hullId: undefined,
        faction: mySide === 0 ? "red" : "blue",
        label: `${e.ship_class}#${e.id}`,
      });
    }
  }

  const simTorps = salvoUnits.map((t) => ({
    id: t.id,
    ownerSide: t.ownerSide,
    pos: { q: t.pos.q, r: t.pos.r },
    dir: normalizeDir12(t.dir),
    parity: t.stepParity ?? 0,
    remRange: t.rangeRemaining,
    dist: t.distanceTraveled ?? (t.armed ? 2 : 1),
    isAerial: Boolean(t.isAerial),
    armed: Boolean(t.armed || t.isAerial),
    active: true,
    moveSet: new Set(movementPulses(t.speedHexPerTurn)),
    testedShips: new Set<number>(),
  }));

  const snapshot = (pulse: number, pulsesAhead: number): TorpedoPredictionFrame => {
    const aliveUnits = simTorps.filter((u) => u.active);
    const primary = aliveUnits[0] ?? simTorps[0];
    return {
      pulse,
      pulsesAhead,
      torpPos: { q: primary.pos.q, r: primary.pos.r },
      torpedoes: simTorps.map((u) => ({
        id: u.id,
        pos: { q: u.pos.q, r: u.pos.r },
        dir: u.dir,
        armed: u.armed,
        active: u.active,
      })),
      footprint: aliveUnits.map((u) => ({ q: u.pos.q, r: u.pos.r })),
      shipPositions: ships.map((s) => ({
        id: s.id,
        pos: { q: s.pos.q, r: s.pos.r },
        facing: s.facing,
        shipClass: s.shipClass,
        hullId: s.hullId,
        faction: s.faction,
        label: s.label,
      })),
    };
  };

  const findImpact = (frameIndex: number, step: number): TorpedoPredictionAnim["impact"] => {
    for (const u of simTorps) {
      if (!u.active || !u.armed) continue;
      const hitShip = ships.find(
        (s) => s.pos.q === u.pos.q && s.pos.r === u.pos.r && !u.testedShips.has(s.id),
      );
      if (hitShip) {
        u.testedShips.add(hitShip.id);
        return {
          frameIndex,
          hex: { q: hitShip.pos.q, r: hitShip.pos.r },
          targetShipId: hitShip.id,
          targetLabel: hitShip.label,
          pulsesAhead: step,
          friendlyFire: hitShip.side === u.ownerSide,
        };
      }
    }
    return null;
  };

  const frames: TorpedoPredictionFrame[] = [snapshot(currentPulse, 0)];
  let impact: TorpedoPredictionAnim["impact"] = null;
  let pulse = Math.max(0, Math.min(6, Math.trunc(currentPulse)));

  for (let step = 1; step <= maxPulses; step++) {
    pulse = (pulse % 6) + 1;
    // Per-pulse tested_ships reset matches engine rule.
    for (const u of simTorps) {
      u.testedShips.clear();
    }

    // 1. Ships continue current orders (respecting collision stun, border braking, and shoal halts).
    for (const s of ships) {
      if (s.collisionStunPulses > 0) {
        s.collisionStunPulses -= 1;
      }
      if (s.collisionStunPulses > 0) {
        continue;
      }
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
        if (
          !inMapBounds(next, mapWidth, mapHeight) ||
          isTerrainBlockedForShip(s.shipClass, terrainAt(tLookup, next))
        ) {
          s.speedHex = 0;
        } else {
          s.pos = next;
        }
      }
    }

    // 2. Step 2b collision check (matches engine): catch head-on ship/torpedo swaps before torpedoes move.
    const midImpact = findImpact(frames.length, step);
    if (midImpact) {
      frames.push(snapshot(pulse, step));
      impact = midImpact;
      break;
    }

    // 3. All torpedoes in the salvo advance on their pulse schedule.
    for (const u of simTorps) {
      if (!u.active || !u.moveSet.has(pulse)) continue;
      if (u.remRange !== null && u.remRange <= 0) {
        u.active = false;
        continue;
      }
      const nextTorp = stepHexDir12(u.pos, u.dir, u.parity);
      u.parity ^= 1;
      u.dist += 1;
      u.armed = u.isAerial || u.dist >= 2;
      if (u.remRange !== null) u.remRange -= 1;
      if (
        !inMapBounds(nextTorp, mapWidth, mapHeight) ||
        terrainAt(tLookup, nextTorp) !== "DeepWater"
      ) {
        u.active = false;
        continue;
      }
      u.pos = nextTorp;
    }

    const frame = snapshot(pulse, step);
    frames.push(frame);

    // 4. Step 4 collision check after torpedo movement.
    impact = findImpact(frames.length - 1, step);
    if (impact || simTorps.every((u) => !u.active)) {
      break;
    }
  }

  return {
    torpedoId: lead.id,
    salvoId: lead.salvoId,
    isMine: lead.isMine,
    dir: lead.dir,
    mode: lead.mode,
    count: salvoUnits.length,
    frames,
    impact,
  };
}

export const COORD_CHAIN_MAX_DIST = 4;

export function areShipsChainConnected(
  ships: ReadonlyArray<{ pos: Hex }>,
  maxLinkDist = COORD_CHAIN_MAX_DIST,
): boolean {
  if (ships.length < 2) return false;
  const visited = new Array<boolean>(ships.length).fill(false);
  const stack: number[] = [0];
  visited[0] = true;
  let count = 1;
  while (stack.length > 0) {
    const u = stack.pop()!;
    for (let v = 0; v < ships.length; v++) {
      if (!visited[v] && hexDistance(ships[u].pos, ships[v].pos) <= maxLinkDist) {
        visited[v] = true;
        count++;
        stack.push(v);
      }
    }
  }
  return count === ships.length;
}

export function getChainReachableShipIds(
  selectedShips: ReadonlyArray<ShipState>,
  candidates: ReadonlyArray<ShipState>,
  maxLinkDist = COORD_CHAIN_MAX_DIST,
): Set<number> {
  if (selectedShips.length === 0) {
    return new Set(candidates.map((s) => s.id));
  }
  const out = new Set<number>();
  for (const c of candidates) {
    if (selectedShips.some((s) => s.id === c.id)) continue;
    if (selectedShips.some((s) => hexDistance(s.pos, c.pos) <= maxLinkDist)) {
      out.add(c.id);
    }
  }
  return out;
}

export interface CoordTorpedoWallShipPreview {
  shipId: number;
  originPos: Hex;
  facing: number;
  dir12: number;
  aimHex: Hex;
  inArc: boolean;
  preview: TorpedoPreview | null;
}

export function computeCoordTorpedoWallPreview(opts: {
  ships: ReadonlyArray<ShipState>;
  shipOrders: Record<number, ShipOrder | undefined>;
  catalog: CatalogData;
  launchPulse: number;
  speedSetting: TorpedoSpeedSetting;
  targetShip?: SpottedEnemyView | null;
  targetHex?: Hex | null;
  mapWidth: number;
  mapHeight: number;
}): CoordTorpedoWallShipPreview[] {
  const {
    ships,
    shipOrders,
    catalog,
    launchPulse,
    speedSetting,
    targetShip,
    targetHex,
    mapWidth,
    mapHeight,
  } = opts;
  const out: CoordTorpedoWallShipPreview[] = [];
  ships.forEach((ship, slot) => {
    const pose = getPredictedLaunchPose(
      ship,
      shipOrders[ship.id],
      launchPulse,
      mapWidth,
      mapHeight,
    );
    const torpDef = findShipTorpedoDef(ship, catalog);
    let aimHex: Hex | null = null;
    if (targetShip) {
      // Project target ship forward to launchPulse using its approximate speed.
      let tPos = { q: targetShip.pos.q, r: targetShip.pos.r };
      const tMoves = new Set(movementPulses(targetShip.approx_speed_hex));
      for (let p = 1; p <= launchPulse; p++) {
        if (targetShip.approx_speed_hex > 0 && tMoves.has(p)) {
          const next = stepHex(tPos, targetShip.facing);
          if (inMapBounds(next, mapWidth, mapHeight)) tPos = next;
        }
      }
      const dist = hexDistance(pose.pos, tPos);
      const baseRange =
        (torpDef?.range_hex ?? 10) + (ship.design.has_heavy_torpedo_upgrade ? 1 : 0);
      const torpSpd = torpDef
        ? applyTorpedoSpeedSetting(torpDef.speed_hex_per_turn, baseRange, speedSetting).speed
        : 4.5;
      const travelTurns = Math.min(2.0, Math.max(0, dist / Math.max(1, torpSpd)));
      const leadSteps = Math.round(targetShip.approx_speed_hex * travelTurns);
      const stagger =
        slot === 0
          ? leadSteps
          : slot === 1
            ? Math.max(0, leadSteps - 1)
            : slot === 2
              ? leadSteps + 1
              : Math.max(0, leadSteps - 2);
      let h = { q: tPos.q, r: tPos.r };
      for (let i = 0; i < stagger; i++) {
        const next = stepHex(h, targetShip.facing);
        if (inMapBounds(next, mapWidth, mapHeight)) h = next;
      }
      aimHex = h;
    } else if (targetHex) {
      const axis = hexBearingToDir12(pose.pos, targetHex);
      const latDir =
        slot === 1
          ? rotateDir12(axis, 9)
          : slot === 2
            ? rotateDir12(axis, 3)
            : slot === 3
              ? rotateDir12(axis, 9)
              : axis;
      const steps = slot === 0 ? 0 : slot <= 2 ? 1 : 2;
      let h = { q: targetHex.q, r: targetHex.r };
      for (let i = 0; i < steps; i++) {
        const next = stepHex(h, Math.floor(latDir / 2));
        if (inMapBounds(next, mapWidth, mapHeight)) h = next;
      }
      aimHex = h;
    }
    if (!aimHex) return;
    const dir12 = hexBearingToDir12(pose.pos, aimHex);
    const mounts = getShipTorpedoMounts(ship);
    const loadedMounts = mounts.filter((m) => m.loaded);
    const inArc =
      loadedMounts.length > 0 &&
      loadedMounts.some((m) => canMountFireDir12(m.kind, pose.facing, dir12));
    const tubes = loadedMounts.reduce((sum, m) => sum + m.tubes, 0) || ship.design.hull.torpedo_tubes;
    const preview =
      inArc && torpDef
        ? computeTorpedoPreview(
            pose.pos,
            pose.facing,
            dir12,
            "Wide",
            torpDef,
            tubes,
            mapWidth,
            mapHeight,
            launchPulse,
            { speedSetting, salvoMode: "FullBroadside", mounts },
          )
        : null;
    out.push({
      shipId: ship.id,
      originPos: pose.pos,
      facing: pose.facing,
      dir12,
      aimHex,
      inArc,
      preview,
    });
  });
  return out;
}

export function getShipCatapults(ship: ShipState): number {
  const cap = ship.design.catapults ?? ship.design.hull.catapults;
  if (typeof cap === "number" && cap >= 0) {
    return cap;
  }
  return ship.design.floatplanes > 0 ? 1 : 0;
}

export interface CarrierFlightDeckStatus {
  deckIntact: boolean;
  speedOk: boolean;
  courseStraight: boolean;
  fireAndSmokeOk: boolean;
  weatherReconCapOk: boolean;
  weatherTorpedoOk: boolean;
  launchPulse: number | null;
  hasLaunchWindow: boolean;
  canLaunchReconCap: boolean;
  canLaunchTorpedo: boolean;
  canLaunchAny: boolean;
}

/** Early carrier flight deck readiness check (supports deferred launch on the pulse after a turn completes). */
export function evaluateCarrierFlightDeck(
  ship: ShipState,
  order: ShipOrder | undefined,
  weather: WeatherKind,
  timeOfDay: TimeOfDay = "Day",
): CarrierFlightDeckStatus {
  const effTel = order?.telegraph
    ? stepTelegraph(ship.telegraph, order.telegraph, planningMaxDelta(ship))
    : ship.telegraph;
  const effMax =
    ship.design.max_speed_hex != null
      ? effectiveMaxSpeed(ship)
      : Math.max(2, ship.speed_hex ?? 2);
  const effSpeed = telegraphSpeedHex(effTel, effMax);
  const deckIntact = ship.flight_deck_damaged_turns === 0;
  const speedOk = effTel === "Half" || effTel === "Full";

  const willTurn = Boolean(order?.turn && order.turn !== "None");
  const turnAccepted = willTurn && canTurnNow(ship, effTel, effSpeed);
  let launchPulse: number | null = 1;
  if ((ship.collision_stun_pulses ?? 0) > 0 || (ship.rudder_jam_turns ?? 0) > 0) {
    launchPulse = null;
  } else if (ship.pending_turn) {
    const rem = Math.max(1, ship.pending_turn[1]);
    launchPulse = rem + 1 <= 6 ? rem + 1 : null;
  } else if (turnAccepted) {
    const lag = ship.design.hull.rudder_lag_pulses ?? 0;
    launchPulse = lag === 0 ? 1 : lag + 1 <= 6 ? lag + 1 : null;
  }
  const hasLaunchWindow = launchPulse !== null;
  const courseStraight = hasLaunchWindow;

  const fireAndSmokeOk =
    ship.fire_stacks < 2 &&
    !ship.fire_zones?.[1] &&
    !ship.fire_zones?.[2] &&
    !ship.smoke_active &&
    !order?.emit_smoke;
  const tod = timeOfDay ?? "Day";
  const weatherReconCapOk =
    tod !== "Night" && (weather === "Clear" || weather === "LightMist" || weather === "Rain");
  const weatherTorpedoOk =
    tod === "Day" && (weather === "Clear" || weather === "LightMist");
  const deckBaseOk = deckIntact && speedOk && hasLaunchWindow && fireAndSmokeOk;
  const canLaunchReconCap = deckBaseOk && weatherReconCapOk;
  const canLaunchTorpedo = deckBaseOk && weatherTorpedoOk;
  return {
    deckIntact,
    speedOk,
    courseStraight,
    fireAndSmokeOk,
    weatherReconCapOk,
    weatherTorpedoOk,
    launchPulse,
    hasLaunchWindow,
    canLaunchReconCap,
    canLaunchTorpedo,
    canLaunchAny: canLaunchReconCap || canLaunchTorpedo,
  };
}

export interface AirPreviewPath {
  path: Hex[];
  finalHex: Hex;
  entersInnerAa: boolean;
  entersOuterAa: boolean;
}

function facingDiffDeg(a: number, b: number): number {
  const d = Math.abs(normalizeFacing(a) - normalizeFacing(b));
  return Math.min(d, 6 - d) * 60;
}

/** Preview flight path using the same 3-hex spotted-enemy avoidance rule as som-core. */
export function computeAirPreviewPath(
  origin: Hex,
  dest: Hex,
  spottedEnemyPositions: ReadonlyArray<Hex>,
  mapWidth: number,
  mapHeight: number,
  mode: "avoid" | "spot3" | "strike",
): AirPreviewPath {
  const minEnemyDist = (h: Hex): number => {
    let best = 99;
    for (const ep of spottedEnemyPositions) {
      const d = hexDistance(h, ep);
      if (d < best) best = d;
    }
    return best;
  };

  if (mode === "strike") {
    const line = hexLineTo(origin, dest);
    const path: Hex[] = [origin, ...line];
    let entersInnerAa = false;
    let entersOuterAa = false;
    for (const h of path) {
      const md = minEnemyDist(h);
      if (md <= 2) entersInnerAa = true;
      else if (md <= 4) entersOuterAa = true;
    }
    return {
      path,
      finalHex: path[path.length - 1] ?? origin,
      entersInnerAa,
      entersOuterAa,
    };
  }

  const holdAtSpot3 = mode === "spot3";
  let cur = origin;
  let prev: Hex | null = null;
  const path: Hex[] = [origin];
  let entersInnerAa = false;
  let entersOuterAa = false;

  const markAa = (h: Hex) => {
    const md = minEnemyDist(h);
    if (md <= 2) entersInnerAa = true;
    else if (md <= 4) entersOuterAa = true;
  };
  markAa(cur);

  for (let step = 0; step < 24; step += 1) {
    const curMin = minEnemyDist(cur);
    if (cur.q === dest.q && cur.r === dest.r && curMin >= 3) break;
    if (holdAtSpot3 && hexDistance(cur, dest) === 3 && curMin >= 3) break;

    const curDistDest = hexDistance(cur, dest);
    const desiredDir = hexBearingTo(cur, dest);
    const neighbors: Hex[] = [];
    for (let f = 0; f < 6; f += 1) {
      const n = stepHex(cur, f);
      if (inMapBounds(n, mapWidth, mapHeight)) {
        neighbors.push(n);
      }
    }
    if (neighbors.length === 0) break;

    let chosen: Hex | null = null;
    if (curMin < 3) {
      neighbors.sort((a, b) => {
        const da = minEnemyDist(a);
        const db = minEnemyDist(b);
        if (db !== da) return db - da;
        return hexDistance(a, dest) - hexDistance(b, dest);
      });
      const best = neighbors[0];
      if (
        best &&
        (minEnemyDist(best) > curMin ||
          (minEnemyDist(best) === curMin && hexDistance(best, dest) < curDistDest))
      ) {
        chosen = best;
      }
    } else {
      const safe = neighbors.filter((n) => minEnemyDist(n) >= 3);
      if (safe.length === 0) break;
      const closer = safe.filter((n) => hexDistance(n, dest) < curDistDest);
      if (closer.length > 0) {
        closer.sort(
          (a, b) =>
            facingDiffDeg(hexBearingTo(cur, a), desiredDir) -
            facingDiffDeg(hexBearingTo(cur, b), desiredDir),
        );
        chosen = closer[0];
      } else {
        const side = safe.filter(
          (n) =>
            hexDistance(n, dest) === curDistDest &&
            (!prev || n.q !== prev.q || n.r !== prev.r),
        );
        if (side.length > 0 && !(holdAtSpot3 && curDistDest <= 3)) {
          side.sort(
            (a, b) =>
              facingDiffDeg(hexBearingTo(cur, a), desiredDir) -
              facingDiffDeg(hexBearingTo(cur, b), desiredDir),
          );
          chosen = side[0];
        }
      }
    }

    if (!chosen) break;
    prev = cur;
    cur = chosen;
    path.push(cur);
    markAa(cur);
  }

  return {
    path,
    finalHex: cur,
    entersInnerAa,
    entersOuterAa,
  };
}

export type AviationBlockReason =
  | "night"
  | "twilight_torpedo"
  | "weather_dense_fog"
  | "weather_rough"
  | "weather_rain_torpedo"
  | "flight_deck_damaged"
  | "catapult_damaged"
  | "catapult_cap_reached"
  | "severe_fire"
  | "cv_fire_or_smoke"
  | "cv_speed"
  | "cv_turning"
  | "dc_locked"
  | "no_aircraft"
  | "no_spotted_enemy"
  | "not_planning";

export function evaluateFloatplaneBlockReasons(params: {
  ship: ShipState;
  weather: WeatherKind;
  timeOfDay?: TimeOfDay;
  canEdit: boolean;
  dcLocked: boolean;
  queuedCount: number;
  spottedEnemyCount: number;
  mission: "recon" | "spotting";
}): AviationBlockReason[] {
  const { ship, weather, timeOfDay = "Day", canEdit, dcLocked, queuedCount, spottedEnemyCount, mission } = params;
  const reasons: AviationBlockReason[] = [];
  if (!canEdit) reasons.push("not_planning");
  if (timeOfDay === "Night" || weather === "Night") {
    reasons.push("night");
  } else if (weather === "DenseFog") {
    reasons.push("weather_dense_fog");
  }
  const catapultCap = getShipCatapults(ship);
  const catapultDestroyed =
    ship.design.hull.ship_class !== "CV" && (ship.zone_hp?.[2] ?? 100) <= 25;
  if (
    ship.flight_deck_damaged_turns > 0 ||
    catapultCap === 0 ||
    catapultDestroyed ||
    (ship.collision_stun_pulses ?? 0) > 0
  ) {
    reasons.push("catapult_damaged");
  }
  if (ship.fire_stacks >= 4) reasons.push("severe_fire");
  if (dcLocked) reasons.push("dc_locked");
  if (Math.max(0, ship.floatplanes_left - queuedCount) <= 0) {
    reasons.push("no_aircraft");
  } else if (catapultCap > 0 && queuedCount >= catapultCap) {
    reasons.push("catapult_cap_reached");
  }
  if (mission === "spotting" && spottedEnemyCount === 0) {
    reasons.push("no_spotted_enemy");
  }
  return reasons;
}

export function evaluateCarrierMissionBlockReasons(params: {
  ship: ShipState;
  order: ShipOrder | undefined;
  weather: WeatherKind;
  timeOfDay?: TimeOfDay;
  canEdit: boolean;
  dcLocked: boolean;
  spottedEnemyCount: number;
  mission: "recon" | "spotting" | "cap" | "strike";
}): AviationBlockReason[] {
  const { ship, order, weather, timeOfDay = "Day", canEdit, dcLocked, spottedEnemyCount, mission } = params;
  const deck = evaluateCarrierFlightDeck(ship, order, weather, timeOfDay);
  const reasons: AviationBlockReason[] = [];
  if (!canEdit) reasons.push("not_planning");
  if (timeOfDay === "Night" || weather === "Night") {
    reasons.push("night");
  } else if (weather === "DenseFog") {
    reasons.push("weather_dense_fog");
  } else if (weather === "Rough") {
    reasons.push("weather_rough");
  } else if (mission === "strike" && timeOfDay === "Twilight") {
    reasons.push("twilight_torpedo");
  } else if (mission === "strike" && weather === "Rain") {
    reasons.push("weather_rain_torpedo");
  }
  if (!deck.deckIntact) reasons.push("flight_deck_damaged");
  if (!deck.speedOk) reasons.push("cv_speed");
  if (!deck.courseStraight) reasons.push("cv_turning");
  if (!deck.fireAndSmokeOk) reasons.push("cv_fire_or_smoke");
  if (dcLocked) reasons.push("dc_locked");
  const readyCount =
    mission === "cap"
      ? ship.fighter_flights_left
      : mission === "strike"
        ? ship.torpedo_flights_left
        : ship.recon_flights_left;
  if (readyCount <= 0) reasons.push("no_aircraft");
  if ((mission === "spotting" || mission === "strike") && spottedEnemyCount === 0) {
    reasons.push("no_spotted_enemy");
  }
  return reasons;
}

export function evaluateCountdownHalfAlert(
  remainingMs: number | null,
  totalMs: number | null,
  active: boolean,
): { show: boolean; ratio: number; urgent: boolean } {
  if (!active || remainingMs === null || totalMs === null || totalMs <= 0) {
    return { show: false, ratio: 1, urgent: false };
  }
  const ratio = Math.max(0, Math.min(1, remainingMs / totalMs));
  return {
    show: ratio <= 0.5,
    ratio,
    urgent: ratio <= 0.25 || remainingMs <= 5_000,
  };
}

export interface CombinedWeatherEffects {
  effectiveWeather: WeatherKind;
  effectiveTime: TimeOfDay;
  baseVisHex: number;
  gunAccMod: number;
  ddGunAccMod: number;
  torpedoSpotShipHex: number;
  torpedoSpotAirHex: number;
  oxygenTorpedoSpotShipHex: number;
  oxygenTorpedoSpotAirHex: number;
  airReconMult: number;
  allowCarrierLaunch: boolean;
  allowFloatplaneLaunch: boolean;
  allowTorpedoPlanes: boolean;
  torpedoRoughDeviation: boolean;
  smokeDurationDelta: number;
  fireDcMult: number;
  fireFlashBonusHex: number;
  fireBurningBonusHex: number;
}

/** Mirrors `crates/som-core/src/weather.rs` `weather_modifiers` + `combined_weather_modifiers`. */
export function computeCombinedWeatherEffects(
  weather: WeatherKind,
  timeOfDay: TimeOfDay = "Day",
): CombinedWeatherEffects {
  const effectiveWeather: WeatherKind = weather === "Night" ? "Clear" : weather;
  const effectiveTime: TimeOfDay = weather === "Night" ? "Night" : timeOfDay;

  let fx: CombinedWeatherEffects;
  switch (effectiveWeather) {
    case "LightMist":
      fx = {
        effectiveWeather,
        effectiveTime,
        baseVisHex: 14,
        gunAccMod: -0.1,
        ddGunAccMod: -0.1,
        torpedoSpotShipHex: 2,
        torpedoSpotAirHex: 3,
        oxygenTorpedoSpotShipHex: 1,
        oxygenTorpedoSpotAirHex: 1,
        airReconMult: 0.75,
        allowCarrierLaunch: true,
        allowFloatplaneLaunch: true,
        allowTorpedoPlanes: true,
        torpedoRoughDeviation: false,
        smokeDurationDelta: 0,
        fireDcMult: 1.0,
        fireFlashBonusHex: 4,
        fireBurningBonusHex: 3,
      };
      break;
    case "DenseFog":
      fx = {
        effectiveWeather,
        effectiveTime,
        baseVisHex: 6,
        gunAccMod: -0.25,
        ddGunAccMod: -0.25,
        torpedoSpotShipHex: 1,
        torpedoSpotAirHex: 0,
        oxygenTorpedoSpotShipHex: 0,
        oxygenTorpedoSpotAirHex: 0,
        airReconMult: 0.0,
        allowCarrierLaunch: false,
        allowFloatplaneLaunch: false,
        allowTorpedoPlanes: false,
        torpedoRoughDeviation: false,
        smokeDurationDelta: 0,
        fireDcMult: 1.0,
        fireFlashBonusHex: 4,
        fireBurningBonusHex: 3,
      };
      break;
    case "Rain":
      fx = {
        effectiveWeather,
        effectiveTime,
        baseVisHex: 11,
        gunAccMod: -0.15,
        ddGunAccMod: -0.15,
        torpedoSpotShipHex: 1,
        torpedoSpotAirHex: 2,
        oxygenTorpedoSpotShipHex: 0,
        oxygenTorpedoSpotAirHex: 1,
        airReconMult: 0.6,
        allowCarrierLaunch: true,
        allowFloatplaneLaunch: true,
        allowTorpedoPlanes: false,
        torpedoRoughDeviation: false,
        smokeDurationDelta: -1,
        fireDcMult: 1.25,
        fireFlashBonusHex: 4,
        fireBurningBonusHex: 3,
      };
      break;
    case "Rough":
      fx = {
        effectiveWeather,
        effectiveTime,
        baseVisHex: 16,
        gunAccMod: -0.15,
        ddGunAccMod: -0.25,
        torpedoSpotShipHex: 1,
        torpedoSpotAirHex: 3,
        oxygenTorpedoSpotShipHex: 0,
        oxygenTorpedoSpotAirHex: 1,
        airReconMult: 0.75,
        allowCarrierLaunch: false,
        allowFloatplaneLaunch: true,
        allowTorpedoPlanes: false,
        torpedoRoughDeviation: true,
        smokeDurationDelta: 0,
        fireDcMult: 1.0,
        fireFlashBonusHex: 4,
        fireBurningBonusHex: 3,
      };
      break;
    case "Clear":
    default:
      fx = {
        effectiveWeather: "Clear",
        effectiveTime,
        baseVisHex: 24,
        gunAccMod: 0,
        ddGunAccMod: 0,
        torpedoSpotShipHex: 2,
        torpedoSpotAirHex: 4,
        oxygenTorpedoSpotShipHex: 1,
        oxygenTorpedoSpotAirHex: 2,
        airReconMult: 1.0,
        allowCarrierLaunch: true,
        allowFloatplaneLaunch: true,
        allowTorpedoPlanes: true,
        torpedoRoughDeviation: false,
        smokeDurationDelta: 0,
        fireDcMult: 1.0,
        fireFlashBonusHex: 4,
        fireBurningBonusHex: 3,
      };
      break;
  }

  if (effectiveTime === "Twilight") {
    fx.baseVisHex = Math.max(4, Math.round(fx.baseVisHex * 0.65));
    fx.gunAccMod = +(fx.gunAccMod - 0.08).toFixed(2);
    fx.ddGunAccMod = +(fx.ddGunAccMod - 0.08).toFixed(2);
    fx.airReconMult = +(fx.airReconMult * 0.75).toFixed(3);
    fx.allowTorpedoPlanes = false;
    fx.torpedoSpotAirHex = Math.max(0, fx.torpedoSpotAirHex - 1);
    fx.fireFlashBonusHex = Math.max(fx.fireFlashBonusHex, 6);
    fx.fireBurningBonusHex = Math.max(fx.fireBurningBonusHex, 4);
  } else if (effectiveTime === "Night") {
    fx.baseVisHex = Math.max(4, Math.min(7, Math.round(fx.baseVisHex * 0.35)));
    fx.gunAccMod = Math.max(-0.35, Math.min(-0.2, +(fx.gunAccMod - 0.15).toFixed(2)));
    fx.ddGunAccMod = Math.max(-0.35, Math.min(-0.2, +(fx.ddGunAccMod - 0.15).toFixed(2)));
    fx.torpedoSpotShipHex = 1;
    fx.torpedoSpotAirHex = 0;
    fx.airReconMult = 0.0;
    fx.allowCarrierLaunch = false;
    fx.allowFloatplaneLaunch = false;
    fx.allowTorpedoPlanes = false;
    fx.fireFlashBonusHex = 8;
    fx.fireBurningBonusHex = 6;
  }
  fx.oxygenTorpedoSpotShipHex = Math.floor(fx.torpedoSpotShipHex / 2);
  fx.oxygenTorpedoSpotAirHex = Math.floor(fx.torpedoSpotAirHex / 2);
  return fx;
}

export interface TurnWeatherSnapshot {
  turn: number;
  weather: WeatherKind;
  timeOfDay: TimeOfDay;
  windDir: number;
  windStrength: number;
}

export interface TurnWeatherTransitionState {
  prev: TurnWeatherSnapshot | null;
  curr: TurnWeatherSnapshot;
  weatherChanged: boolean;
  timeChanged: boolean;
  windChanged: boolean;
  nonce: number;
}

export function buildTurnWeatherTransition(
  prev: TurnWeatherSnapshot | null,
  curr: TurnWeatherSnapshot,
  nonce: number,
): TurnWeatherTransitionState {
  if (!prev) {
    return {
      prev: null,
      curr,
      weatherChanged: false,
      timeChanged: false,
      windChanged: false,
      nonce,
    };
  }
  const prevNorm = computeCombinedWeatherEffects(prev.weather, prev.timeOfDay);
  const currNorm = computeCombinedWeatherEffects(curr.weather, curr.timeOfDay);
  return {
    prev,
    curr,
    weatherChanged: prevNorm.effectiveWeather !== currNorm.effectiveWeather,
    timeChanged: prevNorm.effectiveTime !== currNorm.effectiveTime,
    windChanged: prev.windDir !== curr.windDir || prev.windStrength !== curr.windStrength,
    nonce,
  };
}

export type IlluminationBlockReasonKey =
  | "day"
  | "denseFog"
  | "cvOrMerchant"
  | "noAmmo"
  | "superstructureDamaged"
  | "severeFire"
  | "dcBoost";

export interface IlluminationStatusEvaluation {
  illumOpsAllowed: boolean;
  hasSearchlight: boolean;
  starShellRange: number;
  starShellRadius: number;
  searchlightRange: number;
  starShellBlockReasons: IlluminationBlockReasonKey[];
  searchlightBlockReasons: IlluminationBlockReasonKey[];
}

export function evaluateIlluminationBlockReasons(
  ship: ShipState,
  weather: WeatherKind,
  timeOfDay: TimeOfDay | undefined,
  dcBoostPlanned = false,
): IlluminationStatusEvaluation {
  const effTime: TimeOfDay = weather === "Night" ? "Night" : (timeOfDay ?? "Day");
  const isDenseFog = weather === "DenseFog";
  const isDay = effTime === "Day";
  const illumOpsAllowed = !isDay && !isDenseFog;
  const isCvOrMerchant = ship.is_merchant || ship.design.hull.ship_class === "CV";
  const enhanced = Boolean(ship.design.has_enhanced_illum);
  const starShellRange = enhanced ? 14 : 12;
  const starShellRadius = enhanced ? 3 : 2;
  const searchlightRange = enhanced ? 9 : 7;
  const superDamaged = (ship.zone_hp?.[2] ?? 100) <= 25;
  const severeFire = ship.fire_stacks >= 4;
  const dcBoost = ship.dc_boost_this_turn || dcBoostPlanned;

  const starShellBlockReasons: IlluminationBlockReasonKey[] = [];
  if (isCvOrMerchant) starShellBlockReasons.push("cvOrMerchant");
  if (isDenseFog) starShellBlockReasons.push("denseFog");
  else if (isDay) starShellBlockReasons.push("day");
  if (!isCvOrMerchant && ship.star_shells_left <= 0) starShellBlockReasons.push("noAmmo");
  if (severeFire) starShellBlockReasons.push("severeFire");
  if (dcBoost) starShellBlockReasons.push("dcBoost");

  const searchlightBlockReasons: IlluminationBlockReasonKey[] = [];
  if (isCvOrMerchant) searchlightBlockReasons.push("cvOrMerchant");
  if (isDenseFog) searchlightBlockReasons.push("denseFog");
  else if (isDay) searchlightBlockReasons.push("day");
  if (!isCvOrMerchant && superDamaged) searchlightBlockReasons.push("superstructureDamaged");
  if (severeFire) searchlightBlockReasons.push("severeFire");
  if (dcBoost) searchlightBlockReasons.push("dcBoost");

  return {
    illumOpsAllowed,
    hasSearchlight: !isCvOrMerchant,
    starShellRange,
    starShellRadius,
    searchlightRange,
    starShellBlockReasons,
    searchlightBlockReasons,
  };
}

function hexPixelNorm(h: Hex): [number, number] {
  return [1.5 * h.q, Math.sqrt(3) * (h.r + h.q / 2)];
}

/**
 * Returns all hexes inside a 60° (±30.5°) compass searchlight cone from `origin`
 * along `dir12` up to `rangeHex`, clipped by LowIsland/HighIsland and Dense smoke.
 * Matches `som_core::spotting::in_searchlight_cone`.
 */
export function computeSearchlightConeHexes(
  origin: Hex,
  dir12: number,
  rangeHex: number,
  mapWidth: number,
  mapHeight: number,
  terrainMap: ReadonlyMap<string, TerrainKind> | null | undefined,
  smokeMap: ReadonlyMap<string, CoverDensity> | null | undefined,
): Hex[] {
  if (rangeHex <= 0) return [];
  const normDir = ((dir12 % 12) + 12) % 12;
  const beamDeg = normDir * 30;
  const [x1, y1] = hexPixelNorm(origin);
  const out: Hex[] = [];

  for (let dq = -rangeHex; dq <= rangeHex; dq++) {
    for (let dr = Math.max(-rangeHex, -dq - rangeHex); dr <= Math.min(rangeHex, -dq + rangeHex); dr++) {
      if (dq === 0 && dr === 0) continue;
      const target: Hex = { q: origin.q + dq, r: origin.r + dr };
      if (!inMapBounds(target, mapWidth, mapHeight)) continue;
      const dist = hexDistance(origin, target);
      if (dist <= 0 || dist > rangeHex) continue;

      const [x2, y2] = hexPixelNorm(target);
      let targetDeg = (Math.atan2(x2 - x1, -(y2 - y1)) * 180) / Math.PI;
      if (targetDeg < 0) targetDeg += 360;
      let diff = Math.abs(targetDeg - beamDeg) % 360;
      if (diff > 180) diff = 360 - diff;
      if (diff > 30.5) continue;

      const line = hexLineTo(origin, target);
      let blocked = false;
      for (let i = 0; i < line.length; i++) {
        const h = line[i];
        const key = `${h.q},${h.r}`;
        const t = terrainMap?.get(key);
        if (i < line.length - 1 && (t === "LowIsland" || t === "HighIsland")) {
          blocked = true;
          break;
        }
        if (smokeMap?.get(key) === "Dense") {
          blocked = true;
          break;
        }
      }
      if (!blocked) {
        out.push(target);
      }
    }
  }
  return out;
}




