import type { PlayerView, PulseEvent } from "@som/protocol";
import { describe, expect, it, vi } from "vitest";
import {
  collectLocalEngineSteps,
  computePulseDurationMs,
  enqueuePlaybackStep,
  skipPlaybackToInteractive,
  type LocalPhaseInfo,
  type LocalStepEngineLike,
  type PlaybackStep,
} from "./pulsePlayback";

function makeView(turn: number, events: PulseEvent[] = [], vp = 0, enemyVp = 0): PlayerView {
  return {
    side: 0,
    turn,
    turn_limit: 12,
    map_width: 30,
    map_height: 20,
    phase_label: "Resolving",
    cp: 6,
    vp,
    enemy_vp: enemyVp,
    weather: "Clear",
    wind_dir: 0,
    objective_hex: { q: 15, r: 10 },
    objective_hexes: [{ q: 15, r: 10 }],
    forecast: [],
    forecast_trend: null,
    friendly_ships: [],
    friendly_flights: [],
    spotted_enemies: [],
    contact_cues: [],
    spotted_enemy_torpedoes: [],
    smoke_cells: [],
    interrupt_pending_for_me: false,
    my_interrupt_triggers: [],
    events,
    finished: null,
  };
}

function makeEvent(kind: string, turn = 1, pulse = 1): PulseEvent {
  return {
    turn,
    pulse,
    kind,
    message: kind,
    ship_id: 1,
    target_id: 2,
    detail: "",
    visible_to_side: null,
  };
}

