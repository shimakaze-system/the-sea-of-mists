import { describe, expect, it } from "vitest";
import type { LogEventPayload, PulseEvent, ShipState, SpottedEnemyView } from "@som/protocol";
import { DICTS, translateError } from "./index";
import { formatPulseEvent, getPulseEventTone } from "./format";

const FRIENDLY: ShipState[] = [
  {
    id: 1,
    design: { name: "HMS Warspite" },
  } as unknown as ShipState,
];

const ENEMIES: SpottedEnemyView[] = [
  {
    id: 12,
    ship_class: "CL",
    pos: { q: 5, r: 5 },
    facing: 0,
    approx_speed_hex: 3,
    visible_fire: false,
  },
];

const ALL_PAYLOADS: LogEventPayload[] = [
  { type: "star_shell", ship_id: 1, radius: 3 },
  { type: "searchlight_toggled", ship_id: 1, on: true, dir: 3 },
  { type: "searchlight_toggled", ship_id: 1, on: false, dir: null },
  { type: "emergency_order", side: 0, ship_id: 1, action: { Turn: "Left" }, cp_cost: 1 },
  { type: "emergency_order", side: 0, ship_id: 1, action: "ExtinguishSearchlight", cp_cost: 0 },
  { type: "emergency_order", side: 0, ship_id: 1, action: { SweepSearchlight: { dir: 3 } }, cp_cost: 1 },
  { type: "formation_detached", ship_id: 1 },
  { type: "convoy_escaped", ship_id: 4, ship_name: "SS Liberty", vp: 120 },
  { type: "breakthrough_escaped", ship_id: 1, ship_name: "HMS Warspite" },
  { type: "disengaged", ship_id: 1, ship_name: "HMS Warspite" },
  { type: "collision", ship_a_id: 1, ship_b_id: 12 },
  { type: "torpedo_launch", ship_id: 1, spread_id: 13, count: 6 },
  { type: "aerial_torpedo_drop", flight_id: 21, spread_id: 22, count: 3 },
  { type: "torpedo_hit", spread_id: 13, target_ship_id: 99, hits: 2, friendly_fire: false },
  { type: "torpedo_hit", spread_id: 13, target_ship_id: 1, hits: 1, friendly_fire: true },
  { type: "torpedo_dud", spread_id: 13, target_ship_id: 99, friendly_fire: false },
  { type: "torpedo_dud", spread_id: 13, target_ship_id: 1, friendly_fire: true },
  {
    type: "gun_salvo",
    attacker_id: 1,
    attacker_pos: { q: 3, r: 4 },
    target_id: 12,
    target_pos: { q: 5, r: 5 },
    shots: 8,
    hits: 2,
    is_secondary: false,
    caliber_mm: 381,
    shell_type: "AP",
    citadels: 1,
    bounces: 1,
    overpens: 0,
  },
  { type: "turret_damaged", ship_id: 1, turret_label: "A", destroyed: false },
  { type: "turret_damaged", ship_id: 1, turret_label: "X", destroyed: true },
  { type: "secondary_damaged", ship_id: 1, side: "Port", destroyed: false },
  { type: "secondary_damaged", ship_id: 12, side: "Starboard", destroyed: true },
  { type: "air_shot_down_by_aa", flight_id: 21, target_ship_id: 12, is_floatplane: false },
  { type: "air_shot_down_by_aa", flight_id: 22, target_ship_id: 12, is_floatplane: true },
  { type: "air_damaged_by_aa", flight_id: 21, target_ship_id: 12, is_floatplane: false },
  { type: "air_damaged_by_aa", flight_id: 22, target_ship_id: 12, is_floatplane: true },
  { type: "air_repelled_by_aa", flight_id: 21, target_ship_id: 12 },
  { type: "flight_launched", ship_id: 1, flight_id: 23, is_floatplane: true, mission_kind: "spotting" },
  { type: "flight_launched", ship_id: 1, flight_id: 24, is_floatplane: false, mission_kind: "strike" },
  { type: "flight_recovered", ship_id: 1, flight_id: 23, is_floatplane: true },
  { type: "flight_recovered", ship_id: 1, flight_id: 24, is_floatplane: false },
  { type: "flight_lost", ship_id: 1, flight_id: 23, is_floatplane: true, reason: "no_home" },
  { type: "flight_lost", ship_id: 1, flight_id: 23, is_floatplane: true, reason: "heavy_fire" },
  { type: "flight_lost", ship_id: 1, flight_id: 24, is_floatplane: false, reason: "weather" },
  { type: "flight_lost", ship_id: 1, flight_id: 25, is_floatplane: false, reason: "out_of_fuel" },
  { type: "fighter_shot_down_flight", fighter_id: 30, target_flight_id: 21 },
  { type: "fighter_drove_off_flight", fighter_id: 30, target_flight_id: 21 },
  { type: "magazine_detonation", ship_id: 12, ship_name: "IJN Sendai", attacker_id: 1, from_fire: false },
  { type: "magazine_detonation", ship_id: 1, ship_name: "HMS Warspite", attacker_id: null, from_fire: true },
  { type: "ship_sunk", ship_id: 1, ship_class: "BB", cause: "gunfire" },
  { type: "ship_sunk", ship_id: 12, ship_class: "CL", cause: "torpedo" },
  { type: "ship_sunk", ship_id: 99, ship_class: null, cause: "torpedo" },
  { type: "ship_sunk", ship_id: 99, ship_class: "DD", cause: "collision" },
  { type: "ship_sunk", ship_id: 1, ship_class: "BB", cause: "flooding" },
  { type: "ship_sunk", ship_id: 1, ship_class: "BB", cause: "fire" },
  { type: "ship_sunk", ship_id: 12, ship_class: "CL", cause: "shockwave" },
  { type: "ship_sunk", ship_id: 99, ship_class: null, cause: "" },
  { type: "cp_changed", side: 0, delta: 2, cp_after: 5, cp_cap: 8, reason: "flagship_radio_regen" },
  { type: "cp_changed", side: 0, delta: -3, cp_after: 2, cp_cap: 8, reason: "coordinated_action" },
  {
    type: "coordinated_action_executed",
    side: 0,
    action_kind: "torpedo_wall",
    ship_ids: [1, 2],
    target_ship_id: 99,
    target_hex: null,
  },
  { type: "torpedo_wall_ship_canceled", ship_id: 2 },
];

