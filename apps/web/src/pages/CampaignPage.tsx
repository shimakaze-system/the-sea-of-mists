import React, { useEffect, useMemo, useState } from "react";
import {
  CAMPAIGN_MAX_ROSTER_SHIPS,
  CAMPAIGN_SUBSYSTEM_UNLOCK_COST,
  computeEquipmentPurchaseCost,
  computeHullRecruitCost,
  computeHullRepairCost,
  type CampaignActionRequest,
  type CampaignDef,
  type CampaignRosterShip,
  type CampaignSaveState,
  type CampaignStageDef,
  type CatalogData,
  type PropulsionPackage,
  type SecondaryPackage,
  type ShipBlueprintConfig,
  type TorpedoPackage,
  type UserProfile,
} from "@som/protocol";
import { ShipPixelPortrait } from "../components/ShipPixelPortrait";
import type { TranslationDict } from "../i18n";
import { api } from "../lib/api";
import {
  UNLOCKABLE_PROPULSION_PACKAGES,
  UNLOCKABLE_SECONDARY_PACKAGES,
  UNLOCKABLE_TORPEDO_PACKAGES,
  applyLocalCampaignAction,
  checkCampaignEquipmentPermission,
  loadLocalCampaignSave,
  loadPendingCampaignProofs,
  persistLocalCampaignSave,
  syncCampaignWithServer,
} from "../lib/campaign";
import {
  checkEquipmentCompatibility,
  formatPropulsionPackageLabel,
  formatRefitValidationError,
  formatSecondaryPackageLabel,
  formatTorpedoPackageLabel,
  getAllowedPropulsionPackages,
  getAllowedSecondaryPackages,
  getAllowedTorpedoPackages,
} from "../lib/refitHelper";
import { downloadJsonFile } from "../lib/storage";
import { validateCampaignFleet, validateShip } from "../wasm/engine";
import type { LocalPveLaunchConfig } from "./LobbyPage";

interface CampaignPageProps {
  dict: TranslationDict;
  catalog: CatalogData;
  user: UserProfile | null;
  onOpenAccount: () => void;
  initialStageId?: string;
  onSelectStageUrl: (stageId: string) => void;
  onLaunchCampaign: (cfg: LocalPveLaunchConfig) => void;
}

type HangarTab = "roster" | "refit" | "shop";

function countEquippedMap(roster: ReadonlyArray<CampaignRosterShip>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const r of roster) {
    for (const eqId of r.blueprint.equipment_ids ?? []) {
      counts[eqId] = (counts[eqId] ?? 0) + 1;
    }
  }
  return counts;
}

