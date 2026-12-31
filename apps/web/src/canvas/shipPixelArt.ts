import type {
  MainTurretState,
  SecondaryBatterySideState,
  SecondaryStance,
  ShipClass,
  TorpedoMountState,
} from "@som/protocol";
import type { TranslationDict } from "../i18n";
import { PALETTE } from "./palette";

export type PixelFactionTint = "blue" | "red" | "merchant" | "ghost";

export interface PixelSurface {
  readonly width: number;
  readonly height: number;
  px(x: number, y: number, w: number, h: number, color: string): void;
}

export function canvasPixelSurface(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): PixelSurface {
  return {
    width,
    height,
    px(x: number, y: number, w: number, h: number, color: string) {
      const rx = Math.round(x);
      const ry = Math.round(y);
      const rw = Math.round(w);
      const rh = Math.round(h);
      if (rw <= 0 || rh <= 0) return;
      ctx.fillStyle = color;
      ctx.fillRect(rx, ry, rw, rh);
    },
  };
}

export interface BufferPixelSurface extends PixelSurface {
  readonly pixels: string[];
  get(x: number, y: number): string;
  nonEmptyCount(): number;
  signature(): string;
}

export function createBufferPixelSurface(width: number, height: number): BufferPixelSurface {
  const pixels = new Array<string>(width * height).fill("");
  return {
    width,
    height,
    pixels,
    px(x: number, y: number, w: number, h: number, color: string) {
      const x0 = Math.max(0, Math.round(x));
      const y0 = Math.max(0, Math.round(y));
      const x1 = Math.min(width, Math.round(x + w));
      const y1 = Math.min(height, Math.round(y + h));
      for (let py = y0; py < y1; py++) {
        const rowOff = py * width;
        for (let pxX = x0; pxX < x1; pxX++) {
          pixels[rowOff + pxX] = color;
        }
      }
    },
    get(x: number, y: number) {
      if (x < 0 || y < 0 || x >= width || y >= height) return "";
      return pixels[y * width + x];
    },
    nonEmptyCount() {
      let c = 0;
      for (let i = 0; i < pixels.length; i++) {
        if (pixels[i] !== "") c++;
      }
      return c;
    },
    signature() {
      // Deterministic FNV-1a 64-bit hash over full pixel buffer
      let h1 = 0x811c9dc5;
      let h2 = 0x01000193;
      for (let i = 0; i < pixels.length; i++) {
        const s = pixels[i];
        h1 ^= s.length;
        h1 = Math.imul(h1, 0x01000193);
        for (let j = 0; j < s.length; j++) {
          const ch = s.charCodeAt(j);
          h1 ^= ch;
          h1 = Math.imul(h1, 0x01000193);
          h2 ^= ch + (i & 0xff);
          h2 = Math.imul(h2, 0x85ebca6b);
        }
        h2 ^= 0x9e3779b9;
        h2 = Math.imul(h2, 0xc2b2ae35);
      }
      return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
    },
  };
}

export type DeckStyle =
  | "teak"
  | "km_teak"
  | "ijn_linoleum"
  | "steel"
  | "flight_wood"
  | "merchant";

export type BridgeStyle =
  | "queen_anne"
  | "pagoda"
  | "cage"
  | "tripod"
  | "km_tower"
  | "mn_tower"
  | "compact"
  | "carrier_flush"
  | "carrier_hosho"
  | "carrier_gantry"
  | "merchant_kingpost";

export type BowStyle = "standard" | "clipper" | "spoon" | "blunt" | "flared";

export interface FunnelSpec {
  x: number;
  w: number;
  h: number;
  raked?: boolean;
  capColor?: string;
  yOffset?: number;
  horizontal?: boolean;
}

export interface TurretStationSpec {
  x: number;
  yOffset?: number; // relative to centerline in 96x30 plan view
  barrels: number;
  superfiring?: boolean;
  mount?: "Fore" | "Midship" | "Aft" | "PortWing" | "StarboardWing";
}

export interface HullPixelSpec {
  id: string;
  shipClass: ShipClass;
  nation: string;
  sternX: number;
  bowX: number;
  halfBeam: number;
  hullHeight: number; // side profile freeboard height (px on 96x24)
  forecastleRatio: number; // fraction from stern where forecastle steps up (1.0 = flush deck)
  forecastleStep?: number; // height added forward of break
  bowStyle: BowStyle;
  deckStyle: DeckStyle;
  bridgeStyle: BridgeStyle;
  bridgeX: number; // front edge or center anchor in 96-wide frame
  bridgeW: number;
  bridgeH: number;
  superX0: number;
  superX1: number;
  superHalf: number;
  funnels: FunnelSpec[];
  aftMastX?: number;
  aftMastStyle?: "tripod" | "cage" | "pole" | "kingpost";
  catapultX?: number;
  hangarX0?: number;
  hangarX1?: number;
  hasBulge?: boolean;
  dazzleSide?: boolean;
  hullColor?: string;
  turretStations: TurretStationSpec[];
  torpOffsets?: Array<{ x: number; side: "center" | "port" | "stbd" }>;
  islandSpec?: { x0: number; x1: number; side: "port" | "stbd" };
  flightDeckX0?: number;
  flightDeckX1?: number;
  deckStripe?: "center_dash" | "hosho_landing" | "langley_box";
}

export interface ShipPlanHitbox {
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  action?: "torpedo" | "secondary";
}

