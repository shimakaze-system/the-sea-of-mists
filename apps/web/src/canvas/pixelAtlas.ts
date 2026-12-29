import type { ShipClass } from "@som/protocol";
import { PALETTE } from "./palette";
import { canvasPixelSurface, drawMapShipPixelSprite } from "./shipPixelArt";

export type FactionTint = "blue" | "red" | "merchant" | "ghost";
export type TorpedoTint = "friendly" | "enemy" | "ghost";

export interface SpriteAtlasProvider {
  getShipSprite(
    shipClass: ShipClass,
    facing: number,
    faction: FactionTint,
    hullId?: string,
  ): HTMLCanvasElement;
  getTorpedoSprite(facing: number, tint: TorpedoTint): HTMLCanvasElement;
  getMistPattern(density: "Light" | "Dense"): CanvasPattern | null;
}

export const SHIP_SPRITE_SIZE = 32;
const TORPEDO_SIZE = 24;

// 4x4 Bayer ordered dithering matrix for pixel-art fog/smoke overlays.
const BAYER_4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

// 24x24 pixel-art torpedo pointing EAST (0 rad), vertically symmetric silhouette.
// Legend:
// '.' = transparent, 'O' = dark ink outline,
// 'F' = bright stern foam, 'f' = soft stern foam,
// 'T' = tail fin, 'P' = propeller ring/hub,
// 'H' = hull top highlight, 'B' = hull midtone, 'D' = hull lower shadow,
// 'G' = brass center band,
// 'w' = warhead highlight, 'W' = warhead midtone, 'd' = warhead shadow.
export const TORPEDO_PIXEL_GRID: readonly string[] = [
  "........................",
  "........................",
  "........................",
  "........................",
  "........................",
  "........................",
  "....OOO.................",
  "...OTTO.................",
  "...OTTOOOOOOOOOOOOOO....",
  ".ffOPTHHHHHHHHGGwwwwO...",
  "fFFOPTBBBBBBBBGGwWWWWO..",
  "FFFOPTBBBBBBBBGGWWWWWWO.",
  "FFFOPTBBBBBBBBGGWWWWWWO.",
  "fFFOPTDDDDDDDDGGdddddO..",
  ".ffOPTDDDDDDDDGGddddO...",
  "...OTTOOOOOOOOOOOOOO....",
  "...OTTO.................",
  "....OOO.................",
  "........................",
  "........................",
  "........................",
  "........................",
  "........................",
  "........................",
];

function torpedoColorMap(tint: TorpedoTint): Record<string, string> {
  const warhead =
    tint === "friendly"
      ? { W: "#36E2C0", w: "#B8FFF0", d: "#1F8A73" }
      : tint === "enemy"
        ? { W: "#FF3B30", w: "#FFA694", d: "#991B1B" }
        : { W: "#FFE28A", w: "#FFFFFF", d: "#C9A14A" };

  return {
    O: PALETTE.ink,
    F: "#FFFFFF",
    f: "#D8F8FF",
    T: PALETTE.brassLight,
    P: "#FFE28A",
    H: tint === "ghost" ? "#FFFDF5" : "#F3F8FC",
    B: tint === "ghost" ? "#F7EBD0" : "#B8C9D8",
    D: tint === "ghost" ? "#D4C29A" : "#6D8499",
    G: tint === "ghost" ? "#FFE28A" : PALETTE.brassLight,
    W: warhead.W,
    w: warhead.w,
    d: warhead.d,
  };
}

function drawTorpedoSilhouette(ctx: CanvasRenderingContext2D, tint: TorpedoTint): void {
  const colors = torpedoColorMap(tint);
  for (let y = 0; y < TORPEDO_PIXEL_GRID.length; y++) {
    const row = TORPEDO_PIXEL_GRID[y];
    for (let x = 0; x < row.length; x++) {
      const ch = row[x];
      if (ch === ".") continue;
      const color = colors[ch];
      if (!color) continue;
      ctx.fillStyle = color;
      ctx.fillRect(x, y, 1, 1);
    }
  }
}

