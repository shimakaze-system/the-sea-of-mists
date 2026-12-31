import { Hono } from "hono";
import { cors } from "hono/cors";
import type { Env } from "./env";
import { authRoutes } from "./auth/routes";
import { apiRoutes } from "./api/routes";
import { campaignRoutes } from "./campaign/routes";
import { getSessionUserFromRequest } from "./auth/session";
import {
  CSRF_HEADER_NAME,
  FixedWindowRateLimiter,
  SECURITY_HEADERS,
  getAllowedOrigins,
  getClientIp,
  isOriginAllowed,
  readBoundedJson,
  validateMutatingRequest,
} from "./security";
import {
  isValidMapId,
  isValidPvpScenario,
  isValidTimeScheduleId,
  isValidTpBudget,
  isValidTurnTimerId,
  randomCode,
  randomId,
  resolveRoomTurnTimerId,
  toWellFormedString,
} from "./util";
import { LobbyDO } from "./do/LobbyDO";
import { MatchmakerDO } from "./do/MatchmakerDO";
import { BattleRoomDO } from "./do/BattleRoomDO";
import { WAITING_ROOM_TIMEOUT_MS } from "./timeouts";

export { LobbyDO, MatchmakerDO, BattleRoomDO };

const roomRateLimiter = new FixedWindowRateLimiter();

const app = new Hono<{ Bindings: Env }>();

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "internal_error" }, 500);
});

app.use("*", async (c, next) => {
  await next();
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    c.header(k, v);
  }
  if (
    c.req.path.startsWith("/api/auth") ||
    c.req.path.startsWith("/api/rooms") ||
    c.req.path.startsWith("/api/campaign")
  ) {
    c.header("Cache-Control", "no-store");
  }
});

app.use("/api/*", async (c, next) => {
  const allowedSet = getAllowedOrigins(c.env, c.req.url);
  const allowedList = Array.from(allowedSet);

  const mw = cors({
    origin: (origin) => {
      if (!origin) return allowedList[0] || c.env.ORIGIN || "*";
      const norm = origin.trim().replace(/\/+$/, "");
      if (allowedSet.has(norm)) return norm;
      return allowedList[0] ?? "";
    },
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization", CSRF_HEADER_NAME],
    credentials: true,
    maxAge: 86400,
  });

  if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.method !== "OPTIONS") {
    const check = validateMutatingRequest(c.req.raw, allowedSet);
    if (!check.ok) {
      return mw(c, async () => {
        c.res = c.json({ error: check.error }, check.status);
      });
    }
  }
  return mw(c, next);
});

app.get("/api/health", async (c) => {
  let dbOk = false;
  try {
    await c.env.DB.prepare("SELECT 1").first();
    dbOk = true;
  } catch (err) {
    console.error(err);
    dbOk = false;
  }
  return c.json({
    ok: true,
    service: "the-sea-of-mists-api",
    db: dbOk,
    replay_store: c.env.REPLAY_STORE,
    r2_bound: Boolean(c.env.REPLAY_BUCKET),
    time: new Date().toISOString(),
  });
});

app.route("/api/auth", authRoutes);
app.route("/api/campaign", campaignRoutes);
app.route("/api", apiRoutes);

// --- Rooms HTTP endpoints ---

app.get("/api/rooms", async (c) => {
  const user = await getSessionUserFromRequest(c.env, c.req.raw);
  const lobby = c.env.LOBBY.get(c.env.LOBBY.idFromName("global"));
  const qs = user ? `?user_id=${encodeURIComponent(user.id)}` : "";
  const res = await lobby.fetch(`https://do/rooms${qs}`);
  return new Response(res.body, {
    status: res.status,
    headers: { "Content-Type": "application/json" },
  });
});

app.get("/api/rooms/invite/:code", async (c) => {
  const code = c.req.param("code").trim().toUpperCase();
  const lobby = c.env.LOBBY.get(c.env.LOBBY.idFromName("global"));
  const res = await lobby.fetch(`https://do/lookup?code=${encodeURIComponent(code)}`);
  return new Response(res.body, {
    status: res.status,
    headers: { "Content-Type": "application/json" },
  });
});