// ---------------------------------------------------------------------------
// Explicit historical recognition specs for ALL 27 hulls in data/hulls.toml
// Normalized to 96-wide coordinate frame: stern left, bow right (East = 0°).
// ---------------------------------------------------------------------------
export const HULL_PIXEL_SPECS: Record<string, HullPixelSpec> = {
  // ---- Battleships (BB) ----
  bb_queen_elizabeth: {
    id: "bb_queen_elizabeth",
    shipClass: "BB",
    nation: "RN",
    sternX: 6,
    bowX: 89,
    halfBeam: 8.2,
    hullHeight: 5,
    forecastleRatio: 0.62,
    forecastleStep: 1,
    bowStyle: "standard",
    deckStyle: "teak",
    bridgeStyle: "queen_anne",
    bridgeX: 53,
    bridgeW: 9,
    bridgeH: 9,
    superX0: 27,
    superX1: 61,
    superHalf: 4.5,
    funnels: [{ x: 45, w: 6, h: 7, capColor: "#1C2733" }],
    aftMastX: 32,
    aftMastStyle: "tripod",
    catapultX: 38,
    hasBulge: true,
    hullColor: "#6B7F8F",
    turretStations: [
      { x: 76, barrels: 2, mount: "Fore" },
      { x: 69, barrels: 2, superfiring: true, mount: "Fore" },
      { x: 24, barrels: 2, superfiring: true, mount: "Aft" },
      { x: 16, barrels: 2, mount: "Aft" },
    ],
  },
  bb_nagato: {
    id: "bb_nagato",
    shipClass: "BB",
    nation: "IJN",
    sternX: 5,
    bowX: 90,
    halfBeam: 8.2,
    hullHeight: 5,
    forecastleRatio: 0.6,
    forecastleStep: 1,
    bowStyle: "clipper",
    deckStyle: "teak",
    bridgeStyle: "pagoda",
    bridgeX: 55,
    bridgeW: 8,
    bridgeH: 11,
    superX0: 27,
    superX1: 62,
    superHalf: 4.4,
    funnels: [{ x: 45, w: 5, h: 8, raked: true, capColor: "#1A222B" }],
    aftMastX: 33,
    aftMastStyle: "tripod",
    catapultX: 38,
    hasBulge: true,
    hullColor: "#5F6F7C",
    turretStations: [
      { x: 77, barrels: 2, mount: "Fore" },
      { x: 70, barrels: 2, superfiring: true, mount: "Fore" },
      { x: 24, barrels: 2, superfiring: true, mount: "Aft" },
      { x: 16, barrels: 2, mount: "Aft" },
    ],
    torpOffsets: [
      { x: 66, side: "port" },
      { x: 66, side: "stbd" },
    ],
  },
  bb_colorado: {
    id: "bb_colorado",
    shipClass: "BB",
    nation: "USN",
    sternX: 6,
    bowX: 88,
    halfBeam: 8.5,
    hullHeight: 5,
    forecastleRatio: 0.62,
    forecastleStep: 1,
    bowStyle: "standard",
    deckStyle: "teak",
    bridgeStyle: "cage",
    bridgeX: 56,
    bridgeW: 5,
    bridgeH: 10,
    superX0: 28,
    superX1: 60,
    superHalf: 4.6,
    funnels: [
      { x: 49, w: 3, h: 7, capColor: "#232F3B" },
      { x: 43, w: 3, h: 7, capColor: "#232F3B" },
    ],
    aftMastX: 34,
    aftMastStyle: "cage",
    catapultX: 11,
    hasBulge: true,
    hullColor: "#637689",
    turretStations: [
      { x: 76, barrels: 2, mount: "Fore" },
      { x: 68, barrels: 2, superfiring: true, mount: "Fore" },
      { x: 25, barrels: 2, superfiring: true, mount: "Aft" },
      { x: 17, barrels: 2, mount: "Aft" },
    ],
  },

  // ---- Battlecruisers (BC) ----
  bc_renown: {
    id: "bc_renown",
    shipClass: "BC",
    nation: "RN",
    sternX: 4,
    bowX: 90,
    halfBeam: 7.2,
    hullHeight: 4,
    forecastleRatio: 0.58,
    forecastleStep: 1,
    bowStyle: "standard",
    deckStyle: "teak",
    bridgeStyle: "queen_anne",
    bridgeX: 55,
    bridgeW: 7,
    bridgeH: 8,
    superX0: 26,
    superX1: 62,
    superHalf: 3.8,
    funnels: [
      { x: 47, w: 4, h: 6, capColor: "#1D2834" },
      { x: 40, w: 4, h: 5, capColor: "#1D2834" },
    ],
    aftMastX: 27,
    aftMastStyle: "tripod",
    hangarX0: 31,
    hangarX1: 37,
    catapultX: 33,
    hullColor: "#708392",
    turretStations: [
      { x: 77, barrels: 2, mount: "Fore" },
      { x: 69, barrels: 2, superfiring: true, mount: "Fore" },
      { x: 18, barrels: 2, mount: "Aft" },
    ],
    torpOffsets: [
      { x: 65, side: "port" },
      { x: 65, side: "stbd" },
    ],
  },
  bc_hood: {
    id: "bc_hood",
    shipClass: "BC",
    nation: "RN",
    sternX: 2,
    bowX: 93,
    halfBeam: 7.6,
    hullHeight: 4,
    forecastleRatio: 0.56,
    forecastleStep: 1,
    bowStyle: "flared",
    deckStyle: "teak",
    bridgeStyle: "tripod",
    bridgeX: 57,
    bridgeW: 6,
    bridgeH: 8,
    superX0: 28,
    superX1: 63,
    superHalf: 3.9,
    funnels: [
      { x: 49, w: 5, h: 6, capColor: "#1C2733" },
      { x: 41, w: 5, h: 6, capColor: "#1C2733" },
    ],
    aftMastX: 31,
    aftMastStyle: "tripod",
    hasBulge: true,
    hullColor: "#6A7E8D",
    turretStations: [
      { x: 80, barrels: 2, mount: "Fore" },
      { x: 72, barrels: 2, superfiring: true, mount: "Fore" },
      { x: 22, barrels: 2, superfiring: true, mount: "Aft" },
      { x: 14, barrels: 2, mount: "Aft" },
    ],
    torpOffsets: [
      { x: 35, side: "port" },
      { x: 35, side: "stbd" },
    ],
  },
  bc_kongo: {
    id: "bc_kongo",
    shipClass: "BC",
    nation: "IJN",
    sternX: 5,
    bowX: 90,
    halfBeam: 7.0,
    hullHeight: 4,
    forecastleRatio: 0.58,
    forecastleStep: 1,
    bowStyle: "clipper",
    deckStyle: "teak",
    bridgeStyle: "pagoda",
    bridgeX: 57,
    bridgeW: 6,
    bridgeH: 10,
    superX0: 32,
    superX1: 62,
    superHalf: 3.6,
    funnels: [
      { x: 49, w: 4, h: 7, capColor: "#1A222B" },
      { x: 42, w: 4, h: 6, capColor: "#1A222B" },
    ],
    aftMastX: 34,
    aftMastStyle: "tripod",
    catapultX: 21,
    hasBulge: true,
    hullColor: "#5C6D79",
    turretStations: [
      { x: 78, barrels: 2, mount: "Fore" },
      { x: 70, barrels: 2, superfiring: true, mount: "Fore" },
      { x: 27, barrels: 2, mount: "Midship" },
      { x: 15, barrels: 2, mount: "Aft" },
    ],
    torpOffsets: [
      { x: 65, side: "port" },
      { x: 65, side: "stbd" },
    ],
  },
  bc_deutschland: {
    id: "bc_deutschland",
    shipClass: "BC",
    nation: "KM",
    sternX: 11,
    bowX: 84,
    halfBeam: 6.4,
    hullHeight: 4,
    forecastleRatio: 0.56,
    forecastleStep: 1,
    bowStyle: "standard",
    deckStyle: "km_teak",
    bridgeStyle: "km_tower",
    bridgeX: 55,
    bridgeW: 5,
    bridgeH: 9,
    superX0: 29,
    superX1: 60,
    superHalf: 3.4,
    funnels: [{ x: 45, w: 5, h: 6, capColor: "#CBD7DF" }],
    aftMastX: 31,
    aftMastStyle: "pole",
    catapultX: 37,
    hullColor: "#788894",
    turretStations: [
      { x: 71, barrels: 3, mount: "Fore" },
      { x: 22, barrels: 3, mount: "Aft" },
    ],
    torpOffsets: [
      { x: 15, side: "port" },
      { x: 15, side: "stbd" },
    ],
  },
  bc_dunkerque: {
    id: "bc_dunkerque",
    shipClass: "BC",
    nation: "MN",
    sternX: 5,
    bowX: 90,
    halfBeam: 7.4,
    hullHeight: 5,
    forecastleRatio: 0.68,
    forecastleStep: 1,
    bowStyle: "flared",
    deckStyle: "teak",
    bridgeStyle: "mn_tower",
    bridgeX: 53,
    bridgeW: 6,
    bridgeH: 9,
    superX0: 19,
    superX1: 58,
    superHalf: 3.9,
    funnels: [{ x: 44, w: 5, h: 7, capColor: "#232F3B" }],
    aftMastX: 31,
    aftMastStyle: "pole",
    hangarX0: 17,
    hangarX1: 23,
    catapultX: 12,
    hasBulge: true,
    hullColor: "#6B7E8C",
    turretStations: [
      { x: 76, barrels: 4, mount: "Fore" },
      { x: 65, barrels: 4, superfiring: true, mount: "Fore" },
    ],
  },

  // ---- Heavy Cruisers (CA) ----
  ca_county: {
    id: "ca_county",
    shipClass: "CA",
    nation: "RN",
    sternX: 8,
    bowX: 87,
    halfBeam: 5.8,
    hullHeight: 5,
    forecastleRatio: 1.0,
    bowStyle: "standard",
    deckStyle: "teak",
    bridgeStyle: "queen_anne",
    bridgeX: 57,
    bridgeW: 5,
    bridgeH: 6,
    superX0: 30,
    superX1: 61,
    superHalf: 3.1,
    funnels: [
      { x: 50, w: 3, h: 7, raked: true, capColor: "#1B2530" },
      { x: 44, w: 3, h: 7, raked: true, capColor: "#1B2530" },
      { x: 38, w: 3, h: 6, raked: true, capColor: "#1B2530" },
    ],
    aftMastX: 28,
    aftMastStyle: "tripod",
    catapultX: 32,
    hullColor: "#758896",
    turretStations: [
      { x: 75, barrels: 2, mount: "Fore" },
      { x: 68, barrels: 2, superfiring: true, mount: "Fore" },
      { x: 22, barrels: 2, superfiring: true, mount: "Aft" },
      { x: 15, barrels: 2, mount: "Aft" },
    ],
    torpOffsets: [
      { x: 34, side: "port" },
      { x: 34, side: "stbd" },
    ],
  },
  ca_myoko: {
    id: "ca_myoko",
    shipClass: "CA",
    nation: "IJN",
    sternX: 7,
    bowX: 88,
    halfBeam: 5.8,
    hullHeight: 4,
    forecastleRatio: 0.55,
    forecastleStep: 1,
    bowStyle: "clipper",
    deckStyle: "ijn_linoleum",
    bridgeStyle: "compact",
    bridgeX: 55,
    bridgeW: 5,
    bridgeH: 8,
    superX0: 30,
    superX1: 60,
    superHalf: 3.0,
    funnels: [
      { x: 47, w: 5, h: 7, raked: true, capColor: "#1B222A" },
      { x: 39, w: 3, h: 6, raked: true, capColor: "#1B222A" },
    ],
    aftMastX: 28,
    aftMastStyle: "tripod",
    catapultX: 32,
    hullColor: "#63727E",
    turretStations: [
      { x: 77, barrels: 2, mount: "Fore" },
      { x: 71, barrels: 2, superfiring: true, mount: "Fore" },
      { x: 64, barrels: 2, mount: "Midship" },
      { x: 23, barrels: 2, superfiring: true, mount: "Aft" },
      { x: 16, barrels: 2, mount: "Aft" },
    ],
    torpOffsets: [
      { x: 37, side: "port" },
      { x: 31, side: "port" },
      { x: 37, side: "stbd" },
      { x: 31, side: "stbd" },
    ],
  },
  ca_northampton: {
    id: "ca_northampton",
    shipClass: "CA",
    nation: "USN",
    sternX: 8,
    bowX: 86,
    halfBeam: 5.6,
    hullHeight: 4,
    forecastleRatio: 0.46,
    forecastleStep: 1,
    bowStyle: "standard",
    deckStyle: "steel",
    bridgeStyle: "tripod",
    bridgeX: 56,
    bridgeW: 4,
    bridgeH: 7,
    superX0: 31,
    superX1: 59,
    superHalf: 3.0,
    funnels: [
      { x: 50, w: 3, h: 6, capColor: "#24313D" },
      { x: 38, w: 3, h: 6, capColor: "#24313D" },
    ],
    aftMastX: 32,
    aftMastStyle: "tripod",
    hangarX0: 42,
    hangarX1: 47,
    catapultX: 44,
    hullColor: "#687C8F",
    turretStations: [
      { x: 74, barrels: 3, mount: "Fore" },
      { x: 66, barrels: 3, superfiring: true, mount: "Fore" },
      { x: 21, barrels: 3, mount: "Aft" },
    ],
    torpOffsets: [
      { x: 48, side: "port" },
      { x: 48, side: "stbd" },
    ],
  },
  ca_hipper: {
    id: "ca_hipper",
    shipClass: "CA",
    nation: "KM",
    sternX: 7,
    bowX: 88,
    halfBeam: 6.0,
    hullHeight: 4,
    forecastleRatio: 0.52,
    forecastleStep: 1,
    bowStyle: "clipper",
    deckStyle: "km_teak",
    bridgeStyle: "km_tower",
    bridgeX: 56,
    bridgeW: 5,
    bridgeH: 8,
    superX0: 30,
    superX1: 60,
    superHalf: 3.1,
    funnels: [{ x: 46, w: 5, h: 7, raked: true, capColor: "#CBD7DF" }],
    aftMastX: 32,
    aftMastStyle: "tripod",
    catapultX: 38,
    hullColor: "#788894",
    turretStations: [
      { x: 76, barrels: 2, mount: "Fore" },
      { x: 68, barrels: 2, superfiring: true, mount: "Fore" },
      { x: 23, barrels: 2, superfiring: true, mount: "Aft" },
      { x: 15, barrels: 2, mount: "Aft" },
    ],
    torpOffsets: [
      { x: 41, side: "port" },
      { x: 34, side: "port" },
      { x: 41, side: "stbd" },
      { x: 34, side: "stbd" },
    ],
  },
  ca_algerie: {
    id: "ca_algerie",
    shipClass: "CA",
    nation: "MN",
    sternX: 8,
    bowX: 87,
    halfBeam: 5.8,
    hullHeight: 4,
    forecastleRatio: 1.0,
    bowStyle: "flared",
    deckStyle: "steel",
    bridgeStyle: "mn_tower",
    bridgeX: 55,
    bridgeW: 5,
    bridgeH: 8,
    superX0: 29,
    superX1: 59,
    superHalf: 3.0,
    funnels: [{ x: 45, w: 5, h: 7, capColor: "#232E39" }],
    aftMastX: 30,
    aftMastStyle: "pole",
    catapultX: 36,
    hullColor: "#6E8190",
    turretStations: [
      { x: 75, barrels: 2, mount: "Fore" },
      { x: 67, barrels: 2, superfiring: true, mount: "Fore" },
      { x: 22, barrels: 2, superfiring: true, mount: "Aft" },
      { x: 15, barrels: 2, mount: "Aft" },
    ],
    torpOffsets: [
      { x: 40, side: "port" },
      { x: 40, side: "stbd" },
    ],
  },

  // ---- Light Cruisers (CL) ----
  cl_emerald: {
    id: "cl_emerald",
    shipClass: "CL",
    nation: "RN",
    sternX: 9,
    bowX: 86,
    halfBeam: 4.6,
    hullHeight: 4,
    forecastleRatio: 0.42,
    forecastleStep: 1,
    bowStyle: "standard",
    deckStyle: "steel",
    bridgeStyle: "compact",
    bridgeX: 62,
    bridgeW: 4,
    bridgeH: 6,
    superX0: 39,
    superX1: 65,
    superHalf: 2.5,
    funnels: [
      { x: 59, w: 2, h: 6, capColor: "#1D2630" },
      { x: 54, w: 2, h: 6, capColor: "#1D2630" },
      { x: 42, w: 3, h: 6, capColor: "#1D2630" },
    ],
    aftMastX: 30,
    aftMastStyle: "pole",
    catapultX: 48,
    hullColor: "#798B98",
    turretStations: [
      { x: 76, barrels: 1, mount: "Fore" },
      { x: 70, barrels: 1, superfiring: true, mount: "Fore" },
      { x: 52, yOffset: -3, barrels: 1, mount: "PortWing" },
      { x: 52, yOffset: 3, barrels: 1, mount: "StarboardWing" },
      { x: 35, barrels: 1, mount: "Midship" },
      { x: 23, barrels: 1, superfiring: true, mount: "Aft" },
      { x: 17, barrels: 1, mount: "Aft" },
    ],
    torpOffsets: [
      { x: 39, side: "port" },
      { x: 31, side: "port" },
      { x: 39, side: "stbd" },
      { x: 31, side: "stbd" },
    ],
  },
  cl_sendai: {
    id: "cl_sendai",
    shipClass: "CL",
    nation: "IJN",
    sternX: 10,
    bowX: 85,
    halfBeam: 4.5,
    hullHeight: 3,
    forecastleRatio: 0.38,
    forecastleStep: 1,
    bowStyle: "spoon",
    deckStyle: "ijn_linoleum",
    bridgeStyle: "compact",
    bridgeX: 62,
    bridgeW: 4,
    bridgeH: 6,
    superX0: 36,
    superX1: 65,
    superHalf: 2.3,
    funnels: [
      { x: 56, w: 2, h: 6, capColor: "#192028" },
      { x: 50, w: 2, h: 6, capColor: "#192028" },
      { x: 44, w: 2, h: 6, capColor: "#192028" },
      { x: 38, w: 2, h: 5, capColor: "#192028" },
    ],
    aftMastX: 29,
    aftMastStyle: "pole",
    catapultX: 23,
    hullColor: "#63727E",
    turretStations: [
      { x: 76, barrels: 1, mount: "Fore" },
      { x: 70, barrels: 1, mount: "Fore" },
      { x: 61, barrels: 1, mount: "Midship" },
      { x: 33, barrels: 1, mount: "Midship" },
      { x: 26, barrels: 1, mount: "Aft" },
      { x: 20, barrels: 1, mount: "Aft" },
      { x: 14, barrels: 1, mount: "Aft" },
    ],
    torpOffsets: [
      { x: 47, side: "port" },
      { x: 35, side: "port" },
      { x: 47, side: "stbd" },
      { x: 35, side: "stbd" },
    ],
  },
  cl_omaha: {
    id: "cl_omaha",
    shipClass: "CL",
    nation: "USN",
    sternX: 9,
    bowX: 86,
    halfBeam: 4.8,
    hullHeight: 4,
    forecastleRatio: 1.0,
    bowStyle: "standard",
    deckStyle: "steel",
    bridgeStyle: "tripod",
    bridgeX: 59,
    bridgeW: 4,
    bridgeH: 7,
    superX0: 36,
    superX1: 63,
    superHalf: 2.5,
    funnels: [
      { x: 55, w: 2, h: 6, raked: true, capColor: "#24313D" },
      { x: 50, w: 2, h: 6, raked: true, capColor: "#24313D" },
      { x: 43, w: 2, h: 6, raked: true, capColor: "#24313D" },
      { x: 38, w: 2, h: 6, raked: true, capColor: "#24313D" },
    ],
    aftMastX: 33,
    aftMastStyle: "tripod",
    catapultX: 25,
    hullColor: "#6B8093",
    turretStations: [
      { x: 75, barrels: 2, mount: "Fore" },
      { x: 66, yOffset: -3.5, barrels: 1, mount: "PortWing" },
      { x: 66, yOffset: 3.5, barrels: 1, mount: "StarboardWing" },
      { x: 28, yOffset: -3.5, barrels: 1, mount: "PortWing" },
      { x: 28, yOffset: 3.5, barrels: 1, mount: "StarboardWing" },
      { x: 19, barrels: 2, mount: "Aft" },
    ],
    torpOffsets: [
      { x: 34, side: "port" },
      { x: 34, side: "stbd" },
    ],
  },
  cl_konigsberg: {
    id: "cl_konigsberg",
    shipClass: "CL",
    nation: "KM",
    sternX: 10,
    bowX: 85,
    halfBeam: 4.8,
    hullHeight: 3,
    forecastleRatio: 0.45,
    forecastleStep: 1,
    bowStyle: "clipper",
    deckStyle: "km_teak",
    bridgeStyle: "km_tower",
    bridgeX: 59,
    bridgeW: 4,
    bridgeH: 7,
    superX0: 38,
    superX1: 63,
    superHalf: 2.4,
    funnels: [
      { x: 51, w: 3, h: 6, capColor: "#CBD7DF" },
      { x: 43, w: 3, h: 6, capColor: "#CBD7DF" },
    ],
    aftMastX: 31,
    aftMastStyle: "pole",
    catapultX: 36,
    hullColor: "#788894",
    turretStations: [
      { x: 73, barrels: 3, mount: "Fore" },
      // Historically staggered port/starboard aft triple turrets
      { x: 25, yOffset: -1.5, barrels: 3, superfiring: true, mount: "Aft" },
      { x: 17, yOffset: 1.5, barrels: 3, mount: "Aft" },
    ],
    torpOffsets: [
      { x: 47, side: "port" },
      { x: 39, side: "port" },
      { x: 47, side: "stbd" },
      { x: 39, side: "stbd" },
    ],
  },
  cl_duguay_trouin: {
    id: "cl_duguay_trouin",
    shipClass: "CL",
    nation: "MN",
    sternX: 10,
    bowX: 85,
    halfBeam: 4.8,
    hullHeight: 4,
    forecastleRatio: 0.48,
    forecastleStep: 1,
    bowStyle: "flared",
    deckStyle: "steel",
    bridgeStyle: "tripod",
    bridgeX: 57,
    bridgeW: 4,
    bridgeH: 7,
    superX0: 36,
    superX1: 61,
    superHalf: 2.4,
    funnels: [
      { x: 49, w: 3, h: 6, raked: true, capColor: "#24303B" },
      { x: 41, w: 3, h: 6, raked: true, capColor: "#24303B" },
    ],
    aftMastX: 33,
    aftMastStyle: "pole",
    catapultX: 13,
    hullColor: "#708391",
    turretStations: [
      { x: 75, barrels: 2, mount: "Fore" },
      { x: 68, barrels: 2, superfiring: true, mount: "Fore" },
      { x: 26, barrels: 2, superfiring: true, mount: "Aft" },
      { x: 19, barrels: 2, mount: "Aft" },
    ],
    torpOffsets: [
      { x: 46, side: "port" },
      { x: 38, side: "port" },
      { x: 46, side: "stbd" },
      { x: 38, side: "stbd" },
    ],
  },

  // ---- Destroyers (DD) ----
  dd_v_and_w: {
    id: "dd_v_and_w",
    shipClass: "DD",
    nation: "RN",
    sternX: 15,
    bowX: 80,
    halfBeam: 3.4,
    hullHeight: 3,
    forecastleRatio: 0.38,
    forecastleStep: 1,
    bowStyle: "standard",
    deckStyle: "steel",
    bridgeStyle: "compact",
    bridgeX: 58,
    bridgeW: 3,
    bridgeH: 4,
    superX0: 44,
    superX1: 61,
    superHalf: 1.8,
    funnels: [
      { x: 53, w: 2, h: 5, capColor: "#1D2730" },
      { x: 47, w: 4, h: 4, capColor: "#1D2730" },
    ],
    aftMastX: 30,
    aftMastStyle: "pole",
    hullColor: "#7C8E9B",
    turretStations: [
      { x: 72, barrels: 1, mount: "Fore" },
      { x: 66, barrels: 1, superfiring: true, mount: "Fore" },
      { x: 26, barrels: 1, superfiring: true, mount: "Aft" },
      { x: 20, barrels: 1, mount: "Aft" },
    ],
    torpOffsets: [
      { x: 40, side: "center" },
      { x: 34, side: "center" },
    ],
  },
  dd_fubuki: {
    id: "dd_fubuki",
    shipClass: "DD",
    nation: "IJN",
    sternX: 14,
    bowX: 81,
    halfBeam: 3.6,
    hullHeight: 3,
    forecastleRatio: 0.36,
    forecastleStep: 1,
    bowStyle: "flared",
    deckStyle: "ijn_linoleum",
    bridgeStyle: "compact",
    bridgeX: 59,
    bridgeW: 4,
    bridgeH: 5,
    superX0: 41,
    superX1: 63,
    superHalf: 1.9,
    funnels: [
      { x: 53, w: 3, h: 5, raked: true, capColor: "#1B2229" },
      { x: 44, w: 3, h: 5, raked: true, capColor: "#1B2229" },
    ],
    aftMastX: 29,
    aftMastStyle: "pole",
    hullColor: "#63727E",
    turretStations: [
      { x: 71, barrels: 2, mount: "Fore" },
      { x: 24, barrels: 2, superfiring: true, mount: "Aft" },
      { x: 18, barrels: 2, mount: "Aft" },
    ],
    torpOffsets: [
      { x: 48, side: "center" },
      { x: 37, side: "center" },
      { x: 31, side: "center" },
    ],
  },
  dd_shimakaze: {
    id: "dd_shimakaze",
    shipClass: "DD",
    nation: "IJN",
    sternX: 11,
    bowX: 84,
    halfBeam: 3.9,
    hullHeight: 3,
    forecastleRatio: 0.39,
    forecastleStep: 1,
    bowStyle: "flared",
    deckStyle: "ijn_linoleum",
    bridgeStyle: "tripod",
    bridgeX: 61,
    bridgeW: 4,
    bridgeH: 6,
    superX0: 36,
    superX1: 65,
    superHalf: 2.0,
    funnels: [
      { x: 54, w: 5, h: 6, raked: true, capColor: "#171E25" },
      { x: 42, w: 2, h: 5, raked: true, capColor: "#171E25" },
    ],
    aftMastX: 28,
    aftMastStyle: "tripod",
    hullColor: "#5E6F7C",
    turretStations: [
      { x: 74, barrels: 2, mount: "Fore" },
      { x: 23, barrels: 2, superfiring: true, mount: "Aft" },
      { x: 16, barrels: 2, mount: "Aft" },
    ],
    torpOffsets: [
      { x: 48, side: "center" },
      { x: 37, side: "center" },
      { x: 31, side: "center" },
    ],
  },
  dd_clemson: {
    id: "dd_clemson",
    shipClass: "DD",
    nation: "USN",
    sternX: 15,
    bowX: 80,
    halfBeam: 3.2,
    hullHeight: 3,
    forecastleRatio: 1.0,
    bowStyle: "standard",
    deckStyle: "steel",
    bridgeStyle: "compact",
    bridgeX: 62,
    bridgeW: 3,
    bridgeH: 4,
    superX0: 40,
    superX1: 65,
    superHalf: 1.6,
    funnels: [
      { x: 57, w: 2, h: 5, raked: true, capColor: "#24313D" },
      { x: 52, w: 2, h: 5, raked: true, capColor: "#24313D" },
      { x: 47, w: 2, h: 5, raked: true, capColor: "#24313D" },
      { x: 42, w: 2, h: 5, raked: true, capColor: "#24313D" },
    ],
    aftMastX: 27,
    aftMastStyle: "pole",
    hullColor: "#6D8294",
    turretStations: [
      { x: 72, barrels: 1, mount: "Fore" },
      { x: 49, yOffset: -2.2, barrels: 1, mount: "Midship" },
      { x: 49, yOffset: 2.2, barrels: 1, mount: "Midship" },
      { x: 21, barrels: 1, mount: "Aft" },
    ],
    torpOffsets: [
      { x: 36, side: "port" },
      { x: 30, side: "port" },
      { x: 36, side: "stbd" },
      { x: 30, side: "stbd" },
    ],
  },
  dd_raubtier: {
    id: "dd_raubtier",
    shipClass: "DD",
    nation: "KM",
    sternX: 16,
    bowX: 79,
    halfBeam: 3.1,
    hullHeight: 3,
    forecastleRatio: 0.34,
    forecastleStep: 1,
    bowStyle: "standard",
    deckStyle: "steel",
    bridgeStyle: "compact",
    bridgeX: 59,
    bridgeW: 3,
    bridgeH: 4,
    superX0: 44,
    superX1: 62,
    superHalf: 1.6,
    funnels: [
      { x: 53, w: 3, h: 5, capColor: "#CBD7DF" },
      { x: 46, w: 2, h: 4, capColor: "#CBD7DF" },
    ],
    aftMastX: 30,
    aftMastStyle: "pole",
    hullColor: "#788894",
    turretStations: [
      { x: 70, barrels: 1, mount: "Fore" },
      { x: 25, barrels: 1, superfiring: true, mount: "Aft" },
      { x: 19, barrels: 1, mount: "Aft" },
    ],
    torpOffsets: [
      { x: 39, side: "center" },
      { x: 33, side: "center" },
    ],
  },
  dd_bourrasque: {
    id: "dd_bourrasque",
    shipClass: "DD",
    nation: "MN",
    sternX: 15,
    bowX: 80,
    halfBeam: 3.4,
    hullHeight: 3,
    forecastleRatio: 0.38,
    forecastleStep: 1,
    bowStyle: "flared",
    deckStyle: "steel",
    bridgeStyle: "compact",
    bridgeX: 58,
    bridgeW: 3,
    bridgeH: 4,
    superX0: 39,
    superX1: 61,
    superHalf: 1.8,
    funnels: [
      { x: 53, w: 2, h: 5, raked: true, capColor: "#24303B" },
      { x: 47, w: 2, h: 5, raked: true, capColor: "#24303B" },
      { x: 41, w: 2, h: 5, raked: true, capColor: "#24303B" },
    ],
    aftMastX: 28,
    aftMastStyle: "pole",
    hullColor: "#718493",
    turretStations: [
      { x: 72, barrels: 1, mount: "Fore" },
      { x: 66, barrels: 1, superfiring: true, mount: "Fore" },
      { x: 24, barrels: 1, superfiring: true, mount: "Aft" },
      { x: 19, barrels: 1, mount: "Aft" },
    ],
    torpOffsets: [
      { x: 35, side: "center" },
      { x: 30, side: "center" },
    ],
  },
  dd_patrol_escort: {
    id: "dd_patrol_escort",
    shipClass: "DD",
    nation: "KM",
    sternX: 22,
    bowX: 73,
    halfBeam: 3.6,
    hullHeight: 3,
    forecastleRatio: 0.48,
    forecastleStep: 1,
    bowStyle: "blunt",
    deckStyle: "steel",
    bridgeStyle: "compact",
    bridgeX: 50,
    bridgeW: 5,
    bridgeH: 5,
    superX0: 36,
    superX1: 54,
    superHalf: 2.2,
    funnels: [{ x: 43, w: 4, h: 6, capColor: "#3D4952" }],
    aftMastX: 33,
    aftMastStyle: "pole",
    hullColor: "#6B7C82",
    turretStations: [
      { x: 64, barrels: 1, mount: "Fore" },
      { x: 58, barrels: 1, superfiring: true, mount: "Fore" },
      { x: 28, barrels: 1, mount: "Aft" },
    ],
    torpOffsets: [],
  },

  // ---- Early Aircraft Carriers (CV) ----
  cv_argus: {
    id: "cv_argus",
    shipClass: "CV",
    nation: "RN",
    sternX: 8,
    bowX: 87,
    halfBeam: 7.8,
    hullHeight: 8,
    forecastleRatio: 1.0,
    bowStyle: "blunt",
    deckStyle: "flight_wood",
    bridgeStyle: "carrier_flush",
    bridgeX: 46,
    bridgeW: 0,
    bridgeH: 0,
    superX0: 10,
    superX1: 85,
    superHalf: 7.2,
    funnels: [],
    dazzleSide: true,
    hullColor: "#6B7C88",
    flightDeckX0: 10,
    flightDeckX1: 85,
    deckStripe: "center_dash",
    turretStations: [
      { x: 65, yOffset: -6.5, barrels: 1, mount: "PortWing" },
      { x: 65, yOffset: 6.5, barrels: 1, mount: "StarboardWing" },
      { x: 28, yOffset: -6.5, barrels: 1, mount: "PortWing" },
      { x: 28, yOffset: 6.5, barrels: 1, mount: "StarboardWing" },
    ],
  },
  cv_hosho: {
    id: "cv_hosho",
    shipClass: "CV",
    nation: "IJN",
    sternX: 11,
    bowX: 84,
    halfBeam: 7.2,
    hullHeight: 7,
    forecastleRatio: 1.0,
    bowStyle: "standard",
    deckStyle: "flight_wood",
    bridgeStyle: "carrier_hosho",
    bridgeX: 56,
    bridgeW: 6,
    bridgeH: 5,
    superX0: 13,
    superX1: 81,
    superHalf: 6.6,
    funnels: [
      { x: 51, w: 2, h: 2, yOffset: 6.5, horizontal: true, capColor: "#1D242C" },
      { x: 47, w: 2, h: 2, yOffset: 6.5, horizontal: true, capColor: "#1D242C" },
      { x: 43, w: 2, h: 2, yOffset: 6.5, horizontal: true, capColor: "#1D242C" },
    ],
    islandSpec: { x0: 56, x1: 62, side: "stbd" },
    hullColor: "#5E6E7B",
    flightDeckX0: 13,
    flightDeckX1: 81,
    deckStripe: "hosho_landing",
    turretStations: [
      { x: 67, yOffset: -6.0, barrels: 1, mount: "PortWing" },
      { x: 67, yOffset: 6.0, barrels: 1, mount: "StarboardWing" },
      { x: 26, yOffset: -6.0, barrels: 1, mount: "PortWing" },
      { x: 26, yOffset: 6.0, barrels: 1, mount: "StarboardWing" },
    ],
  },
  cv_langley: {
    id: "cv_langley",
    shipClass: "CV",
    nation: "USN",
    sternX: 8,
    bowX: 87,
    halfBeam: 7.6,
    hullHeight: 4,
    forecastleRatio: 1.0,
    bowStyle: "standard",
    deckStyle: "flight_wood",
    bridgeStyle: "carrier_gantry",
    bridgeX: 46,
    bridgeW: 0,
    bridgeH: 0,
    superX0: 14,
    superX1: 81,
    superHalf: 7.0,
    funnels: [
      { x: 38, w: 2, h: 3, yOffset: -6.5, horizontal: true, capColor: "#24313D" },
      { x: 34, w: 2, h: 3, yOffset: -6.5, horizontal: true, capColor: "#24313D" },
    ],
    hullColor: "#65788A",
    flightDeckX0: 14,
    flightDeckX1: 81,
    deckStripe: "langley_box",
    turretStations: [
      { x: 64, yOffset: -6.3, barrels: 1, mount: "PortWing" },
      { x: 64, yOffset: 6.3, barrels: 1, mount: "StarboardWing" },
      { x: 27, yOffset: -6.3, barrels: 1, mount: "PortWing" },
      { x: 27, yOffset: 6.3, barrels: 1, mount: "StarboardWing" },
    ],
  },

  // ---- Merchantman ----
  mc_hog_islander: {
    id: "mc_hog_islander",
    shipClass: "Merchant",
    nation: "INTL",
    sternX: 10,
    bowX: 85,
    halfBeam: 6.4,
    hullHeight: 5,
    forecastleRatio: 0.72,
    forecastleStep: 1,
    bowStyle: "blunt",
    deckStyle: "merchant",
    bridgeStyle: "merchant_kingpost",
    bridgeX: 43,
    bridgeW: 9,
    bridgeH: 5,
    superX0: 42,
    superX1: 53,
    superHalf: 5.0,
    funnels: [{ x: 46, w: 4, h: 7, capColor: "#1E262E" }],
    aftMastX: 29,
    aftMastStyle: "kingpost",
    hullColor: "#5C4940",
    turretStations: [],
  },
};

