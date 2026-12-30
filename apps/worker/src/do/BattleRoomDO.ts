import { DurableObject } from "cloudflare:workers";
import {
  TURN_TIMER_PRESETS,
  type ClientToRoomMsg,
  type EmergencyOrder,
  type PlayerView,
  type ReplayArchive,
  type ReplayCommandEntry,
  type RoomMemberState,
  type RoomSummary,
  type RoomToClientMsg,
  type ShipBlueprintConfig,
  type TurnOrders,
  type TurnTimerId,
} from "@som/protocol";
import type { Env } from "../env";
import { hashRoomPassword, verifyRoomPassword } from "../security";
import { saveReplay } from "../storage/replayStore";
import {
  MAX_WS_MESSAGE_BYTES,
  RANKED_RANDOM_MAPS,
  calculateEloDelta,
  formatErrorMessage,
  isRecordObject,
  randomCode,
  randomId,
  randomSeedString,
  resolveRoomTurnTimerId,
  safeDecodeURIComponent,
} from "../util";
import { ensureWasm, validateFleet, WasmBattleEngine } from "../wasm";
import {
  EMPTY_WAITING_ROOM_GRACE_MS,
  WAITING_JOIN_MIN_REMAINING_MS,
  WAITING_ROOM_TIMEOUT_MS,
  computePhaseDeadlineWithPlayback,
  computeWaitingDeadlineExtension,
  isExpired,
} from "../timeouts";

const DISCONNECT_GRACE_MS = 60_000;

interface MemberMeta {
  user_id: string;
  display_name: string;
  is_guest: boolean;
  elo: number;
  side: 0 | 1;
  ready: boolean;
  fleet: ShipBlueprintConfig[] | null;
  fleet_valid: boolean;
  fleet_tp: number;
  disconnect_deadline_ms: number | null;
}

interface RoomMeta {
  room_id: string;
  title: string;
  scenario_id: string;
  map_id?: string;
  time_schedule_id?: string;
  turn_timer_id?: TurnTimerId;
  tp_budget: number;
  is_ranked: boolean;
  is_public: boolean;
  invite_code: string;
  password_hash: string | null;
  host_name: string;
  host_user_id?: string;
  status: "waiting" | "active" | "finished";
  seed: string;
  match_id: string | null;
  created_at: number;
  phase_kind: "waiting" | "planning" | "interrupt" | "finished";
  phase_deadline_ms: number | null;
  empty_deadline_ms?: number | null;
  pending_turn_sides: [boolean, boolean];
  pending_interrupt_sides: [boolean, boolean];
  current_pulse: number;
  last_winner: number | null;
  last_reason: string;
  last_elo_deltas: [number, number];
  members: MemberMeta[];
}

interface PhaseInfo {
  phase:
    | "Planning"
    | "EndOfTurn"
    | { Resolving: { pulse: number } }
    | { InterruptPause: { pulse: number; pending_sides: [boolean, boolean] } }
    | { Finished: { winner: number | null; reason: string } };
  turn: number;
  pulse: number | null;
  pending_sides: [boolean, boolean] | null;
}

import { buildMaskedMemberStates, maskViewForWaitingSide } from "../antiLeak";

function emptyTurnOrders(): TurnOrders {
  return { ship_orders: [], coordinated_actions: [] };
}

export class BattleRoomDO extends DurableObject<Env> {
  private sql: SqlStorage;
  private meta: RoomMeta | null = null;
  private engine: WasmBattleEngine | null = null;
  private passwordFailures = new Map<string, { count: number; resetAt: number }>();

  private isPasswordRateLimited(key: string, limit: number, now: number): boolean {
    const entry = this.passwordFailures.get(key);
    if (!entry) return false;
    if (now >= entry.resetAt) {
      this.passwordFailures.delete(key);
      return false;
    }
    return entry.count >= limit;
  }

