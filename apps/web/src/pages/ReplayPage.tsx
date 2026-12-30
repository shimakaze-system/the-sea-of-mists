import React, { useEffect, useRef, useState } from "react";
import type { GodView, PlayerView, ReplayArchive } from "@som/protocol";
import { HexCanvas, type CursorTooltipContext, type GunSalvoVfx } from "../canvas/HexCanvas";
import { collectVisibleTorpedoes, normalizeGodTorpedoes } from "../canvas/tacticalPreview";
import { PixelIcon } from "../components/PixelIcon";
import { translateError, type TranslationDict } from "../i18n";
import { interpolate } from "../i18n/format";
import { api } from "../lib/api";
import type { EvaTheme } from "../lib/evaTheme";
import { buildReplayFrames, type ReplayFrame } from "../lib/replayBuilder";

interface ReplayPageProps {
  dict: TranslationDict;
  evaTheme?: EvaTheme;
  initialMatchId?: string;
}

export const ReplayPage: React.FC<ReplayPageProps> = ({ dict, evaTheme = "modern", initialMatchId }) => {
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
        const attackerSide = frame.god.ships.find((s) => s.id === p.attacker_id)?.side;
        const mySide = perspective === "red" ? 1 : 0;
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
          attackerIsMine: attackerSide !== undefined ? attackerSide === mySide : perspective !== "red",
          spawnTimeMs: now,
        });
      }
    }
    if (added.length > 0) {
      setSalvoVfx((prev) => [...prev.filter((x) => now - x.spawnTimeMs < 1100), ...added]);
    }
  }, [frameIdx, frame, frames, perspective]);

  const renderReplayCursorTooltip = (ctx: CursorTooltipContext) => {
    if (ctx.kind === "flight") {
      const typeKey: "floatplane" | "cv_recon" | "cv_fighter" | "cv_torpedo" = ctx.isFloatplane
        ? "floatplane"
        : ctx.aircraftKind === "Fighter"
          ? "cv_fighter"
          : ctx.aircraftKind === "Torpedo"
            ? "cv_torpedo"
            : "cv_recon";
      return (
        <div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 3 }}>
            <span style={{ fontWeight: 800, color: ctx.isEnemy ? "#FCA5A5" : "#7DD3FC", display: "inline-flex", alignItems: "center", gap: 4 }}>
              <PixelIcon name="plane" size={11} /> {dict.aircraftTypeNames[typeKey]} #{ctx.flightId}
            </span>
            <span style={{ fontSize: 9.5, fontWeight: 700, color: ctx.isEnemy ? "#FECACA" : "#BAE6FD" }}>
              {ctx.isEnemy ? dict.aircraftTooltipMeta.enemySide : dict.aircraftTooltipMeta.friendlySide}
            </span>
          </div>
          <div style={{ fontSize: 10.5, fontFamily: "var(--font-mono)", color: "#E2E8F0", marginBottom: 3 }}>
            {ctx.missionTag ? `${dict.aircraftTooltipMeta.missionLabel}: ${ctx.missionTag} · ` : ""}
            {dict.aircraftTooltipMeta.strengthLabel}: {ctx.strength}/{ctx.maxStrength}
            {ctx.enduranceTurns !== undefined ? ` · ${dict.aircraftTooltipMeta.enduranceLabel}: ${ctx.enduranceTurns}T` : ""}
          </div>
          <div style={{ fontSize: 10.5, color: "#CBD5E1" }}>{dict.aircraftTypeEffects[typeKey]}</div>
        </div>
      );
    }
    if (ctx.kind === "terrain") {
      return (
        <div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, marginBottom: 2 }}>
            <span style={{ fontWeight: 800, color: "#FFE28A" }}>{dict.terrain[ctx.terrain] ?? ctx.terrain}</span>
            <span style={{ fontSize: 10, fontFamily: "var(--font-mono)", color: "#94A3B8" }}>
              ({ctx.hex.q}, {ctx.hex.r})
            </span>
          </div>
          <div style={{ fontSize: 10.5, color: "#E2E8F0" }}>{dict.terrainEffects[ctx.terrain]}</div>
          {ctx.inSquall && (
            <div style={{ marginTop: 3, fontSize: 10, color: "#7DD3FC" }}>
              ⛆ {dict.terrainOverlayEffects.squall}
            </div>
          )}
          {ctx.smokeDensity && (
            <div style={{ marginTop: 2, fontSize: 10, color: "#CBD5E1" }}>
              ≡ {ctx.smokeDensity === "Dense" ? dict.terrainOverlayEffects.smokeHeavy : dict.terrainOverlayEffects.smokeLight}
            </div>
          )}
        </div>
      );
    }
    if (ctx.kind === "illumination_zone") {
      return (
        <div>
          <div style={{ fontWeight: 800, color: "#FFE27A", marginBottom: 2, display: "inline-flex", alignItems: "center", gap: 4 }}>
            <PixelIcon name="sun" size={11} /> {dict.illumZoneTooltipTitle}
          </div>
          <div style={{ fontSize: 10.5, color: "#E2E8F0" }}>
            {interpolate(dict.illumZoneTooltipBody, {
              radius: ctx.zone.radius,
              turns: ctx.zone.turns_left,
            })}
          </div>
        </div>
      );
    }
    if (ctx.kind === "searchlight_beam") {
      const bearing = dict.bearings12[String(ctx.beam.dir)] ?? String(ctx.beam.dir);
      return (
        <div>
          <div style={{ fontWeight: 800, color: "#FFF0A8", marginBottom: 2 }}>
            ✦ {dict.illumBeamTooltipTitle}
          </div>
          <div style={{ fontSize: 10.5, color: "#E2E8F0" }}>
            {interpolate(dict.illumBeamTooltipBody, {
              bearing,
              range: ctx.beam.range_hex,
            })}
          </div>
        </div>
      );
    }
    return null;
  };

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
                try {
                  if (f.size > 10 * 1024 * 1024) {
                    throw new Error("file_too_large");
                  }
                  const parsed = JSON.parse(await f.text()) as ReplayArchive;
                  setError(null);
                  loadArchive(parsed);
                } catch (err) {
                  setError(translateError(dict, err instanceof Error ? err.message : String(err)));
                } finally {
                  e.target.value = "";
                }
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
            {frame && (() => {
              const blueVp = perspective === "god" ? frame.god.vp[0] : perspective === "blue" ? frame.blue.vp : frame.red.enemy_vp;
              const redVp = perspective === "god" ? frame.god.vp[1] : perspective === "blue" ? frame.blue.enemy_vp : frame.red.vp;
              const b0 = perspective === "god" ? frame.god.vp_breakdowns?.[0] : perspective === "blue" ? frame.blue.vp_breakdown : frame.red.enemy_vp_breakdown;
              const b1 = perspective === "god" ? frame.god.vp_breakdowns?.[1] : perspective === "blue" ? frame.blue.enemy_vp_breakdown : frame.red.vp_breakdown;
              const summary = (label: string, b: typeof b0) =>
                b
                  ? `${label}: ${dict.vpObjectiveRow} ${b.objective_vp} · ${dict.vpSunkRow} ${b.sunk_vp}${b.crippled_vp > 0 ? ` · ${dict.vpCrippledRow} ${b.crippled_vp}` : ""}`
                  : "";
              return (
                <span
                  className="vp-meter"
                  style={{ cursor: "help" }}
                  data-hint-title={dict.vpBreakdownTitle}
                  data-hint={b0 && b1 ? `${summary(dict.viewBlue, b0)}\n${summary(dict.viewRed, b1)}` : dict.uiHints.vp}
                  data-hint-pos="bottom"
                >
                  <span className="vp-side friendly">
                    <span className="vp-side-tag">{dict.viewBlue}</span>
                    <span className={`vp-side-score${blueVp > redVp ? " leading" : ""}`}>{blueVp}</span>
                  </span>
                  <span className="vp-center-badge">{dict.vpLabel}</span>
                  <span className="vp-side enemy">
                    <span className={`vp-side-score${redVp > blueVp ? " leading" : ""}`}>{redVp}</span>
                    <span className="vp-side-tag">{dict.viewRed}</span>
                  </span>
                </span>
              );
            })()}
          </div>
        )}
      </div>

      {!frame ? (
        <div className="card" style={{ textAlign: "center", padding: 36, color: "var(--eu-muted)" }}>
          {dict.noReplayLoaded}
        </div>
      ) : (
        <div className="canvas-frame">
          {perspective === "god" ? (
            <HexCanvas
              evaTheme={evaTheme}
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
              starShellZones={frame.god.star_shell_zones}
              searchlightBeams={frame.god.searchlight_beams}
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
              windStrength={frame.god.wind_strength}
              timeOfDay={frame.god.time_of_day}
              terrainCells={frame.god.terrain_cells}
              squallCells={frame.god.squall_cells}
              minimapLabel={dict.minimapTitle}
              windCompassLabel={dict.windLabel}
              minimapHint={dict.uiHints.minimapToggle}
              zoomInHint={dict.uiHints.zoomIn}
              zoomOutHint={dict.uiHints.zoomOut}
              zoomFitHint={dict.uiHints.zoomFit}
              zoomResetLabel={dict.zoomResetBtn}
              renderCursorTooltip={renderReplayCursorTooltip}
            />
          ) : (
            <HexCanvas
              evaTheme={evaTheme}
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
              enemyFlights={(perspective === "blue" ? frame.blue : frame.red).spotted_enemy_flights ?? []}
              smokeCells={(perspective === "blue" ? frame.blue : frame.red).smoke_cells}
              starShellZones={(perspective === "blue" ? frame.blue : frame.red).star_shell_zones}
              searchlightBeams={(perspective === "blue" ? frame.blue : frame.red).searchlight_beams}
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
              windStrength={(perspective === "blue" ? frame.blue : frame.red).wind_strength}
              timeOfDay={(perspective === "blue" ? frame.blue : frame.red).time_of_day}
              terrainCells={(perspective === "blue" ? frame.blue : frame.red).terrain_cells}
              squallCells={(perspective === "blue" ? frame.blue : frame.red).squall_cells}
              minimapLabel={dict.minimapTitle}
              windCompassLabel={dict.windLabel}
              minimapHint={dict.uiHints.minimapToggle}
              zoomInHint={dict.uiHints.zoomIn}
              zoomOutHint={dict.uiHints.zoomOut}
              zoomFitHint={dict.uiHints.zoomFit}
              zoomResetLabel={dict.zoomResetBtn}
              renderCursorTooltip={renderReplayCursorTooltip}
            />
          )}
        </div>
      )}
    </div>
  );
};

