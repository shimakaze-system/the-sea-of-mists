import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  BLUEPRINT_SCHEMA_VERSION,
  type ArmorScheme,
  type BlueprintRecord,
  type CatalogData,
  type CvAirWingConfig,
  type HullDef,
  type PropulsionPackage,
  type SecondaryPackage,
  type ShipBlueprintConfig,
  type TorpedoPackage,
  type UserProfile,
} from "@som/protocol";
import { translateError, type TranslationDict } from "../i18n";
import { PixelIcon } from "../components/PixelIcon";
import { api } from "../lib/api";
import {
  deleteLocalBlueprint,
  downloadJsonFile,
  isSchemaV2Ships,
  loadLocalBlueprints,
  upsertLocalBlueprint,
  type LocalBlueprint,
} from "../lib/storage";
import { ShipPixelPortrait } from "../components/ShipPixelPortrait";
import { computeBallistics, validateFleet, validateShip } from "../wasm/engine";

interface DockyardPageProps {
  dict: TranslationDict;
  catalog: CatalogData;
  user: UserProfile | null;
  initialShareCode?: string;
}

function makeStockShip(hull: HullDef, name: string, flagship: boolean): ShipBlueprintConfig {
  return {
    schema_version: BLUEPRINT_SCHEMA_VERSION,
    name,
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
  };
}

