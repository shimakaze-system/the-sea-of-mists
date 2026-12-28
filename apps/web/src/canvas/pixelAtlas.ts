import type { ShipClass } from "@som/protocol";
import { PALETTE } from "./palette";

export type FactionTint = "blue" | "red" | "merchant" | "ghost";
export type TorpedoTint = "friendly" | "enemy" | "ghost";

export interface SpriteAtlasProvider {
  getShipSprite(shipClass: ShipClass, facing: number, faction: FactionTint): HTMLCanvasElement;
  getTorpedoSprite(facing: number, tint: TorpedoTint): HTMLCanvasElement;
  getMistPattern(density: "Light" | "Dense"): CanvasPattern | null;
}

const SIZE = 24;

// Base silhouette matrices drawn pointing EAST (facing = 0), 24x24 pixel grid.
// '.' = transparent, '1' = hull body, '2' = trim/deck, '3' = superstructure/turret, '4' = accent/brass
function drawShipSilhouette(
  ctx: CanvasRenderingContext2D,
  shipClass: ShipClass,
  body: string,
  trim: string,
  superColor: string,
  accent: string,
): void {
  const rect = (x: number, y: number, w: number, h: number, c: string) => {
    ctx.fillStyle = c;
    ctx.fillRect(x, y, w, h);
  };

  // Subtle dark outline helper by drawing navy slightly larger first.
  const drawShape = (isOutline: boolean) => {
    const o = isOutline ? 1 : 0;
    const b = isOutline ? PALETTE.ink : body;
    const t = isOutline ? PALETTE.ink : trim;
    const s = isOutline ? PALETTE.ink : superColor;
    const a = isOutline ? PALETTE.ink : accent;

    switch (shipClass) {
      case "BB":
        rect(2 - o, 8 - o, 18 + o * 2, 8 + o * 2, b);
        rect(19 - o, 9 - o, 3 + o * 2, 6 + o * 2, b);
        rect(21 - o, 11 - o, 2 + o * 2, 2 + o * 2, b);
        if (!isOutline) {
          rect(3, 9, 16, 6, t);
          rect(6, 10, 10, 4, s);
          rect(4, 10, 3, 4, a); // aft turret
          rect(15, 10, 3, 4, a); // fore turret
          rect(18, 11, 3, 2, PALETTE.ink); // bow barrels
          rect(10, 11, 3, 2, PALETTE.cream); // bridge tower
        }
        break;
      case "BC":
        rect(1 - o, 9 - o, 20 + o * 2, 6 + o * 2, b);
        rect(20 - o, 10 - o, 3 + o * 2, 4 + o * 2, b);
        if (!isOutline) {
          rect(2, 10, 18, 4, t);
          rect(7, 10, 8, 4, s);
          rect(4, 11, 3, 2, a);
          rect(15, 11, 3, 2, a);
          rect(11, 11, 2, 2, PALETTE.cream);
        }
        break;
      case "CA":
        rect(3 - o, 9 - o, 17 + o * 2, 6 + o * 2, b);
        rect(19 - o, 10 - o, 3 + o * 2, 4 + o * 2, b);
        if (!isOutline) {
          rect(4, 10, 15, 4, t);
          rect(8, 10, 6, 4, s);
          rect(5, 11, 2, 2, a);
          rect(15, 11, 2, 2, a);
        }
        break;
      case "CL":
        rect(4 - o, 10 - o, 15 + o * 2, 4 + o * 2, b);
        rect(18 - o, 11 - o, 3 + o * 2, 2 + o * 2, b);
        if (!isOutline) {
          rect(5, 11, 13, 2, t);
          rect(9, 10, 5, 4, s);
          rect(6, 11, 2, 2, a);
          rect(15, 11, 2, 2, a);
        }
        break;
      case "DD":
        rect(5 - o, 10 - o, 13 + o * 2, 4 + o * 2, b);
        rect(17 - o, 11 - o, 4 + o * 2, 2 + o * 2, b);
        if (!isOutline) {
          rect(6, 11, 11, 2, t);
          rect(10, 10, 3, 4, s);
          rect(14, 11, 2, 2, a);
        }
        break;
      case "CV":
        rect(2 - o, 7 - o, 19 + o * 2, 10 + o * 2, b);
        rect(20 - o, 9 - o, 2 + o * 2, 6 + o * 2, b);
        if (!isOutline) {
          // Flat flight deck with centerline dashes
          rect(3, 8, 17, 8, t);
          rect(4, 11, 2, 2, PALETTE.cream);
          rect(8, 11, 2, 2, PALETTE.cream);
          rect(12, 11, 2, 2, PALETTE.cream);
          rect(16, 11, 2, 2, PALETTE.cream);
          // Island on starboard side
          rect(9, 7, 5, 2, a);
        }
        break;
      case "Merchant":
        rect(4 - o, 9 - o, 15 + o * 2, 6 + o * 2, b);
        rect(18 - o, 10 - o, 2 + o * 2, 4 + o * 2, b);
        if (!isOutline) {
          rect(5, 10, 13, 4, t);
          rect(6, 10, 4, 4, s);
          rect(12, 10, 4, 4, s);
          rect(10, 11, 2, 2, PALETTE.cream);
        }
        break;
    }
  };

  drawShape(true);
  drawShape(false);
}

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

  getShipSprite(shipClass: ShipClass, facing: number, faction: FactionTint): HTMLCanvasElement {
    const f = ((facing % 6) + 6) % 6;
    const key = `${shipClass}_${f}_${faction}`;
    const hit = this.cache.get(key);
    if (hit) return hit;

    const base = document.createElement("canvas");
    base.width = SIZE;
    base.height = SIZE;
    const bctx = base.getContext("2d")!;
    bctx.imageSmoothingEnabled = false;

    const palette =
      faction === "blue"
        ? {
            body: PALETTE.blueShip,
            trim: PALETTE.blueTrim,
            super: PALETTE.cream,
            accent: PALETTE.brassLight,
          }
        : faction === "red"
          ? {
              body: PALETTE.redShip,
              trim: PALETTE.redTrim,
              super: PALETTE.cream,
              accent: PALETTE.brass,
            }
          : faction === "merchant"
            ? {
                body: PALETTE.merchantShip,
                trim: PALETTE.merchantTrim,
                super: PALETTE.cream,
                accent: PALETTE.steel,
              }
            : {
                body: PALETTE.fog,
                trim: PALETTE.slate,
                super: PALETTE.tint,
                accent: PALETTE.slate,
              };

    drawShipSilhouette(bctx, shipClass, palette.body, palette.trim, palette.super, palette.accent);

    const out = document.createElement("canvas");
    out.width = SIZE;
    out.height = SIZE;
    const octx = out.getContext("2d")!;
    octx.imageSmoothingEnabled = false;
    octx.translate(SIZE / 2, SIZE / 2);
    // Base silhouette faces East (0 rad). som-core flat-top Facing:
    // 0=N (-90deg), 1=NE (-30deg), 2=SE (+30deg), 3=S (+90deg), 4=SW (+150deg), 5=NW (-150deg)
    const angle = -Math.PI / 2 + (f * Math.PI) / 3;
    octx.rotate(angle);
    octx.drawImage(base, -SIZE / 2, -SIZE / 2);

    this.cache.set(key, out);
    return out;
  }

  getTorpedoSprite(dir12: number, tint: TorpedoTint): HTMLCanvasElement {
    const d = ((Math.trunc(dir12) % 12) + 12) % 12;
    const key = `${d}_${tint}`;
    const hit = this.torpedoCache.get(key);
    if (hit) return hit;

    const base = document.createElement("canvas");
    base.width = SIZE;
    base.height = SIZE;
    const bctx = base.getContext("2d")!;
    bctx.imageSmoothingEnabled = false;
    drawTorpedoSilhouette(bctx, tint);

    const out = document.createElement("canvas");
    out.width = SIZE;
    out.height = SIZE;
    const octx = out.getContext("2d")!;
    octx.imageSmoothingEnabled = false;
    octx.translate(SIZE / 2, SIZE / 2);
    // Base silhouette faces East (0 rad). 12-direction heading (clockwise 30° steps from North):
    // 0=N (-90deg), 1=NNE (-60deg), 2=NE (-30deg), 3=E (0deg), ..., 11=NNW (-120deg)
    const angle = -Math.PI / 2 + (d * Math.PI) / 6;
    octx.rotate(angle);
    octx.drawImage(base, -SIZE / 2, -SIZE / 2);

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
