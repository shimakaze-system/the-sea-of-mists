import type { ShipBlueprintConfig } from "@som/protocol";

export interface LocalBlueprint {
  id: string;
  name: string;
  tp_budget: number;
  ships: ShipBlueprintConfig[];
  updated_at: number;
}

const KEY_BLUEPRINTS = "som_local_blueprints_v1";
const KEY_LANG = "som_lang";

export function loadLocalBlueprints(): LocalBlueprint[] {
  try {
    const raw = localStorage.getItem(KEY_BLUEPRINTS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as LocalBlueprint[]) : [];
  } catch {
    return [];
  }
}

export function saveLocalBlueprints(items: LocalBlueprint[]): void {
  localStorage.setItem(KEY_BLUEPRINTS, JSON.stringify(items));
}

export function upsertLocalBlueprint(bp: LocalBlueprint): LocalBlueprint[] {
  const existing = loadLocalBlueprints().filter((x) => x.id !== bp.id);
  const next = [bp, ...existing].sort((a, b) => b.updated_at - a.updated_at);
  saveLocalBlueprints(next);
  return next;
}

export function deleteLocalBlueprint(id: string): LocalBlueprint[] {
  const next = loadLocalBlueprints().filter((x) => x.id !== id);
  saveLocalBlueprints(next);
  return next;
}

export function getSavedLang(): string | null {
  try {
    return localStorage.getItem(KEY_LANG);
  } catch {
    return null;
  }
}

export function saveLang(lang: string): void {
  try {
    localStorage.setItem(KEY_LANG, lang);
  } catch {
    // ignore storage errors
  }
}

export function downloadJsonFile(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function formatCountdown(deadlineMs: number, nowMs: number): string {
  const totalSec = Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
