import { Hono } from "hono";
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
  type RegistrationResponseJSON,
  type AuthenticationResponseJSON,
  type AuthenticatorTransportFuture,
} from "@simplewebauthn/server";
import type { ShipBlueprintConfig, UserProfile, PasskeySummary } from "@som/protocol";
import type { Env } from "../env";
import {
  createSession,
  destroySession,
  getSessionTokenHashFromRequest,
  getSessionUserFromRequest,
} from "./session";
import {
  FixedWindowRateLimiter,
  getAllowedOrigins,
  getClientIp,
  readBoundedJson,
} from "../security";
import {
  base64ToBytes,
  bytesToBase64,
  randomCode,
  randomId,
  sanitizeDisplayName,
} from "../util";
import { validateFleet } from "../wasm";

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const guestRateLimiter = new FixedWindowRateLimiter();
const passkeyRateLimiter = new FixedWindowRateLimiter();

async function pruneExpiredAuthRows(env: Env, now = Date.now()): Promise<void> {
  await Promise.all([
    env.DB.prepare("DELETE FROM auth_challenges WHERE expires_at < ?").bind(now).run(),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now).run(),
  ]);
}

function resolveRpId(env: Env, requestUrl: string): string {
  if (env.ALLOW_SAME_ORIGIN === "true") {
    try {
      const host = new URL(requestUrl).hostname;
      if (host) return host;
    } catch {
      // fall through to configured RP_ID
    }
  }
  return env.RP_ID;
}

interface PasskeyRow {
  id: string;
  user_id: string;
  public_key_b64: string;
  counter: number;
  transports_json: string;
  device_name: string;
  created_at: number;
  last_used_at: number | null;
}

