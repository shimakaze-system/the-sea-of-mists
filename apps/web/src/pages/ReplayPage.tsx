import React, { useEffect, useRef, useState } from "react";
import type { EmergencyOrder, GodView, PlayerView, ReplayArchive, TurnOrders } from "@som/protocol";
import { HexCanvas, type GunSalvoVfx } from "../canvas/HexCanvas";
import { collectVisibleTorpedoes, normalizeGodTorpedoes } from "../canvas/tacticalPreview";
import type { TranslationDict } from "../i18n";
import { api } from "../lib/api";
import { WasmBattleEngine } from "../wasm/engine";

interface ReplayFrame {
  label: string;
  god: GodView;
  blue: PlayerView;
  red: PlayerView;
}

interface ReplayPageProps {
  dict: TranslationDict;
  initialMatchId?: string;
}

function buildReplayFrames(archive: ReplayArchive, dict: TranslationDict): ReplayFrame[] {
  const engine = new WasmBattleEngine(
    archive.scenario_id,
    JSON.stringify(archive.blue_fleet),
    JSON.stringify(archive.red_fleet),
    archive.tp_budget,
    archive.seed,
  );
  const frames: ReplayFrame[] = [];
  const push = (label: string) => {
    frames.push({
      label,
      god: JSON.parse(engine.god_view()) as GodView,
      blue: JSON.parse(engine.view_for(0)) as PlayerView,
      red: JSON.parse(engine.view_for(1)) as PlayerView,
    });
  };
  push(dict.replayStartLabel);

  try {
    let idx = 0;
    for (let guard = 0; guard < 120; guard++) {
      const info = JSON.parse(engine.phase_json()) as { phase: unknown; turn: number; pulse: number | null };
      if (typeof info.phase === "object" && info.phase !== null && "Finished" in info.phase) {
        push(dict.replayFinishedLabel);
        break;
      }
      if (info.phase === "Planning") {
        // Apply next pair of turn_orders / timeout_auto
        const pending: Array<{ side: number; payload: unknown }> = [];
        while (idx < archive.commands.length && pending.length < 2) {
          const c = archive.commands[idx];
          if (c.kind === "turn_orders" || (c.kind === "timeout_auto" && c.pulse === 0)) {
            pending.push({ side: c.side, payload: c.payload });
            idx++;
          } else {
            break;
          }
        }
        if (pending.length === 0) break;
        for (const p of pending) {
          engine.submit_orders(p.side, JSON.stringify(p.payload as TurnOrders));
        }
        continue;
      }
      if (typeof info.phase === "object" && info.phase !== null && "InterruptPause" in info.phase) {
        const ip = (info.phase as { InterruptPause: { pending_sides: [boolean, boolean] } }).InterruptPause;
        for (const side of [0, 1] as const) {
          if (!ip.pending_sides[side]) continue;
          const cmd = archive.commands[idx];
          if (cmd && cmd.side === side && (cmd.kind === "interrupt_orders" || cmd.kind === "timeout_auto")) {
            engine.submit_interrupt_orders(side, JSON.stringify(cmd.payload as EmergencyOrder[]));
            idx++;
          } else {
            engine.submit_interrupt_orders(side, "[]");
          }
        }
        push(`T${info.turn}·P${info.pulse ?? 0} ${dict.replayInterruptTag}`);
        continue;
      }
      engine.step();
      push(`T${info.turn}·P${info.pulse ?? 0}`);
    }
  } finally {
    engine.free();
  }
  return frames;
}

