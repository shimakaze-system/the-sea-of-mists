import { Hono } from "hono";
import type { BlueprintRecord, MatchSummary, ShipBlueprintConfig } from "@som/protocol";
import type { Env } from "../env";
import { getSessionUserFromRequest } from "../auth/session";
import { validateFleet } from "../wasm";
import { loadReplay } from "../storage/replayStore";
import { formatErrorMessage, isValidTpBudget, randomCode, randomId } from "../util";
import { FixedWindowRateLimiter, readBoundedJson } from "../security";

const MAX_BLUEPRINTS_PER_USER = 50;
const blueprintRateLimiter = new FixedWindowRateLimiter();

interface BlueprintRow {
  id: string;
  share_code: string;
  owner_id: string;
  owner_name?: string;
  name: string;
  tp_budget: number;
  total_tp: number;
  config_json: string;
  is_public: number;
  created_at: number;
  updated_at: number;
}

function rowToBlueprint(row: BlueprintRow): BlueprintRecord {
  return {
    id: row.id,
    share_code: row.share_code,
    owner_id: row.owner_id,
    owner_name: row.owner_name,
    name: row.name,
    tp_budget: row.tp_budget,
    total_tp: row.total_tp,
    config_json: JSON.parse(row.config_json) as ShipBlueprintConfig[],
    is_public: row.is_public !== 0,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export const apiRoutes = new Hono<{ Bindings: Env }>();

// --- Blueprints ---

function isSchemaV2Ships(ships: unknown): boolean {
  return (
    Array.isArray(ships) &&
    ships.length > 0 &&
    ships.every(
      (s) =>
        typeof s === "object" &&
        s !== null &&
        (s as { schema_version?: unknown }).schema_version === 2,
    )
  );
}

apiRoutes.get("/blueprints", async (c) => {
  const scope = c.req.query("scope") ?? "public";
  if (scope === "mine") {
    const user = await getSessionUserFromRequest(c.env, c.req.raw);
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const { results } = await c.env.DB.prepare(
      `SELECT b.*, u.display_name AS owner_name
       FROM blueprints b
       JOIN users u ON u.id = b.owner_id
       WHERE b.owner_id = ?
       ORDER BY b.updated_at DESC
       LIMIT 50`,
    )
      .bind(user.id)
      .all<BlueprintRow>();
    return c.json({
      blueprints: (results ?? []).map(rowToBlueprint).filter((b) => isSchemaV2Ships(b.config_json)),
    });
  }

  const { results } = await c.env.DB.prepare(
    `SELECT b.*, u.display_name AS owner_name
     FROM blueprints b
     JOIN users u ON u.id = b.owner_id
     WHERE b.is_public = 1
     ORDER BY b.updated_at DESC
     LIMIT 50`,
  ).all<BlueprintRow>();
  return c.json({
    blueprints: (results ?? []).map(rowToBlueprint).filter((b) => isSchemaV2Ships(b.config_json)),
  });
});

apiRoutes.get("/blueprints/share/:code", async (c) => {
  const code = c.req.param("code").trim().toUpperCase();
  const row = await c.env.DB.prepare(
    `SELECT b.*, u.display_name AS owner_name
     FROM blueprints b
     JOIN users u ON u.id = b.owner_id
     WHERE b.share_code = ?`,
  )
    .bind(code)
    .first<BlueprintRow>();
  if (!row) {
    return c.json({ error: "blueprint_not_found" }, 404);
  }
  const bp = rowToBlueprint(row);
  if (!isSchemaV2Ships(bp.config_json)) {
    return c.json({ error: "legacy_blueprint_v1" }, 400);
  }
  return c.json({ blueprint: bp });
});

apiRoutes.post("/blueprints", async (c) => {
  const user = await getSessionUserFromRequest(c.env, c.req.raw);
  if (!user) return c.json({ error: "unauthorized" }, 401);
  if (user.is_guest) return c.json({ error: "passkey_required" }, 403);
  if (!blueprintRateLimiter.allow(`bp:${user.id}`, 20, 60_000)) {
    return c.json({ error: "rate_limited" }, 429);
  }

  const countRow = await c.env.DB.prepare(
    "SELECT COUNT(*) as cnt FROM blueprints WHERE owner_id = ?",
  )
    .bind(user.id)
    .first<{ cnt: number }>();
  if (countRow && countRow.cnt >= MAX_BLUEPRINTS_PER_USER) {
    return c.json({ error: "blueprint_limit_reached" }, 400);
  }

  const parsed = await readBoundedJson<{
    name?: string;
    tp_budget?: number;
    config_json?: ShipBlueprintConfig[];
    is_public?: boolean;
  }>(c.req.raw);
  if (!parsed.ok) {
    return c.json(
      { error: parsed.reason === "too_large" ? "payload_too_large" : "invalid_blueprint_payload" },
      parsed.reason === "too_large" ? 413 : 400,
    );
  }
  const body = parsed.data;

  if (!body || !Array.isArray(body.config_json) || !isValidTpBudget(body.tp_budget)) {
    return c.json({ error: "invalid_blueprint_payload" }, 400);
  }

  const name = (body.name ?? "").trim().slice(0, 40);
  if (name.length < 1) {
    return c.json({ error: "invalid_blueprint_name" }, 400);
  }

  let totalTp = 0;
  try {
    const result = validateFleet(body.config_json, body.tp_budget);
    if (!result.ok || typeof result.total_tp !== "number") {
      return c.json({ error: "invalid_fleet", detail: result.message ?? "Fleet invalid" }, 400);
    }
    totalTp = result.total_tp;
  } catch (err) {
    return c.json(
      { error: "invalid_fleet", detail: formatErrorMessage(err, "Fleet invalid") },
      400,
    );
  }

  const id = `bp_${randomId(10)}`;
  let shareCode = randomCode(8);
  const now = Date.now();
  const isPublic = body.is_public === false ? 0 : 1;

  let inserted = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await c.env.DB.prepare(
        `INSERT INTO blueprints (id, share_code, owner_id, name, tp_budget, total_tp, config_json, is_public, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          id,
          shareCode,
          user.id,
          name,
          body.tp_budget,
          totalTp,
          JSON.stringify(body.config_json),
          isPublic,
          now,
          now,
        )
        .run();
      inserted = true;
      break;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.toUpperCase().includes("UNIQUE") || attempt === 2) {
        throw err;
      }
      shareCode = randomCode(8);
    }
  }
  if (!inserted) {
    return c.json({ error: "internal_error" }, 500);
  }

  return c.json(
    {
      blueprint: {
        id,
        share_code: shareCode,
        owner_id: user.id,
        owner_name: user.display_name,
        name,
        tp_budget: body.tp_budget,
        total_tp: totalTp,
        config_json: body.config_json,
        is_public: isPublic !== 0,
        created_at: now,
        updated_at: now,
      } satisfies BlueprintRecord,
    },
    201,
  );
});

apiRoutes.put("/blueprints/:id", async (c) => {
  const user = await getSessionUserFromRequest(c.env, c.req.raw);
  if (!user) return c.json({ error: "unauthorized" }, 401);
  if (user.is_guest) return c.json({ error: "passkey_required" }, 403);
  if (!blueprintRateLimiter.allow(`bp:${user.id}`, 20, 60_000)) {
    return c.json({ error: "rate_limited" }, 429);
  }

  const id = c.req.param("id");
  const existing = await c.env.DB.prepare(
    "SELECT id, owner_id, share_code, created_at FROM blueprints WHERE id = ?",
  )
    .bind(id)
    .first<{ id: string; owner_id: string; share_code: string; created_at: number }>();

  if (!existing) return c.json({ error: "blueprint_not_found" }, 404);
  if (existing.owner_id !== user.id) return c.json({ error: "forbidden" }, 403);

  const parsed = await readBoundedJson<{
    name?: string;
    tp_budget?: number;
    config_json?: ShipBlueprintConfig[];
    is_public?: boolean;
  }>(c.req.raw);
  if (!parsed.ok) {
    return c.json(
      { error: parsed.reason === "too_large" ? "payload_too_large" : "invalid_blueprint_payload" },
      parsed.reason === "too_large" ? 413 : 400,
    );
  }
  const body = parsed.data;

  if (!body || !Array.isArray(body.config_json) || !isValidTpBudget(body.tp_budget)) {
    return c.json({ error: "invalid_blueprint_payload" }, 400);
  }

  const name = (body.name ?? "").trim().slice(0, 40);
  if (name.length < 1) {
    return c.json({ error: "invalid_blueprint_name" }, 400);
  }

  let totalTp = 0;
  try {
    const result = validateFleet(body.config_json, body.tp_budget);
    if (!result.ok || typeof result.total_tp !== "number") {
      return c.json({ error: "invalid_fleet", detail: result.message ?? "Fleet invalid" }, 400);
    }
    totalTp = result.total_tp;
  } catch (err) {
    return c.json(
      { error: "invalid_fleet", detail: formatErrorMessage(err, "Fleet invalid") },
      400,
    );
  }

  const now = Date.now();
  const isPublic = body.is_public === false ? 0 : 1;

  await c.env.DB.prepare(
    `UPDATE blueprints
     SET name = ?, tp_budget = ?, total_tp = ?, config_json = ?, is_public = ?, updated_at = ?
     WHERE id = ? AND owner_id = ?`,
  )
    .bind(
      name,
      body.tp_budget,
      totalTp,
      JSON.stringify(body.config_json),
      isPublic,
      now,
      id,
      user.id,
    )
    .run();

  return c.json({
    blueprint: {
      id,
      share_code: existing.share_code,
      owner_id: user.id,
      owner_name: user.display_name,
      name,
      tp_budget: body.tp_budget,
      total_tp: totalTp,
      config_json: body.config_json,
      is_public: isPublic !== 0,
      created_at: existing.created_at,
      updated_at: now,
    } satisfies BlueprintRecord,
  });
});

apiRoutes.delete("/blueprints/:id", async (c) => {
  const user = await getSessionUserFromRequest(c.env, c.req.raw);
  if (!user) return c.json({ error: "unauthorized" }, 401);
  const id = c.req.param("id");
  const res = await c.env.DB.prepare(
    "DELETE FROM blueprints WHERE id = ? AND owner_id = ?",
  )
    .bind(id, user.id)
    .run();
  if (!res.meta.changes) {
    return c.json({ error: "blueprint_not_found" }, 404);
  }
  return c.json({ ok: true });
});

// --- Leaderboard ---

apiRoutes.get("/leaderboard", async (c) => {
  const limit = Math.min(100, Math.max(1, Number(c.req.query("limit") ?? "50") || 50));
  const { results } = await c.env.DB.prepare(
    `SELECT id, display_name, elo, wins, losses, draws
     FROM users
     WHERE is_guest = 0
     ORDER BY elo DESC, wins DESC
     LIMIT ?`,
  )
    .bind(limit)
    .all<{
      id: string;
      display_name: string;
      elo: number;
      wins: number;
      losses: number;
      draws: number;
    }>();
  return c.json({ players: results ?? [] });
});

// --- Matches & Replays ---

apiRoutes.get("/matches", async (c) => {
  const scope = c.req.query("scope") ?? "recent";
  const limit = Math.min(100, Math.max(1, Number(c.req.query("limit") ?? "30") || 30));

  if (scope === "mine") {
    const user = await getSessionUserFromRequest(c.env, c.req.raw);
    if (!user) return c.json({ error: "unauthorized" }, 401);
    const { results } = await c.env.DB.prepare(
      `SELECT id, room_id, scenario_id, tp_budget, is_ranked,
              blue_user_id, red_user_id, blue_name, red_name,
              winner_side, result_reason, turns, blue_vp, red_vp,
              blue_elo_delta, red_elo_delta, replay_storage, finished_at
       FROM matches
       WHERE blue_user_id = ? OR red_user_id = ?
       ORDER BY finished_at DESC
       LIMIT ?`,
    )
      .bind(user.id, user.id, limit)
      .all<Omit<MatchSummary, "is_ranked"> & { is_ranked: number }>();
    return c.json({
      matches: (results ?? []).map((r) => ({ ...r, is_ranked: r.is_ranked !== 0 })),
    });
  }

  const { results } = await c.env.DB.prepare(
    `SELECT id, room_id, scenario_id, tp_budget, is_ranked,
            blue_user_id, red_user_id, blue_name, red_name,
            winner_side, result_reason, turns, blue_vp, red_vp,
            blue_elo_delta, red_elo_delta, replay_storage, finished_at
     FROM matches
     ORDER BY finished_at DESC
     LIMIT ?`,
  )
    .bind(limit)
    .all<Omit<MatchSummary, "is_ranked"> & { is_ranked: number }>();
  return c.json({
    matches: (results ?? []).map((r) => ({ ...r, is_ranked: r.is_ranked !== 0 })),
  });
});

apiRoutes.get("/replays/:matchId", async (c) => {
  const matchId = c.req.param("matchId");
  const row = await c.env.DB.prepare(
    "SELECT id, replay_storage, replay_key FROM matches WHERE id = ?",
  )
    .bind(matchId)
    .first<{ id: string; replay_storage: string; replay_key: string }>();

  if (!row) {
    return c.json({ error: "match_not_found" }, 404);
  }

  const archive = await loadReplay(c.env, row.replay_storage, row.replay_key, row.id);
  if (!archive) {
    return c.json({ error: "replay_not_found" }, 404);
  }
  return c.json({ replay: archive });
});
