import { describe, expect, it } from "vitest";
import {
  EVA_CANVAS_SKINS,
  EVA_THEMES,
  EVA_THEME_STORAGE_KEY,
  detectEvaTheme,
  isValidEvaTheme,
  persistEvaTheme,
} from "./evaTheme";

describe("evaTheme", () => {
  it("defaults to modern and rejects removed original theme", () => {
    const emptyStore = { getItem: () => null };
    expect(detectEvaTheme("", emptyStore)).toBe("modern");
    expect(detectEvaTheme("?theme=unknown", emptyStore)).toBe("modern");
    expect(detectEvaTheme("?theme=original", emptyStore)).toBe("modern");
    expect(isValidEvaTheme("original")).toBe(false);
    expect(isValidEvaTheme("modern")).toBe(true);
    expect(isValidEvaTheme("mono")).toBe(true);
    expect(isValidEvaTheme("classic")).toBe(false);
  });

  it("migrates legacy stored original value to modern and persists selections", () => {
    const map = new Map<string, string>([[EVA_THEME_STORAGE_KEY, "original"]]);
    const store = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };
    expect(detectEvaTheme("", store)).toBe("modern");
    persistEvaTheme("mono", store);
    expect(map.get(EVA_THEME_STORAGE_KEY)).toBe("mono");
    expect(detectEvaTheme("", store)).toBe("mono");
    expect(detectEvaTheme("?theme=modern", store)).toBe("modern");
  });

  it("provides complete canvas skins for MOD and 1-bit MONO themes", () => {
    expect(EVA_THEMES.map((t) => t.id)).toEqual(["modern", "mono"]);
    for (const { id } of EVA_THEMES) {
      const skin = EVA_CANVAS_SKINS[id];
      expect(skin.seaDay).toMatch(/^#/);
      expect(skin.accent).toMatch(/^#/);
      expect(skin.mint).toMatch(/^#/);
      expect(skin.alert).toMatch(/^#/);
      expect(skin.gridStroke.length).toBeGreaterThan(0);
      expect(skin.minimapDay).toMatch(/^#/);
      expect(skin.minimapNight).toMatch(/^#/);
    }
    expect(EVA_CANVAS_SKINS.mono.seaDay).toBe("#000000");
    expect(EVA_CANVAS_SKINS.mono.alert).toBe("#ff2a2a");
    expect(EVA_CANVAS_SKINS.mono.isMono1Bit).toBe(true);
  });
});
