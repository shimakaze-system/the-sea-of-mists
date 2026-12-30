import { describe, expect, it } from "vitest";
import type { PlayerView } from "@som/protocol";
import { buildMaskedMemberStates, maskViewForWaitingSide } from "./antiLeak";

describe("Ch.02 anti-leak view and room-state masking", () => {
  it("strips interrupt triggers, pending flag, and InterruptPause label for the waiting side", () => {
    const raw = {
      side: 0,
      turn: 3,
      turn_limit: 12,
      map_width: 30,
      map_height: 20,
      phase_label: "InterruptPause:P3",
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
    expect(masked.phase_label).toBe("Resolving:P3");
  });

  it("masks opponent submitted_this_phase and fleet_tp until match finishes", () => {
    const members = [
      {
        user_id: "alice",
        display_name: "Alice",
        side: 0 as const,
        ready: true,
        connected: true,
        fleet_valid: true,
        fleet_tp: 985,
        submitted_this_phase: true,
      },
      {
        user_id: "bob",
        display_name: "Bob",
        side: 1 as const,
        ready: true,
        connected: true,
        fleet_valid: true,
        fleet_tp: 960,
        submitted_this_phase: true,
      },
    ];

    const activeForAlice = buildMaskedMemberStates(members, "alice", "active");
    expect(activeForAlice[0].fleet_tp).toBe(985);
    expect(activeForAlice[0].submitted_this_phase).toBe(true);
    expect(activeForAlice[0].side).toBe(0);
    expect(activeForAlice[1].fleet_tp).toBe(0);
    expect(activeForAlice[1].submitted_this_phase).toBe(false);
    expect(activeForAlice[1].fleet_valid).toBe(true);
    expect(activeForAlice[1].side).toBe(1);

    const waitingForBob = buildMaskedMemberStates(members, "bob", "waiting");
    expect(waitingForBob[0].fleet_tp).toBe(0);
    expect(waitingForBob[0].side).toBeNull();
    expect(waitingForBob[1].fleet_tp).toBe(960);
    expect(waitingForBob[1].side).toBeNull();

    const finishedForAlice = buildMaskedMemberStates(members, "alice", "finished");
    expect(finishedForAlice[1].fleet_tp).toBe(960);
    expect(finishedForAlice[1].submitted_this_phase).toBe(false);
    expect(finishedForAlice[1].side).toBe(1);
  });
});
