import type { EmergencyAction, InterruptTrigger, ShipState } from "@som/protocol";
import type { TranslationDict } from "./types";

export function formatRecord(dict: TranslationDict, wins: number, losses: number, draws: number): string {
  return `${wins}${dict.winAbbr} / ${losses}${dict.lossAbbr} / ${draws}${dict.drawAbbr}`;
}

export function formatInterruptTrigger(
  dict: TranslationDict,
  trigger: InterruptTrigger,
  friendlyShips: ReadonlyArray<ShipState>,
): string {
  const shipLabel = (id: number) => {
    const found = friendlyShips.find((s) => s.id === id);
    return found ? found.design.name : `#${id}`;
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
  if (action === "PopSmoke") return dict.emergencyPopSmoke;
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
    const bearing = dict.bearings[String(action.EmergencyTorpedo.dir)] ?? String(action.EmergencyTorpedo.dir);
    const mode = dict.torpMode[action.EmergencyTorpedo.mode] ?? action.EmergencyTorpedo.mode;
    return `${dict.emergencyTorpedo} (${bearing}·${mode})`;
  }
  return dict.emergencyOrderLabel;
}
