import { describe, expect, it } from "vitest";
import { DICTS } from "../i18n";
import {
  evaluateTutorialProgress,
  TUTORIAL_BLUE_FLEET,
  TUTORIAL_RED_FLEET,
  TUTORIAL_SCENARIO_ID,
  TUTORIAL_STEPS,
  TUTORIAL_TP_BUDGET,
} from "./tutorial";

describe("tutorial level configuration and progress evaluator", () => {
  it("defines balanced tutorial fleets covering BB, CA, DD, and CV mechanics", () => {
    expect(TUTORIAL_SCENARIO_ID).toBe("tutorial");
    expect(TUTORIAL_TP_BUDGET).toBe(1200);
    expect(TUTORIAL_BLUE_FLEET.map((s) => s.hull_id)).toEqual([
      "bb_queen_elizabeth",
      "ca_myoko",
      "dd_fubuki",
      "cv_hosho",
    ]);
    const maxSlotsByHull: Record<string, number> = {
      bb_queen_elizabeth: 4,
      ca_myoko: 3,
      dd_fubuki: 2,
      cv_hosho: 4,
      bc_kongo: 4,
      cl_omaha: 3,
      dd_v_and_w: 2,
    };
    for (const s of [...TUTORIAL_BLUE_FLEET, ...TUTORIAL_RED_FLEET]) {
      expect(s.schema_version).toBe(2);
      expect(s.equipment_ids.length).toBeLessThanOrEqual(maxSlotsByHull[s.hull_id] ?? 0);
    }
    expect(TUTORIAL_RED_FLEET.length).toBeGreaterThanOrEqual(3);
  });

  it("provides all 10 tutorial step entries across all 4 locales", () => {
    expect(TUTORIAL_STEPS).toHaveLength(10);
    for (const [, dict] of Object.entries(DICTS)) {
      expect(dict.scenarios.tutorial).toBeTruthy();
      for (const step of TUTORIAL_STEPS) {
        const copy = dict.tutorialSteps[step.id];
        expect(copy.title.trim().length).toBeGreaterThan(0);
        expect(copy.body.trim().length).toBeGreaterThan(0);
        expect(copy.task.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it("evaluates completion flags including multi-mount single-shot torpedoes", () => {
    const empty = evaluateTutorialProgress({
      shipOrders: {},
      coordActions: [],
      turn: 1,
      touchedMove: false,
      touchedGunnery: false,
      touchedSecondary: false,
      touchedTorpedoMulti: false,
      touchedSmoke: false,
      touchedAviation: false,
      touchedDc: false,
      touchedCoord: false,
      submittedTurn: false,
      hadInterrupt: false,
      inspectedTorpedo: false,
      firedStarShell: false,
    });
    expect(Object.values(empty).every((v) => v === false)).toBe(true);

    const progressed = evaluateTutorialProgress({
      shipOrders: {
        3: {
          ship_id: 3,
          telegraph: "Full",
          primary_target: 10,
          secondary_stance: "PriorityTarget",
          emit_smoke: true,
          dc_priority: "Fire",
          launch_torpedoes: [
            { dir: 3, mode: "Narrow", speed_setting: "Standard", salvo_mode: "SingleMount", mount_id: 0, pulse: 1 },
            { dir: 3, mode: "Wide", speed_setting: "HighSpeed", salvo_mode: "SingleMount", mount_id: 1, pulse: 3 },
          ],
        },
        4: {
          ship_id: 4,
          launch_air: { SectorRecon: { center: { q: 10, r: 5 } } },
        },
      },
      coordActions: [{ EmergencyDcPush: { ship_id: 3 } }],
      turn: 5,
      touchedMove: false,
      touchedGunnery: false,
      touchedSecondary: false,
      touchedTorpedoMulti: false,
      touchedSmoke: false,
      touchedAviation: false,
      touchedDc: false,
      touchedCoord: false,
      submittedTurn: false,
      hadInterrupt: false,
      inspectedTorpedo: false,
      firedStarShell: false,
    });
    expect(Object.values(progressed).every((v) => v === true)).toBe(true);
  });
});
