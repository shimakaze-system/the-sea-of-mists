import { DurableObject } from "cloudflare:workers";
import type {
  MatchmakerClientMsg,
  MatchmakerServerMsg,
  ShipBlueprintConfig,
} from "@som/protocol";
import type { Env } from "../env";
import { validateFleet } from "../wasm";
import {
  MAP_PRESET_POOL,
  MAX_WS_MESSAGE_BYTES,
  RANKED_RANDOM_MAPS,
  formatErrorMessage,
  isRecordObject,
  isValidPvpScenario,
  isValidTpBudget,
  randomCode,
  randomId,
  safeDecodeURIComponent,
} from "../util";
import { QUEUE_TIMEOUT_MS, isTicketExpired } from "../timeouts";

interface QueueTicket {
  user_id: string;
  display_name: string;
  is_guest: boolean;
  elo: number;
  mode: "casual" | "ranked";
  tp_budget: number;
  scenarios: string[];
  fleet: ShipBlueprintConfig[];
  enqueued_at: number;
  expires_at: number;
}

const MATCH_TICK_MS = 2000;

export class MatchmakerDO extends DurableObject<Env> {
  private sockets = new Map<string, WebSocket>();
  private queue = new Map<string, QueueTicket>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  private send(ws: WebSocket, msg: MatchmakerServerMsg): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // ignore closed socket
    }
  }

  private getAllowedWindow(waitMs: number, mode: "casual" | "ranked"): number {
    if (mode === "casual") return Infinity;
    const steps = Math.floor(waitMs / 10_000);
    return Math.min(800, 150 + steps * 100);
  }

  private async tryMatch(): Promise<void> {
    const now = Date.now();

    // Evict expired queue tickets first.
    for (const [uid, ticket] of Array.from(this.queue.entries())) {
      if (isTicketExpired(ticket.enqueued_at, now, QUEUE_TIMEOUT_MS) || now >= ticket.expires_at) {
        this.queue.delete(uid);
        const ws = this.sockets.get(uid);
        if (ws) {
          this.send(ws, { type: "timed_out", waited_ms: now - ticket.enqueued_at });
          try {
            ws.close(1000, "queue_timeout");
          } catch {
            // ignore closed socket
          }
          this.sockets.delete(uid);
        }
      }
    }

    const list = Array.from(this.queue.values()).sort((a, b) => a.enqueued_at - b.enqueued_at);
    const matched = new Set<string>();

    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (matched.has(a.user_id)) continue;

      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (matched.has(b.user_id)) continue;
        if (a.mode !== b.mode || a.tp_budget !== b.tp_budget) continue;

        const overlap = a.scenarios.filter((s) => b.scenarios.includes(s));
        if (overlap.length === 0) continue;

        const waitMs = Math.max(now - a.enqueued_at, now - b.enqueued_at);
        const window = this.getAllowedWindow(waitMs, a.mode);
        if (Math.abs(a.elo - b.elo) > window) continue;

        matched.add(a.user_id);
        matched.add(b.user_id);
        this.queue.delete(a.user_id);
        this.queue.delete(b.user_id);

        const scenarioId = overlap[Math.floor(Math.random() * overlap.length)];
        const mapPool = a.mode === "ranked" ? RANKED_RANDOM_MAPS : MAP_PRESET_POOL;
        const mapId = mapPool[Math.floor(Math.random() * mapPool.length)];
        const roomId = `r_${randomId(8)}`;
        const roomStub = this.env.BATTLE_ROOM.get(this.env.BATTLE_ROOM.idFromName(roomId));
        const randByte = new Uint8Array(1);
        crypto.getRandomValues(randByte);
        const sideA: 0 | 1 = (randByte[0] & 1) === 0 ? 0 : 1;
        const sideB: 0 | 1 = sideA === 0 ? 1 : 0;
        await roomStub.fetch("https://do/init", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            room_id: roomId,
            title: a.mode === "ranked" ? "Ranked Match" : "Casual Match",
            scenario_id: scenarioId,
            map_id: mapId,
            time_schedule_id: "default",
            tp_budget: a.tp_budget,
            is_ranked: a.mode === "ranked",
            invite_code: randomCode(6),
            host_name: a.display_name,
            is_public: false,
            preassigned: [
              {
                user_id: a.user_id,
                display_name: a.display_name,
                is_guest: a.is_guest,
                elo: a.elo,
                side: sideA,
                fleet: a.fleet,
              },
              {
                user_id: b.user_id,
                display_name: b.display_name,
                is_guest: b.is_guest,
                elo: b.elo,
                side: sideB,
                fleet: b.fleet,
              },
            ],
          }),
        });

        const foundMsg: MatchmakerServerMsg = {
          type: "match_found",
          room_id: roomId,
          scenario_id: scenarioId,
          map_id: mapId,
          tp_budget: a.tp_budget,
          is_ranked: a.mode === "ranked",
        };
        const wsA = this.sockets.get(a.user_id);
        const wsB = this.sockets.get(b.user_id);
        if (wsA) this.send(wsA, foundMsg);
        if (wsB) this.send(wsB, foundMsg);
        break;
      }
    }

    if (this.queue.size > 0) {
      await this.ctx.storage.setAlarm(Date.now() + MATCH_TICK_MS);
    }
  }

  async alarm(): Promise<void> {
    await this.tryMatch();
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return Response.json({ queued: this.queue.size });
    }

    const userId = request.headers.get("X-User-Id") ?? "";
    const displayName = safeDecodeURIComponent(
      request.headers.get("X-User-Name") ?? "Commander",
      "Commander",
    );
    const isGuest = request.headers.get("X-User-Guest") === "1";
    const elo = Number(request.headers.get("X-User-Elo") ?? "1200") || 1200;

    if (!userId) {
      return new Response("Unauthorized", { status: 401 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    const prev = this.sockets.get(userId);
    if (prev && prev !== server) {
      try {
        prev.close(1000, "replaced");
      } catch {
        // ignore close failure on stale socket
      }
    }
    this.sockets.set(userId, server);

    server.addEventListener("message", (evt) => {
      void this.onMessage(server, { userId, displayName, isGuest, elo }, String(evt.data));
    });
    server.addEventListener("close", () => {
      if (this.sockets.get(userId) === server) {
        this.sockets.delete(userId);
        this.queue.delete(userId);
      }
    });
    server.addEventListener("error", () => {
      if (this.sockets.get(userId) === server) {
        this.sockets.delete(userId);
        this.queue.delete(userId);
      }
    });

    return new Response(null, { status: 101, webSocket: client });
  }

  private async onMessage(
    ws: WebSocket,
    user: { userId: string; displayName: string; isGuest: boolean; elo: number },
    raw: string,
  ): Promise<void> {
    if (raw.length > MAX_WS_MESSAGE_BYTES) {
      this.send(ws, { type: "error", message: "payload_too_large" });
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.send(ws, { type: "error", message: "invalid_json" });
      return;
    }
    if (!isRecordObject(parsed) || typeof parsed.type !== "string") {
      this.send(ws, { type: "error", message: "invalid_json" });
      return;
    }
    const msg = parsed as unknown as MatchmakerClientMsg;

    if (msg.type === "ping") {
      this.send(ws, { type: "pong" });
      return;
    }

    if (msg.type === "cancel") {
      this.queue.delete(user.userId);
      this.send(ws, { type: "cancelled" });
      return;
    }

    if (msg.type === "enqueue") {
      if (msg.mode === "ranked" && user.isGuest) {
        this.send(ws, { type: "error", message: "passkey_required_for_ranked" });
        return;
      }
      if (!isValidTpBudget(msg.tp_budget)) {
        this.send(ws, { type: "error", message: "invalid_queue_params" });
        return;
      }
      const rawScenarios =
        Array.isArray(msg.scenarios) && msg.scenarios.length > 0 ? msg.scenarios : ["meeting"];
      if (!rawScenarios.every((s) => isValidPvpScenario(s))) {
        this.send(ws, { type: "error", message: "invalid_queue_params" });
        return;
      }

      try {
        const result = validateFleet(msg.fleet, msg.tp_budget);
        if (!result.ok) {
          this.send(ws, {
            type: "error",
            message: result.message ?? "invalid_fleet",
          });
          return;
        }
      } catch (err) {
        this.send(ws, {
          type: "error",
          message: formatErrorMessage(err, "invalid_fleet"),
        });
        return;
      }

      const scenarios = rawScenarios;

      const now = Date.now();
      const ticket: QueueTicket = {
        user_id: user.userId,
        display_name: user.displayName,
        is_guest: user.isGuest,
        elo: user.elo,
        mode: msg.mode,
        tp_budget: msg.tp_budget,
        scenarios,
        fleet: msg.fleet,
        enqueued_at: now,
        expires_at: now + QUEUE_TIMEOUT_MS,
      };
      this.queue.set(user.userId, ticket);
      this.send(ws, {
        type: "queued",
        mode: msg.mode,
        position: this.queue.size,
        enqueued_at: ticket.enqueued_at,
        expires_at: ticket.expires_at,
      });
      await this.tryMatch();
    }
  }
}
