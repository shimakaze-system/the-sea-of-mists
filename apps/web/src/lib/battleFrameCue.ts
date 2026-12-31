export type BattlePhaseKind = "waiting" | "planning" | "resolving" | "interrupt" | "finished";

export type BattleFrameCue = "emergency" | "action" | "standby" | "resolving" | "finished";

export interface ResolveBattleFrameCueInput {
  phaseKind: BattlePhaseKind;
  submittedWait: boolean;
  syncMask: boolean;
  interruptPendingForMe: boolean;
}

export function resolveBattleFrameCue({
  phaseKind,
  submittedWait,
  syncMask,
  interruptPendingForMe,
}: ResolveBattleFrameCueInput): BattleFrameCue {
  if (phaseKind === "interrupt") {
    return !syncMask && interruptPendingForMe ? "emergency" : "standby";
  }
  if (phaseKind === "resolving") {
    return "resolving";
  }
  if (phaseKind === "planning") {
    return submittedWait ? "standby" : "action";
  }
  return "finished";
}

export function battleFrameContainerClass(cue: BattleFrameCue): string {
  if (cue === "emergency") return "eva-emergency-active";
  return `battle-cue-${cue}`;
}

export function shouldShowBattleCueOverlay(
  cue: BattleFrameCue,
): cue is "action" | "standby" | "resolving" {
  return cue === "action" || cue === "standby" || cue === "resolving";
}

export function phaseBadgeVariantForCue(
  cue: BattleFrameCue,
): "badge-crimson" | "badge-brass" | "badge-fog" | "badge-green" {
  switch (cue) {
    case "emergency":
      return "badge-crimson";
    case "standby":
      return "badge-fog";
    case "resolving":
      return "badge-green";
    case "action":
    case "finished":
      return "badge-brass";
  }
}
