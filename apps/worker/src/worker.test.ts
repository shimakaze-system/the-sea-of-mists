import { TURN_TIMER_PRESETS } from "@som/protocol";
import { describe, expect, it } from "vitest";
import {
  MAX_WS_MESSAGE_BYTES,
  base64ToBytes,
  bytesToBase64,
  calculateEloDelta,
  formatErrorMessage,
  isRecordObject,
  isValidMapId,
  isValidPvpScenario,
  isValidTimeScheduleId,
  isValidTpBudget,
  isValidTurnTimerId,
  randomCode,
  resolveRoomTurnTimerId,
  sha256Hex,
} from "./util";

describe("worker utilities", () => {
  it("calculates symmetric K=32 Elo deltas", () => {
    const [aWin, bLose] = calculateEloDelta(1200, 1200, 1, 32);
    expect(aWin).toBe(16);
    expect(bLose).toBe(-16);

    const [aDraw, bDraw] = calculateEloDelta(1200, 1200, 0.5, 32);
    expect(aDraw).toBe(0);
    expect(bDraw).toBe(0);

    const [underdogWin, favLose] = calculateEloDelta(1000, 1400, 1, 32);
    expect(underdogWin).toBeGreaterThan(25);
    expect(underdogWin + favLose).toBe(0);
  });

  it("round-trips base64 byte arrays", () => {
    const src = new Uint8Array([0, 1, 42, 127, 128, 255]);
    const b64 = bytesToBase64(src);
    const dst = base64ToBytes(b64);
    expect(Array.from(dst)).toEqual(Array.from(src));
  });

  it("hashes consistently with SHA-256", async () => {
    const h1 = await sha256Hex("sea-of-mists");
    const h2 = await sha256Hex("sea-of-mists");
    expect(h1).toBe(h2);
    expect(h1.length).toBe(64);
  });

  it("generates unambiguous uppercase invite/share codes", () => {
    const code = randomCode(8);
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
  });

  it("whitelists tp_budget and PvP scenarios and guards JSON/error payloads", () => {
    expect(isValidTpBudget(600)).toBe(true);
    expect(isValidTpBudget(1000)).toBe(true);
    expect(isValidTpBudget(1500)).toBe(true);
    expect(isValidTpBudget(999999)).toBe(false);
    expect(isValidTpBudget(1000.5)).toBe(false);
    expect(isValidTpBudget("1000")).toBe(false);

    expect(isValidPvpScenario("meeting")).toBe(true);
    expect(isValidPvpScenario("sea_control")).toBe(true);
    expect(isValidPvpScenario("tutorial")).toBe(false);
    expect(isValidPvpScenario("")).toBe(false);

    expect(isValidMapId("random")).toBe(true);
    expect(isValidMapId("open_ocean")).toBe(true);
    expect(isValidMapId("coastal_fjord")).toBe(true);
    expect(isValidMapId("invalid_map")).toBe(false);
    expect(isValidMapId(123)).toBe(false);

    expect(isValidTimeScheduleId("default")).toBe(true);
    expect(isValidTimeScheduleId("dusk_to_night")).toBe(true);
    expect(isValidTimeScheduleId("midnight")).toBe(true);
    expect(isValidTimeScheduleId("noon_forever")).toBe(false);

    expect(isValidTurnTimerId("fast_45")).toBe(true);
    expect(isValidTurnTimerId("standard_90")).toBe(true);
    expect(isValidTurnTimerId("relaxed_180")).toBe(true);
    expect(isValidTurnTimerId("long_300")).toBe(true);
    expect(isValidTurnTimerId("unlimited")).toBe(true);
    expect(isValidTurnTimerId("blitz_1")).toBe(false);
    expect(isValidTurnTimerId(45)).toBe(false);

    expect(resolveRoomTurnTimerId("fast_45", false)).toBe("fast_45");
    expect(resolveRoomTurnTimerId("unlimited", false)).toBe("unlimited");
    expect(resolveRoomTurnTimerId("unlimited", true)).toBe("standard_90");
    expect(resolveRoomTurnTimerId("fast_45", true)).toBe("standard_90");
    expect(resolveRoomTurnTimerId("invalid", false)).toBe("standard_90");
    expect(resolveRoomTurnTimerId(undefined, false)).toBe("standard_90");

    expect(TURN_TIMER_PRESETS.fast_45).toEqual({
      id: "fast_45",
      planning_ms: 45_000,
      interrupt_ms: 15_000,
    });
    expect(TURN_TIMER_PRESETS.standard_90).toEqual({
      id: "standard_90",
      planning_ms: 90_000,
      interrupt_ms: 20_000,
    });
    expect(TURN_TIMER_PRESETS.relaxed_180).toEqual({
      id: "relaxed_180",
      planning_ms: 180_000,
      interrupt_ms: 35_000,
    });
    expect(TURN_TIMER_PRESETS.long_300).toEqual({
      id: "long_300",
      planning_ms: 300_000,
      interrupt_ms: 45_000,
    });
    expect(TURN_TIMER_PRESETS.unlimited).toEqual({
      id: "unlimited",
      planning_ms: null,
      interrupt_ms: null,
    });

    expect(isRecordObject({ type: "ping" })).toBe(true);
    expect(isRecordObject(null)).toBe(false);
    expect(isRecordObject(123)).toBe(false);
    expect(isRecordObject(["ping"])).toBe(false);

    expect(formatErrorMessage("wasm_string_err", "fallback")).toBe("wasm_string_err");
    expect(formatErrorMessage(new Error("boom"), "fallback")).toBe("boom");
    expect(formatErrorMessage({}, "fallback")).toBe("fallback");
    expect(MAX_WS_MESSAGE_BYTES).toBe(65_536);
  });
});