  private recordPasswordFailure(key: string, windowMs: number, now: number): void {
    const existing = this.passwordFailures.get(key);
    if (existing && now < existing.resetAt) {
      existing.count += 1;
      return;
    }
    if (this.passwordFailures.size >= 512) {
      for (const [k, v] of this.passwordFailures.entries()) {
        if (now >= v.resetAt) this.passwordFailures.delete(k);
      }
      if (this.passwordFailures.size >= 512) {
        const oldest = this.passwordFailures.keys().next().value;
        if (oldest !== undefined) this.passwordFailures.delete(oldest);
      }
    }
    this.passwordFailures.set(key, { count: 1, resetAt: now + windowMs });
  }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS room_meta (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS command_log (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          turn INTEGER NOT NULL,
          pulse INTEGER NOT NULL,
          kind TEXT NOT NULL,
          side INTEGER NOT NULL,
          payload_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS snapshots (
          turn INTEGER PRIMARY KEY,
          snapshot_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
      `);
      this.loadFromStorage();
    });
  }

  private loadFromStorage(): void {
    const row = this.sql.exec("SELECT json FROM room_meta WHERE id = 1").toArray()[0];
    if (row) {
      this.meta = JSON.parse(String(row.json)) as RoomMeta;
      if (this.meta.status === "active" || this.meta.status === "finished") {
        const snapRow = this.sql
          .exec("SELECT snapshot_json FROM snapshots ORDER BY turn DESC LIMIT 1")
          .toArray()[0];
        if (snapRow) {
          ensureWasm();
          this.engine = WasmBattleEngine.from_snapshot(String(snapRow.snapshot_json));
        }
      }
    }
  }

  private saveMeta(): void {
    if (!this.meta) return;
    this.sql.exec(
      "INSERT OR REPLACE INTO room_meta (id, json) VALUES (1, ?)",
      JSON.stringify(this.meta),
    );
  }

  private saveSnapshot(turnKey: number): void {
    if (!this.engine) return;
    const snapJson = this.engine.to_snapshot();
    this.sql.exec(
      "INSERT OR REPLACE INTO snapshots (turn, snapshot_json, created_at) VALUES (?, ?, ?)",
      turnKey,
      snapJson,
      Date.now(),
    );
  }

  private logCommand(
    turn: number,
    pulse: number,
    kind: ReplayCommandEntry["kind"],
    side: number,
    payload: unknown,
  ): void {
    this.sql.exec(
      `INSERT INTO command_log (turn, pulse, kind, side, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      turn,
      pulse,
      kind,
      side,
      JSON.stringify(payload),
      Date.now(),
    );
  }

  private getConnectedUserIds(): Set<string> {
    const ids = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as { userId?: string } | null;
      if (att?.userId) ids.add(att.userId);
    }
    return ids;
  }

  private sendToSocket(ws: WebSocket, msg: RoomToClientMsg): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // socket closed
    }
  }

  private getPhaseTimeouts(): { planningMs: number | null; interruptMs: number | null } {
    const timerId = resolveRoomTurnTimerId(this.meta?.turn_timer_id, Boolean(this.meta?.is_ranked));
    const preset = TURN_TIMER_PRESETS[timerId];
    return { planningMs: preset.planning_ms, interruptMs: preset.interrupt_ms };
  }

  private async notifyLobby(): Promise<void> {
    if (!this.meta || (!this.meta.is_public && !this.meta.host_user_id)) return;
    const lobby = this.env.LOBBY.get(this.env.LOBBY.idFromName("global"));
    if (this.meta.status === "finished") {
      await lobby.fetch("https://do/remove", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room_id: this.meta.room_id }),
      });
      return;
    }
    const summary: RoomSummary = {
      room_id: this.meta.room_id,
      title: this.meta.title,
      scenario_id: this.meta.scenario_id,
      map_id: this.meta.map_id ?? "random",
      time_schedule_id: this.meta.time_schedule_id ?? "default",
      turn_timer_id: resolveRoomTurnTimerId(this.meta.turn_timer_id, this.meta.is_ranked),
      tp_budget: this.meta.tp_budget,
      is_ranked: this.meta.is_ranked,
      has_password: Boolean(this.meta.password_hash),
      invite_code: this.meta.invite_code,
      host_name: this.meta.host_name,
      host_user_id: this.meta.host_user_id ?? "",
      is_public: this.meta.is_public,
      players_count: this.meta.members.length,
      status: this.meta.status,
      created_at: this.meta.created_at,
      expires_at: this.meta.status === "waiting" ? this.meta.phase_deadline_ms : null,
    };
    await lobby.fetch("https://do/upsert", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(summary),
    });
  }

  private async expireWaitingRoom(
    reason: "waiting_timeout" | "empty_timeout" | "disbanded",
  ): Promise<void> {
    if (!this.meta || this.meta.status !== "waiting") return;
    this.meta.status = "finished";
    this.meta.phase_kind = "finished";
    this.meta.phase_deadline_ms = null;
    this.meta.empty_deadline_ms = null;
    this.meta.last_reason = reason;
    this.saveMeta();
    await this.ctx.storage.deleteAlarm().catch(() => {});
    await this.notifyLobby();

    for (const ws of this.ctx.getWebSockets()) {
      this.sendToSocket(ws, { type: "room_closed", reason });
      try {
        ws.close(1000, reason);
      } catch {
        // socket already closed
      }
    }
  }

  private async scheduleNextAlarm(): Promise<void> {
    if (!this.meta || this.meta.status === "finished") {
      return;
    }
    const deadlines: number[] = [];
    if (this.meta.status === "waiting") {
      if (this.meta.phase_deadline_ms) {
        deadlines.push(this.meta.phase_deadline_ms);
      }
      if (this.meta.empty_deadline_ms) {
        deadlines.push(this.meta.empty_deadline_ms);
      }
    } else if (this.meta.status === "active") {
      if (this.meta.phase_deadline_ms) {
        deadlines.push(this.meta.phase_deadline_ms);
      }
      for (const m of this.meta.members) {
        if (m.disconnect_deadline_ms) {
          deadlines.push(m.disconnect_deadline_ms);
        }
      }
    }
    if (deadlines.length > 0) {
      const earliest = Math.min(...deadlines);
      await this.ctx.storage.setAlarm(Math.max(Date.now() + 50, earliest));
    } else {
      await this.ctx.storage.deleteAlarm().catch(() => {});
    }
  }

  private buildRoomStateFor(userId: string): RoomToClientMsg {
    const meta = this.meta!;
    const connectedIds = this.getConnectedUserIds();
    const myMember = meta.members.find((m) => m.user_id === userId) ?? null;
    const mySide = meta.status === "waiting" ? null : myMember ? myMember.side : null;

    const members: RoomMemberState[] = buildMaskedMemberStates(
      meta.members.map((m) => ({
        user_id: m.user_id,
        display_name: m.display_name,
        side: m.side,
        ready: m.ready,
        connected: connectedIds.has(m.user_id),
        fleet_valid: m.fleet_valid,
        fleet_tp: m.fleet_tp,
        submitted_this_phase:
          meta.phase_kind === "planning"
            ? !meta.pending_turn_sides[m.side]
            : meta.phase_kind === "interrupt"
              ? !meta.pending_interrupt_sides[m.side]
              : false,
      })),
      userId,
      meta.status,
    );

    let view: PlayerView | null = null;
    let syncMask = false;
    if (this.engine && (mySide === 0 || mySide === 1)) {
      view = JSON.parse(this.engine.view_for(mySide)) as PlayerView;
      if (meta.phase_kind === "interrupt" && !meta.pending_interrupt_sides[mySide]) {
        syncMask = true;
        view = maskViewForWaitingSide(view);
      }
    }

    const opp = myMember ? (meta.members.find((m) => m.user_id !== userId) ?? null) : null;

    return {
      type: "room_state",
      room_id: meta.room_id,
      title: meta.title,
      scenario_id: meta.scenario_id,
      map_id: meta.map_id ?? "random",
      time_schedule_id: meta.time_schedule_id ?? "default",
      turn_timer_id: resolveRoomTurnTimerId(meta.turn_timer_id, meta.is_ranked),
      tp_budget: meta.tp_budget,
      is_ranked: meta.is_ranked,
      invite_code: meta.invite_code,
      host_user_id: meta.host_user_id ?? "",
      status: meta.status,
      my_side: mySide,
      members,
      deadline_ms: meta.phase_deadline_ms,
      match_id: meta.match_id,
      view,
      sync_mask: syncMask,
      opponent_connected: opp ? connectedIds.has(opp.user_id) : false,
    };
  }

  private sendRoomStateToUser(userId: string): void {
    if (!this.meta) return;
    const msg = this.buildRoomStateFor(userId);
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as { userId?: string } | null;
      if (att?.userId !== userId) continue;
      this.sendToSocket(ws, msg);
    }
  }

  private broadcastRoomState(): void {
    if (!this.meta) return;
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as { userId?: string } | null;
      if (!att?.userId) continue;
      this.sendToSocket(ws, this.buildRoomStateFor(att.userId));
    }
  }

  private broadcastPulseFrame(turn: number, pulse: number, syncMaskSides: [boolean, boolean]): void {
    if (!this.meta || !this.engine) return;
    const views: [PlayerView, PlayerView] = [
      JSON.parse(this.engine.view_for(0)) as PlayerView,
      JSON.parse(this.engine.view_for(1)) as PlayerView,
    ];
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as { userId?: string; side?: number | null } | null;
      if (!att?.userId) continue;
      const member = this.meta.members.find((m) => m.user_id === att.userId);
      if (!member || (member.side !== 0 && member.side !== 1)) continue;
      const side = member.side;
      const isMasked = syncMaskSides[side];
      const jitterMs = isMasked ? 120 + Math.floor(Math.random() * 280) : 0;
      this.sendToSocket(ws, {
        type: "pulse_frame",
        turn,
        pulse,
        view: isMasked ? maskViewForWaitingSide(views[side]) : views[side],
        deadline_ms: this.meta.phase_deadline_ms,
        sync_mask: isMasked,
        jitter_ms: jitterMs,
      });
    }
  }

  private broadcastPlanningReady(turn: number): void {
    if (!this.meta || !this.engine) return;
    const views: [PlayerView, PlayerView] = [
      JSON.parse(this.engine.view_for(0)) as PlayerView,
      JSON.parse(this.engine.view_for(1)) as PlayerView,
    ];
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as { userId?: string; side?: number | null } | null;
      if (!att?.userId) continue;
      const member = this.meta.members.find((m) => m.user_id === att.userId);
      if (!member || (member.side !== 0 && member.side !== 1)) continue;
      const side = member.side;
      this.sendToSocket(ws, {
        type: "planning_ready",
        turn,
        view: views[side],
        deadline_ms: this.meta.phase_deadline_ms,
      });
    }
  }

  private async startMatchIfReady(preserveSides = false): Promise<void> {
    if (!this.meta || this.meta.status !== "waiting") return;
    if (this.meta.members.length < 2) return;
    const m0 = this.meta.members[0];
    const m1 = this.meta.members[1];
    if (!m0 || !m1) return;
    if (!m0.ready || !m1.ready || !m0.fleet || !m1.fleet || !m0.fleet_valid || !m1.fleet_valid) {
      return;
    }

    // CSPRNG 50/50 random side assignment at match start (never by room join order).
    const randBytes = new Uint32Array(2);
    crypto.getRandomValues(randBytes);
    if (!preserveSides) {
      const swap = (randBytes[0] & 1) === 1;
      m0.side = swap ? 1 : 0;
      m1.side = swap ? 0 : 1;
    }

    const blue = this.meta.members.find((m) => m.side === 0)!;
    const red = this.meta.members.find((m) => m.side === 1)!;

    // Update all connected WebSocket attachments with finalized sides.
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as { userId?: string; side?: number | null } | null;
      if (!att?.userId) continue;
      const member = this.meta.members.find((m) => m.user_id === att.userId);
      if (member) {
        ws.serializeAttachment({ userId: att.userId, side: member.side });
      }
    }

    if (this.meta.is_ranked && (!this.meta.map_id || this.meta.map_id === "random")) {
      this.meta.map_id = RANKED_RANDOM_MAPS[randBytes[1] % RANKED_RANDOM_MAPS.length];
    }

    ensureWasm();
    this.meta.seed = randomSeedString();
    this.meta.match_id = `m_${randomId(10)}`;
    this.engine = WasmBattleEngine.new_with_options(
      this.meta.scenario_id,
      JSON.stringify(blue.fleet),
      JSON.stringify(red.fleet),
      this.meta.tp_budget,
      this.meta.seed,
      this.meta.map_id ?? "random",
      this.meta.time_schedule_id ?? "default",
    );
    const { planningMs } = this.getPhaseTimeouts();
    this.meta.status = "active";
    this.meta.phase_kind = "planning";
    this.meta.phase_deadline_ms = planningMs !== null ? Date.now() + planningMs : null;
    this.meta.pending_turn_sides = [true, true];
    this.meta.pending_interrupt_sides = [false, false];
    this.meta.current_pulse = 0;
    const initInfo = JSON.parse(this.engine.phase_json()) as PhaseInfo;
    this.saveSnapshot(initInfo.turn);
    this.saveMeta();
    await this.notifyLobby();
    await this.scheduleNextAlarm();
    this.broadcastRoomState();
  }

  private async finishMatch(winner: number | null, reason: string): Promise<void> {
    if (!this.meta || this.meta.status === "finished") return;
    this.meta.status = "finished";
    this.meta.phase_kind = "finished";
    this.meta.phase_deadline_ms = null;
    this.meta.last_winner = winner;
    this.meta.last_reason = reason;
    for (const m of this.meta.members) {
      m.disconnect_deadline_ms = null;
    }
    await this.ctx.storage.deleteAlarm().catch(() => {});

    const blue = this.meta.members.find((m) => m.side === 0)!;
    const red = this.meta.members.find((m) => m.side === 1)!;
    const view0 = this.engine ? (JSON.parse(this.engine.view_for(0)) as PlayerView) : null;
    const god = this.engine
      ? (JSON.parse(this.engine.god_view()) as { vp?: [number, number] })
      : null;
    const blueVp = god?.vp?.[0] ?? view0?.vp ?? 0;
    const redVp = god?.vp?.[1] ?? view0?.enemy_vp ?? 0;
    const turns = view0?.turn ?? 1;

    let blueDelta = 0;
    let redDelta = 0;
    if (this.meta.is_ranked && blue.user_id !== red.user_id) {
      const now = Date.now();
      const userRows = await this.env.DB.prepare(
        `SELECT id, elo, is_guest FROM users WHERE id IN (?, ?)`,
      )
        .bind(blue.user_id, red.user_id)
        .all<{ id: string; elo: number; is_guest: number }>();
      const byId = new Map((userRows.results ?? []).map((r) => [r.id, r]));
      const blueRow = byId.get(blue.user_id);
      const redRow = byId.get(red.user_id);
      const blueIsGuest = blueRow ? Number(blueRow.is_guest) !== 0 : blue.is_guest;
      const redIsGuest = redRow ? Number(redRow.is_guest) !== 0 : red.is_guest;
      const blueElo = blueRow ? Number(blueRow.elo) : blue.elo;
      const redElo = redRow ? Number(redRow.elo) : red.elo;

      if (!blueIsGuest && !redIsGuest) {
        const recentRow = await this.env.DB.prepare(
          `SELECT COUNT(*) AS cnt FROM matches
           WHERE is_ranked = 1 AND finished_at > ?
             AND ((blue_user_id = ? AND red_user_id = ?) OR (blue_user_id = ? AND red_user_id = ?))`,
        )
          .bind(now - 3_600_000, blue.user_id, red.user_id, red.user_id, blue.user_id)
          .first<{ cnt: number }>();
        const recentPairMatches = Number(recentRow?.cnt ?? 0);
        const isShortForfeit = reason === "Forfeit" && turns <= 1;

        if (!isShortForfeit && recentPairMatches < 3) {
          const scoreBlue = winner === 0 ? 1 : winner === 1 ? 0 : 0.5;
          [blueDelta, redDelta] = calculateEloDelta(blueElo, redElo, scoreBlue, 32);
        }

        await this.env.DB.batch([
          this.env.DB.prepare(
            `UPDATE users SET elo = elo + ?, wins = wins + ?, losses = losses + ?, draws = draws + ?, updated_at = ? WHERE id = ?`,
          ).bind(
            blueDelta,
            winner === 0 ? 1 : 0,
            winner === 1 ? 1 : 0,
            winner === null ? 1 : 0,
            now,
            blue.user_id,
          ),
          this.env.DB.prepare(
            `UPDATE users SET elo = elo + ?, wins = wins + ?, losses = losses + ?, draws = draws + ?, updated_at = ? WHERE id = ?`,
          ).bind(
            redDelta,
            winner === 1 ? 1 : 0,
            winner === 0 ? 1 : 0,
            winner === null ? 1 : 0,
            now,
            red.user_id,
          ),
        ]);
      }
    }
    this.meta.last_elo_deltas = [blueDelta, redDelta];

    const matchId = this.meta.match_id ?? `m_${randomId(10)}`;
    this.meta.match_id = matchId;

    const cmdRows = this.sql
      .exec("SELECT seq, turn, pulse, kind, side, payload_json FROM command_log ORDER BY seq ASC")
      .toArray();
    const commands: ReplayCommandEntry[] = cmdRows.map((r) => ({
      seq: Number(r.seq),
      turn: Number(r.turn),
      pulse: Number(r.pulse),
      kind: String(r.kind) as ReplayCommandEntry["kind"],
      side: Number(r.side),
      payload: JSON.parse(String(r.payload_json)),
    }));

    const archive: ReplayArchive = {
      version: 1,
      match_id: matchId,
      scenario_id: this.meta.scenario_id,
      map_id: this.meta.map_id ?? "open_ocean",
      time_schedule_id: this.meta.time_schedule_id ?? "default",
      tp_budget: this.meta.tp_budget,
      seed: this.meta.seed,
      blue_name: blue.display_name,
      red_name: red.display_name,
      blue_fleet: blue.fleet ?? [],
      red_fleet: red.fleet ?? [],
      commands,
      result: {
        winner,
        reason,
        turns,
        blue_vp: blueVp,
        red_vp: redVp,
      },
      created_at: Date.now(),
    };

    let replayStorage = "d1";
    let replayKey = matchId;
    try {
      const saved = await saveReplay(this.env, matchId, archive);
      replayStorage = saved.storage;
      replayKey = saved.key;
    } catch (err) {
      console.error(err);
      // still record match row even if archive fails
    }

    try {
      await this.env.DB.prepare(
        `INSERT OR REPLACE INTO matches (
          id, room_id, scenario_id, tp_budget, is_ranked,
          blue_user_id, red_user_id, blue_name, red_name,
          winner_side, result_reason, turns, blue_vp, red_vp,
          blue_elo_delta, red_elo_delta, replay_storage, replay_key, finished_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          matchId,
          this.meta.room_id,
          this.meta.scenario_id,
          this.meta.tp_budget,
          this.meta.is_ranked ? 1 : 0,
          blue.user_id,
          red.user_id,
          blue.display_name,
          red.display_name,
          winner,
          reason,
          turns,
          blueVp,
          redVp,
          blueDelta,
          redDelta,
          replayStorage,
          replayKey,
          Date.now(),
        )
        .run();
    } catch (err) {
      console.error(err);
      // ignore D1 errors on shutdown
    }

    this.saveSnapshot(turns);
    this.saveMeta();
    await this.notifyLobby();

    if (this.engine) {
      const views: [PlayerView, PlayerView] = [
        JSON.parse(this.engine.view_for(0)) as PlayerView,
        JSON.parse(this.engine.view_for(1)) as PlayerView,
      ];
      for (const ws of this.ctx.getWebSockets()) {
        const att = ws.deserializeAttachment() as { userId?: string; side?: number | null } | null;
        if (!att?.userId) continue;
        const member = this.meta.members.find((m) => m.user_id === att.userId);
        if (!member || (member.side !== 0 && member.side !== 1)) continue;
        const side = member.side;
        this.sendToSocket(ws, {
          type: "match_finished",
          match_id: matchId,
          winner,
          reason,
          blue_vp: blueVp,
          red_vp: redVp,
          elo_delta: side === 0 ? blueDelta : redDelta,
          view: views[side],
        });
      }
    }
  }

  private async advanceEngine(resumedInterrupt?: { turn: number; pulse: number }): Promise<void> {
    if (!this.meta || !this.engine) return;

    let resolvedPulses = 0;
    if (resumedInterrupt) {
      const cur = JSON.parse(this.engine.phase_json()) as PhaseInfo;
      const stillSameInterrupt =
        typeof cur.phase === "object" &&
        "InterruptPause" in cur.phase &&
        cur.phase.InterruptPause.pulse === resumedInterrupt.pulse;
      if (!stillSameInterrupt) {
        this.meta.current_pulse = resumedInterrupt.pulse;
        this.broadcastPulseFrame(resumedInterrupt.turn, resumedInterrupt.pulse, [false, false]);
        resolvedPulses += 1;
      }
    }

    for (let safety = 0; safety < 24; safety++) {
      let info = JSON.parse(this.engine.phase_json()) as PhaseInfo;
      const prevPhase = info.phase;
      const prevTurn = info.turn;
      // Only call step() when engine is in Resolving or EndOfTurn; submit_interrupt_orders
      // may already have transitioned synchronously to a post-gunnery InterruptPause, EndOfTurn, or Finished.
      if (info.phase === "EndOfTurn" || (typeof info.phase === "object" && "Resolving" in info.phase)) {
        info = JSON.parse(this.engine.step()) as PhaseInfo;
      }

      if (typeof info.phase === "object" && "InterruptPause" in info.phase) {
        const pending = info.phase.InterruptPause.pending_sides;
        const { interruptMs } = this.getPhaseTimeouts();
        this.meta.phase_kind = "interrupt";
        this.meta.pending_interrupt_sides = [pending[0], pending[1]];
        this.meta.current_pulse = info.phase.InterruptPause.pulse;
        this.meta.phase_deadline_ms = computePhaseDeadlineWithPlayback(
          interruptMs,
          resolvedPulses,
          Date.now(),
        );
        this.saveSnapshot(info.turn);
        this.saveMeta();
        // Ch.02 anti-leak: mask the side that did NOT trigger an interrupt!
        const syncMaskSides: [boolean, boolean] = [!pending[0], !pending[1]];
        this.broadcastPulseFrame(info.turn, info.phase.InterruptPause.pulse, syncMaskSides);
        await this.scheduleNextAlarm();
        return;
      }

      if (typeof prevPhase === "object" && "Resolving" in prevPhase) {
        this.meta.current_pulse = prevPhase.Resolving.pulse;
        this.broadcastPulseFrame(prevTurn, prevPhase.Resolving.pulse, [false, false]);
        resolvedPulses += 1;
      }

      if (typeof info.phase === "object" && "Resolving" in info.phase) {
        continue;
      }

      if (info.phase === "EndOfTurn") {
        // Loop will call step() to advance EndOfTurn -> Planning or Finished.
        continue;
      }

      if (info.phase === "Planning") {
        const { planningMs } = this.getPhaseTimeouts();
        this.meta.phase_kind = "planning";
        this.meta.pending_turn_sides = [true, true];
        this.meta.pending_interrupt_sides = [false, false];
        this.meta.current_pulse = 0;
        this.meta.phase_deadline_ms = computePhaseDeadlineWithPlayback(
          planningMs,
          resolvedPulses,
          Date.now(),
        );
        this.saveSnapshot(info.turn);
        this.saveMeta();
        this.broadcastPlanningReady(info.turn);
        await this.scheduleNextAlarm();
        return;
      }

      if (typeof info.phase === "object" && "Finished" in info.phase) {
        await this.finishMatch(info.phase.Finished.winner, info.phase.Finished.reason);
        return;
      }
    }

    this.saveSnapshot(JSON.parse(this.engine.phase_json()).turn ?? 0);
    this.saveMeta();
    this.broadcastRoomState();
  }

  async alarm(): Promise<void> {
    if (!this.meta || this.meta.status === "finished") return;
    const now = Date.now();

    if (this.meta.status === "waiting") {
      if (isExpired(this.meta.empty_deadline_ms, now)) {
        await this.expireWaitingRoom("empty_timeout");
        return;
      }
      if (isExpired(this.meta.phase_deadline_ms, now)) {
        await this.expireWaitingRoom("waiting_timeout");
        return;
      }
      await this.scheduleNextAlarm();
      return;
    }

    if (this.meta.status !== "active") return;

    // Check disconnect forfeits first.
    for (const m of this.meta.members) {
      if (m.disconnect_deadline_ms && now >= m.disconnect_deadline_ms) {
        const winner = m.side === 0 ? 1 : 0;
        await this.finishMatch(winner, "DisconnectForfeit");
        return;
      }
    }

    if (this.meta.phase_deadline_ms && now >= this.meta.phase_deadline_ms && this.engine) {
      const info = JSON.parse(this.engine.phase_json()) as PhaseInfo;
      if (this.meta.phase_kind === "planning") {
        for (const side of [0, 1] as const) {
          if (this.meta.pending_turn_sides[side]) {
            const empty = emptyTurnOrders();
            this.engine.submit_orders(side, JSON.stringify(empty));
            this.logCommand(info.turn, 0, "timeout_auto", side, empty);
            this.meta.pending_turn_sides[side] = false;
          }
        }
        await this.advanceEngine();
        return;
      }

      if (this.meta.phase_kind === "interrupt") {
        for (const side of [0, 1] as const) {
          if (this.meta.pending_interrupt_sides[side]) {
            const empty: EmergencyOrder[] = [];
            this.engine.submit_interrupt_orders(side, JSON.stringify(empty));
            this.logCommand(info.turn, this.meta.current_pulse, "timeout_auto", side, empty);
            this.meta.pending_interrupt_sides[side] = false;
          }
        }
        await this.advanceEngine({ turn: info.turn, pulse: this.meta.current_pulse });
        return;
      }
    }

    await this.scheduleNextAlarm();
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/init" && request.method === "POST") {
      if (this.meta) {
        return Response.json({ ok: true, room_id: this.meta.room_id, existing: true });
      }
      const body = (await request.json()) as {
        room_id: string;
        title?: string;
        scenario_id?: string;
        map_id?: string;
        time_schedule_id?: string;
        turn_timer_id?: string;
        tp_budget?: number;
        is_ranked?: boolean;
        invite_code?: string;
        password?: string;
        host_name?: string;
        host_user_id?: string;
        is_public?: boolean;
        preassigned?: Array<{
          user_id: string;
          display_name: string;
          is_guest: boolean;
          elo: number;
          side: 0 | 1;
          fleet: ShipBlueprintConfig[];
        }>;
      };

      const passwordHash = body.password
        ? await hashRoomPassword(body.room_id, body.password)
        : null;
      const members: MemberMeta[] = [];
      if (Array.isArray(body.preassigned)) {
        for (const p of body.preassigned) {
          let val: { ok: boolean; total_tp?: number; message?: string };
          try {
            val = validateFleet(p.fleet, body.tp_budget ?? 1000);
          } catch (err) {
            val = { ok: false, message: formatErrorMessage(err, "invalid_fleet") };
          }
          members.push({
            user_id: p.user_id,
            display_name: p.display_name,
            is_guest: p.is_guest,
            elo: p.elo,
            side: p.side,
            ready: true,
            fleet: p.fleet,
            fleet_valid: val.ok,
            fleet_tp: val.total_tp ?? 0,
            disconnect_deadline_ms: null,
          });
        }
      }

      const now = Date.now();
      this.meta = {
        room_id: body.room_id,
        title: (body.title ?? "Sea of Mists Room").slice(0, 40),
        scenario_id: body.scenario_id ?? "meeting",
        map_id: body.map_id ?? "random",
        time_schedule_id: body.time_schedule_id ?? "default",
        turn_timer_id: resolveRoomTurnTimerId(body.turn_timer_id, Boolean(body.is_ranked)),
        tp_budget: body.tp_budget ?? 1000,
        is_ranked: Boolean(body.is_ranked),
        is_public: body.is_public !== false && !body.preassigned,
        invite_code: (body.invite_code ?? randomCode(6)).toUpperCase(),
        password_hash: passwordHash,
        host_name: body.host_name ?? "Admiral",
        host_user_id: body.host_user_id ?? "",
        status: "waiting",
        seed: randomSeedString(),
        match_id: null,
        created_at: now,
        phase_kind: "waiting",
        phase_deadline_ms: now + WAITING_ROOM_TIMEOUT_MS,
        empty_deadline_ms: now + EMPTY_WAITING_ROOM_GRACE_MS,
        pending_turn_sides: [false, false],
        pending_interrupt_sides: [false, false],
        current_pulse: 0,
        last_winner: null,
        last_reason: "",
        last_elo_deltas: [0, 0],
        members,
      };
      this.saveMeta();
      await this.startMatchIfReady(Array.isArray(body.preassigned) && body.preassigned.length >= 2);
      if (this.meta.status === "waiting") {
        await this.scheduleNextAlarm();
      }
      await this.notifyLobby();
      return Response.json({
        ok: true,
        room_id: this.meta.room_id,
        invite_code: this.meta.invite_code,
      });
    }

    if (url.pathname === "/info" && request.method === "GET") {
      if (!this.meta) return Response.json({ error: "room_not_found" }, { status: 404 });
      if (this.meta.status === "waiting" && isExpired(this.meta.phase_deadline_ms, Date.now())) {
        await this.expireWaitingRoom("waiting_timeout");
      }
      const viewerUserId = url.searchParams.get("user_id") ?? "";
      const redactInvite =
        (Boolean(this.meta.password_hash) || !this.meta.is_public) &&
        (!viewerUserId || viewerUserId !== (this.meta.host_user_id ?? ""));
      return Response.json({
        room_id: this.meta.room_id,
        title: this.meta.title,
        scenario_id: this.meta.scenario_id,
        turn_timer_id: resolveRoomTurnTimerId(this.meta.turn_timer_id, this.meta.is_ranked),
        tp_budget: this.meta.tp_budget,
        is_ranked: this.meta.is_ranked,
        has_password: Boolean(this.meta.password_hash),
        invite_code: redactInvite ? "" : this.meta.invite_code,
        host_user_id: this.meta.host_user_id ?? "",
        status: this.meta.status,
        players_count: this.meta.members.length,
        expires_at: this.meta.status === "waiting" ? this.meta.phase_deadline_ms : null,
      });
    }

    if (url.pathname === "/join" && request.method === "POST") {
      if (!this.meta) return Response.json({ error: "room_not_found" }, { status: 404 });
      const now = Date.now();
      if (this.meta.status === "waiting" && isExpired(this.meta.phase_deadline_ms, now)) {
        await this.expireWaitingRoom("waiting_timeout");
        return Response.json({ error: "room_expired" }, { status: 410 });
      }
      if (this.meta.status === "finished" && !this.engine) {
        return Response.json({ error: "room_expired" }, { status: 410 });
      }

      const body = (await request.json().catch(() => ({}))) as {
        user_id?: string;
        display_name?: string;
        is_guest?: boolean;
        elo?: number;
        password?: string;
        client_ip?: string;
      };
      const userId = typeof body.user_id === "string" ? body.user_id : "";
      if (!userId) {
        return Response.json({ error: "unauthorized" }, { status: 401 });
      }
      const displayName =
        typeof body.display_name === "string" && body.display_name
          ? body.display_name
          : "Commander";
      const isGuest = Boolean(body.is_guest);
      const elo = Number(body.elo ?? 1200) || 1200;
      const password = typeof body.password === "string" ? body.password : "";
      const clientIp =
        typeof body.client_ip === "string" && body.client_ip ? body.client_ip : "local";

      const existingMember = this.meta.members.find((m) => m.user_id === userId);
      if (existingMember) {
        existingMember.display_name = displayName;
        existingMember.disconnect_deadline_ms = null;
        this.saveMeta();
        return Response.json({ ok: true });
      }

      if (this.meta.status !== "waiting" || this.meta.members.length >= 2) {
        return Response.json({ error: "room_full_or_active" }, { status: 403 });
      }
      if (this.meta.is_ranked && isGuest) {
        return Response.json({ error: "passkey_required_for_ranked" }, { status: 403 });
      }
      if (this.meta.password_hash) {
        const userKey = `u:${userId}`;
        const ipKey = `ip:${clientIp}`;
        const roomKey = "room";
        if (
          this.isPasswordRateLimited(userKey, 5, now) ||
          this.isPasswordRateLimited(ipKey, 5, now) ||
          this.isPasswordRateLimited(roomKey, 20, now)
        ) {
          return Response.json({ error: "too_many_password_attempts" }, { status: 429 });
        }
        const ok = await verifyRoomPassword(
          this.meta.room_id,
          password,
          this.meta.password_hash,
        );
        if (!ok) {
          this.recordPasswordFailure(userKey, 300_000, now);
          this.recordPasswordFailure(ipKey, 300_000, now);
          this.recordPasswordFailure(roomKey, 300_000, now);
          return Response.json({ error: "wrong_room_password" }, { status: 403 });
        }
      }

      const side: 0 | 1 = this.meta.members.some((m) => m.side === 0) ? 1 : 0;
      const member: MemberMeta = {
        user_id: userId,
        display_name: displayName,
        is_guest: isGuest,
        elo,
        side,
        ready: false,
        fleet: null,
        fleet_valid: false,
        fleet_tp: 0,
        disconnect_deadline_ms: null,
      };
      this.meta.members.push(member);
      const secondPlayerJoined = this.meta.members.length === 2;
      if (this.meta.status === "waiting") {
        this.meta.empty_deadline_ms = null;
        if (secondPlayerJoined) {
          this.meta.phase_deadline_ms = computeWaitingDeadlineExtension(
            this.meta.phase_deadline_ms,
            now,
            WAITING_JOIN_MIN_REMAINING_MS,
          );
        }
      }

      this.saveMeta();
      await this.scheduleNextAlarm();
      await this.notifyLobby();
      this.broadcastRoomState();
      return Response.json({ ok: true });
    }

    if (url.pathname === "/disband" && request.method === "POST") {
      if (!this.meta) return Response.json({ error: "room_not_found" }, { status: 404 });
      const { user_id } = (await request.json().catch(() => ({}))) as { user_id?: string };
      const hostId = this.meta.host_user_id || this.meta.members[0]?.user_id || "";
      if (!user_id || !hostId || user_id !== hostId) {
        return Response.json({ error: "forbidden" }, { status: 403 });
      }
      if (this.meta.status === "finished") {
        await this.notifyLobby();
        return Response.json({ ok: true });
      }
      if (this.meta.status !== "waiting") {
        return Response.json({ error: "match_already_started" }, { status: 409 });
      }
      await this.expireWaitingRoom("disbanded");
      return Response.json({ ok: true });
    }

    if (request.headers.get("Upgrade") === "websocket") {
      if (!this.meta) {
        return new Response("Room not found", { status: 404 });
      }
      const now = Date.now();
      if (this.meta.status === "waiting" && isExpired(this.meta.phase_deadline_ms, now)) {
        await this.expireWaitingRoom("waiting_timeout");
        return new Response("Room expired", { status: 410 });
      }
      if (this.meta.status === "finished" && !this.engine) {
        return new Response("Room expired", { status: 410 });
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

      let member = this.meta.members.find((m) => m.user_id === userId);
      let secondPlayerJoined = false;
      if (!member) {
        if (this.meta.status !== "waiting" || this.meta.members.length >= 2) {
          return new Response("Room is full or already active", { status: 403 });
        }
        if (this.meta.is_ranked && isGuest) {
          return new Response("Passkey required for ranked room", { status: 403 });
        }
        if (this.meta.password_hash) {
          return new Response("Password join required", { status: 403 });
        }
        const side: 0 | 1 = this.meta.members.some((m) => m.side === 0) ? 1 : 0;
        member = {
          user_id: userId,
          display_name: displayName,
          is_guest: isGuest,
          elo,
          side,
          ready: false,
          fleet: null,
          fleet_valid: false,
          fleet_tp: 0,
          disconnect_deadline_ms: null,
        };
        this.meta.members.push(member);
        secondPlayerJoined = this.meta.members.length === 2;
      }

      member.display_name = displayName;
      member.disconnect_deadline_ms = null;

      if (this.meta.status === "waiting") {
        this.meta.empty_deadline_ms = null;
        if (secondPlayerJoined) {
          this.meta.phase_deadline_ms = computeWaitingDeadlineExtension(
            this.meta.phase_deadline_ms,
            now,
            WAITING_JOIN_MIN_REMAINING_MS,
          );
        }
      }

      this.saveMeta();
      await this.scheduleNextAlarm();
      await this.notifyLobby();

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      server.serializeAttachment({
        userId,
        side: this.meta.status === "waiting" ? null : member.side,
      });
      this.ctx.acceptWebSocket(server);
      this.broadcastRoomState();
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response("Not found", { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (!this.meta) return;
    if (typeof message !== "string") {
      this.sendToSocket(ws, { type: "error", message: "invalid_json" });
      return;
    }
    if (message.length > MAX_WS_MESSAGE_BYTES) {
      this.sendToSocket(ws, { type: "error", message: "payload_too_large" });
      return;
    }
    const att = ws.deserializeAttachment() as { userId?: string; side?: number | null } | null;
    if (!att?.userId) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch {
      this.sendToSocket(ws, { type: "error", message: "invalid_json" });
      return;
    }
    if (!isRecordObject(parsed) || typeof parsed.type !== "string") {
      this.sendToSocket(ws, { type: "error", message: "invalid_json" });
      return;
    }
    const msg = parsed as unknown as ClientToRoomMsg;

    if (msg.type === "ping") {
      this.sendToSocket(ws, { type: "pong" });
      return;
    }

    if (msg.type === "disband_room") {
      const hostId = this.meta.host_user_id || this.meta.members[0]?.user_id || "";
      if (!hostId || att.userId !== hostId) {
        this.sendToSocket(ws, { type: "error", message: "forbidden" });
        return;
      }
      if (this.meta.status !== "waiting") {
        this.sendToSocket(ws, { type: "error", message: "match_already_started" });
        return;
      }
      await this.expireWaitingRoom("disbanded");
      return;
    }

    const member = this.meta.members.find((m) => m.user_id === att.userId);
    if (!member) {
      this.sendToSocket(ws, { type: "error", message: "spectator_read_only" });
      return;
    }

    if (msg.type === "select_fleet") {
      if (this.meta.status !== "waiting") {
        this.sendToSocket(ws, { type: "error", message: "match_already_started" });
        return;
      }
      let res: { ok: boolean; total_tp?: number; message?: string };
      try {
        res = validateFleet(msg.fleet, this.meta.tp_budget);
      } catch (err) {
        res = { ok: false, message: formatErrorMessage(err, "invalid_fleet") };
      }
      if (!res.ok) {
        member.fleet_valid = false;
        member.ready = false;
        this.saveMeta();
        this.sendToSocket(ws, { type: "error", message: res.message ?? "invalid_fleet" });
        this.broadcastRoomState();
        return;
      }
      member.fleet = msg.fleet;
      member.fleet_valid = true;
      member.fleet_tp = res.total_tp ?? 0;
      this.saveMeta();
      this.broadcastRoomState();
      return;
    }

    if (msg.type === "set_ready") {
      if (this.meta.status !== "waiting") return;
      if (msg.ready && !member.fleet_valid) {
        this.sendToSocket(ws, { type: "error", message: "select_valid_fleet_first" });
        return;
      }
      member.ready = Boolean(msg.ready);
      this.saveMeta();
      await this.startMatchIfReady();
      if (this.meta.status === "waiting") {
        this.broadcastRoomState();
      }
      return;
    }

    if (msg.type === "forfeit") {
      if (this.meta.status === "active") {
        const winner = member.side === 0 ? 1 : 0;
        await this.finishMatch(winner, "Forfeit");
      }
      return;
    }

    if (msg.type === "submit_orders") {
      if (this.meta.status !== "active" || this.meta.phase_kind !== "planning" || !this.engine) {
        this.sendToSocket(ws, { type: "error", message: "not_in_planning_phase" });
        return;
      }
      if (!this.meta.pending_turn_sides[member.side]) {
        return;
      }
      try {
        const info = JSON.parse(this.engine.phase_json()) as PhaseInfo;
        this.engine.submit_orders(member.side, JSON.stringify(msg.orders));
        this.logCommand(info.turn, 0, "turn_orders", member.side, msg.orders);
        this.meta.pending_turn_sides[member.side] = false;
        this.saveMeta();
        if (!this.meta.pending_turn_sides[0] && !this.meta.pending_turn_sides[1]) {
          const postInfo = JSON.parse(this.engine.phase_json()) as PhaseInfo;
          if (postInfo.phase === "Planning") {
            const emptyOrders = JSON.stringify({ ship_orders: [], coordinated_actions: [] });
            for (const s of [0, 1] as const) {
              if (s !== member.side) {
                this.engine.submit_orders(s, emptyOrders);
                const after = JSON.parse(this.engine.phase_json()) as PhaseInfo;
                if (after.phase !== "Planning") break;
              }
            }
          }
          await this.advanceEngine();
        } else {
          this.saveSnapshot(info.turn);
          this.sendRoomStateToUser(att.userId);
        }
      } catch (err) {
        this.sendToSocket(ws, {
          type: "error",
          message: formatErrorMessage(err, "order_rejected"),
        });
      }
      return;
    }

    if (msg.type === "submit_interrupt") {
      if (this.meta.status !== "active" || this.meta.phase_kind !== "interrupt" || !this.engine) {
        this.sendToSocket(ws, { type: "error", message: "not_in_interrupt_phase" });
        return;
      }
      if (!this.meta.pending_interrupt_sides[member.side]) {
        return;
      }
      try {
        const info = JSON.parse(this.engine.phase_json()) as PhaseInfo;
        this.engine.submit_interrupt_orders(member.side, JSON.stringify(msg.orders));
        this.logCommand(
          info.turn,
          this.meta.current_pulse,
          "interrupt_orders",
          member.side,
          msg.orders,
        );
        this.meta.pending_interrupt_sides[member.side] = false;
        this.saveMeta();
        if (!this.meta.pending_interrupt_sides[0] && !this.meta.pending_interrupt_sides[1]) {
          await this.advanceEngine({ turn: info.turn, pulse: this.meta.current_pulse });
        } else {
          this.saveSnapshot(info.turn);
          this.sendRoomStateToUser(att.userId);
        }
      } catch (err) {
        this.sendToSocket(ws, {
          type: "error",
          message: formatErrorMessage(err, "interrupt_rejected"),
        });
      }
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    if (!this.meta) return;
    const remainingSockets = this.ctx.getWebSockets().filter((s) => s !== ws);
    if (this.meta.status === "waiting" && remainingSockets.length === 0) {
      this.meta.empty_deadline_ms = Date.now() + EMPTY_WAITING_ROOM_GRACE_MS;
      this.saveMeta();
      await this.scheduleNextAlarm();
      return;
    }
    const att = ws.deserializeAttachment() as { userId?: string } | null;
    if (!att?.userId) return;
    const member = this.meta.members.find((m) => m.user_id === att.userId);
    if (member && this.meta.status === "active") {
      const stillConnected = remainingSockets.some((s) => {
        const a = s.deserializeAttachment() as { userId?: string } | null;
        return a?.userId === att.userId;
      });
      if (!stillConnected) {
        member.disconnect_deadline_ms = Date.now() + DISCONNECT_GRACE_MS;
        this.saveMeta();
        await this.scheduleNextAlarm();
      }
    }
    this.broadcastRoomState();
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close();
    } catch {
      // ignore
    }
  }
}
