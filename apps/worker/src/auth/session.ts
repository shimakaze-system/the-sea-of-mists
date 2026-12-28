import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { Context } from "hono";
import type { Env, SessionUser } from "../env";
import { randomId, sha256Hex } from "../util";

export const SESSION_COOKIE_NAME = "som_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function getCookieOptions(env: Env) {
  const secure = env.COOKIE_SECURE === "true";
  return {
    httpOnly: true,
    secure,
    sameSite: "Lax" as const,
    path: "/",
    ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
  };
}

export async function createSession(c: Context<{ Bindings: Env }>, userId: string): Promise<string> {
  const rawToken = randomId(32);
  const tokenHash = await sha256Hex(rawToken);
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;

  await c.env.DB.prepare(
    "INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(randomId(12), userId, tokenHash, expiresAt, now)
    .run();

  setCookie(c, SESSION_COOKIE_NAME, rawToken, {
    ...getCookieOptions(c.env),
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });

  return rawToken;
}

export async function destroySession(c: Context<{ Bindings: Env }>): Promise<void> {
  const rawToken = getCookie(c, SESSION_COOKIE_NAME);
  if (rawToken) {
    const tokenHash = await sha256Hex(rawToken);
    await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?")
      .bind(tokenHash)
      .run();
  }
  deleteCookie(c, SESSION_COOKIE_NAME, getCookieOptions(c.env));
}

export async function getSessionUserFromRequest(
  env: Env,
  req: Request,
): Promise<SessionUser | null> {
  const cookieHeader = req.headers.get("Cookie") ?? "";
  const match = cookieHeader
    .split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(`${SESSION_COOKIE_NAME}=`));
  if (!match) {
    return null;
  }
  const rawToken = decodeURIComponent(match.slice(SESSION_COOKIE_NAME.length + 1));
  if (!rawToken) {
    return null;
  }
  const tokenHash = await sha256Hex(rawToken);
  const now = Date.now();
  const row = await env.DB.prepare(
    `SELECT u.id, u.display_name, u.is_guest, u.elo, u.wins, u.losses, u.draws
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
  )
    .bind(tokenHash, now)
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
  return {
    id: row.id,
    display_name: row.display_name,
    is_guest: row.is_guest !== 0,
    elo: row.elo,
    wins: row.wins,
    losses: row.losses,
    draws: row.draws,
  };
}
