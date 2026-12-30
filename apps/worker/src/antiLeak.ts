import type { PlayerView, RoomMemberState } from "@som/protocol";

export interface MemberMaskInput {
  user_id: string;
  display_name: string;
  side: 0 | 1;
  ready: boolean;
  connected: boolean;
  fleet_valid: boolean;
  fleet_tp: number;
  submitted_this_phase: boolean;
}

export function maskViewForWaitingSide(view: PlayerView): PlayerView {
  return {
    ...view,
    phase_label: view.phase_label.replace(/^InterruptPause/, "Resolving"),
    interrupt_pending_for_me: false,
    my_interrupt_triggers: [],
  };
}

export function buildMaskedMemberStates(
  members: ReadonlyArray<MemberMaskInput>,
  viewerUserId: string,
  roomStatus: "waiting" | "active" | "finished",
): RoomMemberState[] {
  return members.map((m) => {
    const isSelf = Boolean(viewerUserId) && m.user_id === viewerUserId;
    return {
      user_id: m.user_id,
      display_name: m.display_name,
      side: roomStatus === "waiting" ? null : m.side,
      ready: m.ready,
      connected: m.connected,
      fleet_valid: m.fleet_valid,
      fleet_tp: isSelf || roomStatus === "finished" ? m.fleet_tp : 0,
      submitted_this_phase: isSelf ? m.submitted_this_phase : false,
    };
  });
}