const CLASS_FALLBACK_SPECS: Record<ShipClass, HullPixelSpec> = {
  BB: HULL_PIXEL_SPECS.bb_queen_elizabeth,
  BC: HULL_PIXEL_SPECS.bc_hood,
  CA: HULL_PIXEL_SPECS.ca_county,
  CL: HULL_PIXEL_SPECS.cl_emerald,
  DD: HULL_PIXEL_SPECS.dd_v_and_w,
  CV: HULL_PIXEL_SPECS.cv_argus,
  Merchant: HULL_PIXEL_SPECS.mc_hog_islander,
};

export function getHullPixelSpec(
  hullId: string | null | undefined,
  shipClass: ShipClass,
): HullPixelSpec {
  if (hullId && HULL_PIXEL_SPECS[hullId]) {
    return HULL_PIXEL_SPECS[hullId];
  }
  return CLASS_FALLBACK_SPECS[shipClass];
}

function deckColors(style: DeckStyle, faction?: PixelFactionTint): { main: string; seam: string; ends: string } {
  if (faction === "ghost") {
    return { main: PALETTE.slate, seam: PALETTE.fog, ends: PALETTE.fog };
  }
  switch (style) {
    case "teak":
      return { main: "#C5A474", seam: "#A18153", ends: "#7A8C9B" };
    case "km_teak":
      return { main: "#D5BB91", seam: "#B0966B", ends: "#3D4B58" };
    case "ijn_linoleum":
      return { main: "#7E493B", seam: "#DDB765", ends: "#6E7E8B" };
    case "flight_wood":
      return { main: "#AE8353", seam: "#956D41", ends: "#6A7782" };
    case "merchant":
      return { main: "#9B6C4D", seam: "#7B5339", ends: "#5C4940" };
    case "steel":
    default:
      return { main: "#7B8D9B", seam: "#9EB0BD", ends: "#697B8A" };
  }
}