function wrap(payload: LogEventPayload): PulseEvent {
  return {
    turn: 3,
    pulse: 2,
    kind: payload.type,
    message: "raw english fallback",
    ship_id: null,
    target_id: null,
    detail: "",
    visible_to_side: null,
    payload,
  };
}

describe("formatPulseEvent structured combat logs", () => {
  it("formats every payload variant in all 4 languages without unresolved placeholders", () => {
    for (const lang of ["zh-TW", "zh-CN", "ja", "en"] as const) {
      const dict = DICTS[lang];
      for (const payload of ALL_PAYLOADS) {
        const text = formatPulseEvent(dict, wrap(payload), FRIENDLY, ENEMIES);
        expect(text, `${lang} ${payload.type}`).toBeTruthy();
        expect(text, `${lang} ${payload.type} should not leave placeholders`).not.toMatch(/\{\w+\}/);
        expect(text, `${lang} ${payload.type} should not use English fallback`).not.toBe(
          "raw english fallback",
        );
      }
    }
  });

  it("resolves friendly names, spotted enemy class+id, and unspotted Fog-of-War id fallback", () => {
    const zh = DICTS["zh-TW"];
    const collision = formatPulseEvent(
      zh,
      wrap({ type: "collision", ship_a_id: 1, ship_b_id: 12 }),
      FRIENDLY,
      ENEMIES,
    );
    expect(collision).toBe("HMS Warspite 與 輕巡洋艦 #12 發生碰撞");

    const unseenHit = formatPulseEvent(
      zh,
      wrap({ type: "torpedo_hit", spread_id: 13, target_ship_id: 99, hits: 1, friendly_fire: false }),
      FRIENDLY,
      ENEMIES,
    );
    expect(unseenHit).toBe("魚雷齊射 #13 命中 艦艇 #99");

    const ffHit = formatPulseEvent(
      zh,
      wrap({ type: "torpedo_hit", spread_id: 13, target_ship_id: 1, hits: 1, friendly_fire: true }),
      FRIENDLY,
      ENEMIES,
    );
    expect(ffHit).toBe("⚠ 友軍誤傷！魚雷齊射 #13 命中 HMS Warspite");

    const dud = formatPulseEvent(
      zh,
      wrap({ type: "torpedo_dud", spread_id: 13, target_ship_id: 99, friendly_fire: false }),
      FRIENDLY,
      ENEMIES,
    );
    expect(dud).toBe("魚雷齊射 #13 撞擊 艦艇 #99 但為啞彈");

    const gunSalvo = formatPulseEvent(
      zh,
      wrap({
        type: "gun_salvo",
        attacker_id: 1,
        attacker_pos: { q: 3, r: 4 },
        target_id: 12,
        target_pos: { q: 5, r: 5 },
        shots: 8,
        hits: 2,
      }),
      FRIENDLY,
      ENEMIES,
    );
    expect(gunSalvo).toBe("HMS Warspite 射擊 輕巡洋艦 #12（2/8 發命中）");

    const emerg = formatPulseEvent(
      zh,
      wrap({ type: "emergency_order", side: 0, ship_id: 1, action: { Turn: "Left" }, cp_cost: 1 }),
      FRIENDLY,
      ENEMIES,
    );
    expect(emerg).toBe("藍方執行緊急指令：HMS Warspite 緊急左舵（消耗 1 CP）");
    const sunkSpotted = formatPulseEvent(
      zh,
      wrap({ type: "ship_sunk", ship_id: 99, ship_class: "DD", cause: "torpedo" }),
      FRIENDLY,
      ENEMIES,
    );
    expect(sunkSpotted).toBe("驅逐艦 #99 遭魚雷擊沉！");

    const sunkMasked = formatPulseEvent(
      zh,
      wrap({ type: "ship_sunk", ship_id: 99, ship_class: null, cause: "torpedo" }),
      FRIENDLY,
      ENEMIES,
    );
    expect(sunkMasked).toBe("艦艇 #99 遭魚雷擊沉！");

    const sunkUnknown = formatPulseEvent(
      zh,
      wrap({ type: "ship_sunk", ship_id: 0, ship_class: null, cause: "torpedo" }),
      FRIENDLY,
      ENEMIES,
    );
    expect(sunkUnknown).toBe("不明艦艇 遭魚雷擊沉！");

    const gunUnknown = formatPulseEvent(
      zh,
      wrap({
        type: "gun_salvo",
        attacker_id: 0,
        attacker_pos: null,
        target_id: 1,
        target_pos: { q: 1, r: 1 },
        shots: 4,
        hits: 1,
      }),
      FRIENDLY,
      ENEMIES,
    );
    expect(gunUnknown).toBe("不明艦艇 射擊 HMS Warspite（1/4 發命中）");

    const torpUnknown = formatPulseEvent(
      zh,
      wrap({ type: "torpedo_hit", spread_id: 7, target_ship_id: 0, hits: 1, friendly_fire: false }),
      FRIENDLY,
      ENEMIES,
    );
    expect(torpUnknown).toBe("魚雷齊射 #7 命中 不明艦艇");

    const magUnknown = formatPulseEvent(
      zh,
      wrap({ type: "magazine_detonation", ship_id: 0, ship_name: "", attacker_id: null, from_fire: false }),
      FRIENDLY,
      ENEMIES,
    );
    expect(magUnknown).toBe("不明艦艇 發生災難性彈藥庫殉爆並沉沒！");

    const aaUnknown = formatPulseEvent(
      zh,
      wrap({ type: "air_shot_down_by_aa", flight_id: 55, target_ship_id: 0, is_floatplane: true }),
      FRIENDLY,
      ENEMIES,
    );
    expect(aaUnknown).toBe("水上飛機 #55 遭 不明艦艇 防空火力擊落");
  });

  it("falls back to ev.message for legacy events without payload", () => {
    const legacy: PulseEvent = {
      turn: 1,
      pulse: 1,
      kind: "collision",
      message: "Legacy message",
      ship_id: 1,
      target_id: 2,
      detail: "",
      visible_to_side: null,
    };
    expect(formatPulseEvent(DICTS["zh-TW"], legacy, FRIENDLY, ENEMIES)).toBe("Legacy message");
  });

  it("assigns semantic tones to combat log events", () => {
    expect(getPulseEventTone(wrap({ type: "collision", ship_a_id: 1, ship_b_id: 2 }))).toBe("danger");
    expect(getPulseEventTone(wrap({ type: "turret_damaged", ship_id: 1, turret_label: "A", destroyed: false }))).toBe("danger");
    expect(getPulseEventTone(wrap({ type: "secondary_damaged", ship_id: 1, side: "Port", destroyed: true }))).toBe("danger");
    expect(getPulseEventTone(wrap({ type: "ship_sunk", ship_id: 1, ship_class: "DD", cause: "gunfire" }))).toBe("danger");
    expect(getPulseEventTone(wrap({ type: "torpedo_launch", ship_id: 1, spread_id: 5, count: 3 }))).toBe("torpedo");
    expect(getPulseEventTone(wrap({ type: "torpedo_dud", spread_id: 5, target_ship_id: 2, friendly_fire: false }))).toBe("torpedo");
    expect(
      getPulseEventTone(
        wrap({ type: "emergency_order", side: 0, ship_id: 1, action: { Turn: "Left" }, cp_cost: 1 }),
      ),
    ).toBe("order");
    expect(
      getPulseEventTone(
        wrap({ type: "cp_changed", side: 0, delta: 1, cp_after: 4, cp_cap: 6, reason: "intel_spotting" }),
      ),
    ).toBe("order");
    expect(
      formatPulseEvent(
        DICTS["zh-TW"],
        wrap({ type: "cp_changed", side: 0, delta: 2, cp_after: 5, cp_cap: 8, reason: "flagship_radio_regen" }),
        FRIENDLY,
        ENEMIES,
      ),
    ).toBe("指揮點 +2（旗艦與電台產出，目前 5/8）");
    expect(
      getPulseEventTone(
        wrap({
          type: "coordinated_action_executed",
          side: 0,
          action_kind: "concentrated_fire",
          ship_ids: [1, 2],
          target_ship_id: 99,
        }),
      ),
    ).toBe("order");
    expect(
      getPulseEventTone(wrap({ type: "torpedo_wall_ship_canceled", ship_id: 2 })),
    ).toBe("torpedo");
  });

  it("localizes critical_hit events and translates v2 RefitError messages", () => {
    const critEvent: PulseEvent = {
      turn: 4,
      pulse: 3,
      kind: "critical_hit",
      message: "raw crit",
      ship_id: 2,
      target_id: 1,
      detail: "boiler_room_destroyed",
      visible_to_side: 0,
    };
    expect(getPulseEventTone(critEvent)).toBe("danger");
    expect(formatPulseEvent(DICTS["zh-TW"], critEvent, FRIENDLY, ENEMIES)).toBe(
      "HMS Warspite 遭受關鍵毀傷：鍋爐艙摧毀",
    );
    expect(formatPulseEvent(DICTS.en, critEvent, FRIENDLY, ENEMIES)).toBe(
      "HMS Warspite suffered critical damage: Boiler Room Destroyed",
    );

    const torpDetEvent: PulseEvent = { ...critEvent, detail: "torpedo_mount_detonation" };
    expect(formatPulseEvent(DICTS["zh-TW"], torpDetEvent, FRIENDLY, ENEMIES)).toContain(
      "魚雷發射管殉爆",
    );
    const shaftEvent: PulseEvent = { ...critEvent, detail: "propeller_shaft_hit" };
    expect(formatPulseEvent(DICTS.ja, shaftEvent, FRIENDLY, ENEMIES)).toContain("推進軸損傷");

    for (const lang of ["zh-TW", "zh-CN", "ja", "en"] as const) {
      const d = DICTS[lang];
      expect(translateError(d, "legacy_blueprint_v1")).toBe(d.errors.legacy_blueprint_v1);
      expect(
        translateError(d, "DisplacementExceeded { displacement_tons: 45000, max_tonnage: 39180 }"),
      ).toContain(d.errors.DisplacementExceeded);
      expect(
        translateError(d, "UnsupportedSchemaVersion { version: 1 }"),
      ).toContain(d.errors.UnsupportedSchemaVersion);
      expect(translateError(d, "TooManyFlagships { count: 2 }")).toContain(
        d.errors.TooManyFlagships,
      );
      expect(translateError(d, "InvalidShipName { ship: \"dd\" }")).toContain(
        d.errors.InvalidShipName,
      );
      expect(translateError(d, "torpedo_heavy_on_submerged")).toBe(
        d.errors.torpedo_heavy_on_submerged,
      );
      expect(translateError(d, "merchant_hull")).toBe(d.errors.merchant_hull);
      expect(translateError(d, "invalid_room_params")).toBe(d.errors.invalid_room_params);
      expect(translateError(d, "invalid_queue_params")).toBe(d.errors.invalid_queue_params);
      expect(translateError(d, "payload_too_large")).toBe(d.errors.payload_too_large);
    }
  });
});
