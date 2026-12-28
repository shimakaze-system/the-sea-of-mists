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
          host_user_id TEXT NOT NULL DEFAULT '',
          is_public INTEGER NOT NULL DEFAULT 1,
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
      try {
        this.sql.exec("ALTER TABLE rooms ADD COLUMN host_user_id TEXT NOT NULL DEFAULT ''");
      } catch {
        // column already exists on live DO
      }
      try {
        this.sql.exec("ALTER TABLE rooms ADD COLUMN is_public INTEGER NOT NULL DEFAULT 1");
      } catch {
        // column already exists on live DO
      }
    });
  }

  private pruneExpiredRooms(now = Date.now()): void {
    const cutoff = now - 2 * 60 * 60 * 1000;
    this.sql.exec(
      "DELETE FROM rooms WHERE (status = 'finished' AND updated_at < ?) OR (status = 'waiting' AND expires_at IS NOT NULL AND expires_at <= ?) OR updated_at < ?",
      now - 15 * 60 * 1000,
      now,
      cutoff,
    );
  }

  private listRoomsFor(viewerUserId?: string): RoomSummary[] {
    this.pruneExpiredRooms();
    const rows = this.sql
      .exec(
        `SELECT room_id, title, scenario_id, tp_budget, is_ranked, has_password,
                invite_code, host_name, host_user_id, is_public, players_count, status, created_at, expires_at
         FROM rooms
         WHERE status != 'finished'
           AND (is_public = 1 OR (host_user_id != '' AND host_user_id = ?))
         ORDER BY created_at DESC
         LIMIT 50`,
        viewerUserId ?? "",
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
      host_user_id: String(r.host_user_id || ""),
      is_public: Number(r.is_public ?? 1) !== 0,
      players_count: Number(r.players_count),
      status: String(r.status) as RoomSummary["status"],
      created_at: Number(r.created_at),
      expires_at: r.expires_at != null ? Number(r.expires_at) : null,
    }));
  }

  private broadcast(): void {
    const sockets = this.ctx.getWebSockets();
    const online = sockets.length;
    for (const ws of sockets) {
      const att = ws.deserializeAttachment() as { userId?: string } | null;
      const payload: LobbyServerMsg = {
        type: "rooms_update",
        rooms: this.listRoomsFor(att?.userId),
        online,
      };
      try {
        ws.send(JSON.stringify(payload));
      } catch {
        // socket closed
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.headers.get("Upgrade") === "websocket") {
      const viewerUserId = request.headers.get("X-User-Id") ?? "";
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      server.serializeAttachment({ userId: viewerUserId });
      this.ctx.acceptWebSocket(server);
      const payload: LobbyServerMsg = {
        type: "rooms_update",
        rooms: this.listRoomsFor(viewerUserId),
        online: this.ctx.getWebSockets().length,
      };
      server.send(JSON.stringify(payload));
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === "/rooms" && request.method === "GET") {
      const viewerUserId = url.searchParams.get("user_id") ?? "";
      return Response.json({
        rooms: this.listRoomsFor(viewerUserId),
        online: this.ctx.getWebSockets().length,
      });
    }

    if (url.pathname === "/host-room" && request.method === "GET") {
      this.pruneExpiredRooms();
      const userId = (url.searchParams.get("user_id") ?? "").trim();
      if (!userId) {
        return Response.json({ room_id: null });
      }
      const row = this.sql
        .exec(
          "SELECT room_id FROM rooms WHERE host_user_id = ? AND status != 'finished' LIMIT 1",
          userId,
        )
        .toArray()[0];
      return Response.json({ room_id: row ? String(row.room_id) : null });
    }

    if (url.pathname === "/reserve" && request.method === "POST") {
      const room = (await request.json()) as RoomSummary & {
        host_user_id: string;
        is_public: boolean;
      };
      const now = Date.now();
      this.pruneExpiredRooms(now);
      if (room.host_user_id) {
        const existing = this.sql
          .exec(
            "SELECT room_id FROM rooms WHERE host_user_id = ? AND status != 'finished' LIMIT 1",
            room.host_user_id,
          )
          .toArray()[0];
        if (existing && String(existing.room_id) !== room.room_id) {
          return Response.json(
            { error: "already_has_active_room", room_id: String(existing.room_id) },
            { status: 409 },
          );
        }
      }
      this.sql.exec(
        `INSERT INTO rooms (
          room_id, title, scenario_id, tp_budget, is_ranked, has_password,
          invite_code, host_name, host_user_id, is_public, players_count, status, created_at, updated_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(room_id) DO UPDATE SET
          title = excluded.title,
          host_user_id = excluded.host_user_id,
          is_public = excluded.is_public,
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
        room.host_user_id ?? "",
        room.is_public === false ? 0 : 1,
        room.players_count,
        room.status,
        room.created_at,
        now,
        room.expires_at ?? null,
      );
      this.broadcast();
      return Response.json({ ok: true });
    }

    if (url.pathname === "/upsert" && request.method === "POST") {
      const room = (await request.json()) as RoomSummary;
      const now = Date.now();
      this.sql.exec(
        `INSERT INTO rooms (
          room_id, title, scenario_id, tp_budget, is_ranked, has_password,
          invite_code, host_name, host_user_id, is_public, players_count, status, created_at, updated_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(room_id) DO UPDATE SET
          title = excluded.title,
          host_user_id = excluded.host_user_id,
          is_public = excluded.is_public,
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
        room.host_user_id ?? "",
        room.is_public === false ? 0 : 1,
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
      this.pruneExpiredRooms();
      const code = (url.searchParams.get("code") ?? "").trim().toUpperCase();
      const row = this.sql
        .exec(
          "SELECT room_id FROM rooms WHERE UPPER(invite_code) = ? AND status != 'finished' LIMIT 1",
          code,
        )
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
