import { getSavedLang, saveLang } from "../lib/storage";
import { en } from "./en";
import { ja } from "./ja";
import type { LangCode, TranslationDict } from "./types";
import { zhCN } from "./zh-CN";
import { zhTW } from "./zh-TW";

export const DICTS: Record<LangCode, TranslationDict> = {
  "zh-CN": zhCN,
  "zh-TW": zhTW,
  ja,
  en,
};

export const LANG_OPTIONS: ReadonlyArray<{ code: LangCode; label: string }> = [
  { code: "zh-CN", label: "简体中文" },
  { code: "zh-TW", label: "繁體中文" },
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
    if (raw.startsWith("zh-tw") || raw.startsWith("zh-hk") || raw.startsWith("zh-hant")) return "zh-TW";
    if (raw.startsWith("zh")) return "zh-CN";
    if (raw.startsWith("ja")) return "ja";
  }
  return "zh-CN";
}

export function persistLang(code: LangCode): void {
  saveLang(code);
}

export function translateError(dict: TranslationDict, msg: string): string {
  return dict.errors[msg] ?? msg;
}

export type { LangCode, TranslationDict };
