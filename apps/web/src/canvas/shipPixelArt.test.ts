import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ShipClass } from "@som/protocol";
import { describe, expect, it } from "vitest";
import {
  HULL_PIXEL_SPECS,
  createBufferPixelSurface,
  drawMapShipPixelSprite,
  drawShipSidePortrait,
  drawShipTopDownPlan,
} from "./shipPixelArt";

interface HullEntry {
  id: string;
  shipClass: ShipClass;
}

function loadHullsFromToml(): HullEntry[] {
  const tomlPath = fileURLToPath(new URL("../../../../data/hulls.toml", import.meta.url));
  const raw = readFileSync(tomlPath, "utf-8");
  const blocks = raw.split(/^\[\[hull\]\]\s*$/m).slice(1);
  return blocks.map((block, idx) => {
    const idMatch = block.match(/^id\s*=\s*"([^"]+)"/m);
    const classMatch = block.match(/^ship_class\s*=\s*"([^"]+)"/m);
    if (!idMatch || !classMatch) {
      throw new Error(`Failed to parse [[hull]] block #${idx} in data/hulls.toml`);
    }
    return {
      id: idMatch[1],
      shipClass: classMatch[1] as ShipClass,
    };
  });
}

const ALL_HULLS = loadHullsFromToml();

describe("shipPixelArt", () => {
  it("defines explicit pixel recognition specs for all 28 historical hulls (incl. hidden Shimakaze)", () => {
    expect(ALL_HULLS.length).toBe(28);
    for (const hull of ALL_HULLS) {
      const spec = HULL_PIXEL_SPECS[hull.id];
      expect(spec, `missing HULL_PIXEL_SPECS entry for ${hull.id}`).toBeDefined();
      expect(spec.id).toBe(hull.id);
      expect(spec.shipClass).toBe(hull.shipClass);
    }
    expect(Object.keys(HULL_PIXEL_SPECS).sort()).toEqual(ALL_HULLS.map((h) => h.id).sort());
  });

  it("renders 27 unique 32x32 tactical map sprites with sufficient detail", () => {
    const signatures = new Map<string, string[]>();
    for (const hull of ALL_HULLS) {
      const surface = createBufferPixelSurface(32, 32);
      drawMapShipPixelSprite(surface, {
        hullId: hull.id,
        shipClass: hull.shipClass,
        faction: "blue",
      });
      expect(surface.nonEmptyCount(), `${hull.id} non-empty map pixels`).toBeGreaterThan(60);
      const sig = surface.signature();
      const existing = signatures.get(sig) ?? [];
      existing.push(hull.id);
      signatures.set(sig, existing);
    }
    const collisions = [...signatures.values()].filter((ids) => ids.length > 1);
    expect(collisions, `32x32 map sprite collisions: ${JSON.stringify(collisions)}`).toEqual([]);
    expect(signatures.size).toBe(ALL_HULLS.length);
  });

  it("renders 27 unique 96x24 full side-elevation portraits", () => {
    const signatures = new Map<string, string[]>();
    for (const hull of ALL_HULLS) {
      const surface = createBufferPixelSurface(96, 24);
      drawShipSidePortrait(surface, {
        hullId: hull.id,
        shipClass: hull.shipClass,
        faction: "blue",
      });
      expect(surface.nonEmptyCount(), `${hull.id} full side pixels`).toBe(96 * 24);
      const sig = surface.signature();
      const existing = signatures.get(sig) ?? [];
      existing.push(hull.id);
      signatures.set(sig, existing);
    }
    const collisions = [...signatures.values()].filter((ids) => ids.length > 1);
    expect(collisions, `96x24 side portrait collisions: ${JSON.stringify(collisions)}`).toEqual([]);
    expect(signatures.size).toBe(ALL_HULLS.length);
  });

  it("renders 27 unique 48x16 compact side-profile thumbnails", () => {
    const signatures = new Map<string, string[]>();
    for (const hull of ALL_HULLS) {
      const surface = createBufferPixelSurface(48, 16);
      drawShipSidePortrait(surface, {
        hullId: hull.id,
        shipClass: hull.shipClass,
        faction: "blue",
        compact: true,
      });
      expect(surface.nonEmptyCount(), `${hull.id} compact side pixels`).toBe(48 * 16);
      const sig = surface.signature();
      const existing = signatures.get(sig) ?? [];
      existing.push(hull.id);
      signatures.set(sig, existing);
    }
    const collisions = [...signatures.values()].filter((ids) => ids.length > 1);
    expect(collisions, `48x16 compact thumbnail collisions: ${JSON.stringify(collisions)}`).toEqual(
      [],
    );
    expect(signatures.size).toBe(ALL_HULLS.length);
  });

  it("renders 27 unique 96x30 top-down plan views", () => {
    const signatures = new Map<string, string[]>();
    for (const hull of ALL_HULLS) {
      const surface = createBufferPixelSurface(96, 30);
      drawShipTopDownPlan(surface, {
        hullId: hull.id,
        shipClass: hull.shipClass,
        turrets: [],
        torpMounts: [],
      });
      expect(surface.nonEmptyCount(), `${hull.id} top-down pixels`).toBe(96 * 30);
      const sig = surface.signature();
      const existing = signatures.get(sig) ?? [];
      existing.push(hull.id);
      signatures.set(sig, existing);
    }
    const collisions = [...signatures.values()].filter((ids) => ids.length > 1);
    expect(collisions, `96x30 top-down plan collisions: ${JSON.stringify(collisions)}`).toEqual([]);
    expect(signatures.size).toBe(ALL_HULLS.length);
  });

  it("preserves distinctive historical silhouettes and layouts", () => {
    const dunkerque = HULL_PIXEL_SPECS.bc_dunkerque;
    expect(dunkerque.turretStations.length).toBeGreaterThanOrEqual(2);
    for (const station of dunkerque.turretStations) {
      expect(station.x, "Dunkerque main battery is all-forward").toBeGreaterThan(55);
    }

    const konigsberg = HULL_PIXEL_SPECS.cl_konigsberg;
    const aftStations = konigsberg.turretStations.filter((t) => t.mount === "Aft");
    expect(aftStations.length).toBe(2);
    expect(aftStations[0].yOffset).toBeTruthy();
    expect(aftStations[1].yOffset).toBeTruthy();
    expect(Math.sign(aftStations[0].yOffset!)).toBe(-Math.sign(aftStations[1].yOffset!));

    expect(HULL_PIXEL_SPECS.cv_argus.islandSpec).toBeUndefined();
    expect(HULL_PIXEL_SPECS.cv_langley.islandSpec).toBeUndefined();
    expect(HULL_PIXEL_SPECS.cv_hosho.islandSpec).toBeDefined();
  });

  it("renders both upper side portrait and brass divider onto a composite 96x54 plate", () => {
    const bgColors = new Set(["#0E2030", "#0B1A27", "#142B40", "#22435E", "#153249", "#2A5678", "#5FA0C9"]);
    const upperBandSignatures = new Set<string>();
    for (const hull of ALL_HULLS) {
      const surface = createBufferPixelSurface(96, 54);
      drawShipSidePortrait(surface, {
        hullId: hull.id,
        shipClass: hull.shipClass,
        faction: hull.shipClass === "Merchant" ? "merchant" : "blue",
        compact: false,
        bandHeight: 24,
      });
      drawShipTopDownPlan(surface, {
        hullId: hull.id,
        shipClass: hull.shipClass,
        yOffset: 24,
        turrets: [],
        torpMounts: [],
      });
      surface.px(0, 24, 96, 1, "#244660");
      for (let x = 8; x < 96; x += 16) surface.px(x, 24, 2, 1, "#A67C2E");

      // Verify upper band contains visible ship silhouette pixels (not blank grid)
      let upperShipPixels = 0;
      let upperSig = "";
      for (let y = 0; y < 24; y++) {
        for (let x = 0; x < 96; x++) {
          const c = surface.get(x, y);
          upperSig += c;
          if (c && !bgColors.has(c)) upperShipPixels++;
        }
      }
      expect(upperShipPixels, `${hull.id} upper side portrait pixels`).toBeGreaterThan(80);
      upperBandSignatures.add(upperSig);

      // Verify brass divider row survives at y=24
      expect(surface.get(8, 24)).toBe("#A67C2E");
      expect(surface.get(24, 24)).toBe("#A67C2E");
      expect(surface.get(0, 24)).toBe("#244660");

      // Verify lower band contains top-down hull pixels
      let lowerHullPixels = 0;
      for (let y = 25; y < 54; y++) {
        for (let x = 0; x < 96; x++) {
          const c = surface.get(x, y);
          if (c && c !== "#102334" && c !== "#163047" && c !== "#5FA0C9") lowerHullPixels++;
        }
      }
      expect(lowerHullPixels, `${hull.id} lower plan pixels`).toBeGreaterThan(80);
    }
    expect(upperBandSignatures.size).toBe(ALL_HULLS.length);
  });
});
