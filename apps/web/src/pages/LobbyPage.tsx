import React, { useEffect, useRef, useState } from "react";
import type {
  CatalogData,
  LobbyServerMsg,
  MatchmakerServerMsg,
  RoomSummary,
  ShipBlueprintConfig,
  TurnTimerId,
  UserProfile,
} from "@som/protocol";
import { TURN_TIMER_IDS } from "@som/protocol";
import { buildSelectHint } from "../components/ActionHintTooltip";
import { PixelIcon } from "../components/PixelIcon";
import { translateError, type TranslationDict } from "../i18n";
import { api, lobbyWsUrl, matchmakeWsUrl } from "../lib/api";
import { formatCountdown, loadLocalBlueprints } from "../lib/storage";
import { useDraggable } from "../lib/useDraggable";
import { validateFleet } from "../wasm/engine";

export interface LocalPveLaunchConfig {
  scenarioId: string;
  tpBudget: number;
  blueFleet: ShipBlueprintConfig[];
  redFleet: ShipBlueprintConfig[];
  campaignStageId?: string;
  campaignId?: string;
  sortieRosterIds?: string[];
  seed?: number;
  mapId?: string;
  timeScheduleId?: string;
}

interface LobbyPageProps {
  dict: TranslationDict;
  catalog: CatalogData;
  user: UserProfile | null;
  onOpenAccount: () => void;
  onStartLocalPve: (cfg: LocalPveLaunchConfig) => void;
  onStartTutorial: () => void;
  onEnterRoom: (roomId: string, password?: string) => void;
}

