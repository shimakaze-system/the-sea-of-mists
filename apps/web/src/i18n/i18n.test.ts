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

  it("covers all TOML hulls, guns, torpedoes, equipment, scenarios, and presets", () => {
    const expectedHulls = [
      "bb_queen_elizabeth",
      "bb_nagato",
      "bb_colorado",
      "bc_renown",
      "bc_hood",
      "bc_kongo",
      "ca_county",
      "ca_myoko",
      "ca_northampton",
      "cl_emerald",
      "cl_sendai",
      "cl_omaha",
      "dd_v_and_w",
      "dd_fubuki",
      "dd_clemson",
      "cv_argus",
      "cv_hosho",
      "cv_langley",
      "mc_hog_islander",
    ];
    const expectedGuns = [
      "gun_410_ijn",
      "gun_406_usn",
      "gun_381_rn",
      "gun_356_ijn",
      "gun_283_km",
      "gun_203_rn",
      "gun_203_ijn",
      "gun_203_usn",
      "gun_152_rn",
      "gun_152_usn",
      "gun_140_ijn",
      "gun_127_ijn",
      "gun_127_usn",
      "gun_120_rn",
      "gun_102_usn",
      "gun_102_rn",
    ];
    const expectedTorps = [
      "torp_533_rn",
      "torp_533_usn",
      "torp_610_ijn",
      "torp_533_sub",
      "torp_450_air",
    ];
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
    const expectedPresets = ["rn_home_fleet", "ijn_combined_fleet", "usn_battle_fleet"];

    for (const [lang, dict] of Object.entries(DICTS)) {
      for (const id of expectedHulls) expect(dict.hulls[id], `${lang}.hulls.${id}`).toBeTruthy();
      for (const id of expectedGuns) expect(dict.guns[id], `${lang}.guns.${id}`).toBeTruthy();
      for (const id of expectedTorps)
        expect(dict.torpedoes[id], `${lang}.torpedoes.${id}`).toBeTruthy();
      for (const id of expectedEquip)
        expect(dict.equipment[id], `${lang}.equipment.${id}`).toBeTruthy();
      for (const id of expectedScenarios)
        expect(dict.scenarios[id], `${lang}.scenarios.${id}`).toBeTruthy();
      for (const id of expectedPresets)
        expect(dict.presets[id], `${lang}.presets.${id}`).toBeTruthy();
    }
  });
});
