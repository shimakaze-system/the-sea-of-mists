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
  type ShipClass,
  type TorpedoPackage,
  type UserProfile,
} from "@som/protocol";
import { translateError, type TranslationDict } from "../i18n";
import { PixelIcon } from "../components/PixelIcon";
import { ShipPixelPortrait } from "../components/ShipPixelPortrait";
import { api } from "../lib/api";
import {
  buildShimakazeLockedBlueprint,
  checkEquipmentCompatibility,
  estimateArmorSchemeDelta,
  estimateMainGunDelta,
  estimatePropulsionPackageDelta,
  estimateSecondaryPackageDelta,
  estimateTorpedoPackageDelta,
  formatPropulsionPackageLabel,
  formatRefitValidationError,
  formatSecondaryPackageLabel,
  formatSignedDeltaTag,
  formatTorpedoPackageLabel,
  getAllowedPropulsionPackages,
  getAllowedSecondaryPackages,
  getAllowedTorpedoPackages,
  getCvAirWingCapacity,
  hasMainTurrets,
  isSubmergedOnlyTorpedoHull,
  matchShimakazeEasterEggName,
  sanitizeShipPatch,
  summarizeFleetComposition,
} from "../lib/refitHelper";
import {
  deleteLocalBlueprint,
  downloadJsonFile,
  isSchemaV2Ships,
  loadLocalBlueprints,
  upsertLocalBlueprint,
  type LocalBlueprint,
} from "../lib/storage";
import { computeBallistics, validateFleet, validateShip } from "../wasm/engine";

interface DockyardPageProps {
  dict: TranslationDict;
  catalog: CatalogData;
  user: UserProfile | null;
  initialShareCode?: string;
}

type BlueprintSource = {
  kind: "preset" | "local" | "cloud" | "custom";
  id?: string;
  shareCode?: string;
};

const CLASS_ORDER: ShipClass[] = ["BB", "BC", "CA", "CL", "DD", "CV"];
const AUTO_NAME_RE = /^(BB|BC|CA|CL|DD|CV)-\d+$/;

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

function makeSnapshot(name: string, tpBudget: number, ships: ShipBlueprintConfig[]): string {
  return JSON.stringify({ name: name.trim(), tpBudget, ships });
}

function formatSignedNumber(n: number, unit: string): string {
  if (n > 0) return `+${n}${unit}`;
  if (n < 0) return `${n}${unit}`;
  return `0${unit}`;
}

function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    return navigator.clipboard
      .writeText(text)
      .then(() => true)
      .catch(() => false);
  }
  return Promise.resolve(false);
}