function factionColors(faction: PixelFactionTint): {
  body: string;
  trim: string;
  super: string;
  accent: string;
} {
  if (faction === "blue") {
    return {
      body: PALETTE.blueShip,
      trim: PALETTE.blueTrim,
      super: PALETTE.cream,
      accent: PALETTE.brassLight,
    };
  }
  if (faction === "red") {
    return {
      body: PALETTE.redShip,
      trim: PALETTE.redTrim,
      super: PALETTE.cream,
      accent: PALETTE.brass,
    };
  }
  if (faction === "merchant") {
    return {
      body: PALETTE.merchantShip,
      trim: PALETTE.merchantTrim,
      super: PALETTE.cream,
      accent: PALETTE.steel,
    };
  }
  return {
    body: PALETTE.fog,
    trim: PALETTE.slate,
    super: PALETTE.tint,
    accent: PALETTE.slate,
  };
}

function mapHullHalfBeam(spec: HullPixelSpec, x: number): number {
  const len = Math.max(1, spec.bowX - spec.sternX);
  const u = (x - spec.sternX) / len;
  if (spec.shipClass === "CV") {
    if (spec.id === "cv_langley") {
      // Exposed tapered collier hull under rectangle deck handled separately
      if (u > 0.78) return spec.halfBeam * (1 - ((u - 0.78) / 0.22) * 0.75);
      if (u < 0.14) return spec.halfBeam * (1 - ((0.14 - u) / 0.14) * 0.52);
      return spec.halfBeam;
    }
    if (u > 0.85) return spec.halfBeam * (1 - ((u - 0.85) / 0.15) * 0.48);
    if (u < 0.1) return spec.halfBeam * (1 - ((0.1 - u) / 0.1) * 0.24);
    return spec.halfBeam;
  }
  if (spec.bowStyle === "blunt") {
    if (u > 0.82) return spec.halfBeam * (1 - ((u - 0.82) / 0.18) * 0.78);
    if (u < 0.14) return spec.halfBeam * (1 - ((0.14 - u) / 0.14) * 0.5);
    return spec.halfBeam;
  }
  if (u > 0.72) {
    const t = (u - 0.72) / 0.28;
    const taper = spec.bowStyle === "flared" ? 0.88 : spec.bowStyle === "clipper" ? 0.94 : 0.92;
    return spec.halfBeam * (1 - Math.pow(t, 1.15) * taper);
  }
  if (u < 0.14) {
    const t = (0.14 - u) / 0.14;
    return spec.halfBeam * (1 - t * (spec.shipClass === "DD" ? 0.44 : 0.34));
  }
  return spec.halfBeam;
}