export const CampaignPage: React.FC<CampaignPageProps> = ({
  dict,
  catalog,
  user,
  onOpenAccount,
  initialStageId,
  onSelectStageUrl,
  onLaunchCampaign,
}) => {
  const campaigns: CampaignDef[] = catalog.campaigns ?? [];
  const allStages: CampaignStageDef[] = catalog.campaign_stages ?? [];
  const initialStage = allStages.find((s) => s.id === initialStageId) ?? allStages[0] ?? null;

  const [selectedCampaignId, setSelectedCampaignId] = useState<string>(
    initialStage?.campaign_id ?? campaigns[0]?.id ?? "chapter_1",
  );
  const [selectedStageId, setSelectedStageId] = useState<string>(initialStage?.id ?? "");
  const [save, setSave] = useState<CampaignSaveState | null>(() =>
    selectedCampaignId ? loadLocalCampaignSave(catalog, selectedCampaignId) : null,
  );
  const [cloudSynced, setCloudSynced] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [activeTab, setActiveTab] = useState<HangarTab>("roster");
  const [selectedRosterShipId, setSelectedRosterShipId] = useState<string>("hero_harekaze");
  const [refitDraft, setRefitDraft] = useState<ShipBlueprintConfig | null>(null);
  const [selectedSortieIds, setSelectedSortieIds] = useState<string[]>(["hero_harekaze"]);
  const [recruitHullId, setRecruitHullId] = useState<string>("dd_clemson");
  const [recruitName, setRecruitName] = useState<string>("");
  const [confirmReset, setConfirmReset] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!initialStageId) return;
    const target = allStages.find((s) => s.id === initialStageId);
    if (!target) return;
    setSelectedCampaignId(target.campaign_id);
    setSelectedStageId(target.id);
    setError(null);
    setNotice(null);
  }, [initialStageId]);

  // Load local save immediately, and synchronize with authoritative D1 save when signed in.
  useEffect(() => {
    if (!selectedCampaignId) return;
    const local = loadLocalCampaignSave(catalog, selectedCampaignId);
    if (local) setSave(local);
    if (!user) {
      setCloudSynced(false);
      return;
    }
    let cancelled = false;
    setSyncBusy(true);
    const pending = loadPendingCampaignProofs(selectedCampaignId);
    if (pending.length > 0) {
      setNotice(dict.campaignSyncPendingNotice.replace("{count}", String(pending.length)));
    }
    syncCampaignWithServer(selectedCampaignId, catalog)
      .then((res) => {
        if (cancelled) return;
        setSave(res.save);
        setCloudSynced(true);
        if (res.failedProofs > 0) {
          setError(dict.campaignSyncFailedNotice);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setCloudSynced(false);
      })
      .finally(() => {
        if (!cancelled) setSyncBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedCampaignId, user?.id]);

  const campaign = campaigns.find((c) => c.id === selectedCampaignId) ?? campaigns[0] ?? null;
  const campaignStages = useMemo(
    () =>
      allStages
        .filter((s) => s.campaign_id === selectedCampaignId)
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)),
    [allStages, selectedCampaignId],
  );
  const selectedStage =
    campaignStages.find((s) => s.id === selectedStageId) ?? campaignStages[0] ?? null;

  const selectedRosterShip = useMemo(() => {
    if (!save) return null;
    return save.roster.find((r) => r.ship_id === selectedRosterShipId) ?? save.roster[0] ?? null;
  }, [save, selectedRosterShipId]);

  useEffect(() => {
    if (selectedRosterShip) {
      setRefitDraft(JSON.parse(JSON.stringify(selectedRosterShip.blueprint)) as ShipBlueprintConfig);
    } else {
      setRefitDraft(null);
    }
  }, [selectedRosterShip?.ship_id, save?.updated_at]);

  // Keep sortie IDs valid whenever roster/stage changes
  useEffect(() => {
    if (!save || !selectedStage) return;
    const maxShips = selectedStage.rules.max_sortie_ships ?? 8;
    const hero = save.roster.find((r) => r.is_hero);
    const valid = selectedSortieIds.filter((id) =>
      save.roster.some((r) => r.ship_id === id && !r.needs_repair),
    );
    const nextIds: string[] = [];
    if (hero && !hero.needs_repair) {
      nextIds.push(hero.ship_id);
    }
    for (const id of valid) {
      if (!nextIds.includes(id) && nextIds.length < maxShips) {
        nextIds.push(id);
      }
    }
    if (nextIds.join(",") !== selectedSortieIds.join(",")) {
      setSelectedSortieIds(nextIds);
    }
  }, [save, selectedStage?.id]);

  const equippedCounts = useMemo(() => countEquippedMap(save?.roster ?? []), [save]);

  const runAction = async (action: CampaignActionRequest, successMsg?: string) => {
    if (!save) return;
    setError(null);
    setNotice(null);
    if (user && cloudSynced) {
      setSyncBusy(true);
      try {
        const res = await api.applyCampaignAction(save.campaign_id, action);
        setSave(res.save);
        persistLocalCampaignSave(res.save);
        if (successMsg) setNotice(successMsg);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSyncBusy(false);
      }
      return;
    }
    const localRes = applyLocalCampaignAction(save, catalog, action);
    if (!localRes.ok) {
      setError(localRes.error);
      return;
    }
    setSave(localRes.save);
    if (successMsg) setNotice(successMsg);
  };

  if (!campaign || !selectedStage || !save) {
    return (
      <div className="page-shell">
        <div className="panel">{dict.campaignNoStage}</div>
      </div>
    );
  }

  const campaignTitle = dict.campaigns[campaign.id]?.name ?? campaign.name;
  const campaignDesc = dict.campaigns[campaign.id]?.description ?? campaign.description;
  const stageMeta = dict.campaignStages[selectedStage.id];
  const stageRecord = save.stages[selectedStage.id];
  const stageLocked =
    Boolean(selectedStage.placeholder_locked) ||
    !selectedStage.prerequisite_stage_ids.every((pid) => Boolean(save.stages[pid]?.completed));

  const heroShip = save.roster.find((r) => r.is_hero) ?? save.roster[0];
  const heroHull = catalog.hulls.find((h) => h.id === heroShip.blueprint.hull_id);
  const heroVal = validateShip(heroShip.blueprint);
  const sortieBudget = Math.min(save.tp_cap, selectedStage.blue_tp_budget);
  const sortieMax = selectedStage.rules.max_sortie_ships ?? 8;

  const sortieShips = save.roster.filter((r) => selectedSortieIds.includes(r.ship_id));
  const sortieBlueprints: ShipBlueprintConfig[] = sortieShips.map((r) => ({
    ...r.blueprint,
    campaign_slot_id: r.slot_id ?? undefined,
  }));
  const sortieValidation =
    stageLocked || sortieBlueprints.length === 0
      ? null
      : validateCampaignFleet(selectedStage.id, sortieBlueprints);

  const canLaunch =
    !stageLocked &&
    sortieBlueprints.length > 0 &&
    Boolean(sortieValidation?.ok) &&
    sortieShips.every((r) => !r.needs_repair);

  const handleLaunch = () => {
    if (!canLaunch) return;
    setError(null);
    onLaunchCampaign({
      scenarioId: selectedStage.scenario_id,
      tpBudget: sortieBudget,
      blueFleet: sortieBlueprints,
      redFleet: selectedStage.red_fleet,
      campaignId: campaign.id,
      campaignStageId: selectedStage.id,
      sortieRosterIds: sortieShips.map((r) => r.ship_id),
      mapId: selectedStage.map_id,
      timeScheduleId: selectedStage.time_schedule_id,
    });
  };

  const handleExportJson = () => {
    downloadJsonFile(`som_campaign_${campaign.id}_backup.json`, save);
  };

  const handleToggleSortie = (ship: CampaignRosterShip) => {
    if (ship.is_hero || ship.needs_repair) return;
    if (selectedSortieIds.includes(ship.ship_id)) {
      setSelectedSortieIds(selectedSortieIds.filter((id) => id !== ship.ship_id));
    } else if (selectedSortieIds.length < sortieMax) {
      setSelectedSortieIds([...selectedSortieIds, ship.ship_id]);
    }
  };

  const draftHull = refitDraft
    ? catalog.hulls.find((h) => h.id === refitDraft.hull_id) ?? null
    : null;
  const draftValidation = refitDraft ? validateShip(refitDraft) : null;

  return (
    <div className="page-shell campaign-shell">
      <div className="panel campaign-header-panel">
        <div className="campaign-header-top">
          <div>
            <h1 className="campaign-title">{campaignTitle}</h1>
            <p className="muted" style={{ margin: "4px 0 0", fontSize: 13 }}>
              {campaignDesc}
            </p>
          </div>
          <div className="campaign-stats-strip">
            <div className="campaign-stat-chip">
              <span className="campaign-stat-label">{dict.campaignSupplyLabel}</span>
              <span className="mono campaign-stat-val">{save.supply_points}</span>
            </div>
            <div className="campaign-stat-chip">
              <span className="campaign-stat-label">{dict.campaignTpCapLabel}</span>
              <span className="mono campaign-stat-val">{save.tp_cap} TP</span>
            </div>
            <div className="campaign-header-actions">
              {user && cloudSynced ? (
                <span className="badge badge-ok">{dict.campaignCloudSyncedBadge}</span>
              ) : (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={onOpenAccount}
                  disabled={syncBusy}
                >
                  {user ? dict.campaignOfflineModeBadge : dict.campaignSignInSyncBtn}
                </button>
              )}
              <button type="button" className="btn btn-sm" onClick={handleExportJson}>
                {dict.campaignExportBackupBtn}
              </button>
              {!confirmReset ? (
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  onClick={() => setConfirmReset(true)}
                >
                  {dict.campaignResetProgressBtn}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  onClick={() => {
                    setConfirmReset(false);
                    void runAction({ kind: "reset_campaign" });
                  }}
                >
                  {dict.campaignResetProgressConfirmBtn}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {notice && <div className="alert alert-ok">{notice}</div>}
      {error && <div className="alert alert-error">{dict.errorPrefix}{error}</div>}

      <div className="campaign-stage-strip">
        {campaignStages.map((stage) => {
          const meta = dict.campaignStages[stage.id];
          const rec = save.stages[stage.id];
          const locked =
            Boolean(stage.placeholder_locked) ||
            !stage.prerequisite_stage_ids.every((pid) => Boolean(save.stages[pid]?.completed));
          const isSelected = stage.id === selectedStage.id;
          return (
            <button
              key={stage.id}
              type="button"
              className={`campaign-stage-card ${isSelected ? "active" : ""} ${locked ? "locked" : ""}`}
              onClick={() => {
                setSelectedStageId(stage.id);
                onSelectStageUrl(stage.id);
                setError(null);
                setNotice(null);
              }}
            >
              <div className="campaign-stage-card-head">
                <span className="campaign-stage-name">{meta?.name ?? stage.name}</span>
                {stage.placeholder_locked ? (
                  <span className="badge">{dict.campaignPreviewLockedBadge}</span>
                ) : rec?.completed ? (
                  <span className="badge badge-ok">{dict.campaignClearedBadge}</span>
                ) : locked ? (
                  <span className="badge">{dict.campaignLockedBadge}</span>
                ) : (
                  <span className="badge badge-warn">{dict.campaignUnlockedBadge}</span>
                )}
              </div>
              <div className="campaign-stage-meta mono">
                {rec?.completed
                  ? `${dict.campaignBestRecordLabel}: T${rec.best_turns} · ${rec.best_vp} VP`
                  : stage.rewards && stage.rewards.supply_points > 0
                    ? `${dict.campaignRewardPreviewLabel}: +${stage.rewards.supply_points} ${dict.campaignRewardSupplyUnit} / ${stage.rewards.unlock_tp_cap ?? save.tp_cap} TP`
                    : `${stage.blue_tp_budget} TP`}
              </div>
            </button>
          );
        })}
      </div>

      <div className="panel campaign-briefing-panel">
        <div className="campaign-briefing-head">
          <div>
            <h2 style={{ margin: 0 }}>{stageMeta?.name ?? selectedStage.name}</h2>
            <p style={{ margin: "6px 0 0", fontSize: 13 }}>
              {stageMeta?.briefing ?? selectedStage.briefing}
            </p>
            <div className="campaign-rule-pills mono">
              <span>{dict.campaignSortieMaxHint.replace("{max}", String(sortieMax)).replace("{tp}", String(sortieBudget))}</span>
              <span>{dict.mapPresets[selectedStage.map_id ?? "open_ocean"] ?? selectedStage.map_id}</span>
              <span>{dict.timeSchedules[selectedStage.time_schedule_id ?? "default"] ?? selectedStage.time_schedule_id}</span>
              {selectedStage.id === "ch1_s01_mist_contact" && save.dockyard_unlocked && (
                <span className="badge">{dict.campaignStage1SoloNote}</span>
              )}
            </div>
          </div>
          <div className="campaign-launch-box">
            <button
              type="button"
              className="btn btn-primary campaign-launch-btn"
              disabled={!canLaunch || syncBusy}
              onClick={handleLaunch}
            >
              {stageLocked ? dict.campaignPreviewLockedBadge : dict.campaignLaunchBtn}
            </button>
            {sortieValidation && !sortieValidation.ok && (
              <div className="campaign-inline-err mono">
                {formatRefitValidationError(dict, sortieValidation.message ?? sortieValidation.error)}
              </div>
            )}
          </div>
        </div>
      </div>

      {!save.dockyard_unlocked ? (
        <div className="panel campaign-hero-preview">
          <div className="campaign-hero-preview-grid">
            <div className="campaign-hero-art">
              {heroHull && (
                <ShipPixelPortrait
                  hull={heroHull}
                  variant="plate"
                  blueprint={heroShip.blueprint}
                  dict={dict}
                  faction="blue"
                  flagship
                />
              )}
            </div>
            <div>
              <div className="campaign-hero-title-row">
                <h3 style={{ margin: 0 }}>{heroShip.blueprint.name}</h3>
                <span className="badge badge-warn">{dict.campaignHeroBadge}</span>
                <span className="mono muted">
                  {dict.hulls[heroShip.blueprint.hull_id] ?? heroShip.blueprint.hull_id} ·{" "}
                  {heroVal.ok && heroVal.design ? `${heroVal.design.total_tp} TP` : "75 TP"}
                </span>
              </div>
              <p className="muted" style={{ margin: "6px 0", fontSize: 13 }}>
                {dict.campaignHeroProtectedHint}
              </p>
              <p className="campaign-locked-note">{dict.campaignDockyardLockedNote}</p>
            </div>
          </div>
        </div>
      ) : (
        <div className="panel campaign-dockyard-panel">
          <div className="campaign-dockyard-bar">
            <div className="campaign-tabs">
              <button
                type="button"
                className={`btn btn-sm ${activeTab === "roster" ? "btn-primary" : ""}`}
                onClick={() => setActiveTab("roster")}
              >
                {dict.campaignTabRoster} ({save.roster.length}/{CAMPAIGN_MAX_ROSTER_SHIPS})
              </button>
              <button
                type="button"
                className={`btn btn-sm ${activeTab === "refit" ? "btn-primary" : ""}`}
                onClick={() => setActiveTab("refit")}
              >
                {dict.campaignTabRefit}
              </button>
              <button
                type="button"
                className={`btn btn-sm ${activeTab === "shop" ? "btn-primary" : ""}`}
                onClick={() => setActiveTab("shop")}
              >
                {dict.campaignTabShop}
              </button>
            </div>
            <span className="badge badge-ok">{dict.campaignDockyardUnlockedBadge}</span>
          </div>

          {activeTab === "roster" && (
            <div className="campaign-roster-grid">
              {save.roster.map((ship) => {
                const hull = catalog.hulls.find((h) => h.id === ship.blueprint.hull_id);
                const val = validateShip(ship.blueprint);
                const repairCost = hull ? computeHullRepairCost(hull.base_tp) : 25;
                const inSortie = selectedSortieIds.includes(ship.ship_id);
                return (
                  <div
                    key={ship.ship_id}
                    className={`campaign-ship-card ${ship.needs_repair ? "damaged" : ""} ${inSortie ? "selected" : ""}`}
                  >
                    <div className="campaign-ship-card-top">
                      {hull && (
                        <ShipPixelPortrait
                          hull={hull}
                          variant="thumbnail"
                          blueprint={ship.blueprint}
                          dict={dict}
                          faction="blue"
                          flagship={ship.is_hero}
                        />
                      )}
                      <div className="campaign-ship-card-info">
                        <div className="campaign-ship-name-row">
                          <strong>{ship.blueprint.name}</strong>
                          {ship.is_hero && (
                            <span className="badge badge-warn">{dict.campaignHeroBadge}</span>
                          )}
                          {ship.needs_repair && (
                            <span className="badge badge-danger">{dict.campaignNeedsRepairBadge}</span>
                          )}
                        </div>
                        <div className="muted mono" style={{ fontSize: 11 }}>
                          {dict.hulls[ship.blueprint.hull_id] ?? ship.blueprint.hull_id} ·{" "}
                          {val.ok && val.design ? `${val.design.total_tp} TP` : "--"}
                        </div>
                      </div>
                    </div>
                    <div className="campaign-ship-card-actions">
                      <label className="campaign-sortie-toggle">
                        <input
                          type="checkbox"
                          checked={inSortie}
                          disabled={ship.is_hero || ship.needs_repair || (!inSortie && selectedSortieIds.length >= sortieMax)}
                          onChange={() => handleToggleSortie(ship)}
                        />
                        <span>{dict.campaignRosterTitle}</span>
                      </label>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          setSelectedRosterShipId(ship.ship_id);
                          setActiveTab("refit");
                        }}
                      >
                        {dict.campaignTabRefit}
                      </button>
                      {ship.needs_repair && (
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={syncBusy || save.supply_points < repairCost}
                          onClick={() =>
                            void runAction({ kind: "repair_ship", ship_id: ship.ship_id })
                          }
                        >
                          {dict.campaignRepairBtn.replace("{cost}", String(repairCost))}
                        </button>
                      )}
                      {!ship.is_hero && (
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          disabled={syncBusy}
                          onClick={() =>
                            void runAction({ kind: "dismiss_ship", ship_id: ship.ship_id })
                          }
                        >
                          {dict.campaignDismissBtn}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {activeTab === "refit" && selectedRosterShip && refitDraft && draftHull && (
            <div className="campaign-refit-pane">
              <div className="campaign-refit-ship-strip">
                {save.roster.map((s) => (
                  <button
                    key={s.ship_id}
                    type="button"
                    className={`btn btn-sm ${s.ship_id === selectedRosterShip.ship_id ? "btn-primary" : ""}`}
                    onClick={() => setSelectedRosterShipId(s.ship_id)}
                  >
                    {s.blueprint.name}
                  </button>
                ))}
              </div>
              <div className="campaign-refit-grid">
                <div>
                  <label className="field-label">
                    <span>{dict.shipNameLabel}</span>
                    <input
                      className="input"
                      value={refitDraft.name}
                      disabled={selectedRosterShip.locked_identity}
                      maxLength={24}
                      onChange={(e) => setRefitDraft({ ...refitDraft, name: e.target.value })}
                    />
                  </label>
                  {selectedRosterShip.locked_identity && (
                    <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                      {dict.campaignHeroProtectedHint}
                    </div>
                  )}

                  <div className="campaign-subsystem-block">
                    <h4>{dict.secondaryPackageLabel}</h4>
                    <div className="campaign-pkg-list">
                      {getAllowedSecondaryPackages(draftHull).map((pkg) => {
                        const isUnlockable = UNLOCKABLE_SECONDARY_PACKAGES.includes(pkg);
                        const unlocked =
                          !isUnlockable ||
                          selectedRosterShip.unlocked_subsystems.secondary_packages.includes(pkg);
                        const active = (refitDraft.secondary_package ?? "Stock") === pkg;
                        return (
                          <div key={pkg} className="campaign-pkg-row">
                            <button
                              type="button"
                              className={`btn btn-sm ${active ? "btn-primary" : ""}`}
                              disabled={!unlocked}
                              onClick={() =>
                                setRefitDraft({
                                  ...refitDraft,
                                  secondary_package: pkg as SecondaryPackage,
                                })
                              }
                            >
                              {formatSecondaryPackageLabel(draftHull, pkg, dict)}
                            </button>
                            {isUnlockable &&
                              (unlocked ? (
                                <span className="badge badge-ok">{dict.campaignSubsystemUnlockedBadge}</span>
                              ) : (
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  disabled={syncBusy || save.supply_points < CAMPAIGN_SUBSYSTEM_UNLOCK_COST}
                                  onClick={() =>
                                    void runAction({
                                      kind: "unlock_subsystem",
                                      ship_id: selectedRosterShip.ship_id,
                                      category: "secondary",
                                      package_id: pkg,
                                    })
                                  }
                                >
                                  {dict.campaignSubsystemUnlockBtn.replace(
                                    "{cost}",
                                    String(CAMPAIGN_SUBSYSTEM_UNLOCK_COST),
                                  )}
                                </button>
                              ))}
                          </div>
                        );
                      })}
                    </div>

                    <h4>{dict.torpedoPackageLabel}</h4>
                    <div className="campaign-pkg-list">
                      {getAllowedTorpedoPackages(draftHull).map((pkg) => {
                        const isUnlockable = UNLOCKABLE_TORPEDO_PACKAGES.includes(pkg);
                        const unlocked =
                          !isUnlockable ||
                          selectedRosterShip.unlocked_subsystems.torpedo_packages.includes(pkg);
                        const active = (refitDraft.torpedo_package ?? "Stock") === pkg;
                        return (
                          <div key={pkg} className="campaign-pkg-row">
                            <button
                              type="button"
                              className={`btn btn-sm ${active ? "btn-primary" : ""}`}
                              disabled={!unlocked}
                              onClick={() =>
                                setRefitDraft({
                                  ...refitDraft,
                                  torpedo_package: pkg as TorpedoPackage,
                                })
                              }
                            >
                              {formatTorpedoPackageLabel(draftHull, pkg, dict)}
                            </button>
                            {isUnlockable &&
                              (unlocked ? (
                                <span className="badge badge-ok">{dict.campaignSubsystemUnlockedBadge}</span>
                              ) : (
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  disabled={syncBusy || save.supply_points < CAMPAIGN_SUBSYSTEM_UNLOCK_COST}
                                  onClick={() =>
                                    void runAction({
                                      kind: "unlock_subsystem",
                                      ship_id: selectedRosterShip.ship_id,
                                      category: "torpedo",
                                      package_id: pkg,
                                    })
                                  }
                                >
                                  {dict.campaignSubsystemUnlockBtn.replace(
                                    "{cost}",
                                    String(CAMPAIGN_SUBSYSTEM_UNLOCK_COST),
                                  )}
                                </button>
                              ))}
                          </div>
                        );
                      })}
                    </div>

                    <h4>{dict.propulsionPackageLabel}</h4>
                    <div className="campaign-pkg-list">
                      {getAllowedPropulsionPackages(draftHull).map((pkg) => {
                        const isUnlockable = UNLOCKABLE_PROPULSION_PACKAGES.includes(pkg);
                        const unlocked =
                          !isUnlockable ||
                          selectedRosterShip.unlocked_subsystems.propulsion_packages.includes(pkg);
                        const active = (refitDraft.propulsion_package ?? "Stock") === pkg;
                        return (
                          <div key={pkg} className="campaign-pkg-row">
                            <button
                              type="button"
                              className={`btn btn-sm ${active ? "btn-primary" : ""}`}
                              disabled={!unlocked}
                              onClick={() =>
                                setRefitDraft({
                                  ...refitDraft,
                                  propulsion_package: pkg as PropulsionPackage,
                                })
                              }
                            >
                              {formatPropulsionPackageLabel(draftHull, pkg, dict)}
                            </button>
                            {isUnlockable &&
                              (unlocked ? (
                                <span className="badge badge-ok">{dict.campaignSubsystemUnlockedBadge}</span>
                              ) : (
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  disabled={syncBusy || save.supply_points < CAMPAIGN_SUBSYSTEM_UNLOCK_COST}
                                  onClick={() =>
                                    void runAction({
                                      kind: "unlock_subsystem",
                                      ship_id: selectedRosterShip.ship_id,
                                      category: "propulsion",
                                      package_id: pkg,
                                    })
                                  }
                                >
                                  {dict.campaignSubsystemUnlockBtn.replace(
                                    "{cost}",
                                    String(CAMPAIGN_SUBSYSTEM_UNLOCK_COST),
                                  )}
                                </button>
                              ))}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <div>
                  <h4>
                    {dict.equipmentLabel} ({refitDraft.equipment_ids.length}/{draftHull.equipment_slots})
                  </h4>
                  <div className="campaign-eq-list">
                    {catalog.equipment
                      .filter((eq) => !eq.hidden && save.unlocked_equipment.includes(eq.id))
                      .map((eq) => {
                        const equipped = refitDraft.equipment_ids.includes(eq.id);
                        const owned = save.warehouse_equipment[eq.id] ?? 0;
                        const totalUsedOther =
                          (equippedCounts[eq.id] ?? 0) -
                          (selectedRosterShip.blueprint.equipment_ids.includes(eq.id) ? 1 : 0);
                        const compat = checkEquipmentCompatibility(eq, draftHull, refitDraft);
                        const stagePerm = checkCampaignEquipmentPermission(
                          selectedStage.rules,
                          eq.id,
                          !selectedRosterShip.is_hero,
                        );
                        const canAdd =
                          !equipped &&
                          compat.allowed &&
                          totalUsedOther < owned &&
                          refitDraft.equipment_ids.length < draftHull.equipment_slots;
                        return (
                          <div key={eq.id} className="campaign-eq-row">
                            <div>
                              <strong>{dict.equipment[eq.id] ?? eq.name}</strong>
                              <span className="mono muted" style={{ fontSize: 11, marginLeft: 8 }}>
                                {dict.campaignOwnedLabel}: {owned} · {dict.campaignEquippedLabel}:{" "}
                                {totalUsedOther + (equipped ? 1 : 0)}
                              </span>
                              {!stagePerm.allowed && (
                                <span className="badge" style={{ marginLeft: 6 }}>
                                  {dict.campaignStageBannedBadge}
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              className={`btn btn-sm ${equipped ? "btn-danger" : ""}`}
                              disabled={!equipped && !canAdd}
                              onClick={() => {
                                const nextEq = equipped
                                  ? refitDraft.equipment_ids.filter((id) => id !== eq.id)
                                  : [...refitDraft.equipment_ids, eq.id];
                                setRefitDraft({ ...refitDraft, equipment_ids: nextEq });
                              }}
                            >
                              {equipped ? dict.removeShipBtn : dict.addShipBtn}
                            </button>
                          </div>
                        );
                      })}
                  </div>

                  <div style={{ marginTop: 16, display: "flex", gap: 10, alignItems: "center" }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={syncBusy || !draftValidation?.ok}
                      onClick={() =>
                        void runAction(
                          {
                            kind: "refit_ship",
                            ship_id: selectedRosterShip.ship_id,
                            blueprint: refitDraft,
                          },
                          dict.campaignRefitSavedNotice,
                        )
                      }
                    >
                      {dict.campaignSaveRefitBtn}
                    </button>
                    <span className="mono muted">
                      {draftValidation?.ok && draftValidation.design
                        ? `${draftValidation.design.total_tp} TP`
                        : draftValidation?.message}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeTab === "shop" && (
            <div className="campaign-shop-grid">
              <div>
                <h3>{dict.campaignRecruitTitle}</h3>
                <label className="field-label" style={{ marginBottom: 8 }}>
                  <span>{dict.shipNameLabel}</span>
                  <input
                    className="input"
                    value={recruitName}
                    maxLength={24}
                    placeholder={dict.campaignRecruitNamePlaceholder}
                    onChange={(e) => setRecruitName(e.target.value)}
                  />
                </label>
                <div className="campaign-shop-list">
                  {save.unlocked_hulls.map((hullId) => {
                    const hull = catalog.hulls.find((h) => h.id === hullId);
                    if (!hull || hull.hidden || hull.campaign_only) return null;
                    const cost = computeHullRecruitCost(hull.base_tp);
                    const selected = recruitHullId === hullId;
                    return (
                      <div
                        key={hullId}
                        className={`campaign-shop-row ${selected ? "selected" : ""}`}
                        onClick={() => setRecruitHullId(hullId)}
                      >
                        <div>
                          <strong>{dict.hulls[hullId] ?? hull.name}</strong>
                          <span className="mono muted" style={{ fontSize: 11, marginLeft: 8 }}>
                            {hull.base_tp} TP
                          </span>
                        </div>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={
                            syncBusy ||
                            save.roster.length >= CAMPAIGN_MAX_ROSTER_SHIPS ||
                            save.supply_points < cost
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            const fallbackName =
                              recruitName.trim() || `${hull.ship_class}-${save.roster.length + 1}`;
                            void runAction({
                              kind: "recruit_ship",
                              hull_id: hullId,
                              name: fallbackName,
                            });
                            setRecruitName("");
                          }}
                        >
                          {dict.campaignRecruitBtn.replace("{cost}", String(cost))}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div>
                <h3>{dict.campaignShopTitle}</h3>
                <div className="campaign-shop-list">
                  {save.unlocked_equipment.map((eqId) => {
                    const eq = catalog.equipment.find((e) => e.id === eqId);
                    if (!eq || eq.hidden) return null;
                    const cost = computeEquipmentPurchaseCost(eq.tp_cost);
                    const owned = save.warehouse_equipment[eqId] ?? 0;
                    const used = equippedCounts[eqId] ?? 0;
                    return (
                      <div key={eqId} className="campaign-shop-row">
                        <div>
                          <strong>{dict.equipment[eqId] ?? eq.name}</strong>
                          <span className="mono muted" style={{ fontSize: 11, marginLeft: 8 }}>
                            {eq.tp_cost} TP · {dict.campaignOwnedLabel}: {owned} ({dict.campaignEquippedLabel}: {used})
                          </span>
                        </div>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={syncBusy || save.supply_points < cost}
                          onClick={() =>
                            void runAction({ kind: "buy_equipment", equipment_id: eqId, quantity: 1 })
                          }
                        >
                          {dict.campaignBuyBtn.replace("{cost}", String(cost))}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
