import type { Hex, TurnCmd } from "@som/protocol";

export type FiringArcKind = "Bow" | "Starboard" | "Aft" | "Port";

// Matches crates/som-core/src/hex.rs flat-top odd-q offset <-> axial conversion.
export function hexToOffset(h: Hex): { col: number; row: number } {
  const col = h.q;
  const row = h.r + ((h.q - (h.q & 1)) >> 1);
  return { col, row };
}

export function offsetToHex(col: number, row: number): Hex {
  const q = col;
  const r = row - ((col - (col & 1)) >> 1);
  return { q, r };
}

export function inMapBounds(h: Hex, width: number, height: number): boolean {
  const { col, row } = hexToOffset(h);
  return col >= 0 && col < width && row >= 0 && row < height;
}

export const SQRT3 = Math.sqrt(3);

// Flat-top hex center in pixel world coordinates (matches Hex::to_pixel in som-core).
export function hexToWorld(h: Hex, radius: number): { x: number; y: number } {
  const x = radius * 1.5 * h.q;
  const y = radius * SQRT3 * (h.r + h.q / 2);
  return { x, y };
}

export function worldToHex(wx: number, wy: number, radius: number): Hex {
  const qf = ((2 / 3) * wx) / radius;
  const rf = ((-1 / 3) * wx + (SQRT3 / 3) * wy) / radius;
  return axialRound(qf, rf);
}

function axialRound(qf: number, rf: number): Hex {
  const sf = -qf - rf;
  let q = Math.round(qf);
  let r = Math.round(rf);
  const s = Math.round(sf);
  const qd = Math.abs(q - qf);
  const rd = Math.abs(r - rf);
  const sd = Math.abs(s - sf);
  if (qd > rd && qd > sd) {
    q = -r - s;
  } else if (rd > sd) {
    r = -q - s;
  }
  return { q: q === 0 ? 0 : q, r: r === 0 ? 0 : r };
}

export function hexDistance(a: Hex, b: Hex): number {
  const dq = a.q - b.q;
  const dr = a.r - b.r;
  return (Math.abs(dq) + Math.abs(dq + dr) + Math.abs(dr)) / 2;
}

// Direction vectors matching crates/som-core/src/hex.rs Facing (0..5 clockwise from North):
// 0=N (0,-1), 1=NE (1,-1), 2=SE (1,0), 3=S (0,1), 4=SW (-1,1), 5=NW (-1,0)
export const HEX_DIRS: ReadonlyArray<Hex> = [
  { q: 0, r: -1 },
  { q: 1, r: -1 },
  { q: 1, r: 0 },
  { q: 0, r: 1 },
  { q: -1, r: 1 },
  { q: -1, r: 0 },
];

export function normalizeFacing(dir: number): number {
  return ((Math.trunc(dir) % 6) + 6) % 6;
}

export function stepHex(h: Hex, dir: number): Hex {
  const d = HEX_DIRS[normalizeFacing(dir)];
  return { q: h.q + d.q, r: h.r + d.r };
}

export function turnFacing(facing: number, cmd: TurnCmd): number {
  const f = normalizeFacing(facing);
  if (cmd === "Left") return (f + 5) % 6;
  if (cmd === "Right") return (f + 1) % 6;
  return f;
}

// Matches FiringArc::from_relative in crates/som-core/src/hex.rs.
export function relativeArc(shipFacing: number, bearing: number): FiringArcKind {
  const rel = (normalizeFacing(bearing) + 6 - normalizeFacing(shipFacing)) % 6;
  if (rel === 0) return "Bow";
  if (rel === 1 || rel === 2) return "Starboard";
  if (rel === 3) return "Aft";
  return "Port";
}

export function vectorToFacing(dx: number, dy: number): number {
  return ((Math.round((Math.atan2(dy, dx) + Math.PI / 2) / (Math.PI / 3)) % 6) + 6) % 6;
}

export function dirToRadians(dir: number): number {
  const d = HEX_DIRS[normalizeFacing(dir)];
  const p = hexToWorld(d, 1);
  return Math.atan2(p.y, p.x);
}

// Flat-top hex corner coordinates at 0°, 60°, 120°, 180°, 240°, 300°.
export function hexCorners(cx: number, cy: number, radius: number): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 180) * (60 * i);
    pts.push([Math.round(cx + radius * Math.cos(angle)), Math.round(cy + radius * Math.sin(angle))]);
  }
  return pts;
}
