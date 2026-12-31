import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  BLUEPRINT_SCHEMA_VERSION,
  type ArmorScheme,
  type CampaignDef,
  type CampaignStageDef,
  type CatalogData,
  type CvAirWingConfig,
  type HullDef,
  type PropulsionPackage,
  type SecondaryPackage,
  type ShipBlueprintConfig,
  type TorpedoPackage,
} from "@som/protocol";
import { ShipPixelPortrait } from "../components/ShipPixelPortrait";
import type { TranslationDict } from "../i18n";
import {
  checkCampaignEquipmentPermission,
  getAllowedHullsForNewCampaignShip,
  isCampaignStageUnlocked,
  loadCampaignProgress,
  loadCampaignStageFleet,
  resetCampaignProgress,
  resetCampaignStageFleet,
  saveCampaignStageFleet,
  type CampaignProgressMap,
} from "../lib/campaign";
import {
  buildShimakazeLockedBlueprint,
  canTriggerShimakazeInCampaign,
  checkEquipmentCompatibility,
  formatRefitValidationError,
  getAllowedPropulsionPackages,
  getAllowedSecondaryPackages,
  getAllowedTorpedoPackages,
  getCvAirWingCapacity,
  matchShimakazeEasterEggName,
  sanitizeShipPatch,
} from "../lib/refitHelper";
import { validateCampaignFleet, validateShip } from "../wasm/engine";
import type { LocalPveLaunchConfig } from "./LobbyPage";

interface CampaignPageProps {
  dict: TranslationDict;
  catalog: CatalogData;
  initialStageId?: string;
  onSelectStageUrl: (stageId: string) => void;
  onLaunchCampaign: (cfg: LocalPveLaunchConfig) => void;
}

function makeNewCampaignShip(hull: HullDef, index: number, flagship: boolean): ShipBlueprintConfig {
  return {
    schema_version: BLUEPRINT_SCHEMA_VERSION,
    name: `${hull.ship_class}-${index + 1}`,
    hull_id: hull.id,
    main_gun_override: null,
    secondary_package: "Stock",
    torpedo_package: "Stock",
    propulsion_package: "Stock",
    cv_air_wing:
      hull.ship_class === "CV"
        ? {
            recon: hull.carrier_recon_flights,
            fighter: hull.carrier_fighter_flights,
            torpedo: hull.carrier_torpedo_flights,
          }
        : null,
    belt_delta_mm: 0,
    deck_delta_mm: 0,
    turret_delta_mm: 0,
    tds_level: hull.stock_tds_level ?? 0,
    armor_scheme: "AllOrNothing",
    equipment_ids: [],
    flagship,
    campaign_slot_id: null,
  };
}

