import type { Env } from "./env";
import { MAX_HTTP_BODY_BYTES, randomId, sha256Hex } from "./util";

export const CSRF_HEADER_NAME = "x-requested-with";
export const CSRF_HEADER_VALUE = "som-web";

export const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
};

export function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, "");
}

export function getAllowedOrigins(
  env: Pick<Env, "ORIGIN" | "ALLOWED_ORIGINS" | "ALLOW_SAME_ORIGIN">,
  requestUrl?: string,
): Set<string> {
  const out = new Set<string>();
  if (env.ORIGIN) {
    const norm = normalizeOrigin(env.ORIGIN);
    if (norm) out.add(norm);
  }
  if (env.ALLOWED_ORIGINS) {
    for (const part of env.ALLOWED_ORIGINS.split(",")) {
      const norm = normalizeOrigin(part);
      if (norm) out.add(norm);
    }
  }
  if (env.ALLOW_SAME_ORIGIN === "true" && requestUrl) {
    try {
      const reqOrigin = normalizeOrigin(new URL(requestUrl).origin);
      if (reqOrigin && reqOrigin !== "null") {
        out.add(reqOrigin);
      }
    } catch {
      // ignore malformed URL
    }
  }
  return out;
}

export function isOriginAllowed(
  originHeader: string | null | undefined,
  allowedOrigins: Set<string>,
): boolean {
  if (!originHeader || allowedOrigins.size === 0) return false;
  const norm = normalizeOrigin(originHeader);
  if (!norm || norm === "null") return false;
  return allowedOrigins.has(norm);
}

export function validateMutatingRequest(
  req: Request,
  allowedOrigins: Set<string>,
): { ok: true } | { ok: false; status: 403 | 413; error: string } {
  if (!isOriginAllowed(req.headers.get("Origin"), allowedOrigins)) {
    return { ok: false, status: 403, error: "forbidden_origin" };
  }
  if (req.headers.get(CSRF_HEADER_NAME) !== CSRF_HEADER_VALUE) {
    return { ok: false, status: 403, error: "csrf_header_missing" };
  }
  const contentLengthHeader = req.headers.get("Content-Length");
  if (contentLengthHeader) {
    const parsedLen = Number(contentLengthHeader);
    if (Number.isFinite(parsedLen) && parsedLen > MAX_HTTP_BODY_BYTES) {
      return { ok: false, status: 413, error: "payload_too_large" };
    }
  }
  return { ok: true };
}

export async function readBoundedJson<T>(
  req: Request,
  maxBytes = MAX_HTTP_BODY_BYTES,
): Promise<{ ok: true; data: T } | { ok: false; reason: "too_large" | "invalid_json" }> {
  const contentLengthHeader = req.headers.get("Content-Length");
  if (contentLengthHeader) {
    const parsedLen = Number(contentLengthHeader);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      return { ok: false, reason: "too_large" };
    }
  }

  if (!req.body) {
    return { ok: false, reason: "invalid_json" };
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: "invalid_json" };
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const text = new TextDecoder("utf-8", { fatal: false, ignoreBOM: false }).decode(combined);
    if (!text.trim()) {
      return { ok: false, reason: "invalid_json" };
    }
    return { ok: true, data: JSON.parse(text) as T };
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
}

export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  const subtleWithTiming = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (x: BufferSource, y: BufferSource) => boolean;
  };
  if (typeof subtleWithTiming.timingSafeEqual === "function") {
    return subtleWithTiming.timingSafeEqual(a, b);
  }
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2 !== 0) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

const PBKDF2_ITERATIONS = 100_000;

export async function hashRoomPassword(
  roomId: string,
  password: string,
  saltHex = randomId(16),
): Promise<string> {
  const saltBytes = hexToBytes(saltHex);
  if (!saltBytes) {
    throw new Error("invalid salt hex");
  }
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`${roomId}:${password}`),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: saltBytes as BufferSource,
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    keyMaterial,
    256,
  );
  return `pbkdf2$${PBKDF2_ITERATIONS}$${saltHex.toLowerCase()}$${bytesToHex(new Uint8Array(derived))}`;
}

export async function verifyRoomPassword(
  roomId: string,
  password: string,
  storedHash: string,
): Promise<boolean> {
  if (storedHash.startsWith("pbkdf2$")) {
    const parts = storedHash.split("$");
    if (parts.length !== 4) return false;
    const iterations = Number(parts[1]);
    const saltHex = parts[2];
    const expectedHex = parts[3];
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > 500_000) return false;
    const saltBytes = hexToBytes(saltHex);
    const expectedBytes = hexToBytes(expectedHex);
    if (!saltBytes || !expectedBytes) return false;

    const keyMaterial = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(`${roomId}:${password}`),
      "PBKDF2",
      false,
      ["deriveBits"],
    );
    const derived = await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        salt: saltBytes as BufferSource,
        iterations,
        hash: "SHA-256",
      },
      keyMaterial,
      expectedBytes.byteLength * 8,
    );
    return timingSafeEqualBytes(new Uint8Array(derived), expectedBytes);
  }

  // Backwards-compatible legacy 64-char hex SHA-256 comparison in constant time.
  const expectedLegacy = hexToBytes(storedHash);
  if (!expectedLegacy || expectedLegacy.byteLength !== 32) return false;
  const candidateHex = await sha256Hex(password);
  const candidateBytes = hexToBytes(candidateHex);
  if (!candidateBytes) return false;
  return timingSafeEqualBytes(candidateBytes, expectedLegacy);
}

interface RateBucket {
  count: number;
  resetAt: number;
}

export class FixedWindowRateLimiter {
  private buckets = new Map<string, RateBucket>();

  constructor(private readonly maxEntries = 4096) {}

  allow(key: string, limit: number, windowMs: number, now = Date.now()): boolean {
    const existing = this.buckets.get(key);
    if (existing && now < existing.resetAt) {
      if (existing.count >= limit) {
        return false;
      }
      existing.count += 1;
      return true;
    }

    if (this.buckets.size >= this.maxEntries) {
      for (const [k, b] of this.buckets.entries()) {
        if (now >= b.resetAt) {
          this.buckets.delete(k);
        }
      }
      if (this.buckets.size >= this.maxEntries) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey !== undefined) {
          this.buckets.delete(oldestKey);
        }
      }
    }

    this.buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
}

export function getClientIp(req: Request): string {
  const cfIp = req.headers.get("CF-Connecting-IP")?.trim();
  if (cfIp) return cfIp;
  return "local";
}
