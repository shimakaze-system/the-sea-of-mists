import { DurableObject } from "cloudflare:workers";
import type { LobbyServerMsg, RoomSummary } from "@som/protocol";
import type { Env } from "../env";

export class LobbyDO extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS rooms (
          room_id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          scenario_id TEXT NOT NULL,
          tp_budget INTEGER NOT NULL,
          is_ranked INTEGER NOT NULL DEFAULT 0,
          has_password INTEGER NOT NULL DEFAULT 0,
          invite_code TEXT NOT NULL,
          host_name TEXT NOT NULL,
          players_count INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'waiting',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          expires_at INTEGER
        );
      `);
      try {
        this.sql.exec("ALTER TABLE rooms ADD COLUMN expires_at INTEGER");
      } catch {
        // column already exists on live DO
      }
    });
  }

  private listPublicRooms(): RoomSummary[] {
    const now = Date.now();
    const cutoff = now - 2 * 60 * 60 * 1000;
    this.sql.exec(
      "DELETE FROM rooms WHERE (status = 'finished' AND updated_at < ?) OR (status = 'waiting' AND expires_at IS NOT NULL AND expires_at < ?) OR updated_at < ?",
      now - 15 * 60 * 1000,
      now,
      cutoff,
    );
    const rows = this.sql
      .exec(
        `SELECT room_id, title, scenario_id, tp_budget, is_ranked, has_password,
                invite_code, host_name, players_count, status, created_at, expires_at
         FROM rooms
         WHERE status != 'finished'
         ORDER BY created_at DESC
         LIMIT 50`,
      )
      .toArray();
    return rows.map((r) => ({
      room_id: String(r.room_id),
      title: String(r.title),
      scenario_id: String(r.scenario_id),
      tp_budget: Number(r.tp_budget),
      is_ranked: Number(r.is_ranked) !== 0,
      has_password: Number(r.has_password) !== 0,
      invite_code: String(r.invite_code),
      host_name: String(r.host_name),
      players_count: Number(r.players_count),
      status: String(r.status) as RoomSummary["status"],
      created_at: Number(r.created_at),
      expires_at: r.expires_at != null ? Number(r.expires_at) : null,
    }));
  }

  private broadcast(): void {
    const sockets = this.ctx.getWebSockets();
    const payload: LobbyServerMsg = {
      type: "rooms_update",
      rooms: this.listPublicRooms(),
      online: sockets.length,
    };
    const msg = JSON.stringify(payload);
    for (const ws of sockets) {
      try {
        ws.send(msg);
      } catch {
        // socket closed
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.headers.get("Upgrade") === "websocket") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      const payload: LobbyServerMsg = {
        type: "rooms_update",
        rooms: this.listPublicRooms(),
        online: this.ctx.getWebSockets().length,
      };
      server.send(JSON.stringify(payload));
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === "/rooms" && request.method === "GET") {
      return Response.json({
        rooms: this.listPublicRooms(),
        online: this.ctx.getWebSockets().length,
      });
    }

    if (url.pathname === "/upsert" && request.method === "POST") {
      const room = (await request.json()) as RoomSummary;
      const now = Date.now();
      this.sql.exec(
        `INSERT INTO rooms (
          room_id, title, scenario_id, tp_budget, is_ranked, has_password,
          invite_code, host_name, players_count, status, created_at, updated_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(room_id) DO UPDATE SET
          title = excluded.title,
          players_count = excluded.players_count,
          status = excluded.status,
          updated_at = excluded.updated_at,
          expires_at = excluded.expires_at`,
        room.room_id,
        room.title,
        room.scenario_id,
        room.tp_budget,
        room.is_ranked ? 1 : 0,
        room.has_password ? 1 : 0,
        room.invite_code,
        room.host_name,
        room.players_count,
        room.status,
        room.created_at,
        now,
        room.expires_at ?? null,
      );
      this.broadcast();
      return Response.json({ ok: true });
    }

    if (url.pathname === "/remove" && request.method === "POST") {
      const { room_id } = (await request.json()) as { room_id: string };
      this.sql.exec("DELETE FROM rooms WHERE room_id = ?", room_id);
      this.broadcast();
      return Response.json({ ok: true });
    }

    if (url.pathname === "/lookup" && request.method === "GET") {
      const code = (url.searchParams.get("code") ?? "").trim().toUpperCase();
      const row = this.sql
        .exec("SELECT room_id FROM rooms WHERE UPPER(invite_code) = ? LIMIT 1", code)
        .toArray()[0];
      if (!row) {
        return Response.json({ error: "not_found" }, { status: 404 });
      }
      return Response.json({ room_id: String(row.room_id) });
    }

    return new Response("Not found", { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;
    if (message.includes('"ping"')) {
      ws.send(JSON.stringify({ type: "pong" } satisfies LobbyServerMsg));
    }
  }

  async webSocketClose(): Promise<void> {
    // Hibernatable WS closed; next broadcast updates online count.
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close();
    } catch {
      // ignore
    }
  }
}
