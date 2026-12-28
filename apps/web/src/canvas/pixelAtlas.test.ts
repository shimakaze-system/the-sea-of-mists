import { describe, expect, it } from "vitest";
import { TORPEDO_PIXEL_GRID } from "./pixelAtlas";

const LEGEND_CHARS = new Set(["O", "F", "f", "T", "P", "H", "B", "D", "G", "W", "w", "d"]);

describe("TORPEDO_PIXEL_GRID", () => {
  it("is a 24x24 pixel matrix", () => {
    expect(TORPEDO_PIXEL_GRID.length).toBe(24);
    for (const [rowIdx, row] of TORPEDO_PIXEL_GRID.entries()) {
      expect(row.length, `row ${rowIdx} length`).toBe(24);
    }
  });

  it("has a vertically symmetric silhouette", () => {
    for (let y = 0; y < 12; y++) {
      const top = TORPEDO_PIXEL_GRID[y];
      const bottom = TORPEDO_PIXEL_GRID[23 - y];
      for (let x = 0; x < 24; x++) {
        expect(top[x] === ".", `silhouette symmetry at (${x}, ${y}) vs (${x}, ${23 - y})`).toBe(
          bottom[x] === ".",
        );
      }
    }
  });

  it("uses every legend character and no unknown characters", () => {
    const seen = new Set<string>();
    for (let y = 0; y < TORPEDO_PIXEL_GRID.length; y++) {
      for (let x = 0; x < TORPEDO_PIXEL_GRID[y].length; x++) {
        const ch = TORPEDO_PIXEL_GRID[y][x];
        if (ch === ".") continue;
        expect(LEGEND_CHARS.has(ch), `unexpected char '${ch}' at (${x}, ${y})`).toBe(true);
        seen.add(ch);
      }
    }
    for (const ch of LEGEND_CHARS) {
      expect(seen.has(ch), `missing legend char '${ch}'`).toBe(true);
    }
  });
});