export const CampaignPage: React.FC<CampaignPageProps> = ({
  dict,
  catalog,
  initialStageId,
  onSelectStageUrl,
  onLaunchCampaign,
}) => {
  const campaigns: CampaignDef[] = catalog.campaigns ?? [];
  const allStages: CampaignStageDef[] = catalog.campaign_stages ?? [];

  const [progress, setProgress] = useState<CampaignProgressMap>(() => loadCampaignProgress());
  const [confirmResetProgress, setConfirmResetProgress] = useState(false);

  const initialStage =
    allStages.find((s) => s.id === initialStageId) ?? allStages[0] ?? null;

  const [selectedCampaignId, setSelectedCampaignId] = useState<string>(
    initialStage?.campaign_id ?? campaigns[0]?.id ?? "",
  );
  const [selectedStageId, setSelectedStageId] = useState<string>(initialStage?.id ?? "");
  const [ships, setShips] = useState<ShipBlueprintConfig[]>(() =>
    initialStage ? loadCampaignStageFleet(initialStage) : [],
  );
  const [selectedIdx, setSelectedIdx] = useState<number>(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isComposingRef = useRef(false);

  useEffect(() => {
    if (!initialStageId) return;
    const target = allStages.find((s) => s.id === initialStageId);
    if (!target) return;
    setSelectedCampaignId(target.campaign_id);
    setSelectedStageId(target.id);
    setShips(loadCampaignStageFleet(target));
    setSelectedIdx(0);
    setNotice(null);
    setError(null);
  }, [initialStageId]);

  const seriesStages = useMemo(
    () =>
      allStages
        .filter((s) => s.campaign_id === selectedCampaignId)
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)),
    [allStages, selectedCampaignId],
  );

  const selectedStage = useMemo(
    () =>
      seriesStages.find((s) => s.id === selectedStageId) ??
      allStages.find((s) => s.id === selectedStageId) ??
      seriesStages[0] ??
      null,
    [seriesStages, allStages, selectedStageId],
  );

  const selectedCampaign = useMemo(
    () => campaigns.find((c) => c.id === selectedCampaignId) ?? campaigns[0] ?? null,
    [campaigns, selectedCampaignId],
  );

  const clearedCount = useMemo(
    () => seriesStages.filter((s) => Boolean(progress[s.id]?.completed)).length,
    [seriesStages, progress],
  );

  useEffect(() => {
    if (!selectedStage) return;
    saveCampaignStageFleet(selectedStage.id, ships);
  }, [selectedStage, ships]);

  const sortedGuns = useMemo(
    () => [...catalog.guns].sort((a, b) => b.caliber_mm - a.caliber_mm || a.id.localeCompare(b.id)),
    [catalog.guns],
  );

  const allowedNewHulls = useMemo(
    () => (selectedStage ? getAllowedHullsForNewCampaignShip(catalog.hulls, selectedStage.rules) : []),
    [catalog.hulls, selectedStage],
  );

  const allWarshipHulls = useMemo(
    () =>
      catalog.hulls
        .filter((h) => h.ship_class !== "Merchant" && !h.hidden)
        .sort((a, b) => a.ship_class.localeCompare(b.ship_class) || a.id.localeCompare(b.id)),
    [catalog.hulls],
  );

  const campaignValidation = useMemo(
    () =>
      selectedStage && ships.length > 0
        ? validateCampaignFleet(selectedStage.id, ships)
        : { ok: false, message: dict.campaignNoStage },
    [selectedStage, ships, dict.campaignNoStage],
  );

  const selectedShip = ships[selectedIdx] ?? null;
  const selectedSlot = useMemo(() => {
    if (!selectedStage || !selectedShip?.campaign_slot_id) return null;
    return (
      selectedStage.initial_blue_fleet.find((sl) => sl.slot_id === selectedShip.campaign_slot_id) ??
      null
    );
  }, [selectedStage, selectedShip]);
  const isNewShip = Boolean(selectedShip && !selectedShip.campaign_slot_id);
  const isLockedFitting = Boolean(selectedSlot?.locked_fitting);

  const selectedHull = selectedShip
    ? catalog.hulls.find((h) => h.id === selectedShip.hull_id) ?? catalog.hulls[0]
    : null;
  const selectedRedline = selectedHull
    ? catalog.redlines.find((r) => r.ship_class === selectedHull.ship_class) ?? null
    : null;
  const selectedValidation = useMemo(
    () => (selectedShip ? validateShip(selectedShip) : null),
    [selectedShip],
  );

  const compatibleMainGuns = useMemo(() => {
    if (!selectedHull || !selectedRedline) return [];
    const hasTurrets = selectedHull.fore_turrets + selectedHull.aft_turrets > 0;
    if (!hasTurrets || selectedHull.ship_class === "Merchant") {
      return sortedGuns.filter((g) => g.id === selectedHull.main_gun_id);
    }
    return sortedGuns.filter((g) => {
      if (g.id === selectedHull.main_gun_id) return true;
      if (g.hidden) return false;
      const nationOk =
        !selectedHull.nation ||
        !g.nation ||
        g.nation === "INTL" ||
        g.nation === selectedHull.nation;
      return (
        nationOk &&
        g.caliber_mm >= selectedRedline.caliber_min_mm &&
        g.caliber_mm <= selectedRedline.caliber_max_mm
      );
    });
  }, [selectedHull, selectedRedline, sortedGuns]);

  const installedMutexGroups = useMemo(() => {
    const map = new Map<string, string>();
    if (!selectedShip) return map;
    for (const eqId of selectedShip.equipment_ids) {
      const def = catalog.equipment.find((e) => e.id === eqId);
      if (def?.mutex_group) map.set(def.mutex_group, eqId);
    }
    return map;
  }, [selectedShip, catalog.equipment]);

  const addedCount = ships.filter((s) => !s.campaign_slot_id).length;
  const rules = selectedStage?.rules ?? null;
  const canAddMore = Boolean(
    rules &&
      rules.allow_add_ships &&
      allowedNewHulls.length > 0 &&
      ships.length < 10 &&
      (rules.max_added_ships === null || addedCount < rules.max_added_ships),
  );

  const selectStage = (stage: CampaignStageDef) => {
    if (!isCampaignStageUnlocked(stage, progress)) return;
    setSelectedStageId(stage.id);
    setShips(loadCampaignStageFleet(stage));
    setSelectedIdx(0);
    setNotice(null);
    setError(null);
    onSelectStageUrl(stage.id);
  };

  const updateShip = (idx: number, patch: Partial<ShipBlueprintConfig>) => {
    setShips((prev) =>
      prev.map((s, i) => {
        const curHull = catalog.hulls.find((x) => x.id === s.hull_id);
        const curLocked = Boolean(curHull?.locked_refit);
        if (patch.flagship) {
          if (i !== idx) return { ...s, flagship: false };
          if (curLocked) return { ...s, flagship: true };
          const h = catalog.hulls.find((x) => x.id === (patch.hull_id ?? s.hull_id));
          return h
            ? sanitizeShipPatch(s, { ...patch, flagship: true }, h)
            : { ...s, ...patch, flagship: true };
        }
        if (i !== idx) return s;
        if (curLocked) {
          return patch.flagship !== undefined ? { ...s, flagship: Boolean(patch.flagship) } : s;
        }
        const h = catalog.hulls.find((x) => x.id === (patch.hull_id ?? s.hull_id));
        return h ? sanitizeShipPatch(s, patch, h) : { ...s, ...patch };
      }),
    );
  };

  const tryTriggerShimakaze = (idx: number, rawName: string) => {
    if (!selectedStage) return;
    const target = ships[idx];
    if (!target || target.hull_id !== "dd_fubuki") return;
    const matched = matchShimakazeEasterEggName(rawName);
    if (!matched) return;
    if (ships.some((s, i) => i !== idx && s.hull_id === "dd_shimakaze")) {
      setError(dict.shimakazeDuplicateError);
      setNotice(null);
      return;
    }
    if (!canTriggerShimakazeInCampaign(target, selectedStage, ships)) return;
    const locked = buildShimakazeLockedBlueprint(matched, catalog, target);
    if (!locked) return;
    setShips((prev) => prev.map((s, i) => (i === idx ? locked : s)));
    setError(null);
    setNotice(dict.shimakazeUnlockedNotice);
  };

  const addNewShip = () => {
    if (!canAddMore) return;
    const defaultHull = allowedNewHulls[0];
    if (!defaultHull) return;
    const nextIdx = ships.length;
    setShips((prev) => [...prev, makeNewCampaignShip(defaultHull, prev.length, false)]);
    setSelectedIdx(nextIdx);
  };

  const removeShipAt = (idx: number) => {
    if (!selectedStage) return;
    const target = ships[idx];
    if (!target) return;
    if (target.campaign_slot_id) {
      const slot = selectedStage.initial_blue_fleet.find(
        (sl) => sl.slot_id === target.campaign_slot_id,
      );
      const removable = slot ? (slot.removable ?? selectedStage.rules.allow_remove_ships) : true;
      if (!removable) return;
    }
    setShips((prev) => {
      const next = prev.filter((_, i) => i !== idx);
      if (next.length > 0 && !next.some((s) => s.flagship)) {
        next[0] = { ...next[0], flagship: true };
      }
      return next;
    });
    setSelectedIdx((i) => Math.max(0, Math.min(i, ships.length - 2)));
  };

  const handleResetDefaultFleet = () => {
    if (!selectedStage) return;
    setShips(resetCampaignStageFleet(selectedStage));
    setSelectedIdx(0);
    setNotice(null);
    setError(null);
  };

  const handleConfirmResetProgress = () => {
    if (!confirmResetProgress) {
      setConfirmResetProgress(true);
      return;
    }
    resetCampaignProgress();
    setProgress({});
    setConfirmResetProgress(false);
    const first = seriesStages[0];
    if (first) {
      setSelectedStageId(first.id);
      setShips(loadCampaignStageFleet(first));
      setSelectedIdx(0);
      setNotice(null);
      setError(null);
      onSelectStageUrl(first.id);
    }
  };

  const adjustAirWing = (field: keyof CvAirWingConfig, delta: number) => {
    if (!selectedShip || !selectedHull || selectedHull.ship_class !== "CV" || isLockedFitting) {
      return;
    }
    const cap = getCvAirWingCapacity(selectedHull);
    const cur: CvAirWingConfig = selectedShip.cv_air_wing ?? {
      recon: selectedHull.carrier_recon_flights,
      fighter: selectedHull.carrier_fighter_flights,
      torpedo: selectedHull.carrier_torpedo_flights,
    };
    const nextVal = cur[field] + delta;
    if (nextVal < 0 || nextVal > cap) return;
    const next: CvAirWingConfig = { ...cur, [field]: nextVal };
    if (delta > 0) {
      const donors: Array<keyof CvAirWingConfig> = (
        ["recon", "fighter", "torpedo"] as const
      ).filter((k) => k !== field);
      const donor = donors.find((k) => next[k] > 0);
      if (!donor) return;
      next[donor] -= delta;
    } else {
      const receiver: keyof CvAirWingConfig = field === "recon" ? "fighter" : "recon";
      next[receiver] -= delta;
    }
    if (next.recon + next.fighter + next.torpedo !== cap) return;
    updateShip(selectedIdx, { cv_air_wing: next });
  };

  const scenarioDef = selectedStage
    ? catalog.scenarios.find((sc) => sc.id === selectedStage.scenario_id) ?? null
    : null;
  const stageUnlocked = selectedStage ? isCampaignStageUnlocked(selectedStage, progress) : false;

  const isHullLocked = Boolean(selectedHull?.locked_refit);
  const refitLocked = isLockedFitting || isHullLocked;

  const baseSlotCap =
    selectedHull && selectedRedline
      ? isHullLocked
        ? selectedHull.equipment_slots
        : Math.min(selectedHull.equipment_slots, selectedRedline.equipment_slots)
      : 0;
  const effectiveSlotCap =
    isNewShip && rules && rules.new_ship_max_equipment_slots !== null
      ? Math.min(baseSlotCap, rules.new_ship_max_equipment_slots)
      : baseSlotCap;

  const baseHullOptions = isNewShip ? allowedNewHulls : allWarshipHulls;
  const hullOptionsForSelected =
    selectedHull?.hidden && !baseHullOptions.some((h) => h.id === selectedHull.id)
      ? [selectedHull, ...baseHullOptions]
      : baseHullOptions;
  const hullLocked = Boolean(
    refitLocked || (!isNewShip && rules && !rules.allow_change_initial_hull),
  );
  const gunLocked = Boolean(refitLocked || (rules && !rules.allow_main_gun_swap));
  const armorLocked = Boolean(refitLocked || (rules && !rules.allow_armor_refit));

  if (campaigns.length === 0 || allStages.length === 0 || !selectedStage || !rules) {
    return (
      <div className="page-container">
        <div className="card">
          <h2 className="card-title">{dict.campaignTitle}</h2>
          <p style={{ color: "var(--eu-muted)" }}>{dict.campaignNoStage}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="page-container">
      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-ok">{notice}</div>}
      {/* Header Banner */}
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="between" style={{ flexWrap: "wrap", gap: 10 }}>
          <div>
            <div className="row" style={{ gap: 8 }}>
              <h2 className="card-title" style={{ margin: 0 }}>
                {dict.campaignTitle}
              </h2>
              <span className="badge badge-navy">{dict.campaignLocalOnlyBadge}</span>
              <span className="badge badge-brass">
                {dict.campaignSeriesProgressLabel}: {clearedCount} / {seriesStages.length}
              </span>
            </div>
            <div style={{ fontSize: 12, color: "var(--eu-muted)", marginTop: 4 }}>
              {dict.campaignSubtitle}
            </div>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className={`btn btn-sm ${confirmResetProgress ? "btn-danger" : ""}`}
              onClick={handleConfirmResetProgress}
              onBlur={() => setConfirmResetProgress(false)}
            >
              {confirmResetProgress
                ? dict.campaignResetProgressConfirmBtn
                : dict.campaignResetProgressBtn}
            </button>
          </div>
        </div>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(260px, 320px) minmax(0, 1fr)",
          gap: 14,
          alignItems: "start",
        }}
      >
        {/* Left: Series selector & stage unlock chain */}
        <div className="card">
          <div className="field" style={{ marginBottom: 10 }}>
            <label className="label">{dict.campaignSeriesLabel}</label>
            <select
              className="select"
              value={selectedCampaignId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedCampaignId(nextId);
                const first = allStages
                  .filter((s) => s.campaign_id === nextId)
                  .sort((a, b) => a.order - b.order)[0];
                if (first) {
                  setSelectedStageId(first.id);
                  setShips(loadCampaignStageFleet(first));
                  setSelectedIdx(0);
                  onSelectStageUrl(first.id);
                }
              }}
            >
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {dict.campaigns[c.id]?.name ?? c.name}
                </option>
              ))}
            </select>
            {selectedCampaign && (
              <div style={{ fontSize: 12, color: "var(--eu-muted)", marginTop: 6 }}>
                {dict.campaigns[selectedCampaign.id]?.description ?? selectedCampaign.description}
              </div>
            )}
          </div>

          <div style={{ display: "grid", gap: 8 }}>
            {seriesStages.map((stage) => {
              const unlocked = isCampaignStageUnlocked(stage, progress);
              const entry = progress[stage.id];
              const isSelected = stage.id === selectedStage.id;
              const stageMeta = dict.campaignStages[stage.id];
              const prereqNames = stage.prerequisite_stage_ids
                .map((pid) => {
                  const ps = allStages.find((x) => x.id === pid);
                  return dict.campaignStages[pid]?.name ?? ps?.name ?? pid;
                })
                .join("、");
              return (
                <button
                  key={stage.id}
                  type="button"
                  disabled={!unlocked}
                  onClick={() => selectStage(stage)}
                  style={{
                    textAlign: "left",
                    padding: "10px 12px",
                    borderRadius: 0,
                    cursor: unlocked ? "pointer" : "not-allowed",
                    opacity: unlocked ? 1 : 0.62,
                    border: isSelected ? "1px solid var(--eu-accent)" : "1px solid var(--eu-border-soft)",
                    background: isSelected ? "var(--eu-accent-soft)" : unlocked ? "var(--eu-surface-2)" : "var(--eu-bg)",
                    boxShadow: isSelected ? "var(--eu-glow)" : undefined,
                    color: "var(--eu-ink)",
                  }}
                >
                  <div className="between" style={{ gap: 6, marginBottom: 4 }}>
                    <strong style={{ fontSize: 13 }}>{stageMeta?.name ?? stage.name}</strong>
                    {entry?.completed ? (
                      <span className="badge badge-green">{dict.campaignClearedBadge}</span>
                    ) : unlocked ? (
                      <span className="badge badge-navy">{dict.campaignUnlockedBadge}</span>
                    ) : (
                      <span className="badge badge-fog">{dict.campaignLockedBadge}</span>
                    )}
                  </div>
                  <div className="mono" style={{ fontSize: 11, color: "var(--eu-muted)" }}>
                    {stage.blue_tp_budget} TP · {stage.initial_blue_fleet.length}{" "}
                    {dict.campaignShipsUnit}
                    {stage.rules.allow_add_ships
                      ? ` (+${stage.rules.max_added_ships ?? "∞"})`
                      : ""}
                  </div>
                  {entry?.completed && (
                    <div className="mono" style={{ fontSize: 11, color: "var(--eu-mint)", marginTop: 3 }}>
                      {dict.campaignBestRecordLabel
                        .replace("{turns}", String(entry.best_turns))
                        .replace("{vp}", String(entry.best_vp))}
                    </div>
                  )}
                  {!unlocked && prereqNames && (
                    <div style={{ fontSize: 11, color: "var(--eu-alert-ink)", marginTop: 3 }}>
                      {dict.campaignRequiresPrereq.replace("{stages}", prereqNames)}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Right: Briefing + Rules + Restricted Fleet Fitting */}
        <div style={{ display: "grid", gap: 14 }}>
          {/* Briefing & Launch Bar */}
          <div className="card">
            <div className="between" style={{ flexWrap: "wrap", gap: 10, marginBottom: 8 }}>
              <div>
                <h3 className="card-title" style={{ margin: 0, fontSize: 17 }}>
                  {dict.campaignStages[selectedStage.id]?.name ?? selectedStage.name}
                </h3>
                <div className="mono" style={{ fontSize: 11.5, color: "var(--eu-muted)", marginTop: 3 }}>
                  {scenarioDef
                    ? `${scenarioDef.map_width}×${scenarioDef.map_height} · ${scenarioDef.turn_limit} ${dict.turnLabel}`
                    : selectedStage.scenario_id}
                  {" · "}
                  {dict.campaignEnemyCountLabel}: {selectedStage.red_fleet.length}{" "}
                  {dict.campaignShipsUnit}
                </div>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <span
                  className={`badge ${campaignValidation.ok ? "badge-green" : "badge-crimson"}`}
                >
                  {campaignValidation.ok ? dict.fleetValidBadge : dict.fleetInvalidBadge}
                </span>
                <span className="mono" style={{ fontSize: 13 }}>
                  {dict.tpUsedLabel}: {campaignValidation.total_tp ?? "—"} /{" "}
                  {selectedStage.blue_tp_budget} TP
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={handleResetDefaultFleet}
                >
                  {dict.campaignResetDefaultBtn}
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!stageUnlocked || !campaignValidation.ok}
                  onClick={() =>
                    onLaunchCampaign({
                      scenarioId: selectedStage.scenario_id,
                      tpBudget: selectedStage.blue_tp_budget,
                      blueFleet: ships,
                      redFleet: selectedStage.red_fleet,
                      campaignStageId: selectedStage.id,
                      seed: selectedStage.seed ?? undefined,
                    })
                  }
                >
                  {dict.campaignLaunchBtn}
                </button>
              </div>
            </div>

            <p style={{ fontSize: 13, color: "var(--eu-ink)", margin: "0 0 10px 0", lineHeight: 1.55 }}>
              {dict.campaignStages[selectedStage.id]?.briefing ?? selectedStage.briefing}
            </p>

            {/* Restrictions Summary Chips */}
            <div
              style={{
                background: "var(--eu-surface-2)",
                border: "1px solid var(--eu-border-soft)",
                padding: "8px 10px",
                borderRadius: 0,
              }}
            >
              <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--eu-accent)", marginBottom: 6 }}>
                {dict.campaignRulesTitle}
              </div>
              <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
                <span className={`badge ${rules.allow_remove_ships ? "badge-green" : "badge-crimson"}`}>
                  {rules.allow_remove_ships
                    ? dict.campaignRuleRemoveAllowed
                    : dict.campaignRuleRemoveForbidden}
                </span>
                <span
                  className={`badge ${rules.allow_change_initial_hull ? "badge-green" : "badge-crimson"}`}
                >
                  {rules.allow_change_initial_hull
                    ? dict.campaignRuleSwapHullAllowed
                    : dict.campaignRuleSwapHullForbidden}
                </span>
                <span className={`badge ${rules.allow_add_ships ? "badge-navy" : "badge-crimson"}`}>
                  {rules.allow_add_ships
                    ? dict.campaignRuleAddAllowed
                        .replace(
                          "{max}",
                          rules.max_added_ships !== null ? String(rules.max_added_ships) : "∞",
                        )
                        .replace(
                          "{classes}",
                          rules.allowed_new_classes.length > 0
                            ? rules.allowed_new_classes
                                .map((c) => dict.shipClasses[c] ?? c)
                                .join("/")
                            : dict.campaignAllClassesLabel,
                        )
                    : dict.campaignRuleAddForbidden}
                </span>
                {rules.forbidden_equipment.length > 0 && (
                  <span className="badge badge-crimson">
                    {dict.campaignRuleStageBannedEq}:{" "}
                    {rules.forbidden_equipment
                      .map((id) => dict.equipment[id] ?? id)
                      .join("、")}
                  </span>
                )}
                {rules.allowed_equipment !== null && (
                  <span className="badge badge-brass">
                    {dict.campaignRuleStageAllowedEq}:{" "}
                    {rules.allowed_equipment.length > 0
                      ? rules.allowed_equipment.map((id) => dict.equipment[id] ?? id).join("、")
                      : dict.campaignNoneLabel}
                  </span>
                )}
                {rules.new_ship_allowed_equipment !== null && (
                  <span className="badge badge-brass">
                    {dict.campaignRuleNewShipAllowedEq}:{" "}
                    {rules.new_ship_allowed_equipment.length > 0
                      ? rules.new_ship_allowed_equipment
                          .map((id) => dict.equipment[id] ?? id)
                          .join("、")
                      : dict.campaignNoneLabel}
                  </span>
                )}
                {rules.new_ship_max_equipment_slots !== null && (
                  <span className="badge badge-brass">
                    {dict.campaignRuleNewShipMaxSlots.replace(
                      "{max}",
                      String(rules.new_ship_max_equipment_slots),
                    )}
                  </span>
                )}
                {rules.forbidden_torpedo_packages.length > 0 && (
                  <span className="badge badge-crimson">
                    {dict.campaignRuleBannedTorpPkg}:{" "}
                    {rules.forbidden_torpedo_packages.join(", ")}
                  </span>
                )}
                {!rules.allow_main_gun_swap && (
                  <span className="badge badge-crimson">{dict.campaignRuleGunLocked}</span>
                )}
                {!rules.allow_armor_refit && (
                  <span className="badge badge-crimson">{dict.campaignRuleArmorLocked}</span>
                )}
              </div>
            </div>

            {!campaignValidation.ok && (
              <div className="alert alert-error" style={{ marginTop: 10, marginBottom: 0 }}>
                {formatRefitValidationError(
                  dict,
                  campaignValidation.error,
                  campaignValidation.message,
                  catalog,
                )}
              </div>
            )}
          </div>

          {/* Squadron Roster & Fitting Editor */}
          <div className="card">
            <div className="between" style={{ marginBottom: 10 }}>
              <strong style={{ fontSize: 14 }}>
                {dict.campaignRosterTitle} ({ships.length}
                {rules.allow_add_ships && rules.max_added_ships !== null
                  ? ` · ${dict.campaignAddedCountLabel} ${addedCount}/${rules.max_added_ships}`
                  : ""}
                )
              </strong>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={!canAddMore}
                onClick={addNewShip}
              >
                + {dict.campaignAddNewShipBtn}
              </button>
            </div>

            <div style={{ display: "grid", gap: 6, marginBottom: 14 }}>
              {ships.map((s, idx) => {
                const hull = catalog.hulls.find((h) => h.id === s.hull_id);
                const v = validateShip(s);
                const slot = s.campaign_slot_id
                  ? selectedStage.initial_blue_fleet.find(
                      (sl) => sl.slot_id === s.campaign_slot_id,
                    )
                  : null;
                const canRemove = s.campaign_slot_id
                  ? Boolean(slot?.removable ?? rules.allow_remove_ships)
                  : true;
                return (
                  <div
                    key={s.campaign_slot_id ?? `new-${idx}`}
                    onClick={() => setSelectedIdx(idx)}
                    className="between"
                    style={{
                      padding: "7px 10px",
                      borderRadius: 0,
                      cursor: "pointer",
                      border: idx === selectedIdx ? "1px solid var(--eu-accent)" : "1px solid var(--eu-border-soft)",
                      background: idx === selectedIdx ? "var(--eu-accent-soft)" : "var(--eu-surface-2)",
                      boxShadow: idx === selectedIdx ? "var(--eu-glow)" : undefined,
                      color: "var(--eu-ink)",
                    }}
                  >
                    <div className="row" style={{ gap: 8 }}>
                      {hull && (
                        <ShipPixelPortrait hull={hull} variant="thumbnail" blueprint={s} dict={dict} />
                      )}
                      <div>
                        <div className="row" style={{ gap: 5 }}>
                          <strong style={{ fontSize: 13 }}>{s.name}</strong>
                          {s.flagship && <span className="badge badge-brass">{dict.flagshipLabel}</span>}
                          <span className={`badge ${s.campaign_slot_id ? "badge-navy" : "badge-green"}`}>
                            {s.campaign_slot_id
                              ? dict.campaignInitialShipBadge
                              : dict.campaignNewShipBadge}
                          </span>
                          {slot?.locked_fitting && (
                            <span className="badge badge-fog">{dict.campaignLockedFittingBadge}</span>
                          )}
                          {hull?.locked_refit && (
                            <span
                              className="badge badge-brass"
                              data-hint={dict.shimakazeLockedHint}
                              data-hint-pos="top"
                            >
                              {dict.secretExperimentalBadge}
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 11, color: "var(--eu-muted)" }}>
                          {hull ? `${dict.hulls[hull.id] ?? hull.name} (${dict.shipClasses[hull.ship_class] ?? hull.ship_class})` : s.hull_id}
                        </div>
                      </div>
                    </div>
                    <div className="row" style={{ gap: 6 }}>
                      <span className={`mono ${v.ok ? "" : "badge badge-crimson"}`} style={{ fontSize: 12 }}>
                        {v.ok && v.design ? `${v.design.total_tp} TP` : "!"}
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        disabled={!canRemove}
                        onClick={(e) => {
                          e.stopPropagation();
                          removeShipAt(idx);
                        }}
                      >
                        {dict.removeShipBtn}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {selectedShip && selectedHull && selectedRedline && (
              <div style={{ borderTop: "1px solid var(--eu-border-soft)", paddingTop: 12 }}>
                {isHullLocked && (
                  <div className="row" style={{ marginBottom: 8 }}>
                    <span
                      className="badge badge-brass"
                      data-hint={dict.shimakazeLockedHint}
                      data-hint-pos="top"
                    >
                      {dict.secretExperimentalBadge}
                    </span>
                  </div>
                )}
                <ShipPixelPortrait
                  hull={selectedHull}
                  variant="plate"
                  blueprint={selectedShip}
                  dict={dict}
                />

                {selectedValidation && !selectedValidation.ok && (
                  <div className="alert alert-error" style={{ marginTop: 8 }}>
                    {formatRefitValidationError(
                      dict,
                      selectedValidation.error,
                      selectedValidation.message,
                      catalog,
                    )}
                  </div>
                )}

                <div className="grid-2" style={{ marginTop: 10 }}>
                  <div className="field">
                    <label className="label">{dict.shipNameLabel}</label>
                    <input
                      className="input"
                      value={selectedShip.name}
                      disabled={refitLocked}
                      onChange={(e) => updateShip(selectedIdx, { name: e.target.value })}
                      onCompositionStart={() => {
                        isComposingRef.current = true;
                      }}
                      onCompositionEnd={() => {
                        isComposingRef.current = false;
                      }}
                      onBlur={(e) => {
                        if (!isComposingRef.current) {
                          tryTriggerShimakaze(selectedIdx, e.currentTarget.value);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !isComposingRef.current && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          tryTriggerShimakaze(selectedIdx, e.currentTarget.value);
                        }
                      }}
                      maxLength={24}
                    />
                  </div>
                  <div className="field">
                    <label className="label">
                      {dict.hullLabel}{" "}
                      {hullLocked && (
                        <span className="badge badge-fog" style={{ marginLeft: 4 }}>
                          {dict.campaignHullLockedHint}
                        </span>
                      )}
                    </label>
                    <select
                      className="select"
                      value={selectedShip.hull_id}
                      disabled={hullLocked}
                      onChange={(e) => {
                        const nextHull = hullOptionsForSelected.find(
                          (h) => h.id === e.target.value,
                        );
                        if (!nextHull) return;
                        updateShip(selectedIdx, {
                          ...makeNewCampaignShip(
                            nextHull,
                            selectedIdx,
                            selectedShip.flagship,
                          ),
                          name: selectedShip.name,
                          campaign_slot_id: selectedShip.campaign_slot_id ?? null,
                        });
                      }}
                    >
                      {hullOptionsForSelected.map((h) => (
                        <option key={h.id} value={h.id}>
                          {dict.hulls[h.id] ?? h.name} ({dict.shipClasses[h.ship_class] ?? h.ship_class} · {h.base_tp} TP)
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Main Gun & Subsystems */}
                <div className="grid-2">
                  <div className="field">
                    <label className="label">{dict.mainGunLabel}</label>
                    <select
                      className="select"
                      disabled={gunLocked}
                      value={selectedShip.main_gun_override ?? selectedHull.main_gun_id}
                      onChange={(e) =>
                        updateShip(selectedIdx, {
                          main_gun_override:
                            e.target.value === selectedHull.main_gun_id ? null : e.target.value,
                        })
                      }
                    >
                      {compatibleMainGuns.map((g) => (
                        <option key={g.id} value={g.id}>
                          {dict.guns[g.id] ?? g.name} ({g.caliber_mm}mm)
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label className="label">{dict.secondaryPackageLabel}</label>
                    <select
                      className="select"
                      disabled={refitLocked}
                      value={selectedShip.secondary_package ?? "Stock"}
                      onChange={(e) =>
                        updateShip(selectedIdx, {
                          secondary_package: e.target.value as SecondaryPackage,
                        })
                      }
                    >
                      {getAllowedSecondaryPackages(selectedHull).map((pkg) => {
                        const banned = rules.forbidden_secondary_packages.includes(pkg);
                        return (
                          <option key={pkg} value={pkg} disabled={banned}>
                            {dict.secondaryPackages[pkg]}
                            {banned ? ` (${dict.campaignStageBannedBadge})` : ""}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                </div>

                <div className="grid-2">
                  <div className="field">
                    <label className="label">{dict.torpedoPackageLabel}</label>
                    <select
                      className="select"
                      disabled={refitLocked || selectedHull.torpedo_tubes === 0}
                      value={selectedShip.torpedo_package ?? "Stock"}
                      onChange={(e) =>
                        updateShip(selectedIdx, {
                          torpedo_package: e.target.value as TorpedoPackage,
                        })
                      }
                    >
                      {getAllowedTorpedoPackages(selectedHull).map((pkg) => {
                        const banned = rules.forbidden_torpedo_packages.includes(pkg);
                        const lbl =
                          pkg === "HeavyOrOxygen" && selectedHull.nation === "IJN"
                            ? dict.torpedoPackages.HeavyOxygenIjn
                            : dict.torpedoPackages[pkg];
                        return (
                          <option key={pkg} value={pkg} disabled={banned}>
                            {lbl}
                            {banned ? ` (${dict.campaignStageBannedBadge})` : ""}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                  <div className="field">
                    <label className="label">{dict.propulsionPackageLabel}</label>
                    <select
                      className="select"
                      disabled={refitLocked}
                      value={selectedShip.propulsion_package ?? "Stock"}
                      onChange={(e) =>
                        updateShip(selectedIdx, {
                          propulsion_package: e.target.value as PropulsionPackage,
                        })
                      }
                    >
                      {getAllowedPropulsionPackages(selectedHull).map((pkg) => {
                        const banned = rules.forbidden_propulsion_packages.includes(pkg);
                        return (
                          <option key={pkg} value={pkg} disabled={banned}>
                            {dict.propulsionPackages[pkg]}
                            {banned ? ` (${dict.campaignStageBannedBadge})` : ""}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                </div>

                {/* Armor & Flagship */}
                <div className="grid-3" style={{ gap: 8 }}>
                  <div className="field">
                    <label className="label">
                      {dict.beltArmorLabel} ({(selectedHull.belt_armor_mm + selectedShip.belt_delta_mm).toFixed(0)}mm)
                    </label>
                    <input
                      type="range"
                      disabled={armorLocked}
                      min={selectedRedline.belt_min_mm - selectedHull.belt_armor_mm}
                      max={selectedRedline.belt_max_mm - selectedHull.belt_armor_mm}
                      step={5}
                      value={selectedShip.belt_delta_mm}
                      onChange={(e) =>
                        updateShip(selectedIdx, { belt_delta_mm: Number(e.target.value) })
                      }
                    />
                  </div>
                  <div className="field">
                    <label className="label">
                      {dict.deckArmorLabel} ({(selectedHull.deck_armor_mm + selectedShip.deck_delta_mm).toFixed(0)}mm)
                    </label>
                    <input
                      type="range"
                      disabled={armorLocked}
                      min={selectedRedline.deck_min_mm - selectedHull.deck_armor_mm}
                      max={selectedRedline.deck_max_mm - selectedHull.deck_armor_mm}
                      step={5}
                      value={selectedShip.deck_delta_mm}
                      onChange={(e) =>
                        updateShip(selectedIdx, { deck_delta_mm: Number(e.target.value) })
                      }
                    />
                  </div>
                  <div className="field">
                    <label className="label">{dict.armorSchemeLabel}</label>
                    <select
                      className="select"
                      disabled={armorLocked}
                      value={selectedShip.armor_scheme ?? "AllOrNothing"}
                      onChange={(e) =>
                        updateShip(selectedIdx, {
                          armor_scheme: e.target.value as ArmorScheme,
                        })
                      }
                    >
                      <option value="AllOrNothing">{dict.armorSchemes.AllOrNothing}</option>
                      <option value="Distributed">{dict.armorSchemes.Distributed}</option>
                    </select>
                  </div>
                </div>

                {selectedHull.ship_class === "CV" && (
                  <div className="row" style={{ gap: 10, marginBottom: 10, flexWrap: "wrap" }}>
                    {(["recon", "fighter", "torpedo"] as const).map((k) => {
                      const val =
                        selectedShip.cv_air_wing?.[k] ??
                        (k === "recon"
                          ? selectedHull.carrier_recon_flights
                          : k === "fighter"
                            ? selectedHull.carrier_fighter_flights
                            : selectedHull.carrier_torpedo_flights);
                      return (
                        <div key={k} className="row" style={{ gap: 4 }}>
                          <span style={{ fontSize: 12 }}>
                            {k === "recon"
                              ? dict.airKinds.Recon
                              : k === "fighter"
                                ? dict.airKinds.Fighter
                                : dict.airKinds.Torpedo}
                            :
                          </span>
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={isLockedFitting}
                            onClick={() => adjustAirWing(k, -1)}
                          >
                            -
                          </button>
                          <span className="mono">{val}</span>
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={isLockedFitting}
                            onClick={() => adjustAirWing(k, 1)}
                          >
                            +
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                <label className="row" style={{ gap: 6, marginBottom: 10, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    disabled={isLockedFitting}
                    checked={selectedShip.flagship}
                    onChange={(e) => updateShip(selectedIdx, { flagship: e.target.checked })}
                  />
                  <span>{dict.flagshipLabel}</span>
                </label>

                {/* Equipment Checklist with stage & new-ship restrictions */}
                <div style={{ marginTop: 8 }}>
                  <div className="between" style={{ marginBottom: 6 }}>
                    <label className="label" style={{ margin: 0 }}>
                      {dict.equipmentLabel} ({selectedShip.equipment_ids.length} / {effectiveSlotCap})
                      {isNewShip && rules.new_ship_max_equipment_slots !== null && (
                        <span className="badge badge-brass" style={{ marginLeft: 6 }}>
                          {dict.campaignRuleNewShipMaxSlots.replace(
                            "{max}",
                            String(rules.new_ship_max_equipment_slots),
                          )}
                        </span>
                      )}
                    </label>
                  </div>
                  <div className="grid-2" style={{ gap: 6 }}>
                    {catalog.equipment
                      .filter((eq) =>
                        isHullLocked ? selectedShip.equipment_ids.includes(eq.id) : !eq.hidden,
                      )
                      .map((eq) => {
                      const checked = selectedShip.equipment_ids.includes(eq.id);
                      const compat = checkEquipmentCompatibility(eq, selectedHull, selectedShip);
                      const classOk = compat.allowed;
                      const perm = checkCampaignEquipmentPermission(rules, eq.id, isNewShip);
                      const mutexOwner = eq.mutex_group
                        ? installedMutexGroups.get(eq.mutex_group)
                        : undefined;
                      const mutexBlocked = Boolean(mutexOwner && mutexOwner !== eq.id);
                      const slotFull = !checked && selectedShip.equipment_ids.length >= effectiveSlotCap;
                      const disabled =
                        refitLocked ||
                        (!checked && (!classOk || !perm.allowed || mutexBlocked || slotFull));

                      return (
                        <label
                          key={eq.id}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 6,
                            padding: "6px 8px",
                            borderRadius: 0,
                            border: checked
                              ? "1px solid var(--eu-mint)"
                              : !perm.allowed
                                ? "1px solid var(--eu-alert)"
                                : "1px solid var(--eu-border-soft)",
                            background: checked
                              ? "var(--eu-mint-soft)"
                              : !perm.allowed
                                ? "var(--eu-alert-soft)"
                                : disabled
                                  ? "var(--eu-bg)"
                                  : "var(--eu-surface-2)",
                            color: "var(--eu-ink)",
                            opacity: disabled && !checked ? 0.68 : 1,
                            fontSize: 12,
                            cursor: disabled ? "not-allowed" : "pointer",
                          }}
                          data-hint={
                            compat.reason === "torp_submerged"
                              ? dict.torpSubmergedOnlyNote
                              : compat.reason === "torp_removed"
                                ? dict.torpReloadDisabledNote
                                : undefined
                          }
                          data-hint-pos="top"
                        >
                          <span className="row" style={{ gap: 6 }}>
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={disabled}
                              onChange={() => {
                                const next = checked
                                  ? selectedShip.equipment_ids.filter((id) => id !== eq.id)
                                  : [...selectedShip.equipment_ids, eq.id];
                                updateShip(selectedIdx, { equipment_ids: next });
                              }}
                            />
                            <span>{dict.equipment[eq.id] ?? eq.name}</span>
                          </span>
                          <span className="row" style={{ gap: 4 }}>
                            {!perm.allowed && (
                              <span className="badge badge-crimson">
                                {perm.reason === "stage"
                                  ? dict.campaignStageBannedBadge
                                  : dict.campaignNewShipBannedBadge}
                              </span>
                            )}
                            {perm.allowed && !classOk && (
                              <span className="badge badge-fog">{dict.campaignClassMismatchBadge}</span>
                            )}
                            <span className="mono" style={{ fontSize: 11, color: "var(--eu-muted)" }}>
                              +{eq.tp_cost}TP
                            </span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
