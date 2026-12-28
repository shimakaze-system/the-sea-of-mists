import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  CatalogData,
  DcPriority,
  EmergencyAction,
  EmergencyOrder,
  PhaseValue,
  PlayerView,
  ReplayArchive,
  ReplayCommandEntry,
  RoomMemberState,
  RoomToClientMsg,
  ShellPreference,
  ShipBlueprintConfig,
  ShipOrder,
  Telegraph,
  TorpedoSpreadMode,
  TurnCmd,
  TurnOrders,
  UserProfile,
} from "@som/protocol";
import { HexCanvas } from "../canvas/HexCanvas";
import { translateError, type TranslationDict } from "../i18n";
import { roomWsUrl } from "../lib/api";
import { downloadJsonFile, formatCountdown, loadLocalBlueprints } from "../lib/storage";
import { WasmBattleEngine } from "../wasm/engine";
import type { LocalPveLaunchConfig } from "./LobbyPage";

interface BattlePageProps {
  dict: TranslationDict;
  catalog: CatalogData;
  user: UserProfile | null;
  mode: "local" | "online";
  localConfig?: LocalPveLaunchConfig | null;
  roomId?: string;
  roomPassword?: string;
  onExit: () => void;
  onOpenReplay: (matchId: string) => void;
  onOpenAccount: () => void;
}

interface PhaseInfo {
  phase: PhaseValue;
  turn: number;
  pulse: number | null;
  pending_sides: [boolean, boolean] | null;
}