// ---------------------------------------------------------------------------
// 1. Tactical Map 32x32 Top-Down Pixel Sprite (East-facing, facing=0)
// ---------------------------------------------------------------------------
export function drawMapShipPixelSprite(
  surface: PixelSurface,
  opts: {
    shipClass: ShipClass;
    hullId?: string | null;
    faction: PixelFactionTint;
  },
): void {
  const { width, height } = surface;
  const spec = getHullPixelSpec(opts.hullId, opts.shipClass);
  const fpal = factionColors(opts.faction);
  const dpal = deckColors(spec.deckStyle, opts.faction);
  const cy = Math.floor(height / 2);

  // Scale normalized 96-wide coordinates into 32x32 grid with crisp margins
  const sx = (x96: number) => Math.round((x96 / 95) * (width - 4) + 2);
  const xStart = Math.max(1, sx(spec.sternX));
  const xEnd = Math.min(width - 2, sx(spec.bowX));
  const maxHalfPx = Math.max(2, Math.round((spec.halfBeam / 8.8) * (height * 0.21)));

  // Optional bow wave foam pixels (subtle bright wake at bow shoulders)
  if (opts.faction !== "ghost") {
    const bowPx = Math.min(width - 1, xEnd + 1);
    surface.px(bowPx, cy, 1, 1, "#E9F6FF");
    surface.px(Math.max(0, xEnd - 1), cy - 2, 1, 1, "#B8E6FF");
    surface.px(Math.max(0, xEnd - 1), cy + 2, 1, 1, "#B8E6FF");
  }

  // Pass 1: 1px ink outline silhouette
  for (let x = xStart; x <= xEnd; x++) {
    const x96 = ((x - 2) / (width - 4)) * 95;
    const hb = Math.max(1, Math.round((mapHullHalfBeam(spec, x96) / Math.max(1, spec.halfBeam)) * maxHalfPx));
    surface.px(x - 1, cy - hb - 1, 3, hb * 2 + 3, PALETTE.ink);
  }

  // Pass 2: Hull body + faction recognition rim + historical deck interior
  for (let x = xStart; x <= xEnd; x++) {
    const x96 = ((x - 2) / (width - 4)) * 95;
    const u = (x96 - spec.sternX) / Math.max(1, spec.bowX - spec.sternX);
    const hb = Math.max(1, Math.round((mapHullHalfBeam(spec, x96) / Math.max(1, spec.halfBeam)) * maxHalfPx));
    const y0 = cy - hb;
    const h = hb * 2 + 1;

    // Outer hull tint carries clear faction color (blue/red/merchant)
    surface.px(x, y0, 1, h, fpal.trim);
    if (h >= 3) {
      let innerDeck = fpal.body;
      if (spec.deckStyle === "flight_wood" && opts.faction !== "ghost") {
        innerDeck = dpal.main;
      } else if (spec.deckStyle === "km_teak" && opts.faction !== "ghost" && (u < 0.2 || u > 0.78)) {
        innerDeck = dpal.ends;
      } else if (spec.deckStyle === "ijn_linoleum" && opts.faction !== "ghost" && u > 0.14 && u < 0.75) {
        innerDeck = dpal.main;
      } else if (spec.deckStyle === "merchant" && opts.faction !== "ghost") {
        innerDeck = dpal.main;
      } else if ((spec.deckStyle === "teak" || spec.deckStyle === "km_teak") && opts.faction !== "ghost" && h >= 5) {
        // Blend deck tint on wide capital ships for crisp top-down contrast
        innerDeck = opts.faction === "blue" ? "#C9DAE8" : "#E8C9C3";
      }
      surface.px(x, y0 + 1, 1, h - 2, innerDeck);
    }
  }

  if (spec.shipClass === "CV") {
    const dx0 = Math.max(xStart, sx(spec.flightDeckX0 ?? spec.sternX + 2));
    const dx1 = Math.min(xEnd, sx(spec.flightDeckX1 ?? spec.bowX - 2));
    const fHalf = Math.max(3, maxHalfPx - (spec.id === "cv_hosho" ? 1 : 0));
    surface.px(dx0 - 1, cy - fHalf - 1, dx1 - dx0 + 3, fHalf * 2 + 3, PALETTE.ink);
    surface.px(dx0, cy - fHalf, dx1 - dx0 + 1, fHalf * 2 + 1, opts.faction === "ghost" ? PALETTE.slate : dpal.main);
    // Faction border stripe on bow/stern of flight deck for instant side clarity
    surface.px(dx0, cy - fHalf, 1, fHalf * 2 + 1, fpal.trim);
    surface.px(dx1, cy - fHalf, 1, fHalf * 2 + 1, fpal.trim);
    for (let x = dx0 + 2; x < dx1 - 1; x += 3) {
      surface.px(x, cy, 2, 1, PALETTE.cream);
    }
    if (spec.deckStripe === "hosho_landing") {
      surface.px(dx0 + 2, cy - fHalf + 1, 1, fHalf * 2 - 1, PALETTE.cream);
    }
    if (spec.deckStripe === "langley_box") {
      surface.px(dx0 + 1, cy - fHalf + 1, dx1 - dx0 - 1, 1, PALETTE.cream);
      surface.px(dx0 + 1, cy + fHalf - 1, dx1 - dx0 - 1, 1, PALETTE.cream);
    }
    if (spec.islandSpec) {
      const ix0 = sx(spec.islandSpec.x0);
      const ix1 = sx(spec.islandSpec.x1);
      const iy = spec.islandSpec.side === "stbd" ? cy + fHalf - 1 : cy - fHalf;
      surface.px(ix0, iy, Math.max(2, ix1 - ix0 + 1), 2, fpal.accent);
    }
    // Horizontal side funnels
    for (const fn of spec.funnels) {
      const fx = sx(fn.x);
      const fy = fn.yOffset && fn.yOffset < 0 ? cy - fHalf - 1 : cy + fHalf + 1;
      surface.px(fx, fy, 1, 1, "#2A3844");
    }
    return;
  }

  if (spec.shipClass === "Merchant") {
    const sx0 = sx(spec.superX0);
    const sx1 = sx(spec.superX1);
    surface.px(sx0, cy - 2, Math.max(3, sx1 - sx0 + 1), 5, fpal.super);
    surface.px(sx0 + 1, cy - 1, 2, 3, fpal.trim);
    // Dark cargo hatches
    for (const hx of [68, 59, 34, 24]) {
      surface.px(sx(hx), cy - 1, 2, 3, "#33414C");
    }
    return;
  }

  // Superstructure block
  const supX0 = sx(spec.superX0);
  const supX1 = sx(spec.superX1);
  const supH = Math.max(1, Math.round((spec.superHalf / 8.8) * (height * 0.2)));
  surface.px(supX0, cy - supH, Math.max(2, supX1 - supX0 + 1), supH * 2 + 1, fpal.super);
  surface.px(supX0, cy - supH, Math.max(2, supX1 - supX0 + 1), 1, fpal.trim);

  // Bridge accent
  const bx = sx(spec.bridgeX + spec.bridgeW * 0.5);
  surface.px(bx - 1, cy - 1, 2, 3, fpal.accent);

  // Funnels
  for (const fn of spec.funnels) {
    const fx = sx(fn.x);
    surface.px(fx, cy - 1, Math.max(1, Math.round(fn.w / 3)), 3, "#2A3844");
  }

  // Individual main turret dots & barrel stubs
  for (const t of spec.turretStations) {
    const tx = Math.max(xStart + 1, Math.min(xEnd - 2, sx(t.x)));
    const ty = cy + (t.yOffset ? (t.yOffset > 0 ? 1 : -1) : 0);
    const tSize = t.barrels >= 4 ? 3 : 2;
    surface.px(tx - 1, ty - Math.floor(tSize / 2), tSize, tSize, PALETTE.ink);
    surface.px(tx, ty - Math.floor(tSize / 2), Math.max(1, tSize - 1), Math.max(1, tSize - 1), fpal.accent);
    const barrelX = t.mount === "Aft" ? tx - 2 : tx + tSize - 1;
    surface.px(barrelX, ty, 2, 1, PALETTE.ink);
  }
}

