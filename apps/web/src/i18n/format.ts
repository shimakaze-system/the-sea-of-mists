import type {
  EmergencyAction,
  InterruptTrigger,
  PulseEvent,
  ShipState,
  SpottedEnemyView,
} from "@som/protocol";
import type { TranslationDict } from "./types";

export function formatRecord(dict: TranslationDict, wins: number, losses: number, draws: number): string {
  return `${wins}${dict.winAbbr} / ${losses}${dict.lossAbbr} / ${draws}${dict.drawAbbr}`;
}

export function interpolate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key) =>
    key in vars ? String(vars[key]) : match,
  );
}

function resolveShipLabel(
  dict: TranslationDict,
  id: number,
  friendlyShips?: ReadonlyArray<ShipState>,
  spottedEnemies?: ReadonlyArray<SpottedEnemyView>,
  knownName?: string,
): string {
  if (id <= 0) return dict.logEvents.unknown_contact;
  const friendly = friendlyShips?.find((s) => s.id === id);
  if (friendly) return friendly.design.name;
  const enemy = spottedEnemies?.find((e) => e.id === id);
  if (enemy) {
    const cls = dict.shipClasses[enemy.ship_class] ?? enemy.ship_class;
    return `${cls} #${enemy.id}`;
  }
  if (knownName && knownName.trim().length > 0 && knownName !== "Unknown Contact") {
    return knownName;
  }
  return interpolate(dict.logEvents.unknown_ship, { id });
}

export function formatInterruptTrigger(
  dict: TranslationDict,
  trigger: InterruptTrigger,
  friendlyShips: ReadonlyArray<ShipState>,
): string {
  const shipLabel = (id: number) => {
    const found = friendlyShips.find((s) => s.id === id);
    return found ? found.design.name : interpolate(dict.logEvents.unknown_ship, { id });
  };

  if ("NewEnemySpotted" in trigger) {
    const info = trigger.NewEnemySpotted;
    const cls = dict.shipClasses[info.class] ?? info.class;
    return `${dict.interruptTriggers.NewEnemySpotted}: ${cls} #${info.enemy_ship_id}`;
  }
  if ("TorpedoWakeSpotted" in trigger) {
    return `${dict.interruptTriggers.TorpedoWakeSpotted} #${trigger.TorpedoWakeSpotted.spread_id}`;
  }
  if ("AmbushedByUnseen" in trigger) {
    return `${dict.interruptTriggers.AmbushedByUnseen}: ${shipLabel(trigger.AmbushedByUnseen.victim_ship_id)}`;
  }
  if ("CriticalModuleHit" in trigger) {
    const info = trigger.CriticalModuleHit;
    const crit = dict.crits[info.crit] ?? info.crit;
    return `${dict.interruptTriggers.CriticalModuleHit}: ${shipLabel(info.ship_id)} · ${crit}`;
  }
  if ("FireDangerWarning" in trigger) {
    const info = trigger.FireDangerWarning;
    return `${dict.interruptTriggers.FireDangerWarning}: ${shipLabel(info.ship_id)} (${info.fire_stacks})`;
  }
  return dict.interruptTitle;
}

export function formatEmergencyActionLabel(dict: TranslationDict, action: EmergencyAction): string {
  if (action === "ExtinguishSearchlight") return dict.emergencyExtinguishLight;
  if ("SweepSearchlight" in action) {
    const bearing = dict.bearings12[String(action.SweepSearchlight.dir)] ?? String(action.SweepSearchlight.dir);
    return `${dict.emergencySweepLight} (${bearing})`;
  }
  if ("Turn" in action) {
    return action.Turn === "Left" ? dict.emergencyPort : dict.emergencyStarboard;
  }
  if ("ChangeTelegraph" in action) {
    return `${dict.telegraphLabel}: ${dict.telegraph[action.ChangeTelegraph] ?? action.ChangeTelegraph}`;
  }
  if ("ShiftFire" in action) {
    return action.ShiftFire == null
      ? dict.emergencyCeaseFire
      : `${dict.emergencyShiftFire} #${action.ShiftFire}`;
  }
  if ("EmergencyTorpedo" in action) {
    const bearing = dict.bearings12[String(action.EmergencyTorpedo.dir)] ?? String(action.EmergencyTorpedo.dir);
    const mode = dict.torpMode[action.EmergencyTorpedo.mode] ?? action.EmergencyTorpedo.mode;
    const speedKey = action.EmergencyTorpedo.speed_setting ?? "Standard";
    const speed = dict.torpSpeed[speedKey] ?? speedKey;
    return `${dict.emergencyTorpedo} (${bearing}·${mode}·${speed})`;
  }
  return dict.emergencyOrderLabel;
}

export type PulseEventTone = "danger" | "torpedo" | "order" | "info";

