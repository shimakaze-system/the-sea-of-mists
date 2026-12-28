import { describe, expect, it } from "vitest";
import type { PlayerView } from "@som/protocol";

function maskViewForWaitingSide(view: PlayerView): PlayerView {
  return {
    ...view,
    interrupt_pending_for_me: false,
    my_interrupt_triggers: [],
  };
}

describe("Ch.02 anti-leak view masking", () => {
  it("strips interrupt triggers and pending flag for the waiting side", () => {
    const raw = {
      side: 0,
      turn: 3,
      turn_limit: 12,
      map_width: 30,
      map_height: 20,
      phase_label: "InterruptPause",
      cp: 4,
      vp: 10,
      enemy_vp: 5,
      weather: "LightMist",
      wind_dir: 0,
      objective_hex: { q: 15, r: 10 },
      objective_hexes: [{ q: 15, r: 10 }],
      forecast: [],
      forecast_trend: null,
      friendly_ships: [],
      friendly_flights: [],
      spotted_enemies: [],
      contact_cues: [],
      spotted_enemy_torpedoes: [],
      smoke_cells: [],
      interrupt_pending_for_me: true,
      my_interrupt_triggers: [{ TorpedoWakeSpotted: { spread_id: 9 } }],
      events: [],
      finished: null,
    } satisfies PlayerView;

    const masked = maskViewForWaitingSide(raw);
    expect(masked.interrupt_pending_for_me).toBe(false);
    expect(masked.my_interrupt_triggers).toEqual([]);
  });
});
