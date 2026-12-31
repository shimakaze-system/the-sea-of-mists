import { Hono } from "hono";
import type {
  CampaignActionRequest,
  CampaignCompleteStageRequest,
  CampaignSaveState,
} from "@som/protocol";
import type { Env } from "../env";
import { getSessionUserFromRequest } from "../auth/session";
import { FixedWindowRateLimiter, readBoundedJson } from "../security";
import { randomId } from "../util";
import {
  applyCampaignAction,
  createDefaultCampaignSave,
  verifyAndCompleteCampaignStage,
} from "./service";
import { workerCampaignWasmAdapter } from "./wasmAdapter";

const campaignRateLimiter = new FixedWindowRateLimiter();
const MAX_ACTION_BODY_BYTES = 16 * 1024;
const MAX_COMPLETE_BODY_BYTES = 512 * 1024;

interface CampaignSaveRow {
  user_id: string;
  campaign_id: string;
  state_json: string;
  updated_at: number;
}

async function loadOrInitSave(
  env: Env,
  userId: string,
  campaignId: string,
): Promise<CampaignSaveState | null> {
  const row = await env.DB.prepare(
    `SELECT user_id, campaign_id, state_json, updated_at
     FROM campaign_saves
     WHERE user_id = ? AND campaign_id = ?`,
  )
    .bind(userId, campaignId)
    .first<CampaignSaveRow>();

  if (row) {
    try {
      const parsed = JSON.parse(row.state_json) as CampaignSaveState;
      if (parsed && parsed.version === 2 && parsed.campaign_id === campaignId) {
        return parsed;
      }
    } catch {
      // fall through to re-init on corrupted payload
    }
  }

  const catalog = workerCampaignWasmAdapter.getCatalog();
  const initial = createDefaultCampaignSave(catalog, campaignId, Date.now());
  if (!initial) return null;

  await env.DB.prepare(
    `INSERT INTO campaign_saves (user_id, campaign_id, state_json, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, campaign_id) DO NOTHING`,
  )
    .bind(userId, campaignId, JSON.stringify(initial), initial.updated_at)
    .run();

  const reloaded = await env.DB.prepare(
    `SELECT user_id, campaign_id, state_json, updated_at
     FROM campaign_saves
     WHERE user_id = ? AND campaign_id = ?`,
  )
    .bind(userId, campaignId)
    .first<CampaignSaveRow>();

  return reloaded ? (JSON.parse(reloaded.state_json) as CampaignSaveState) : initial;
}

async function persistSave(
  env: Env,
  userId: string,
  save: CampaignSaveState,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO campaign_saves (user_id, campaign_id, state_json, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, campaign_id)
     DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at`,
  )
    .bind(userId, save.campaign_id, JSON.stringify(save), save.updated_at)
    .run();
}

export const campaignRoutes = new Hono<{ Bindings: Env }>();

campaignRoutes.get("/:campaignId", async (c) => {
  const user = await getSessionUserFromRequest(c.env, c.req.raw);
  if (!user) return c.json({ error: "unauthorized" }, 401);

  const campaignId = c.req.param("campaignId").trim();
  const save = await loadOrInitSave(c.env, user.id, campaignId);
  if (!save) return c.json({ error: "unknown_campaign" }, 404);
  return c.json({ save });
});

campaignRoutes.post("/:campaignId/action", async (c) => {
  const user = await getSessionUserFromRequest(c.env, c.req.raw);
  if (!user) return c.json({ error: "unauthorized" }, 401);
  if (!campaignRateLimiter.allow(`camp_act:${user.id}`, 60, 60_000)) {
    return c.json({ error: "rate_limited" }, 429);
  }

  const campaignId = c.req.param("campaignId").trim();
  const body = await readBoundedJson<CampaignActionRequest>(c.req.raw, MAX_ACTION_BODY_BYTES);
  if (!body.ok) {
    return c.json({ error: body.reason }, body.reason === "too_large" ? 413 : 400);
  }

  const current = await loadOrInitSave(c.env, user.id, campaignId);
  if (!current) return c.json({ error: "unknown_campaign" }, 404);

  const catalog = workerCampaignWasmAdapter.getCatalog();
  const result = applyCampaignAction(
    current,
    catalog,
    workerCampaignWasmAdapter,
    body.data,
    Date.now(),
    () => `ship_${randomId(8)}`,
  );
  if (!result.ok) {
    return c.json(
      { error: result.error, detail: result.detail },
      result.status,
    );
  }

  await persistSave(c.env, user.id, result.data);
  return c.json({ save: result.data });
});

campaignRoutes.post("/:campaignId/complete-stage", async (c) => {
  const user = await getSessionUserFromRequest(c.env, c.req.raw);
  if (!user) return c.json({ error: "unauthorized" }, 401);
  if (!campaignRateLimiter.allow(`camp_complete:${user.id}`, 20, 60_000)) {
    return c.json({ error: "rate_limited" }, 429);
  }

  const campaignId = c.req.param("campaignId").trim();
  const body = await readBoundedJson<CampaignCompleteStageRequest>(
    c.req.raw,
    MAX_COMPLETE_BODY_BYTES,
  );
  if (!body.ok) {
    return c.json({ error: body.reason }, body.reason === "too_large" ? 413 : 400);
  }

  const current = await loadOrInitSave(c.env, user.id, campaignId);
  if (!current) return c.json({ error: "unknown_campaign" }, 404);

  const catalog = workerCampaignWasmAdapter.getCatalog();
  const result = verifyAndCompleteCampaignStage(
    current,
    catalog,
    workerCampaignWasmAdapter,
    body.data,
    Date.now(),
  );
  if (!result.ok) {
    return c.json(
      { error: result.error, detail: result.detail },
      result.status,
    );
  }

  await persistSave(c.env, user.id, result.data.save);
  return c.json(result.data);
});
