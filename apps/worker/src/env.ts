export interface Env {
  DB: D1Database;
  REPLAY_BUCKET?: R2Bucket;
  LOBBY: DurableObjectNamespace;
  MATCHMAKER: DurableObjectNamespace;
  BATTLE_ROOM: DurableObjectNamespace;
  RP_ID: string;
  ORIGIN: string;
  RP_NAME: string;
  COOKIE_DOMAIN: string;
  COOKIE_SECURE: string;
  REPLAY_STORE: "r2" | "d1";
  ALLOWED_ORIGINS?: string;
  ALLOW_SAME_ORIGIN?: string;
}

export interface SessionUser {
  id: string;
  display_name: string;
  is_guest: boolean;
  elo: number;
  wins: number;
  losses: number;
  draws: number;
}