app.post("/api/rooms", async (c) => {
  const ip = getClientIp(c.req.raw);
  if (!roomRateLimiter.allow(`room:${ip}`, 20, 60_000)) {
    return c.json({ error: "rate_limited" }, 429);
  }
  const user = await getSessionUserFromRequest(c.env, c.req.raw);
  if (!user) return c.json({ error: "unauthorized" }, 401);

  const parsed = await readBoundedJson<{
    title?: string;
    scenario_id?: string;
    map_id?: string;
    time_schedule_id?: string;
    turn_timer_id?: string;
    tp_budget?: number;
    is_ranked?: boolean;
    password?: string;
    is_public?: boolean;
  }>(c.req.raw);
  if (!parsed.ok && parsed.reason === "too_large") {
    return c.json({ error: "payload_too_large" }, 413);
  }
  const body = parsed.ok && parsed.data && typeof parsed.data === "object" ? parsed.data : {};

  if (body.is_ranked && user.is_guest) {
    return c.json({ error: "passkey_required_for_ranked" }, 403);
  }
  if (body.is_ranked && (body.is_public === false || Boolean(body.password))) {
    return c.json({ error: "ranked_room_must_be_public" }, 400);
  }

  const lobby = c.env.LOBBY.get(c.env.LOBBY.idFromName("global"));
  const hostRoomRes = await lobby.fetch(
    `https://do/host-room?user_id=${encodeURIComponent(user.id)}`,
  );
  if (hostRoomRes.ok) {
    const existing = (await hostRoomRes.json()) as { room_id: string | null };
    if (existing.room_id) {
      const existingStub = c.env.BATTLE_ROOM.get(c.env.BATTLE_ROOM.idFromName(existing.room_id));
      const infoRes = await existingStub.fetch("https://do/info");
      if (infoRes.ok) {
        const info = (await infoRes.json()) as { status?: string };
        if (info.status === "waiting" || info.status === "active") {
          return c.json(
            { error: "already_has_active_room", room_id: existing.room_id },
            409,
          );
        }
      }
      await lobby.fetch("https://do/remove", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room_id: existing.room_id }),
      });
    }
  }

  const roomId = `r_${randomId(8)}`;
  const inviteCode = randomCode(6);
  const title = (body.title ?? `${user.display_name}'s Room`).slice(0, 40);
  const scenarioId = body.scenario_id ?? "meeting";
  const mapId = body.map_id ?? "random";
  const timeScheduleId = body.time_schedule_id ?? "default";
  const tpBudget = body.tp_budget ?? 1000;
  if (
    !isValidPvpScenario(scenarioId) ||
    !isValidTpBudget(tpBudget) ||
    !isValidMapId(mapId) ||
    !isValidTimeScheduleId(timeScheduleId) ||
    (body.turn_timer_id !== undefined && !isValidTurnTimerId(body.turn_timer_id))
  ) {
    return c.json({ error: "invalid_room_params" }, 400);
  }
  const isRanked = Boolean(body.is_ranked);
  const turnTimerId = resolveRoomTurnTimerId(body.turn_timer_id, isRanked);
  const isPublic = isRanked ? true : body.is_public !== false;
  const password = isRanked ? undefined : body.password || undefined;
  const now = Date.now();

  const reserveRes = await lobby.fetch("https://do/reserve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      room_id: roomId,
      title,
      scenario_id: scenarioId,
      map_id: mapId,
      time_schedule_id: timeScheduleId,
      turn_timer_id: turnTimerId,
      tp_budget: tpBudget,
      is_ranked: isRanked,
      has_password: Boolean(password),
      invite_code: inviteCode,
      host_name: user.display_name,
      host_user_id: user.id,
      is_public: isPublic,
      players_count: 0,
      status: "waiting",
      created_at: now,
      expires_at: now + WAITING_ROOM_TIMEOUT_MS,
    }),
  });
  if (reserveRes.status === 409) {
    return new Response(reserveRes.body, {
      status: 409,
      headers: { "Content-Type": "application/json" },
    });
  }

  const roomStub = c.env.BATTLE_ROOM.get(c.env.BATTLE_ROOM.idFromName(roomId));
  try {
    const res = await roomStub.fetch("https://do/init", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        room_id: roomId,
        title,
        scenario_id: scenarioId,
        map_id: mapId,
        time_schedule_id: timeScheduleId,
        turn_timer_id: turnTimerId,
        tp_budget: tpBudget,
        is_ranked: isRanked,
        invite_code: inviteCode,
        password,
        host_name: user.display_name,
        host_user_id: user.id,
        is_public: isPublic,
      }),
    });
    const data = (await res.json()) as { room_id: string; invite_code: string };
    return c.json(data, 201);
  } catch (err) {
    await lobby.fetch("https://do/remove", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ room_id: roomId }),
    });
    throw err;
  }
});

app.get("/api/rooms/:id", async (c) => {
  const user = await getSessionUserFromRequest(c.env, c.req.raw);
  const roomId = c.req.param("id");
  const stub = c.env.BATTLE_ROOM.get(c.env.BATTLE_ROOM.idFromName(roomId));
  const qs = user ? `?user_id=${encodeURIComponent(user.id)}` : "";
  const res = await stub.fetch(`https://do/info${qs}`);
  return new Response(res.body, {
    status: res.status,
    headers: { "Content-Type": "application/json" },
  });
});

