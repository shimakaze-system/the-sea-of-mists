import { Hono } from "hono";
import { cors } from "hono/cors";
import type { Env } from "./env";
import { authRoutes } from "./auth/routes";
import { apiRoutes } from "./api/routes";
import { getSessionUserFromRequest } from "./auth/session";
import { isValidPvpScenario, isValidTpBudget, randomCode, randomId } from "./util";
import { LobbyDO } from "./do/LobbyDO";
import { MatchmakerDO } from "./do/MatchmakerDO";
import { BattleRoomDO } from "./do/BattleRoomDO";
import { WAITING_ROOM_TIMEOUT_MS } from "./timeouts";

export { LobbyDO, MatchmakerDO, BattleRoomDO };

const app = new Hono<{ Bindings: Env }>();

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "internal_error" }, 500);
});

app.use("/api/*", async (c, next) => {
  const allowedList = [
    c.env.ORIGIN,
    ...(c.env.ALLOWED_ORIGINS?.split(",").map((s) => s.trim()).filter(Boolean) ?? []),
  ].filter(Boolean);

  const mw = cors({
    origin: (origin) => {
      if (!origin) return c.env.ORIGIN || "*";
      if (allowedList.includes(origin)) return origin;
      return allowedList[0] ?? "";
    },
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
    credentials: true,
    maxAge: 86400,
  });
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
  const user = await getSessionUserFromRequest(c.env, c.req.raw);
  if (!user) return c.json({ error: "unauthorized" }, 401);

  const body = (await c.req.json().catch(() => ({}))) as {
    title?: string;
    scenario_id?: string;
    tp_budget?: number;
    is_ranked?: boolean;
    password?: string;
    is_public?: boolean;
  };

  if (body.is_ranked && user.is_guest) {
    return c.json({ error: "passkey_required_for_ranked" }, 403);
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
  const tpBudget = body.tp_budget ?? 1000;
  if (!isValidPvpScenario(scenarioId) || !isValidTpBudget(tpBudget)) {
    return c.json({ error: "invalid_room_params" }, 400);
  }
  const isRanked = Boolean(body.is_ranked);
  const isPublic = body.is_public !== false;
  const now = Date.now();

  const reserveRes = await lobby.fetch("https://do/reserve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      room_id: roomId,
      title,
      scenario_id: scenarioId,
      tp_budget: tpBudget,
      is_ranked: isRanked,
      has_password: Boolean(body.password),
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
        tp_budget: tpBudget,
        is_ranked: isRanked,
        invite_code: inviteCode,
        password: body.password || undefined,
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
  const roomId = c.req.param("id");
  const stub = c.env.BATTLE_ROOM.get(c.env.BATTLE_ROOM.idFromName(roomId));
  const res = await stub.fetch("https://do/info");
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

// --- WebSocket Upgrades ---

app.get("/ws/lobby", async (c) => {
  if (c.req.header("Upgrade") !== "websocket") {
    return c.text("Expected WebSocket", 426);
  }
  const user = await getSessionUserFromRequest(c.env, c.req.raw);
  const headers = new Headers(c.req.raw.headers);
  headers.set("X-User-Id", user?.id ?? "");
  const lobby = c.env.LOBBY.get(c.env.LOBBY.idFromName("global"));
  return lobby.fetch(new Request(c.req.url, { headers, method: "GET" }));
});

app.get("/ws/matchmake", async (c) => {
  if (c.req.header("Upgrade") !== "websocket") {
    return c.text("Expected WebSocket", 426);
  }
  const user = await getSessionUserFromRequest(c.env, c.req.raw);
  if (!user) return c.text("Unauthorized", 401);

  const headers = new Headers(c.req.raw.headers);
  headers.set("X-User-Id", user.id);
  headers.set("X-User-Name", encodeURIComponent(user.display_name));
  headers.set("X-User-Guest", user.is_guest ? "1" : "0");
  headers.set("X-User-Elo", String(user.elo));

  const mm = c.env.MATCHMAKER.get(c.env.MATCHMAKER.idFromName("global"));
  return mm.fetch(new Request(c.req.url, { headers, method: "GET" }));
});

app.get("/ws/room/:id", async (c) => {
  if (c.req.header("Upgrade") !== "websocket") {
    return c.text("Expected WebSocket", 426);
  }
  const user = await getSessionUserFromRequest(c.env, c.req.raw);
  if (!user) return c.text("Unauthorized", 401);

  const roomId = c.req.param("id");
  const headers = new Headers(c.req.raw.headers);
  headers.set("X-User-Id", user.id);
  headers.set("X-User-Name", encodeURIComponent(user.display_name));
  headers.set("X-User-Guest", user.is_guest ? "1" : "0");
  headers.set("X-User-Elo", String(user.elo));

  const stub = c.env.BATTLE_ROOM.get(c.env.BATTLE_ROOM.idFromName(roomId));
  return stub.fetch(new Request(c.req.url, { headers, method: "GET" }));
});

export default app;
