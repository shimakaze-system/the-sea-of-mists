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
  it("defines explicit pixel recognition specs for all 27 historical hulls", () => {
    expect(ALL_HULLS.length).toBe(27);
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
});