export const DockyardPage: React.FC<DockyardPageProps> = ({
  dict,
  catalog,
  user,
  initialShareCode,
}) => {
  const [tpBudget, setTpBudget] = useState(1000);
  const [bpName, setBpName] = useState(dict.defaultBlueprintName);
  const [ships, setShips] = useState<ShipBlueprintConfig[]>(() =>
    JSON.parse(JSON.stringify(catalog.presets[0]?.ships ?? [])),
  );
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [refGunId, setRefGunId] = useState("gun_381_rn");
  const [publishPublic, setPublishPublic] = useState(true);
  const [shareCodeInput, setShareCodeInput] = useState(initialShareCode ?? "");
  const [localList, setLocalList] = useState<LocalBlueprint[]>(() => loadLocalBlueprints());
  const [cloudList, setCloudList] = useState<BlueprintRecord[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const sortedHulls = useMemo(() => {
    const order: Record<string, number> = {
      BB: 0,
      BC: 1,
      CA: 2,
      CL: 3,
      DD: 4,
      CV: 5,
      Merchant: 6,
    };
    return [...catalog.hulls]
      .filter((h) => h.ship_class !== "Merchant")
      .sort((a, b) => {
        const ca = order[a.ship_class] ?? 9;
        const cb = order[b.ship_class] ?? 9;
        if (ca !== cb) return ca - cb;
        const na = a.nation ?? "";
        const nb = b.nation ?? "";
        if (na !== nb) return na.localeCompare(nb);
        return a.id.localeCompare(b.id);
      });
  }, [catalog.hulls]);

  const sortedGuns = useMemo(
    () => [...catalog.guns].sort((a, b) => b.caliber_mm - a.caliber_mm || a.id.localeCompare(b.id)),
    [catalog.guns],
  );

  const loadCloud = async () => {
    try {
      const res = await api.listBlueprints("public");
      setCloudList(res.blueprints);
    } catch {
      // ignore offline
    }
  };

  useEffect(() => {
    void loadCloud();
  }, [user?.id]);

  useEffect(() => {
    if (!initialShareCode) return;
    api
      .getBlueprintByShareCode(initialShareCode)
      .then(({ blueprint }) => {
        if (!isSchemaV2Ships(blueprint.config_json)) {
          setError(dict.errors.legacy_blueprint_v1);
          return;
        }
        setBpName(blueprint.name);
        setTpBudget(blueprint.tp_budget);
        setShips(blueprint.config_json);
        setSelectedIdx(0);
        setNotice(`${dict.shareCodeLabel}: ${blueprint.share_code}`);
      })
      .catch((err) =>
        setError(translateError(dict, err instanceof Error ? err.message : String(err))),
      );
  }, [initialShareCode]);

  const fleetValidation = useMemo(() => validateFleet(ships, tpBudget), [ships, tpBudget]);
  const selectedShip = ships[selectedIdx] ?? null;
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

  const ballistics = useMemo(() => {
    if (!selectedHull || !selectedShip) return null;
    const belt = Math.max(0, selectedHull.belt_armor_mm + selectedShip.belt_delta_mm);
    const deck = Math.max(0, selectedHull.deck_armor_mm + selectedShip.deck_delta_mm);
    const turret = Math.max(
      0,
      (selectedHull.turret_armor_mm ?? 0) + (selectedShip.turret_delta_mm ?? 0),
    );
    return computeBallistics(
      refGunId,
      belt,
      deck,
      turret,
      selectedShip.armor_scheme ?? "AllOrNothing",
    );
  }, [refGunId, selectedHull, selectedShip]);

  const compatibleMainGuns = useMemo(() => {
    if (!selectedHull || !selectedRedline) return [];
    const hasTurrets = selectedHull.fore_turrets + selectedHull.aft_turrets > 0;
    if (!hasTurrets || selectedHull.ship_class === "Merchant") {
      return sortedGuns.filter((g) => g.id === selectedHull.main_gun_id);
    }
    return sortedGuns.filter((g) => {
      if (g.id === selectedHull.main_gun_id) return true;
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

  const updateShip = (idx: number, patch: Partial<ShipBlueprintConfig>) => {
    setShips((prev) =>
      prev.map((s, i) => {
        if (patch.flagship) {
          return i === idx ? { ...s, ...patch, flagship: true } : { ...s, flagship: false };
        }
        return i === idx ? { ...s, ...patch } : s;
      }),
    );
  };

  const addShip = () => {
    const hull = catalog.hulls.find((h) => h.id === "dd_v_and_w") ?? catalog.hulls[0];
    setShips((prev) => [...prev, makeStockShip(hull, `${hull.ship_class}-${prev.length + 1}`, prev.length === 0)]);
    setSelectedIdx(ships.length);
  };

  const removeShip = (idx: number) => {
    setShips((prev) => {
      const next = prev.filter((_, i) => i !== idx);
      if (next.length > 0 && !next.some((s) => s.flagship)) {
        next[0] = { ...next[0], flagship: true };
      }
      return next;
    });
    setSelectedIdx((i) => Math.max(0, Math.min(i, ships.length - 2)));
  };

  const handleSaveLocal = () => {
    if (!fleetValidation.ok) return;
    const id = `loc_${Date.now()}`;
    const next = upsertLocalBlueprint({
      id,
      name: bpName.trim() || dict.defaultCustomFleetName,
      tp_budget: tpBudget,
      ships,
      updated_at: Date.now(),
    });
    setLocalList(next);
    setNotice(dict.saveLocalBtn);
    setError(null);
  };

  const handleSaveCloud = async () => {
    setError(null);
    setNotice(null);
    if (!user || user.is_guest) {
      setError(dict.cloudPasskeyHint);
      return;
    }
    try {
      const { blueprint } = await api.createBlueprint({
        name: bpName.trim() || dict.defaultCustomFleetName,
        tp_budget: tpBudget,
        config_json: ships,
        is_public: publishPublic,
      });
      setNotice(`${dict.shareCodeLabel}: ${blueprint.share_code}`);
      await loadCloud();
    } catch (err) {
      setError(translateError(dict, err instanceof Error ? err.message : String(err)));
    }
  };

  const handleLoadShare = async () => {
    setError(null);
    setNotice(null);
    try {
      const { blueprint } = await api.getBlueprintByShareCode(shareCodeInput.trim());
      if (!isSchemaV2Ships(blueprint.config_json)) {
        setError(dict.errors.legacy_blueprint_v1);
        return;
      }
      setBpName(blueprint.name);
      setTpBudget(blueprint.tp_budget);
      setShips(blueprint.config_json);
      setSelectedIdx(0);
      setNotice(`${blueprint.name} (${blueprint.share_code})`);
    } catch (err) {
      setError(translateError(dict, err instanceof Error ? err.message : String(err)));
    }
  };

  const handleImportJson = async (file: File) => {
    try {
      if (file.size > 256 * 1024) {
        throw new Error(translateError(dict, "file_too_large"));
      }
      const text = await file.text();
      const data = JSON.parse(text) as {
        name?: string;
        tp_budget?: number;
        ships?: unknown;
      };
      if (!Array.isArray(data.ships)) throw new Error(dict.invalidBlueprintJson);
      if (!isSchemaV2Ships(data.ships)) {
        throw new Error(dict.errors.legacy_blueprint_v1);
      }
      const normalized: ShipBlueprintConfig[] = data.ships.map((raw) => {
        const s = raw as ShipBlueprintConfig;
        return {
          ...s,
          belt_delta_mm: Number(s.belt_delta_mm ?? 0) || 0,
          deck_delta_mm: Number(s.deck_delta_mm ?? 0) || 0,
          turret_delta_mm: Number(s.turret_delta_mm ?? 0) || 0,
          equipment_ids: Array.isArray(s.equipment_ids) ? s.equipment_ids : [],
          flagship: Boolean(s.flagship),
          ...(s.armor_scheme ? { armor_scheme: s.armor_scheme } : {}),
          secondary_package: s.secondary_package ?? "Stock",
          torpedo_package: s.torpedo_package ?? "Stock",
          propulsion_package: s.propulsion_package ?? "Stock",
        };
      });
      setBpName(data.name ?? dict.importedFleetName);
      setTpBudget(data.tp_budget ?? 1000);
      setShips(normalized);
      setSelectedIdx(0);
      setNotice(dict.jsonImportedNotice);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const adjustAirWing = (field: keyof CvAirWingConfig, delta: number) => {
    if (!selectedShip || !selectedHull || selectedHull.ship_class !== "CV") return;
    const cap =
      selectedHull.carrier_recon_flights +
      selectedHull.carrier_fighter_flights +
      selectedHull.carrier_torpedo_flights;
    const cur: CvAirWingConfig = selectedShip.cv_air_wing ?? {
      recon: selectedHull.carrier_recon_flights,
      fighter: selectedHull.carrier_fighter_flights,
      torpedo: selectedHull.carrier_torpedo_flights,
    };
    const nextVal = cur[field] + delta;
    if (nextVal < 0 || nextVal > cap) return;
    // Borrow from another slot when increasing, return to recon/fighter when decreasing
    const next: CvAirWingConfig = { ...cur, [field]: nextVal };
    if (delta > 0) {
      const donors: Array<keyof CvAirWingConfig> = (["recon", "fighter", "torpedo"] as const).filter(
        (k) => k !== field,
      );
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

  // Displacement bar computation for selected ship
  const exceededTons = (
    selectedValidation?.error as { DisplacementExceeded?: { displacement_tons?: number } } | undefined
  )?.DisplacementExceeded?.displacement_tons;
  const dispTons = selectedValidation?.design?.displacement_tons ?? exceededTons ?? selectedHull?.tonnage ?? 0;
  const stdTons = selectedHull?.tonnage ?? 1;
  const owTons = selectedHull?.overweight_tonnage ?? Math.round(stdTons * 1.09);
  const maxTons = selectedHull?.max_tonnage ?? Math.round(stdTons * 1.18);
  const dispRatio = Math.min(100, Math.max(0, (dispTons / Math.max(1, maxTons)) * 100));
  const owMarkerPct = Math.min(98, Math.max(5, (owTons / Math.max(1, maxTons)) * 100));
  const dispBand = dispTons > maxTons ? "exceeded" : dispTons > owTons ? "overweight" : "standard";

  const slotCap =
    selectedHull && selectedRedline
      ? Math.min(selectedHull.equipment_slots, selectedRedline.equipment_slots)
      : 0;

  return (
    <div className="page-container">
      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-ok">{notice}</div>}

      <div className="card" style={{ marginBottom: 14 }}>
        <div className="between">
          <div className="row">
            <h2 className="card-title">{dict.dockyardTitle}</h2>
            <span className="badge badge-navy mono">v{BLUEPRINT_SCHEMA_VERSION}</span>
            <span className={`badge ${fleetValidation.ok ? "badge-green" : "badge-crimson"}`}>
              {fleetValidation.ok ? dict.fleetValidBadge : dict.fleetInvalidBadge}
            </span>
            <span className="mono" style={{ fontSize: 13 }}>
              {dict.tpUsedLabel}: {fleetValidation.total_tp ?? "—"} / {tpBudget} TP
            </span>
          </div>

          <div className="row">
            <select
              className="select"
              style={{ width: 110 }}
              value={tpBudget}
              onChange={(e) => setTpBudget(Number(e.target.value))}
            >
              <option value={600}>600 TP</option>
              <option value={1000}>1000 TP</option>
              <option value={1500}>1500 TP</option>
            </select>
            {catalog.presets.map((p) => (
              <button
                key={p.id}
                className="btn btn-sm"
                onClick={() => {
                  setShips(JSON.parse(JSON.stringify(p.ships)));
                  setTpBudget(p.tp_budget);
                  setBpName(dict.presets[p.id] ?? p.id);
                  setSelectedIdx(0);
                }}
              >
                {dict.presets[p.id] ?? p.id}
              </button>
            ))}
          </div>
        </div>
        {!fleetValidation.ok && fleetValidation.message && (
          <div style={{ color: "var(--eu-alert-ink)", fontSize: 12, marginTop: 8 }}>
            {translateError(dict, fleetValidation.message)}
          </div>
        )}
      </div>

      <div className="grid-2" style={{ marginBottom: 16 }}>
        {/* Left: Fleet Roster + Ship Editor */}
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">{dict.playerFleetLabel}</h3>
            <button className="btn btn-sm btn-primary" onClick={addShip}>
              + {dict.addShipBtn}
            </button>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 14 }}>
            {ships.map((s, idx) => {
              const v = validateShip(s);
              const hullMeta = catalog.hulls.find((h) => h.id === s.hull_id);
              const isOw = Boolean(v.ok && v.design?.is_overweight);
              return (
                <div
                  key={idx}
                  onClick={() => setSelectedIdx(idx)}
                  className="between"
                  style={{
                    padding: "6px 10px",
                    border: `1px solid ${idx === selectedIdx ? "var(--eu-accent)" : "var(--eu-border-soft)"}`,
                    background: idx === selectedIdx ? "var(--eu-accent-soft)" : "var(--eu-surface-2)",
                    boxShadow: idx === selectedIdx ? "var(--eu-glow)" : undefined,
                    color: "var(--eu-ink)",
                    cursor: "pointer",
                  }}
                >
                  <div className="row" style={{ gap: 8 }}>
                    {hullMeta && (
                      <ShipPixelPortrait
                        hull={hullMeta}
                        variant="thumbnail"
                        blueprint={s}
                        flagship={s.flagship}
                      />
                    )}
                    {s.flagship && (
                      <span className="badge badge-brass">
                        <PixelIcon name="star" size={10} />
                      </span>
                    )}
                    <strong>{s.name}</strong>
                    {hullMeta?.nation && <span className="badge badge-navy">{hullMeta.nation}</span>}
                    <span className="badge badge-fog">{hullMeta?.ship_class ?? s.hull_id}</span>
                    {isOw && <span className="badge badge-brass">{dict.overweightBadge}</span>}
                  </div>
                  <div className="row">
                    <span
                      className={`mono ${v.ok ? "" : "badge badge-crimson"}`}
                      style={{ fontSize: 12 }}
                    >
                      {v.ok && v.design ? `${v.design.total_tp} TP` : "!"}
                    </span>
                    <button
                      className="btn btn-sm btn-danger"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeShip(idx);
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
              <ShipPixelPortrait
                hull={selectedHull}
                variant="plate"
                blueprint={selectedShip}
                dict={dict}
              />

              {/* Dual Budget Bars: Displacement + Ship TP */}
              <div
                style={{
                  background: "var(--eu-surface-2)",
                  border: "1px solid var(--eu-border-soft)",
                  padding: "8px 10px",
                  marginTop: 8,
                  marginBottom: 10,
                }}
              >
                <div className="between" style={{ fontSize: 12, marginBottom: 4 }}>
                  <strong
                    data-hint-title={dict.displacementLabel}
                    data-hint={dict.actionHints.displacement}
                    data-hint-pos="top"
                  >
                    {dict.displacementLabel}:{" "}
                    <span className="mono">
                      {dispTons.toLocaleString()} / {maxTons.toLocaleString()} t
                    </span>
                  </strong>
                  <span
                    className={`badge ${
                      dispBand === "exceeded"
                        ? "badge-crimson"
                        : dispBand === "overweight"
                          ? "badge-brass"
                          : "badge-green"
                    }`}
                  >
                    {dispBand === "exceeded"
                      ? dict.dispExceededBadge
                      : dispBand === "overweight"
                        ? dict.overweightPenaltyBadge
                        : dict.dispSafeBadge}
                  </span>
                </div>
                <div
                  style={{
                    position: "relative",
                    height: 10,
                    background: "var(--eu-bg)",
                    border: "1px solid var(--eu-border-soft)",
                    overflow: "hidden",
                    marginBottom: 6,
                  }}
                >
                  <div
                    style={{
                      width: `${dispRatio}%`,
                      height: "100%",
                      background:
                        dispBand === "exceeded"
                          ? "var(--eu-alert)"
                          : dispBand === "overweight"
                            ? "var(--eu-accent)"
                            : "var(--eu-mint)",
                      transition: "width 120ms ease",
                    }}
                  />
                  <div
                    style={{
                      position: "absolute",
                      top: 0,
                      bottom: 0,
                      left: `${owMarkerPct}%`,
                      width: 2,
                      background: "var(--eu-ink)",
                    }}
                  />
                </div>
                <div className="between" style={{ fontSize: 11, color: "var(--eu-muted)" }}>
                  <span>
                    {dict.stdTonnageLabel}: {stdTons.toLocaleString()}t · {dict.owThresholdLabel}:{" "}
                    {owTons.toLocaleString()}t
                  </span>
                  {selectedValidation?.ok && selectedValidation.design && (
                    <span className="mono">
                      {selectedValidation.design.total_tp} TP
                      {selectedValidation.design.total_tp < selectedHull.base_tp
                        ? ` (${dict.tpRefundNote})`
                        : ` (${dict.baseTpLabel} ${selectedHull.base_tp})`}
                      {" · "}
                      {selectedValidation.design.max_speed_hex} {dict.hexUnit} /{" "}
                      {selectedValidation.design.cruise_knots.toFixed(1)} kt
                    </span>
                  )}
                </div>
              </div>

              <div className="grid-2">
                <div className="field">
                  <label className="label">{dict.shipNameLabel}</label>
                  <input
                    className="input"
                    value={selectedShip.name}
                    onChange={(e) => updateShip(selectedIdx, { name: e.target.value })}
                    maxLength={24}
                  />
                </div>
                <div className="field">
                  <label className="label">{dict.hullLabel}</label>
                  <select
                    className="select"
                    value={selectedShip.hull_id}
                    onChange={(e) => {
                      const nextHull = catalog.hulls.find((h) => h.id === e.target.value);
                      if (!nextHull) return;
                      updateShip(
                        selectedIdx,
                        makeStockShip(nextHull, selectedShip.name, selectedShip.flagship),
                      );
                    }}
                  >
                    {sortedHulls.map((h) => (
                      <option key={h.id} value={h.id}>
                        {dict.hulls[h.id] ?? h.name} ({h.base_tp} TP)
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Nation-Lineage Core Subsystems */}
              <div className="grid-2">
                <div
                  className="field"
                  data-hint-title={dict.mainGunLabel}
                  data-hint={dict.actionHints.mainGunSwap}
                  data-hint-pos="top"
                >
                  <label className="label">{dict.mainGunLabel}</label>
                  <select
                    className="select"
                    value={selectedShip.main_gun_override ?? selectedHull.main_gun_id}
                    disabled={
                      selectedHull.ship_class === "Merchant" ||
                      selectedHull.fore_turrets + selectedHull.aft_turrets === 0
                    }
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
                <div className="field" style={{ display: "flex", alignItems: "flex-end" }}>
                  <label
                    className="row"
                    style={{ fontSize: 13, cursor: "pointer", paddingBottom: 6 }}
                    data-hint-title={dict.flagshipLabel}
                    data-hint={dict.actionHints.flagship}
                    data-hint-pos="top"
                  >
                    <input
                      type="checkbox"
                      checked={selectedShip.flagship}
                      onChange={(e) => updateShip(selectedIdx, { flagship: e.target.checked })}
                    />
                    {dict.flagshipLabel}
                  </label>
                </div>
              </div>

              {selectedHull.ship_class !== "Merchant" && (
                <div className="grid-2">
                  <div
                    className="field"
                    data-hint-title={dict.secondaryPackageLabel}
                    data-hint={dict.actionHints.secondaryPackage}
                    data-hint-pos="top"
                  >
                    <label className="label">{dict.secondaryPackageLabel}</label>
                    <select
                      className="select"
                      value={selectedShip.secondary_package ?? "Stock"}
                      onChange={(e) =>
                        updateShip(selectedIdx, {
                          secondary_package: e.target.value as SecondaryPackage,
                        })
                      }
                    >
                      <option value="Stock">{dict.secondaryPackages.Stock}</option>
                      {["BB", "BC", "CA"].includes(selectedHull.ship_class) &&
                        !(
                          selectedHull.secondary_barrels >= 8 &&
                          selectedHull.secondary_gun_id ===
                            ({
                              RN: "gun_152_rn",
                              IJN: "gun_140_ijn",
                              USN: "gun_152_usn",
                              KM: "gun_150_km",
                              MN: "gun_155_mn",
                            }[selectedHull.nation ?? ""] ?? "gun_152_rn")
                        ) && (
                          <option value="HeavyAntiSurface">
                            {dict.secondaryPackages.HeavyAntiSurface}
                          </option>
                        )}
                      {selectedHull.ship_class !== "DD" && (
                        <option value="DualPurposeAa">
                          {dict.secondaryPackages.DualPurposeAa}
                        </option>
                      )}
                      <option value="CloseInAaBoost">{dict.secondaryPackages.CloseInAaBoost}</option>
                      {selectedHull.secondary_barrels > 0 && (
                        <option value="Removed">{dict.secondaryPackages.Removed}</option>
                      )}
                    </select>
                  </div>

                  <div
                    className="field"
                    data-hint-title={dict.propulsionPackageLabel}
                    data-hint={dict.actionHints.propulsionPackage}
                    data-hint-pos="top"
                  >
                    <label className="label">{dict.propulsionPackageLabel}</label>
                    <select
                      className="select"
                      value={selectedShip.propulsion_package ?? "Stock"}
                      onChange={(e) =>
                        updateShip(selectedIdx, {
                          propulsion_package: e.target.value as PropulsionPackage,
                        })
                      }
                    >
                      <option value="Stock">{dict.propulsionPackages.Stock}</option>
                      <option value="HighPressureBoost">
                        {dict.propulsionPackages.HighPressureBoost}
                      </option>
                      {selectedHull.ship_class !== "DD" && (
                        <option value="CompartmentalizedRedundancy">
                          {dict.propulsionPackages.CompartmentalizedRedundancy}
                        </option>
                      )}
                    </select>
                  </div>
                </div>
              )}

              {selectedHull.torpedo_tubes > 0 && (
                <div
                  className="field"
                  data-hint-title={dict.torpedoPackageLabel}
                  data-hint={dict.actionHints.torpedoPackage}
                  data-hint-pos="top"
                >
                  <label className="label">{dict.torpedoPackageLabel}</label>
                  <select
                    className="select"
                    value={selectedShip.torpedo_package ?? "Stock"}
                    onChange={(e) =>
                      updateShip(selectedIdx, {
                        torpedo_package: e.target.value as TorpedoPackage,
                      })
                    }
                  >
                    <option value="Stock">{dict.torpedoPackages.Stock}</option>
                    <option value="HeavyOrOxygen">
                      {selectedHull.nation === "IJN"
                        ? dict.torpedoPackages.HeavyOxygenIjn
                        : dict.torpedoPackages.HeavyOrOxygen}
                    </option>
                    <option value="Removed">{dict.torpedoPackages.Removed}</option>
                  </select>
                </div>
              )}

              {/* CV Air Wing Squadron Allocator */}
              {selectedHull.ship_class === "CV" && (() => {
                const cap =
                  selectedHull.carrier_recon_flights +
                  selectedHull.carrier_fighter_flights +
                  selectedHull.carrier_torpedo_flights;
                const wing: CvAirWingConfig = selectedShip.cv_air_wing ?? {
                  recon: selectedHull.carrier_recon_flights,
                  fighter: selectedHull.carrier_fighter_flights,
                  torpedo: selectedHull.carrier_torpedo_flights,
                };
                return (
                  <div
                    style={{
                      border: "1px solid var(--eu-border-soft)",
                      background: "var(--eu-surface-2)",
                      padding: "8px 10px",
                      marginBottom: 10,
                    }}
                    data-hint-title={dict.cvAirWingLabel}
                    data-hint={dict.actionHints.cvAirWing}
                    data-hint-pos="top"
                  >
                    <div className="between" style={{ fontSize: 12, marginBottom: 6 }}>
                      <strong>{dict.cvAirWingLabel}</strong>
                      <span className="mono badge badge-navy">
                        {wing.recon + wing.fighter + wing.torpedo} / {cap}
                      </span>
                    </div>
                    <div className="grid-3" style={{ gap: 8 }}>
                      {(
                        [
                          ["recon", dict.airKinds.Recon],
                          ["fighter", dict.airKinds.Fighter],
                          ["torpedo", dict.airKinds.Torpedo],
                        ] as Array<[keyof CvAirWingConfig, string]>
                      ).map(([k, label]) => (
                        <div key={k} className="between" style={{ fontSize: 12 }}>
                          <span>{label}</span>
                          <div className="row" style={{ gap: 4 }}>
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={wing[k] <= 0}
                              onClick={() => adjustAirWing(k, -1)}
                            >
                              -
                            </button>
                            <span className="mono" style={{ minWidth: 14, textAlign: "center" }}>
                              {wing[k]}
                            </span>
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={wing[k] >= cap}
                              onClick={() => adjustAirWing(k, 1)}
                            >
                              +
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })()}

              {/* 4D Protection Scheme + Sliders */}
              <div
                className="field"
                data-hint-title={dict.armorSchemeLabel}
                data-hint={dict.actionHints.armorScheme}
                data-hint-pos="top"
              >
                <label className="label">{dict.armorSchemeLabel}</label>
                <div className="row" style={{ gap: 6 }}>
                  {(["AllOrNothing", "Distributed"] as ArmorScheme[]).map((scheme) => {
                    const active = (selectedShip.armor_scheme ?? "AllOrNothing") === scheme;
                    return (
                      <button
                        key={scheme}
                        type="button"
                        className={`btn btn-sm ${active ? "btn-navy" : ""}`}
                        onClick={() => updateShip(selectedIdx, { armor_scheme: scheme })}
                      >
                        {dict.armorSchemes[scheme]}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid-2">
                <div
                  className="field"
                  data-hint-title={dict.beltArmorLabel}
                  data-hint={dict.actionHints.beltArmor}
                  data-hint-pos="top"
                >
                  <label className="label">
                    {dict.beltArmorLabel}: {selectedHull.belt_armor_mm + selectedShip.belt_delta_mm}{" "}
                    mm
                  </label>
                  <input
                    type="range"
                    style={{ width: "100%" }}
                    min={selectedRedline.belt_min_mm - selectedHull.belt_armor_mm}
                    max={selectedRedline.belt_max_mm - selectedHull.belt_armor_mm}
                    step={5}
                    value={selectedShip.belt_delta_mm}
                    onChange={(e) =>
                      updateShip(selectedIdx, { belt_delta_mm: Number(e.target.value) })
                    }
                  />
                </div>
                <div
                  className="field"
                  data-hint-title={dict.deckArmorLabel}
                  data-hint={dict.actionHints.deckArmor}
                  data-hint-pos="top"
                >
                  <label className="label">
                    {dict.deckArmorLabel}: {selectedHull.deck_armor_mm + selectedShip.deck_delta_mm}{" "}
                    mm
                  </label>
                  <input
                    type="range"
                    style={{ width: "100%" }}
                    min={selectedRedline.deck_min_mm - selectedHull.deck_armor_mm}
                    max={selectedRedline.deck_max_mm - selectedHull.deck_armor_mm}
                    step={5}
                    value={selectedShip.deck_delta_mm}
                    onChange={(e) =>
                      updateShip(selectedIdx, { deck_delta_mm: Number(e.target.value) })
                    }
                  />
                </div>
              </div>

              <div className="grid-2">
                <div
                  className="field"
                  data-hint-title={dict.turretArmorLabel}
                  data-hint={dict.actionHints.turretArmor}
                  data-hint-pos="top"
                >
                  <label className="label">
                    {dict.turretArmorLabel}:{" "}
                    {(selectedHull.turret_armor_mm ?? 0) + (selectedShip.turret_delta_mm ?? 0)} mm
                  </label>
                  <input
                    type="range"
                    style={{ width: "100%" }}
                    min={(selectedRedline.turret_min_mm ?? 0) - (selectedHull.turret_armor_mm ?? 0)}
                    max={(selectedRedline.turret_max_mm ?? 0) - (selectedHull.turret_armor_mm ?? 0)}
                    step={5}
                    disabled={
                      selectedHull.ship_class === "Merchant" ||
                      (selectedRedline.turret_max_mm ?? 0) <= (selectedRedline.turret_min_mm ?? 0)
                    }
                    value={selectedShip.turret_delta_mm ?? 0}
                    onChange={(e) =>
                      updateShip(selectedIdx, { turret_delta_mm: Number(e.target.value) })
                    }
                  />
                </div>
                <div
                  className="field"
                  data-hint-title={dict.tdsLevelLabel}
                  data-hint={dict.actionHints.tdsLevel}
                  data-hint-pos="top"
                >
                  <label className="label">
                    {dict.tdsLevelLabel}: Lv.{selectedShip.tds_level ?? selectedHull.stock_tds_level ?? 0}{" "}
                    / {selectedRedline.max_tds_level ?? 0}{" "}
                    {selectedValidation?.design && (
                      <span className="mono" style={{ fontWeight: 400 }}>
                        ({Math.round(selectedValidation.design.torpedo_defense * 100)}%)
                      </span>
                    )}
                  </label>
                  <input
                    type="range"
                    style={{ width: "100%" }}
                    min={0}
                    max={selectedRedline.max_tds_level ?? 0}
                    step={1}
                    disabled={(selectedRedline.max_tds_level ?? 0) === 0}
                    value={selectedShip.tds_level ?? selectedHull.stock_tds_level ?? 0}
                    onChange={(e) =>
                      updateShip(selectedIdx, { tds_level: Number(e.target.value) })
                    }
                  />
                </div>
              </div>

              {/* Unified 2-4 General Equipment Pool with Mutex Enforcement */}
              <div className="field">
                <label className="label">
                  {dict.equipmentLabel} ({selectedShip.equipment_ids.length}/{slotCap})
                </label>
                <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
                  {catalog.equipment
                    .filter((eq) => eq.allowed_classes.includes(selectedHull.ship_class))
                    .map((eq) => {
                      const checked = selectedShip.equipment_ids.includes(eq.id);
                      const conflictId =
                        eq.mutex_group && !checked ? installedMutexGroups.get(eq.mutex_group) : undefined;
                      const slotFull = !checked && selectedShip.equipment_ids.length >= slotCap;
                      const disabled = Boolean(conflictId || slotFull);
                      const eqHint =
                        dict.actionHints.equipment[
                          eq.id as keyof typeof dict.actionHints.equipment
                        ];
                      const hintExtra = conflictId
                        ? ` (${dict.mutexConflictLabel}: ${dict.equipment[conflictId] ?? conflictId})`
                        : "";
                      return (
                        <label
                          key={eq.id}
                          className={`badge ${checked ? "badge-navy" : conflictId ? "badge-crimson" : "badge-fog"}`}
                          style={{
                            cursor: disabled ? "not-allowed" : "pointer",
                            opacity: disabled ? 0.6 : 1,
                            gap: 4,
                          }}
                          data-hint-title={dict.equipment[eq.id] ?? eq.name}
                          data-hint-tag={`+${eq.tp_cost} ${dict.tpUnit} · +${eq.tonnage_cost ?? 0}t`}
                          data-hint={`${eqHint ?? ""}${hintExtra}`}
                          data-hint-pos="top"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={disabled}
                            onChange={(e) => {
                              const next = e.target.checked
                                ? [...selectedShip.equipment_ids, eq.id]
                                : selectedShip.equipment_ids.filter((x) => x !== eq.id);
                              updateShip(selectedIdx, { equipment_ids: next });
                            }}
                          />
                          {dict.equipment[eq.id] ?? eq.name} (+{eq.tp_cost}
                          {(eq.tonnage_cost ?? 0) > 0 ? ` / ${eq.tonnage_cost}t` : ""})
                          {conflictId && <span> [{dict.mutexBadge}]</span>}
                        </label>
                      );
                    })}
                </div>
              </div>

              {selectedValidation && !selectedValidation.ok && (
                <div className="alert alert-error">
                  {translateError(dict, selectedValidation.message ?? "")}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right: Ballistics & Immunity Zone Preview (Belt / Deck / Turret) */}
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">{dict.ballisticsTitle}</h3>
            <select
              className="select"
              style={{ width: 210 }}
              value={refGunId}
              onChange={(e) => setRefGunId(e.target.value)}
            >
              {sortedGuns.map((g) => (
                <option key={g.id} value={g.id}>
                  {dict.guns[g.id] ?? g.name}
                </option>
              ))}
            </select>
          </div>

          {ballistics && (
            <>
              <div className="alert alert-warn mono" style={{ fontSize: 12, marginBottom: 8 }}>
                <div>
                  {dict.immunityZoneLabel}:{" "}
                  {ballistics.immunity_zone
                    ? `${ballistics.immunity_zone[0]} – ${ballistics.immunity_zone[1]} ${dict.hexUnit}`
                    : dict.noImmunityZone}
                </div>
                <div>
                  {dict.turretImmunityZoneLabel}:{" "}
                  {ballistics.turret_immunity_zone
                    ? `${ballistics.turret_immunity_zone[0]} – ${ballistics.turret_immunity_zone[1]} ${dict.hexUnit}`
                    : dict.noImmunityZone}
                </div>
              </div>

              {/* Compact visual bar strip */}
              <div style={{ display: "flex", gap: 2, marginBottom: 10 }}>
                {ballistics.rows.map((r) => (
                  <div
                    key={r.range_hex}
                    data-hint-title={`${r.range_hex} ${dict.hexUnit}`}
                    data-hint={`${r.zone === "immune" ? dict.zoneImmune : r.zone === "deck_pen" ? dict.zoneDeck : dict.zoneBelt} · ${dict.turretPenCol}: ${r.turret_pen ? dict.turretPenYes : dict.turretPenNo}`}
                    data-hint-pos="top"
                    style={{
                      flex: 1,
                      height: 18,
                      background:
                        r.zone === "immune"
                          ? "var(--eu-mint-soft)"
                          : r.zone === "deck_pen"
                            ? "var(--eu-accent-soft)"
                            : "var(--eu-alert-soft)",
                      border:
                        r.zone === "immune"
                          ? "1px solid var(--eu-mint)"
                          : r.zone === "deck_pen"
                            ? "1px solid var(--eu-accent)"
                            : "1px solid var(--eu-alert)",
                      color: "var(--eu-ink)",
                      fontSize: 9,
                      display: "grid",
                      placeItems: "center",
                      fontFamily: "var(--eva-mono)",
                    }}
                  >
                    {r.range_hex}
                  </div>
                ))}
              </div>

              <div style={{ maxHeight: 330, overflowY: "auto" }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>{dict.rangeHexCol}</th>
                      <th>{dict.beltPenCol}</th>
                      <th>{dict.deckPenCol}</th>
                      <th>{dict.turretPenCol}</th>
                      <th>{dict.angleCol}</th>
                      <th>{dict.accCol}</th>
                      <th>{dict.zoneCol}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ballistics.rows.map((r) => (
                      <tr key={r.range_hex}>
                        <td className="mono">{r.range_hex}</td>
                        <td className="mono">{r.belt_pen_mm.toFixed(0)}</td>
                        <td className="mono">{r.deck_pen_mm.toFixed(0)}</td>
                        <td className="mono">
                          {(r.turret_pen_mm ?? r.belt_pen_mm * 0.94).toFixed(0)}{" "}
                          <span
                            className={`badge ${r.turret_pen ? "badge-crimson" : "badge-green"}`}
                            style={{ fontSize: 9, padding: "0 3px" }}
                          >
                            {r.turret_pen ? dict.turretPenYes : dict.turretPenNo}
                          </span>
                        </td>
                        <td className="mono">{r.angle_of_fall_deg.toFixed(1)}</td>
                        <td className="mono">{Math.round(r.base_acc * 100)}%</td>
                        <td>
                          <span
                            className={`badge ${
                              r.zone === "immune"
                                ? "badge-green"
                                : r.zone === "deck_pen"
                                  ? "badge-brass"
                                  : "badge-crimson"
                            }`}
                          >
                            {r.zone === "immune"
                              ? dict.zoneImmune
                              : r.zone === "deck_pen"
                                ? dict.zoneDeck
                                : dict.zoneBelt}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Save / Import / Share Panel */}
      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">{dict.localBlueprintsTitle}</h3>
          </div>
          <div className="field">
            <label className="label">{dict.blueprintNameLabel}</label>
            <input
              className="input"
              value={bpName}
              onChange={(e) => setBpName(e.target.value)}
              maxLength={40}
            />
          </div>
          <div className="row" style={{ marginBottom: 10 }}>
            <button
              className="btn btn-navy btn-sm"
              onClick={handleSaveLocal}
              disabled={!fleetValidation.ok}
            >
              {dict.saveLocalBtn}
            </button>
            <button
              className="btn btn-primary btn-sm"
              disabled={!fleetValidation.ok}
              onClick={handleSaveCloud}
            >
              {dict.saveCloudBtn}
            </button>
            <label className="row" style={{ fontSize: 12 }}>
              <input
                type="checkbox"
                checked={publishPublic}
                onChange={(e) => setPublishPublic(e.target.checked)}
              />
              {dict.publishPublicLabel}
            </label>
          </div>
          <div className="row" style={{ marginBottom: 12 }}>
            <button
              className="btn btn-sm"
              onClick={() =>
                downloadJsonFile(`${bpName.replace(/\s+/g, "_")}.json`, {
                  schema_version: BLUEPRINT_SCHEMA_VERSION,
                  name: bpName,
                  tp_budget: tpBudget,
                  ships,
                })
              }
            >
              {dict.exportJson}
            </button>
            <button className="btn btn-sm" onClick={() => fileInputRef.current?.click()}>
              {dict.importJson}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImportJson(f);
              }}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {localList.map((bp) => (
              <div
                key={bp.id}
                className="between"
                style={{ fontSize: 12, padding: "4px 6px", border: "1px solid var(--eu-border-soft)", background: "var(--eu-surface-2)" }}
              >
                <span>
                  <strong>{bp.name}</strong> ({bp.tp_budget} TP)
                </span>
                <div className="row">
                  <button
                    className="btn btn-sm"
                    onClick={() => {
                      if (!isSchemaV2Ships(bp.ships)) {
                        setError(dict.errors.legacy_blueprint_v1);
                        return;
                      }
                      setBpName(bp.name);
                      setTpBudget(bp.tp_budget);
                      setShips(bp.ships);
                      setSelectedIdx(0);
                    }}
                  >
                    {dict.loadBtn}
                  </button>
                  <button
                    className="btn btn-sm btn-danger"
                    onClick={() => setLocalList(deleteLocalBlueprint(bp.id))}
                  >
                    {dict.delete}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <h3 className="card-title">{dict.cloudBlueprintsTitle}</h3>
          </div>
          <div className="row" style={{ marginBottom: 10 }}>
            <input
              className="input mono"
              style={{ flex: 1, textTransform: "uppercase" }}
              placeholder={dict.shareCodeLabel}
              value={shareCodeInput}
              onChange={(e) => setShareCodeInput(e.target.value)}
            />
            <button className="btn btn-navy btn-sm" onClick={handleLoadShare}>
              {dict.loadShareCodeBtn}
            </button>
          </div>
          {(!user || user.is_guest) && (
            <div style={{ fontSize: 12, color: "var(--eu-muted)", marginBottom: 8 }}>
              {dict.cloudPasskeyHint}
            </div>
          )}
          <div
            style={{
              maxHeight: 210,
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            {cloudList.map((bp) => (
              <div
                key={bp.id}
                className="between"
                style={{ fontSize: 12, padding: "4px 6px", border: "1px solid var(--eu-border-soft)", background: "var(--eu-surface-2)" }}
              >
                <span>
                  <strong>{bp.name}</strong>{" "}
                  <span className="mono badge badge-fog">{bp.share_code}</span>{" "}
                  <span style={{ color: "var(--eu-muted)" }}>
                    {bp.total_tp}/{bp.tp_budget} TP · {bp.owner_name}
                  </span>
                </span>
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    if (!isSchemaV2Ships(bp.config_json)) {
                      setError(dict.errors.legacy_blueprint_v1);
                      return;
                    }
                    setBpName(bp.name);
                    setTpBudget(bp.tp_budget);
                    setShips(bp.config_json);
                    setSelectedIdx(0);
                  }}
                >
                  {dict.loadBtn}
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
