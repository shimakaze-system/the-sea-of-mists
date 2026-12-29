// Cached 16x16 pixel-art aircraft sprites for Floatplanes and Early Carrier Biplanes.
// Drawn pointing North (bearing 0 rad); rotate canvas by bearing angle when stamping.

export type AirSpriteKind = "floatplane" | "biplane";
export type AirSpriteFaction = "blue" | "red";

const FLOATPLANE_MAP = [
  ".......XX.......",
  "......XFFX......",
  "......XCCX......",
  "....XXFWWFXX....",
  "..XXWWWWWWWWXX..",
  ".XWWCCWWWWCCWWX.",
  ".XWWCCWWWWCCWWX.",
  "..XXWWFWWFWWXX..",
  "...X..XWWX..X...",
  "..XFX.XWWX.XFX..",
  "..XFX.XCCX.XFX..",
  "...X..XWWX..X...",
  "......XWWX......",
  "....XXWWWWXX....",
  "...XWWXWWXWWX...",
  "....XX.XX.XX....",
];

const BIPLANE_MAP = [
  ".......XX.......",
  "......XFFX......",
  ".....XCCCCX.....",
  "..XXXXXXXXXXXX..",
  ".XWWWWWWWWWWWWX.",
  ".XWWSSWWWWSSWWX.",
  ".XWWSSWWWWSSWWX.",
  "..XWWWWWWWWWWX..",
  "...XX.XWWX.XX...",
  "......XCCX......",
  "......XWWX......",
  "......XWWX......",
  ".....XWWWWX.....",
  "...XXWWWWWWXX...",
  "...XWWWWWWWWX...",
  "....XXXXXXXX....",
];

const spriteCache = new Map<string, HTMLCanvasElement>();

export function getAirSpriteCanvas(
  kind: AirSpriteKind,
  faction: AirSpriteFaction,
): HTMLCanvasElement {
  const key = `${kind}:${faction}`;
  const cached = spriteCache.get(key);
  if (cached) return cached;

  const canvas = document.createElement("canvas");
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  const palette: Record<string, string> =
    faction === "blue"
      ? {
          X: "#0B1622",
          W: "#D8E8F4",
          C: "#3B82B6",
          F: "#E8BA4C",
          S: "#1D4E75",
        }
      : {
          X: "#1B0B0D",
          W: "#F4D4D0",
          C: "#B53838",
          F: "#E89B4C",
          S: "#7D2020",
        };

  const rows = kind === "floatplane" ? FLOATPLANE_MAP : BIPLANE_MAP;
  for (let y = 0; y < rows.length; y += 1) {
    const row = rows[y];
    for (let x = 0; x < row.length; x += 1) {
      const ch = row[x];
      const color = palette[ch];
      if (!color) continue;
      ctx.fillStyle = color;
      ctx.fillRect(x, y, 1, 1);
    }
  }

  spriteCache.set(key, canvas);
  return canvas;
}
