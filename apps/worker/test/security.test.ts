import { describe, expect, it } from "vitest";
import {
  getSessionTokenHashFromRequest,
  getSessionUserFromRequest,
} from "../src/auth/session";
import type { Env } from "../src/env";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  FixedWindowRateLimiter,
  getAllowedOrigins,
  hashRoomPassword,
  isOriginAllowed,
  readBoundedJson,
  validateMutatingRequest,
  verifyRoomPassword,
} from "../src/security";
import {
  safeDecodeURIComponent,
  sanitizeDisplayName,
  sha256Hex,
} from "../src/util";

describe("worker security hardening", () => {
  const allowed = getAllowedOrigins({
    ORIGIN: "https://mists.fubuki.me/",
    ALLOWED_ORIGINS: "https://staging.mists.fubuki.me, http://localhost:5173/",
  });

  it("allows only exact configured origins and rejects sibling subdomains", () => {
    expect(isOriginAllowed("https://mists.fubuki.me", allowed)).toBe(true);
    expect(isOriginAllowed("https://mists.fubuki.me/", allowed)).toBe(true);
    expect(isOriginAllowed("https://staging.mists.fubuki.me", allowed)).toBe(true);
    expect(isOriginAllowed("http://localhost:5173", allowed)).toBe(true);

    expect(isOriginAllowed(null, allowed)).toBe(false);
    expect(isOriginAllowed("null", allowed)).toBe(false);
    expect(isOriginAllowed("", allowed)).toBe(false);
    expect(isOriginAllowed("https://evil.example", allowed)).toBe(false);
    expect(isOriginAllowed("https://blog.fubuki.me", allowed)).toBe(false);
  });

  it("allows exact matching request origin only when ALLOW_SAME_ORIGIN is true", () => {
    const reqUrl = "https://pr-53-mists-beta.gyara.workers.dev/api/auth/guest";
    const sameOriginAllowed = getAllowedOrigins(
      { ORIGIN: "", ALLOWED_ORIGINS: "", ALLOW_SAME_ORIGIN: "true" },
      reqUrl,
    );
    expect(
      isOriginAllowed("https://pr-53-mists-beta.gyara.workers.dev", sameOriginAllowed),
    ).toBe(true);
    expect(
      isOriginAllowed("https://other-worker.gyara.workers.dev", sameOriginAllowed),
    ).toBe(false);
    expect(isOriginAllowed("https://evil.example", sameOriginAllowed)).toBe(false);

    const disabledAllowed = getAllowedOrigins(
      { ORIGIN: "https://mists.fubuki.me", ALLOWED_ORIGINS: "" },
      reqUrl,
    );
    expect(isOriginAllowed("https://mists.fubuki.me", disabledAllowed)).toBe(true);
    expect(
      isOriginAllowed("https://pr-53-mists-beta.gyara.workers.dev", disabledAllowed),
    ).toBe(false);
  });

  it("validates origin, CSRF header, and Content-Length on mutating requests", () => {
    const noOrigin = new Request("https://mists-api.fubuki.me/api/auth/guest", {
      method: "POST",
      headers: { [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE },
    });
    expect(validateMutatingRequest(noOrigin, allowed)).toEqual({
      ok: false,
      status: 403,
      error: "forbidden_origin",
    });

    const siblingOrigin = new Request("https://mists-api.fubuki.me/api/auth/guest", {
      method: "POST",
      headers: {
        Origin: "https://blog.fubuki.me",
        [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      },
    });
    expect(validateMutatingRequest(siblingOrigin, allowed)).toEqual({
      ok: false,
      status: 403,
      error: "forbidden_origin",
    });

    const noCsrf = new Request("https://mists-api.fubuki.me/api/auth/guest", {
      method: "POST",
      headers: { Origin: "https://mists.fubuki.me" },
    });
    expect(validateMutatingRequest(noCsrf, allowed)).toEqual({
      ok: false,
      status: 403,
      error: "csrf_header_missing",
    });

    const tooLarge = new Request("https://mists-api.fubuki.me/api/rooms", {
      method: "POST",
      headers: {
        Origin: "https://mists.fubuki.me",
        [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
        "Content-Length": String(70_000),
      },
    });
    expect(validateMutatingRequest(tooLarge, allowed)).toEqual({
      ok: false,
      status: 413,
      error: "payload_too_large",
    });

    const valid = new Request("https://mists-api.fubuki.me/api/auth/guest", {
      method: "POST",
      headers: {
        Origin: "https://mists.fubuki.me",
        [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      },
    });
    expect(validateMutatingRequest(valid, allowed)).toEqual({ ok: true });
  });

  it("enforces streaming byte cap in readBoundedJson without Content-Length", async () => {
    const encoder = new TextEncoder();
    const oversizedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('{"data":"'));
        controller.enqueue(encoder.encode("x".repeat(200)));
        controller.enqueue(encoder.encode('"}'));
        controller.close();
      },
    });
    const oversizedReq = new Request("https://mists-api.fubuki.me/api/test", {
      method: "POST",
      body: oversizedStream,
      duplex: "half",
    } as RequestInit);
    expect(await readBoundedJson(oversizedReq, 64)).toEqual({
      ok: false,
      reason: "too_large",
    });

    const okReq = new Request("https://mists-api.fubuki.me/api/test", {
      method: "POST",
      body: JSON.stringify({ hello: "mists" }),
    });
    expect(await readBoundedJson<{ hello: string }>(okReq, 64)).toEqual({
      ok: true,
      data: { hello: "mists" },
    });
  });

  it("hashes and verifies room passwords with PBKDF2 domain separation and legacy SHA-256 fallback", async () => {
    const stored = await hashRoomPassword("r_alpha", "mist30", "0123456789abcdef0123456789abcdef");
    expect(stored.startsWith("pbkdf2$100000$")).toBe(true);
    expect(await verifyRoomPassword("r_alpha", "mist30", stored)).toBe(true);
    expect(await verifyRoomPassword("r_alpha", "wrong", stored)).toBe(false);
    expect(await verifyRoomPassword("r_beta", "mist30", stored)).toBe(false);

    const legacyHash = await sha256Hex("legacy-pass");
    expect(await verifyRoomPassword("r_alpha", "legacy-pass", legacyHash)).toBe(true);
    expect(await verifyRoomPassword("r_alpha", "other-pass", legacyHash)).toBe(false);
  });

  it("limits fixed windows and caps stored rate limiter buckets", () => {
    const limiter = new FixedWindowRateLimiter(2);
    expect(limiter.allow("a", 2, 1000, 100)).toBe(true);
    expect(limiter.allow("a", 2, 1000, 200)).toBe(true);
    expect(limiter.allow("a", 2, 1000, 300)).toBe(false);
    expect(limiter.allow("a", 2, 1000, 1100)).toBe(true);

    // Fill past maxEntries=2; oldest bucket "a" gets evicted
    expect(limiter.allow("b", 1, 1000, 1100)).toBe(true);
    expect(limiter.allow("c", 1, 1000, 1100)).toBe(true);
    expect(limiter.allow("a", 1, 1000, 1100)).toBe(true);
  });

  it("sanitizes display names safely across emoji surrogate pairs and safely decodes URI components", () => {
    const cleaned = sanitizeDisplayName("  \u0000⚓艦長🌊  ", "Guest", 4);
    expect(cleaned).toBe("⚓艦長🌊");
    expect(() => encodeURIComponent(cleaned)).not.toThrow();

    expect(sanitizeDisplayName("a", "Guest")).toBe("Guest");
    expect(safeDecodeURIComponent("%", "fallback")).toBe("fallback");
    expect(safeDecodeURIComponent("Admiral%20Fubuki", "fallback")).toBe("Admiral Fubuki");
  });

  it("returns null cleanly for malformed or non-hex session cookies without throwing", async () => {
    const mockEnv = {
      DB: {
        prepare: () => {
          throw new Error("DB should not be queried for invalid session cookie");
        },
      },
    } as unknown as Env;

    const badPercentReq = new Request("https://mists-api.fubuki.me/api/auth/me", {
      headers: { Cookie: "som_session=%" },
    });
    expect(await getSessionTokenHashFromRequest(badPercentReq)).toBeNull();
    expect(await getSessionUserFromRequest(mockEnv, badPercentReq)).toBeNull();

    const nonHexReq = new Request("https://mists-api.fubuki.me/api/auth/me", {
      headers: { Cookie: "som_session=not-a-valid-hex-token" },
    });
    expect(await getSessionTokenHashFromRequest(nonHexReq)).toBeNull();
    expect(await getSessionUserFromRequest(mockEnv, nonHexReq)).toBeNull();
  });
});
