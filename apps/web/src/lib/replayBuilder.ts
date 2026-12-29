import type { EmergencyOrder, GodView, PlayerView, ReplayArchive, TurnOrders } from "@som/protocol";
import { WasmBattleEngine } from "../wasm/engine";

export interface ReplayFrame {
  label: string;
  god: GodView;
  blue: PlayerView;
  red: PlayerView;
}

export interface ReplayLabels {
  replayStartLabel: string;
  replayFinishedLabel: string;
  replayInterruptTag: string;
}

export interface ReplayEngineLike {
  phase_json(): string;
  god_view(): string;
  view_for(side: number): string;
  submit_orders(side: number, ordersJson: string): void;
  submit_interrupt_orders(side: number, ordersJson: string): void;
  step(): string;
  free(): void;
}

export type ReplayEngineFactory = (archive: ReplayArchive) => ReplayEngineLike;

interface ReplayPhaseInfo {
  phase: unknown;
  turn: number;
  pulse: number | null;
}

const EMPTY_TURN_ORDERS: TurnOrders = { ship_orders: [], coordinated_actions: [] };
const MAX_REPLAY_STEPS = 4000;
const MAX_REPLAY_COMMANDS = 10_000;

const defaultCreateEngine: ReplayEngineFactory = (archive) =>
  WasmBattleEngine.new_with_options(
    archive.scenario_id,
    JSON.stringify(archive.blue_fleet),
    JSON.stringify(archive.red_fleet),
    archive.tp_budget,
    archive.seed,
    archive.map_id ?? "open_ocean",
    archive.time_schedule_id ?? "default",
  );

export function buildReplayFrames(
  archive: ReplayArchive,
  labels: ReplayLabels,
  createEngine: ReplayEngineFactory = defaultCreateEngine,
): ReplayFrame[] {
  if (!Array.isArray(archive.commands) || archive.commands.length > MAX_REPLAY_COMMANDS) {
    throw new Error("payload_too_large");
  }
  const engine = createEngine(archive);
  const frames: ReplayFrame[] = [];
  const push = (label: string) => {
    frames.push({
      label,
      god: JSON.parse(engine.god_view()) as GodView,
      blue: JSON.parse(engine.view_for(0)) as PlayerView,
      red: JSON.parse(engine.view_for(1)) as PlayerView,
    });
  };
  push(labels.replayStartLabel);

  try {
    let idx = 0;
    for (let guard = 0; guard < MAX_REPLAY_STEPS; guard++) {
      const info = JSON.parse(engine.phase_json()) as ReplayPhaseInfo;
      if (typeof info.phase === "object" && info.phase !== null && "Finished" in info.phase) {
        push(labels.replayFinishedLabel);
        break;
      }

      if (info.phase === "Planning") {
        while (idx < archive.commands.length && archive.commands[idx].turn < info.turn) {
          idx++;
        }
        const ordersBySide = new Map<number, TurnOrders>();
        while (idx < archive.commands.length) {
          const c = archive.commands[idx];
          if (c.turn !== info.turn) break;
          if (c.kind === "turn_orders" || (c.kind === "timeout_auto" && c.pulse === 0)) {
            if (c.side === 0 || c.side === 1) {
              ordersBySide.set(c.side, c.payload as TurnOrders);
            }
            idx++;
          } else {
            break;
          }
        }
        if (ordersBySide.size === 0 && idx >= archive.commands.length) {
          break;
        }
        engine.submit_orders(0, JSON.stringify(ordersBySide.get(0) ?? EMPTY_TURN_ORDERS));
        engine.submit_orders(1, JSON.stringify(ordersBySide.get(1) ?? EMPTY_TURN_ORDERS));
        continue;
      }

      if (typeof info.phase === "object" && info.phase !== null && "InterruptPause" in info.phase) {
        const ip = (
          info.phase as {
            InterruptPause: { pulse: number; pending_sides: [boolean, boolean] };
          }
        ).InterruptPause;
        const pulse = ip.pulse ?? info.pulse ?? 0;

        while (idx < archive.commands.length) {
          const c = archive.commands[idx];
          if (c.turn < info.turn || (c.turn === info.turn && c.pulse > 0 && c.pulse < pulse)) {
            idx++;
          } else {
            break;
          }
        }

        const ordersBySide = new Map<number, EmergencyOrder[]>();
        while (idx < archive.commands.length) {
          const c = archive.commands[idx];
          if (
            c.turn === info.turn &&
            c.pulse === pulse &&
            (c.kind === "interrupt_orders" || (c.kind === "timeout_auto" && c.pulse > 0)) &&
            (c.side === 0 || c.side === 1) &&
            ip.pending_sides[c.side] &&
            !ordersBySide.has(c.side)
          ) {
            ordersBySide.set(c.side, Array.isArray(c.payload) ? (c.payload as EmergencyOrder[]) : []);
            idx++;
          } else {
            break;
          }
        }

        for (const side of [0, 1] as const) {
          if (!ip.pending_sides[side]) continue;
          engine.submit_interrupt_orders(side, JSON.stringify(ordersBySide.get(side) ?? []));
        }
        push(`T${info.turn}·P${pulse} ${labels.replayInterruptTag}`);
        continue;
      }

      const wasEndOfTurn = info.phase === "EndOfTurn";
      engine.step();
      push(wasEndOfTurn ? `T${info.turn}·End` : `T${info.turn}·P${info.pulse ?? 0}`);
    }
  } finally {
    engine.free();
  }

  return frames;
}