export function getPulseEventTone(ev: PulseEvent): PulseEventTone {
  const type = ev.payload?.type ?? ev.kind;
  switch (type) {
    case "collision":
    case "torpedo_hit":
    case "magazine_detonation":
    case "ship_sunk":
    case "air_shot_down_by_aa":
    case "air_damaged_by_aa":
    case "flight_lost":
    case "flight_launch_aborted":
    case "fighter_shot_down_flight":
    case "turret_damaged":
    case "secondary_damaged":
    case "critical_hit":
    case "grounding":
      return "danger";
    case "torpedo_launch":
    case "aerial_torpedo_drop":
    case "torpedo_dud":
    case "torpedo_wall_ship_canceled":
    case "star_shell":
    case "searchlight_toggled":
      return "torpedo";
    case "emergency_order":
    case "formation_detached":
    case "cp_changed":
    case "coordinated_action_executed":
    case "flight_launched":
    case "weather_shift":
      return "order";
    default:
      return "info";
  }
}

const CRIT_DETAIL_KEYS: Record<string, string> = {
  magazine_detonation: "MagazineDetonation",
  torpedo_mount_detonation: "TorpedoMountDetonation",
  turret_burnout: "TurretBurnout",
  rudder_jam: "RudderJam",
  boiler_rupture: "BoilerRupture",
  boiler_room_destroyed: "BoilerRoomDestroyed",
  propeller_shaft_hit: "PropellerShaftHit",
  bridge_fc_hit: "BridgeFcHit",
  waterline_breach: "WaterlineBreach",
  standard_citadel: "StandardCitadel",
};

