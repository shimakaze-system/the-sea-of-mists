import type {
  BlueprintRecord,
  CampaignActionRequest,
  CampaignCompleteStageRequest,
  CampaignCompleteStageResponse,
  CampaignSaveState,
  MatchSummary,
  ReplayArchive,
  RoomSummary,
  ShipBlueprintConfig,
  UserProfile,
} from "@som/protocol";

const isSameOrigin = import.meta.env.VITE_SAME_ORIGIN === "true";

export const API_BASE = isSameOrigin
  ? ""
  : (import.meta.env.VITE_API_BASE as string | undefined) || "https://mists-api.fubuki.me";

export const WS_BASE = isSameOrigin
  ? typeof window !== "undefined"
    ? `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}`
    : ""
  : (import.meta.env.VITE_WS_BASE as string | undefined) || "wss://mists-api.fubuki.me";

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "X-Requested-With": "som-web",
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    const errObj = (data ?? {}) as { error?: string; detail?: string };
    throw new Error(errObj.detail || errObj.error || `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  health: () => req<{ ok: boolean; db: boolean; replay_store: string }>("/api/health"),

  // Auth
  me: () => req<{ user: UserProfile | null }>("/api/auth/me"),
  loginGuest: (displayName?: string) =>
    req<{ user: UserProfile }>("/api/auth/guest", {
      method: "POST",
      body: JSON.stringify(displayName ? { display_name: displayName } : {}),
    }),
  logout: () => req<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
  updateProfile: (displayName: string) =>
    req<{ user: UserProfile }>("/api/auth/profile", {
      method: "PATCH",
      body: JSON.stringify({ display_name: displayName }),
    }),
  passkeyRegisterOptions: (displayName?: string) =>
    req<{ challenge_id: string; options: Record<string, unknown> }>(
      "/api/auth/passkey/register/options",
      {
        method: "POST",
        body: JSON.stringify(displayName ? { display_name: displayName } : {}),
      },
    ),
  passkeyRegisterVerify: (payload: {
    challenge_id: string;
    response: unknown;
    display_name?: string;
    device_name?: string;
    import_blueprints?: Array<{ name: string; tp_budget: number; ships: ShipBlueprintConfig[] }>;
  }) =>
    req<{ user: UserProfile }>("/api/auth/passkey/register/verify", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  passkeyLoginOptions: () =>
    req<{ challenge_id: string; options: Record<string, unknown> }>(
      "/api/auth/passkey/login/options",
      { method: "POST" },
    ),
  passkeyLoginVerify: (challenge_id: string, response: unknown) =>
    req<{ user: UserProfile }>("/api/auth/passkey/login/verify", {
      method: "POST",
      body: JSON.stringify({ challenge_id, response }),
    }),
  deletePasskey: (id: string) =>
    req<{ user: UserProfile }>(`/api/auth/passkey/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  // Rooms
  listRooms: () => req<{ rooms: RoomSummary[]; online: number }>("/api/rooms"),
  lookupInvite: (code: string) =>
    req<{ room_id: string }>(`/api/rooms/invite/${encodeURIComponent(code)}`),
  createRoom: (payload: {
    title: string;
    scenario_id: string;
    tp_budget: number;
    is_ranked: boolean;
    password?: string;
    is_public: boolean;
    map_id?: string;
    time_schedule_id?: string;
    turn_timer_id?: import("@som/protocol").TurnTimerId;
  }) =>
    req<{ room_id: string; invite_code: string }>("/api/rooms", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  disbandRoom: (roomId: string) =>
    req<{ ok: boolean }>(`/api/rooms/${encodeURIComponent(roomId)}`, {
      method: "DELETE",
    }),
  joinRoom: (roomId: string, password?: string) =>
    req<{ ok: boolean }>(`/api/rooms/${encodeURIComponent(roomId)}/join`, {
      method: "POST",
      body: JSON.stringify(password ? { password } : {}),
    }),

  // Blueprints
  listBlueprints: (scope: "public" | "mine" = "public") =>
    req<{ blueprints: BlueprintRecord[] }>(`/api/blueprints?scope=${scope}`),
  getBlueprintByShareCode: (code: string) =>
    req<{ blueprint: BlueprintRecord }>(`/api/blueprints/share/${encodeURIComponent(code)}`),
  createBlueprint: (payload: {
    name: string;
    tp_budget: number;
    config_json: ShipBlueprintConfig[];
    is_public: boolean;
  }) =>
    req<{ blueprint: BlueprintRecord }>("/api/blueprints", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deleteBlueprint: (id: string) =>
    req<{ ok: boolean }>(`/api/blueprints/${encodeURIComponent(id)}`, { method: "DELETE" }),

  // Leaderboard / Matches / Replays
  leaderboard: () =>
    req<{
      players: Array<{
        id: string;
        display_name: string;
        elo: number;
        wins: number;
        losses: number;
        draws: number;
      }>;
    }>("/api/leaderboard"),
  matches: (scope: "recent" | "mine" = "recent") =>
    req<{ matches: MatchSummary[] }>(`/api/matches?scope=${scope}`),
  replay: (matchId: string) =>
    req<{ replay: ReplayArchive }>(`/api/replays/${encodeURIComponent(matchId)}`),

  // Campaign
  getCampaignSave: (campaignId: string) =>
    req<{ save: CampaignSaveState }>(`/api/campaign/${encodeURIComponent(campaignId)}`),
  applyCampaignAction: (campaignId: string, action: CampaignActionRequest) =>
    req<{ save: CampaignSaveState }>(`/api/campaign/${encodeURIComponent(campaignId)}/action`, {
      method: "POST",
      body: JSON.stringify(action),
    }),
  completeCampaignStage: (campaignId: string, payload: CampaignCompleteStageRequest) =>
    req<CampaignCompleteStageResponse>(
      `/api/campaign/${encodeURIComponent(campaignId)}/complete-stage`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),
};

export function lobbyWsUrl(): string {
  return `${WS_BASE}/ws/lobby`;
}

export function matchmakeWsUrl(): string {
  return `${WS_BASE}/ws/matchmake`;
}

export function roomWsUrl(roomId: string): string {
  return `${WS_BASE}/ws/room/${encodeURIComponent(roomId)}`;
}
