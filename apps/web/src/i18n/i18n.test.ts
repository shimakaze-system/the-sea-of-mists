import { describe, expect, it } from "vitest";
import { DICTS } from "./index";

function flattenKeys(obj: Record<string, unknown>, prefix = ""): string[] {
  const out: string[] = [];
  for (const key of Object.keys(obj).sort()) {
    const val = obj[key];
    const path = prefix ? `${prefix}.${key}` : key;
    if (val && typeof val === "object" && !Array.isArray(val)) {
      out.push(...flattenKeys(val as Record<string, unknown>, path));
    } else {
      out.push(path);
    }
  }
  return out;
}

describe("i18n 4-language parity", () => {
  const refKeys = flattenKeys(DICTS["zh-CN"] as unknown as Record<string, unknown>);

  it("matches every key across zh-CN, zh-TW, ja, and en", () => {
    for (const lang of ["zh-TW", "ja", "en"] as const) {
      const keys = flattenKeys(DICTS[lang] as unknown as Record<string, unknown>);
      expect(keys, `key mismatch for ${lang}`).toEqual(refKeys);
    }
  });

  it("covers all TOML hulls, guns, torpedoes, equipment, and scenarios", () => {
    const expectedHulls = ["BB-01", "BC-01", "CA-01", "CL-01", "DD-01", "CV-01", "MC-01"];
    const expectedGuns = ["gun_381", "gun_356", "gun_203", "gun_152", "gun_120", "gun_102"];
    const expectedTorps = ["torp_533_std", "torp_533_sub", "torp_450_air"];
    const expectedEquip = [
      "met_station",
      "anti_flash",
      "enhanced_fc",
      "floatplane_rig",
      "heavy_smoke",
      "torp_reload",
      "star_shells",
      "torp_bulge",
    ];
    const expectedScenarios = ["meeting", "convoy", "breakthrough", "sea_control"];

    for (const [lang, dict] of Object.entries(DICTS)) {
      for (const id of expectedHulls) expect(dict.hulls[id], `${lang}.hulls.${id}`).toBeTruthy();
      for (const id of expectedGuns) expect(dict.guns[id], `${lang}.guns.${id}`).toBeTruthy();
      for (const id of expectedTorps)
        expect(dict.torpedoes[id], `${lang}.torpedoes.${id}`).toBeTruthy();
      for (const id of expectedEquip)
        expect(dict.equipment[id], `${lang}.equipment.${id}`).toBeTruthy();
      for (const id of expectedScenarios)
        expect(dict.scenarios[id], `${lang}.scenarios.${id}`).toBeTruthy();
    }
  });
});