export function formatPulseEvent(
  dict: TranslationDict,
  ev: PulseEvent,
  friendlyShips?: ReadonlyArray<ShipState>,
  spottedEnemies?: ReadonlyArray<SpottedEnemyView>,
): string {
  const p = ev.payload;
  if (!p) {
    if (ev.kind === "critical_hit" && ev.detail) {
      const critKey = CRIT_DETAIL_KEYS[ev.detail] ?? ev.detail;
      const critLabel = dict.crits[critKey] ?? ev.detail;
      const shipId = ev.target_id ?? ev.ship_id;
      const shipLabel =
        shipId != null
          ? resolveShipLabel(dict, shipId, friendlyShips, spottedEnemies)
          : interpolate(dict.logEvents.unknown_ship, { id: "?" });
      return interpolate(dict.criticalHitLog, { ship: shipLabel, crit: critLabel });
    }
    return ev.message;
  }

  switch (p.type) {
    case "star_shell":
      return interpolate(dict.logEvents.star_shell, {
        ship: resolveShipLabel(dict, p.ship_id, friendlyShips, spottedEnemies),
        radius: p.radius,
      });
    case "searchlight_toggled": {
      const ship = resolveShipLabel(dict, p.ship_id, friendlyShips, spottedEnemies);
      if (p.on) {
        const bearing =
          p.dir != null ? (dict.bearings12[String(p.dir)] ?? String(p.dir)) : "—";
        return interpolate(dict.logEvents.searchlight_toggled_on, { ship, bearing });
      }
      return interpolate(dict.logEvents.searchlight_toggled_off, { ship });
    }
    case "emergency_order":
      return interpolate(dict.logEvents.emergency_order, {
        side: p.side === 0 ? dict.blueSide : dict.redSide,
        ship: resolveShipLabel(dict, p.ship_id, friendlyShips, spottedEnemies),
        action: formatEmergencyActionLabel(dict, p.action),
        cp: p.cp_cost,
      });
    case "formation_detached":
      return interpolate(dict.logEvents.formation_detached, {
        ship: resolveShipLabel(dict, p.ship_id, friendlyShips, spottedEnemies),
      });
    case "convoy_escaped":
      return interpolate(dict.logEvents.convoy_escaped, {
        ship: resolveShipLabel(dict, p.ship_id, friendlyShips, spottedEnemies, p.ship_name),
        vp: p.vp,
      });
    case "breakthrough_escaped":
      return interpolate(dict.logEvents.breakthrough_escaped, {
        ship: resolveShipLabel(dict, p.ship_id, friendlyShips, spottedEnemies, p.ship_name),
      });
    case "disengaged":
      return interpolate(dict.logEvents.disengaged, {
        ship: resolveShipLabel(dict, p.ship_id, friendlyShips, spottedEnemies, p.ship_name),
      });
    case "collision":
      return interpolate(dict.logEvents.collision, {
        shipA: resolveShipLabel(dict, p.ship_a_id, friendlyShips, spottedEnemies),
        shipB: resolveShipLabel(dict, p.ship_b_id, friendlyShips, spottedEnemies),
      });
    case "torpedo_launch":
      return interpolate(dict.logEvents.torpedo_launch, {
        ship: resolveShipLabel(dict, p.ship_id, friendlyShips, spottedEnemies),
        spread: p.spread_id,
        count: p.count ?? 1,
      });
    case "aerial_torpedo_drop":
      return interpolate(dict.logEvents.aerial_torpedo_drop, {
        flight: p.flight_id,
        spread: p.spread_id,
        count: p.count ?? 1,
      });
    case "torpedo_hit":
      return interpolate(
        p.friendly_fire ? dict.logEvents.torpedo_hit_ff : dict.logEvents.torpedo_hit,
        {
          spread: p.spread_id,
          target: resolveShipLabel(dict, p.target_ship_id, friendlyShips, spottedEnemies),
          hits: p.hits,
        },
      );
    case "torpedo_dud":
      return interpolate(
        p.friendly_fire ? dict.logEvents.torpedo_dud_ff : dict.logEvents.torpedo_dud,
        {
          spread: p.spread_id,
          target: resolveShipLabel(dict, p.target_ship_id, friendlyShips, spottedEnemies),
        },
      );
    case "gun_salvo":
      return interpolate(dict.logEvents.gun_salvo, {
        attacker: resolveShipLabel(dict, p.attacker_id, friendlyShips, spottedEnemies),
        target: resolveShipLabel(dict, p.target_id, friendlyShips, spottedEnemies),
        hits: p.hits,
        shots: p.shots,
      });
    case "turret_damaged":
      return interpolate(
        p.destroyed ? dict.logEvents.turret_destroyed : dict.logEvents.turret_jammed,
        {
          ship: resolveShipLabel(dict, p.ship_id, friendlyShips, spottedEnemies),
          turret: p.turret_label,
        },
      );
    case "secondary_damaged":
      return interpolate(
        p.destroyed ? dict.logEvents.secondary_destroyed : dict.logEvents.secondary_jammed,
        {
          ship: resolveShipLabel(dict, p.ship_id, friendlyShips, spottedEnemies),
          side: p.side === "Port" ? dict.torpPortSlot : dict.torpStbdSlot,
        },
      );
    case "air_shot_down_by_aa":
      return interpolate(
        p.is_floatplane ? dict.logEvents.floatplane_shot_down_by_aa : dict.logEvents.air_shot_down_by_aa,
        {
          flight: p.flight_id,
          target: resolveShipLabel(dict, p.target_ship_id, friendlyShips, spottedEnemies),
        },
      );
    case "air_damaged_by_aa":
      return interpolate(
        p.is_floatplane ? dict.logEvents.floatplane_damaged_by_aa : dict.logEvents.air_damaged_by_aa,
        {
          flight: p.flight_id,
          target: resolveShipLabel(dict, p.target_ship_id, friendlyShips, spottedEnemies),
        },
      );
    case "air_repelled_by_aa":
      return interpolate(dict.logEvents.air_repelled_by_aa, {
        flight: p.flight_id,
        target: resolveShipLabel(dict, p.target_ship_id, friendlyShips, spottedEnemies),
      });
    case "flight_launched": {
      const missionLabel =
        p.mission_kind === "spotting"
          ? dict.airMissionNameSpotting
          : p.mission_kind === "cap"
            ? dict.airMissionNameCap
            : p.mission_kind === "strike"
              ? dict.airMissionNameStrike
              : dict.airMissionNameRecon;
      return interpolate(
        p.is_floatplane ? dict.logEvents.floatplane_launched : dict.logEvents.flight_launched,
        {
          ship: resolveShipLabel(dict, p.ship_id, friendlyShips, spottedEnemies),
          flight: p.flight_id,
          mission: missionLabel,
        },
      );
    }
    case "flight_recovered":
      return interpolate(
        p.is_floatplane ? dict.logEvents.floatplane_recovered : dict.logEvents.flight_recovered,
        {
          ship: resolveShipLabel(dict, p.ship_id, friendlyShips, spottedEnemies),
          flight: p.flight_id,
        },
      );
    case "flight_lost": {
      const tpl =
        p.reason === "heavy_fire"
          ? dict.logEvents.flight_lost_heavy_fire
          : p.reason === "weather"
            ? dict.logEvents.flight_lost_weather
            : p.reason === "out_of_fuel"
              ? dict.logEvents.flight_lost_out_of_fuel
              : dict.logEvents.flight_lost_no_home;
      return interpolate(tpl, {
        flight: p.flight_id,
        ship: p.ship_id != null ? resolveShipLabel(dict, p.ship_id, friendlyShips, spottedEnemies) : "",
      });
    }
    case "flight_launch_aborted": {
      const reasonLabel = dict.airBlockReasons[p.reason] ?? p.reason;
      return interpolate(dict.logEvents.flight_launch_aborted, {
        ship: resolveShipLabel(dict, p.ship_id, friendlyShips, spottedEnemies),
        reason: reasonLabel,
      });
    }
    case "fighter_shot_down_flight":
      return interpolate(dict.logEvents.fighter_shot_down_flight, {
        fighter: p.fighter_id,
        targetFlight: p.target_flight_id,
      });
    case "fighter_drove_off_flight":
      return interpolate(dict.logEvents.fighter_drove_off_flight, {
        fighter: p.fighter_id,
        targetFlight: p.target_flight_id,
      });
    case "magazine_detonation":
      return interpolate(
        p.from_fire ? dict.logEvents.magazine_detonation_fire : dict.logEvents.magazine_detonation,
        {
          ship: resolveShipLabel(dict, p.ship_id, friendlyShips, spottedEnemies, p.ship_name),
        },
      );
    case "ship_sunk": {
      const friendly = friendlyShips?.find((s) => s.id === p.ship_id);
      const enemy = spottedEnemies?.find((e) => e.id === p.ship_id);
      let shipLabel: string;
      if (p.ship_id <= 0) {
        shipLabel = dict.logEvents.unknown_contact;
      } else if (friendly) {
        shipLabel = friendly.design.name;
      } else if (enemy) {
        const cls = dict.shipClasses[enemy.ship_class] ?? enemy.ship_class;
        shipLabel = `${cls} #${enemy.id}`;
      } else if (p.ship_class) {
        const cls = dict.shipClasses[p.ship_class] ?? p.ship_class;
        shipLabel = `${cls} #${p.ship_id}`;
      } else {
        shipLabel = interpolate(dict.logEvents.unknown_ship, { id: p.ship_id });
      }
      const tmpl =
        p.cause === "gunfire"
          ? dict.logEvents.ship_sunk_gunfire
          : p.cause === "torpedo"
            ? dict.logEvents.ship_sunk_torpedo
            : p.cause === "collision"
              ? dict.logEvents.ship_sunk_collision
              : p.cause === "flooding"
                ? dict.logEvents.ship_sunk_flooding
                : p.cause === "fire"
                  ? dict.logEvents.ship_sunk_fire
                  : p.cause === "shockwave"
                    ? dict.logEvents.ship_sunk_shockwave
                    : dict.logEvents.ship_sunk;
      return interpolate(tmpl, { ship: shipLabel });
    }
    case "cp_changed": {
      const signed = p.delta >= 0 ? `+${p.delta}` : String(p.delta);
      const reason = dict.cpReasons[p.reason] ?? p.reason;
      return interpolate(dict.logEvents.cp_changed, {
        delta: signed,
        reason,
        cp: p.cp_after,
        cap: p.cp_cap,
      });
    }
    case "coordinated_action_executed": {
      const kind =
        p.action_kind === "emergency_dc_push"
          ? dict.coordDcPush
          : p.action_kind === "concentrated_fire"
            ? dict.coordConcFire
            : p.action_kind === "torpedo_wall"
              ? dict.coordTorpWall
              : p.action_kind;
      const ships = p.ship_ids
        .map((id) => resolveShipLabel(dict, id, friendlyShips, spottedEnemies))
        .join(" / ");
      return interpolate(dict.logEvents.coordinated_action_executed, { kind, ships });
    }
    case "torpedo_wall_ship_canceled": {
      return interpolate(dict.logEvents.torpedo_wall_ship_canceled, {
        ship: resolveShipLabel(dict, p.ship_id, friendlyShips, spottedEnemies),
      });
    }
    case "grounding": {
      return interpolate(dict.logEvents.grounding, {
        ship: resolveShipLabel(dict, p.ship_id, friendlyShips, spottedEnemies),
        terrain: dict.terrain[p.terrain] ?? p.terrain,
        damage: Math.round(p.damage),
      });
    }
    case "weather_shift": {
      return interpolate(dict.logEvents.weather_shift, {
        weather: dict.weather[p.weather] ?? p.weather,
        time: dict.timeOfDay[p.time_of_day] ?? p.time_of_day,
        wind: dict.bearings[String(p.wind_dir)] ?? String(p.wind_dir),
        strength: p.wind_strength,
      });
    }
    case "campaign_comms": {
      const speaker = dict.campaignSpeakers[p.speaker_key] ?? p.speaker_key;
      const text = dict.campaignDialogues[p.text_key] ?? p.text_key;
      return interpolate(dict.logEvents.campaign_comms, { speaker, text });
    }
    case "reinforcement_arrived": {
      const hull = dict.hulls[p.hull_id] ?? p.hull_id;
      const tmpl =
        p.side === 0
          ? dict.logEvents.reinforcement_arrived_friendly
          : dict.logEvents.reinforcement_arrived_enemy;
      return interpolate(tmpl, { ship: p.ship_name, hull });
    }
  }
}
