import { describe, expect, it } from "vitest";
import type { GodView, PlayerView, ReplayArchive, ReplayCommandEntry, TurnOrders } from "@som/protocol";
import { buildReplayFrames, type ReplayEngineLike } from "./replayBuilder";

const LABELS = {
  replayStartLabel: "START",
  replayFinishedLabel: "FINISHED",
  replayInterruptTag: "INT",
};

function baseArchive(commands: ReplayCommandEntry[]): ReplayArchive {
  return {
    version: 1,
    match_id: "m_test",
    scenario_id: "meeting",
    tp_budget: 600,
    seed: "2026",
    blue_name: "Alice",
    red_name: "Bob",
    blue_fleet: [],
    red_fleet: [],
    commands,
    result: {
      winner: 0,
      reason: "test",
      turns: 4,
      blue_vp: 100,
      red_vp: 0,
    },
    created_at: 1700000000000,
  };
}

class FakeReplayEngine implements ReplayEngineLike {
  turn = 1;
  pulse = 0;
  phase: "Planning" | "Resolving" | "InterruptPause" | "EndOfTurn" | "Finished" = "Planning";
  submittedPlanning = new Map<number, TurnOrders>();
  submittedInterrupt = new Map<number, unknown[]>();
  pendingInterrupt: [boolean, boolean] = [false, false];
  interruptLog: Array<{ turn: number; pulse: number; side: number; payload: unknown }> = [];
  planningLog: Array<{ turn: number; side: number; payload: TurnOrders }> = [];
  freed = false;

  constructor(
    private readonly maxTurns: number,
    private readonly interruptAt?: { turn: number; pulse: number; sides: [boolean, boolean] },
  ) {}

  phase_json(): string {
    if (this.phase === "Finished") {
      return JSON.stringify({
        phase: { Finished: { winner: 0, reason: "test" } },
        turn: this.turn,
        pulse: null,
      });
    }
    if (this.phase === "InterruptPause") {
      return JSON.stringify({
        phase: {
          InterruptPause: {
            pulse: this.pulse,
            pending_sides: this.pendingInterrupt,
          },
        },
        turn: this.turn,
        pulse: this.pulse,
      });
    }
    if (this.phase === "Resolving") {
      return JSON.stringify({
        phase: { Resolving: { pulse: this.pulse } },
        turn: this.turn,
        pulse: this.pulse,
      });
    }
    return JSON.stringify({
      phase: this.phase,
      turn: this.turn,
      pulse: this.phase === "Planning" ? 0 : this.pulse,
    });
  }

  god_view(): string {
    return JSON.stringify({ turn: this.turn, pulse: this.pulse } as unknown as GodView);
  }

  view_for(side: number): string {
    return JSON.stringify({ side, turn: this.turn } as unknown as PlayerView);
  }

  submit_orders(side: number, ordersJson: string): void {
    const parsed = JSON.parse(ordersJson) as TurnOrders;
    this.submittedPlanning.set(side, parsed);
    this.planningLog.push({ turn: this.turn, side, payload: parsed });
    if (this.submittedPlanning.has(0) && this.submittedPlanning.has(1)) {
      this.submittedPlanning.clear();
      this.phase = "Resolving";
      this.pulse = 1;
    }
  }

  submit_interrupt_orders(side: number, ordersJson: string): void {
    const parsed = JSON.parse(ordersJson) as unknown[];
    this.submittedInterrupt.set(side, parsed);
    this.interruptLog.push({ turn: this.turn, pulse: this.pulse, side, payload: parsed });
    this.pendingInterrupt[side] = false;
    if (!this.pendingInterrupt[0] && !this.pendingInterrupt[1]) {
      this.submittedInterrupt.clear();
      this.phase = "Resolving";
      this.pulse += 1;
      if (this.pulse > 6) {
        this.phase = "EndOfTurn";
        this.pulse = 6;
      }
    }
  }

  step(): string {
    if (this.phase === "Resolving") {
      if (
        this.interruptAt &&
        this.turn === this.interruptAt.turn &&
        this.pulse === this.interruptAt.pulse &&
        !this.interruptLog.some((e) => e.turn === this.turn && e.pulse === this.pulse)
      ) {
        this.phase = "InterruptPause";
        this.pendingInterrupt = [...this.interruptAt.sides];
      } else if (this.pulse >= 6) {
        this.phase = "EndOfTurn";
      } else {
        this.pulse += 1;
      }
    } else if (this.phase === "EndOfTurn") {
      if (this.turn >= this.maxTurns) {
        this.phase = "Finished";
      } else {
        this.turn += 1;
        this.pulse = 0;
        this.phase = "Planning";
      }
    }
    return this.phase_json();
  }

  free(): void {
    this.freed = true;
  }
}

