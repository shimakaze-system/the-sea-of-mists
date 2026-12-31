import { getSavedLang, saveLang } from "../lib/storage";
import { en } from "./en";
import { ja } from "./ja";
import type { LangCode, TranslationDict } from "./types";
import { zhCN } from "./zh-CN";
import { zhTW } from "./zh-TW";

export const DICTS: Record<LangCode, TranslationDict> = {
  "zh-TW": zhTW,
  "zh-CN": zhCN,
  ja,
  en,
};

export const LANG_OPTIONS: ReadonlyArray<{ code: LangCode; label: string }> = [
  { code: "zh-TW", label: "繁體中文" },
  { code: "zh-CN", label: "简体中文" },
  { code: "ja", label: "日本語" },
  { code: "en", label: "English" },
];

export function detectLang(): LangCode {
  const saved = getSavedLang();
  if (saved && saved in DICTS) {
    return saved as LangCode;
  }
  if (typeof navigator !== "undefined") {
    const raw = (navigator.language || "").toLowerCase();
    if (raw.startsWith("zh-cn") || raw.startsWith("zh-sg") || raw.startsWith("zh-hans")) return "zh-CN";
    if (raw.startsWith("zh")) return "zh-TW";
    if (raw.startsWith("ja")) return "ja";
    if (raw.startsWith("en")) return "en";
  }
  return "zh-TW";
}

export function persistLang(code: LangCode): void {
  saveLang(code);
}

const REFIT_ERROR_KEYS = [
  "UnsupportedSchemaVersion",
  "DisplacementExceeded",
  "ConflictingEquipmentGroup",
  "IncompatibleWeaponNation",
  "TdsOutOfRange",
  "InvalidSubsystemForHull",
  "InvalidCarrierAirWing",
  "TooManyFlagships",
  "InvalidShipName",
  "FleetBudgetExceeded",
  "FleetSizeOutOfRange",
  "MissingScreenShip",
  "TooManyCarriers",
  "CaliberOutOfRange",
  "ArmorOutOfRange",
  "InvalidArmorDelta",
  "TooManyEquipmentSlots",
  "DuplicateEquipment",
  "EquipmentDisallowedForClass",
  "UnknownHull",
  "UnknownGun",
  "UnknownEquipment",
  "MissingClassRedline",
  "LockedHullModified",
  "DuplicateUniqueHull",
  "torpedo_heavy_on_submerged",
  "merchant_hull",
  "invalid_room_params",
  "invalid_queue_params",
  "payload_too_large",
  "forbidden_origin",
  "csrf_header_missing",
  "rate_limited",
  "wrong_room_password",
  "too_many_password_attempts",
  "session_mismatch",
  "blueprint_limit_reached",
  "ranked_room_must_be_public",
  "file_too_large",
  "UnknownStage",
  "UnknownSlotId",
  "DuplicateSlotId",
  "InitialShipRemoved",
  "InitialHullChanged",
  "LockedShipModified",
  "AddShipForbidden",
  "TooManyAddedShips",
  "NewShipHullForbidden",
  "NewShipClassForbidden",
  "NewShipNationForbidden",
  "EquipmentForbiddenOnStage",
  "EquipmentForbiddenOnNewShip",
  "NewShipTooManyEquipment",
  "SubsystemForbiddenOnStage",
  "MainGunSwapForbidden",
  "ArmorRefitForbidden",
] as const;

export function translateError(dict: TranslationDict, msg: string): string {
  if (msg in dict.errors) return dict.errors[msg];
  // Prioritize specific nested subsystem messages before generic variant matches
  for (const specific of ["torpedo_heavy_on_submerged", "merchant_hull"] as const) {
    if (msg.includes(specific) && dict.errors[specific]) {
      return dict.errors[specific];
    }
  }
  for (const key of REFIT_ERROR_KEYS) {
    if (msg.includes(key) && dict.errors[key]) {
      return dict.errors[key];
    }
  }
  return msg.replace(/\s*\{[^}]*\}\s*/g, "").trim() || msg;
}

export type { LangCode, TranslationDict };
