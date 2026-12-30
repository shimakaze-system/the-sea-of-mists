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
  it("defaults to original and validates theme names", () => {
    const emptyStore = { getItem: () => null };
    expect(detectEvaTheme("", emptyStore)).toBe("original");
    expect(detectEvaTheme("?theme=unknown", emptyStore)).toBe("original");
    expect(isValidEvaTheme("original")).toBe(true);
    expect(isValidEvaTheme("modern")).toBe(true);
    expect(isValidEvaTheme("mono")).toBe(true);
    expect(isValidEvaTheme("classic")).toBe(false);
  });

  it("prioritizes URL query param over localStorage and persists selections", () => {
    const map = new Map<string, string>();
    const store = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };
    persistEvaTheme("modern", store);
    expect(map.get(EVA_THEME_STORAGE_KEY)).toBe("modern");
    expect(detectEvaTheme("", store)).toBe("modern");
    expect(detectEvaTheme("?theme=mono", store)).toBe("mono");
    expect(detectEvaTheme("?theme=original", store)).toBe("original");
  });

  it("provides complete canvas skins for all EVA themes", () => {
    expect(EVA_THEMES.map((t) => t.id)).toEqual(["original", "modern", "mono"]);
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
  });
});