describe("buildReplayFrames", () => {
  it("handles out-of-order [side 1, side 0] turn_orders and simultaneous interrupt_orders", () => {
    const t1Red: TurnOrders = { ship_orders: [{ ship_id: 2, telegraph: "Full" }], coordinated_actions: [] };
    const t1Blue: TurnOrders = { ship_orders: [{ ship_id: 1, telegraph: "Slow" }], coordinated_actions: [] };
    const redInt = [{ ship_id: 2, action: { Turn: "Right" } }];
    const blueInt = [{ ship_id: 1, action: { Turn: "Left" } }];

    const commands: ReplayCommandEntry[] = [
      { seq: 1, turn: 1, pulse: 0, kind: "turn_orders", side: 1, payload: t1Red },
      { seq: 2, turn: 1, pulse: 0, kind: "turn_orders", side: 0, payload: t1Blue },
      { seq: 3, turn: 1, pulse: 2, kind: "interrupt_orders", side: 1, payload: redInt },
      { seq: 4, turn: 1, pulse: 2, kind: "interrupt_orders", side: 0, payload: blueInt },
      { seq: 5, turn: 2, pulse: 0, kind: "turn_orders", side: 0, payload: { ship_orders: [], coordinated_actions: [] } },
      { seq: 6, turn: 2, pulse: 0, kind: "turn_orders", side: 1, payload: { ship_orders: [], coordinated_actions: [] } },
    ];

    let captured!: FakeReplayEngine;
    const frames = buildReplayFrames(baseArchive(commands), LABELS, () => {
      captured = new FakeReplayEngine(2, { turn: 1, pulse: 2, sides: [true, true] });
      return captured;
    });

    expect(captured.freed).toBe(true);
    expect(frames[frames.length - 1].label).toBe("FINISHED");
    expect(captured.planningLog.find((p) => p.turn === 1 && p.side === 0)?.payload).toEqual(t1Blue);
    expect(captured.planningLog.find((p) => p.turn === 1 && p.side === 1)?.payload).toEqual(t1Red);
    expect(captured.interruptLog.find((p) => p.side === 0)?.payload).toEqual(blueInt);
    expect(captured.interruptLog.find((p) => p.side === 1)?.payload).toEqual(redInt);
  });

  it("recovers legacy hibernated duplicate turn_orders and timeout_auto without truncating at T2", () => {
    const blueOld: TurnOrders = { ship_orders: [{ ship_id: 1, telegraph: "Slow" }], coordinated_actions: [] };
    const blueNew: TurnOrders = { ship_orders: [{ ship_id: 1, telegraph: "Full" }], coordinated_actions: [] };
    const redOld: TurnOrders = { ship_orders: [{ ship_id: 2, telegraph: "Half" }], coordinated_actions: [] };
    const redAuto: TurnOrders = { ship_orders: [], coordinated_actions: [] };

    const commands: ReplayCommandEntry[] = [
      { seq: 1, turn: 1, pulse: 0, kind: "turn_orders", side: 0, payload: blueOld },
      { seq: 2, turn: 1, pulse: 0, kind: "turn_orders", side: 1, payload: redOld },
      { seq: 3, turn: 1, pulse: 0, kind: "turn_orders", side: 0, payload: blueNew },
      { seq: 4, turn: 1, pulse: 0, kind: "timeout_auto", side: 1, payload: redAuto },
      { seq: 5, turn: 2, pulse: 0, kind: "turn_orders", side: 0, payload: blueNew },
      { seq: 6, turn: 2, pulse: 0, kind: "turn_orders", side: 1, payload: redOld },
      { seq: 7, turn: 3, pulse: 0, kind: "turn_orders", side: 0, payload: blueNew },
      { seq: 8, turn: 3, pulse: 0, kind: "turn_orders", side: 1, payload: redOld },
      { seq: 9, turn: 4, pulse: 0, kind: "turn_orders", side: 0, payload: blueNew },
      { seq: 10, turn: 4, pulse: 0, kind: "turn_orders", side: 1, payload: redOld },
    ];

    let captured!: FakeReplayEngine;
    const frames = buildReplayFrames(baseArchive(commands), LABELS, () => {
      captured = new FakeReplayEngine(4);
      return captured;
    });

    expect(frames[frames.length - 1].label).toBe("FINISHED");
    expect(frames.some((f) => f.label === "T4·End")).toBe(true);
    expect(captured.planningLog.find((p) => p.turn === 1 && p.side === 0)?.payload).toEqual(blueNew);
    expect(captured.planningLog.find((p) => p.turn === 1 && p.side === 1)?.payload).toEqual(redAuto);
  });

  it("replays matches exceeding the old 120-step cap", () => {
    const commands: ReplayCommandEntry[] = [];
    let seq = 1;
    for (let turn = 1; turn <= 20; turn++) {
      commands.push({ seq: seq++, turn, pulse: 0, kind: "turn_orders", side: 0, payload: { ship_orders: [], coordinated_actions: [] } });
      commands.push({ seq: seq++, turn, pulse: 0, kind: "turn_orders", side: 1, payload: { ship_orders: [], coordinated_actions: [] } });
    }

    const frames = buildReplayFrames(baseArchive(commands), LABELS, () => new FakeReplayEngine(20));

    expect(frames.length).toBeGreaterThan(140);
    expect(frames[frames.length - 1].label).toBe("FINISHED");
    expect(frames.some((f) => f.label === "T20·End")).toBe(true);
  });
});
