import type { Hex } from "@som/protocol";

// Matches crates/som-core/src/hex.rs odd-r offset <-> axial conversion.
export function hexToOffset(h: Hex): { col: number; row: number } {
  const row = h.r;
  const col = h.q + ((h.r - (h.r & 1)) >> 1);
  return { col, row };
}

export function offsetToHex(col: number, row: number): Hex {
  const q = col - ((row - (row & 1)) >> 1);
  return { q, r: row };
}

export const SQRT3 = Math.sqrt(3);

// Pointy-top hex center in pixel world coordinates.
export function hexToWorld(h: Hex, radius: number): { x: number; y: number } {
  const x = radius * SQRT3 * (h.q + h.r / 2);
  const y = radius * 1.5 * h.r;
  return { x, y };
}

export function worldToHex(wx: number, wy: number, radius: number): Hex {
  const qf = ((SQRT3 / 3) * wx - (1 / 3) * wy) / radius;
  const rf = ((2 / 3) * wy) / radius;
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
  return { q, r };
}

export function hexDistance(a: Hex, b: Hex): number {
  const dq = a.q - b.q;
  const dr = a.r - b.r;
  return (Math.abs(dq) + Math.abs(dq + dr) + Math.abs(dr)) / 2;
}

// Direction vectors matching crates/som-core/src/hex.rs (0=E, 1=NE, 2=NW, 3=W, 4=SW, 5=SE)
export const HEX_DIRS: ReadonlyArray<Hex> = [
  { q: 1, r: 0 },
  { q: 1, r: -1 },
  { q: 0, r: -1 },
  { q: -1, r: 0 },
  { q: -1, r: 1 },
  { q: 0, r: 1 },
];

export function dirToRadians(dir: number): number {
  const d = HEX_DIRS[((dir % 6) + 6) % 6];
  const p = hexToWorld(d, 1);
  return Math.atan2(p.y, p.x);
}

export function hexCorners(cx: number, cy: number, radius: number): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 180) * (60 * i - 30);
    pts.push([Math.round(cx + radius * Math.cos(angle)), Math.round(cy + radius * Math.sin(angle))]);
  }
  return pts;
}