async function listPasskeys(env: Env, userId: string): Promise<PasskeySummary[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, device_name, created_at, last_used_at
     FROM passkey_credentials
     WHERE user_id = ?
     ORDER BY created_at ASC`,
  )
    .bind(userId)
    .all<{
      id: string;
      device_name: string;
      created_at: number;
      last_used_at: number | null;
    }>();
  return results ?? [];
}

async function loadUserProfile(env: Env, userId: string): Promise<UserProfile | null> {
  const row = await env.DB.prepare(
    `SELECT id, display_name, is_guest, elo, wins, losses, draws
     FROM users WHERE id = ?`,
  )
    .bind(userId)
    .first<{
      id: string;
      display_name: string;
      is_guest: number;
      elo: number;
      wins: number;
      losses: number;
      draws: number;
    }>();
  if (!row) {
    return null;
  }
  const passkeys = row.is_guest ? [] : await listPasskeys(env, row.id);
  return {
    id: row.id,
    display_name: row.display_name,
    is_guest: row.is_guest !== 0,
    elo: row.elo,
    wins: row.wins,
    losses: row.losses,
    draws: row.draws,
    passkeys,
  };
}

function parseTransports(json: string): AuthenticatorTransportFuture[] {
  try {
    const arr = JSON.parse(json);
    if (Array.isArray(arr)) {
      return arr.filter((t): t is AuthenticatorTransportFuture => typeof t === "string");
    }
  } catch {
    // ignore malformed json
  }
  return [];
}

export const authRoutes = new Hono<{ Bindings: Env }>();

authRoutes.get("/me", async (c) => {
  const sessionUser = await getSessionUserFromRequest(c.env, c.req.raw);
  if (!sessionUser) {
    return c.json({ user: null });
  }
  const profile = await loadUserProfile(c.env, sessionUser.id);
  return c.json({ user: profile });
});

authRoutes.post("/guest", async (c) => {
  const ip = getClientIp(c.req.raw);
  if (!guestRateLimiter.allow(`guest:${ip}`, 10, 60_000)) {
    return c.json({ error: "rate_limited" }, 429);
  }
  const parsed = await readBoundedJson<{ display_name?: string }>(c.req.raw);
  if (!parsed.ok && parsed.reason === "too_large") {
    return c.json({ error: "payload_too_large" }, 413);
  }
  const body = parsed.ok && parsed.data && typeof parsed.data === "object" ? parsed.data : {};
  const displayName = sanitizeDisplayName(body.display_name, `Guest-${randomCode(4)}`);
  const userId = `u_${randomId(12)}`;
  const now = Date.now();

  await c.env.DB.prepare(
    `INSERT INTO users (id, display_name, is_guest, elo, wins, losses, draws, created_at, updated_at)
     VALUES (?, ?, 1, 1200, 0, 0, 0, ?, ?)`,
  )
    .bind(userId, displayName, now, now)
    .run();

  await pruneExpiredAuthRows(c.env, now);
  await createSession(c, userId);
  const profile = await loadUserProfile(c.env, userId);
  return c.json({ user: profile });
});

authRoutes.post("/logout", async (c) => {
  await destroySession(c);
  return c.json({ ok: true });
});

authRoutes.patch("/profile", async (c) => {
  const sessionUser = await getSessionUserFromRequest(c.env, c.req.raw);
  if (!sessionUser) {
    return c.json({ error: "unauthorized" }, 401);
  }
  const parsed = await readBoundedJson<{ display_name?: string }>(c.req.raw);
  if (!parsed.ok) {
    return c.json(
      { error: parsed.reason === "too_large" ? "payload_too_large" : "invalid_display_name" },
      parsed.reason === "too_large" ? 413 : 400,
    );
  }
  const displayName = sanitizeDisplayName(parsed.data?.display_name, "");
  if (!displayName) {
    return c.json({ error: "invalid_display_name" }, 400);
  }
  await c.env.DB.prepare(
    "UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?",
  )
    .bind(displayName, Date.now(), sessionUser.id)
    .run();

  const profile = await loadUserProfile(c.env, sessionUser.id);
  return c.json({ user: profile });
});

authRoutes.post("/passkey/register/options", async (c) => {
  const ip = getClientIp(c.req.raw);
  if (!passkeyRateLimiter.allow(`pk:${ip}`, 20, 60_000)) {
    return c.json({ error: "rate_limited" }, 429);
  }
  const sessionUser = await getSessionUserFromRequest(c.env, c.req.raw);
  const parsed = await readBoundedJson<{ display_name?: string }>(c.req.raw);
  if (!parsed.ok && parsed.reason === "too_large") {
    return c.json({ error: "payload_too_large" }, 413);
  }
  const body = parsed.ok && parsed.data && typeof parsed.data === "object" ? parsed.data : {};

  let targetUserId: string | null = null;
  let userName = "";
  let userDisplayName = "";
  let excludeCredentials: { id: string; transports?: AuthenticatorTransportFuture[] }[] = [];

  if (sessionUser) {
    targetUserId = sessionUser.id;
    userDisplayName = sanitizeDisplayName(body.display_name, sessionUser.display_name);
    userName = `${userDisplayName} (${sessionUser.id.slice(0, 8)})`;
    const { results } = await c.env.DB.prepare(
      "SELECT id, transports_json FROM passkey_credentials WHERE user_id = ?",
    )
      .bind(sessionUser.id)
      .all<{ id: string; transports_json: string }>();
    excludeCredentials = (results ?? []).map((r) => ({
      id: r.id,
      transports: parseTransports(r.transports_json),
    }));
  } else {
    userDisplayName = sanitizeDisplayName(body.display_name, `Admiral-${randomCode(4)}`);
    userName = userDisplayName;
  }

  const rawUserID = new TextEncoder().encode(targetUserId ?? `pending_${randomId(8)}`);
  const userIDBytes = new Uint8Array(rawUserID) as Uint8Array<ArrayBuffer>;
  const options = await generateRegistrationOptions({
    rpName: c.env.RP_NAME || "The Sea of Mists",
    rpID: resolveRpId(c.env, c.req.url),
    userID: userIDBytes,
    userName,
    userDisplayName,
    attestationType: "none",
    excludeCredentials,
    authenticatorSelection: {
      residentKey: "required",
      requireResidentKey: true,
      userVerification: "preferred",
    },
  });

  const challengeId = `ch_${randomId(12)}`;
  const now = Date.now();
  await c.env.DB.prepare(
    `INSERT INTO auth_challenges (id, user_id, kind, challenge, expires_at)
     VALUES (?, ?, 'register', ?, ?)`,
  )
    .bind(challengeId, targetUserId, options.challenge, now + CHALLENGE_TTL_MS)
    .run();

  await pruneExpiredAuthRows(c.env, now);

  return c.json({
    challenge_id: challengeId,
    options,
  });
});

authRoutes.post("/passkey/register/verify", async (c) => {
  const ip = getClientIp(c.req.raw);
  if (!passkeyRateLimiter.allow(`pk:${ip}`, 20, 60_000)) {
    return c.json({ error: "rate_limited" }, 429);
  }
  const parsed = await readBoundedJson<{
    challenge_id?: string;
    response?: RegistrationResponseJSON;
    display_name?: string;
    device_name?: string;
    import_blueprints?: Array<{
      name: string;
      tp_budget: number;
      ships: ShipBlueprintConfig[];
    }>;
  }>(c.req.raw);
  if (!parsed.ok) {
    return c.json(
      { error: parsed.reason === "too_large" ? "payload_too_large" : "missing_registration_payload" },
      parsed.reason === "too_large" ? 413 : 400,
    );
  }
  const body = parsed.data;

  if (!body?.challenge_id || !body?.response) {
    return c.json({ error: "missing_registration_payload" }, 400);
  }

  const now = Date.now();
  // Atomically consume the challenge so concurrent replays cannot pass.
  const challengeRow = await c.env.DB.prepare(
    `DELETE FROM auth_challenges
     WHERE id = ? AND kind = 'register' AND expires_at >= ?
     RETURNING id, user_id, challenge, expires_at`,
  )
    .bind(body.challenge_id, now)
    .first<{
      id: string;
      user_id: string | null;
      challenge: string;
      expires_at: number;
    }>();

  if (!challengeRow) {
    return c.json({ error: "challenge_expired" }, 400);
  }

  if (challengeRow.user_id !== null) {
    const sessionUser = await getSessionUserFromRequest(c.env, c.req.raw);
    if (!sessionUser || sessionUser.id !== challengeRow.user_id) {
      return c.json({ error: "session_mismatch" }, 403);
    }
  }

  const expectedOrigins = Array.from(getAllowedOrigins(c.env, c.req.url));

  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: body.response,
      expectedChallenge: challengeRow.challenge,
      expectedOrigin: expectedOrigins,
      expectedRPID: resolveRpId(c.env, c.req.url),
      requireUserVerification: false,
    });
  } catch (err) {
    return c.json(
      { error: "verification_failed", detail: err instanceof Error ? err.message : String(err) },
      400,
    );
  }

  if (!verification.verified || !verification.registrationInfo) {
    return c.json({ error: "verification_rejected" }, 400);
  }

  const { credential } = verification.registrationInfo;
  const existingCred = await c.env.DB.prepare(
    "SELECT id FROM passkey_credentials WHERE id = ?",
  )
    .bind(credential.id)
    .first<{ id: string }>();
  if (existingCred) {
    return c.json({ error: "credential_already_registered" }, 409);
  }

  let userId = challengeRow.user_id;

  if (userId) {
    const newName = body.display_name ? sanitizeDisplayName(body.display_name, "") : "";
    if (newName) {
      await c.env.DB.prepare(
        "UPDATE users SET is_guest = 0, display_name = ?, updated_at = ? WHERE id = ?",
      )
        .bind(newName, now, userId)
        .run();
    } else {
      await c.env.DB.prepare(
        "UPDATE users SET is_guest = 0, updated_at = ? WHERE id = ?",
      )
        .bind(now, userId)
        .run();
    }
  } else {
    userId = `u_${randomId(12)}`;
    const displayName = sanitizeDisplayName(body.display_name, `Admiral-${randomCode(4)}`);
    await c.env.DB.prepare(
      `INSERT INTO users (id, display_name, is_guest, elo, wins, losses, draws, created_at, updated_at)
       VALUES (?, ?, 0, 1200, 0, 0, 0, ?, ?)`,
    )
      .bind(userId, displayName, now, now)
      .run();
  }

  const deviceName = sanitizeDisplayName(body.device_name, "Passkey Device");
  const transportsJson = JSON.stringify(credential.transports ?? []);

  await c.env.DB.prepare(
    `INSERT INTO passkey_credentials (id, user_id, public_key_b64, counter, transports_json, device_name, created_at, last_used_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      credential.id,
      userId,
      bytesToBase64(credential.publicKey),
      credential.counter,
      transportsJson,
      deviceName,
      now,
      now,
    )
    .run();

  // Optional local blueprint import on guest->passkey upgrade / signup.
  if (Array.isArray(body.import_blueprints) && body.import_blueprints.length > 0) {
    for (const bp of body.import_blueprints.slice(0, 20)) {
      try {
        const tpBudget = Number(bp.tp_budget);
        if (!Number.isFinite(tpBudget) || tpBudget < 200 || tpBudget > 5000) continue;
        const result = validateFleet(bp.ships, tpBudget);
        if (!result.ok || typeof result.total_tp !== "number") continue;
        const bpName = sanitizeDisplayName(bp.name, "Imported Fleet");
        await c.env.DB.prepare(
          `INSERT INTO blueprints (id, share_code, owner_id, name, tp_budget, total_tp, config_json, is_public, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        )
          .bind(
            `bp_${randomId(10)}`,
            randomCode(8),
            userId,
            bpName,
            tpBudget,
            result.total_tp,
            JSON.stringify(bp.ships),
            now,
            now,
          )
          .run();
      } catch {
        // skip invalid local blueprint
      }
    }
  }

  await createSession(c, userId);
  const profile = await loadUserProfile(c.env, userId);
  return c.json({ user: profile });
});

authRoutes.post("/passkey/login/options", async (c) => {
  const ip = getClientIp(c.req.raw);
  if (!passkeyRateLimiter.allow(`pk:${ip}`, 20, 60_000)) {
    return c.json({ error: "rate_limited" }, 429);
  }
  const options = await generateAuthenticationOptions({
    rpID: resolveRpId(c.env, c.req.url),
    userVerification: "preferred",
  });
  const challengeId = `ch_${randomId(12)}`;
  const now = Date.now();
  await c.env.DB.prepare(
    `INSERT INTO auth_challenges (id, user_id, kind, challenge, expires_at)
     VALUES (?, NULL, 'login', ?, ?)`,
  )
    .bind(challengeId, options.challenge, now + CHALLENGE_TTL_MS)
    .run();

  await pruneExpiredAuthRows(c.env, now);

  return c.json({
    challenge_id: challengeId,
    options,
  });
});

authRoutes.post("/passkey/login/verify", async (c) => {
  const ip = getClientIp(c.req.raw);
  if (!passkeyRateLimiter.allow(`pk:${ip}`, 20, 60_000)) {
    return c.json({ error: "rate_limited" }, 429);
  }
  const parsed = await readBoundedJson<{
    challenge_id?: string;
    response?: AuthenticationResponseJSON;
  }>(c.req.raw);
  if (!parsed.ok) {
    return c.json(
      { error: parsed.reason === "too_large" ? "payload_too_large" : "missing_login_payload" },
      parsed.reason === "too_large" ? 413 : 400,
    );
  }
  const body = parsed.data;

  if (!body?.challenge_id || !body?.response?.id) {
    return c.json({ error: "missing_login_payload" }, 400);
  }

  const now = Date.now();
  // Atomically consume the login challenge.
  const challengeRow = await c.env.DB.prepare(
    `DELETE FROM auth_challenges
     WHERE id = ? AND kind = 'login' AND expires_at >= ?
     RETURNING id, challenge, expires_at`,
  )
    .bind(body.challenge_id, now)
    .first<{
      id: string;
      challenge: string;
      expires_at: number;
    }>();

  if (!challengeRow) {
    return c.json({ error: "challenge_expired" }, 400);
  }

  const cred = await c.env.DB.prepare(
    `SELECT id, user_id, public_key_b64, counter, transports_json, device_name, created_at, last_used_at
     FROM passkey_credentials
     WHERE id = ?`,
  )
    .bind(body.response.id)
    .first<PasskeyRow>();

  if (!cred) {
    return c.json({ error: "credential_not_found" }, 404);
  }

  const expectedOrigins = Array.from(getAllowedOrigins(c.env, c.req.url));

  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: body.response,
      expectedChallenge: challengeRow.challenge,
      expectedOrigin: expectedOrigins,
      expectedRPID: resolveRpId(c.env, c.req.url),
      credential: {
        id: cred.id,
        publicKey: base64ToBytes(cred.public_key_b64),
        counter: cred.counter,
        transports: parseTransports(cred.transports_json),
      },
      requireUserVerification: false,
    });
  } catch (err) {
    return c.json(
      { error: "verification_failed", detail: err instanceof Error ? err.message : String(err) },
      400,
    );
  }

  if (!verification.verified) {
    return c.json({ error: "verification_rejected" }, 401);
  }

  await c.env.DB.prepare(
    "UPDATE passkey_credentials SET counter = ?, last_used_at = ? WHERE id = ?",
  )
    .bind(verification.authenticationInfo.newCounter, now, cred.id)
    .run();

  await createSession(c, cred.user_id);
  const profile = await loadUserProfile(c.env, cred.user_id);
  return c.json({ user: profile });
});

authRoutes.delete("/passkey/:id", async (c) => {
  const sessionUser = await getSessionUserFromRequest(c.env, c.req.raw);
  if (!sessionUser) {
    return c.json({ error: "unauthorized" }, 401);
  }
  const credId = c.req.param("id");

  // Single atomic conditional DELETE prevents concurrent deletion of the last passkey.
  const res = await c.env.DB.prepare(
    `DELETE FROM passkey_credentials
     WHERE id = ? AND user_id = ?
       AND (SELECT COUNT(*) FROM passkey_credentials WHERE user_id = ?) > 1`,
  )
    .bind(credId, sessionUser.id, sessionUser.id)
    .run();

  if (!res.meta.changes) {
    const countRow = await c.env.DB.prepare(
      "SELECT COUNT(*) as cnt FROM passkey_credentials WHERE user_id = ?",
    )
      .bind(sessionUser.id)
      .first<{ cnt: number }>();
    if (!countRow || countRow.cnt <= 1) {
      return c.json({ error: "cannot_delete_last_passkey" }, 400);
    }
    return c.json({ error: "passkey_not_found" }, 404);
  }

  // Revoke all other sessions when a device passkey is removed.
  const currentHash = await getSessionTokenHashFromRequest(c.req.raw);
  if (currentHash) {
    await c.env.DB.prepare(
      "DELETE FROM sessions WHERE user_id = ? AND token_hash != ?",
    )
      .bind(sessionUser.id, currentHash)
      .run();
  }

  const profile = await loadUserProfile(c.env, sessionUser.id);
  return c.json({ user: profile });
});
