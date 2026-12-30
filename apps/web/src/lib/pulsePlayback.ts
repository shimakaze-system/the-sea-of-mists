import type { EmergencyOrder, PhaseValue, PlayerView } from "@som/protocol";

export type PlaybackSpeed = 1 | 2;

export type PlaybackStep =
  | {
      kind: "pulse";
      turn: number;
      pulse: number;
      view: PlayerView;
      deadlineMs: number | null;
    }
  | {
      kind: "interrupt";
      turn: number;
      pulse: number;
      view: PlayerView;
      syncMask: boolean;
      deadlineMs: number | null;
      jitterMs: number;
    }
  | {
      kind: "planning";
      turn: number;
      view: PlayerView;
      deadlineMs: number | null;
    }
  | {
      kind: "finished";
      view: PlayerView;
      matchId: string | null;
      winner: number | null;
      reason: string;
      blueVp: number;
      redVp: number;
      eloDelta: number;
      isLocal?: boolean;
    };

export interface LocalPhaseInfo {
  phase: PhaseValue;
  turn: number;
  pulse: number | null;
  pending_sides: [boolean, boolean] | null;
}

export interface LocalStepEngineLike {
  phase_json(): string;
  step(): string;
  view_for(side: number): string;
  respond_bot_interrupt(side: number): string;
  submit_interrupt_orders(side: number, ordersJson: string): void;
}

const KINETIC_COMBAT_KINDS = new Set([
  "gun_salvo",
  "torpedo_hit",
  "ship_sunk",
  "magazine_detonation",
  "collision",
  "air_shot_down_by_aa",
  "fighter_shot_down_flight",
]);

export function enqueuePlaybackStep(
  queue: ReadonlyArray<PlaybackStep>,
  step: PlaybackStep,
): PlaybackStep[] {
  if (queue.length > 0) {
    const last = queue[queue.length - 1];
    if (
      last.kind === "interrupt" &&
      last.syncMask &&
      (step.kind === "pulse" || step.kind === "interrupt") &&
      last.turn === step.turn &&
      last.pulse === step.pulse
    ) {
      return [...queue.slice(0, -1), step];
    }
  }
  return [...queue, step];
}

export function computePulseDurationMs(
  prevEventCount: number,
  view: PlayerView,
  speed: PlaybackSpeed,
): number {
  const safePrev = Math.max(0, Math.min(prevEventCount, view.events.length));
  const newEvents = view.events.slice(safePrev);
  let base = 440;
  if (newEvents.length > 0) {
    const hasKinetic = newEvents.some(
      (ev) =>
        KINETIC_COMBAT_KINDS.has(ev.kind) ||
        (ev.payload != null && KINETIC_COMBAT_KINDS.has(ev.payload.type)),
    );
    base = hasKinetic ? 680 : 540;
  }
  return Math.round(base / speed);
}

export function skipPlaybackToInteractive(
  queue: ReadonlyArray<PlaybackStep>,
  currentEventCount: number,
): {
  target: PlaybackStep | null;
  remaining: PlaybackStep[];
  vfxBaselineEventCount: number;
} {
  if (queue.length === 0) {
    return { target: null, remaining: [], vfxBaselineEventCount: currentEventCount };
  }
  for (let i = 0; i < queue.length; i++) {
    const item = queue[i];
    if (item.kind === "planning" || item.kind === "finished") {
      return {
        target: item,
        remaining: queue.slice(i + 1),
        vfxBaselineEventCount: item.view.events.length,
      };
    }
    if (item.kind === "interrupt" && i === queue.length - 1) {
      const prevCount = i > 0 ? queue[i - 1].view.events.length : currentEventCount;
      return {
        target: item,
        remaining: [],
        vfxBaselineEventCount: prevCount,
      };
    }
    if (i === queue.length - 1) {
      return {
        target: item,
        remaining: [],
        vfxBaselineEventCount: item.view.events.length,
      };
    }
  }
  const fallback = queue[queue.length - 1];
  return {
    target: fallback,
    remaining: [],
    vfxBaselineEventCount: fallback.view.events.length,
  };
}