export const DockyardPage: React.FC<DockyardPageProps> = ({
  dict,
  catalog,
  user,
  initialShareCode,
}) => {
  const initialPreset = catalog.presets[0];
  const initialName = initialPreset
    ? dict.presets[initialPreset.id] ?? dict.defaultBlueprintName
    : dict.defaultBlueprintName;
  const initialBudget = initialPreset?.tp_budget ?? 1000;
  const initialShips: ShipBlueprintConfig[] = JSON.parse(
    JSON.stringify(initialPreset?.ships ?? []),
  );

  const [tpBudget, setTpBudget] = useState(initialBudget);
  const [bpName, setBpName] = useState(initialName);
  const [ships, setShips] = useState<ShipBlueprintConfig[]>(initialShips);
  const [activeSource, setActiveSource] = useState<BlueprintSource>(
    initialPreset ? { kind: "preset", id: initialPreset.id } : { kind: "custom" },
  );
  const [cleanSnapshot, setCleanSnapshot] = useState(() =>
    makeSnapshot(initialName, initialBudget, initialShips),
  );
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [refGunId, setRefGunId] = useState("gun_381_rn");
  const [publishPublic, setPublishPublic] = useState(true);
  const [shareCodeInput, setShareCodeInput] = useState(initialShareCode ?? "");
  const [localList, setLocalList] = useState<LocalBlueprint[]>(() => loadLocalBlueprints());
  const [cloudList, setCloudList] = useState<BlueprintRecord[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeShareCode, setNoticeShareCode] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const isComposingRef = useRef(false);

  const currentSnapshot = useMemo(
    () => makeSnapshot(bpName, tpBudget, ships),
    [bpName, tpBudget, ships],
  );
  const isDirty = currentSnapshot !== cleanSnapshot;

  const groupedHulls = useMemo(() => {
    const map = new Map<ShipClass, HullDef[]>();
    for (const cls of CLASS_ORDER) map.set(cls, []);
    for (const h of catalog.hulls) {
      if (h.ship_class === "Merchant" || h.hidden) continue;
      const list = map.get(h.ship_class);
      if (list) list.push(h);
    }
    for (const list of map.values()) {
      list.sort((a, b) => {
        const na = a.nation ?? "";
        const nb = b.nation ?? "";
        if (na !== nb) return na.localeCompare(nb);
        return b.base_tp - a.base_tp || a.id.localeCompare(b.id);
      });
    }
    return CLASS_ORDER.map((cls) => ({ cls, hulls: map.get(cls) ?? [] })).filter(
      (g) => g.hulls.length > 0,
    );
  }, [catalog.hulls]);

  const sortedGuns = useMemo(
    () => [...catalog.guns].sort((a, b) => b.caliber_mm - a.caliber_mm || a.id.localeCompare(b.id)),
    [catalog.guns],
  );

  // Representative quick-caliber reference guns for fast ballistics comparison
  const quickRefGuns = useMemo(() => {
    const targets: Array<{ label: string; preferred: string[]; fallbackRange: [number, number] }> = [
      { label: "406mm", preferred: ["gun_406_usn", "gun_410_ijn"], fallbackRange: [400, 460] },
      { label: "381mm", preferred: ["gun_381_rn", "gun_380_km"], fallbackRange: [370, 395] },
      { label: "283–356mm", preferred: ["gun_356_rn", "gun_283_km", "gun_330_mn"], fallbackRange: [280, 360] },
      { label: "203mm", preferred: ["gun_203_rn", "gun_203_ijn", "gun_203_usn"], fallbackRange: [195, 215] },
      { label: "152mm", preferred: ["gun_152_rn", "gun_155_mn", "gun_150_km"], fallbackRange: [140, 160] },
      { label: "127mm", preferred: ["gun_127_ijn", "gun_127_usn_dp", "gun_120_rn"], fallbackRange: [110, 135] },
    ];
    return targets
      .map((t) => {
        const found =
          t.preferred
            .map((id) => sortedGuns.find((g) => g.id === id))
            .find(Boolean) ??
          sortedGuns.find(
            (g) =>
              !g.hidden &&
              g.caliber_mm >= t.fallbackRange[0] &&
              g.caliber_mm <= t.fallbackRange[1],
          );
        return found ? { label: t.label, gun: found } : null;
      })
      .filter((x): x is { label: string; gun: (typeof sortedGuns)[number] } => Boolean(x));
  }, [sortedGuns]);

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
        setActiveSource({
          kind: "cloud",
          id: blueprint.id,
          shareCode: blueprint.share_code,
        });
        setCleanSnapshot(makeSnapshot(blueprint.name, blueprint.tp_budget, blueprint.config_json));
        setSelectedIdx(0);
        setNotice(`${dict.shareCodeLabel}: ${blueprint.share_code}`);
        setNoticeShareCode(blueprint.share_code);
      })
      .catch((err) =>
        setError(translateError(dict, err instanceof Error ? err.message : String(err))),
      );
  }, [initialShareCode]);

  const fleetValidation = useMemo(() => validateFleet(ships, tpBudget), [ships, tpBudget]);
  const shipValidations = useMemo(() => ships.map((s) => validateShip(s)), [ships]);
  const fleetSummary = useMemo(
    () => summarizeFleetComposition(ships, shipValidations, catalog, tpBudget),
    [ships, shipValidations, catalog, tpBudget],
  );
  const displaySpentTp = fleetValidation.ok && typeof fleetValidation.total_tp === "number"
    ? fleetValidation.total_tp
    : fleetSummary.spentTp;
  const displayRemainingTp = tpBudget - displaySpentTp;
  const tpRatioPct = Math.min(100, Math.max(0, (displaySpentTp / Math.max(1, tpBudget)) * 100));
  const tpState = displaySpentTp > tpBudget ? "over" : displayRatioNear(displaySpentTp, tpBudget);

  const selectedShip = ships[selectedIdx] ?? null;
  const selectedHull = selectedShip
    ? catalog.hulls.find((h) => h.id === selectedShip.hull_id) ?? catalog.hulls[0]
    : null;
  const selectedRedline = selectedHull
    ? catalog.redlines.find((r) => r.ship_class === selectedHull.ship_class) ?? null
    : null;
  const selectedValidation = shipValidations[selectedIdx] ?? null;
  const selectedHasTurrets = selectedHull ? hasMainTurrets(selectedHull) : false;
  const selectedSubmergedOnly = selectedHull ? isSubmergedOnlyTorpedoHull(selectedHull) : false;
  const selectedStockMainGun = selectedHull
    ? catalog.guns.find((g) => g.id === selectedHull.main_gun_id)
    : undefined;
  const selectedActiveMainGun = selectedHull && selectedShip
    ? catalog.guns.find((g) => g.id === (selectedShip.main_gun_override ?? selectedHull.main_gun_id))
    : undefined;
  const selectedActiveSecGun = selectedValidation?.design?.hull.secondary_gun_id
    ? catalog.guns.find((g) => g.id === selectedValidation.design?.hull.secondary_gun_id)
    : selectedHull?.secondary_gun_id
      ? catalog.guns.find((g) => g.id === selectedHull.secondary_gun_id)
      : undefined;
  const selectedActiveTorpId = selectedValidation?.design?.hull.torpedo_id ?? selectedHull?.torpedo_id ?? "";
  const selectedActiveTorp = selectedActiveTorpId
    ? catalog.torpedoes.find((t) => t.id === selectedActiveTorpId)
    : undefined;

  const ballistics = useMemo(() => {
    if (!selectedHull || !selectedShip) return null;
    const belt = Math.max(0, selectedHull.belt_armor_mm + selectedShip.belt_delta_mm);
    const deck = Math.max(0, selectedHull.deck_armor_mm + selectedShip.deck_delta_mm);
    const turret = selectedHasTurrets
      ? Math.max(0, (selectedHull.turret_armor_mm ?? 0) + (selectedShip.turret_delta_mm ?? 0))
      : 0;
    return computeBallistics(
      refGunId,
      belt,
      deck,
      turret,
      selectedShip.armor_scheme ?? "AllOrNothing",
    );
  }, [refGunId, selectedHull, selectedShip, selectedHasTurrets]);

  const compatibleMainGuns = useMemo(() => {
    if (!selectedHull || !selectedRedline) return [];
    if (!hasMainTurrets(selectedHull) || selectedHull.ship_class === "Merchant") {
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

  const activeLocalExists =
    activeSource.kind === "local" &&
    Boolean(activeSource.id && localList.some((bp) => bp.id === activeSource.id));

  const updateShip = (idx: number, patch: Partial<ShipBlueprintConfig>) => {
    setShips((prev) =>
      prev.map((s, i) => {
        const curHull = catalog.hulls.find((x) => x.id === s.hull_id);
        const curLocked = Boolean(curHull?.locked_refit);
        if (patch.flagship) {
          if (i !== idx) return { ...s, flagship: false };
          if (curLocked) return { ...s, flagship: true };
          const h = catalog.hulls.find((x) => x.id === (patch.hull_id ?? s.hull_id));
          return h ? sanitizeShipPatch(s, { ...patch, flagship: true }, h) : { ...s, ...patch, flagship: true };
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
    const target = ships[idx];
    if (!target || target.hull_id !== "dd_fubuki") return;
    const matched = matchShimakazeEasterEggName(rawName);
    if (!matched) return;
    if (ships.some((s, i) => i !== idx && s.hull_id === "dd_shimakaze")) {
      setError(dict.shimakazeDuplicateError);
      setNotice(null);
      setNoticeShareCode(null);
      return;
    }
    const locked = buildShimakazeLockedBlueprint(matched, catalog, target);
    if (!locked) return;
    setShips((prev) => prev.map((s, i) => (i === idx ? locked : s)));
    setError(null);
    setNotice(dict.shimakazeUnlockedNotice);
    setNoticeShareCode(null);
  };

  const addShip = () => {
    if (ships.length >= 10) return;
    const hull = catalog.hulls.find((h) => h.id === "dd_v_and_w") ?? catalog.hulls[0];
    setShips((prev) => [
      ...prev,
      makeStockShip(hull, `${hull.ship_class}-${prev.length + 1}`, prev.length === 0),
    ]);
    setSelectedIdx(ships.length);
  };

  const duplicateShip = (idx: number) => {
    if (ships.length >= 10) return;
    const src = ships[idx];
    if (!src) return;
    if (catalog.hulls.find((h) => h.id === src.hull_id)?.locked_refit) return;
    const clone: ShipBlueprintConfig = JSON.parse(JSON.stringify(src));
    clone.flagship = false;
    const suffix = ` (${idx + 2})`;
    clone.name = clone.name.length + suffix.length <= 24 ? `${clone.name}${suffix}` : clone.name;
    setShips((prev) => {
      const next = [...prev];
      next.splice(idx + 1, 0, clone);
      return next;
    });
    setSelectedIdx(idx + 1);
  };

  const moveShip = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= ships.length) return;
    setShips((prev) => {
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      return next;
    });
    setSelectedIdx(target);
  };

  const toggleFlagship = (idx: number) => {
    const cur = ships[idx];
    if (!cur) return;
    const nextVal = !cur.flagship;
    setShips((prev) =>
      prev.map((s, i) => ({
        ...s,
        flagship: i === idx ? nextVal : nextVal ? false : s.flagship,
      })),
    );
  };

  const removeShip = (idx: number) => {
    if (ships.length <= 1) return;
    setShips((prev) => {
      const next = prev.filter((_, i) => i !== idx);
      if (next.length > 0 && !next.some((s) => s.flagship)) {
        next[0] = { ...next[0], flagship: true };
      }
      return next;
    });
    setSelectedIdx((i) => Math.max(0, Math.min(i, ships.length - 2)));
  };

  const resetCurrentShipToStock = () => {
    if (!selectedShip || !selectedHull || selectedHull.locked_refit) return;
    updateShip(selectedIdx, makeStockShip(selectedHull, selectedShip.name, selectedShip.flagship));
  };

  const handleNewFleet = () => {
    const cl = catalog.hulls.find((h) => h.id === "cl_danae") ?? catalog.hulls[0];
    const dd = catalog.hulls.find((h) => h.id === "dd_v_and_w") ?? catalog.hulls[0];
    const nextShips = [makeStockShip(cl, `${cl.ship_class}-1`, true), makeStockShip(dd, `${dd.ship_class}-2`, false)];
    setShips(nextShips);
    setBpName(dict.defaultCustomFleetName);
    setActiveSource({ kind: "custom" });
    setCleanSnapshot(makeSnapshot(dict.defaultCustomFleetName, tpBudget, nextShips));
    setSelectedIdx(0);
    setError(null);
    setNotice(null);
    setNoticeShareCode(null);
  };

  const handleSaveLocal = (forceNew: boolean) => {
    if (!fleetValidation.ok) return;
    const reuseId = !forceNew && activeLocalExists ? activeSource.id! : undefined;
    const id = reuseId ?? `loc_${Date.now()}`;
    const trimmedName = bpName.trim() || dict.defaultCustomFleetName;
    const next = upsertLocalBlueprint({
      id,
      name: trimmedName,
      tp_budget: tpBudget,
      ships,
      updated_at: Date.now(),
    });
    setLocalList(next);
    setBpName(trimmedName);
    setActiveSource({ kind: "local", id });
    setCleanSnapshot(makeSnapshot(trimmedName, tpBudget, ships));
    setNotice(reuseId ? dict.updateLocalBtn : dict.saveLocalBtn);
    setNoticeShareCode(null);
    setError(null);
  };

  const handleSaveCloud = async () => {
    setError(null);
    setNotice(null);
    setNoticeShareCode(null);
    if (!user || user.is_guest) {
      setError(dict.cloudPasskeyHint);
      return;
    }
    try {
      const trimmedName = bpName.trim() || dict.defaultCustomFleetName;
      const { blueprint } = await api.createBlueprint({
        name: trimmedName,
        tp_budget: tpBudget,
        config_json: ships,
        is_public: publishPublic,
      });
      setActiveSource({
        kind: "cloud",
        id: blueprint.id,
        shareCode: blueprint.share_code,
      });
      setCleanSnapshot(makeSnapshot(trimmedName, tpBudget, ships));
      setNotice(`${dict.shareCodeLabel}: ${blueprint.share_code}`);
      setNoticeShareCode(blueprint.share_code);
      await loadCloud();
    } catch (err) {
      setError(translateError(dict, err instanceof Error ? err.message : String(err)));
    }
  };

  const handleLoadShare = async () => {
    setError(null);
    setNotice(null);
    setNoticeShareCode(null);
    try {
      const { blueprint } = await api.getBlueprintByShareCode(shareCodeInput.trim());
      if (!isSchemaV2Ships(blueprint.config_json)) {
        setError(dict.errors.legacy_blueprint_v1);
        return;
      }
      setBpName(blueprint.name);
      setTpBudget(blueprint.tp_budget);
      setShips(blueprint.config_json);
      setActiveSource({
        kind: "cloud",
        id: blueprint.id,
        shareCode: blueprint.share_code,
      });
      setCleanSnapshot(makeSnapshot(blueprint.name, blueprint.tp_budget, blueprint.config_json));
      setSelectedIdx(0);
      setNotice(`${blueprint.name} (${blueprint.share_code})`);
      setNoticeShareCode(blueprint.share_code);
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
      const nextName = data.name ?? dict.importedFleetName;
      const nextBudget = data.tp_budget ?? 1000;
      setBpName(nextName);
      setTpBudget(nextBudget);
      setShips(normalized);
      setActiveSource({ kind: "custom" });
      setCleanSnapshot(makeSnapshot(nextName, nextBudget, normalized));
      setSelectedIdx(0);
      setNotice(dict.jsonImportedNotice);
      setNoticeShareCode(null);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCopyCode = async (key: string, code: string) => {
    const ok = await copyText(code);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1600);
    }
  };

  const adjustAirWing = (field: keyof CvAirWingConfig, delta: number) => {
    if (!selectedShip || !selectedHull || selectedHull.ship_class !== "CV") return;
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
  const dispTons =
    selectedValidation?.design?.displacement_tons ?? exceededTons ?? selectedHull?.tonnage ?? 0;
  const stdTons = selectedHull?.tonnage ?? 1;
  const owTons = selectedHull?.overweight_tonnage ?? Math.round(stdTons * 1.09);
  const maxTons = selectedHull?.max_tonnage ?? Math.round(stdTons * 1.18);
  const dispRatio = Math.min(100, Math.max(0, (dispTons / Math.max(1, maxTons)) * 100));
  const owMarkerPct = Math.min(98, Math.max(5, (owTons / Math.max(1, maxTons)) * 100));
  const dispBand = dispTons > maxTons ? "exceeded" : dispTons > owTons ? "overweight" : "standard";

  const isLockedHull = Boolean(selectedHull?.locked_refit);
  const slotCap =
    selectedHull && selectedRedline
      ? isLockedHull
        ? selectedHull.equipment_slots
        : Math.min(selectedHull.equipment_slots, selectedRedline.equipment_slots)
      : 0;

  const allowedSecondaryPkgs = selectedHull ? getAllowedSecondaryPackages(selectedHull) : [];
  const allowedTorpedoPkgs = selectedHull ? getAllowedTorpedoPackages(selectedHull) : [];
  const allowedPropulsionPkgs = selectedHull ? getAllowedPropulsionPackages(selectedHull) : [];

  const mainGunHint = useMemo(() => {
    if (!selectedHull) return dict.actionHints.mainGunSwap;
    const base = dict.actionHints.mainGunSwap;
    if (!selectedHasTurrets) return `${base}\n• ${dict.turretNotApplicable}`;
    const lines = compatibleMainGuns.map((g) => {
      if (selectedHull.locked_refit) {
        return `• ${dict.guns[g.id] ?? g.name}`;
      }
      const d = estimateMainGunDelta(selectedHull, selectedStockMainGun, g);
      return `• ${dict.guns[g.id] ?? g.name}: ${formatSignedDeltaTag(d.rawTp, d.tons, dict.tpUnit)}`;
    });
    return `${base}\n${lines.join("\n")}`;
  }, [selectedHull, selectedHasTurrets, compatibleMainGuns, selectedStockMainGun, dict]);

  const secondaryHint = useMemo(() => {
    if (!selectedHull) return dict.actionHints.secondaryPackage;
    const lines = allowedSecondaryPkgs.map((pkg) => {
      const lbl = formatSecondaryPackageLabel(selectedHull, pkg, dict);
      if (selectedHull.locked_refit) return `• ${lbl}`;
      const d = estimateSecondaryPackageDelta(selectedHull, pkg);
      return `• ${lbl}: ${formatSignedDeltaTag(d.rawTp, d.tons, dict.tpUnit)}`;
    });
    return `${dict.actionHints.secondaryPackage}\n${lines.join("\n")}`;
  }, [selectedHull, allowedSecondaryPkgs, dict]);

  const propulsionHint = useMemo(() => {
    if (!selectedHull) return dict.actionHints.propulsionPackage;
    const lines = allowedPropulsionPkgs.map((pkg) => {
      const lbl = formatPropulsionPackageLabel(selectedHull, pkg, dict);
      if (selectedHull.locked_refit) return `• ${lbl}`;
      const d = estimatePropulsionPackageDelta(selectedHull, pkg);
      return `• ${lbl}: ${formatSignedDeltaTag(d.rawTp, d.tons, dict.tpUnit)}`;
    });
    return `${dict.actionHints.propulsionPackage}\n${lines.join("\n")}`;
  }, [selectedHull, allowedPropulsionPkgs, dict]);

  const torpedoHint = useMemo(() => {
    if (!selectedHull) return dict.actionHints.torpedoPackage;
    const lines = allowedTorpedoPkgs.map((pkg) => {
      const lbl = formatTorpedoPackageLabel(selectedHull, pkg, dict);
      if (selectedHull.locked_refit) return `• ${lbl}`;
      const d = estimateTorpedoPackageDelta(selectedHull, pkg);
      return `• ${lbl}: ${formatSignedDeltaTag(d.rawTp, d.tons, dict.tpUnit)}`;
    });
    const extra = selectedSubmergedOnly ? `\n⚠ ${dict.torpSubmergedOnlyNote}` : "";
    return `${dict.actionHints.torpedoPackage}\n${lines.join("\n")}${extra}`;
  }, [selectedHull, allowedTorpedoPkgs, selectedSubmergedOnly, dict]);

  // Derived ship spec values
  const design = selectedValidation?.design;
  const specHull = design?.hull ?? selectedHull;
  const specTurretCount = selectedHull ? selectedHull.fore_turrets + selectedHull.aft_turrets : 0;
  const specTdsPct = Math.round((design?.torpedo_defense ?? selectedHull?.torpedo_defense ?? 0) * 100);
  const specTdsLv = selectedShip?.tds_level ?? selectedHull?.stock_tds_level ?? 0;
  const specSpeedHex = design?.max_speed_hex ?? selectedHull?.max_speed_hex ?? 0;
  const specKnots = design?.cruise_knots ?? selectedHull?.cruise_knots ?? 0;
  const specTurnIntv = selectedHull?.turn_interval_pulses ?? 0;
  const specRudderLag = selectedHull?.rudder_lag_pulses ?? 0;
  const specSmoke = design?.smoke_charges ?? selectedHull?.smoke_charges ?? 0;
  const specFloatplanes = design?.floatplanes ?? selectedHull?.floatplanes ?? 0;

  return (
    <div className="page-container">
      {error && <div className="alert alert-error">{error}</div>}
      {notice && (
        <div className="alert alert-ok between">
          <span>{notice}</span>
          {noticeShareCode && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void handleCopyCode("notice", noticeShareCode)}
            >
              {copiedKey === "notice" ? dict.copied : dict.copy}
            </button>
          )}
        </div>
      )}

      {/* 2-Tier Command Header */}
      <div className="card dockyard-header-card">
        <div className="dockyard-header-top">
          <div className="row" style={{ gap: 8 }}>
            <h2 className="card-title">{dict.dockyardTitle}</h2>
            <span className="badge badge-navy mono">v{BLUEPRINT_SCHEMA_VERSION}</span>
            <span className={`badge ${fleetValidation.ok ? "badge-green" : "badge-crimson"}`}>
              {fleetValidation.ok ? dict.fleetValidBadge : dict.fleetInvalidBadge}
            </span>
            {isDirty && <span className="badge badge-brass">{dict.unsavedChangesTag}</span>}
          </div>

          <div className="fleet-tp-summary">
            <div className="between" style={{ fontSize: 12 }}>
              <span className="mono">
                {dict.tpUsedLabel}: <span>{displaySpentTp}</span> / {tpBudget} {dict.tpUnit}
              </span>
              <span
                className={`mono badge ${
                  tpState === "over" ? "badge-crimson" : tpState === "near" ? "badge-brass" : "badge-green"
                }`}
              >
                {displayRemainingTp >= 0
                  ? `${dict.fleetRemainingTpLabel} ${displayRemainingTp} ${dict.tpUnit}`
                  : `${dict.fleetOverBudgetLabel} +${Math.abs(displayRemainingTp)} ${dict.tpUnit}`}
              </span>
            </div>
            <div className={`fleet-tp-meter-track ${tpState === "over" ? "over" : ""}`}>
              <div
                className={`fleet-tp-meter-fill ${tpState === "over" ? "over" : tpState === "near" ? "near" : ""}`}
                style={{ width: `${tpRatioPct}%` }}
              />
            </div>
            <div className="fleet-rule-pills">
              <span
                className={`badge ${
                  fleetSummary.shipCount >= 1 && fleetSummary.shipCount <= 10
                    ? "badge-fog"
                    : "badge-crimson"
                }`}
              >
                {dict.fleetShipsRuleTag} {fleetSummary.shipCount}/10
              </span>
              <span
                className={`badge ${fleetSummary.hasScreenShip ? "badge-green" : "badge-crimson"}`}
              >
                {fleetSummary.hasScreenShip ? dict.fleetScreenOkTag : dict.fleetScreenMissingTag}
              </span>
              <span
                className={`badge ${
                  fleetSummary.cvCount <= fleetSummary.maxCarriers ? "badge-fog" : "badge-crimson"
                }`}
              >
                {dict.fleetCvRuleTag} {fleetSummary.cvCount}/{fleetSummary.maxCarriers}
              </span>
              <span
                className={`badge ${
                  fleetSummary.flagshipCount <= 1 ? "badge-fog" : "badge-crimson"
                }`}
              >
                <PixelIcon name="star" size={9} /> {fleetSummary.flagshipCount}/1
              </span>
            </div>
          </div>
        </div>

        <div className="dockyard-header-controls">
          <div className="row" style={{ gap: 6 }}>
            <select
              className="select"
              style={{ width: 112 }}
              value={tpBudget}
              aria-label={dict.tpBudgetLabel}
              onChange={(e) => setTpBudget(Number(e.target.value))}
            >
              <option value={600}>600 TP</option>
              <option value={1000}>1000 TP</option>
              <option value={1500}>1500 TP</option>
            </select>
            <button type="button" className="btn btn-sm" onClick={handleNewFleet}>
              {dict.newFleetBtn}
            </button>
          </div>

          <div className="dockyard-preset-strip">
            <span className="label" style={{ margin: 0, fontSize: 10 }}>
              {dict.presetLabel}:
            </span>
            {catalog.presets.map((p) => {
              const isActive =
                activeSource.kind === "preset" && activeSource.id === p.id && !isDirty;
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`seg-toggle-btn ${isActive ? "active" : ""}`}
                  onClick={() => {
                    const cloned: ShipBlueprintConfig[] = JSON.parse(JSON.stringify(p.ships));
                    const nextName = dict.presets[p.id] ?? p.id;
                    setShips(cloned);
                    setTpBudget(p.tp_budget);
                    setBpName(nextName);
                    setActiveSource({ kind: "preset", id: p.id });
                    setCleanSnapshot(makeSnapshot(nextName, p.tp_budget, cloned));
                    setSelectedIdx(0);
                    setError(null);
                  }}
                >
                  <span>{dict.presets[p.id] ?? p.id}</span>
                </button>
              );
            })}
          </div>
        </div>

        {!fleetValidation.ok && (
          <div className="alert alert-error" style={{ margin: 0 }}>
            {formatRefitValidationError(
              dict,
              fleetValidation.error,
              fleetValidation.message,
              catalog,
            )}
          </div>
        )}
      </div>

      {/* Main Sticky 2-Column Workbench */}
      <div className="dockyard-workbench">
        {/* Left: Fleet Roster + Selected Ship Editor */}
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">
              {dict.playerFleetLabel} ({ships.length}/10)
            </h3>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={ships.length >= 10}
              onClick={addShip}
            >
              + {dict.addShipBtn}
            </button>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 5, marginBottom: 14 }}>
            {ships.map((s, idx) => {
              const v = shipValidations[idx];
              const hullMeta = catalog.hulls.find((h) => h.id === s.hull_id);
              const isOw = Boolean(v?.ok && v.design?.is_overweight);
              const shipErrMsg =
                v && !v.ok
                  ? formatRefitValidationError(dict, v.error, v.message, catalog)
                  : "";
              return (
                <div
                  key={idx}
                  onClick={() => setSelectedIdx(idx)}
                  className={`dockyard-roster-row ${idx === selectedIdx ? "selected" : ""} ${
                    v && !v.ok ? "invalid" : ""
                  }`}
                >
                  <div className="row" style={{ gap: 6, minWidth: 0 }}>
                    <button
                      type="button"
                      className={`roster-flag-btn ${s.flagship ? "active" : ""}`}
                      data-hint-title={dict.flagshipLabel}
                      data-hint={dict.toggleFlagshipTip}
                      data-hint-pos="top"
                      aria-label={dict.toggleFlagshipTip}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleFlagship(idx);
                      }}
                    >
                      <PixelIcon name="star" size={11} />
                    </button>
                    {hullMeta && (
                      <ShipPixelPortrait
                        hull={hullMeta}
                        variant="thumbnail"
                        blueprint={s}
                        flagship={s.flagship}
                        dict={dict}
                      />
                    )}
                    <div style={{ minWidth: 0 }}>
                      <div className="row" style={{ gap: 5 }}>
                        <span style={{ fontSize: 12.5 }}>{s.name}</span>
                        {hullMeta?.nation && (
                          <span className="badge badge-navy" style={{ fontSize: 9.5, padding: "1px 4px" }}>
                            {hullMeta.nation}
                          </span>
                        )}
                        <span className="badge badge-fog" style={{ fontSize: 9.5, padding: "1px 4px" }}>
                          {hullMeta?.ship_class ?? s.hull_id}
                        </span>
                        {isOw && (
                          <span className="badge badge-brass" style={{ fontSize: 9.5, padding: "1px 4px" }}>
                            {dict.overweightBadge}
                          </span>
                        )}
                        {hullMeta?.locked_refit && (
                          <span
                            className="badge badge-brass"
                            style={{ fontSize: 9.5, padding: "1px 4px" }}
                            data-hint={dict.shimakazeLockedHint}
                            data-hint-pos="top"
                          >
                            {dict.secretExperimentalBadge}
                          </span>
                        )}
                      </div>
                      <div className="mono" style={{ fontSize: 10, color: "var(--eu-muted)" }}>
                        {hullMeta ? (dict.hulls[hullMeta.id] ?? hullMeta.name) : s.hull_id}
                        {v?.ok && v.design
                          ? ` · ${v.design.max_speed_hex} ${dict.hexUnit} · ${s.equipment_ids.length}/${hullMeta?.locked_refit ? hullMeta.equipment_slots : Math.min(hullMeta?.equipment_slots ?? 0, catalog.redlines.find((r) => r.ship_class === hullMeta?.ship_class)?.equipment_slots ?? 0)}`
                          : ""}
                      </div>
                    </div>
                  </div>
                  <div className="row" style={{ gap: 4, flexShrink: 0 }}>
                    <span
                      className={`mono ${v?.ok ? "" : "badge badge-crimson"}`}
                      style={{ fontSize: 11.5, marginRight: 2 }}
                      data-hint-title={v && !v.ok ? dict.fleetInvalidBadge : undefined}
                      data-hint={v && !v.ok ? shipErrMsg : undefined}
                      data-hint-pos="top"
                    >
                      {v?.ok && v.design ? `${v.design.total_tp} ${dict.tpUnit}` : "!"}
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ padding: "2px 5px" }}
                      disabled={idx === 0}
                      data-hint={dict.moveShipUpTip}
                      data-hint-pos="top"
                      aria-label={dict.moveShipUpTip}
                      onClick={(e) => {
                        e.stopPropagation();
                        moveShip(idx, -1);
                      }}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ padding: "2px 5px" }}
                      disabled={idx === ships.length - 1}
                      data-hint={dict.moveShipDownTip}
                      data-hint-pos="top"
                      aria-label={dict.moveShipDownTip}
                      onClick={(e) => {
                        e.stopPropagation();
                        moveShip(idx, 1);
                      }}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ padding: "2px 6px" }}
                      disabled={ships.length >= 10 || Boolean(hullMeta?.locked_refit)}
                      onClick={(e) => {
                        e.stopPropagation();
                        duplicateShip(idx);
                      }}
                    >
                      {dict.duplicateShipBtn}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      style={{ padding: "2px 6px" }}
                      disabled={ships.length <= 1}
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
              <div className="between" style={{ marginBottom: 10 }}>
                <div className="row" style={{ gap: 6 }}>
                  <span className="badge badge-navy mono">#{selectedIdx + 1}</span>
                  <span style={{ fontSize: 13 }}>{selectedShip.name}</span>
                  <span className="badge badge-fog">{dict.shipClasses[selectedHull.ship_class] ?? selectedHull.ship_class}</span>
                  {isLockedHull && (
                    <span
                      className="badge badge-brass"
                      data-hint={dict.shimakazeLockedHint}
                      data-hint-pos="top"
                    >
                      {dict.secretExperimentalBadge}
                    </span>
                  )}
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={isLockedHull}
                    onClick={resetCurrentShipToStock}
                  >
                    {dict.resetShipStockBtn}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={ships.length >= 10 || isLockedHull}
                    onClick={() => duplicateShip(selectedIdx)}
                  >
                    {dict.duplicateShipBtn}
                  </button>
                </div>
              </div>

              {/* Side-by-Side Pixel Hull Plate + Live Combat Spec Grid */}
              <div className="dockyard-ship-overview">
                <ShipPixelPortrait
                  hull={selectedHull}
                  variant="plate"
                  blueprint={selectedShip}
                  flagship={selectedShip.flagship}
                  dict={dict}
                />

                <div className="dockyard-spec-grid" aria-label={dict.shipTelemetryTitle}>
                  <div className="dockyard-spec-cell">
                    <span className="dockyard-spec-label">{dict.specSurvivability}</span>
                    <span className="dockyard-spec-val">
                      HP {specHull?.structure ?? 0} · B {specHull?.buoyancy ?? 0}
                    </span>
                    <span className="dockyard-spec-sub">
                      TDS Lv.{specTdsLv} ({specTdsPct}%)
                    </span>
                  </div>
                  <div className="dockyard-spec-cell">
                    <span className="dockyard-spec-label">{dict.specMobility}</span>
                    <span className="dockyard-spec-val">
                      {specSpeedHex} {dict.hexUnit} · {specKnots.toFixed(1)} kt
                    </span>
                    <span className="dockyard-spec-sub">
                      {specTurnIntv}P / {specRudderLag}P
                    </span>
                  </div>
                  <div className="dockyard-spec-cell">
                    <span className="dockyard-spec-label">{dict.specMainGun}</span>
                    <span className="dockyard-spec-val">
                      {selectedHasTurrets && selectedActiveMainGun
                        ? `${specTurretCount}×${selectedHull.barrels_per_turret} ${selectedActiveMainGun.caliber_mm}mm`
                        : "—"}
                    </span>
                    <span className="dockyard-spec-sub">
                      {selectedHasTurrets && selectedActiveMainGun
                        ? `${selectedActiveMainGun.max_range_hex} ${dict.hexUnit}`
                        : dict.turretNotApplicable}
                    </span>
                  </div>
                  <div className="dockyard-spec-cell">
                    <span className="dockyard-spec-label">{dict.specSecAa}</span>
                    <span className="dockyard-spec-val">
                      {(specHull?.secondary_barrels ?? 0) > 0
                        ? `${specHull?.secondary_barrels}× ${selectedActiveSecGun ? `${selectedActiveSecGun.caliber_mm}mm` : ""}`
                        : "—"}
                    </span>
                    <span className="dockyard-spec-sub">
                      AA {(specHull?.aa_rating ?? 0).toFixed(1)}
                    </span>
                  </div>
                  <div className="dockyard-spec-cell">
                    <span className="dockyard-spec-label">{dict.specTorpOrAir}</span>
                    <span className="dockyard-spec-val">
                      {selectedHull.ship_class === "CV"
                        ? `${specHull?.carrier_recon_flights ?? 0}R / ${specHull?.carrier_fighter_flights ?? 0}F / ${specHull?.carrier_torpedo_flights ?? 0}T`
                        : (specHull?.torpedo_tubes ?? 0) > 0
                          ? `${specHull?.torpedo_tubes}× (${selectedActiveTorp ? `${selectedActiveTorp.range_hex} ${dict.hexUnit}` : "—"})`
                          : "—"}
                    </span>
                    <span className="dockyard-spec-sub">
                      {selectedHull.ship_class === "CV"
                        ? `${getCvAirWingCapacity(selectedHull)} sqn`
                        : selectedSubmergedOnly
                          ? "Submerged"
                          : selectedActiveTorp?.is_oxygen
                            ? "O2"
                            : (specHull?.torpedo_tubes ?? 0) > 0
                              ? `${specHull?.torpedo_salvos ?? 0} salvo`
                              : "—"}
                    </span>
                  </div>
                  <div className="dockyard-spec-cell">
                    <span className="dockyard-spec-label">{dict.specUtility}</span>
                    <span className="dockyard-spec-val">
                      S×{specSmoke} · R×{specFloatplanes}
                    </span>
                    <span className="dockyard-spec-sub">
                      {dict.equipmentLabel}: {selectedShip.equipment_ids.length}/{slotCap}
                    </span>
                  </div>
                </div>
              </div>

              {/* Displacement Dual-Budget Bar */}
              <div className="disp-panel">
                <div className="between" style={{ fontSize: 11.5, marginBottom: 5 }}>
                  <span
                    data-hint-title={dict.displacementLabel}
                    data-hint={dict.actionHints.displacement}
                    data-hint-pos="top"
                  >
                    {dict.displacementLabel}:{" "}
                    <span className="mono">
                      {dispTons.toLocaleString()} / {maxTons.toLocaleString()} t
                    </span>
                  </span>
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
                <div className={`disp-bar-track ${dispBand === "exceeded" ? "exceeded" : ""}`}>
                  <div
                    className={`disp-bar-fill ${dispBand}`}
                    style={{ width: `${dispRatio}%` }}
                  />
                  <div
                    className="disp-ow-marker"
                    style={{ left: `${owMarkerPct}%` }}
                    title={`${dict.owThresholdLabel}: ${owTons.toLocaleString()}t`}
                  />
                </div>
                <div className="between" style={{ fontSize: 10.5, color: "var(--eu-muted)" }}>
                  <span>
                    {dict.stdTonnageLabel}: {stdTons.toLocaleString()}t · {dict.owThresholdLabel}:{" "}
                    {owTons.toLocaleString()}t
                  </span>
                  {selectedValidation?.ok && selectedValidation.design && (
                    <span className="mono">
                      {selectedValidation.design.total_tp} {dict.tpUnit}
                      {selectedValidation.design.total_tp < selectedHull.base_tp
                        ? ` (${dict.tpRefundNote})`
                        : ` (${dict.baseTpLabel} ${selectedHull.base_tp})`}
                    </span>
                  )}
                </div>
              </div>

              {/* Ship Name & Grouped Hull Selector */}
              <div className="grid-2">
                <div className="field">
                  <label className="label">{dict.shipNameLabel}</label>
                  <input
                    className="input"
                    value={selectedShip.name}
                    disabled={isLockedHull}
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
                  <label className="label">{dict.hullLabel}</label>
                  <select
                    className="select"
                    value={selectedShip.hull_id}
                    disabled={isLockedHull}
                    onChange={(e) => {
                      const nextHull = catalog.hulls.find((h) => h.id === e.target.value);
                      if (!nextHull) return;
                      const nextName = AUTO_NAME_RE.test(selectedShip.name)
                        ? `${nextHull.ship_class}-${selectedIdx + 1}`
                        : selectedShip.name;
                      updateShip(
                        selectedIdx,
                        makeStockShip(nextHull, nextName, selectedShip.flagship),
                      );
                    }}
                  >
                    {selectedHull.hidden && (
                      <option value={selectedHull.id}>
                        [{selectedHull.nation ?? "—"}] {dict.hulls[selectedHull.id] ?? selectedHull.name} ·{" "}
                        {selectedHull.max_speed_hex}
                        {dict.hexUnit} · {selectedHull.base_tp} {dict.tpUnit}
                      </option>
                    )}
                    {groupedHulls.map((group) => (
                      <optgroup
                        key={group.cls}
                        label={`${dict.shipClasses[group.cls] ?? group.cls} (${group.cls})`}
                      >
                        {group.hulls.map((h) => (
                          <option key={h.id} value={h.id}>
                            [{h.nation ?? "—"}] {dict.hulls[h.id] ?? h.name} · {h.max_speed_hex}
                            {dict.hexUnit} · {h.base_tp} {dict.tpUnit}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>
              </div>

              {/* Nation-Lineage Core Subsystems */}
              <div className="grid-2">
                <div
                  className="field"
                  data-hint-title={dict.mainGunLabel}
                  data-hint={mainGunHint}
                  data-hint-pos="top"
                >
                  <label className="label">{dict.mainGunLabel}</label>
                  <select
                    className="select"
                    value={selectedShip.main_gun_override ?? selectedHull.main_gun_id}
                    disabled={isLockedHull || selectedHull.ship_class === "Merchant" || !selectedHasTurrets}
                    onChange={(e) =>
                      updateShip(selectedIdx, {
                        main_gun_override:
                          e.target.value === selectedHull.main_gun_id ? null : e.target.value,
                      })
                    }
                  >
                    {compatibleMainGuns.map((g) => {
                      const d = estimateMainGunDelta(selectedHull, selectedStockMainGun, g);
                      const tag =
                        g.id === selectedHull.main_gun_id
                          ? dict.stockTag
                          : formatSignedDeltaTag(d.rawTp, d.tons, dict.tpUnit);
                      return (
                        <option key={g.id} value={g.id}>
                          {isLockedHull
                            ? `${dict.guns[g.id] ?? g.name} (${g.caliber_mm}mm)`
                            : `${dict.guns[g.id] ?? g.name} (${g.caliber_mm}mm · ${tag})`}
                        </option>
                      );
                    })}
                  </select>
                </div>
                <div className="field" style={{ display: "flex", alignItems: "flex-end" }}>
                  <label
                    className="row"
                    style={{ fontSize: 12.5, cursor: "pointer", paddingBottom: 6 }}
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
                    data-hint={secondaryHint}
                    data-hint-pos="top"
                  >
                    <label className="label">{dict.secondaryPackageLabel}</label>
                    <select
                      className="select"
                      disabled={isLockedHull}
                      value={selectedShip.secondary_package ?? "Stock"}
                      onChange={(e) =>
                        updateShip(selectedIdx, {
                          secondary_package: e.target.value as SecondaryPackage,
                        })
                      }
                    >
                      {allowedSecondaryPkgs.map((pkg) => {
                        const d = estimateSecondaryPackageDelta(selectedHull, pkg);
                        const suffix =
                          pkg === "Stock"
                            ? ""
                            : ` (${formatSignedDeltaTag(d.rawTp, d.tons, dict.tpUnit)})`;
                        return (
                          <option key={pkg} value={pkg}>
                            {formatSecondaryPackageLabel(selectedHull, pkg, dict)}
                            {suffix}
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  <div
                    className="field"
                    data-hint-title={dict.propulsionPackageLabel}
                    data-hint={propulsionHint}
                    data-hint-pos="top"
                  >
                    <label className="label">{dict.propulsionPackageLabel}</label>
                    <select
                      className="select"
                      disabled={isLockedHull}
                      value={selectedShip.propulsion_package ?? "Stock"}
                      onChange={(e) =>
                        updateShip(selectedIdx, {
                          propulsion_package: e.target.value as PropulsionPackage,
                        })
                      }
                    >
                      {allowedPropulsionPkgs.map((pkg) => {
                        const d = estimatePropulsionPackageDelta(selectedHull, pkg);
                        const suffix =
                          pkg === "Stock"
                            ? ""
                            : ` (${formatSignedDeltaTag(d.rawTp, d.tons, dict.tpUnit)})`;
                        return (
                          <option key={pkg} value={pkg}>
                            {formatPropulsionPackageLabel(selectedHull, pkg, dict)}
                            {suffix}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                </div>
              )}

              {selectedHull.torpedo_tubes > 0 && (
                <div
                  className="field"
                  data-hint-title={dict.torpedoPackageLabel}
                  data-hint={torpedoHint}
                  data-hint-pos="top"
                >
                  <label className="label">{dict.torpedoPackageLabel}</label>
                  <select
                    className="select"
                    disabled={isLockedHull}
                    value={selectedShip.torpedo_package ?? "Stock"}
                    onChange={(e) =>
                      updateShip(selectedIdx, {
                        torpedo_package: e.target.value as TorpedoPackage,
                      })
                    }
                  >
                    {allowedTorpedoPkgs.map((pkg) => {
                      const d = estimateTorpedoPackageDelta(selectedHull, pkg);
                      const lbl = formatTorpedoPackageLabel(selectedHull, pkg, dict);
                      const suffix =
                        pkg === "Stock"
                          ? ""
                          : ` (${formatSignedDeltaTag(d.rawTp, d.tons, dict.tpUnit)})`;
                      return (
                        <option key={pkg} value={pkg}>
                          {lbl}
                          {suffix}
                        </option>
                      );
                    })}
                  </select>
                  {selectedSubmergedOnly && (
                    <div style={{ fontSize: 10.5, color: "var(--eu-muted)", marginTop: 3 }}>
                      {dict.torpSubmergedOnlyNote}
                    </div>
                  )}
                </div>
              )}

              {/* CV Air Wing Squadron Allocator */}
              {selectedHull.ship_class === "CV" && (() => {
                const cap = getCvAirWingCapacity(selectedHull);
                const wing: CvAirWingConfig = selectedShip.cv_air_wing ?? {
                  recon: selectedHull.carrier_recon_flights,
                  fighter: selectedHull.carrier_fighter_flights,
                  torpedo: selectedHull.carrier_torpedo_flights,
                };
                const torpDiff = wing.torpedo - selectedHull.carrier_torpedo_flights;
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
                    <div className="between" style={{ fontSize: 11.5, marginBottom: 6 }}>
                      <span className="row" style={{ gap: 6 }}>
                        <span>{dict.cvAirWingLabel}</span>
                        <span className="badge badge-fog" style={{ fontSize: 9.5 }}>
                          {dict.cvTorpSquadronTpHint}
                        </span>
                      </span>
                      <span className="mono badge badge-navy">
                        {wing.recon + wing.fighter + wing.torpedo} / {cap}
                        {torpDiff !== 0 ? ` (${torpDiff > 0 ? "+" : ""}${torpDiff * 5} ${dict.tpUnit})` : ""}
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
                        <div key={k} className="cv-wing-card">
                          <div className="between" style={{ fontSize: 11 }}>
                            <span>{label}</span>
                            <span className="mono">{wing[k]}</span>
                          </div>
                          <div className="cv-wing-pips">
                            {Array.from({ length: cap }).map((_, pipIdx) => (
                              <span
                                key={pipIdx}
                                className={`cv-wing-pip ${pipIdx < wing[k] ? "filled" : ""}`}
                              />
                            ))}
                          </div>
                          <div className="between" style={{ gap: 4 }}>
                            <button
                              type="button"
                              className="btn btn-sm"
                              style={{ flex: 1, padding: "2px 0" }}
                              disabled={wing[k] <= 0}
                              onClick={() => adjustAirWing(k, -1)}
                            >
                              -
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              style={{ flex: 1, padding: "2px 0" }}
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

              {/* 4D Protection Scheme + Pixel Sliders */}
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
                    const delta = estimateArmorSchemeDelta(selectedHull, scheme);
                    return (
                      <button
                        key={scheme}
                        type="button"
                        disabled={isLockedHull}
                        className={`seg-toggle-btn ${active ? "active" : ""}`}
                        onClick={() => updateShip(selectedIdx, { armor_scheme: scheme })}
                      >
                        <span>{dict.armorSchemes[scheme]}</span>
                        {scheme === "Distributed" && (
                          <span className="mono" style={{ fontSize: 10 }}>
                            ({formatSignedDeltaTag(delta.rawTp, delta.tons, dict.tpUnit)})
                          </span>
                        )}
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
                  <div className="slider-head-row">
                    <label className="label">{dict.beltArmorLabel}</label>
                    <span className="row" style={{ gap: 4, flexShrink: 0 }}>
                      <span className="mono" style={{ fontSize: 11 }}>
                        {selectedHull.belt_armor_mm + selectedShip.belt_delta_mm}mm
                        {selectedShip.belt_delta_mm !== 0 &&
                          ` (${formatSignedNumber(selectedShip.belt_delta_mm, "mm")})`}
                      </span>
                      {!isLockedHull && selectedShip.belt_delta_mm !== 0 && (
                        <button
                          type="button"
                          className="slider-reset-btn"
                          onClick={() => updateShip(selectedIdx, { belt_delta_mm: 0 })}
                        >
                          {dict.resetToStockShort}
                        </button>
                      )}
                    </span>
                  </div>
                  <input
                    type="range"
                    className="eva-slider"
                    disabled={isLockedHull}
                    min={selectedRedline.belt_min_mm - selectedHull.belt_armor_mm}
                    max={selectedRedline.belt_max_mm - selectedHull.belt_armor_mm}
                    step={5}
                    value={selectedShip.belt_delta_mm}
                    onChange={(e) =>
                      updateShip(selectedIdx, { belt_delta_mm: Number(e.target.value) })
                    }
                  />
                  <div className="slider-bounds-row">
                    <span>{selectedRedline.belt_min_mm}</span>
                    <span>
                      {dict.stockTag} {selectedHull.belt_armor_mm}
                    </span>
                    <span>{selectedRedline.belt_max_mm}</span>
                  </div>
                </div>

                <div
                  className="field"
                  data-hint-title={dict.deckArmorLabel}
                  data-hint={dict.actionHints.deckArmor}
                  data-hint-pos="top"
                >
                  <div className="slider-head-row">
                    <label className="label">{dict.deckArmorLabel}</label>
                    <span className="row" style={{ gap: 4, flexShrink: 0 }}>
                      <span className="mono" style={{ fontSize: 11 }}>
                        {selectedHull.deck_armor_mm + selectedShip.deck_delta_mm}mm
                        {selectedShip.deck_delta_mm !== 0 &&
                          ` (${formatSignedNumber(selectedShip.deck_delta_mm, "mm")})`}
                      </span>
                      {!isLockedHull && selectedShip.deck_delta_mm !== 0 && (
                        <button
                          type="button"
                          className="slider-reset-btn"
                          onClick={() => updateShip(selectedIdx, { deck_delta_mm: 0 })}
                        >
                          {dict.resetToStockShort}
                        </button>
                      )}
                    </span>
                  </div>
                  <input
                    type="range"
                    className="eva-slider"
                    disabled={isLockedHull}
                    min={selectedRedline.deck_min_mm - selectedHull.deck_armor_mm}
                    max={selectedRedline.deck_max_mm - selectedHull.deck_armor_mm}
                    step={5}
                    value={selectedShip.deck_delta_mm}
                    onChange={(e) =>
                      updateShip(selectedIdx, { deck_delta_mm: Number(e.target.value) })
                    }
                  />
                  <div className="slider-bounds-row">
                    <span>{selectedRedline.deck_min_mm}</span>
                    <span>
                      {dict.stockTag} {selectedHull.deck_armor_mm}
                    </span>
                    <span>{selectedRedline.deck_max_mm}</span>
                  </div>
                </div>
              </div>

              <div className="grid-2">
                <div
                  className="field"
                  data-hint-title={dict.turretArmorLabel}
                  data-hint={
                    selectedHasTurrets
                      ? dict.actionHints.turretArmor
                      : dict.turretNotApplicable
                  }
                  data-hint-pos="top"
                >
                  <div className="slider-head-row">
                    <label className="label">{dict.turretArmorLabel}</label>
                    <span className="row" style={{ gap: 4, flexShrink: 0 }}>
                      <span className="mono" style={{ fontSize: 11 }}>
                        {selectedHasTurrets
                          ? `${(selectedHull.turret_armor_mm ?? 0) + (selectedShip.turret_delta_mm ?? 0)}mm${
                              (selectedShip.turret_delta_mm ?? 0) !== 0
                                ? ` (${formatSignedNumber(selectedShip.turret_delta_mm ?? 0, "mm")})`
                                : ""
                            }`
                          : "N/A"}
                      </span>
                      {!isLockedHull && selectedHasTurrets && (selectedShip.turret_delta_mm ?? 0) !== 0 && (
                        <button
                          type="button"
                          className="slider-reset-btn"
                          onClick={() => updateShip(selectedIdx, { turret_delta_mm: 0 })}
                        >
                          {dict.resetToStockShort}
                        </button>
                      )}
                    </span>
                  </div>
                  <input
                    type="range"
                    className="eva-slider"
                    min={(selectedRedline.turret_min_mm ?? 0) - (selectedHull.turret_armor_mm ?? 0)}
                    max={(selectedRedline.turret_max_mm ?? 0) - (selectedHull.turret_armor_mm ?? 0)}
                    step={5}
                    disabled={
                      isLockedHull ||
                      !selectedHasTurrets ||
                      selectedHull.ship_class === "Merchant" ||
                      (selectedRedline.turret_max_mm ?? 0) <= (selectedRedline.turret_min_mm ?? 0)
                    }
                    value={selectedShip.turret_delta_mm ?? 0}
                    onChange={(e) =>
                      updateShip(selectedIdx, { turret_delta_mm: Number(e.target.value) })
                    }
                  />
                  <div className="slider-bounds-row">
                    {selectedHasTurrets ? (
                      <>
                        <span>{selectedRedline.turret_min_mm ?? 0}</span>
                        <span>
                          {dict.stockTag} {selectedHull.turret_armor_mm ?? 0}
                        </span>
                        <span>{selectedRedline.turret_max_mm ?? 0}</span>
                      </>
                    ) : (
                      <span>{dict.turretNotApplicable}</span>
                    )}
                  </div>
                </div>

                <div
                  className="field"
                  data-hint-title={dict.tdsLevelLabel}
                  data-hint={dict.actionHints.tdsLevel}
                  data-hint-pos="top"
                >
                  <div className="slider-head-row">
                    <label className="label">{dict.tdsLevelLabel}</label>
                    <span className="row" style={{ gap: 4, flexShrink: 0 }}>
                      <span className="mono" style={{ fontSize: 11 }}>
                        Lv.{specTdsLv}/{selectedRedline.max_tds_level ?? 0} ({specTdsPct}%)
                      </span>
                      {!isLockedHull && specTdsLv !== (selectedHull.stock_tds_level ?? 0) && (
                        <button
                          type="button"
                          className="slider-reset-btn"
                          onClick={() =>
                            updateShip(selectedIdx, { tds_level: selectedHull.stock_tds_level ?? 0 })
                          }
                        >
                          {dict.resetToStockShort}
                        </button>
                      )}
                    </span>
                  </div>
                  <input
                    type="range"
                    className="eva-slider"
                    min={0}
                    max={selectedRedline.max_tds_level ?? 0}
                    step={1}
                    disabled={isLockedHull || (selectedRedline.max_tds_level ?? 0) === 0}
                    value={specTdsLv}
                    onChange={(e) =>
                      updateShip(selectedIdx, { tds_level: Number(e.target.value) })
                    }
                  />
                  <div className="slider-bounds-row">
                    <span>Lv.0</span>
                    <span>
                      {dict.stockTag} Lv.{selectedHull.stock_tds_level ?? 0}
                    </span>
                    <span>Lv.{selectedRedline.max_tds_level ?? 0}</span>
                  </div>
                </div>
              </div>

              {/* Unified 2-4 General Equipment Pool with Mutex + Torpedo Guardrails */}
              <div className="field">
                <label className="label">
                  {dict.equipmentLabel} ({selectedShip.equipment_ids.length}/{slotCap})
                </label>
                <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
                  {catalog.equipment
                    .filter((eq) =>
                      isLockedHull
                        ? selectedShip.equipment_ids.includes(eq.id)
                        : !eq.hidden && eq.allowed_classes.includes(selectedHull.ship_class),
                    )
                    .map((eq) => {
                      const checked = selectedShip.equipment_ids.includes(eq.id);
                      const compat = checkEquipmentCompatibility(eq, selectedHull, selectedShip);
                      const conflictId =
                        eq.mutex_group && !checked ? installedMutexGroups.get(eq.mutex_group) : undefined;
                      const slotFull = !checked && selectedShip.equipment_ids.length >= slotCap;
                      const disabled = Boolean(
                        isLockedHull || conflictId || slotFull || (!checked && !compat.allowed),
                      );
                      const eqHint =
                        dict.actionHints.equipment[
                          eq.id as keyof typeof dict.actionHints.equipment
                        ];
                      const reasonExtra = conflictId
                        ? ` (${dict.mutexConflictLabel}: ${dict.equipment[conflictId] ?? conflictId})`
                        : compat.reason === "torp_submerged"
                          ? ` (${dict.torpSubmergedOnlyNote})`
                          : compat.reason === "torp_removed"
                            ? ` (${dict.torpReloadDisabledNote})`
                            : "";
                      return (
                        <label
                          key={eq.id}
                          className={`equip-chip ${checked ? "active" : ""} ${
                            conflictId ? "conflict" : ""
                          } ${disabled ? "disabled" : ""}`}
                          data-hint-title={dict.equipment[eq.id] ?? eq.name}
                          data-hint-tag={`+${eq.tp_cost} ${dict.tpUnit} · +${eq.tonnage_cost ?? 0}t`}
                          data-hint={`${eqHint ?? ""}${reasonExtra}`}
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
                          <span>
                            {dict.equipment[eq.id] ?? eq.name} (+{eq.tp_cost}
                            {(eq.tonnage_cost ?? 0) > 0 ? ` / ${eq.tonnage_cost}t` : ""})
                          </span>
                          {conflictId && <span>[{dict.mutexBadge}]</span>}
                        </label>
                      );
                    })}
                </div>
              </div>

              {selectedValidation && !selectedValidation.ok && (
                <div className="alert alert-error">
                  {formatRefitValidationError(
                    dict,
                    selectedValidation.error,
                    selectedValidation.message,
                    catalog,
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right Sticky Column: Live Ballistics & Immunity Zone Preview */}
        <div className="dockyard-sticky-col">
          <div className="card">
            <div className="card-header">
              <h3 className="card-title">{dict.ballisticsTitle}</h3>
            </div>

            <div className="field" style={{ marginBottom: 8 }}>
              <label className="label">{dict.refGunLabel}</label>
              <select
                className="select"
                value={refGunId}
                onChange={(e) => setRefGunId(e.target.value)}
              >
                {sortedGuns
                  .filter((g) => !g.hidden || g.id === refGunId)
                  .map((g) => (
                    <option key={g.id} value={g.id}>
                      {dict.guns[g.id] ?? g.name} ({g.caliber_mm}mm)
                    </option>
                  ))}
              </select>
            </div>

            <div className="row" style={{ gap: 4, marginBottom: 10 }}>
              {selectedHull && selectedHasTurrets && selectedActiveMainGun && (
                <button
                  type="button"
                  className={`seg-toggle-btn ${refGunId === selectedActiveMainGun.id ? "active" : ""}`}
                  style={{ fontSize: 10, padding: "2px 6px" }}
                  onClick={() => setRefGunId(selectedActiveMainGun.id)}
                >
                  {dict.testOwnGunBtn}
                </button>
              )}
              {quickRefGuns.map(({ label, gun }) => (
                <button
                  key={label}
                  type="button"
                  className={`seg-toggle-btn ${refGunId === gun.id ? "active" : ""}`}
                  style={{ fontSize: 10, padding: "2px 6px" }}
                  onClick={() => setRefGunId(gun.id)}
                >
                  {label}
                </button>
              ))}
            </div>

            {ballistics && (
              <>
                <div className="alert alert-warn mono" style={{ fontSize: 11.5, marginBottom: 8 }}>
                  <div>
                    {dict.immunityZoneLabel}:{" "}
                    {ballistics.immunity_zone
                      ? `${ballistics.immunity_zone[0]} – ${ballistics.immunity_zone[1]} ${dict.hexUnit}`
                      : dict.noImmunityZone}
                  </div>
                  <div>
                    {dict.turretImmunityZoneLabel}:{" "}
                    {!selectedHasTurrets
                      ? dict.turretNotApplicable
                      : ballistics.turret_immunity_zone
                        ? `${ballistics.turret_immunity_zone[0]} – ${ballistics.turret_immunity_zone[1]} ${dict.hexUnit}`
                        : dict.noImmunityZone}
                  </div>
                </div>

                {/* MONO-safe visual bar strip */}
                <div className="ballistics-strip">
                  {ballistics.rows.map((r) => {
                    const zoneCls =
                      r.zone === "immune"
                        ? "zone-immune"
                        : r.zone === "deck_pen"
                          ? "zone-deck"
                          : "zone-belt";
                    const turretLabel = selectedHasTurrets
                      ? ` · ${dict.turretPenCol}: ${r.turret_pen ? dict.turretPenYes : dict.turretPenNo}`
                      : "";
                    return (
                      <div
                        key={r.range_hex}
                        className={`ballistics-strip-cell ${zoneCls}`}
                        data-hint-title={`${r.range_hex} ${dict.hexUnit}`}
                        data-hint={`${r.zone === "immune" ? dict.zoneImmune : r.zone === "deck_pen" ? dict.zoneDeck : dict.zoneBelt}${turretLabel}`}
                        data-hint-pos="top"
                      >
                        {r.range_hex}
                      </div>
                    );
                  })}
                </div>

                <div className="ballistics-legend">
                  <span>
                    <span className="ballistics-swatch ballistics-strip-cell zone-belt" />
                    {dict.zoneBelt}
                  </span>
                  <span>
                    <span className="ballistics-swatch ballistics-strip-cell zone-immune" />
                    {dict.zoneImmune}
                  </span>
                  <span>
                    <span className="ballistics-swatch ballistics-strip-cell zone-deck" />
                    {dict.zoneDeck}
                  </span>
                </div>

                <div style={{ overflowX: "auto" }}>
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
                            {selectedHasTurrets ? (
                              <>
                                {(r.turret_pen_mm ?? r.belt_pen_mm * 0.94).toFixed(0)}{" "}
                                <span
                                  className={`badge ${r.turret_pen ? "badge-crimson" : "badge-green"}`}
                                  style={{ fontSize: 9, padding: "0 3px" }}
                                >
                                  {r.turret_pen ? dict.turretPenYes : dict.turretPenNo}
                                </span>
                              </>
                            ) : (
                              <span style={{ color: "var(--eu-muted)" }}>—</span>
                            )}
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
      </div>

      {/* Save / Import / Share Panel */}
      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">{dict.localBlueprintsTitle}</h3>
            {activeLocalExists && (
              <span className="badge badge-navy">{dict.activeBlueprintTag}</span>
            )}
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
              type="button"
              className="btn btn-navy btn-sm"
              onClick={() => handleSaveLocal(false)}
              disabled={!fleetValidation.ok}
            >
              {activeLocalExists ? dict.updateLocalBtn : dict.saveLocalBtn}
            </button>
            {activeLocalExists && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => handleSaveLocal(true)}
                disabled={!fleetValidation.ok}
              >
                {dict.saveAsNewLocalBtn}
              </button>
            )}
            <button
              type="button"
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
              type="button"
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
            <button type="button" className="btn btn-sm" onClick={() => fileInputRef.current?.click()}>
              {dict.importJson}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.currentTarget.value = "";
                if (f) void handleImportJson(f);
              }}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {localList.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--eu-muted)" }}>
                {dict.noLocalBlueprintsMsg}
              </div>
            ) : (
              localList.map((bp) => {
                const isEditing = activeSource.kind === "local" && activeSource.id === bp.id;
                return (
                  <div
                    key={bp.id}
                    className="between"
                    style={{
                      fontSize: 12,
                      padding: "5px 7px",
                      border: `1px solid ${isEditing ? "var(--eu-accent)" : "var(--eu-border-soft)"}`,
                      background: isEditing ? "var(--eu-accent-soft)" : "var(--eu-surface-2)",
                    }}
                  >
                    <span className="row" style={{ gap: 6 }}>
                      <span>{bp.name}</span>
                      <span className="mono badge badge-fog">
                        {bp.tp_budget} {dict.tpUnit}
                      </span>
                      {isEditing && (
                        <span className="badge badge-navy">{dict.activeBlueprintTag}</span>
                      )}
                    </span>
                    <div className="row" style={{ gap: 4 }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          if (!isSchemaV2Ships(bp.ships)) {
                            setError(dict.errors.legacy_blueprint_v1);
                            return;
                          }
                          setBpName(bp.name);
                          setTpBudget(bp.tp_budget);
                          setShips(bp.ships);
                          setActiveSource({ kind: "local", id: bp.id });
                          setCleanSnapshot(makeSnapshot(bp.name, bp.tp_budget, bp.ships));
                          setSelectedIdx(0);
                          setError(null);
                        }}
                      >
                        {dict.loadBtn}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => {
                          const next = deleteLocalBlueprint(bp.id);
                          setLocalList(next);
                          if (activeSource.kind === "local" && activeSource.id === bp.id) {
                            setActiveSource({ kind: "custom" });
                          }
                        }}
                      >
                        {dict.delete}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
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
            <button type="button" className="btn btn-navy btn-sm" onClick={handleLoadShare}>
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
              maxHeight: 220,
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            {cloudList.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--eu-muted)" }}>
                {dict.noCloudBlueprintsMsg}
              </div>
            ) : (
              cloudList.map((bp) => (
                <div
                  key={bp.id}
                  className="between"
                  style={{
                    fontSize: 12,
                    padding: "5px 7px",
                    border: "1px solid var(--eu-border-soft)",
                    background: "var(--eu-surface-2)",
                  }}
                >
                  <span className="row" style={{ gap: 6 }}>
                    <span>{bp.name}</span>
                    <span className="mono badge badge-fog">{bp.share_code}</span>
                    <span style={{ color: "var(--eu-muted)", fontSize: 11 }}>
                      {bp.total_tp}/{bp.tp_budget} {dict.tpUnit} · {bp.owner_name}
                    </span>
                  </span>
                  <div className="row" style={{ gap: 4 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void handleCopyCode(bp.id, bp.share_code)}
                    >
                      {copiedKey === bp.id ? dict.copied : dict.copy}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        if (!isSchemaV2Ships(bp.config_json)) {
                          setError(dict.errors.legacy_blueprint_v1);
                          return;
                        }
                        setBpName(bp.name);
                        setTpBudget(bp.tp_budget);
                        setShips(bp.config_json);
                        setActiveSource({
                          kind: "cloud",
                          id: bp.id,
                          shareCode: bp.share_code,
                        });
                        setCleanSnapshot(makeSnapshot(bp.name, bp.tp_budget, bp.config_json));
                        setSelectedIdx(0);
                        setError(null);
                      }}
                    >
                      {dict.loadBtn}
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

function displayRatioNear(spent: number, budget: number): "ok" | "near" {
  return spent / Math.max(1, budget) >= 0.9 ? "near" : "ok";
}