export class ProceduralPixelAtlas implements SpriteAtlasProvider {
  private cache = new Map<string, HTMLCanvasElement>();
  private torpedoCache = new Map<string, HTMLCanvasElement>();
  private mistCache = new Map<string, CanvasPattern | null>();

  getShipSprite(
    shipClass: ShipClass,
    facing: number,
    faction: FactionTint,
    hullId?: string,
  ): HTMLCanvasElement {
    const f = ((facing % 6) + 6) % 6;
    const key = `${hullId || shipClass}_${f}_${faction}`;
    const hit = this.cache.get(key);
    if (hit) return hit;

    const base = document.createElement("canvas");
    base.width = SHIP_SPRITE_SIZE;
    base.height = SHIP_SPRITE_SIZE;
    const bctx = base.getContext("2d")!;
    bctx.imageSmoothingEnabled = false;

    drawMapShipPixelSprite(canvasPixelSurface(bctx, SHIP_SPRITE_SIZE, SHIP_SPRITE_SIZE), {
      shipClass,
      hullId,
      faction,
    });

    const out = document.createElement("canvas");
    out.width = SHIP_SPRITE_SIZE;
    out.height = SHIP_SPRITE_SIZE;
    const octx = out.getContext("2d")!;
    octx.imageSmoothingEnabled = false;
    octx.translate(SHIP_SPRITE_SIZE / 2, SHIP_SPRITE_SIZE / 2);
    // Base silhouette faces East (0 rad). som-core flat-top Facing:
    // 0=N (-90deg), 1=NE (-30deg), 2=SE (+30deg), 3=S (+90deg), 4=SW (+150deg), 5=NW (-150deg)
    const angle = -Math.PI / 2 + (f * Math.PI) / 3;
    octx.rotate(angle);
    octx.drawImage(base, -SHIP_SPRITE_SIZE / 2, -SHIP_SPRITE_SIZE / 2);

    this.cache.set(key, out);
    return out;
  }

  getTorpedoSprite(dir12: number, tint: TorpedoTint): HTMLCanvasElement {
    const d = ((Math.trunc(dir12) % 12) + 12) % 12;
    const key = `${d}_${tint}`;
    const hit = this.torpedoCache.get(key);
    if (hit) return hit;

    const base = document.createElement("canvas");
    base.width = TORPEDO_SIZE;
    base.height = TORPEDO_SIZE;
    const bctx = base.getContext("2d")!;
    bctx.imageSmoothingEnabled = false;
    drawTorpedoSilhouette(bctx, tint);

    const out = document.createElement("canvas");
    out.width = TORPEDO_SIZE;
    out.height = TORPEDO_SIZE;
    const octx = out.getContext("2d")!;
    octx.imageSmoothingEnabled = false;
    octx.translate(TORPEDO_SIZE / 2, TORPEDO_SIZE / 2);
    // Base silhouette faces East (0 rad). 12-direction heading (clockwise 30° steps from North):
    // 0=N (-90deg), 1=NNE (-60deg), 2=NE (-30deg), 3=E (0deg), ..., 11=NNW (-120deg)
    const angle = -Math.PI / 2 + (d * Math.PI) / 6;
    octx.rotate(angle);
    octx.drawImage(base, -TORPEDO_SIZE / 2, -TORPEDO_SIZE / 2);

    this.torpedoCache.set(key, out);
    return out;
  }

  getMistPattern(density: "Light" | "Dense"): CanvasPattern | null {
    if (this.mistCache.has(density)) {
      return this.mistCache.get(density) ?? null;
    }
    const c = document.createElement("canvas");
    c.width = 8;
    c.height = 8;
    const ctx = c.getContext("2d")!;
    const threshold = density === "Dense" ? 11 : 5;
    ctx.fillStyle = density === "Dense" ? "rgba(242, 246, 248, 0.56)" : "rgba(229, 237, 242, 0.34)";
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        if (BAYER_4[y & 3][x & 3] < threshold) {
          ctx.fillRect(x, y, 1, 1);
        }
      }
    }
    const pattern = ctx.createPattern(c, "repeat");
    this.mistCache.set(density, pattern);
    return pattern;
  }
}

export const defaultPixelAtlas: SpriteAtlasProvider = new ProceduralPixelAtlas();