export function collectLocalEngineSteps(
  engine: LocalStepEngineLike,
  onBotInterruptCmd: (turn: number, pulse: number, orders: EmergencyOrder[]) => void,
  resumedInterrupt?: { turn: number; pulse: number },
): PlaybackStep[] {
  const steps: PlaybackStep[] = [];

  if (resumedInterrupt) {
    const cur = JSON.parse(engine.phase_json()) as LocalPhaseInfo;
    const stillSameInterrupt =
      typeof cur.phase === "object" &&
      "InterruptPause" in cur.phase &&
      cur.phase.InterruptPause.pulse === resumedInterrupt.pulse;
    if (!stillSameInterrupt) {
      steps.push({
        kind: "pulse",
        turn: resumedInterrupt.turn,
        pulse: resumedInterrupt.pulse,
        view: JSON.parse(engine.view_for(0)) as PlayerView,
        deadlineMs: null,
      });
    }
  }

  for (let safety = 0; safety < 24; safety++) {
    let info = JSON.parse(engine.phase_json()) as LocalPhaseInfo;
    const prevPhase = info.phase;
    const prevTurn = info.turn;
    if (
      info.phase === "EndOfTurn" ||
      (typeof info.phase === "object" && "Resolving" in info.phase)
    ) {
      info = JSON.parse(engine.step()) as LocalPhaseInfo;
    }

    if (typeof info.phase === "object" && "InterruptPause" in info.phase) {
      const triggerPulse = info.phase.InterruptPause.pulse;
      let cur = info;
      while (
        typeof cur.phase === "object" &&
        "InterruptPause" in cur.phase &&
        cur.phase.InterruptPause.pending_sides[1]
      ) {
        const ip = cur.phase.InterruptPause;
        const botResp = JSON.parse(engine.respond_bot_interrupt(1)) as EmergencyOrder[];
        engine.submit_interrupt_orders(1, JSON.stringify(botResp));
        onBotInterruptCmd(cur.turn, ip.pulse, botResp);
        cur = JSON.parse(engine.phase_json()) as LocalPhaseInfo;
      }

      if (
        typeof cur.phase === "object" &&
        "InterruptPause" in cur.phase &&
        cur.phase.InterruptPause.pending_sides[0]
      ) {
        steps.push({
          kind: "interrupt",
          turn: cur.turn,
          pulse: cur.phase.InterruptPause.pulse,
          view: JSON.parse(engine.view_for(0)) as PlayerView,
          syncMask: false,
          deadlineMs: null,
          jitterMs: 0,
        });
        break;
      }

      steps.push({
        kind: "pulse",
        turn: prevTurn,
        pulse: triggerPulse,
        view: JSON.parse(engine.view_for(0)) as PlayerView,
        deadlineMs: null,
      });
      info = cur;
    } else if (typeof prevPhase === "object" && "Resolving" in prevPhase) {
      steps.push({
        kind: "pulse",
        turn: prevTurn,
        pulse: prevPhase.Resolving.pulse,
        view: JSON.parse(engine.view_for(0)) as PlayerView,
        deadlineMs: null,
      });
    }

    if (typeof info.phase === "object" && "Resolving" in info.phase) {
      continue;
    }

    if (info.phase === "EndOfTurn") {
      continue;
    }

    if (info.phase === "Planning") {
      steps.push({
        kind: "planning",
        turn: info.turn,
        view: JSON.parse(engine.view_for(0)) as PlayerView,
        deadlineMs: null,
      });
      break;
    }

    if (typeof info.phase === "object" && "Finished" in info.phase) {
      const v = JSON.parse(engine.view_for(0)) as PlayerView;
      steps.push({
        kind: "finished",
        view: v,
        matchId: null,
        winner: info.phase.Finished.winner,
        reason: info.phase.Finished.reason,
        blueVp: v.vp,
        redVp: v.enemy_vp,
        eloDelta: 0,
        isLocal: true,
      });
      break;
    }
  }

  return steps;
}