export const ReplayPage: React.FC<ReplayPageProps> = ({ dict, initialMatchId }) => {
  const [archive, setArchive] = useState<ReplayArchive | null>(null);
  const [frames, setFrames] = useState<ReplayFrame[]>([]);
  const [frameIdx, setFrameIdx] = useState(0);
  const [perspective, setPerspective] = useState<"god" | "blue" | "red">("god");
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedShipId, setSelectedShipId] = useState<number | null>(null);
  const [inspectedEnemyId, setInspectedEnemyId] = useState<number | null>(null);
  const [salvoVfx, setSalvoVfx] = useState<GunSalvoVfx[]>([]);
  const prevIdxRef = useRef(-1);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const loadArchive = (data: ReplayArchive) => {
    try {
      const built = buildReplayFrames(data, dict);
      setArchive(data);
      setFrames(built);
      setFrameIdx(0);
      prevIdxRef.current = -1;
      setSalvoVfx([]);
      setSelectedShipId(null);
      setInspectedEnemyId(null);
      setPlaying(false);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    if (!initialMatchId) return;
    api
      .replay(initialMatchId)
      .then((res) => loadArchive(res.replay))
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, [initialMatchId]);

  useEffect(() => {
    if (!playing || frames.length <= 1) return;
    const t = window.setInterval(() => {
      setFrameIdx((i) => {
        if (i >= frames.length - 1) {
          setPlaying(false);
          return i;
        }
        return i + 1;
      });
    }, 650);
    return () => window.clearInterval(t);
  }, [playing, frames.length]);

  const frame = frames[frameIdx] ?? null;

  useEffect(() => {
    if (!frame || frameIdx <= 0 || frameIdx <= prevIdxRef.current) {
      prevIdxRef.current = frameIdx;
      return;
    }
    const prevFrame = frames[prevIdxRef.current >= 0 ? prevIdxRef.current : frameIdx - 1];
    prevIdxRef.current = frameIdx;
    const events =
      perspective === "god"
        ? frame.god.events
        : perspective === "blue"
          ? frame.blue.events
          : frame.red.events;
    const prevCount =
      perspective === "god"
        ? prevFrame?.god.events.length ?? 0
        : perspective === "blue"
          ? prevFrame?.blue.events.length ?? 0
          : prevFrame?.red.events.length ?? 0;
    if (events.length <= prevCount) return;
    const now = performance.now();
    const added: GunSalvoVfx[] = [];
    for (let i = prevCount; i < events.length; i++) {
      const ev = events[i];
      if (ev.payload?.type === "gun_salvo") {
        const p = ev.payload;
        added.push({
          id: `r-${frameIdx}-${i}-${p.attacker_id}`,
          attackerId: p.attacker_id,
          targetId: p.target_id,
          attackerPos: p.attacker_pos ?? null,
          targetPos: p.target_pos,
          shots: p.shots,
          hits: p.hits,
          isSecondary: Boolean(p.is_secondary),
          caliberMm: p.caliber_mm ?? 203,
          shellType: p.shell_type ?? null,
          citadels: p.citadels ?? 0,
          bounces: p.bounces ?? 0,
          overpens: p.overpens ?? 0,
          attackerIsMine: perspective !== "red",
          spawnTimeMs: now,
        });
      }
    }
    if (added.length > 0) {
      setSalvoVfx((prev) => [...prev.filter((x) => now - x.spawnTimeMs < 1100), ...added]);
    }
  }, [frameIdx, frame, frames, perspective]);

  return (
    <div className="page-container">
      {error && <div className="alert alert-error">{error}</div>}
      <div className="card" style={{ marginBottom: 12 }}>
        <div className="between">
          <div className="row">
            <h2 className="card-title">{dict.replayTitle}</h2>
            {archive && (
              <span className="badge badge-fog">
                {archive.blue_name} vs {archive.red_name} · {dict.scenarios[archive.scenario_id] ?? archive.scenario_id}
              </span>
            )}
          </div>
          <div className="row">
            <select
              className="select"
              style={{ width: 150 }}
              value={perspective}
              onChange={(e) => setPerspective(e.target.value as "god" | "blue" | "red")}
            >
              <option value="god">{dict.viewGod}</option>
              <option value="blue">{dict.viewBlue}</option>
              <option value="red">{dict.viewRed}</option>
            </select>
            <button className="btn btn-sm btn-navy" onClick={() => fileRef.current?.click()}>
              {dict.loadReplayFileBtn}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json"
              style={{ display: "none" }}
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                const parsed = JSON.parse(await f.text()) as ReplayArchive;
                loadArchive(parsed);
              }}
            />
          </div>
        </div>

        {frames.length > 0 && (
          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn btn-sm" onClick={() => setFrameIdx((i) => Math.max(0, i - 1))}>
              {dict.prevBtn}
            </button>
            <button className="btn btn-sm btn-primary" onClick={() => setPlaying((p) => !p)}>
              {playing ? dict.pauseBtn : dict.playBtn}
            </button>
            <button
              className="btn btn-sm"
              onClick={() => setFrameIdx((i) => Math.min(frames.length - 1, i + 1))}
            >
              {dict.nextBtn}
            </button>
            <input
              type="range"
              style={{ flex: 1 }}
              min={0}
              max={Math.max(0, frames.length - 1)}
              value={frameIdx}
              onChange={(e) => setFrameIdx(Number(e.target.value))}
            />
            <span className="mono" style={{ fontSize: 12 }}>
              {frameIdx + 1}/{frames.length} · {frame?.label}
            </span>
          </div>
        )}
      </div>

      {!frame ? (
        <div className="card" style={{ textAlign: "center", padding: 36, color: "#4A6572" }}>
          {dict.noReplayLoaded}
        </div>
      ) : (
        <div className="canvas-frame">
          {perspective === "god" ? (
            <HexCanvas
              mapWidth={frame.god.map_width}
              mapHeight={frame.god.map_height}
              mySide={0}
              objectiveHexes={frame.god.objective_hexes}
              friendlyShips={frame.god.ships.filter((s) => s.side === 0)}
              enemyShips={frame.god.ships.filter((s) => s.side === 1)}
              contactCues={[]}
              torpedoes={frame.god.torpedoes}
              visibleTorpedoes={normalizeGodTorpedoes(frame.god.torpedoes, 0)}
              flights={frame.god.flights}
              smokeCells={frame.god.smoke_cells}
              selectedShipId={selectedShipId}
              inspectedEnemyId={inspectedEnemyId}
              targetLockLabel={dict.targetLockLabel}
              salvoVfx={salvoVfx}
              onSelectShip={(sid) => {
                setInspectedEnemyId(null);
                setSelectedShipId((prev) => (prev === sid ? null : sid));
              }}
              onSelectEnemy={(eid) => {
                setSelectedShipId(null);
                setInspectedEnemyId((prev) => (prev === eid ? null : eid));
              }}
              weather={frame.god.weather}
              windDir={frame.god.wind_dir}
              zoomResetLabel={dict.zoomResetBtn}
            />
          ) : (
            <HexCanvas
              mapWidth={(perspective === "blue" ? frame.blue : frame.red).map_width}
              mapHeight={(perspective === "blue" ? frame.blue : frame.red).map_height}
              mySide={perspective === "blue" ? 0 : 1}
              objectiveHexes={(perspective === "blue" ? frame.blue : frame.red).objective_hexes}
              friendlyShips={(perspective === "blue" ? frame.blue : frame.red).friendly_ships}
              enemyShips={(perspective === "blue" ? frame.blue : frame.red).spotted_enemies}
              contactCues={(perspective === "blue" ? frame.blue : frame.red).contact_cues}
              torpedoes={(perspective === "blue" ? frame.blue : frame.red).spotted_enemy_torpedoes}
              visibleTorpedoes={collectVisibleTorpedoes(
                perspective === "blue" ? frame.blue : frame.red,
                perspective === "blue" ? 0 : 1,
              )}
              flights={(perspective === "blue" ? frame.blue : frame.red).friendly_flights}
              smokeCells={(perspective === "blue" ? frame.blue : frame.red).smoke_cells}
              selectedShipId={selectedShipId}
              inspectedEnemyId={inspectedEnemyId}
              targetLockLabel={dict.targetLockLabel}
              salvoVfx={salvoVfx}
              onSelectShip={(sid) => {
                setInspectedEnemyId(null);
                setSelectedShipId((prev) => (prev === sid ? null : sid));
              }}
              onSelectEnemy={(eid) => {
                setSelectedShipId(null);
                setInspectedEnemyId((prev) => (prev === eid ? null : eid));
              }}
              weather={(perspective === "blue" ? frame.blue : frame.red).weather}
              windDir={(perspective === "blue" ? frame.blue : frame.red).wind_dir}
              zoomResetLabel={dict.zoomResetBtn}
            />
          )}
        </div>
      )}
    </div>
  );
};