// ---------------------------------------------------------------------------
// 2. Jane's-Style Side-Elevation Pixel Portrait (96x24 full OR 48x16 compact)
// ---------------------------------------------------------------------------
export function drawShipSidePortrait(
  surface: PixelSurface,
  opts: {
    hullId?: string | null;
    shipClass: ShipClass;
    faction?: PixelFactionTint;
    isFlagship?: boolean;
    hasFloatplane?: boolean;
    hasBulge?: boolean;
    fireStacks?: number;
    fireZones?: readonly boolean[];
    zoneAppearances?: readonly ("Intact" | "Damaged" | "Charred")[];
    heavyDraft?: boolean;
    floodingSeverity?: number;
    destroyedTurretIndices?: ReadonlySet<number>;
    compact?: boolean;
    bandHeight?: number;
  },
): void {
  const { width } = surface;
  const height = opts.bandHeight ?? surface.height;
  const spec = getHullPixelSpec(opts.hullId, opts.shipClass);
  const compact = Boolean(opts.compact) || width <= 60;
  const scaleX = width / 96;
  const scaleY = compact ? height / 20 : 1;
  const sx = (x96: number) => Math.round(x96 * scaleX);
  const sw = (w96: number) => Math.max(1, Math.round(w96 * scaleX));
  const sy = (h96: number) => Math.max(1, Math.round(h96 * scaleY));

  const waterlineY = compact ? height - 3 : height - 5;

  // Blueprint sea-night sky background
  surface.px(0, 0, width, height, "#0E2030");
  if (!compact) {
    surface.px(0, 0, width, 6, "#0B1A27");
    for (let x = 0; x < width; x += 12) surface.px(x, 0, 1, waterlineY, "#142B40");
    for (let y = 0; y < waterlineY; y += 6) surface.px(0, y, width, 1, "#142B40");
    // Subtle horizon glow
    surface.px(0, waterlineY - 1, width, 1, "#22435E");
  }

  // Ocean band
  surface.px(0, waterlineY, width, height - waterlineY, "#153249");
  surface.px(0, waterlineY + 1, width, 1, "#2A5678");
  for (let x = sx(spec.sternX); x <= sx(spec.bowX) + 2; x += compact ? 4 : 6) {
    surface.px(x, waterlineY, compact ? 2 : 3, 1, "#5FA0C9");
  }

  const hullBase =
    opts.faction === "red"
      ? "#916262"
      : opts.faction === "merchant"
        ? "#6E5548"
        : spec.hullColor ?? "#6E8291";
  const hullLight =
    opts.faction === "red"
      ? "#B88686"
      : opts.faction === "merchant"
        ? "#8B6C5B"
        : "#92A5B4";
  const superCol = "#B8C7D4";
  const superShade = "#7C8F9E";
  const darkCol = "#1C2935";

  const x0 = sx(spec.sternX);
  const x1 = sx(spec.bowX);
  const hullLen = Math.max(1, x1 - x0);
  const baseH = sy(spec.hullHeight);
  const fcStep = sy(spec.forecastleStep ?? 0);
  const fcBreakX = x0 + Math.round(hullLen * spec.forecastleRatio);

  // Draw hull contour with sheer, forecastle break, and bow curve
  for (let x = x0; x <= x1; x++) {
    const u = (x - x0) / hullLen;
    let h = baseH;
    if (spec.shipClass !== "CV" && spec.forecastleRatio < 0.99 && x >= fcBreakX) {
      h += fcStep;
    }
    if (spec.bowStyle === "clipper" && u > 0.9) {
      const cut = Math.round(((u - 0.9) / 0.1) * Math.max(1, h - 2));
      if (cut >= h) continue;
      surface.px(x, waterlineY - h, 1, h - cut, hullBase);
      surface.px(x, waterlineY - h, 1, 1, hullLight);
      continue;
    }
    if (spec.bowStyle === "flared" && u > 0.88) {
      h += Math.round(((u - 0.88) / 0.12) * (compact ? 1 : 2));
    }
    if (spec.bowStyle === "spoon" && u > 0.92) {
      h = Math.max(1, h - 1);
    }
    if (u < 0.04) {
      h = Math.max(1, h - (compact ? 0 : 1));
    }

    if (spec.bridgeStyle === "carrier_gantry") {
      // Langley collier lower hull + open steel lattice gantry columns supporting elevated flight deck
      const deckY = waterlineY - sy(8);
      const colH = Math.max(2, sy(3));
      surface.px(x, waterlineY - colH, 1, colH, hullBase);
      surface.px(x, waterlineY - colH, 1, 1, hullLight);
      surface.px(x, waterlineY, 1, 1, "#7D2E2E");
      const fx0 = sx(spec.flightDeckX0 ?? spec.sternX + 4);
      const fx1 = sx(spec.flightDeckX1 ?? spec.bowX - 4);
      if (x >= fx0 && x <= fx1) {
        surface.px(x, deckY, 1, 2, "#8F6B43");
        surface.px(x, deckY, 1, 1, "#C5A070");
        // Lattice gantry struts
        if ((x - fx0) % (compact ? 4 : 5) === 0) {
          surface.px(x, deckY + 2, 1, Math.max(1, waterlineY - colH - (deckY + 2)), "#4B5E6C");
        }
      }
      continue;
    }

    surface.px(x, waterlineY - h, 1, h, hullBase);
    surface.px(x, waterlineY - h, 1, 1, hullLight);
    if (spec.dazzleSide && !compact && ((x + Math.floor((x - x0) / 7)) % 11) < 4) {
      surface.px(x, waterlineY - h + 1, 1, Math.max(1, h - 2), "#303F4C");
    }
    // Red-oxide waterline boot-topping
    surface.px(x, waterlineY, 1, 1, "#7D2E2E");
  }

  // Torpedo bulge subtle dark waterline shadow stripe
  if (opts.hasBulge || spec.hasBulge) {
    surface.px(x0 + sw(8), waterlineY - 1, Math.max(4, hullLen - sw(18)), 1, "#455663");
  }

  // Deck elevation helper for superstructure & turrets
  const deckYAt = (x96: number): number => {
    const x = sx(x96);
    if (spec.bridgeStyle === "carrier_gantry") return waterlineY - sy(8);
    let h = baseH;
    if (spec.shipClass !== "CV" && spec.forecastleRatio < 0.99 && x >= fcBreakX) h += fcStep;
    return waterlineY - h;
  };

  if (spec.shipClass === "CV") {
    const fx0 = sx(spec.flightDeckX0 ?? spec.sternX + 2);
    const fx1 = sx(spec.flightDeckX1 ?? spec.bowX - 2);
    const deckY = waterlineY - sy(spec.bridgeStyle === "carrier_hosho" ? 7 : 8);
    surface.px(fx0, deckY, fx1 - fx0 + 1, 1, "#C9A675");
    if (spec.bridgeStyle === "carrier_flush") {
      // Argus stern horizontal smoke duct ports
      surface.px(x0 + sw(6), waterlineY - sy(4), sw(12), 1, "#1D2832");
      surface.px(x0 + sw(3), waterlineY - sy(2), sw(4), 1, "#1D2832");
    } else if (spec.bridgeStyle === "carrier_hosho") {
      // Hosho tiny forward starboard island + tripod + 3 horizontal reclining funnels
      const ix = sx(spec.bridgeX);
      const iw = sw(spec.bridgeW);
      surface.px(ix, deckY - sy(4), iw, sy(4), superCol);
      surface.px(ix + Math.floor(iw / 2), deckY - sy(7), 1, sy(7), darkCol);
      for (const fn of spec.funnels) {
        surface.px(sx(fn.x), deckY + 2, sw(2), sy(2), fn.capColor ?? "#1D242C");
      }
    } else if (spec.bridgeStyle === "carrier_gantry") {
      // Langley port-side tilted smoke pipes
      for (const fn of spec.funnels) {
        surface.px(sx(fn.x), deckY + 2, sw(2), sy(2), "#30404D");
      }
    }
    if (opts.isFlagship) {
      const mx = spec.bridgeStyle === "carrier_hosho" ? sx(spec.bridgeX + 3) : fx0 + Math.round((fx1 - fx0) * 0.6);
      surface.px(mx, deckY - sy(compact ? 4 : 6), 1, sy(compact ? 4 : 6), darkCol);
      surface.px(mx - (compact ? 2 : 3), deckY - sy(compact ? 4 : 6), compact ? 2 : 3, 1, "#FFE28A");
    }
  } else if (spec.shipClass === "Merchant") {
    const mx0 = sx(spec.superX0);
    const mx1 = sx(spec.superX1);
    const dy = deckYAt(47);
    surface.px(mx0, dy - sy(4), Math.max(4, mx1 - mx0 + 1), sy(4), "#EFF4F8");
    surface.px(mx0 + 1, dy - sy(5), Math.max(2, mx1 - mx0 - 1), 1, "#CBD7DF");
    // Funnel
    const fn = spec.funnels[0];
    if (fn) {
      const fx = sx(fn.x);
      const fh = sy(fn.h);
      surface.px(fx, dy - fh, sw(fn.w), fh, "#B85C3A");
      surface.px(fx, dy - fh, sw(fn.w), Math.max(1, sy(2)), fn.capColor ?? "#1E262E");
    }
    // Fore & aft kingposts with angled cargo derrick booms
    for (const kx of [64, 29]) {
      const xk = sx(kx);
      const ky = deckYAt(kx);
      surface.px(xk, ky - sy(8), 1, sy(8), "#3D4E5C");
      surface.px(xk - sw(3), ky - sy(5), sw(7), 1, "#7F93A3");
    }
  } else {
    // Low main superstructure deckhouse
    const sx0 = sx(spec.superX0);
    const sx1 = sx(spec.superX1);
    const sdY = deckYAt((spec.superX0 + spec.superX1) / 2);
    surface.px(sx0, sdY - sy(2), Math.max(3, sx1 - sx0 + 1), sy(2), superShade);

    // Funnels (upright or raked backward/west)
    for (const fn of spec.funnels) {
      const fx = sx(fn.x);
      const fw = sw(fn.w);
      const fh = sy(fn.h);
      const fy = deckYAt(fn.x) - fh;
      for (let r = 0; r < fh; r++) {
        const rakeShift = fn.raked ? Math.floor((fh - r) / (compact ? 3 : 2.5)) : 0;
        const col = r < Math.max(1, sy(1)) ? fn.capColor ?? "#1B2530" : "#5D6F7D";
        surface.px(fx - rakeShift, fy + r, fw, 1, col);
      }
      // Subtle exhaust wisp in full portrait
      if (!compact) {
        const topShift = fn.raked ? Math.floor(fh / 2.5) : 0;
        surface.px(fx - topShift - 1, fy - 1, 2, 1, "rgba(218, 229, 238, 0.38)");
      }
    }

    // Bridge / Mast architecture
    const bx = sx(spec.bridgeX);
    const bw = sw(spec.bridgeW);
    const bh = sy(spec.bridgeH);
    const by = deckYAt(spec.bridgeX + spec.bridgeW / 2);
    switch (spec.bridgeStyle) {
      case "pagoda": {
        // Multi-tiered iconic Japanese pagoda mast
        for (let i = 0; i < Math.min(5, Math.max(3, Math.floor(bh / 2))); i++) {
          const tierW = Math.max(2, bw - i);
          const tierY = by - (i + 1) * sy(2);
          surface.px(bx + Math.floor((bw - tierW) / 2), tierY, tierW, Math.max(1, sy(2) - 1), i % 2 === 0 ? superCol : superShade);
          surface.px(bx + Math.floor((bw - tierW) / 2) - 1, tierY, tierW + 2, 1, superCol);
        }
        surface.px(bx + Math.floor(bw / 2), by - bh - sy(3), 1, sy(4), darkCol);
        break;
      }
      case "cage": {
        // US lattice basket mast
        surface.px(bx, by - sy(3), bw, sy(3), superCol);
        for (let ry = by - bh; ry < by - sy(3); ry++) {
          surface.px(bx + ((ry & 1) === 0 ? 0 : 1), ry, Math.max(2, bw - 1), 1, "#8CA2B2");
          if (bw >= 3) surface.px(bx + 1, ry, 1, 1, "#2A3E50");
        }
        surface.px(bx, by - bh, bw, 1, superCol);
        surface.px(bx + Math.floor(bw / 2), by - bh - sy(2), 1, sy(2), darkCol);
        break;
      }
      case "queen_anne": {
        // Boxy RN Queen Anne's Mansion tower bridge
        surface.px(bx, by - sy(6), bw, sy(6), superCol);
        surface.px(bx + 1, by - sy(4), Math.max(1, bw - 2), 1, "#2D4357");
        surface.px(bx + 1, by - sy(8), Math.max(2, bw - 2), sy(2), superShade);
        surface.px(bx + 2, by - bh - sy(2), 1, sy(4), darkCol);
        break;
      }
      case "km_tower": {
        // Tall Kriegsmarine armored rangefinder tower
        surface.px(bx, by - bh, bw, bh, superCol);
        surface.px(bx + bw - 1, by - bh + 2, 1, Math.max(2, bh - 2), superShade);
        surface.px(bx - 1, by - bh + 1, bw + 2, 1, superCol);
        surface.px(bx + Math.floor(bw / 2), by - bh - sy(2), 1, sy(3), darkCol);
        break;
      }
      case "mn_tower": {
        // Stepped French Dunkerque/Algerie bridge tower
        surface.px(bx, by - sy(5), bw, sy(5), superCol);
        surface.px(bx + 1, by - sy(8), Math.max(2, bw - 2), sy(3), superShade);
        surface.px(bx + Math.floor(bw / 2), by - bh - sy(2), 1, sy(3), darkCol);
        break;
      }
      case "tripod": {
        surface.px(bx, by - sy(4), bw, sy(4), superCol);
        surface.px(bx + Math.floor(bw / 2), by - bh - sy(2), 1, bh + sy(2), superCol);
        surface.px(bx + Math.floor(bw / 2) - 1, by - bh + sy(2), 1, Math.max(1, bh - sy(3)), superShade);
        surface.px(bx, by - bh + 1, bw, 1, superCol);
        break;
      }
      case "compact":
      default: {
        surface.px(bx, by - bh, bw, bh, superCol);
        surface.px(bx + Math.max(1, bw - 1), by - Math.max(2, bh - 1), 1, 1, "#2A3E50");
        surface.px(bx + Math.floor(bw / 2), by - bh - sy(2), 1, sy(2), darkCol);
        break;
      }
    }

    // Aft mast
    if (spec.aftMastX !== undefined) {
      const mx = sx(spec.aftMastX);
      const my = deckYAt(spec.aftMastX);
      const mh = sy(spec.aftMastStyle === "cage" ? 9 : spec.shipClass === "DD" ? 5 : 8);
      if (spec.aftMastStyle === "cage") {
        for (let r = 0; r < mh; r++) {
          surface.px(mx - 1 + (r & 1), my - mh + r, 2, 1, "#8CA2B2");
        }
        surface.px(mx - 1, my - mh, 3, 1, superCol);
      } else {
        surface.px(mx, my - mh, 1, mh, superShade);
        if (spec.aftMastStyle === "tripod") {
          surface.px(mx - 1, my - Math.round(mh * 0.6), 1, Math.round(mh * 0.6), superShade);
        }
      }
      // Shimakaze Type 13 air-search radar crossbar on aft tripod mast
      if (spec.id === "dd_shimakaze" && !compact) {
        surface.px(mx - 1, my - mh - 1, 3, 1, "#D6E5F0");
      }
    }

    // Shimakaze Type 22 surface radar dish & triple quintuple torpedo launcher housings
    if (spec.id === "dd_shimakaze") {
      if (!compact) {
        surface.px(bx + 1, by - bh - sy(3), 3, 1, "#FFE28A");
      }
      for (const tx of [48, 37, 31]) {
        const px = sx(tx);
        const py = deckYAt(tx);
        surface.px(px - 1, py - sy(2), sw(4), sy(2), "#36E2C0");
      }
    }

    // Flagship pennant
    if (opts.isFlagship) {
      const pxTop = bx + Math.floor(bw / 2);
      const pyTop = by - bh - sy(compact ? 1 : 2);
      surface.px(pxTop - (compact ? 2 : 3), pyTop, compact ? 2 : 3, 1, "#FFE28A");
      if (!compact) surface.px(pxTop - 4, pyTop, 1, 1, "#FF5A52");
    }

    // Floatplane icon on catapult (full portrait)
    if (!compact && spec.catapultX !== undefined && opts.hasFloatplane) {
      const cxp = sx(spec.catapultX);
      const cyp = deckYAt(spec.catapultX) - 3;
      surface.px(cxp - 2, cyp, 5, 1, "#E5EDF2");
      surface.px(cxp, cyp - 1, 2, 1, "#C9A14A");
    }

    // Main turrets in side profile (with superfiring elevation and barrel direction)
    spec.turretStations.forEach((t, idx) => {
      if (t.mount === "PortWing" && t.yOffset && t.yOffset < 0) return; // avoid double drawing symmetrical wing mounts
      const tx = sx(t.x);
      const destroyed = opts.destroyedTurretIndices?.has(idx);
      const tElev = t.superfiring ? sy(2) : 0;
      const ty = deckYAt(t.x) - tElev;
      const tw = t.barrels >= 4 ? sw(4) : t.barrels === 3 ? sw(3) : sw(3);
      const th = sy(2);
      surface.px(tx - Math.floor(tw / 2), ty - th, tw, th, destroyed ? "#6E2D2D" : superCol);
      if (tElev > 0) {
        surface.px(tx - Math.floor(tw / 2), ty, tw, tElev, superShade);
      }
      if (!destroyed) {
        const bLen = compact ? 2 : spec.shipClass === "DD" ? 3 : 4;
        const bDir = t.mount === "Aft" ? -1 : 1;
        const bxStart = bDir > 0 ? tx + Math.ceil(tw / 2) : tx - Math.floor(tw / 2) - bLen;
        surface.px(bxStart, ty - th, bLen, 1, "#DCE6EE");
      }
    });
  }

  // Optional 6-zone scorch/char tint on side profile (stern=left t=0, bow=right t=1)
  const zoneBands: ReadonlyArray<[number, number, number]> = [
    [0.0, 0.16, 5],   // Stern
    [0.16, 0.33, 4],  // AftTurrets
    [0.33, 0.52, 3],  // MidshipsCitadel
    [0.52, 0.70, 2],  // Superstructure
    [0.70, 0.86, 1],  // ForeTurrets
    [0.86, 1.0, 0],   // Bow
  ];
  if (opts.zoneAppearances) {
    for (const [t0, t1, zIdx] of zoneBands) {
      const app = opts.zoneAppearances[zIdx];
      if (!app || app === "Intact") continue;
      const zx0 = Math.round(x0 + hullLen * t0);
      const zx1 = Math.round(x0 + hullLen * t1);
      const tintCol = app === "Charred" ? "rgba(18, 16, 18, 0.68)" : "rgba(214, 114, 34, 0.42)";
      const zy = deckYAt((spec.sternX + (spec.bowX - spec.sternX) * (t0 + t1) * 0.5));
      surface.px(zx0, zy, Math.max(1, zx1 - zx0), Math.max(1, waterlineY - zy), tintCol);
    }
  }

  // Live fire overlay in side profile (4-zone positioned if fireZones given)
  if (opts.fireZones && opts.fireZones.some(Boolean)) {
    const fireTs = [0.80, 0.60, 0.42, 0.22]; // [Fore, Superstructure, Midships, Aft]
    opts.fireZones.forEach((burning, i) => {
      if (!burning) return;
      const x96 = spec.sternX + (spec.bowX - spec.sternX) * fireTs[i];
      const fx = sx(x96);
      const fy = deckYAt(x96) - sy(3) - (i % 2);
      surface.px(fx, fy, compact ? 2 : 3, compact ? 2 : 3, "#FF6B2B");
      surface.px(fx, fy, 1, compact ? 1 : 2, "#FFE66D");
    });
  } else if ((opts.fireStacks ?? 0) > 0) {
    const flames = Math.min(4, opts.fireStacks ?? 0);
    for (let i = 0; i < flames; i++) {
      const fx = sx(spec.superX0 + 4 + i * 7);
      const fy = deckYAt(spec.superX0 + 4) - sy(3) - (i % 2);
      surface.px(fx, fy, compact ? 2 : 3, compact ? 2 : 3, "#FF6B2B");
      surface.px(fx, fy, 1, compact ? 1 : 2, "#FFE66D");
    }
  }

  // Heavy draft visible deep waterline (buoyancy < 65%)
  if (opts.heavyDraft) {
    surface.px(x0 - 1, waterlineY - 1, hullLen + 3, 1, "#2A5678");
    for (let x = x0; x <= x1; x += compact ? 4 : 5) {
      surface.px(x, waterlineY - 1, compact ? 2 : 3, 1, "#5FA0C9");
    }
  }

  // Live flooding waterline shimmer
  if ((opts.floodingSeverity ?? 0) > 0) {
    const count = Math.min(6, 2 + (opts.floodingSeverity ?? 0) * 2);
    for (let i = 0; i < count; i++) {
      const fx = x0 + 2 + ((i * Math.max(4, Math.floor(hullLen / count))) % Math.max(5, hullLen - 4));
      surface.px(fx, waterlineY - 1, compact ? 2 : 4, 2, "#30C4EE");
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Top-Down Plan View Pixel Renderer (96x30, supports yOffset for 96x54 plate)
// ---------------------------------------------------------------------------
export function drawShipTopDownPlan(
  surface: PixelSurface,
  opts: {
    hullId?: string | null;
    shipClass: ShipClass;
    yOffset?: number;
    turrets: ReadonlyArray<MainTurretState>;
    torpMounts: ReadonlyArray<TorpedoMountState>;
    secPort?: SecondaryBatterySideState;
    secStarboard?: SecondaryBatterySideState;
    effSecStance?: SecondaryStance;
    hasFloatplane?: boolean;
    hasBulge?: boolean;
    fireStacks?: number;
    fireZones?: readonly boolean[];
    zoneAppearances?: readonly ("Intact" | "Damaged" | "Charred")[];
    floodingSeverity?: number;
    faults?: Array<{ tag: string; color: string; label: string }>;
    dict?: TranslationDict;
  },
): ShipPlanHitbox[] {
  const { width } = surface;
  const yOff = opts.yOffset ?? 0;
  const bandH = 30;
  const cy = yOff + 15;
  const spec = getHullPixelSpec(opts.hullId, opts.shipClass);
  const dpal = deckColors(spec.deckStyle);
  const boxes: ShipPlanHitbox[] = [];

  // Ocean chart grid backing for plan view
  surface.px(0, yOff, width, bandH, "#102334");
  for (let x = 0; x < width; x += 12) surface.px(x, yOff, 1, bandH, "#163047");
  for (let y = yOff; y < yOff + bandH; y += 6) surface.px(0, y, width, 1, "#163047");

  // Bow arrow marker on right
  surface.px(92, cy, 2, 1, "#5FA0C9");
  surface.px(91, cy - 1, 1, 3, "#5FA0C9");

  // Hull contour & deck planking
  const len = Math.max(1, spec.bowX - spec.sternX);
  for (let x = spec.sternX; x <= spec.bowX; x++) {
    const u = (x - spec.sternX) / len;
    let hb = mapHullHalfBeam(spec, x);
    if ((opts.hasBulge || spec.hasBulge) && u > 0.2 && u < 0.72) {
      hb += 0.6;
    }
    const ihb = Math.max(1, Math.round(hb));
    const y0 = cy - ihb;
    const h = ihb * 2 + 1;
    // Ink outline
    surface.px(x, y0 - 1, 1, 1, "#07111A");
    surface.px(x, y0 + h, 1, 1, "#07111A");
    // Hull armor gunwale
    surface.px(x, y0, 1, h, spec.hullColor ?? "#6E8291");

    if (h >= 5) {
      let col = dpal.main;
      if (spec.deckStyle === "teak" && (u < 0.14 || u > 0.84)) col = dpal.ends;
      else if (spec.deckStyle === "km_teak" && (u < 0.2 || u > 0.8)) col = dpal.ends;
      else if (spec.deckStyle === "ijn_linoleum" && (u < 0.12 || u > 0.76)) col = dpal.ends;
      else if (spec.deckStyle === "merchant") col = dpal.main;
      surface.px(x, y0 + 1, 1, h - 2, col);
      // Plank / linoleum seam lines
      if (spec.deckStyle === "teak" || spec.deckStyle === "km_teak" || spec.deckStyle === "flight_wood") {
        for (let py = y0 + 2; py < y0 + h - 1; py += 2) {
          surface.px(x, py, 1, 1, dpal.seam);
        }
      } else if (spec.deckStyle === "ijn_linoleum" && x % 4 === 0 && u >= 0.12 && u <= 0.76) {
        surface.px(x, y0 + 1, 1, h - 2, dpal.seam);
      }
    }

    // 6-zone plan damage tint (skip completely when omitted or Intact)
    if (opts.zoneAppearances) {
      const zIdx =
        u < 0.16 ? 5 : u < 0.33 ? 4 : u < 0.52 ? 3 : u < 0.70 ? 2 : u < 0.86 ? 1 : 0;
      const app = opts.zoneAppearances[zIdx];
      if (app === "Damaged") {
        surface.px(x, y0, 1, h, "rgba(220, 120, 32, 0.42)");
      } else if (app === "Charred") {
        surface.px(x, y0, 1, h, "rgba(18, 16, 18, 0.72)");
      }
    }
  }

  // Forecastle break seam line
  if (spec.shipClass !== "CV" && spec.forecastleRatio < 0.99) {
    const bx = Math.round(spec.sternX + len * spec.forecastleRatio);
    const ihb = Math.max(1, Math.round(spec.halfBeam) - 1);
    surface.px(bx, cy - ihb, 1, ihb * 2 + 1, "#354756");
  }

  if (spec.shipClass === "CV") {
    const fx0 = spec.flightDeckX0 ?? spec.sternX + 2;
    const fx1 = spec.flightDeckX1 ?? spec.bowX - 2;
    const fHalf = Math.round(spec.halfBeam) - (spec.id === "cv_hosho" ? 1 : 0);
    // Elevators
    for (const ex of [fx0 + 10, fx1 - 16]) {
      surface.px(ex, cy - 2, 7, 5, "#4E5F6E");
      surface.px(ex + 1, cy - 1, 5, 3, "#6F7F8E");
    }
    // Flight deck markings
    for (let x = fx0 + 4; x < fx1 - 4; x += 6) {
      surface.px(x, cy, 3, 1, "#E5EDF2");
    }
    if (spec.deckStripe === "hosho_landing") {
      surface.px(fx0 + 3, cy - fHalf + 2, 1, fHalf * 2 - 3, "#FFE28A");
      surface.px(fx0 + 6, cy - fHalf + 2, 1, fHalf * 2 - 3, "#E5EDF2");
    }
    if (spec.deckStripe === "langley_box") {
      surface.px(fx0 + 2, cy - fHalf + 2, fx1 - fx0 - 4, 1, "#E5EDF2");
      surface.px(fx0 + 2, cy + fHalf - 2, fx1 - fx0 - 4, 1, "#E5EDF2");
    }
    // Starboard island (Hosho only)
    if (spec.islandSpec) {
      const iy = spec.islandSpec.side === "stbd" ? cy + fHalf - 2 : cy - fHalf + 1;
      surface.px(spec.islandSpec.x0, iy, spec.islandSpec.x1 - spec.islandSpec.x0 + 1, 2, "#354957");
      surface.px(spec.islandSpec.x0 + 1, iy, 3, 1, "#C9A14A");
    }
    // Side funnels
    for (const fn of spec.funnels) {
      const fy = fn.yOffset && fn.yOffset < 0 ? cy - fHalf - 1 : cy + fHalf + 1;
      surface.px(fn.x, fy, fn.w, 1, fn.capColor ?? "#1E262E");
    }
  } else if (spec.shipClass === "Merchant") {
    // 4 cargo hatches
    for (const hx of [68, 59, 34, 24]) {
      surface.px(hx, cy - 3, 5, 7, "#2A3844");
      surface.px(hx + 1, cy - 2, 3, 5, "#4A5C6A");
    }
    // White midship bridge house
    surface.px(spec.superX0, cy - 4, spec.superX1 - spec.superX0 + 1, 9, "#EFF4F8");
    surface.px(spec.superX0 + 3, cy - 1, 4, 3, "#B85C3A");
    surface.px(spec.superX0 + 4, cy - 1, 2, 1, "#1E262E");
  } else {
    // Superstructure footprint
    const sh = Math.max(2, Math.floor(spec.superHalf));
    surface.px(spec.superX0, cy - sh, spec.superX1 - spec.superX0 + 1, sh * 2 + 1, "#4B5D6B");
    surface.px(spec.superX0 + 1, cy - Math.max(1, sh - 1), Math.max(2, spec.superX1 - spec.superX0 - 1), Math.max(1, (sh - 1) * 2 + 1), "#6E808E");

    // Bridge block
    surface.px(spec.bridgeX, cy - Math.min(3, sh), Math.max(3, spec.bridgeW), Math.min(7, sh * 2 + 1), "#CBD7DF");
    surface.px(spec.bridgeX + 1, cy - 1, 2, 3, "#2A3E50");

    // Funnels with caps
    for (const fn of spec.funnels) {
      surface.px(fn.x, cy - 1, fn.w, 3, fn.capColor ?? "#1F2B36");
      if (fn.w >= 3) surface.px(fn.x + 1, cy, fn.w - 2, 1, "#C9A14A");
    }

    // Hangar & catapult
    if (spec.hangarX0 !== undefined && spec.hangarX1 !== undefined) {
      surface.px(spec.hangarX0, cy - 2, spec.hangarX1 - spec.hangarX0 + 1, 5, "#8EA1AF");
    }
    if (spec.catapultX !== undefined) {
      surface.px(spec.catapultX, cy - Math.min(4, Math.floor(spec.halfBeam) - 1), 2, Math.min(9, Math.floor(spec.halfBeam) * 2 - 1), "#9BB1C0");
      if (opts.hasFloatplane) {
        surface.px(spec.catapultX - 1, cy - 2, 4, 1, "#F2F6F8");
        surface.px(spec.catapultX, cy - 3, 1, 3, "#C9A14A");
      }
    }
  }

  // Flooding pixel shimmer along waterline edges
  if ((opts.floodingSeverity ?? 0) > 0) {
    const fCount = 3 + (opts.floodingSeverity ?? 0) * 3;
    for (let i = 0; i < fCount; i++) {
      const fx = spec.sternX + 4 + ((i * 13) % Math.max(8, spec.bowX - spec.sternX - 8));
      const fy = i % 2 === 0 ? cy - Math.floor(spec.halfBeam) : cy + Math.floor(spec.halfBeam);
      surface.px(fx, fy, 4, 2, "#30C4EE");
    }
  }

  // Torpedo mounts (interactive click targets)
  opts.torpMounts.forEach((m, idx) => {
    const color = m.loaded ? "#36E2C0" : m.reload_progress > 0 ? "#FFE28A" : "#5F7280";
    const hinted = spec.torpOffsets?.[idx];
    let mx = hinted?.x ?? 38;
    let my = cy;
    if (hinted) {
      my =
        hinted.side === "center"
          ? cy
          : hinted.side === "port"
            ? Math.round(cy - spec.halfBeam + 1.5)
            : Math.round(cy + spec.halfBeam - 1.5);
    } else if (m.kind === "Centerline") {
      mx = 30 + idx * 7;
      my = cy;
    } else if (m.kind === "Port" || m.kind === "SubmergedPort") {
      mx = 34 + (idx % 2) * 8;
      my = Math.round(cy - spec.halfBeam + 1.5);
    } else {
      mx = 34 + (idx % 2) * 8;
      my = Math.round(cy + spec.halfBeam - 1.5);
    }
    const isQuint = m.tubes >= 5 || spec.id === "dd_shimakaze";
    if (isQuint) {
      surface.px(mx - 2, my - 2, 5, 4, "#0B1620");
      surface.px(mx - 1, my - 1, 3, 1, color);
      surface.px(mx - 1, my + 1, 3, 1, color);
      surface.px(mx, my, 2, 1, "#E9F6FF");
    } else {
      surface.px(mx - 1, my - 1, 3, 2, "#0B1620");
      surface.px(mx - 1, my - 1, 2, 1, color);
      surface.px(mx, my, 2, 1, color);
    }
    if (opts.dict) {
      boxes.push({
        x: mx - 2,
        y: my - 2,
        w: 6,
        h: 5,
        label: `${opts.dict.torpMountKinds[m.kind] ?? m.kind} ×${m.tubes} · ${
          m.loaded
            ? opts.dict.turretStates.Operational
            : m.reload_progress > 0
              ? `${m.reload_progress}/4`
              : opts.dict.turretStates.Destroyed
        }`,
        action: "torpedo",
      });
    }
  });

  // Secondary batteries (Port = top, Starboard = bottom)
  const drawSec = (side: "Port" | "Starboard", info?: SecondaryBatterySideState) => {
    if (!info || info.total_barrels === 0) return;
    const dots = Math.min(5, Math.max(1, Math.ceil(info.total_barrels / 2)));
    const y =
      side === "Port"
        ? Math.round(cy - spec.halfBeam + 0.5)
        : Math.round(cy + spec.halfBeam - 1.5);
    const startX = spec.superX0 + 2;
    const step = Math.max(4, Math.floor((spec.superX1 - spec.superX0 - 2) / dots));
    const opRatio = info.operational / Math.max(1, info.total_barrels);
    const col =
      info.operational === 0
        ? "#B33A3A"
        : info.jammed > 0 && opRatio < 0.7
          ? "#FF9838"
          : "#F4C259";
    for (let i = 0; i < dots; i++) {
      const dx = startX + i * step;
      surface.px(dx, y, 2, 2, "#0D1A26");
      surface.px(dx, y, 1, 1, i < Math.ceil(opRatio * dots) ? col : "#6B2E2E");
    }
    if (opts.dict) {
      const sideLabel = side === "Port" ? opts.dict.torpPortSlot : opts.dict.torpStbdSlot;
      const stanceLbl = opts.dict.secondaryStances[opts.effSecStance ?? "Auto"] ?? "Auto";
      boxes.push({
        x: startX - 1,
        y: y - 2,
        w: dots * step + 2,
        h: 5,
        label: `${opts.dict.secondaryBatteryLabel} (${sideLabel}) ${info.operational}/${info.total_barrels} · ${stanceLbl}`,
        action: "secondary",
      });
    }
  };
  drawSec("Port", opts.secPort);
  drawSec("Starboard", opts.secStarboard);

  // Main turrets with bespoke per-hull coordinates, barrels, and status color
  const drawTurretList = opts.turrets;
  drawTurretList.forEach((t, idx) => {
    const st = spec.turretStations[idx];
    const x = st ? Math.round(st.x) : Math.round((spec.sternX + spec.bowX) / 2);
    const y = st?.yOffset !== undefined ? Math.round(cy + st.yOffset) : cy;
    const status = t.status ?? "Operational";
    const col =
      status === "Destroyed"
        ? "#B33A3A"
        : typeof status === "object" && "Jammed" in status
          ? "#FF9838"
          : (t.traverse_pulses_left ?? 0) > 0
            ? "#FFE28A"
            : "#36E2C0";
    const isQuad = t.barrels >= 4;
    if (isQuad) {
      surface.px(x - 2, y - 2, 5, 5, "#0C1824");
      surface.px(x - 1, y - 1, 3, 3, col);
    } else {
      surface.px(x - 2, y - 2, 4, 4, "#0C1824");
      surface.px(x - 1, y - 1, 2, 2, col);
    }
    if (status === "Destroyed") {
      const edge = isQuad ? 2 : 1;
      surface.px(x - 2, y - 2, 1, 1, "#FF6B5A");
      surface.px(x + edge, y - 2, 1, 1, "#FF6B5A");
      surface.px(x - 2, y + edge, 1, 1, "#FF6B5A");
      surface.px(x + edge, y + edge, 1, 1, "#FF6B5A");
    } else {
      const ts = t.trained_side ?? "Center";
      const offsets =
        t.barrels >= 4
          ? [-2, -1, 1, 2]
          : t.barrels === 3
            ? [-1, 0, 1]
            : t.barrels === 2
              ? [-1, 1]
              : [0];
      if (ts === "Port") {
        for (const d of offsets) surface.px(x + d, y - 4, 1, 2, col);
      } else if (ts === "Starboard") {
        for (const d of offsets) surface.px(x + d, y + (isQuad ? 3 : 2), 1, 2, col);
      } else if (t.mount === "Aft") {
        for (const d of offsets) surface.px(x - 4, y + d, 2, 1, col);
      } else {
        for (const d of offsets) surface.px(x + (isQuad ? 3 : 2), y + d, 2, 1, col);
      }
    }
    if (opts.dict) {
      const statusText =
        status === "Destroyed"
          ? opts.dict.turretStates.Destroyed ?? "Destroyed"
          : typeof status === "object" && "Jammed" in status
            ? `${opts.dict.turretStates.Jammed ?? "Jammed"} (${status.Jammed.turns_left}T)`
            : (t.traverse_pulses_left ?? 0) > 0
              ? `${opts.dict.turretStates.Traversing ?? "Traversing"} (${t.traverse_pulses_left}P)`
              : opts.dict.turretStates.Operational ?? "Ready";
      boxes.push({
        x: x - 3,
        y: y - 3,
        w: 7,
        h: 7,
        label: `${t.label} (${opts.dict.turretMounts[t.mount] ?? t.mount} ×${t.barrels}) · ${statusText}`,
      });
    }
  });

  // Fire clusters on plan view (4-zone positioned if fireZones provided)
  if (opts.fireZones && opts.fireZones.some(Boolean)) {
    const fireTs = [0.80, 0.60, 0.42, 0.22];
    opts.fireZones.forEach((burning, i) => {
      if (!burning) return;
      const fx = Math.round(spec.sternX + len * fireTs[i]);
      const fy = cy - 2 + (i % 2) * 3;
      surface.px(fx, fy, 3, 2, "#FF6B2B");
      surface.px(fx, fy, 1, 1, "#FFE66D");
    });
  } else if ((opts.fireStacks ?? 0) > 0) {
    const flames = Math.min(4, opts.fireStacks ?? 0);
    for (let i = 0; i < flames; i++) {
      const fx = spec.superX0 + 3 + i * 5;
      const fy = cy - 2 + (i % 2) * 3;
      surface.px(fx, fy, 2, 2, "#FF6B2B");
      surface.px(fx, fy, 1, 1, "#FFE66D");
    }
  }

  // Critical fault badges along bottom-left corner of plan view
  let badgeX = 2;
  for (const f of opts.faults ?? []) {
    surface.px(badgeX, yOff + bandH - 5, 6, 4, "#0C1824");
    surface.px(badgeX + 1, yOff + bandH - 4, 4, 2, f.color);
    boxes.push({ x: badgeX, y: yOff + bandH - 6, w: 7, h: 6, label: f.label });
    badgeX += 8;
  }

  return boxes;
}