app.post("/api/rooms/:id/join", async (c) => {
  const ip = getClientIp(c.req.raw);
  if (!roomRateLimiter.allow(`room:${ip}`, 20, 60_000)) {
    return c.json({ error: "rate_limited" }, 429);
  }
  const user = await getSessionUserFromRequest(c.env, c.req.raw);
  if (!user) return c.json({ error: "unauthorized" }, 401);

  const parsed = await readBoundedJson<{ password?: string }>(c.req.raw);
  if (!parsed.ok && parsed.reason === "too_large") {
    return c.json({ error: "payload_too_large" }, 413);
  }
  const body = parsed.ok && parsed.data && typeof parsed.data === "object" ? parsed.data : {};
  const password = typeof body.password === "string" ? body.password : "";

  const roomId = c.req.param("id");
  const stub = c.env.BATTLE_ROOM.get(c.env.BATTLE_ROOM.idFromName(roomId));
  const res = await stub.fetch("https://do/join", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      user_id: user.id,
      display_name: user.display_name,
      is_guest: user.is_guest,
      elo: user.elo,
      password,
      client_ip: ip,
    }),
  });
  return new Response(res.body, {
    status: res.status,
    headers: { "Content-Type": "application/json" },
  });
});

app.delete("/api/rooms/:id", async (c) => {
  const user = await getSessionUserFromRequest(c.env, c.req.raw);
  if (!user) return c.json({ error: "unauthorized" }, 401);

  const roomId = c.req.param("id");
  const stub = c.env.BATTLE_ROOM.get(c.env.BATTLE_ROOM.idFromName(roomId));
  const res = await stub.fetch("https://do/disband", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_id: user.id }),
  });
  if (res.status === 404) {
    const lobby = c.env.LOBBY.get(c.env.LOBBY.idFromName("global"));
    const hostRes = await lobby.fetch(
      `https://do/host-room?user_id=${encodeURIComponent(user.id)}`,
    );
    if (hostRes.ok) {
      const existing = (await hostRes.json()) as { room_id: string | null };
      if (existing.room_id === roomId) {
        await lobby.fetch("https://do/remove", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ room_id: roomId }),
        });
        return c.json({ ok: true });
      }
    }
  }
  return new Response(res.body, {
    status: res.status,
    headers: { "Content-Type": "application/json" },
  });
});

// --- WebSocket Upgrades (strict Origin check prevents CSWSH) ---

app.get("/ws/lobby", async (c) => {
  if (c.req.header("Upgrade") !== "websocket") {
    return c.text("Expected WebSocket", 426);
  }
  if (!isOriginAllowed(c.req.header("Origin"), getAllowedOrigins(c.env, c.req.url))) {
    return c.text("Forbidden origin", 403);
  }
  const user = await getSessionUserFromRequest(c.env, c.req.raw);
  const headers = new Headers(c.req.raw.headers);
  headers.set("X-User-Id", user?.id ?? "");
  headers.set("X-Client-Ip", getClientIp(c.req.raw));
  const lobby = c.env.LOBBY.get(c.env.LOBBY.idFromName("global"));
  return lobby.fetch(new Request(c.req.url, { headers, method: "GET" }));
});

app.get("/ws/matchmake", async (c) => {
  if (c.req.header("Upgrade") !== "websocket") {
    return c.text("Expected WebSocket", 426);
  }
  if (!isOriginAllowed(c.req.header("Origin"), getAllowedOrigins(c.env, c.req.url))) {
    return c.text("Forbidden origin", 403);
  }
  const user = await getSessionUserFromRequest(c.env, c.req.raw);
  if (!user) return c.text("Unauthorized", 401);

  const safeName = toWellFormedString(user.display_name);
  const headers = new Headers(c.req.raw.headers);
  headers.set("X-User-Id", user.id);
  headers.set("X-User-Name", encodeURIComponent(safeName));
  headers.set("X-User-Guest", user.is_guest ? "1" : "0");
  headers.set("X-User-Elo", String(user.elo));

  const mm = c.env.MATCHMAKER.get(c.env.MATCHMAKER.idFromName("global"));
  return mm.fetch(new Request(c.req.url, { headers, method: "GET" }));
});

app.get("/ws/room/:id", async (c) => {
  if (c.req.header("Upgrade") !== "websocket") {
    return c.text("Expected WebSocket", 426);
  }
  if (!isOriginAllowed(c.req.header("Origin"), getAllowedOrigins(c.env, c.req.url))) {
    return c.text("Forbidden origin", 403);
  }
  const user = await getSessionUserFromRequest(c.env, c.req.raw);
  if (!user) return c.text("Unauthorized", 401);

  const safeName = toWellFormedString(user.display_name);
  const roomId = c.req.param("id");
  const headers = new Headers(c.req.raw.headers);
  headers.set("X-User-Id", user.id);
  headers.set("X-User-Name", encodeURIComponent(safeName));
  headers.set("X-User-Guest", user.is_guest ? "1" : "0");
  headers.set("X-User-Elo", String(user.elo));

  const stub = c.env.BATTLE_ROOM.get(c.env.BATTLE_ROOM.idFromName(roomId));
  return stub.fetch(new Request(c.req.url, { headers, method: "GET" }));
});

export default app;
