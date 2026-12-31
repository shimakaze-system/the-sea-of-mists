import { describe, expect, it } from "vitest";
import {
  battleFrameContainerClass,
  phaseBadgeVariantForCue,
  resolveBattleFrameCue,
  shouldShowBattleCueOverlay,
} from "./battleFrameCue";

describe("battleFrameCue", () => {
  it("resolves planning action and standby states", () => {
    expect(
      resolveBattleFrameCue({
        phaseKind: "planning",
        submittedWait: false,
        syncMask: false,
        interruptPendingForMe: false,
      }),
    ).toBe("action");

    expect(
      resolveBattleFrameCue({
        phaseKind: "planning",
        submittedWait: true,
        syncMask: false,
        interruptPendingForMe: false,
      }),
    ).toBe("standby");
  });

  it("distinguishes emergency interrupt from masked or waiting interrupt states", () => {
    expect(
      resolveBattleFrameCue({
        phaseKind: "interrupt",
        submittedWait: false,
        syncMask: false,
        interruptPendingForMe: true,
      }),
    ).toBe("emergency");

    expect(
      resolveBattleFrameCue({
        phaseKind: "interrupt",
        submittedWait: false,
        syncMask: true,
        interruptPendingForMe: true,
      }),
    ).toBe("standby");

    expect(
      resolveBattleFrameCue({
        phaseKind: "interrupt",
        submittedWait: false,
        syncMask: true,
        interruptPendingForMe: false,
      }),
    ).toBe("standby");

    expect(
      resolveBattleFrameCue({
        phaseKind: "interrupt",
        submittedWait: false,
        syncMask: false,
        interruptPendingForMe: false,
      }),
    ).toBe("standby");
  });

  it("resolves resolving, finished, and waiting phases", () => {
    expect(
      resolveBattleFrameCue({
        phaseKind: "resolving",
        submittedWait: true,
        syncMask: false,
        interruptPendingForMe: false,
      }),
    ).toBe("resolving");

    expect(
      resolveBattleFrameCue({
        phaseKind: "finished",
        submittedWait: false,
        syncMask: false,
        interruptPendingForMe: false,
      }),
    ).toBe("finished");

    expect(
      resolveBattleFrameCue({
        phaseKind: "waiting",
        submittedWait: false,
        syncMask: false,
        interruptPendingForMe: false,
      }),
    ).toBe("finished");
  });

  it("maps container classes, overlay visibility, and badge variants accurately", () => {
    expect(battleFrameContainerClass("emergency")).toBe("eva-emergency-active");
    expect(battleFrameContainerClass("action")).toBe("battle-cue-action");
    expect(battleFrameContainerClass("standby")).toBe("battle-cue-standby");
    expect(battleFrameContainerClass("resolving")).toBe("battle-cue-resolving");
    expect(battleFrameContainerClass("finished")).toBe("battle-cue-finished");

    expect(shouldShowBattleCueOverlay("action")).toBe(true);
    expect(shouldShowBattleCueOverlay("standby")).toBe(true);
    expect(shouldShowBattleCueOverlay("resolving")).toBe(true);
    expect(shouldShowBattleCueOverlay("emergency")).toBe(false);
    expect(shouldShowBattleCueOverlay("finished")).toBe(false);

    expect(phaseBadgeVariantForCue("emergency")).toBe("badge-crimson");
    expect(phaseBadgeVariantForCue("standby")).toBe("badge-fog");
    expect(phaseBadgeVariantForCue("resolving")).toBe("badge-green");
    expect(phaseBadgeVariantForCue("action")).toBe("badge-brass");
    expect(phaseBadgeVariantForCue("finished")).toBe("badge-brass");
  });
});
