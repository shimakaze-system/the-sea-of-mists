import { describe, expect, it } from "vitest";
import { buildSelectHint, computeActionHintPosition } from "./ActionHintTooltip";

describe("computeActionHintPosition", () => {
  const viewport = { width: 1000, height: 700 };
  const tip = { width: 240, height: 80 };

  it("places tooltip above anchor by default when space allows", () => {
    const pos = computeActionHintPosition(
      { left: 400, top: 300, right: 500, bottom: 332, width: 100, height: 32 },
      tip,
      viewport,
      "top",
    );
    expect(pos.top).toBe(212);
    expect(pos.left).toBe(330);
  });

  it("flips top to bottom near the top viewport edge", () => {
    const pos = computeActionHintPosition(
      { left: 400, top: 16, right: 500, bottom: 48, width: 100, height: 32 },
      tip,
      viewport,
      "top",
    );
    expect(pos.top).toBe(56);
    expect(pos.left).toBe(330);
  });

  it("flips bottom to top near the bottom viewport edge", () => {
    const pos = computeActionHintPosition(
      { left: 400, top: 650, right: 500, bottom: 682, width: 100, height: 32 },
      tip,
      viewport,
      "bottom",
    );
    expect(pos.top).toBe(562);
  });

  it("flips left to right near the left viewport edge and clamps vertically", () => {
    const pos = computeActionHintPosition(
      { left: 10, top: 4, right: 110, bottom: 34, width: 100, height: 30 },
      tip,
      viewport,
      "left",
    );
    expect(pos.left).toBe(118);
    expect(pos.top).toBe(8);
  });

  it("flips right to left near the right viewport edge and clamps horizontally", () => {
    const pos = computeActionHintPosition(
      { left: 880, top: 300, right: 980, bottom: 330, width: 100, height: 30 },
      tip,
      viewport,
      "right",
    );
    expect(pos.left).toBe(632);
    expect(pos.top).toBe(275);
  });

  it("clamps position inside viewport bounds for oversized right-side anchor", () => {
    const pos = computeActionHintPosition(
      { left: 950, top: 690, right: 995, bottom: 720, width: 45, height: 30 },
      tip,
      viewport,
      "bottom",
    );
    expect(pos.left).toBe(752);
    expect(pos.top).toBe(602);
  });
});

describe("buildSelectHint", () => {
  it("marks the active option with ▶ and lists every option", () => {
    const hint = buildSelectHint(
      "Choose shell",
      ["Auto", "PreferAP", "PreferHE"] as const,
      "PreferAP",
      { Auto: "Auto", PreferAP: "AP", PreferHE: "HE" },
      { Auto: "Smart select", PreferAP: "Armor piercing", PreferHE: "High explosive" },
    );
    expect(hint).toBe(
      [
        "Choose shell",
        "• Auto：Smart select",
        "▶ AP：Armor piercing",
        "• HE：High explosive",
      ].join("\n"),
    );
  });
});