describe("pulsePlayback helpers", () => {
  it("coalesces superseded sync_mask interrupt frame on the same turn and pulse", () => {
    const syncStep: PlaybackStep = {
      kind: "interrupt",
      turn: 2,
      pulse: 3,
      view: makeView(2),
      syncMask: true,
      deadlineMs: 1000,
      jitterMs: 150,
    };
    const resolvedPulse: PlaybackStep = {
      kind: "pulse",
      turn: 2,
      pulse: 3,
      view: makeView(2, [makeEvent("gun_salvo", 2, 3)]),
      deadlineMs: null,
    };
    const nextPulse: PlaybackStep = {
      kind: "pulse",
      turn: 2,
      pulse: 4,
      view: makeView(2, [makeEvent("gun_salvo", 2, 3)]),
      deadlineMs: null,
    };

    const q1 = enqueuePlaybackStep([], syncStep);
    expect(q1).toHaveLength(1);
    const q2 = enqueuePlaybackStep(q1, resolvedPulse);
    expect(q2).toEqual([resolvedPulse]);
    const q3 = enqueuePlaybackStep(q2, nextPulse);
    expect(q3).toEqual([resolvedPulse, nextPulse]);
  });

  it("computes adaptive pulse playback durations for maneuver, info, and kinetic events", () => {
    const vEmpty = makeView(1, []);
    const vLaunch = makeView(1, [makeEvent("torpedo_launch")]);
    const vGun = makeView(1, [makeEvent("torpedo_launch"), makeEvent("gun_salvo")]);

    expect(computePulseDurationMs(0, vEmpty, 1)).toBe(440);
    expect(computePulseDurationMs(0, vEmpty, 2)).toBe(220);
    expect(computePulseDurationMs(0, vLaunch, 1)).toBe(540);
    expect(computePulseDurationMs(0, vGun, 1)).toBe(680);
    expect(computePulseDurationMs(1, vGun, 2)).toBe(340);
    expect(computePulseDurationMs(2, vGun, 1)).toBe(440);
  });

  it("skips to planning/finished with silenced VFX baseline, or to trailing interrupt keeping only that pulse VFX", () => {
    const p1: PlaybackStep = {
      kind: "pulse",
      turn: 1,
      pulse: 1,
      view: makeView(1, [makeEvent("gun_salvo", 1, 1)]),
      deadlineMs: null,
    };
    const p2: PlaybackStep = {
      kind: "pulse",
      turn: 1,
      pulse: 2,
      view: makeView(1, [makeEvent("gun_salvo", 1, 1), makeEvent("torpedo_hit", 1, 2)]),
      deadlineMs: null,
    };
    const plan: PlaybackStep = {
      kind: "planning",
      turn: 2,
      view: makeView(2, [
        makeEvent("gun_salvo", 1, 1),
        makeEvent("torpedo_hit", 1, 2),
        makeEvent("cp_changed", 1, 6),
      ]),
      deadlineMs: 5000,
    };
    const skipPlan = skipPlaybackToInteractive([p1, p2, plan], 0);
    expect(skipPlan.target).toBe(plan);
    expect(skipPlan.remaining).toEqual([]);
    expect(skipPlan.vfxBaselineEventCount).toBe(3);

    const intr: PlaybackStep = {
      kind: "interrupt",
      turn: 1,
      pulse: 3,
      view: makeView(1, [
        makeEvent("gun_salvo", 1, 1),
        makeEvent("torpedo_hit", 1, 2),
        makeEvent("gun_salvo", 1, 3),
      ]),
      syncMask: false,
      deadlineMs: 2000,
      jitterMs: 0,
    };
    const skipIntr = skipPlaybackToInteractive([p1, p2, intr], 0);
    expect(skipIntr.target).toBe(intr);
    expect(skipIntr.remaining).toEqual([]);
    expect(skipIntr.vfxBaselineEventCount).toBe(2);

    const skipEmpty = skipPlaybackToInteractive([], 4);
    expect(skipEmpty).toEqual({ target: null, remaining: [], vfxBaselineEventCount: 4 });
  });

  it("collects local engine pulses without dropping bot-only interrupt pulse frames", () => {
    const timeline: LocalPhaseInfo[] = [
      { phase: { Resolving: { pulse: 1 } }, turn: 1, pulse: 1, pending_sides: null },
      { phase: { InterruptPause: { pulse: 1, pending_sides: [false, true] } }, turn: 1, pulse: 1, pending_sides: [false, true] },
      { phase: { Resolving: { pulse: 2 } }, turn: 1, pulse: 2, pending_sides: null },
      { phase: "EndOfTurn", turn: 1, pulse: null, pending_sides: null },
      { phase: "Planning", turn: 2, pulse: null, pending_sides: null },
    ];
    let idx = 0;
    const onBotCmd = vi.fn();
    const fakeEngine: LocalStepEngineLike = {
      phase_json: () => JSON.stringify(timeline[idx]),
      step: () => {
        idx += 1;
        return JSON.stringify(timeline[idx]);
      },
      view_for: () => JSON.stringify(makeView(timeline[idx].turn, [makeEvent("gun_salvo", 1, idx + 1)])),
      respond_bot_interrupt: () => JSON.stringify([]),
      submit_interrupt_orders: () => {
        idx += 1; // bot interrupt resolves P1 and advances straight to Resolving P2
      },
    };

    const steps = collectLocalEngineSteps(fakeEngine, onBotCmd);
    expect(onBotCmd).toHaveBeenCalledWith(1, 1, []);
    expect(
      steps.map((s) => `${s.kind}:${"turn" in s ? s.turn : 0}:${"pulse" in s ? s.pulse : 0}`),
    ).toEqual([
      "pulse:1:1",
      "pulse:1:2",
      "planning:2:0",
    ]);
  });

  it("emits resumed interrupt pulse frame and stops cleanly at player interrupt", () => {
    const timeline: LocalPhaseInfo[] = [
      { phase: { Resolving: { pulse: 4 } }, turn: 1, pulse: 4, pending_sides: null },
      { phase: { InterruptPause: { pulse: 4, pending_sides: [true, false] } }, turn: 1, pulse: 4, pending_sides: [true, false] },
    ];
    let idx = 0;
    const fakeEngine: LocalStepEngineLike = {
      phase_json: () => JSON.stringify(timeline[idx]),
      step: () => {
        idx += 1;
        return JSON.stringify(timeline[idx]);
      },
      view_for: () => JSON.stringify(makeView(1)),
      respond_bot_interrupt: () => JSON.stringify([]),
      submit_interrupt_orders: () => {},
    };

    const steps = collectLocalEngineSteps(fakeEngine, () => {}, { turn: 1, pulse: 3 });
    expect(steps.map((s) => `${s.kind}:${"pulse" in s ? s.pulse : 0}`)).toEqual([
      "pulse:3",
      "interrupt:4",
    ]);
  });
});