export const LobbyPage: React.FC<LobbyPageProps> = ({
  dict,
  catalog,
  user,
  onOpenAccount,
  onStartLocalPve,
  onStartTutorial,
  onEnterRoom,
}) => {
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [online, setOnline] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const skirmishScenarios = catalog.scenarios.filter(
    (s) => s.id !== "tutorial" && !s.id.startsWith("campaign_"),
  );
  const mapPresetOptions =
    catalog.map_presets && catalog.map_presets.length > 0
      ? catalog.map_presets.map((m) => m.id)
      : ["open_ocean", "shattered_archipelago", "twin_straits", "atoll_shoals", "coastal_fjord"];
  const timeScheduleOptions =
    catalog.time_schedules && catalog.time_schedules.length > 0
      ? catalog.time_schedules.map((t) => t.id)
      : ["default", "all_day", "dawn_to_day", "dusk_to_night", "midnight"];

  // Local PvE setup
  const [pveScenario, setPveScenario] = useState(skirmishScenarios[0]?.id ?? "meeting");
  const [pveMapId, setPveMapId] = useState("random");
  const [pveTimeScheduleId, setPveTimeScheduleId] = useState("default");
  const [pveTp, setPveTp] = useState(1000);
  const [pveBlueId, setPveBlueId] = useState("preset:rn_home_fleet");
  const [pveRedId, setPveRedId] = useState("preset:ijn_combined_fleet");

  // Create Room modal
  const [showCreate, setShowCreate] = useState(false);
  const [roomTitle, setRoomTitle] = useState("");
  const [roomScenario, setRoomScenario] = useState("meeting");
  const [roomMapId, setRoomMapId] = useState("random");
  const [roomTimeScheduleId, setRoomTimeScheduleId] = useState("default");
  const [roomTurnTimerId, setRoomTurnTimerId] = useState<TurnTimerId>("standard_90");
  const [roomTp, setRoomTp] = useState(1000);
  const [roomRanked, setRoomRanked] = useState(false);
  const [roomPassword, setRoomPassword] = useState("");
  const [roomPublic, setRoomPublic] = useState(true);
  const createBackdropDownRef = useRef(false);
  const createModalDrag = useDraggable<HTMLDivElement>({ resetKey: showCreate, margin: 8 });

  // Join by invite code
  const [inviteCode, setInviteCode] = useState("");
  const [joinPassword, setJoinPassword] = useState("");

  // Matchmaking
  const [queuing, setQueuing] = useState<"casual" | "ranked" | null>(null);
  const [queueExpiresAt, setQueueExpiresAt] = useState<number | null>(null);
  const [queueNotice, setQueueNotice] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const mmWsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const localBps = loadLocalBlueprints();

  const resolveFleet = (key: string): ShipBlueprintConfig[] => {
    if (key.startsWith("local:")) {
      const id = key.slice(6);
      const found = localBps.find((b) => b.id === id);
      if (found) return found.ships;
    }
    const presetId = key.startsWith("preset:") ? key.slice(7) : key;
    const p = catalog.presets.find((x) => x.id === presetId) ?? catalog.presets[0];
    return p.ships;
  };

  const fleetFitsBudget = (key: string, budget: number): boolean => {
    if (key.startsWith("local:")) {
      const id = key.slice(6);
      const found = localBps.find((b) => b.id === id);
      if (!found) return false;
      try {
        return validateFleet(found.ships, budget).ok;
      } catch {
        return false;
      }
    }
    const presetId = key.startsWith("preset:") ? key.slice(7) : key;
    const p = catalog.presets.find((x) => x.id === presetId);
    if (!p || p.tp_budget > budget) return false;
    try {
      return validateFleet(p.ships, budget).ok;
    } catch {
      return false;
    }
  };

  const handlePveTpChange = (nextTp: number) => {
    setPveTp(nextTp);
    const fittingPresets = catalog.presets.filter((p) => p.tp_budget <= nextTp);
    if (nextTp <= 600 && fittingPresets.length >= 2) {
      const km = fittingPresets.find((p) => p.id === "km_raider_squadron") ?? fittingPresets[0];
      const mn = fittingPresets.find((p) => p.id === "mn_force_de_raid") ?? fittingPresets[1];
      if (!fleetFitsBudget(pveBlueId, nextTp)) setPveBlueId(`preset:${km.id}`);
      if (!fleetFitsBudget(pveRedId, nextTp)) setPveRedId(`preset:${mn.id}`);
      return;
    }
    if (!fleetFitsBudget(pveBlueId, nextTp) && fittingPresets[0]) {
      setPveBlueId(`preset:${fittingPresets[0].id}`);
    }
    if (!fleetFitsBudget(pveRedId, nextTp)) {
      const redPick = fittingPresets[1] ?? fittingPresets[0];
      if (redPick) setPveRedId(`preset:${redPick.id}`);
    }
  };

  useEffect(() => {
    let active = true;
    api
      .listRooms()
      .then((res) => {
        if (!active) return;
        setRooms(res.rooms);
        setOnline(res.online);
      })
      .catch(() => {
        // silent initial fallback
      });

    let ws: WebSocket | null = null;
    try {
      ws = new WebSocket(lobbyWsUrl());
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(String(evt.data)) as LobbyServerMsg;
          if (msg.type === "rooms_update") {
            setRooms(msg.rooms);
            setOnline(msg.online);
          }
        } catch {
          // ignore
        }
      };
    } catch {
      // ignore
    }

    return () => {
      active = false;
      ws?.close();
    };
  }, [user?.id]);

  useEffect(() => {
    return () => {
      mmWsRef.current?.close();
    };
  }, []);

  const handleStartQueue = (mode: "casual" | "ranked") => {
    setError(null);
    setQueueNotice(null);
    if (!user) {
      onOpenAccount();
      return;
    }
    if (mode === "ranked" && user.is_guest) {
      setError(dict.rankedRequiresPasskey);
      return;
    }

    mmWsRef.current?.close();
    const ws = new WebSocket(matchmakeWsUrl());
    mmWsRef.current = ws;

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          type: "enqueue",
          mode,
          tp_budget: pveTp,
          scenarios: [pveScenario],
          fleet: resolveFleet(pveBlueId),
        }),
      );
      setQueuing(mode);
    };
    ws.onmessage = (evt) => {
      const msg = JSON.parse(String(evt.data)) as MatchmakerServerMsg;
      if (msg.type === "queued") {
        setQueueExpiresAt(msg.expires_at);
        setNowMs(Date.now());
      } else if (msg.type === "timed_out") {
        setQueuing(null);
        setQueueExpiresAt(null);
        setQueueNotice(dict.queueTimeoutNotice);
        ws.close();
      } else if (msg.type === "match_found") {
        setQueuing(null);
        setQueueExpiresAt(null);
        ws.close();
        onEnterRoom(msg.room_id);
      } else if (msg.type === "error") {
        setQueuing(null);
        setQueueExpiresAt(null);
        setError(translateError(dict, msg.message));
        ws.close();
      } else if (msg.type === "cancelled") {
        setQueuing(null);
        setQueueExpiresAt(null);
      }
    };
    ws.onerror = () => {
      setQueuing(null);
      setQueueExpiresAt(null);
      setError(dict.matchmakerConnectionError);
    };
  };

  const handleCancelQueue = () => {
    if (mmWsRef.current && mmWsRef.current.readyState === WebSocket.OPEN) {
      mmWsRef.current.send(JSON.stringify({ type: "cancel" }));
    }
    mmWsRef.current?.close();
    setQueuing(null);
    setQueueExpiresAt(null);
  };

  const handleCreateRoom = async () => {
    setError(null);
    if (!user) {
      onOpenAccount();
      return;
    }
    try {
      const res = await api.createRoom({
        title: roomTitle.trim() || `${user.display_name} · ${dict.scenarios[roomScenario] ?? roomScenario}`,
        scenario_id: roomScenario,
        map_id: roomMapId,
        time_schedule_id: roomTimeScheduleId,
        turn_timer_id: roomRanked ? "standard_90" : roomTurnTimerId,
        tp_budget: roomTp,
        is_ranked: roomRanked,
        password: roomPassword || undefined,
        is_public: roomPublic,
      });
      setShowCreate(false);
      onEnterRoom(res.room_id, roomPassword || undefined);
    } catch (err) {
      setError(translateError(dict, err instanceof Error ? err.message : String(err)));
    }
  };

  const [disbandingId, setDisbandingId] = useState<string | null>(null);

  const handleDisbandRoom = async (targetRoomId: string) => {
    setError(null);
    setDisbandingId(targetRoomId);
    try {
      await api.disbandRoom(targetRoomId);
      setRooms((prev) => prev.filter((x) => x.room_id !== targetRoomId));
    } catch (err) {
      setError(translateError(dict, err instanceof Error ? err.message : String(err)));
    } finally {
      setDisbandingId(null);
    }
  };

  const handleJoinByCode = async () => {
    setError(null);
    const code = inviteCode.trim().toUpperCase();
    if (!code) return;
    try {
      const res = await api.lookupInvite(code);
      onEnterRoom(res.room_id, joinPassword || undefined);
    } catch (err) {
      setError(translateError(dict, err instanceof Error ? err.message : String(err)));
    }
  };

  return (
    <div className="page-container">
      {error && <div className="alert alert-error">{dict.errorPrefix}{error}</div>}

      <section
        className="card"
        style={{
          marginBottom: 16,
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          background: "linear-gradient(120deg, var(--eu-surface) 0%, var(--eu-surface-3) 100%)",
          color: "var(--eu-ink)",
          borderColor: "var(--eu-accent)",
        }}
      >
        <div style={{ flex: "1 1 320px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
            <h2 className="card-title" style={{ color: "var(--eu-accent)", margin: 0 }}>
              {dict.tutorialBannerTitle}
            </h2>
            <span className="badge badge-green">10</span>
          </div>
          <p style={{ fontSize: 13, color: "var(--eu-muted)", margin: 0 }}>
            {dict.tutorialBannerDesc}
          </p>
        </div>
        <button
          className="btn btn-primary"
          data-hint-title={dict.tutorialBannerTitle}
          data-hint={dict.uiHints.tutorialStart}
          data-hint-pos="left"
          onClick={onStartTutorial}
        >
          {dict.tutorialStartBtn}
        </button>
      </section>

      <div className="grid-2" style={{ marginBottom: 16 }}>
        {/* Local PvE */}
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">{dict.localPveTitle}</h2>
            <span className="badge badge-green">Wasm</span>
          </div>
          <p style={{ fontSize: 13, color: "var(--eu-muted)", marginTop: 0 }}>{dict.localPveDesc}</p>

          <div className="grid-2">
            <div
              className="field"
              data-hint-title={dict.scenarioLabel}
              data-hint={buildSelectHint(
                dict.scenarioLabel,
                ["meeting", "convoy", "breakthrough", "sea_control"] as const,
                (pveScenario as "meeting" | "convoy" | "breakthrough" | "sea_control"),
                dict.scenarios,
                dict.actionHints.scenarios,
              )}
              data-hint-pos="top"
            >
              <label className="label">{dict.scenarioLabel}</label>
              <select
                className="select"
                value={pveScenario}
                onChange={(e) => setPveScenario(e.target.value)}
              >
                {skirmishScenarios.map((s) => (
                  <option key={s.id} value={s.id}>
                    {dict.scenarios[s.id] ?? s.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="label">{dict.tpBudgetLabel}</label>
              <select
                className="select"
                value={pveTp}
                onChange={(e) => handlePveTpChange(Number(e.target.value))}
              >
                <option value={600}>600 TP</option>
                <option value={1000}>1000 TP</option>
                <option value={1500}>1500 TP</option>
              </select>
            </div>
          </div>

          <div className="grid-2">
            <div className="field">
              <label className="label">{dict.playerFleetLabel}</label>
              <select
                className="select"
                value={pveBlueId}
                onChange={(e) => setPveBlueId(e.target.value)}
              >
                {catalog.presets.map((p) => (
                  <option
                    key={p.id}
                    value={`preset:${p.id}`}
                    disabled={p.tp_budget > pveTp}
                  >
                    {dict.presets[p.id] ?? p.id}
                  </option>
                ))}
                {localBps.map((b) => (
                  <option
                    key={b.id}
                    value={`local:${b.id}`}
                    disabled={b.tp_budget > pveTp}
                  >
                    [{dict.localTag}] {b.name} ({b.tp_budget} {dict.tpUnit})
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="label">{dict.enemyFleetLabel}</label>
              <select
                className="select"
                value={pveRedId}
                onChange={(e) => setPveRedId(e.target.value)}
              >
                {catalog.presets.map((p) => (
                  <option
                    key={p.id}
                    value={`preset:${p.id}`}
                    disabled={p.tp_budget > pveTp}
                  >
                    {dict.presets[p.id] ?? p.id}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid-2">
            <div
              className="field"
              data-hint-title={dict.mapLabel}
              data-hint={buildSelectHint(
                dict.mapLabel,
                ["random", ...mapPresetOptions],
                pveMapId,
                dict.mapPresets,
                dict.mapPresetHints,
              )}
              data-hint-pos="top"
            >
              <label className="label">{dict.mapLabel}</label>
              <select
                className="select"
                value={pveMapId}
                onChange={(e) => setPveMapId(e.target.value)}
              >
                <option value="random">{dict.mapPresets.random ?? "Random"}</option>
                {mapPresetOptions.map((id) => (
                  <option key={id} value={id}>
                    {dict.mapPresets[id] ?? id}
                  </option>
                ))}
              </select>
            </div>
            <div
              className="field"
              data-hint-title={dict.timeScheduleLabel}
              data-hint={buildSelectHint(
                dict.timeScheduleLabel,
                timeScheduleOptions,
                pveTimeScheduleId,
                dict.timeSchedules,
                dict.timeScheduleHints,
              )}
              data-hint-pos="top"
            >
              <label className="label">{dict.timeScheduleLabel}</label>
              <select
                className="select"
                value={pveTimeScheduleId}
                onChange={(e) => setPveTimeScheduleId(e.target.value)}
              >
                {timeScheduleOptions.map((id) => (
                  <option key={id} value={id}>
                    {dict.timeSchedules[id] ?? id}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <button
            className="btn btn-primary"
            data-hint-title={dict.startPveBtn}
            data-hint={dict.uiHints.startPve}
            data-hint-pos="top"
            onClick={() =>
              onStartLocalPve({
                scenarioId: pveScenario,
                tpBudget: pveTp,
                blueFleet: resolveFleet(pveBlueId),
                redFleet: resolveFleet(pveRedId),
                mapId: pveMapId,
                timeScheduleId: pveTimeScheduleId,
              })
            }
          >
            {dict.startPveBtn}
          </button>
        </section>

        {/* Quick Matchmaking */}
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">{dict.matchmakingTitle}</h2>
            <span className="badge badge-navy">PvP</span>
          </div>

          <div className="field">
            <label className="label">{dict.joinByCodeLabel}</label>
            <div className="row">
              <input
                className="input mono"
                style={{ flex: 1, textTransform: "uppercase" }}
                placeholder="ABC123"
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
                maxLength={8}
              />
              <input
                className="input"
                style={{ width: 170 }}
                type="password"
                placeholder={dict.roomPasswordLabel}
                value={joinPassword}
                onChange={(e) => setJoinPassword(e.target.value)}
              />
              <button
                className="btn btn-navy"
                data-hint-title={dict.joinBtn}
                data-hint={dict.uiHints.joinByCode}
                data-hint-pos="top"
                onClick={handleJoinByCode}
              >
                {dict.joinBtn}
              </button>
            </div>
          </div>

          {queueNotice && (
            <div className="alert alert-warn" style={{ marginTop: 10, marginBottom: 8 }}>
              {queueNotice}
            </div>
          )}

          {queuing ? (
            <div className="alert alert-warn between">
              <span>
                {dict.queuingStatus} ({queuing === "ranked" ? dict.rankedBadge : dict.casualBadge})
                {queueExpiresAt !== null && (
                  <>
                    {" "}
                    <span className="badge badge-navy mono">
                      {formatCountdown(queueExpiresAt, nowMs)}
                    </span>
                  </>
                )}
              </span>
              <button className="btn btn-sm btn-danger" onClick={handleCancelQueue}>
                {dict.cancelQueueBtn}
              </button>
            </div>
          ) : (
            <div className="row" style={{ marginTop: 14 }}>
              <button
                className="btn btn-navy"
                onClick={() => handleStartQueue("casual")}
                data-hint-title={dict.casualQueueBtn}
                data-hint={dict.actionHints.casualQueue}
                data-hint-pos="top"
              >
                {dict.casualQueueBtn}
              </button>
              <button
                className="btn btn-primary"
                onClick={() => handleStartQueue("ranked")}
                data-hint-title={dict.rankedQueueBtn}
                data-hint={
                  user?.is_guest
                    ? `${dict.actionHints.rankedQueue}\n⚠ ${dict.rankedRequiresPasskey}`
                    : dict.actionHints.rankedQueue
                }
                data-hint-pos="top"
              >
                {dict.rankedQueueBtn}
              </button>
            </div>
          )}

          {(!user || user.is_guest) && (
            <p style={{ fontSize: 12, color: "var(--eu-muted)", marginTop: 10 }}>
              {dict.rankedRequiresPasskey}
            </p>
          )}
        </section>
      </div>

      {/* Public Rooms Table */}
      <section className="card">
        <div className="card-header">
          <div className="row">
            <h2 className="card-title">{dict.publicRoomsTitle}</h2>
            <span className="badge badge-fog">
              {dict.onlineCountLabel}: {online}
            </span>
          </div>
          <button
            className="btn btn-primary btn-sm"
            data-hint-title={dict.createRoomBtn}
            data-hint={dict.uiHints.createRoom}
            data-hint-pos="left"
            onClick={() => (user ? setShowCreate(true) : onOpenAccount())}
          >
            {dict.createRoomBtn}
          </button>
        </div>

        {rooms.length === 0 ? (
          <div style={{ padding: 20, textAlign: "center", color: "var(--eu-muted)", fontSize: 13 }}>
            {dict.noRoomsMsg}
          </div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>{dict.roomTitleLabel}</th>
                  <th>{dict.scenarioLabel}</th>
                  <th>{dict.tpUnit}</th>
                  <th>{dict.inviteCodeLabel}</th>
                  <th>{dict.statusCol}</th>
                  <th>{dict.actionCol}</th>
                </tr>
              </thead>
              <tbody>
                {rooms.map((r) => (
                  <tr key={r.room_id}>
                    <td>
                      <strong>{r.title}</strong>{" "}
                      <span style={{ color: "var(--eu-muted)", fontSize: 11 }}>({r.host_name})</span>
                    </td>
                    <td>
                      <div>{dict.scenarios[r.scenario_id] ?? r.scenario_id}</div>
                      {r.map_id && (
                        <span className="map-meta-pill">
                          {dict.mapPresets[r.map_id] ?? r.map_id}
                        </span>
                      )}
                    </td>
                    <td className="mono">{r.tp_budget}</td>
                    <td className="mono">{r.invite_code}</td>
                    <td>
                      <span className={`badge ${r.status === "waiting" ? "badge-green" : "badge-brass"}`}>
                        {r.status === "waiting" ? dict.waitingBadge : dict.activeBadge}
                      </span>{" "}
                      <span className="badge badge-brass mono">
                        <PixelIcon name="timer" size={10} /> {dict.turnTimerShort[r.turn_timer_id ?? "standard_90"]}
                      </span>{" "}
                      {r.status === "waiting" && r.expires_at != null && (
                        <>
                          <span
                            className={`badge mono ${
                              r.expires_at - nowMs <= 30_000 ? "badge-crimson" : "badge-navy"
                            }`}
                          >
                            {formatCountdown(r.expires_at, nowMs)}
                          </span>{" "}
                        </>
                      )}
                      <span className={`badge ${r.is_ranked ? "badge-crimson" : "badge-fog"}`}>
                        {r.is_ranked ? dict.rankedBadge : dict.casualBadge}
                      </span>{" "}
                      {r.has_password && <span className="badge badge-navy">{dict.lockedBadge}</span>}{" "}
                      {r.is_public === false && <span className="badge badge-fog">{dict.privateBadge}</span>}
                    </td>
                    <td>
                      <div className="row" style={{ gap: 6 }}>
                        <button
                          className="btn btn-sm btn-navy"
                          onClick={() => {
                            if (!user) {
                              onOpenAccount();
                              return;
                            }
                            if (r.has_password) {
                              const pwd = window.prompt(dict.roomPasswordLabel) ?? "";
                              onEnterRoom(r.room_id, pwd);
                            } else {
                              onEnterRoom(r.room_id);
                            }
                          }}
                        >
                          {dict.joinBtn} ({r.players_count}/2)
                        </button>
                        {user && r.host_user_id === user.id && r.status === "waiting" && (
                          <button
                            className="btn btn-sm btn-danger"
                            disabled={disbandingId === r.room_id}
                            onClick={() => void handleDisbandRoom(r.room_id)}
                          >
                            {dict.disbandRoomBtn}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {showCreate && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => {
            createBackdropDownRef.current = e.target === e.currentTarget;
          }}
          onClick={(e) => {
            if (createBackdropDownRef.current && e.target === e.currentTarget) {
              setShowCreate(false);
            }
            createBackdropDownRef.current = false;
          }}
        >
          <div
            ref={createModalDrag.elementRef}
            className="card modal-card"
            style={createModalDrag.style}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className={`card-header draggable-handle${createModalDrag.isDragging ? " dragging" : ""}`}
              {...createModalDrag.handleProps}
            >
              <div className="row" style={{ gap: 4 }}>
                <span className="drag-grip" aria-hidden="true">⋮⋮</span>
                <h3 className="card-title">{dict.createRoomBtn}</h3>
              </div>
              <button className="btn btn-sm" onClick={() => setShowCreate(false)}>
                {dict.close}
              </button>
            </div>
            {error && (
              <div className="alert alert-error" style={{ marginBottom: 10 }}>
                {dict.errorPrefix}{error}
              </div>
            )}
            <div className="field">
              <label className="label">{dict.roomTitleLabel}</label>
              <input
                className="input"
                value={roomTitle}
                onChange={(e) => setRoomTitle(e.target.value)}
                maxLength={40}
              />
            </div>
            <div className="grid-2">
              <div
                className="field"
                data-hint-title={dict.scenarioLabel}
                data-hint={buildSelectHint(
                  dict.scenarioLabel,
                  ["meeting", "convoy", "breakthrough", "sea_control"] as const,
                  (roomScenario as "meeting" | "convoy" | "breakthrough" | "sea_control"),
                  dict.scenarios,
                  dict.actionHints.scenarios,
                )}
                data-hint-pos="top"
              >
                <label className="label">{dict.scenarioLabel}</label>
                <select
                  className="select"
                  value={roomScenario}
                  onChange={(e) => setRoomScenario(e.target.value)}
                >
                  {skirmishScenarios.map((s) => (
                    <option key={s.id} value={s.id}>
                      {dict.scenarios[s.id] ?? s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="label">{dict.tpBudgetLabel}</label>
                <select
                  className="select"
                  value={roomTp}
                  onChange={(e) => setRoomTp(Number(e.target.value))}
                >
                  <option value={600}>600 TP</option>
                  <option value={1000}>1000 TP</option>
                  <option value={1500}>1500 TP</option>
                </select>
              </div>
            </div>
            <div className="grid-2">
              <div
                className="field"
                data-hint-title={dict.mapLabel}
                data-hint={buildSelectHint(
                  dict.mapLabel,
                  ["random", ...mapPresetOptions],
                  roomMapId,
                  dict.mapPresets,
                  dict.mapPresetHints,
                )}
                data-hint-pos="top"
              >
                <label className="label">{dict.mapLabel}</label>
                <select
                  className="select"
                  value={roomMapId}
                  onChange={(e) => setRoomMapId(e.target.value)}
                >
                  <option value="random">{dict.mapPresets.random ?? "Random"}</option>
                  {mapPresetOptions.map((id) => (
                    <option key={id} value={id}>
                      {dict.mapPresets[id] ?? id}
                    </option>
                  ))}
                </select>
              </div>
              <div
                className="field"
                data-hint-title={dict.timeScheduleLabel}
                data-hint={buildSelectHint(
                  dict.timeScheduleLabel,
                  timeScheduleOptions,
                  roomTimeScheduleId,
                  dict.timeSchedules,
                  dict.timeScheduleHints,
                )}
                data-hint-pos="top"
              >
                <label className="label">{dict.timeScheduleLabel}</label>
                <select
                  className="select"
                  value={roomTimeScheduleId}
                  onChange={(e) => setRoomTimeScheduleId(e.target.value)}
                >
                  {timeScheduleOptions.map((id) => (
                    <option key={id} value={id}>
                      {dict.timeSchedules[id] ?? id}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid-2">
              <div
                className="field"
                data-hint-title={dict.turnTimerLabel}
                data-hint={buildSelectHint(
                  dict.turnTimerLabel,
                  TURN_TIMER_IDS,
                  roomRanked ? "standard_90" : roomTurnTimerId,
                  dict.turnTimers,
                  dict.turnTimerHints,
                )}
                data-hint-pos="top"
              >
                <label className="label">{dict.turnTimerLabel}</label>
                <select
                  className="select"
                  disabled={roomRanked}
                  value={roomRanked ? "standard_90" : roomTurnTimerId}
                  onChange={(e) => setRoomTurnTimerId(e.target.value as TurnTimerId)}
                >
                  {TURN_TIMER_IDS.map((id) => (
                    <option key={id} value={id}>
                      {dict.turnTimers[id]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="label">{dict.roomPasswordLabel}</label>
                <input
                  className="input"
                  type="password"
                  disabled={roomRanked}
                  value={roomRanked ? "" : roomPassword}
                  onChange={(e) => setRoomPassword(e.target.value)}
                />
              </div>
            </div>
            <div className="row" style={{ marginBottom: 14 }}>
              <label className="row" style={{ fontSize: 13, cursor: roomRanked ? "not-allowed" : "pointer" }}>
                <input
                  type="checkbox"
                  checked={roomRanked ? true : roomPublic}
                  disabled={roomRanked}
                  onChange={(e) => setRoomPublic(e.target.checked)}
                />
                {dict.roomPublicLabel}
              </label>
              <label className="row" style={{ fontSize: 13, cursor: user?.is_guest ? "not-allowed" : "pointer" }}>
                <input
                  type="checkbox"
                  checked={roomRanked}
                  disabled={!user || user.is_guest}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setRoomRanked(checked);
                    if (checked) {
                      setRoomPublic(true);
                      setRoomPassword("");
                      setRoomTurnTimerId("standard_90");
                    }
                  }}
                />
                {dict.rankedBadge}
              </label>
            </div>
            <div className="row">
              <button className="btn btn-primary" onClick={handleCreateRoom}>
                {dict.confirm}
              </button>
              <button className="btn" onClick={() => setShowCreate(false)}>
                {dict.cancel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