export const BattlePage: React.FC<BattlePageProps> = ({
  dict,
  catalog,
  user,
  mode,
  localConfig,
  roomId,
  roomPassword,
  onExit,
  onOpenReplay,
  onOpenAccount,
}) => {
  const [view, setView] = useState<PlayerView | null>(null);
  const [mySide, setMySide] = useState<number>(0);
  const [phaseKind, setPhaseKind] = useState<"waiting" | "planning" | "resolving" | "interrupt" | "finished">("waiting");
  const [pulseNum, setPulseNum] = useState(0);
  const [syncMask, setSyncMask] = useState(false);
  const [deadlineMs, setDeadlineMs] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(Date.now());
  const [submittedWait, setSubmittedWait] = useState(false);
  const [selectedShipId, setSelectedShipId] = useState<number | null>(null);
  const [shipOrders, setShipOrders] = useState<Record<number, ShipOrder>>({});
  const [emergencyOrders, setEmergencyOrders] = useState<Record<number, EmergencyAction>>({});
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [roomClosedReason, setRoomClosedReason] = useState<"waiting_timeout" | "empty_timeout" | null>(null);

  // Online room staging state
  const [roomTitle, setRoomTitle] = useState("");
  const [roomScenario, setRoomScenario] = useState("meeting");
  const [roomTp, setRoomTp] = useState(1000);
  const [inviteCode, setInviteCode] = useState("");
  const [members, setMembers] = useState<RoomMemberState[]>([]);
  const [oppConnected, setOppConnected] = useState(true);
  const [selectedFleetKey, setSelectedFleetKey] = useState("preset:rn_home_fleet");
  const [matchResult, setMatchResult] = useState<{
    matchId: string | null;
    winner: number | null;
    reason: string;
    blueVp: number;
    redVp: number;
    eloDelta: number;
  } | null>(null);

  // Local PvE engine refs
  const engineRef = useRef<WasmBattleEngine | null>(null);
  const localSeedRef = useRef<string>("2026");
  const localCmdsRef = useRef<ReplayCommandEntry[]>([]);
  const localSeqRef = useRef(1);
  const wsRef = useRef<WebSocket | null>(null);

  const localBps = useMemo(() => loadLocalBlueprints(), []);

  // Countdown tick
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 250);
    return () => window.clearInterval(id);
  }, []);

  const secondsLeft = deadlineMs ? Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000)) : null;

  const advanceLocalEngine = (engine: WasmBattleEngine) => {
    for (let safety = 0; safety < 24; safety++) {
      let info = JSON.parse(engine.phase_json()) as PhaseInfo;
      // Check current phase BEFORE stepping because submit_interrupt_orders resolves synchronously.
      if (info.phase === "EndOfTurn" || (typeof info.phase === "object" && "Resolving" in info.phase)) {
        info = JSON.parse(engine.step()) as PhaseInfo;
      }

      if (typeof info.phase === "object" && "Resolving" in info.phase) {
        setPulseNum(info.phase.Resolving.pulse);
        setPhaseKind("resolving");
        setView(JSON.parse(engine.view_for(0)) as PlayerView);
        continue;
      }

      if (typeof info.phase === "object" && "InterruptPause" in info.phase) {
        const pending = info.phase.InterruptPause.pending_sides;
        if (pending[1]) {
          const botResp = JSON.parse(engine.respond_bot_interrupt(1)) as EmergencyOrder[];
          engine.submit_interrupt_orders(1, JSON.stringify(botResp));
          localCmdsRef.current.push({
            seq: localSeqRef.current++,
            turn: info.turn,
            pulse: info.phase.InterruptPause.pulse,
            kind: "interrupt_orders",
            side: 1,
            payload: botResp,
          });
          if (!pending[0]) {
            continue;
          }
        }
        const refreshed = JSON.parse(engine.phase_json()) as PhaseInfo;
        if (typeof refreshed.phase === "object" && "InterruptPause" in refreshed.phase && refreshed.phase.InterruptPause.pending_sides[0]) {
          setPhaseKind("interrupt");
          setPulseNum(refreshed.phase.InterruptPause.pulse);
          setSyncMask(false);
          setEmergencyOrders({});
          setView(JSON.parse(engine.view_for(0)) as PlayerView);
          return;
        }
        continue;
      }

      if (info.phase === "EndOfTurn") {
        continue;
      }

      if (info.phase === "Planning") {
        setPhaseKind("planning");
        setPulseNum(0);
        setSyncMask(false);
        setSubmittedWait(false);
        setShipOrders({});
        const v = JSON.parse(engine.view_for(0)) as PlayerView;
        setView(v);
        if (v.friendly_ships.length > 0 && !selectedShipId) {
          setSelectedShipId(v.friendly_ships[0].id);
        }
        return;
      }

      if (typeof info.phase === "object" && "Finished" in info.phase) {
        const v = JSON.parse(engine.view_for(0)) as PlayerView;
        setView(v);
        setPhaseKind("finished");
        setMatchResult({
          matchId: null,
          winner: info.phase.Finished.winner,
          reason: info.phase.Finished.reason,
          blueVp: v.vp,
          redVp: v.enemy_vp,
          eloDelta: 0,
        });
        return;
      }
    }
  };

  // Initialize Local PvE
  useEffect(() => {
    if (mode !== "local") return;
    const cfg: LocalPveLaunchConfig = localConfig ?? {
      scenarioId: "meeting",
      tpBudget: 1000,
      blueFleet: catalog.presets[0].ships,
      redFleet: catalog.presets[1]?.ships ?? catalog.presets[0].ships,
    };
    try {
      const seed = String(Math.floor(Math.random() * 1_000_000_000));
      localSeedRef.current = seed;
      localCmdsRef.current = [];
      localSeqRef.current = 1;
      const engine = new WasmBattleEngine(
        cfg.scenarioId,
        JSON.stringify(cfg.blueFleet),
        JSON.stringify(cfg.redFleet),
        cfg.tpBudget,
        seed,
      );
      engineRef.current = engine;
      const v = JSON.parse(engine.view_for(0)) as PlayerView;
      setMySide(0);
      setView(v);
      setPhaseKind("planning");
      setRoomScenario(cfg.scenarioId);
      setRoomTp(cfg.tpBudget);
      setRoomTitle(dict.localPveBadge);
      setSelectedShipId(v.friendly_ships[0]?.id ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    return () => {
      engineRef.current?.free();
      engineRef.current = null;
    };
  }, [mode, localConfig]);

  // Initialize Online PvP WS
  useEffect(() => {
    if (mode !== "online" || !roomId) return;
    if (!user) {
      onOpenAccount();
      return;
    }

    const ws = new WebSocket(roomWsUrl(roomId, roomPassword));
    wsRef.current = ws;

    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(String(evt.data)) as RoomToClientMsg;
        if (msg.type === "error") {
          setError(translateError(dict, msg.message));
          return;
        }
        if (msg.type === "room_state") {
          setRoomTitle(msg.title);
          setRoomScenario(msg.scenario_id);
          setRoomTp(msg.tp_budget);
          setInviteCode(msg.invite_code);
          setMembers(msg.members);
          setOppConnected(msg.opponent_connected);
          setDeadlineMs(msg.deadline_ms);
          setSyncMask(msg.sync_mask);
          if (msg.my_side !== null) setMySide(msg.my_side);
          if (msg.view) {
            setView(msg.view);
            setSelectedShipId((prev) => prev ?? msg.view!.friendly_ships[0]?.id ?? null);
          }
          if (msg.status === "waiting") {
            setPhaseKind("waiting");
          } else if (msg.status === "finished") {
            setPhaseKind("finished");
          } else if (msg.sync_mask || msg.view?.interrupt_pending_for_me) {
            setPhaseKind("interrupt");
          } else {
            setPhaseKind("planning");
            const me = msg.members.find((m) => m.user_id === user.id);
            setSubmittedWait(Boolean(me?.submitted_this_phase));
          }
        } else if (msg.type === "pulse_frame") {
          const apply = () => {
            setPulseNum(msg.pulse);
            setView(msg.view);
            setDeadlineMs(msg.deadline_ms);
            setSyncMask(msg.sync_mask);
            if (msg.sync_mask || msg.view.interrupt_pending_for_me) {
              setPhaseKind("interrupt");
              setEmergencyOrders({});
            } else {
              setPhaseKind("resolving");
            }
          };
          if (msg.jitter_ms > 0) {
            window.setTimeout(apply, msg.jitter_ms);
          } else {
            apply();
          }
        } else if (msg.type === "planning_ready") {
          setView(msg.view);
          setDeadlineMs(msg.deadline_ms);
          setSyncMask(false);
          setSubmittedWait(false);
          setShipOrders({});
          setPulseNum(0);
          setPhaseKind("planning");
        } else if (msg.type === "room_closed") {
          setRoomClosedReason(msg.reason);
          setDeadlineMs(null);
          setPhaseKind("finished");
        } else if (msg.type === "match_finished") {
          setView(msg.view);
          setPhaseKind("finished");
          setSyncMask(false);
          setMatchResult({
            matchId: msg.match_id,
            winner: msg.winner,
            reason: msg.reason,
            blueVp: msg.blue_vp,
            redVp: msg.red_vp,
            eloDelta: msg.elo_delta,
          });
        }
      } catch {
        // ignore bad frame
      }
    };

    ws.onerror = () => {
      setError("WebSocket connection error");
    };

    return () => {
      ws.close();
      wsRef.current = null;
    };
  }, [mode, roomId, roomPassword, user?.id]);

  const sendRoom = (payload: unknown) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
    }
  };

  const resolveFleetByKey = (key: string): ShipBlueprintConfig[] => {
    if (key.startsWith("local:")) {
      const f = localBps.find((b) => b.id === key.slice(6));
      if (f) return f.ships;
    }
    const p = catalog.presets.find((x) => x.id === (key.startsWith("preset:") ? key.slice(7) : key));
    return (p ?? catalog.presets[0]).ships;
  };

  const selectedShip = view?.friendly_ships.find((s) => s.id === selectedShipId) ?? null;
  const currentOrder: ShipOrder = selectedShip
    ? (shipOrders[selectedShip.id] ?? {
        ship_id: selectedShip.id,
        telegraph: selectedShip.telegraph,
        turn: "None",
        primary_target: selectedShip.primary_target,
        secondary_target: selectedShip.secondary_target,
        shell_pref: selectedShip.shell_pref,
        dc_priority: selectedShip.dc_priority,
      })
    : { ship_id: -1 };

  const patchOrder = (shipId: number, patch: Partial<ShipOrder>) => {
    setShipOrders((prev) => ({
      ...prev,
      [shipId]: {
        ...(prev[shipId] ?? { ship_id: shipId }),
        ...patch,
      },
    }));
  };

  const handleSubmitOrders = () => {
    setError(null);
    const payload: TurnOrders = {
      ship_orders: Object.values(shipOrders),
      coordinated_actions: [],
    };
    if (mode === "local") {
      const engine = engineRef.current;
      if (!engine || !view) return;
      try {
        engine.submit_orders(0, JSON.stringify(payload));
        localCmdsRef.current.push({
          seq: localSeqRef.current++,
          turn: view.turn,
          pulse: 0,
          kind: "turn_orders",
          side: 0,
          payload,
        });
        const botOrders = JSON.parse(engine.plan_bot_orders(1)) as TurnOrders;
        engine.submit_orders(1, JSON.stringify(botOrders));
        localCmdsRef.current.push({
          seq: localSeqRef.current++,
          turn: view.turn,
          pulse: 0,
          kind: "turn_orders",
          side: 1,
          payload: botOrders,
        });
        advanceLocalEngine(engine);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    sendRoom({ type: "submit_orders", orders: payload });
    setSubmittedWait(true);
  };

  const handleSubmitInterrupt = (hold = false) => {
    setError(null);
    const orders: EmergencyOrder[] = hold
      ? []
      : Object.entries(emergencyOrders).map(([id, action]) => ({
          ship_id: Number(id),
          action,
        }));
    if (mode === "local") {
      const engine = engineRef.current;
      if (!engine || !view) return;
      try {
        engine.submit_interrupt_orders(0, JSON.stringify(orders));
        localCmdsRef.current.push({
          seq: localSeqRef.current++,
          turn: view.turn,
          pulse: pulseNum,
          kind: "interrupt_orders",
          side: 0,
          payload: orders,
        });
        advanceLocalEngine(engine);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    sendRoom({ type: "submit_interrupt", orders });
    setSyncMask(true);
  };

  const exportLocalReplay = () => {
    if (!matchResult || !localConfig) return;
    const archive: ReplayArchive = {
      version: 1,
      scenario_id: localConfig.scenarioId,
      tp_budget: localConfig.tpBudget,
      seed: localSeedRef.current,
      blue_name: user?.display_name ?? "Blue",
      red_name: "Bot",
      blue_fleet: localConfig.blueFleet,
      red_fleet: localConfig.redFleet,
      commands: localCmdsRef.current,
      result: {
        winner: matchResult.winner,
        reason: matchResult.reason,
        turns: view?.turn ?? 1,
        blue_vp: matchResult.blueVp,
        red_vp: matchResult.redVp,
      },
      created_at: Date.now(),
    };
    downloadJsonFile(`som_pve_replay_${Date.now()}.json`, archive);
  };

  // Closed/expired room notice for online PvP
  if (mode === "online" && roomClosedReason) {
    return (
      <div className="page-container">
        <div className="card" style={{ maxWidth: 520, margin: "40px auto", textAlign: "center" }}>
          <h2 className="card-title" style={{ marginBottom: 10 }}>{dict.roomWaitingTitle}</h2>
          <div className="alert alert-warn" style={{ marginBottom: 14 }}>
            {roomClosedReason === "empty_timeout"
              ? dict.roomClosedEmptyTimeout
              : dict.roomClosedWaitingTimeout}
          </div>
          <button className="btn btn-primary" onClick={onExit}>
            {dict.returnLobbyBtn}
          </button>
        </div>
      </div>
    );
  }

  // Waiting staging room UI for online PvP
  if (mode === "online" && phaseKind === "waiting") {
    const me = members.find((m) => m.user_id === user?.id);
    const waitingUrgent = deadlineMs !== null && deadlineMs - nowMs <= 30_000;
    return (
      <div className="page-container">
        {error && <div className="alert alert-error">{error}</div>}
        <div className="card" style={{ maxWidth: 680, margin: "0 auto" }}>
          <div className="card-header">
            <div className="row">
              <h2 className="card-title">{dict.roomWaitingTitle}: {roomTitle}</h2>
              {deadlineMs !== null && (
                <span className={`badge mono ${waitingUrgent ? "badge-crimson" : "badge-navy"}`}>
                  {dict.roomExpiresInLabel}: {formatCountdown(deadlineMs, nowMs)}
                </span>
              )}
            </div>
            <button className="btn btn-sm" onClick={onExit}>{dict.back}</button>
          </div>

          <div className="between" style={{ marginBottom: 12 }}>
            <div className="row">
              <span className="badge badge-navy">{dict.scenarios[roomScenario] ?? roomScenario}</span>
              <span className="badge badge-brass">{roomTp} TP</span>
              <span className="badge badge-fog mono">
                {dict.inviteCodeLabel}: {inviteCode}
              </span>
              <button
                className="btn btn-sm"
                onClick={() => {
                  void navigator.clipboard?.writeText(inviteCode);
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1500);
                }}
              >
                {copied ? dict.copied : dict.copy}
              </button>
            </div>
          </div>

          <table className="data-table" style={{ marginBottom: 14 }}>
            <thead>
              <tr>
                <th>Side</th>
                <th>{dict.commanderCol}</th>
                <th>Fleet</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {members.map((m) => (
                <tr key={m.user_id}>
                  <td>{m.side === 0 ? "Blue" : "Red"}</td>
                  <td><strong>{m.display_name}</strong></td>
                  <td className="mono">{m.fleet_valid ? `${m.fleet_tp} TP ✓` : "—"}</td>
                  <td>
                    <span className={`badge ${m.ready ? "badge-green" : "badge-fog"}`}>
                      {m.ready ? dict.readyBtn : dict.waitingBadge}
                    </span>
                  </td>
                </tr>
              ))}
              {members.length < 2 && (
                <tr>
                  <td colSpan={4} style={{ textAlign: "center", color: "#4A6572" }}>
                    {dict.waitingForOpponent}
                  </td>
                </tr>
              )}
            </tbody>
          </table>

          <div className="field">
            <label className="label">{dict.selectFleetLabel}</label>
            <div className="row">
              <select
                className="select"
                style={{ flex: 1 }}
                value={selectedFleetKey}
                onChange={(e) => setSelectedFleetKey(e.target.value)}
              >
                {catalog.presets.map((p) => (
                  <option key={p.id} value={`preset:${p.id}`}>
                    {dict.presets[p.id] ?? p.id}
                  </option>
                ))}
                {localBps.map((b) => (
                  <option key={b.id} value={`local:${b.id}`}>
                    [Local] {b.name} ({b.tp_budget} TP)
                  </option>
                ))}
              </select>
              <button
                className="btn btn-navy btn-sm"
                onClick={() =>
                  sendRoom({ type: "select_fleet", fleet: resolveFleetByKey(selectedFleetKey) })
                }
              >
                {dict.loadBtn}
              </button>
            </div>
          </div>

          <div className="row">
            <button
              className={`btn ${me?.ready ? "btn-danger" : "btn-green"}`}
              disabled={!me?.fleet_valid && !me?.ready}
              onClick={() => sendRoom({ type: "set_ready", ready: !me?.ready })}
            >
              {me?.ready ? dict.unreadyBtn : dict.readyBtn}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const selectedGun = selectedShip
    ? catalog.guns.find((g) => g.id === selectedShip.design.main_gun_id)
    : null;

  return (
    <div className="battle-container">
      {error && <div className="alert alert-error" style={{ marginBottom: 0 }}>{error}</div>}
      {mode === "online" && !oppConnected && phaseKind !== "finished" && (
        <div className="alert alert-warn" style={{ marginBottom: 0 }}>{dict.opponentDisconnected}</div>
      )}

      {/* Top Battle HUD */}
      <div className="battle-hud">
        <div className="row">
          <span className="badge badge-brass">{mode === "local" ? dict.localPveBadge : roomTitle}</span>
          <span>
            {dict.turnLabel}: <strong>{view?.turn ?? 1}/{view?.turn_limit ?? 12}</strong>
          </span>
          {pulseNum > 0 && (
            <span>
              {dict.pulseLabel}: <strong>{pulseNum}</strong>
            </span>
          )}
          <span className="badge badge-fog">
            {phaseKind === "planning"
              ? dict.phasePlanning
              : phaseKind === "interrupt"
                ? dict.phaseInterrupt
                : phaseKind === "resolving"
                  ? dict.phaseResolving
                  : dict.phaseFinished}
          </span>
          {secondsLeft !== null && phaseKind !== "finished" && (
            <span className={`badge ${secondsLeft <= 10 ? "badge-crimson" : "badge-green"}`}>
              {secondsLeft}s
            </span>
          )}
        </div>

        <div className="row">
          <span>{dict.cpLabel}: <strong>{view?.cp ?? 0}</strong></span>
          <span>{dict.vpLabel}: <strong>{view?.vp ?? 0}</strong> : {view?.enemy_vp ?? 0}</span>
          <span>{dict.weatherLabel}: <strong>{view ? (dict.weather[view.weather] ?? view.weather) : "—"}</strong></span>
          {mode === "online" && phaseKind !== "finished" && (
            <button
              className="btn btn-sm btn-danger"
              onClick={() => sendRoom({ type: "forfeit" })}
            >
              {dict.forfeitBtn}
            </button>
          )}
          <button className="btn btn-sm" onClick={onExit}>{dict.returnLobbyBtn}</button>
        </div>
      </div>

      {/* Main Split: Canvas + Command Dock */}
      <div className="battle-main">
        <div className="canvas-frame">
          {view && (
            <HexCanvas
              mapWidth={view.map_width}
              mapHeight={view.map_height}
              mySide={mySide}
              objectiveHexes={view.objective_hexes}
              friendlyShips={view.friendly_ships}
              enemyShips={view.spotted_enemies}
              contactCues={view.contact_cues}
              torpedoes={view.spotted_enemy_torpedoes}
              flights={view.friendly_flights}
              smokeCells={view.smoke_cells}
              selectedShipId={selectedShipId}
              targetShipId={currentOrder.primary_target ?? null}
              selectedShipRangeHex={selectedGun?.max_range_hex ?? 12}
              weather={view.weather}
              windDir={view.wind_dir}
              onSelectShip={(id) => setSelectedShipId(id)}
              onSelectEnemy={(enemyId) => {
                if (selectedShip) {
                  patchOrder(selectedShip.id, { primary_target: enemyId, cease_fire: false });
                }
              }}
            />
          )}

          {/* Ch.02 Anti-Leak Neutral Sync Overlay */}
          {phaseKind === "interrupt" && syncMask && (
            <div className="canvas-overlay">
              <div className="card-dark" style={{ maxWidth: 380, textAlign: "center" }}>
                <h3 className="card-title" style={{ marginBottom: 8 }}>{dict.syncMaskTitle}</h3>
                <p style={{ fontSize: 13, color: "#B7CBD8", margin: 0 }}>{dict.syncMaskDesc}</p>
              </div>
            </div>
          )}

          {/* Active Interrupt Command Overlay */}
          {phaseKind === "interrupt" && !syncMask && view?.interrupt_pending_for_me && (
            <div className="canvas-overlay">
              <div className="card" style={{ maxWidth: 460, width: "100%" }}>
                <div className="card-header">
                  <h3 className="card-title">{dict.interruptTitle}</h3>
                  {secondsLeft !== null && <span className="badge badge-crimson">{secondsLeft}s</span>}
                </div>
                <div style={{ fontSize: 12, marginBottom: 10 }}>
                  {view.my_interrupt_triggers.map((t, idx) => (
                    <div key={idx} className="alert alert-warn" style={{ marginBottom: 6 }}>
                      {JSON.stringify(t)}
                    </div>
                  ))}
                </div>
                {view.friendly_ships
                  .filter((s) => s.alive && !s.disengaged)
                  .slice(0, 4)
                  .map((s) => (
                    <div key={s.id} className="between" style={{ marginBottom: 6, fontSize: 12 }}>
                      <strong>{s.design.name}</strong>
                      <select
                        className="select"
                        style={{ width: 170 }}
                        defaultValue=""
                        onChange={(e) => {
                          const v = e.target.value;
                          if (!v) return;
                          let act: EmergencyAction = "PopSmoke";
                          if (v === "Left") act = { Turn: "Left" };
                          else if (v === "Right") act = { Turn: "Right" };
                          else if (v === "Flank") act = { ChangeTelegraph: "Flank" };
                          else if (v === "Stop") act = { ChangeTelegraph: "Stop" };
                          else if (v === "PopSmoke") act = "PopSmoke";
                          setEmergencyOrders((prev) => ({ ...prev, [s.id]: act }));
                        }}
                      >
                        <option value="">{dict.holdOrdersBtn}</option>
                        <option value="Left">Emergency Port</option>
                        <option value="Right">Emergency Starboard</option>
                        <option value="Flank">Flank Speed</option>
                        <option value="Stop">Emergency Stop</option>
                        <option value="PopSmoke">Pop Smoke</option>
                      </select>
                    </div>
                  ))}
                <div className="row" style={{ marginTop: 12 }}>
                  <button className="btn btn-primary" onClick={() => handleSubmitInterrupt(false)}>
                    {dict.submitInterruptBtn}
                  </button>
                  <button className="btn" onClick={() => handleSubmitInterrupt(true)}>
                    {dict.holdOrdersBtn}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Match Finished Overlay */}
          {phaseKind === "finished" && matchResult && (
            <div className="canvas-overlay">
              <div className="card" style={{ maxWidth: 420, width: "100%", textAlign: "center" }}>
                <h2 className="card-title" style={{ fontSize: 20, marginBottom: 8 }}>
                  {dict.battleOverTitle}
                </h2>
                <div style={{ marginBottom: 10 }}>
                  <span
                    className={`badge ${
                      matchResult.winner === 0
                        ? "badge-navy"
                        : matchResult.winner === 1
                          ? "badge-crimson"
                          : "badge-fog"
                    }`}
                    style={{ fontSize: 14, padding: "4px 12px" }}
                  >
                    {matchResult.winner === 0
                      ? dict.victoryBlue
                      : matchResult.winner === 1
                        ? dict.victoryRed
                        : dict.drawResult}
                  </span>
                </div>
                <div className="mono" style={{ fontSize: 13, marginBottom: 8 }}>
                  VP {matchResult.blueVp} : {matchResult.redVp} ({matchResult.reason})
                </div>
                {mode === "online" && (
                  <div className="mono" style={{ fontSize: 12, color: "#4A6572", marginBottom: 12 }}>
                    {dict.eloDeltaLabel}: {matchResult.eloDelta >= 0 ? `+${matchResult.eloDelta}` : matchResult.eloDelta}
                  </div>
                )}
                <div className="row" style={{ justifyContent: "center" }}>
                  {matchResult.matchId && (
                    <button
                      className="btn btn-primary"
                      onClick={() => onOpenReplay(matchResult.matchId!)}
                    >
                      {dict.watchReplayBtn}
                    </button>
                  )}
                  {mode === "local" && (
                    <button className="btn btn-primary" onClick={exportLocalReplay}>
                      {dict.exportReplayBtn}
                    </button>
                  )}
                  <button className="btn btn-navy" onClick={onExit}>
                    {dict.returnLobbyBtn}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Right Command Dock */}
        <aside className="side-dock">
          {/* Friendly Ship Roster */}
          <div className="card" style={{ padding: 10 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {(view?.friendly_ships ?? [])
                .filter((s) => s.alive && !s.disengaged)
                .map((s) => (
                  <div
                    key={s.id}
                    onClick={() => setSelectedShipId(s.id)}
                    style={{
                      padding: "5px 8px",
                      border: `2px solid ${s.id === selectedShipId ? "#A67C2E" : "#CBD7DF"}`,
                      background: s.id === selectedShipId ? "#FFF9EA" : "#FFFFFF",
                      cursor: "pointer",
                      fontSize: 12,
                    }}
                  >
                    <div className="between">
                      <strong>{s.design.name}</strong>
                      <span className="mono">{s.design.hull.ship_class}</span>
                    </div>
                    <div className="hp-bar" style={{ marginTop: 3 }}>
                      <div
                        className="hp-fill-struct"
                        style={{ width: `${Math.round((s.structure / Math.max(1, s.max_structure)) * 100)}%` }}
                      />
                    </div>
                  </div>
                ))}
            </div>
          </div>

          {/* Selected Ship Order Controls */}
          <div className="card" style={{ padding: 10 }}>
            <h4 className="card-title" style={{ marginBottom: 8 }}>{dict.selectedShipTitle}</h4>
            {!selectedShip ? (
              <div style={{ fontSize: 12, color: "#4A6572" }}>{dict.noShipSelected}</div>
            ) : (
              <div style={{ fontSize: 12 }}>
                <div className="mono" style={{ marginBottom: 8, color: "#4A6572" }}>
                  {dict.structureLabel}: {Math.round(selectedShip.structure)}/{selectedShip.max_structure} ·{" "}
                  {dict.buoyancyLabel}: {Math.round(selectedShip.buoyancy)}/{selectedShip.max_buoyancy}
                  <br />
                  {dict.fireFloodLabel}: {selectedShip.fire_stacks}/{selectedShip.flooding_severity.toFixed(1)} ·{" "}
                  {dict.ammoLabel}: {selectedShip.torpedo_salvos_left}/{selectedShip.smoke_charges_left}
                </div>

                <div className="grid-2">
                  <div className="field">
                    <label className="label">{dict.telegraphLabel}</label>
                    <select
                      className="select"
                      value={currentOrder.telegraph ?? selectedShip.telegraph}
                      onChange={(e) => patchOrder(selectedShip.id, { telegraph: e.target.value as Telegraph })}
                    >
                      {(["Stop", "Slow", "Half", "Full", "Flank"] as const).map((t) => (
                        <option key={t} value={t}>{dict.telegraph[t]}</option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label className="label">{dict.turnCmdLabel}</label>
                    <select
                      className="select"
                      value={currentOrder.turn ?? "None"}
                      onChange={(e) => patchOrder(selectedShip.id, { turn: e.target.value as TurnCmd })}
                    >
                      {(["None", "Left", "Right"] as const).map((t) => (
                        <option key={t} value={t}>{dict.turnCmd[t]}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="field">
                  <label className="label">{dict.primaryTargetLabel}</label>
                  <select
                    className="select"
                    value={currentOrder.primary_target ?? ""}
                    onChange={(e) =>
                      patchOrder(selectedShip.id, {
                        primary_target: e.target.value ? Number(e.target.value) : null,
                      })
                    }
                  >
                    <option value="">{dict.noneOption}</option>
                    {(view?.spotted_enemies ?? []).map((en) => (
                      <option key={en.id} value={en.id}>
                        {en.ship_class} #{en.id}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid-2">
                  <div className="field">
                    <label className="label">{dict.shellPrefLabel}</label>
                    <select
                      className="select"
                      value={currentOrder.shell_pref ?? selectedShip.shell_pref}
                      onChange={(e) =>
                        patchOrder(selectedShip.id, { shell_pref: e.target.value as ShellPreference })
                      }
                    >
                      {(["Auto", "PreferAP", "PreferHE"] as const).map((p) => (
                        <option key={p} value={p}>{dict.shellPref[p]}</option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label className="label">{dict.dcPriorityLabel}</label>
                    <select
                      className="select"
                      value={currentOrder.dc_priority ?? selectedShip.dc_priority}
                      onChange={(e) =>
                        patchOrder(selectedShip.id, { dc_priority: e.target.value as DcPriority })
                      }
                    >
                      {(["Balanced", "Flooding", "Fire", "PropulsionAndFc"] as const).map((p) => (
                        <option key={p} value={p}>{dict.dcPriority[p]}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="row" style={{ marginBottom: 8 }}>
                  <label className="row" style={{ cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={Boolean(currentOrder.cease_fire)}
                      onChange={(e) => patchOrder(selectedShip.id, { cease_fire: e.target.checked })}
                    />
                    {dict.ceaseFireLabel}
                  </label>
                  <label className="row" style={{ cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={Boolean(currentOrder.emit_smoke)}
                      disabled={selectedShip.smoke_charges_left <= 0}
                      onChange={(e) => patchOrder(selectedShip.id, { emit_smoke: e.target.checked })}
                    />
                    {dict.emitSmokeLabel}
                  </label>
                </div>

                {selectedShip.torpedo_salvos_left > 0 && (
                  <div className="row" style={{ marginBottom: 8 }}>
                    <button
                      className={`btn btn-sm ${currentOrder.launch_torpedo ? "btn-primary" : ""}`}
                      onClick={() =>
                        patchOrder(selectedShip.id, {
                          launch_torpedo: currentOrder.launch_torpedo
                            ? null
                            : [selectedShip.facing, "Narrow" as TorpedoSpreadMode, 2],
                        })
                      }
                    >
                      {dict.launchTorpLabel}
                    </button>
                    {currentOrder.launch_torpedo && (
                      <select
                        className="select"
                        style={{ width: 90 }}
                        value={currentOrder.launch_torpedo[0]}
                        onChange={(e) =>
                          patchOrder(selectedShip.id, {
                            launch_torpedo: [
                              Number(e.target.value),
                              currentOrder.launch_torpedo![1],
                              currentOrder.launch_torpedo![2],
                            ],
                          })
                        }
                      >
                        <option value={0}>E</option>
                        <option value={1}>NE</option>
                        <option value={2}>NW</option>
                        <option value={3}>W</option>
                        <option value={4}>SW</option>
                        <option value={5}>SE</option>
                      </select>
                    )}
                  </div>
                )}
              </div>
            )}

            <button
              className="btn btn-primary"
              style={{ width: "100%", marginTop: 6 }}
              disabled={phaseKind !== "planning" || submittedWait}
              onClick={handleSubmitOrders}
            >
              {submittedWait ? dict.submittedWaitBtn : dict.submitOrdersBtn}
            </button>
          </div>

          {/* Event Log */}
          <div className="card-dark" style={{ padding: 10 }}>
            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>
              {dict.eventLogTitle}
            </div>
            <div className="event-log">
              {(view?.events ?? []).slice(-30).reverse().map((ev, idx) => (
                <div key={idx} style={{ marginBottom: 3 }}>
                  <span style={{ color: "#C9A14A" }}>[T{ev.turn}·P{ev.pulse}]</span> {ev.message}
                </div>
              ))}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};
