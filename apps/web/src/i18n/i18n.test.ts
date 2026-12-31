import { describe, expect, it } from "vitest";
import { DICTS } from "./index";

function flattenEntries(obj: Record<string, unknown>, prefix = ""): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const key of Object.keys(obj).sort()) {
    const val = obj[key];
    const path = prefix ? `${prefix}.${key}` : key;
    if (val && typeof val === "object" && !Array.isArray(val)) {
      out.push(...flattenEntries(val as Record<string, unknown>, path));
    } else {
      out.push([path, String(val ?? "")]);
    }
  }
  return out;
}

describe("i18n 4-language parity (zh-TW baseline)", () => {
  const refEntries = flattenEntries(DICTS["zh-TW"] as unknown as Record<string, unknown>);
  const refKeys = refEntries.map(([k]) => k);

  it("has non-empty strings for every key in zh-TW, zh-CN, ja, and en", () => {
    for (const lang of ["zh-TW", "zh-CN", "ja", "en"] as const) {
      const entries = flattenEntries(DICTS[lang] as unknown as Record<string, unknown>);
      for (const [k, v] of entries) {
        expect(v.trim().length, `${lang}.${k} should not be empty`).toBeGreaterThan(0);
      }
    }
  });

  it("matches every key across zh-CN, ja, and en against zh-TW baseline", () => {
    for (const lang of ["zh-CN", "ja", "en"] as const) {
      const keys = flattenEntries(DICTS[lang] as unknown as Record<string, unknown>).map(([k]) => k);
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
      "bc_deutschland",
      "bc_dunkerque",
      "ca_county",
      "ca_myoko",
      "ca_northampton",
      "ca_hipper",
      "ca_algerie",
      "cl_emerald",
      "cl_sendai",
      "cl_omaha",
      "cl_konigsberg",
      "cl_duguay_trouin",
      "dd_v_and_w",
      "dd_fubuki",
      "dd_clemson",
      "dd_raubtier",
      "dd_bourrasque",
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
      "gun_330_mn",
      "gun_283_km",
      "gun_203_km",
      "gun_203_mn",
      "gun_203_rn",
      "gun_203_ijn",
      "gun_203_usn",
      "gun_155_ijn",
      "gun_155_mn",
      "gun_152_rn",
      "gun_152_usn",
      "gun_150_km",
      "gun_140_ijn",
      "gun_138_mn",
      "gun_130_mn",
      "gun_127_ijn",
      "gun_127_usn",
      "gun_127_usn_dp",
      "gun_127_km",
      "gun_120_rn",
      "gun_114_rn_dp",
      "gun_105_km",
      "gun_102_usn",
      "gun_102_rn",
      "gun_100_mn",
    ];
    const expectedTorps = [
      "torp_533_rn",
      "torp_533_usn",
      "torp_533_km",
      "torp_550_mn",
      "torp_610_ijn",
      "torp_610_type93_ijn",
      "torp_533_sub",
      "torp_450_air",
    ];
    const expectedEquip = [
      "met_station",
      "anti_flash",
      "enhanced_fc",
      "radar_fc",
      "aa_director",
      "elite_dc",
      "aux_steering",
      "floatplane_rig",
      "heavy_smoke",
      "torp_reload",
      "star_shells",
      "fleet_radio",
    ];
    const expectedScenarios = ["meeting", "convoy", "breakthrough", "sea_control"];
    const expectedPresets = [
      "rn_home_fleet",
      "ijn_combined_fleet",
      "usn_battle_fleet",
      "km_raider_squadron",
      "mn_force_de_raid",
    ];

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
      for (const b of ["0", "1", "2", "3", "4", "5"])
        expect(dict.bearings[b], `${lang}.bearings.${b}`).toBeTruthy();
      for (let d = 0; d < 12; d++)
        expect(dict.bearings12[String(d)], `${lang}.bearings12.${d}`).toBeTruthy();
      for (const mk of ["Centerline", "Port", "Starboard", "SubmergedPort", "SubmergedStarboard"])
        expect(dict.torpMountKinds[mk], `${lang}.torpMountKinds.${mk}`).toBeTruthy();
      for (const cls of ["BB", "BC", "CA", "CL", "DD", "CV", "Merchant"])
        expect(dict.shipClasses[cls], `${lang}.shipClasses.${cls}`).toBeTruthy();
      for (const sm of ["FullSalvo", "HalfSalvo"])
        expect(dict.salvoModes[sm], `${lang}.salvoModes.${sm}`).toBeTruthy();
      for (const st of ["Auto", "PriorityTarget", "HoldFire"])
        expect(dict.secondaryStances[st], `${lang}.secondaryStances.${st}`).toBeTruthy();
      for (const ts of ["Operational", "Traversing", "Jammed", "Destroyed"])
        expect(dict.turretStates[ts], `${lang}.turretStates.${ts}`).toBeTruthy();
      for (const tm of ["Fore", "Aft", "Midship", "PortWing", "StarboardWing"])
        expect(dict.turretMounts[tm], `${lang}.turretMounts.${tm}`).toBeTruthy();
      for (const az of ["belt", "deck", "immune", "overpen", "he"])
        expect(dict.armorZoneLabels[az], `${lang}.armorZoneLabels.${az}`).toBeTruthy();
      expect(dict.hulls.dd_patrol_escort, `${lang}.hulls.dd_patrol_escort`).toBeTruthy();
      expect(dict.scenarios.campaign_ch1_s01, `${lang}.scenarios.campaign_ch1_s01`).toBeTruthy();
      expect(dict.campaigns.chapter_1?.name, `${lang}.campaigns.chapter_1`).toBe(
        lang === "en" ? "Chapter 1" : "第一章",
      );
      expect(
        dict.campaignStages.ch1_s01_mist_contact?.name,
        `${lang}.campaignStages.ch1_s01_mist_contact`,
      ).toBeTruthy();
      expect(
        dict.campaignStages.ch1_s02_preview?.name,
        `${lang}.campaignStages.ch1_s02_preview`,
      ).toBeTruthy();
      expect(dict.campaignObjectives.ch1_s01_obj_patrol).toBeTruthy();
      expect(dict.campaignObjectives.ch1_s01_obj_annihilate).toBeTruthy();
      expect(dict.campaignDialogues.ch1_s01_comms_intro).toBeTruthy();
      expect(dict.campaignDialogues.ch1_s01_comms_reinforce).toBeTruthy();
    }
  });
});
