import { TURN_TIMER_IDS, type TurnTimerId } from "@som/protocol";

export function randomId(bytes = 16): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomCode(len = 6): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const buf = new Uint8Array(len);
  crypto.getRandomValues(buf);
  let out = "";
  for (let i = 0; i < len; i++) {
    out += alphabet[buf[i] % alphabet.length];
  }
  return out;
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const buf = new ArrayBuffer(bin.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function calculateEloDelta(
  ratingA: number,
  ratingB: number,
  scoreA: number,
  k = 32,
): [number, number] {
  const expectedA = 1 / (1 + Math.pow(10, (ratingB - ratingA) / 400));
  const deltaA = Math.round(k * (scoreA - expectedA));
  return [deltaA === 0 ? 0 : deltaA, deltaA === 0 ? 0 : -deltaA];
}

export function randomSeedString(): string {
  const buf = new Uint32Array(2);
  crypto.getRandomValues(buf);
  const val = (BigInt(buf[0]) << 32n) | BigInt(buf[1]);
  return val.toString();
}

export const ALLOWED_TP_BUDGETS = new Set<number>([600, 1000, 1500]);
export const ALLOWED_PVP_SCENARIOS = new Set<string>([
  "meeting",
  "convoy",
  "breakthrough",
  "sea_control",
]);
export const MAP_PRESET_POOL = [
  "open_ocean",
  "shattered_archipelago",
  "twin_straits",
  "atoll_shoals",
  "coastal_fjord",
] as const;
export const RANKED_RANDOM_MAPS = [
  "open_ocean",
  "shattered_archipelago",
  "twin_straits",
  "atoll_shoals",
] as const;
export const ALLOWED_MAP_IDS = new Set<string>(["random", ...MAP_PRESET_POOL]);
export const ALLOWED_TIME_SCHEDULES = new Set<string>([
  "default",
  "all_day",
  "dawn_to_day",
  "dusk_to_night",
  "midnight",
]);
export const ALLOWED_TURN_TIMER_IDS = new Set<string>(TURN_TIMER_IDS);
export const MAX_WS_MESSAGE_BYTES = 65_536;
export const MAX_HTTP_BODY_BYTES = 65_536;

export function isValidTpBudget(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && ALLOWED_TP_BUDGETS.has(value);
}

export function isValidPvpScenario(value: unknown): value is string {
  return typeof value === "string" && ALLOWED_PVP_SCENARIOS.has(value);
}

export function isValidMapId(value: unknown): value is string {
  return typeof value === "string" && ALLOWED_MAP_IDS.has(value);
}

export function isValidTimeScheduleId(value: unknown): value is string {
  return typeof value === "string" && ALLOWED_TIME_SCHEDULES.has(value);
}

export function isValidTurnTimerId(value: unknown): value is TurnTimerId {
  return typeof value === "string" && ALLOWED_TURN_TIMER_IDS.has(value);
}

export function resolveRoomTurnTimerId(requested: unknown, isRanked: boolean): TurnTimerId {
  if (isRanked) return "standard_90";
  return isValidTurnTimerId(requested) ? requested : "standard_90";
}

export function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function formatErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === "string" && err.length > 0) return err;
  if (err instanceof Error && err.message.length > 0) return err.message;
  return fallback;
}

export function safeDecodeURIComponent(value: string, fallback = ""): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return fallback;
  }
}

export function toWellFormedString(raw: string): string {
  const maybe = (raw as string & { toWellFormed?: () => string }).toWellFormed;
  if (typeof maybe === "function") {
    return maybe.call(raw);
  }
  return raw;
}

export function sanitizeDisplayName(raw: unknown, fallback: string, maxCodePoints = 24): string {
  if (typeof raw !== "string") return fallback;
  const wellFormed = toWellFormedString(raw);
  const cleaned = wellFormed
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const codePoints = Array.from(cleaned);
  if (codePoints.length < 2) return fallback;
  return codePoints.slice(0, maxCodePoints).join("");
}

