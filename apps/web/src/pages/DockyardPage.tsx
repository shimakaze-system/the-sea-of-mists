import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  BlueprintRecord,
  CatalogData,
  ShipBlueprintConfig,
  UserProfile,
} from "@som/protocol";
import { translateError, type TranslationDict } from "../i18n";
import { api } from "../lib/api";
import {
  deleteLocalBlueprint,
  downloadJsonFile,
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
    return [...catalog.hulls].sort((a, b) => {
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
        setBpName(blueprint.name);
        setTpBudget(blueprint.tp_budget);
        setShips(blueprint.config_json);
        setSelectedIdx(0);
        setNotice(`${dict.shareCodeLabel}: ${blueprint.share_code}`);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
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
    return computeBallistics(refGunId, belt, deck);
  }, [refGunId, selectedHull, selectedShip]);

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
    setShips((prev) => [
      ...prev,
      {
        name: `${hull.ship_class}-${prev.length + 1}`,
        hull_id: hull.id,
        main_gun_override: null,
        belt_delta_mm: 0,
        deck_delta_mm: 0,
        equipment_ids: [],
        flagship: prev.length === 0,
      },
    ]);
    setSelectedIdx(ships.length);
  };

  const removeShip = (idx: number) => {
    setShips((prev) => prev.filter((_, i) => i !== idx));
    setSelectedIdx((i) => Math.max(0, Math.min(i, ships.length - 2)));
  };

  const handleSaveLocal = () => {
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
      const text = await file.text();
      const data = JSON.parse(text) as { name?: string; tp_budget?: number; ships?: ShipBlueprintConfig[] };
      if (!Array.isArray(data.ships)) throw new Error(dict.invalidBlueprintJson);
      setBpName(data.name ?? dict.importedFleetName);
      setTpBudget(data.tp_budget ?? 1000);
      setShips(data.ships);
      setSelectedIdx(0);
      setNotice(dict.jsonImportedNotice);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="page-container">
      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-ok">{notice}</div>}

      <div className="card" style={{ marginBottom: 14 }}>
        <div className="between">
          <div className="row">
            <h2 className="card-title">{dict.dockyardTitle}</h2>
            <span className={`badge ${fleetValidation.ok ? "badge-green" : "badge-crimson"}`}>
              {fleetValidation.ok ? dict.fleetValidBadge : dict.fleetInvalidBadge}
            </span>
            <span className="mono" style={{ fontSize: 13, fontWeight: 700 }}>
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
          <div style={{ color: "#8E2A2A", fontSize: 12, marginTop: 8 }}>
            {fleetValidation.message}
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
              return (
                <div
                  key={idx}
                  onClick={() => setSelectedIdx(idx)}
                  className="between"
                  style={{
                    padding: "6px 10px",
                    border: `2px solid ${idx === selectedIdx ? "#A67C2E" : "#CBD7DF"}`,
                    background: idx === selectedIdx ? "#FFF9EA" : "#FFFFFF",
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
                    {s.flagship && <span className="badge badge-brass">★</span>}
                    <strong>{s.name}</strong>
                    {hullMeta?.nation && <span className="badge badge-navy">{hullMeta.nation}</span>}
                    <span className="badge badge-fog">{hullMeta?.ship_class ?? s.hull_id}</span>
                  </div>
                  <div className="row">
                    <span className={`mono ${v.ok ? "" : "badge badge-crimson"}`} style={{ fontSize: 12 }}>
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
            <div style={{ borderTop: "2px solid #E5EDF2", paddingTop: 12 }}>
              <ShipPixelPortrait
                hull={selectedHull}
                variant="plate"
                blueprint={selectedShip}
                dict={dict}
              />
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
                    onChange={(e) =>
                      updateShip(selectedIdx, {
                        hull_id: e.target.value,
                        main_gun_override: null,
                        belt_delta_mm: 0,
                        deck_delta_mm: 0,
                        equipment_ids: [],
                      })
                    }
                  >
                    {sortedHulls.map((h) => (
                      <option key={h.id} value={h.id}>
                        {dict.hulls[h.id] ?? h.name} ({h.base_tp} TP)
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid-2">
                <div className="field">
                  <label className="label">{dict.mainGunLabel}</label>
                  <select
                    className="select"
                    value={selectedShip.main_gun_override ?? selectedHull.main_gun_id}
                    onChange={(e) =>
                      updateShip(selectedIdx, {
                        main_gun_override:
                          e.target.value === selectedHull.main_gun_id ? null : e.target.value,
                      })
                    }
                  >
                    {sortedGuns
                      .filter(
                        (g) =>
                          g.caliber_mm >= selectedRedline.caliber_min_mm &&
                          g.caliber_mm <= selectedRedline.caliber_max_mm,
                      )
                      .map((g) => (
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

              <div className="grid-2">
                <div
                  className="field"
                  data-hint-title={dict.beltArmorLabel}
                  data-hint={dict.actionHints.beltArmor}
                  data-hint-pos="top"
                >
                  <label className="label">
                    {dict.beltArmorLabel}: {selectedHull.belt_armor_mm + selectedShip.belt_delta_mm} mm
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
                    {dict.deckArmorLabel}: {selectedHull.deck_armor_mm + selectedShip.deck_delta_mm} mm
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

              <div className="field">
                <label className="label">
                  {dict.equipmentLabel} ({selectedShip.equipment_ids.length}/{selectedHull.equipment_slots})
                </label>
                <div className="row">
                  {catalog.equipment
                    .filter((eq) => eq.allowed_classes.includes(selectedHull.ship_class))
                    .map((eq) => {
                      const checked = selectedShip.equipment_ids.includes(eq.id);
                      const eqHint = dict.actionHints.equipment[eq.id as keyof typeof dict.actionHints.equipment];
                      return (
                        <label
                          key={eq.id}
                          className="badge badge-fog"
                          style={{ cursor: "pointer", gap: 4 }}
                          data-hint-title={dict.equipment[eq.id] ?? eq.name}
                          data-hint-tag={`+${eq.tp_cost} ${dict.tpUnit}`}
                          data-hint={eqHint}
                          data-hint-pos="top"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              const next = e.target.checked
                                ? [...selectedShip.equipment_ids, eq.id]
                                : selectedShip.equipment_ids.filter((x) => x !== eq.id);
                              updateShip(selectedIdx, { equipment_ids: next });
                            }}
                          />
                          {dict.equipment[eq.id] ?? eq.name} (+{eq.tp_cost})
                        </label>
                      );
                    })}
                </div>
              </div>

              {selectedValidation && !selectedValidation.ok && (
                <div className="alert alert-error">{selectedValidation.message}</div>
              )}
            </div>
          )}
        </div>

        {/* Right: Ballistics & Immunity Zone Preview */}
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
              <div className="alert alert-warn mono" style={{ fontSize: 12 }}>
                {dict.immunityZoneLabel}:{" "}
                {ballistics.immunity_zone
                  ? `${ballistics.immunity_zone[0]} – ${ballistics.immunity_zone[1]} ${dict.hexUnit}`
                  : dict.noImmunityZone}
              </div>

              {/* Compact visual bar strip */}
              <div style={{ display: "flex", gap: 2, marginBottom: 10 }}>
                {ballistics.rows.map((r) => (
                  <div
                    key={r.range_hex}
                    title={`${r.range_hex} ${dict.hexUnit}: ${r.zone === "immune" ? dict.zoneImmune : r.zone === "deck_pen" ? dict.zoneDeck : dict.zoneBelt}`}
                    style={{
                      flex: 1,
                      height: 18,
                      background:
                        r.zone === "immune"
                          ? "#2B6247"
                          : r.zone === "deck_pen"
                            ? "#A67C2E"
                            : "#8E2A2A",
                      color: "#FBF6EC",
                      fontSize: 9,
                      display: "grid",
                      placeItems: "center",
                      fontFamily: "monospace",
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
            <button className="btn btn-navy btn-sm" onClick={handleSaveLocal}>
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
              <div key={bp.id} className="between" style={{ fontSize: 12, padding: "4px 6px", border: "1px solid #CBD7DF" }}>
                <span>
                  <strong>{bp.name}</strong> ({bp.tp_budget} TP)
                </span>
                <div className="row">
                  <button
                    className="btn btn-sm"
                    onClick={() => {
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
            <div style={{ fontSize: 12, color: "#4A6572", marginBottom: 8 }}>
              {dict.cloudPasskeyHint}
            </div>
          )}
          <div style={{ maxHeight: 210, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
            {cloudList.map((bp) => (
              <div key={bp.id} className="between" style={{ fontSize: 12, padding: "4px 6px", border: "1px solid #CBD7DF" }}>
                <span>
                  <strong>{bp.name}</strong>{" "}
                  <span className="mono badge badge-fog">{bp.share_code}</span>{" "}
                  <span style={{ color: "#4A6572" }}>
                    {bp.total_tp}/{bp.tp_budget} TP · {bp.owner_name}
                  </span>
                </span>
                <button
                  className="btn btn-sm"
                  onClick={() => {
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
