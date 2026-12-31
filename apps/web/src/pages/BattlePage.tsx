import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  AirMission,
  CampaignClearProof,
  CampaignRadioTransmission,
  CampaignRewardSummary,
  CatalogData,
  CoordinatedAction,
  DcPriority,
  EmergencyAction,
  EmergencyOrder,
  Hex,
  InterruptTrigger,
  PlayerView,
  ReplayArchive,
  ReplayCommandEntry,
  RoomMemberState,
  RoomToClientMsg,
  SecondaryStance,
  ShellPreference,
  ShipBlueprintConfig,
  ShipOrder,
  ShipState,
  Telegraph,
  TorpedoLaunchOrder,
  TorpedoSalvoMode,
  TorpedoSpeedSetting,
  TorpedoSpreadMode,
  TurnTimerId,
  TurnCmd,
  TurnOrders,
  UserProfile,
  VpBreakdownSideView,
} from "@som/protocol";
import { TURN_TIMER_PRESETS } from "@som/protocol";
import { broadsideSideForDir12, hexDistance, hexToOffset } from "../canvas/hexMath";
import {
  HexCanvas,
  type AirAimDraft,
  type AirCommittedPreview,
  type CanvasInteractionMode,
  type CommittedCoordOverlay,
  type CommittedMovePath,
  type CommittedTorpedoPreview,
  type CoordDraftOverlay,
  type CursorTooltipContext,
  type GunSalvoVfx,
  type HighlightedTarget,
  type TorpedoAimOrigin,
} from "../canvas/HexCanvas";
import {
  COORD_CHAIN_MAX_DIST,
  areShipsChainConnected,
  buildTurnWeatherTransition,
  canMountFireDir12,
  canTurnNow,
  collectVisibleTorpedoes,
  computeAirPreviewPath,
  computeCombinedWeatherEffects,
  computeCoordTorpedoWallPreview,
  computeEmergencyOptions,
  computeEmergencyPreview,
  computePredictedTracks,
  computeReachableMoves,
  computeTorpedoPreview,
  effectiveMaxSpeed,
  emergencyActionCpCost,
  estimateGunneryHit,
  evaluateCarrierFlightDeck,
  evaluateCarrierMissionBlockReasons,
  evaluateCountdownHalfAlert,
  evaluateFloatplaneBlockReasons,
  evaluateIlluminationBlockReasons,
  findShipTorpedoDef,
  getChainReachableShipIds,
  getNextTelegraphDown,
  getNextTelegraphUp,
  getPredictedLaunchPose,
  getShipCatapults,
  getShipMainTurrets,
  getShipSecondaryState,
  getShipTorpedoMounts,
  groupTorpedoMounts,
  planningMaxDelta,
  secondaryEffectiveRange,
  simulateShipPath,
  simulateTorpedoInterceptAnimation,
  stepTelegraph,
  telegraphSpeedHex,
  type AviationBlockReason,
  type EmergencyMapPreview,
  type GunneryHitEstimate,
  type ReachableMoveOption,
  type TorpedoMountGroupKey,
  type TurnWeatherSnapshot,
  type TurnWeatherTransitionState,
} from "../canvas/tacticalPreview";
import { buildSelectHint } from "../components/ActionHintTooltip";
import { PixelIcon, weatherToPixelIcon } from "../components/PixelIcon";
import { EnemyOpticalRecognitionCard, ShipPixelHullPreview } from "../components/ShipPixelHullPreview";
import { ShipPixelPortrait } from "../components/ShipPixelPortrait";
import { TurnWeatherOverlay } from "../components/TurnWeatherOverlay";
import { TutorialOverlay } from "../components/TutorialOverlay";
import { translateError, type TranslationDict } from "../i18n";
import { formatEmergencyActionLabel, formatInterruptTrigger, formatPulseEvent, getPulseEventTone, interpolate } from "../i18n/format";
import { api, roomWsUrl } from "../lib/api";
import {
  battleFrameContainerClass,
  phaseBadgeVariantForCue,
  resolveBattleFrameCue,
  shouldShowBattleCueOverlay,
} from "../lib/battleFrameCue";
import {
  applyLocalStageVictory,
  enqueuePendingCampaignProof,
  getNextCampaignStage,
  loadLocalCampaignSave,
  markCampaignStageCompleted,
  persistLocalCampaignSave,
} from "../lib/campaign";
import type { EvaTheme } from "../lib/evaTheme";
import {
  collectLocalEngineSteps,
  computePulseDurationMs,
  enqueuePlaybackStep,
  skipPlaybackToInteractive,
  type PlaybackSpeed,
  type PlaybackStep,
} from "../lib/pulsePlayback";
import { downloadJsonFile, formatCountdown, loadLocalBlueprints } from "../lib/storage";
import { evaluateTutorialProgress } from "../lib/tutorial";
import { useDraggable } from "../lib/useDraggable";
import { WasmBattleEngine } from "../wasm/engine";
import type { LocalPveLaunchConfig } from "./LobbyPage";

interface BattlePageProps {
  dict: TranslationDict;
  catalog: CatalogData;
  user: UserProfile | null;
  mode: "local" | "online";
  isTutorial?: boolean;
  localConfig?: LocalPveLaunchConfig | null;
  roomId?: string;
  roomPassword?: string;
  evaTheme?: EvaTheme;
  onExit: () => void;
  onLaunchCampaignNext?: (stage: NonNullable<CatalogData["campaign_stages"]>[number]) => void;
  onOpenReplay: (matchId: string) => void;
  onOpenAccount: () => void;
}

function coordActionCost(a: CoordinatedAction): number {
  if ("EmergencyDcPush" in a) return 1;
  if ("ConcentratedFire" in a) return 2;
  return 2;
}
const LOG_AUTO_HIDE_MS = 6000;

export const BattlePage: React.FC<BattlePageProps> = ({
  dict,
  catalog,
  user,
  mode,
  isTutorial = false,
  localConfig,
  roomId,
  roomPassword,
  evaTheme = "modern",
  onExit,
  onLaunchCampaignNext,
  onOpenReplay,
  onOpenAccount,
}) => {
  const [view, setView] = useState<PlayerView | null>(null);
  const [campaignCleared, setCampaignCleared] = useState(false);
  const [campaignRewards, setCampaignRewards] = useState<CampaignRewardSummary | null>(null);
  const [campaignVerifyBusy, setCampaignVerifyBusy] = useState(false);
  const [commsQueue, setCommsQueue] = useState<CampaignRadioTransmission[]>([]);
  const seenCommsSeqRef = useRef(0);
  const commsModalPausedRef = useRef(false);
  const [campaignNextStage, setCampaignNextStage] = useState<
    NonNullable<CatalogData["campaign_stages"]>[number] | null
  >(null);
  const [mySide, setMySide] = useState<number>(0);
  const [phaseKind, setPhaseKind] = useState<"waiting" | "planning" | "resolving" | "interrupt" | "finished">("waiting");
  const [pulseNum, setPulseNum] = useState(0);
  const [isPlayingPulses, setIsPlayingPulses] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<PlaybackSpeed>(() => {
    try {
      return window.localStorage.getItem("som_pulse_speed") === "2" ? 2 : 1;
    } catch {
      return 1;
    }
  });
  const playbackSpeedRef = useRef<PlaybackSpeed>(playbackSpeed);
  playbackSpeedRef.current = playbackSpeed;
  const playbackQueueRef = useRef<PlaybackStep[]>([]);
  const playbackTimerRef = useRef<number | null>(null);
  const playbackRunningRef = useRef(false);
  const lastDisplayedEventCountRef = useRef(0);
  const [syncMask, setSyncMask] = useState(false);
  const [deadlineMs, setDeadlineMs] = useState<number | null>(null);
  const [phaseTotalMs, setPhaseTotalMs] = useState<number | null>(null);
  const [roomTurnTimerId, setRoomTurnTimerId] = useState<TurnTimerId | null>(null);
  const syncPhaseTimer = (
    nextDeadline: number | null,
    nextPhase: "waiting" | "planning" | "resolving" | "interrupt" | "finished",
    timerOverride?: TurnTimerId,
  ) => {
    setDeadlineMs(nextDeadline);
    if (nextDeadline !== null && (nextPhase === "planning" || nextPhase === "interrupt")) {
      const preset = TURN_TIMER_PRESETS[timerOverride ?? roomTurnTimerId ?? "standard_90"];
      const defaultMs = nextPhase === "interrupt" ? preset.interrupt_ms : preset.planning_ms;
      const observedMs = Math.max(1_000, nextDeadline - Date.now());
      setPhaseTotalMs(defaultMs !== null ? Math.max(defaultMs, observedMs) : null);
    } else {
      setPhaseTotalMs(null);
    }
  };
  const [nowMs, setNowMs] = useState(Date.now());
  const [submittedWait, setSubmittedWait] = useState(false);
  const [selectedShipId, setSelectedShipId] = useState<number | null>(null);
  const [shipOrders, setShipOrders] = useState<Record<number, ShipOrder>>({});
  const [coordActions, setCoordActions] = useState<CoordinatedAction[]>([]);
  const [coordDraft, setCoordDraft] = useState<{
    kind: "conc_fire" | "torp_wall";
    shipIds: number[];
    targetEnemyId: number | null;
    targetHex: Hex | null;
    pulse: number;
    speedSetting: TorpedoSpeedSetting;
  } | null>(null);
  const [emergencyOrders, setEmergencyOrders] = useState<Record<number, EmergencyAction>>({});
  const [cpPopoverOpen, setCpPopoverOpen] = useState(false);
  const [vpPopoverOpen, setVpPopoverOpen] = useState(false);
  const [weatherPopoverOpen, setWeatherPopoverOpen] = useState(false);
  const [turnWeatherBanner, setTurnWeatherBanner] = useState<TurnWeatherTransitionState | null>(null);
  const lastBannerTurnRef = useRef<number | null>(null);
  const prevWeatherSnapRef = useRef<TurnWeatherSnapshot | null>(null);
  const turnBannerNonceRef = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [roomClosedReason, setRoomClosedReason] = useState<
    "waiting_timeout" | "empty_timeout" | "disbanded" | null
  >(null);
  const [roomHostId, setRoomHostId] = useState("");

  // Interactive map planning state
  const [planningAimMode, setPlanningAimMode] = useState<"move" | "torpedo" | "secondary_target">("move");
  const [airAimKind, setAirAimKind] = useState<
    "fp_recon" | "fp_spot" | "cv_recon" | "cv_spot" | "cv_cap" | "cv_strike" | null
  >(null);
  const [starShellAimShipId, setStarShellAimShipId] = useState<number | null>(null);
  const [searchlightAim, setSearchlightAim] = useState<{ shipId: number; isEmergency: boolean } | null>(null);
  const [cvSpotBeneficiaryByShip, setCvSpotBeneficiaryByShip] = useState<Record<number, number>>({});
  const [torpDraftMode, setTorpDraftMode] = useState<TorpedoSpreadMode>("Narrow");
  const [torpDraftSpeed, setTorpDraftSpeed] = useState<TorpedoSpeedSetting>("Standard");
  const [torpDraftSalvoMode, setTorpDraftSalvoMode] = useState<TorpedoSalvoMode>("SingleMount");
  const [torpDraftPulse, setTorpDraftPulse] = useState<number>(2);
  const [selectedTorpMountId, setSelectedTorpMountId] = useState<number | null>(null);
  const [inspectedEnemyId, setInspectedEnemyId] = useState<number | null>(null);

  // Tutorial state & telemetry flags
  const [tutorialStepIdx, setTutorialStepIdx] = useState(0);
  const [tutorialCollapsed, setTutorialCollapsed] = useState(false);
  const [tutorialResetNonce, setTutorialResetNonce] = useState(0);
  const [tutorialFlags, setTutorialFlags] = useState({
    touchedMove: false,
    touchedGunnery: false,
    touchedSecondary: false,
    touchedTorpedoMulti: false,
    touchedSmoke: false,
    touchedAviation: false,
    touchedDc: false,
    touchedCoord: false,
    submittedTurn: false,
    hadInterrupt: false,
    inspectedTorpedo: false,
    firedStarShell: false,
  });

  // Interactive interrupt popover & map preview state
  const [interruptMenuShipId, setInterruptMenuShipId] = useState<number | null>(null);
  const [interruptSubMode, setInterruptSubMode] = useState<"menu" | "shift_fire" | "torpedo" | "searchlight">("menu");
  const [interruptTorpMode, setInterruptTorpMode] = useState<TorpedoSpreadMode>("Narrow");
  const [interruptTorpSpeed, setInterruptTorpSpeed] = useState<TorpedoSpeedSetting>("Standard");
  const [hoveredEmergencyAction, setHoveredEmergencyAction] = useState<{
    shipId: number;
    action: EmergencyAction;
  } | null>(null);
  const [highlightedTarget, setHighlightedTarget] = useState<HighlightedTarget | null>(null);
  const [focusHex, setFocusHex] = useState<{ hex: Hex; nonce: number } | null>(null);
  const focusNonceRef = useRef(0);
  const [selectedTorpedoId, setSelectedTorpedoId] = useState<number | null>(null);

  // Firing VFX particle queue driven by structured GunSalvo events
  const [salvoVfx, setSalvoVfx] = useState<GunSalvoVfx[]>([]);
  const seenVfxCountRef = useRef(0);

  // Auto-hiding backgroundless combat log state
  const [logVisible, setLogVisible] = useState(false);
  const [logPinned, setLogPinned] = useState(false);
  const [logHovered, setLogHovered] = useState(false);
  const prevEventCountRef = useRef(0);
  const logTimerRef = useRef<number | null>(null);

  // Canvas-bounded draggable floating dialogs
  const canvasFrameRef = useRef<HTMLDivElement | null>(null);
  const syncDockDrag = useDraggable<HTMLDivElement>({
    boundsRef: canvasFrameRef,
    resetKey: phaseKind === "interrupt" && syncMask,
    margin: 6,
  });
  const interruptDockDrag = useDraggable<HTMLDivElement>({
    boundsRef: canvasFrameRef,
    resetKey: phaseKind === "interrupt" && !syncMask,
    margin: 6,
  });
  const finishedCardDrag = useDraggable<HTMLDivElement>({
    boundsRef: canvasFrameRef,
    resetKey: phaseKind === "finished",
    margin: 6,
  });
  const torpBarDrag = useDraggable<HTMLDivElement>({
    boundsRef: canvasFrameRef,
    margin: 6,
  });
  const coordBarDrag = useDraggable<HTMLDivElement>({
    boundsRef: canvasFrameRef,
    resetKey: coordDraft?.kind ?? null,
    margin: 6,
  });

  useEffect(() => {
    const events = view?.events ?? [];
    if (events.length < seenVfxCountRef.current) {
      seenVfxCountRef.current = 0;
    }
    if (events.length > seenVfxCountRef.current) {
      const now = performance.now();
      const added: GunSalvoVfx[] = [];
      for (let i = seenVfxCountRef.current; i < events.length; i++) {
        const ev = events[i];
        const p = ev.payload;
        if (p && p.type === "gun_salvo") {
          const isMine = (view?.friendly_ships ?? []).some((s) => s.id === p.attacker_id);
          added.push({
            id: `${ev.turn}-${ev.pulse}-${i}-${p.attacker_id}`,
            attackerId: p.attacker_id,
            targetId: p.target_id,
            attackerPos: p.attacker_pos ?? null,
            targetPos: p.target_pos,
            shots: p.shots,
            hits: p.hits,
            isSecondary: Boolean(p.is_secondary),
            caliberMm: p.caliber_mm ?? 203,
            shellType: p.shell_type ?? null,
            citadels: p.citadels ?? 0,
            bounces: p.bounces ?? 0,
            overpens: p.overpens ?? 0,
            attackerIsMine: isMine,
            spawnTimeMs: now,
          });
        }
      }
      seenVfxCountRef.current = events.length;
      if (added.length > 0) {
        setSalvoVfx((prev) => [...prev.filter((x) => now - x.spawnTimeMs < 1100), ...added]);
        window.setTimeout(() => {
          const t = performance.now();
          setSalvoVfx((prev) => prev.filter((x) => t - x.spawnTimeMs < 1150));
        }, 1250);
      }
    }
  }, [view?.events, view?.friendly_ships]);

  // Online room staging state
  const [roomTitle, setRoomTitle] = useState("");
  const [roomScenario, setRoomScenario] = useState("meeting");
  const [roomTp, setRoomTp] = useState(1000);
  const [inviteCode, setInviteCode] = useState("");
  const [members, setMembers] = useState<RoomMemberState[]>([]);
  const [oppConnected, setOppConnected] = useState(true);
  const [selectedFleetKey, setSelectedFleetKey] = useState("preset:rn_home_fleet");
  const [matchResult, setMatchResult] = useState<{
    matchId: string | null;
    winner: number | null;
    reason: string;
    blueVp: number;
    redVp: number;
    eloDelta: number;
  } | null>(null);

  const [showMetChart, setShowMetChart] = useState(false);
  const metChartDrag = useDraggable<HTMLDivElement>({ resetKey: showMetChart, margin: 8 });

  // Local PvE engine refs
  const engineRef = useRef<WasmBattleEngine | null>(null);
  const localSeedRef = useRef<string>("2026");
  const localCmdsRef = useRef<ReplayCommandEntry[]>([]);
  const localSeqRef = useRef(1);
  const wsRef = useRef<WebSocket | null>(null);
  const jitterTimersRef = useRef<number[]>([]);
  const clearJitterTimers = () => {
    for (const id of jitterTimersRef.current) window.clearTimeout(id);
    jitterTimersRef.current = [];
  };

  const localBps = useMemo(() => loadLocalBlueprints(), []);

  // Countdown tick
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 250);
    return () => window.clearInterval(id);
  }, []);

  // Auto-show and auto-hide combat log on new visible events (pause while hovered)
  const visibleLogEvents = useMemo(
    () => (view?.events ?? []).filter((ev) => ev.kind !== "gun_salvo"),
    [view?.events],
  );
  const reversedLogEvents = useMemo(
    () => visibleLogEvents.slice().reverse(),
    [visibleLogEvents],
  );
  const eventCount = visibleLogEvents.length;

  useEffect(() => {
    if (eventCount < prevEventCountRef.current) {
      prevEventCountRef.current = eventCount;
      return;
    }
    if (eventCount > prevEventCountRef.current) {
      prevEventCountRef.current = eventCount;
      setLogVisible(true);
      if (logTimerRef.current !== null) {
        window.clearTimeout(logTimerRef.current);
        logTimerRef.current = null;
      }
      if (!logHovered && !logPinned) {
        logTimerRef.current = window.setTimeout(() => {
          setLogVisible(false);
          logTimerRef.current = null;
        }, LOG_AUTO_HIDE_MS);
      }
    }
  }, [eventCount, logHovered, logPinned]);

  useEffect(() => {
    if (logHovered || logPinned) {
      if (logTimerRef.current !== null) {
        window.clearTimeout(logTimerRef.current);
        logTimerRef.current = null;
      }
    } else if (logVisible && logTimerRef.current === null) {
      logTimerRef.current = window.setTimeout(() => {
        setLogVisible(false);
        logTimerRef.current = null;
      }, LOG_AUTO_HIDE_MS);
    }
  }, [logHovered, logPinned, logVisible]);

  useEffect(() => {
    return () => {
      if (logTimerRef.current !== null) window.clearTimeout(logTimerRef.current);
    };
  }, []);

  // Escape key exits aim mode or closes interrupt popover; Space skips active pulse playback
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === " " || e.code === "Space") {
        const tag = (document.activeElement?.tagName ?? "").toUpperCase();
        if (
          phaseKind === "resolving" &&
          isPlayingPulses &&
          tag !== "INPUT" &&
          tag !== "TEXTAREA" &&
          tag !== "SELECT" &&
          tag !== "BUTTON"
        ) {
          e.preventDefault();
          handleSkipPulsePlayback();
        }
        return;
      }
      if (e.key !== "Escape") return;
      if (planningAimMode === "torpedo" || planningAimMode === "secondary_target") {
        setPlanningAimMode("move");
      }
      if (airAimKind !== null) {
        setAirAimKind(null);
      }
      if (starShellAimShipId !== null) {
        setStarShellAimShipId(null);
      }
      if (searchlightAim !== null) {
        setSearchlightAim(null);
      }
      if (selectedTorpedoId !== null) {
        setSelectedTorpedoId(null);
      }
      if (highlightedTarget !== null) {
        setHighlightedTarget(null);
      }
      if (interruptSubMode !== "menu") {
        setInterruptSubMode("menu");
        setHoveredEmergencyAction(null);
      } else if (interruptMenuShipId !== null) {
        setInterruptMenuShipId(null);
        setHoveredEmergencyAction(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phaseKind, isPlayingPulses, planningAimMode, airAimKind, starShellAimShipId, searchlightAim, interruptSubMode, interruptMenuShipId, selectedTorpedoId, highlightedTarget]);

  useEffect(() => {
    if (phaseKind !== "planning" || submittedWait) {
      setAirAimKind(null);
      setStarShellAimShipId(null);
      setSearchlightAim((prev) => (prev?.isEmergency && phaseKind === "interrupt" ? prev : null));
    }
  }, [phaseKind, submittedWait]);

  const secondsLeft = deadlineMs ? Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000)) : null;

  const clearPlaybackQueue = () => {
    if (playbackTimerRef.current !== null) {
      window.clearTimeout(playbackTimerRef.current);
      playbackTimerRef.current = null;
    }
    playbackQueueRef.current = [];
    playbackRunningRef.current = false;
    setIsPlayingPulses(false);
  };

  useEffect(() => {
    return () => {
      if (playbackTimerRef.current !== null) {
        window.clearTimeout(playbackTimerRef.current);
        playbackTimerRef.current = null;
      }
      playbackQueueRef.current = [];
      playbackRunningRef.current = false;
    };
  }, []);

  const ingestCampaignTransmissions = (nextView: PlayerView) => {
    const txs = nextView.campaign_transmissions;
    if (!txs || txs.length === 0) return;
    let maxSeq = seenCommsSeqRef.current;
    const modalAdditions: CampaignRadioTransmission[] = [];
    for (const tx of txs) {
      if (tx.seq > seenCommsSeqRef.current) {
        if (tx.seq > maxSeq) maxSeq = tx.seq;
        if (tx.modal_pause) {
          modalAdditions.push(tx);
        }
      }
    }
    if (maxSeq > seenCommsSeqRef.current) {
      seenCommsSeqRef.current = maxSeq;
    }
    if (modalAdditions.length > 0) {
      commsModalPausedRef.current = true;
      setCommsQueue((prev) => [...prev, ...modalAdditions]);
    }
  };

  const applyPlaybackStep = (step: PlaybackStep) => {
    ingestCampaignTransmissions(step.view);
    if (step.kind === "pulse") {
      setPulseNum(step.pulse);
      setPhaseKind("resolving");
      setSyncMask(false);
      syncPhaseTimer(step.deadlineMs, "resolving");
      setView(step.view);
      lastDisplayedEventCountRef.current = step.view.events.length;
      return;
    }
    if (step.kind === "interrupt") {
      setPulseNum(step.pulse);
      setSyncMask(step.syncMask);
      setPhaseKind("interrupt");
      syncPhaseTimer(step.deadlineMs, "interrupt");
      setEmergencyOrders({});
      setInterruptMenuShipId(null);
      setInterruptSubMode("menu");
      setHoveredEmergencyAction(null);
      setPlanningAimMode("move");
      setView(step.view);
      lastDisplayedEventCountRef.current = step.view.events.length;
      return;
    }
    if (step.kind === "planning") {
      setPhaseKind("planning");
      setPulseNum(0);
      setSyncMask(false);
      syncPhaseTimer(step.deadlineMs, "planning");
      setSubmittedWait(false);
      setShipOrders({});
      setCoordActions([]);
      setCoordDraft(null);
      setSelectedTorpMountId(null);
      setEmergencyOrders({});
      setInterruptMenuShipId(null);
      setInterruptSubMode("menu");
      setHoveredEmergencyAction(null);
      setPlanningAimMode("move");
      setView(step.view);
      lastDisplayedEventCountRef.current = step.view.events.length;
      setSelectedShipId((prev) => {
        if (
          prev !== null &&
          step.view.friendly_ships.some(
            (s) => s.id === prev && s.alive && !s.disengaged,
          )
        ) {
          return prev;
        }
        return (
          step.view.friendly_ships.find((s) => s.alive && !s.disengaged && !s.is_merchant)?.id ??
          step.view.friendly_ships.find((s) => s.alive && !s.disengaged)?.id ??
          step.view.friendly_ships[0]?.id ??
          null
        );
      });
      return;
    }
    // step.kind === "finished"
    setView(step.view);
    lastDisplayedEventCountRef.current = step.view.events.length;
    syncPhaseTimer(null, "finished");
    setPhaseKind("finished");
    setSyncMask(false);
    setInterruptMenuShipId(null);
    if (step.isLocal && localConfig?.campaignStageId && step.winner === 0) {
      const stageId = localConfig.campaignStageId;
      const allStages = catalog.campaign_stages ?? [];
      const curStage = allStages.find((st) => st.id === stageId);
      const campaignId = localConfig.campaignId ?? curStage?.campaign_id ?? "chapter_1";
      const proof: CampaignClearProof = {
        stage_id: stageId,
        seed: localSeedRef.current,
        blue_fleet: localConfig.blueFleet,
        sortie_roster_ids: localConfig.sortieRosterIds,
        commands: localCmdsRef.current.filter((c) => c.side === 0),
        claimed_turns: step.view.turn,
        claimed_vp: step.view.vp,
        recorded_at: Date.now(),
      };
      const localSave = curStage ? loadLocalCampaignSave(catalog, campaignId) : null;
      if (localSave && curStage) {
        const localRes = applyLocalStageVictory(localSave, curStage, step.view.turn, step.view.vp);
        setCampaignRewards(localRes.rewards);
      } else {
        markCampaignStageCompleted(stageId, step.view.turn, step.view.vp);
      }
      setCampaignCleared(true);
      setCampaignNextStage(
        curStage ? getNextCampaignStage(allStages, curStage, { [stageId]: { completed: true, best_turns: step.view.turn, best_vp: step.view.vp, completed_at: Date.now() } }) : null,
      );
      if (user) {
        setCampaignVerifyBusy(true);
        api
          .completeCampaignStage(campaignId, {
            stage_id: proof.stage_id,
            seed: proof.seed,
            blue_fleet: proof.blue_fleet,
            sortie_roster_ids: proof.sortie_roster_ids,
            commands: proof.commands,
          })
          .then((res) => {
            persistLocalCampaignSave(res.save);
            setCampaignRewards(res.rewards);
          })
          .catch(() => {
            enqueuePendingCampaignProof(campaignId, proof);
          })
          .finally(() => {
            setCampaignVerifyBusy(false);
          });
      } else {
        enqueuePendingCampaignProof(campaignId, proof);
      }
    }
    setMatchResult({
      matchId: step.matchId,
      winner: step.winner,
      reason: step.reason,
      blueVp: step.blueVp,
      redVp: step.redVp,
      eloDelta: step.eloDelta,
    });
  };

  const stepPlaybackQueue = () => {
    const next = playbackQueueRef.current.shift();
    if (!next) {
      playbackTimerRef.current = null;
      playbackRunningRef.current = false;
      setIsPlayingPulses(false);
      return;
    }

    const prevEventCount = lastDisplayedEventCountRef.current;
    applyPlaybackStep(next);

    if (commsModalPausedRef.current) {
      playbackTimerRef.current = null;
      playbackRunningRef.current = false;
      setIsPlayingPulses(false);
      return;
    }

    if (next.kind === "pulse") {
      playbackRunningRef.current = true;
      setIsPlayingPulses(true);
      const delayMs = computePulseDurationMs(prevEventCount, next.view, playbackSpeedRef.current);
      playbackTimerRef.current = window.setTimeout(() => {
        playbackTimerRef.current = null;
        stepPlaybackQueue();
      }, delayMs);
      return;
    }

    if (next.kind === "interrupt" && playbackQueueRef.current.length > 0) {
      playbackRunningRef.current = true;
      setIsPlayingPulses(true);
      const delayMs = Math.round(280 / playbackSpeedRef.current);
      playbackTimerRef.current = window.setTimeout(() => {
        playbackTimerRef.current = null;
        stepPlaybackQueue();
      }, delayMs);
      return;
    }

    playbackTimerRef.current = null;
    playbackRunningRef.current = false;
    setIsPlayingPulses(false);
  };

  const handleAcknowledgeCommsModal = () => {
    setCommsQueue((prev) => {
      const rest = prev.slice(1);
      if (rest.length === 0) {
        commsModalPausedRef.current = false;
        window.setTimeout(() => {
          if (
            !commsModalPausedRef.current &&
            playbackQueueRef.current.length > 0 &&
            !playbackRunningRef.current
          ) {
            stepPlaybackQueue();
          }
        }, 0);
      }
      return rest;
    });
  };

  const enqueueSteps = (steps: ReadonlyArray<PlaybackStep>) => {
    if (steps.length === 0) return;
    let q = playbackQueueRef.current;
    for (const s of steps) {
      q = enqueuePlaybackStep(q, s);
    }
    playbackQueueRef.current = q;
    if (!playbackRunningRef.current && playbackTimerRef.current === null) {
      const head = q[0];
      if (head && head.kind === "interrupt" && head.jitterMs > 0) {
        playbackRunningRef.current = true;
        setIsPlayingPulses(true);
        const tid = window.setTimeout(() => {
          jitterTimersRef.current = jitterTimersRef.current.filter((x) => x !== tid);
          playbackTimerRef.current = null;
          stepPlaybackQueue();
        }, head.jitterMs);
        jitterTimersRef.current.push(tid);
        playbackTimerRef.current = tid;
      } else {
        stepPlaybackQueue();
      }
    }
  };

  const handleTogglePlaybackSpeed = () => {
    setPlaybackSpeed((prev) => {
      const next: PlaybackSpeed = prev === 1 ? 2 : 1;
      playbackSpeedRef.current = next;
      try {
        window.localStorage.setItem("som_pulse_speed", String(next));
      } catch {
        // ignore storage failure
      }
      return next;
    });
  };

  const handleSkipPulsePlayback = () => {
    if (playbackTimerRef.current !== null) {
      window.clearTimeout(playbackTimerRef.current);
      playbackTimerRef.current = null;
    }
    clearJitterTimers();
    const { target, remaining, vfxBaselineEventCount } = skipPlaybackToInteractive(
      playbackQueueRef.current,
      lastDisplayedEventCountRef.current,
    );
    playbackQueueRef.current = remaining;
    playbackRunningRef.current = false;
    setIsPlayingPulses(false);
    if (!target) return;
    seenVfxCountRef.current = vfxBaselineEventCount;
    if (target.kind === "planning" || target.kind === "finished") {
      setSalvoVfx([]);
    }
    applyPlaybackStep(target);
    if (remaining.length > 0 && target.kind === "pulse") {
      stepPlaybackQueue();
    }
  };

  // Initialize Local PvE / Tutorial / Campaign
  useEffect(() => {
    if (mode !== "local") return;
    const cfg: LocalPveLaunchConfig = localConfig ?? {
      scenarioId: "meeting",
      tpBudget: 1000,
      blueFleet: catalog.presets[0].ships,
      redFleet: catalog.presets[1]?.ships ?? catalog.presets[0].ships,
    };
    setCampaignCleared(false);
    setCampaignRewards(null);
    setCampaignVerifyBusy(false);
    setCampaignNextStage(null);
    seenCommsSeqRef.current = 0;
    commsModalPausedRef.current = false;
    setCommsQueue([]);
    try {
      const seed = cfg.seed != null ? String(cfg.seed) : String(Math.floor(Math.random() * 1_000_000_000));
      localSeedRef.current = seed;
      localCmdsRef.current = [];
      localSeqRef.current = 1;
      const engine = cfg.campaignStageId
        ? WasmBattleEngine.new_campaign(
            cfg.campaignStageId,
            JSON.stringify(cfg.blueFleet),
            seed,
          )
        : WasmBattleEngine.new_with_options(
            cfg.scenarioId,
            JSON.stringify(cfg.blueFleet),
            JSON.stringify(cfg.redFleet),
            cfg.tpBudget,
            seed,
            cfg.mapId ?? "random",
            cfg.timeScheduleId ?? "default",
          );
      engineRef.current = engine;
      clearPlaybackQueue();
      seenVfxCountRef.current = 0;
      lastDisplayedEventCountRef.current = 0;
      setSalvoVfx([]);
      const v = JSON.parse(engine.view_for(0)) as PlayerView;
      const campaignStage = cfg.campaignStageId
        ? (catalog.campaign_stages ?? []).find((st) => st.id === cfg.campaignStageId)
        : undefined;
      setMySide(0);
      setView(v);
      ingestCampaignTransmissions(v);
      lastDisplayedEventCountRef.current = v.events.length;
      setPhaseKind("planning");
      setPlanningAimMode("move");
      setRoomScenario(cfg.scenarioId);
      setRoomTp(cfg.tpBudget);
      setRoomTitle(
        isTutorial
          ? dict.tutorialBannerTitle
          : campaignStage
            ? dict.campaignStages[campaignStage.id]?.name ?? campaignStage.name
            : dict.localPveBadge,
      );
      setShipOrders({});
      setCoordActions([]);
      setCoordDraft(null);
      setSelectedTorpMountId(null);
      setEmergencyOrders({});
      setPhaseKind("planning");
      setSelectedShipId(v.friendly_ships[0]?.id ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    return () => {
      clearPlaybackQueue();
      engineRef.current?.free();
      engineRef.current = null;
    };
  }, [mode, localConfig, tutorialResetNonce]);

  useEffect(() => {
    setSelectedTorpMountId(null);
  }, [selectedShipId, view?.turn]);

  useEffect(() => {
    if (phaseKind === "interrupt") {
      setTutorialFlags((prev) => (prev.hadInterrupt ? prev : { ...prev, hadInterrupt: true }));
    }
  }, [phaseKind]);

  // Reset turn-start weather transition tracker when starting/switching battles
  useEffect(() => {
    lastBannerTurnRef.current = null;
    prevWeatherSnapRef.current = null;
    setTurnWeatherBanner(null);
  }, [mode, localConfig, roomId, tutorialResetNonce]);

  // Play center-screen weather/time animation at the start of every turn
  useEffect(() => {
    if (!view || phaseKind === "waiting" || phaseKind === "finished") return;
    if (phaseKind !== "planning") return;
    if (lastBannerTurnRef.current === view.turn) return;

    const currSnap: TurnWeatherSnapshot = {
      turn: view.turn,
      weather: view.weather,
      timeOfDay: view.time_of_day ?? "Day",
      windDir: view.wind_dir,
      windStrength: view.wind_strength ?? 1,
    };
    const prevSnap = prevWeatherSnapRef.current;
    lastBannerTurnRef.current = view.turn;
    prevWeatherSnapRef.current = currSnap;
    turnBannerNonceRef.current += 1;

    const transition = buildTurnWeatherTransition(prevSnap, currSnap, turnBannerNonceRef.current);
    setTurnWeatherBanner(transition);
    const durationMs = 2050;
    const tid = window.setTimeout(() => {
      setTurnWeatherBanner((cur) => (cur && cur.nonce === transition.nonce ? null : cur));
    }, durationMs);
    return () => window.clearTimeout(tid);
  }, [view?.turn, view?.weather, view?.time_of_day, view?.wind_dir, view?.wind_strength, phaseKind]);

  // Initialize Online PvP WS
  useEffect(() => {
    if (mode !== "online" || !roomId) return;
    if (!user) {
      onOpenAccount();
      return;
    }

    let cancelled = false;
    let finished = false;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (cancelled || finished) return;
      const ws = new WebSocket(roomWsUrl(roomId));
      wsRef.current = ws;

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(String(evt.data)) as RoomToClientMsg;
          if (msg.type === "error") {
            clearPlaybackQueue();
            setError(translateError(dict, msg.message));
            setSubmittedWait(false);
            setSyncMask(false);
            return;
          }
          if (msg.type === "room_state") {
            setRoomTitle(msg.title);
            setRoomScenario(msg.scenario_id);
            setRoomTp(msg.tp_budget);
            setSelectedFleetKey((prev) => {
              if (prev.startsWith("local:")) {
                const bp = localBps.find((b) => b.id === prev.slice(6));
                if (bp && bp.tp_budget <= msg.tp_budget) return prev;
              } else {
                const pid = prev.startsWith("preset:") ? prev.slice(7) : prev;
                const p = catalog.presets.find((x) => x.id === pid);
                if (p && p.tp_budget <= msg.tp_budget) return prev;
              }
              const fitting = catalog.presets.filter((p) => p.tp_budget <= msg.tp_budget);
              if (fitting.length === 0) return prev;
              const pick =
                msg.my_side === 1 && fitting.length >= 2 ? fitting[1] : fitting[0];
              return `preset:${pick.id}`;
            });
            setInviteCode(msg.invite_code);
            setRoomHostId(msg.host_user_id ?? "");
            setMembers(msg.members);
            setOppConnected(msg.opponent_connected);
            const nextTimer = msg.turn_timer_id ?? "standard_90";
            setRoomTurnTimerId(nextTimer);
            if (msg.my_side !== null) setMySide(msg.my_side);

            const playbackActive =
              msg.status === "active" &&
              (playbackRunningRef.current || playbackQueueRef.current.length > 0);
            if (!playbackActive) {
              clearJitterTimers();
              clearPlaybackQueue();
              const nextPhaseKind =
                msg.status === "waiting"
                  ? "waiting"
                  : msg.status === "finished"
                    ? "finished"
                    : msg.sync_mask || msg.view?.interrupt_pending_for_me
                      ? "interrupt"
                      : "planning";
              syncPhaseTimer(msg.deadline_ms, nextPhaseKind, nextTimer);
              setSyncMask(msg.sync_mask);
              if (msg.view) {
                setView(msg.view);
                lastDisplayedEventCountRef.current = msg.view.events.length;
                const firstWarship =
                  msg.view.friendly_ships.find((s) => s.alive && !s.disengaged && !s.is_merchant)?.id ??
                  msg.view.friendly_ships.find((s) => s.alive && !s.disengaged)?.id ??
                  null;
                setSelectedShipId((prev) => {
                  if (
                    prev !== null &&
                    msg.view!.friendly_ships.some(
                      (s) => s.id === prev && s.alive && !s.disengaged,
                    )
                  ) {
                    return prev;
                  }
                  return firstWarship;
                });
              }
              if (msg.status === "waiting") {
                setPhaseKind("waiting");
              } else if (msg.status === "finished") {
                finished = true;
                setPhaseKind("finished");
              } else if (msg.sync_mask || msg.view?.interrupt_pending_for_me) {
                setPhaseKind("interrupt");
              } else {
                setPhaseKind("planning");
                const me = msg.members.find((m) => m.user_id === user.id);
                setSubmittedWait(Boolean(me?.submitted_this_phase));
              }
            }
          } else if (msg.type === "pulse_frame") {
            const isInterruptFrame = msg.sync_mask || msg.view.interrupt_pending_for_me;
            const step: PlaybackStep = isInterruptFrame
              ? {
                  kind: "interrupt",
                  turn: msg.turn,
                  pulse: msg.pulse,
                  view: msg.view,
                  syncMask: msg.sync_mask,
                  deadlineMs: msg.deadline_ms,
                  jitterMs: msg.jitter_ms,
                }
              : {
                  kind: "pulse",
                  turn: msg.turn,
                  pulse: msg.pulse,
                  view: msg.view,
                  deadlineMs: msg.deadline_ms,
                };
            enqueueSteps([step]);
          } else if (msg.type === "planning_ready") {
            enqueueSteps([
              {
                kind: "planning",
                turn: msg.turn,
                view: msg.view,
                deadlineMs: msg.deadline_ms,
              },
            ]);
          } else if (msg.type === "room_closed") {
            finished = true;
            clearJitterTimers();
            clearPlaybackQueue();
            setRoomClosedReason(msg.reason);
            syncPhaseTimer(null, "finished");
            setPhaseKind("finished");
          } else if (msg.type === "match_finished") {
            finished = true;
            enqueueSteps([
              {
                kind: "finished",
                view: msg.view,
                matchId: msg.match_id,
                winner: msg.winner,
                reason: msg.reason,
                blueVp: msg.blue_vp,
                redVp: msg.red_vp,
                eloDelta: msg.elo_delta,
              },
            ]);
          }
        } catch {
          // ignore bad frame
        }
      };

      ws.onerror = () => {
        setError(dict.wsConnectionError);
      };

      ws.onclose = () => {
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (!cancelled && !finished) {
          reconnectTimer = window.setTimeout(connect, 1500);
        }
      };
    };

    void (async () => {
      try {
        await api.joinRoom(roomId, roomPassword);
      } catch (err) {
        if (cancelled) return;
        finished = true;
        setError(translateError(dict, err instanceof Error ? err.message : String(err)));
        return;
      }
      if (!cancelled && !finished) {
        connect();
      }
    })();

    return () => {
      cancelled = true;
      clearJitterTimers();
      clearPlaybackQueue();
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [mode, roomId, roomPassword, user?.id]);

  const sendRoom = (payload: unknown): boolean => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
      return true;
    }
    setError(dict.wsConnectionError);
    return false;
  };

  const resolveFleetByKey = (key: string): ShipBlueprintConfig[] => {
    if (key.startsWith("local:")) {
      const f = localBps.find((b) => b.id === key.slice(6));
      if (f) return f.ships;
    }
    const p = catalog.presets.find((x) => x.id === (key.startsWith("preset:") ? key.slice(7) : key));
    return (p ?? catalog.presets[0]).ships;
  };

  const selectedShip =
    view?.friendly_ships.find(
      (s) => s.id === selectedShipId && s.alive && !s.disengaged,
    ) ?? null;
  const inspectedEnemy =
    inspectedEnemyId !== null
      ? (view?.spotted_enemies.find((e) => e.id === inspectedEnemyId) ?? null)
      : null;
  const currentOrder: ShipOrder = selectedShip
    ? (shipOrders[selectedShip.id] ?? {
        ship_id: selectedShip.id,
        telegraph: selectedShip.telegraph,
        turn: "None",
        primary_target: selectedShip.primary_target,
        cease_fire: Boolean(selectedShip.cease_fire_active),
        shell_pref: selectedShip.shell_pref,
        secondary_stance: selectedShip.secondary_stance,
        secondary_priority_target: selectedShip.secondary_priority_target,
        dc_priority: selectedShip.dc_priority,
      })
    : { ship_id: -1 };

  const patchOrder = (shipId: number, patch: Partial<ShipOrder>) => {
    let clearedInvalidCvAir = false;
    setShipOrders((prev) => {
      const existing = prev[shipId];
      const ship = view?.friendly_ships.find((s) => s.id === shipId);
      const base: ShipOrder = existing ?? {
        ship_id: shipId,
        cease_fire: Boolean(ship?.cease_fire_active),
      };
      const next: ShipOrder = {
        ...base,
        ...patch,
      };
      if (ship && view && ship.design.hull.ship_class === "CV") {
        const queued = getQueuedAirMissions(next);
        if (queued.length > 0 && !("launch_air_missions" in patch)) {
          const deck = evaluateCarrierFlightDeck(
            ship,
            next,
            view.weather,
            view.time_of_day ?? "Day",
          );
          const hasStrike = queued.some(
            (m) => typeof m === "object" && "TorpedoHarassment" in m,
          );
          if (!deck.canLaunchAny || (hasStrike && !deck.canLaunchTorpedo)) {
            next.launch_air_missions = [];
            next.launch_air = null;
            clearedInvalidCvAir = true;
          }
        }
      }
      return {
        ...prev,
        [shipId]: next,
      };
    });
    if (clearedInvalidCvAir && selectedShipId === shipId) {
      setAirAimKind((k) => (k && k.startsWith("cv_") ? null : k));
    }
    if (isTutorial) {
      setTutorialFlags((prev) => ({
        ...prev,
        touchedMove: prev.touchedMove || patch.telegraph !== undefined || (patch.turn !== undefined && patch.turn !== "None"),
        touchedGunnery:
          prev.touchedGunnery ||
          (patch.primary_target !== undefined && patch.primary_target !== null) ||
          patch.shell_pref !== undefined,
        touchedSecondary:
          prev.touchedSecondary ||
          patch.secondary_stance !== undefined ||
          (patch.secondary_priority_target !== undefined && patch.secondary_priority_target !== null),
        touchedSmoke: prev.touchedSmoke || Boolean(patch.emit_smoke),
        touchedAviation:
          prev.touchedAviation ||
          Boolean(patch.launch_air) ||
          Boolean(patch.launch_air_missions && patch.launch_air_missions.length > 0),
        touchedDc: prev.touchedDc || patch.dc_priority !== undefined,
        firedStarShell: prev.firedStarShell || Boolean(patch.fire_star_shell),
        touchedTorpedoMulti:
          prev.touchedTorpedoMulti ||
          ((patch.launch_torpedoes?.filter((t) => (t.salvo_mode ?? "FullBroadside") === "SingleMount").length ?? 0) >= 2),
      }));
    }
  };

  const handleSelectShip = (id: number) => {
    setSelectedShipId(id);
    setAirAimKind(null);
    setStarShellAimShipId(null);
    setSearchlightAim(null);
    if (phaseKind === "interrupt" && !syncMask && view?.interrupt_pending_for_me) {
      setInterruptMenuShipId((prev) => (prev === id ? null : id));
      setInterruptSubMode("menu");
      setHoveredEmergencyAction(null);
    } else if (planningAimMode === "torpedo" || planningAimMode === "secondary_target") {
      setPlanningAimMode("move");
    }
  };

  const handleSubmitOrders = () => {
    setError(null);
    setAirAimKind(null);
    setStarShellAimShipId(null);
    setSearchlightAim(null);
    setPlanningAimMode("move");
    setCoordDraft(null);
    if (isTutorial) {
      setTutorialFlags((prev) => (prev.submittedTurn ? prev : { ...prev, submittedTurn: true }));
    }
    const payload: TurnOrders = {
      ship_orders: Object.values(shipOrders),
      coordinated_actions: coordActions,
    };
    if (mode === "local") {
      const engine = engineRef.current;
      if (!engine || !view) return;
      try {
        engine.submit_orders(0, JSON.stringify(payload));
        localCmdsRef.current.push({
          seq: localSeqRef.current++,
          turn: view.turn,
          pulse: 0,
          kind: "turn_orders",
          side: 0,
          payload,
        });
        const botOrders = JSON.parse(engine.plan_bot_orders(1)) as TurnOrders;
        engine.submit_orders(1, JSON.stringify(botOrders));
        localCmdsRef.current.push({
          seq: localSeqRef.current++,
          turn: view.turn,
          pulse: 0,
          kind: "turn_orders",
          side: 1,
          payload: botOrders,
        });
        const steps = collectLocalEngineSteps(engine, (turn, pulse, orders) => {
          localCmdsRef.current.push({
            seq: localSeqRef.current++,
            turn,
            pulse,
            kind: "interrupt_orders",
            side: 1,
            payload: orders,
          });
        });
        enqueueSteps(steps);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    if (sendRoom({ type: "submit_orders", orders: payload })) {
      setSubmittedWait(true);
    }
  };

  const handleSubmitInterrupt = (hold = false) => {
    setError(null);
    setInterruptMenuShipId(null);
    setInterruptSubMode("menu");
    setHoveredEmergencyAction(null);
    const orders: EmergencyOrder[] = hold
      ? []
      : Object.entries(emergencyOrders).map(([id, action]) => ({
          ship_id: Number(id),
          action,
        }));
    if (mode === "local") {
      const engine = engineRef.current;
      if (!engine || !view) return;
      try {
        engine.submit_interrupt_orders(0, JSON.stringify(orders));
        localCmdsRef.current.push({
          seq: localSeqRef.current++,
          turn: view.turn,
          pulse: pulseNum,
          kind: "interrupt_orders",
          side: 0,
          payload: orders,
        });
        const steps = collectLocalEngineSteps(
          engine,
          (turn, pulse, botOrders) => {
            localCmdsRef.current.push({
              seq: localSeqRef.current++,
              turn,
              pulse,
              kind: "interrupt_orders",
              side: 1,
              payload: botOrders,
            });
          },
          { turn: view.turn, pulse: pulseNum },
        );
        enqueueSteps(steps);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    if (sendRoom({ type: "submit_interrupt", orders })) {
      setSyncMask(true);
    }
  };

  const exportLocalReplay = () => {
    if (!matchResult || !localConfig) return;
    const archive: ReplayArchive = {
      version: 1,
      scenario_id: localConfig.scenarioId,
      map_id: view?.map_id ?? localConfig.mapId ?? "open_ocean",
      time_schedule_id: localConfig.timeScheduleId ?? "default",
      tp_budget: localConfig.tpBudget,
      seed: localSeedRef.current,
      blue_name: user?.display_name ?? dict.blueSide,
      red_name: dict.botName,
      blue_fleet: localConfig.blueFleet,
      red_fleet: localConfig.redFleet,
      commands: localCmdsRef.current,
      result: {
        winner: matchResult.winner,
        reason: matchResult.reason,
        turns: view?.turn ?? 1,
        blue_vp: matchResult.blueVp,
        red_vp: matchResult.redVp,
      },
      created_at: Date.now(),
    };
    downloadJsonFile(`som_pve_replay_${Date.now()}.json`, archive);
  };

  // Total pending emergency CP spend
  const emergencyCpSpend = useMemo(() => {
    if (phaseKind !== "interrupt") return 0;
    return Object.values(emergencyOrders).reduce((acc, a) => acc + emergencyActionCpCost(a), 0);
  }, [phaseKind, emergencyOrders]);

  // Reachable moves for selected ship during Planning
  const reachableMoves = useMemo((): ReachableMoveOption[] => {
    if (!view || !selectedShip || phaseKind !== "planning" || submittedWait) return [];
    return computeReachableMoves(
      selectedShip,
      view.map_width,
      view.map_height,
      view.terrain_cells,
    );
  }, [view, selectedShip, phaseKind, submittedWait]);

  // Committed friendly movement paths during Planning
  const committedMovePaths = useMemo((): CommittedMovePath[] => {
    if (!view || phaseKind !== "planning") return [];
    const dcSet = new Set<number>();
    for (const a of coordActions) {
      if ("EmergencyDcPush" in a) dcSet.add(a.EmergencyDcPush.ship_id);
    }
    const out: CommittedMovePath[] = [];
    for (const s of view.friendly_ships) {
      if (!s.alive || s.disengaged || s.is_merchant) continue;
      const ord = shipOrders[s.id];
      const inDc = dcSet.has(s.id) || s.dc_boost_this_turn;
      if (!ord && !inDc) continue;
      let effTele = ord?.telegraph ?? s.telegraph;
      if (inDc && (effTele === "Full" || effTele === "Flank")) {
        effTele = "Half";
      }
      const sim = simulateShipPath(s, {
        telegraph: effTele,
        turn: ord?.turn ?? "None",
        startPulse: 1,
        isEmergency: false,
        mapWidth: view.map_width,
        mapHeight: view.map_height,
      });
      out.push({
        shipId: s.id,
        path: sim.path,
        endFacing: sim.endFacing,
        isSelected: s.id === selectedShipId,
      });
    }
    return out;
  }, [view, phaseKind, shipOrders, coordActions, selectedShipId]);

  // Committed torpedo previews during Planning (supports dual-side Port + Starboard orders)
  const committedTorpedoPreviews = useMemo((): CommittedTorpedoPreview[] => {
    if (!view || phaseKind !== "planning") return [];
    const out: CommittedTorpedoPreview[] = [];
    for (const s of view.friendly_ships) {
      if (!s.alive || s.disengaged) continue;
      const ord = shipOrders[s.id];
      const torpDef = findShipTorpedoDef(s, catalog);
      if (!torpDef || !ord) continue;
      const mounts = getShipTorpedoMounts(s);
      const list: TorpedoLaunchOrder[] =
        ord.launch_torpedoes && ord.launch_torpedoes.length > 0
          ? ord.launch_torpedoes
          : ord.launch_torpedo
            ? [
                {
                  dir: (ord.launch_torpedo[0] * 2) % 12,
                  mode: ord.launch_torpedo[1],
                  speed_setting: "Standard",
                  salvo_mode: "FullBroadside",
                  pulse: ord.launch_torpedo[2],
                },
              ]
            : [];
      for (const tord of list) {
        const pose = getPredictedLaunchPose(s, ord, tord.pulse, view.map_width, view.map_height);
        const preview = computeTorpedoPreview(
          pose.pos,
          pose.facing,
          tord.dir,
          tord.mode,
          torpDef,
          s.design.hull.torpedo_tubes,
          view.map_width,
          view.map_height,
          tord.pulse,
          {
            speedSetting: tord.speed_setting ?? "Standard",
            salvoMode: tord.salvo_mode ?? "FullBroadside",
            mountId: tord.mount_id ?? null,
            mounts,
            terrainCells: view.terrain_cells,
          },
        );
        out.push({ shipId: s.id, preview });
      }
    }
    return out;
  }, [view, phaseKind, shipOrders, catalog]);

  // Planned target lookup so clicking a friendly ship draws its current or queued target sightline
  const plannedTargetsByShip = useMemo((): Record<number, { primary: number | null }> => {
    const map: Record<number, { primary: number | null }> = {};
    if (!view) return map;
    const dcSet = new Set<number>();
    for (const a of coordActions) {
      if ("EmergencyDcPush" in a) dcSet.add(a.EmergencyDcPush.ship_id);
    }
    for (const s of view.friendly_ships) {
      if (dcSet.has(s.id) || s.dc_boost_this_turn) {
        map[s.id] = { primary: null };
        continue;
      }
      const ord = shipOrders[s.id];
      const isCeaseFire =
        ord?.cease_fire !== undefined ? Boolean(ord.cease_fire) : Boolean(s.cease_fire_active);
      map[s.id] = {
        primary: isCeaseFire
          ? null
          : ord?.primary_target !== undefined && ord.primary_target !== null
            ? ord.primary_target
            : ord?.clear_primary_target
              ? null
              : s.primary_target,
      };
    }
    return map;
  }, [view, shipOrders, coordActions]);

  const plannedSecondaryTargetsByShip = useMemo((): Record<
    number,
    { stance: SecondaryStance; priorityTarget: number | null }
  > => {
    const map: Record<number, { stance: SecondaryStance; priorityTarget: number | null }> = {};
    if (!view) return map;
    for (const s of view.friendly_ships) {
      if (s.design.hull.secondary_barrels <= 0) {
        map[s.id] = { stance: "HoldFire", priorityTarget: null };
        continue;
      }
      const ord = shipOrders[s.id];
      const isCeaseFire =
        ord?.cease_fire !== undefined ? Boolean(ord.cease_fire) : Boolean(s.cease_fire_active);
      const stance: SecondaryStance = isCeaseFire
        ? "HoldFire"
        : (ord?.secondary_stance ?? s.secondary_stance ?? "Auto");
      const priorityTarget =
        ord?.secondary_priority_target !== undefined && ord.secondary_priority_target !== null
          ? ord.secondary_priority_target
          : ord?.clear_secondary_priority_target
            ? null
            : (s.secondary_priority_target ?? null);
      map[s.id] = { stance, priorityTarget };
    }
    return map;
  }, [view, shipOrders]);

  // Live torpedo aiming origin (Planning or Interrupt) with enemy & friendly predicted tracks
  const torpedoAimOrigin = useMemo((): TorpedoAimOrigin | null => {
    if (!view) return null;
    const plannedMap = new Map<number, Hex[]>();
    for (const cm of committedMovePaths) {
      plannedMap.set(cm.shipId, cm.path);
    }
    if (phaseKind === "planning" && planningAimMode === "torpedo" && selectedShip) {
      const torpDef = findShipTorpedoDef(selectedShip, catalog);
      if (!torpDef) return null;
      const pose = getPredictedLaunchPose(
        selectedShip,
        shipOrders[selectedShip.id],
        torpDraftPulse,
        view.map_width,
        view.map_height,
      );
      const { enemyTracks, friendlyTracks } = computePredictedTracks(
        view.friendly_ships,
        view.spotted_enemies,
        selectedShip.id,
        view.map_width,
        view.map_height,
        plannedMap,
      );
      const mounts = getShipTorpedoMounts(selectedShip);
      let activeMountId: number | null = null;
      if (torpDraftSalvoMode === "SingleMount") {
        const queuedMountIds = new Set(
          (shipOrders[selectedShip.id]?.launch_torpedoes ?? [])
            .filter((o) => (o.salvo_mode ?? "FullBroadside") === "SingleMount" && o.mount_id != null)
            .map((o) => o.mount_id as number),
        );
        const explicit =
          selectedTorpMountId !== null
            ? mounts.find((m) => m.id === selectedTorpMountId && m.loaded)
            : undefined;
        activeMountId =
          explicit?.id ??
          mounts.find((m) => m.loaded && !queuedMountIds.has(m.id))?.id ??
          mounts.find((m) => m.loaded)?.id ??
          null;
      }
      return {
        pos: pose.pos,
        facing: pose.facing,
        torpedoDef: torpDef,
        tubes: selectedShip.design.hull.torpedo_tubes,
        mode: torpDraftMode,
        speedSetting: torpDraftSpeed,
        salvoMode: torpDraftSalvoMode,
        mountId: activeMountId,
        mounts,
        enemyTracks,
        friendlyTracks,
        pulse: torpDraftPulse,
      };
    }
    if (phaseKind === "interrupt" && interruptSubMode === "torpedo" && interruptMenuShipId !== null) {
      const ship = view.friendly_ships.find((s) => s.id === interruptMenuShipId && s.alive && !s.disengaged);
      if (!ship) return null;
      const torpDef = findShipTorpedoDef(ship, catalog);
      if (!torpDef) return null;
      const { enemyTracks, friendlyTracks } = computePredictedTracks(
        view.friendly_ships,
        view.spotted_enemies,
        ship.id,
        view.map_width,
        view.map_height,
      );
      return {
        pos: ship.pos,
        facing: ship.facing,
        torpedoDef: torpDef,
        tubes: ship.design.hull.torpedo_tubes,
        mode: interruptTorpMode,
        speedSetting: interruptTorpSpeed,
        salvoMode: "SingleMount",
        mounts: getShipTorpedoMounts(ship),
        enemyTracks,
        friendlyTracks,
      };
    }
    return null;
  }, [
    view,
    phaseKind,
    planningAimMode,
    selectedShip,
    shipOrders,
    committedMovePaths,
    torpDraftPulse,
    torpDraftMode,
    torpDraftSpeed,
    torpDraftSalvoMode,
    selectedTorpMountId,
    interruptSubMode,
    interruptMenuShipId,
    interruptTorpMode,
    interruptTorpSpeed,
    catalog,
  ]);

  // Emergency previews for all queued orders + currently hovered action
  const emergencyPreviews = useMemo((): EmergencyMapPreview[] => {
    if (!view || phaseKind !== "interrupt") return [];
    const list: EmergencyMapPreview[] = [];
    for (const [sidStr, action] of Object.entries(emergencyOrders)) {
      const ship = view.friendly_ships.find((s) => s.id === Number(sidStr) && s.alive && !s.disengaged);
      if (!ship) continue;
      const p = computeEmergencyPreview(
        ship,
        action,
        pulseNum,
        catalog,
        view.spotted_enemies,
        view.map_width,
        view.map_height,
        false,
      );
      if (p) list.push(p);
    }
    if (hoveredEmergencyAction) {
      const ship = view.friendly_ships.find(
        (s) => s.id === hoveredEmergencyAction.shipId && s.alive && !s.disengaged,
      );
      if (ship) {
        const p = computeEmergencyPreview(
          ship,
          hoveredEmergencyAction.action,
          pulseNum,
          catalog,
          view.spotted_enemies,
          view.map_width,
          view.map_height,
          true,
        );
        if (p) list.push(p);
      }
    }
    return list;
  }, [view, phaseKind, emergencyOrders, hoveredEmergencyAction, pulseNum, catalog]);

  const { lockedDcShips, lockedConcShips, lockedWallShips } = useMemo(() => {
    const dc = new Set<number>();
    const conc = new Set<number>();
    const wall = new Set<number>();
    for (const a of coordActions) {
      if ("EmergencyDcPush" in a) {
        dc.add(a.EmergencyDcPush.ship_id);
      } else if ("ConcentratedFire" in a) {
        for (const id of a.ConcentratedFire.ship_ids) conc.add(id);
      } else if ("TorpedoWall" in a) {
        for (const id of a.TorpedoWall.ship_ids) wall.add(id);
      }
    }
    return { lockedDcShips: dc, lockedConcShips: conc, lockedWallShips: wall };
  }, [coordActions]);

  const shipLockBadges = useMemo(() => {
    const map: Record<number, string[]> = {};
    const push = (id: number, label: string) => {
      if (!map[id]) map[id] = [];
      if (!map[id].includes(label)) map[id].push(label);
    };
    if (phaseKind === "planning") {
      lockedDcShips.forEach((id) => push(id, dict.coordBadgeDc));
      lockedConcShips.forEach((id) => push(id, dict.coordBadgeConc));
      lockedWallShips.forEach((id) => push(id, dict.coordBadgeWall));
    }
    for (const s of view?.friendly_ships ?? []) {
      if (!s.alive || s.disengaged) continue;
      if (s.dc_boost_this_turn) push(s.id, dict.coordBadgeDc);
      if (s.concentrated_fire_this_turn) push(s.id, dict.coordBadgeConc);
    }
    return map;
  }, [phaseKind, lockedDcShips, lockedConcShips, lockedWallShips, view, dict.coordBadgeDc, dict.coordBadgeConc, dict.coordBadgeWall]);

  const coordDraftCandidates = useMemo(() => {
    if (!view || !coordDraft) return [];
    const alive = view.friendly_ships.filter((s) => s.alive && !s.disengaged && s.fire_stacks < 4);
    if (coordDraft.kind === "conc_fire") {
      return alive.filter((s) => {
        if (s.is_merchant || lockedDcShips.has(s.id) || lockedConcShips.has(s.id)) return false;
        const turrets = getShipMainTurrets(s);
        return turrets.length === 0 || turrets.some((t) => (t.status ?? "Operational") === "Operational");
      });
    }
    return alive.filter((s) => {
      if (
        s.is_merchant ||
        lockedDcShips.has(s.id) ||
        lockedWallShips.has(s.id) ||
        (s.collision_stun_pulses ?? 0) > 0
      ) {
        return false;
      }
      if (s.torpedo_salvos_left <= 0 || !s.design.hull.torpedo_id) return false;
      const mounts = getShipTorpedoMounts(s);
      return mounts.length === 0 || mounts.some((m) => m.loaded);
    });
  }, [view, coordDraft, lockedDcShips, lockedConcShips, lockedWallShips]);

  const coordDraftWallPreviews = useMemo(() => {
    if (!view || !coordDraft || coordDraft.kind !== "torp_wall") return [];
    const ships = coordDraft.shipIds
      .map((id) => view.friendly_ships.find((s) => s.id === id))
      .filter((s): s is NonNullable<typeof s> => Boolean(s && s.alive && !s.disengaged));
    if (ships.length === 0) return [];
    const targetShip = coordDraft.targetEnemyId
      ? view.spotted_enemies.find((e) => e.id === coordDraft.targetEnemyId) ?? null
      : null;
    if (!targetShip && !coordDraft.targetHex) return [];
    return computeCoordTorpedoWallPreview({
      ships,
      shipOrders,
      catalog,
      launchPulse: coordDraft.pulse,
      speedSetting: coordDraft.speedSetting,
      targetShip,
      targetHex: targetShip ? null : coordDraft.targetHex,
      mapWidth: view.map_width,
      mapHeight: view.map_height,
    });
  }, [view, coordDraft, shipOrders, catalog]);

  const coordDraftOverlay = useMemo((): CoordDraftOverlay | null => {
    if (!view || phaseKind !== "planning" || !coordDraft) return null;
    const selectedShips = coordDraft.shipIds
      .map((id) => view.friendly_ships.find((s) => s.id === id))
      .filter((s): s is NonNullable<typeof s> => Boolean(s && s.alive && !s.disengaged));
    const reachableSet = getChainReachableShipIds(
      selectedShips,
      coordDraftCandidates,
      COORD_CHAIN_MAX_DIST,
    );
    return {
      kind: coordDraft.kind,
      selectedShipIds: coordDraft.shipIds,
      reachableShipIds: Array.from(reachableSet),
      targetEnemyId: coordDraft.targetEnemyId,
      targetHex: coordDraft.targetHex,
      wallPreviews: coordDraftWallPreviews,
    };
  }, [view, phaseKind, coordDraft, coordDraftCandidates, coordDraftWallPreviews]);

  const committedCoordOverlays = useMemo((): CommittedCoordOverlay[] => {
    if (!view || phaseKind !== "planning" || coordActions.length === 0) return [];
    const list: CommittedCoordOverlay[] = [];
    for (const a of coordActions) {
      if ("EmergencyDcPush" in a) {
        list.push({
          kind: "dc_push",
          shipIds: [a.EmergencyDcPush.ship_id],
          targetEnemyId: null,
          targetHex: null,
        });
      } else if ("ConcentratedFire" in a) {
        list.push({
          kind: "conc_fire",
          shipIds: a.ConcentratedFire.ship_ids,
          targetEnemyId: a.ConcentratedFire.target_ship_id,
          targetHex: null,
        });
      } else if ("TorpedoWall" in a) {
        const ships = a.TorpedoWall.ship_ids
          .map((id) => view.friendly_ships.find((s) => s.id === id))
          .filter((s): s is NonNullable<typeof s> => Boolean(s && s.alive && !s.disengaged));
        const targetShip = a.TorpedoWall.target_ship_id != null
          ? view.spotted_enemies.find((e) => e.id === a.TorpedoWall.target_ship_id) ?? null
          : null;
        const targetHex = targetShip ? null : (a.TorpedoWall.target_hex ?? null);
        const wallPreviews =
          ships.length > 0 && (targetShip || targetHex)
            ? computeCoordTorpedoWallPreview({
                ships,
                shipOrders,
                catalog,
                launchPulse: a.TorpedoWall.pulse,
                speedSetting: a.TorpedoWall.speed_setting ?? "Standard",
                targetShip,
                targetHex,
                mapWidth: view.map_width,
                mapHeight: view.map_height,
              })
            : [];
        list.push({
          kind: "torp_wall",
          shipIds: a.TorpedoWall.ship_ids,
          targetEnemyId: a.TorpedoWall.target_ship_id ?? null,
          targetHex: a.TorpedoWall.target_hex ?? null,
          wallPreviews,
        });
      }
    }
    return list;
  }, [view, phaseKind, coordActions, shipOrders, catalog]);

  const getQueuedAirMissions = (ord: ShipOrder | undefined): AirMission[] => {
    if (!ord) return [];
    if (ord.launch_air_missions && ord.launch_air_missions.length > 0) {
      return ord.launch_air_missions;
    }
    return ord.launch_air ? [ord.launch_air] : [];
  };

  const resolveCvBeneficiaryId = (cvShipId: number): number => {
    const aliveFriendly = (view?.friendly_ships ?? []).filter(
      (s) => s.alive && !s.disengaged && !s.is_merchant,
    );
    const chosen = cvSpotBeneficiaryByShip[cvShipId];
    if (chosen != null && aliveFriendly.some((s) => s.id === chosen)) {
      return chosen;
    }
    const flagship = aliveFriendly.find((s) => s.is_flagship);
    if (flagship) return flagship.id;
    return cvShipId;
  };

  const airAimDraft = useMemo((): AirAimDraft | null => {
    if (phaseKind !== "planning" || submittedWait || !selectedShip || !airAimKind) {
      return null;
    }
    if (airAimKind === "fp_recon" || airAimKind === "cv_recon") {
      return {
        shipId: selectedShip.id,
        origin: selectedShip.pos,
        mode: "hex",
        missionLabel: dict.airMissionRecon,
        tag: dict.airTagRecon,
        radius: 5,
        isStrike: false,
        isSpotting: false,
      };
    }
    if (airAimKind === "fp_spot") {
      return {
        shipId: selectedShip.id,
        origin: selectedShip.pos,
        mode: "enemy",
        missionLabel: dict.airMissionSpotting,
        tag: dict.airTagSpot,
        radius: 3,
        isStrike: false,
        isSpotting: true,
        spotForShipId: selectedShip.id,
      };
    }
    if (airAimKind === "cv_spot") {
      return {
        shipId: selectedShip.id,
        origin: selectedShip.pos,
        mode: "enemy",
        missionLabel: dict.airMissionSpotting,
        tag: dict.airTagSpot,
        radius: 3,
        isStrike: false,
        isSpotting: true,
        spotForShipId: resolveCvBeneficiaryId(selectedShip.id),
      };
    }
    if (airAimKind === "cv_cap") {
      return {
        shipId: selectedShip.id,
        origin: selectedShip.pos,
        mode: "hex",
        missionLabel: dict.airMissionCap,
        tag: dict.airTagCap,
        radius: 5,
        isStrike: false,
        isSpotting: false,
        allowFriendlyEscort: true,
      };
    }
    return {
      shipId: selectedShip.id,
      origin: selectedShip.pos,
      mode: "enemy",
      missionLabel: dict.airMissionStrike,
      tag: dict.airTagStrike,
      radius: 2,
      isStrike: true,
      isSpotting: false,
    };
  }, [phaseKind, submittedWait, selectedShip, airAimKind, cvSpotBeneficiaryByShip, view, dict]);

  const committedAirPreviews = useMemo((): AirCommittedPreview[] => {
    if (!view || phaseKind !== "planning") return [];
    const enemyPositions = view.spotted_enemies.map((e) => e.pos);
    const out: AirCommittedPreview[] = [];
    for (const ship of view.friendly_ships) {
      if (!ship.alive || ship.disengaged) continue;
      const missions = getQueuedAirMissions(shipOrders[ship.id]);
      for (const m of missions) {
        if (m === "ReturnToCarrier") continue;
        if ("SectorRecon" in m) {
          const pv = computeAirPreviewPath(
            ship.pos,
            m.SectorRecon.center,
            enemyPositions,
            view.map_width,
            view.map_height,
            "avoid",
          );
          out.push({
            shipId: ship.id,
            origin: ship.pos,
            dest: m.SectorRecon.center,
            path: pv.path,
            tag: dict.airTagRecon,
            radius: 5,
            isStrike: false,
          });
        } else if ("FighterIntercept" in m) {
          const escId = m.FighterIntercept.escort_ship_id ?? null;
          const escShip =
            escId != null
              ? view.friendly_ships.find((s) => s.id === escId && s.alive && !s.disengaged)
              : undefined;
          const capDest = escShip?.pos ?? m.FighterIntercept.center;
          const pv = computeAirPreviewPath(
            ship.pos,
            capDest,
            enemyPositions,
            view.map_width,
            view.map_height,
            "avoid",
          );
          out.push({
            shipId: ship.id,
            origin: ship.pos,
            dest: capDest,
            path: pv.path,
            tag: dict.airTagCap,
            radius: 5,
            isStrike: false,
            isCap: true,
            escortShipId: escId,
          });
        } else if ("ArtillerySpotting" in m) {
          const enemy = view.spotted_enemies.find((e) => e.id === m.ArtillerySpotting.target_ship_id);
          if (!enemy) continue;
          const pv = computeAirPreviewPath(
            ship.pos,
            enemy.pos,
            enemyPositions,
            view.map_width,
            view.map_height,
            "spot3",
          );
          out.push({
            shipId: ship.id,
            origin: ship.pos,
            dest: enemy.pos,
            path: pv.path,
            tag: dict.airTagSpot,
            radius: 3,
            isStrike: false,
            targetEnemyId: enemy.id,
            spotForShipId: m.ArtillerySpotting.spot_for_ship_id ?? ship.id,
          });
        } else if ("TorpedoHarassment" in m) {
          const enemy = view.spotted_enemies.find((e) => e.id === m.TorpedoHarassment.target_ship_id);
          if (!enemy) continue;
          const pv = computeAirPreviewPath(
            ship.pos,
            enemy.pos,
            enemyPositions,
            view.map_width,
            view.map_height,
            "strike",
          );
          out.push({
            shipId: ship.id,
            origin: ship.pos,
            dest: enemy.pos,
            path: pv.path,
            tag: dict.airTagStrike,
            radius: 2,
            isStrike: true,
            targetEnemyId: enemy.id,
          });
        }
      }
    }
    return out;
  }, [view, phaseKind, shipOrders, dict]);

  const queueAirMission = (mission: AirMission) => {
    if (!selectedShip || phaseKind !== "planning" || submittedWait) return;
    const isCv = selectedShip.design.hull.ship_class === "CV";
    const existing = getQueuedAirMissions(shipOrders[selectedShip.id]);
    let next: AirMission[];
    if (isCv) {
      next = [mission];
    } else {
      const cap = Math.min(getShipCatapults(selectedShip), selectedShip.floatplanes_left);
      if (existing.length >= cap) {
        setAirAimKind(null);
        return;
      }
      next = [...existing, mission];
    }
    patchOrder(selectedShip.id, { launch_air_missions: next, launch_air: null });
    setAirAimKind(null);
  };

  const handleSelectAirHex = (hex: Hex, escortShipId?: number | null) => {
    if (!airAimKind) return;
    if (airAimKind === "fp_recon" || airAimKind === "cv_recon") {
      queueAirMission({ SectorRecon: { center: hex } });
    } else if (airAimKind === "cv_cap") {
      queueAirMission({
        FighterIntercept: {
          center: hex,
          escort_ship_id: escortShipId ?? null,
        },
      });
    }
  };

  const handleSelectAirEnemy = (enemyId: number) => {
    if (!selectedShip || !airAimKind) return;
    if (airAimKind === "fp_spot") {
      queueAirMission({
        ArtillerySpotting: {
          target_ship_id: enemyId,
          spot_for_ship_id: selectedShip.id,
        },
      });
    } else if (airAimKind === "cv_spot") {
      queueAirMission({
        ArtillerySpotting: {
          target_ship_id: enemyId,
          spot_for_ship_id: resolveCvBeneficiaryId(selectedShip.id),
        },
      });
    } else if (airAimKind === "cv_strike") {
      queueAirMission({ TorpedoHarassment: { target_ship_id: enemyId } });
    }
  };

  const canvasInteractionMode: CanvasInteractionMode = (() => {
    if (phaseKind === "planning" && !submittedWait && coordDraft) {
      return coordDraft.kind === "conc_fire" ? "coord_conc_fire" : "coord_torp_wall";
    }
    if (phaseKind === "planning" && !submittedWait && starShellAimShipId !== null) {
      return "star_shell";
    }
    if (phaseKind === "planning" && !submittedWait && searchlightAim && !searchlightAim.isEmergency) {
      return "searchlight";
    }
    if (phaseKind === "planning" && !submittedWait && airAimDraft) {
      return airAimDraft.mode === "hex" ? "air_hex" : "air_enemy";
    }
    if (phaseKind === "planning" && !submittedWait && selectedShip) {
      if (planningAimMode === "torpedo") return "torpedo";
      if (planningAimMode === "secondary_target") return "secondary_target";
      return "move";
    }
    if (phaseKind === "interrupt" && !syncMask && view?.interrupt_pending_for_me) {
      if (interruptSubMode === "searchlight" && searchlightAim?.isEmergency) return "interrupt_searchlight";
      if (interruptSubMode === "torpedo") return "interrupt_torpedo";
      if (interruptSubMode === "shift_fire") return "interrupt_shift_fire";
      return "interrupt";
    }
    return "view";
  })();

  const renderCursorTooltip = (ctx: CursorTooltipContext) => {
    if (ctx.kind === "star_shell_aim") {
      return (
        <div>
          <div style={{ fontWeight: 800, color: ctx.inRange ? "#FFE27A" : "#FF7C70" }}>
            {ctx.inRange
              ? interpolate(dict.illumAimTooltipStarShell, {
                  q: ctx.targetHex.q,
                  r: ctx.targetHex.r,
                  dist: ctx.dist,
                  range: ctx.range,
                  radius: ctx.radius,
                })
              : interpolate(dict.illumAimOutOfRange, {
                  dist: ctx.dist,
                  range: ctx.range,
                })}
          </div>
        </div>
      );
    }
    if (ctx.kind === "searchlight_aim") {
      const bearing = dict.bearings12[String(ctx.dir12)] ?? String(ctx.dir12);
      return (
        <div style={{ fontWeight: 800, color: "#FFF0A8" }}>
          {interpolate(dict.illumAimTooltipSearchlight, {
            bearing,
            range: ctx.range,
          })}
        </div>
      );
    }
    if (ctx.kind === "illumination_zone") {
      return (
        <div>
          <div style={{ fontWeight: 800, color: "#FFE27A", marginBottom: 2 }}>
            ☀ {dict.illumZoneTooltipTitle}
          </div>
          <div style={{ fontSize: 10.5, color: "#E2E8F0" }}>
            {interpolate(dict.illumZoneTooltipBody, {
              radius: ctx.zone.radius,
              turns: ctx.zone.turns_left,
            })}
          </div>
        </div>
      );
    }
    if (ctx.kind === "searchlight_beam") {
      const bearing = dict.bearings12[String(ctx.beam.dir)] ?? String(ctx.beam.dir);
      return (
        <div>
          <div style={{ fontWeight: 800, color: "#FFF0A8", marginBottom: 2 }}>
            ✦ {dict.illumBeamTooltipTitle}
          </div>
          <div style={{ fontSize: 10.5, color: "#E2E8F0" }}>
            {interpolate(dict.illumBeamTooltipBody, {
              bearing,
              range: ctx.beam.range_hex,
            })}
          </div>
        </div>
      );
    }
    if (ctx.kind === "flight") {
      const typeKey: "floatplane" | "cv_recon" | "cv_fighter" | "cv_torpedo" = ctx.isFloatplane
        ? "floatplane"
        : ctx.aircraftKind === "Fighter"
          ? "cv_fighter"
          : ctx.aircraftKind === "Torpedo"
            ? "cv_torpedo"
            : "cv_recon";
      return (
        <div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 3 }}>
            <span style={{ fontWeight: 800, color: ctx.isEnemy ? "#FCA5A5" : "#7DD3FC", display: "inline-flex", alignItems: "center", gap: 4 }}>
              <PixelIcon name="plane" size={11} /> {dict.aircraftTypeNames[typeKey]} #{ctx.flightId}
            </span>
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                padding: "0 4px",
                border: `1px solid ${ctx.isEnemy ? "rgba(248,113,113,0.6)" : "rgba(56,189,248,0.6)"}`,
                color: ctx.isEnemy ? "#FECACA" : "#BAE6FD",
              }}
            >
              {ctx.isEnemy ? dict.aircraftTooltipMeta.enemySide : dict.aircraftTooltipMeta.friendlySide}
            </span>
          </div>
          <div style={{ fontSize: 10.5, fontFamily: "var(--font-mono)", color: "#E2E8F0", marginBottom: 3 }}>
            {ctx.missionTag ? `${dict.aircraftTooltipMeta.missionLabel}: ${ctx.missionTag} · ` : ""}
            {dict.aircraftTooltipMeta.strengthLabel}: {ctx.strength}/{ctx.maxStrength}
            {ctx.enduranceTurns !== undefined ? ` · ${dict.aircraftTooltipMeta.enduranceLabel}: ${ctx.enduranceTurns}T` : ""}
            {ctx.reconRadius !== undefined && ctx.reconRadius > 0 ? ` · ${dict.aircraftTooltipMeta.radiusLabel}: ${ctx.reconRadius}${dict.hexUnit}` : ""}
          </div>
          <div style={{ fontSize: 10.5, color: "#CBD5E1" }}>
            {dict.aircraftTypeEffects[typeKey]}
          </div>
        </div>
      );
    }
    if (ctx.kind === "terrain") {
      const terrainColor =
        ctx.terrain === "HighIsland"
          ? "#FDE68A"
          : ctx.terrain === "LowIsland"
            ? "#D9F99D"
            : ctx.terrain === "Shoal"
              ? "#67E8F9"
              : "#93C5FD";
      return (
        <div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, marginBottom: 2 }}>
            <span style={{ fontWeight: 800, color: terrainColor }}>
              {dict.terrain[ctx.terrain] ?? ctx.terrain}
            </span>
            <span style={{ fontSize: 10, fontFamily: "var(--font-mono)", color: "#94A3B8" }}>
              ({ctx.hex.q}, {ctx.hex.r})
            </span>
          </div>
          <div style={{ fontSize: 10.5, color: "#E2E8F0" }}>
            {dict.terrainEffects[ctx.terrain]}
          </div>
          {ctx.inSquall && (
            <div style={{ marginTop: 3, fontSize: 10, color: "#7DD3FC" }}>
              ⛆ {dict.terrainOverlayEffects.squall}
            </div>
          )}
          {ctx.smokeDensity && (
            <div style={{ marginTop: 2, fontSize: 10, color: "#CBD5E1" }}>
              ≡ {ctx.smokeDensity === "Dense" ? dict.terrainOverlayEffects.smokeHeavy : dict.terrainOverlayEffects.smokeLight}
            </div>
          )}
        </div>
      );
    }
    if (ctx.kind === "air") {
      const warnText = ctx.entersInnerAa
        ? dict.airAaWarnInner
        : ctx.entersOuterAa
          ? dict.airAaWarnOuter
          : dict.airAvoidSafe;
      const warnColor = ctx.entersInnerAa ? "#FF7C70" : ctx.entersOuterAa ? "#F4C259" : "#8EFCE6";
      return (
        <div>
          <div style={{ fontWeight: 700, color: "#68D8F8" }}>
            {ctx.missionLabel} · ({ctx.targetHex.q}, {ctx.targetHex.r})
          </div>
          {!ctx.validEnemy && (
            <div style={{ fontSize: 10, color: "#FFAD66", fontWeight: 600 }}>
              {dict.airAimPromptEnemy}
            </div>
          )}
          <div style={{ fontSize: 10, color: warnColor, fontWeight: 600 }}>{warnText}</div>
        </div>
      );
    }
    if (ctx.kind === "move") {
      const { option } = ctx;
      return (
        <div>
          <div>
            {dict.telegraph[option.telegraph]} · {dict.turnCmd[option.turn]}
          </div>
          <div style={{ fontSize: 10, color: "#B7CBD8", fontWeight: 500 }}>
            {dict.speedLabel}: {option.effectiveSpeed} {dict.hexUnit}
            {option.turn !== "None" && option.lagPulses > 0
              ? ` · ${dict.rudderLagHint}: ${option.lagPulses}`
              : ""}
          </div>
        </div>
      );
    }
    const { preview } = ctx;
    const bearing = dict.bearings12[String(preview.dir)] ?? String(preview.dir);
    return (
      <div style={{ color: preview.valid ? "#8EFCE6" : "#FF9999" }}>
        {preview.valid ? (
          <>
            <div style={{ fontWeight: 700 }}>
              {dict.launchTorpLabel} · {bearing} · {preview.tubeCount}× ({preview.mountCount})
            </div>
            <div style={{ fontSize: 10, color: "#CBD7DF", fontWeight: 500 }}>
              {dict.torpMode[preview.mode]} · {dict.torpSpeed[preview.speedSetting]} ({preview.speedHex}/{preview.rangeHex} {dict.hexUnit})
              {preview.pulse ? ` · P${preview.pulse}` : ""}
            </div>
            <div style={{ fontSize: 9.5, color: "#9FB3C2", fontWeight: 500 }}>
              {dict.torpUnarmedLabel}
            </div>
            {preview.friendlyHazards.length > 0 && (
              <div style={{ color: "#FF6B5A", fontWeight: 800, fontSize: 10, marginTop: 2 }}>
                {dict.torpFriendlyWarn}: {preview.friendlyHazards.map((h) => h.label).join(", ")}
              </div>
            )}
          </>
        ) : (
          dict.torpBlockedArc
        )}
      </div>
    );
  };

  // Build ship-anchored emergency popover during Interrupt
  const anchoredShipPopover = (() => {
    if (
      phaseKind !== "interrupt" ||
      syncMask ||
      !view?.interrupt_pending_for_me ||
      interruptMenuShipId === null
    ) {
      return null;
    }
    const ship = view.friendly_ships.find((s) => s.id === interruptMenuShipId && s.alive && !s.disengaged);
    if (!ship) return null;

    const existingAction = emergencyOrders[ship.id];
    const existingCost = existingAction ? emergencyActionCpCost(existingAction) : 0;
    const plannedOtherCp = Math.max(0, emergencyCpSpend - existingCost);
    const opts = computeEmergencyOptions(ship, view.cp, plannedOtherCp, catalog, view.weather, view.time_of_day);
    const dcBlocked = Boolean(ship.dc_boost_this_turn);
    const concBlocked = Boolean(ship.concentrated_fire_this_turn);
    const alreadyUsedOrBlocked =
      ship.is_merchant ||
      (ship.collision_stun_pulses ?? 0) > 0 ||
      (pulseNum > 0 && ship.emergency_used_pulse === pulseNum);
    const gunCal = catalog.guns.find((g) => g.id === ship.design.main_gun_id)?.caliber_mm ?? 0;
    const hasRemainingGunPulse =
      pulseNum < 6 &&
      !(gunCal >= 283 && pulseNum >= 3) &&
      !(gunCal >= 180 && gunCal < 283 && pulseNum >= 5);
    const shiftFireTimingOk = !view.interrupt_post_gunnery || hasRemainingGunPulse;
    const canPort = !alreadyUsedOrBlocked && !dcBlocked && !concBlocked && opts.canPort.enabled;
    const canStarboard = !alreadyUsedOrBlocked && !dcBlocked && !concBlocked && opts.canStarboard.enabled;
    const canAccel = !alreadyUsedOrBlocked && !dcBlocked && !concBlocked && opts.canAccel.enabled;
    const canDecel = !alreadyUsedOrBlocked && !dcBlocked && !concBlocked && opts.canDecel.enabled;
    const canShiftFire =
      !alreadyUsedOrBlocked && !dcBlocked && !concBlocked && shiftFireTimingOk && opts.canShiftFire.enabled;
    const canTorpedo = !alreadyUsedOrBlocked && !dcBlocked && opts.canTorpedo.enabled;
    const canExtinguishLight = !alreadyUsedOrBlocked && !dcBlocked && opts.canExtinguishSearchlight.enabled;
    const canSweepLight = !alreadyUsedOrBlocked && !dcBlocked && opts.canSweepSearchlight.enabled;
    const upTele = getNextTelegraphUp(ship.telegraph);
    const downTele = getNextTelegraphDown(ship.telegraph);

    const applyAction = (action: EmergencyAction) => {
      setEmergencyOrders((prev) => ({ ...prev, [ship.id]: action }));
      setHoveredEmergencyAction(null);
      setInterruptSubMode("menu");
      setInterruptMenuShipId(null);
    };

    const hoverProps = (action: EmergencyAction | null, enabled: boolean) => ({
      onMouseEnter: () => {
        if (action && enabled) setHoveredEmergencyAction({ shipId: ship.id, action });
      },
      onMouseLeave: () => setHoveredEmergencyAction(null),
    });

    return {
      shipId: ship.id,
      content: (
        <div>
          <div className="ship-popover-header">
            <div className="row" style={{ gap: 4 }}>
              <span className="drag-grip" aria-hidden="true">⋮⋮</span>
              <strong>{ship.design.name}</strong>
            </div>
            <button
              className="btn btn-sm"
              style={{ padding: "1px 6px", fontSize: 11 }}
              onClick={() => {
                setInterruptMenuShipId(null);
                setInterruptSubMode("menu");
                setHoveredEmergencyAction(null);
              }}
            >
              ×
            </button>
          </div>

          {dcBlocked && (
            <div
              style={{
                fontSize: 10.5,
                color: "var(--eu-alert-ink)",
                background: "var(--eu-alert-soft)",
                borderLeft: "2px solid var(--eu-alert)",
                padding: "4px 6px",
                margin: "4px 0",
              }}
            >
              {dict.coordEmergBlockedDc}
            </div>
          )}
          {!dcBlocked && concBlocked && (
            <div
              style={{
                fontSize: 10.5,
                color: "var(--eu-warn-ink)",
                background: "var(--eu-accent-soft)",
                borderLeft: "2px solid var(--eu-accent)",
                padding: "4px 6px",
                margin: "4px 0",
              }}
            >
              {dict.coordEmergBlockedConc}
            </div>
          )}

          {interruptSubMode === "menu" && (
            <div className="ship-popover-list">
              <button
                className="popover-action-btn"
                disabled={!canPort}
                onClick={() => applyAction({ Turn: "Left" })}
                data-hint-title={dict.emergencyPort}
                data-hint-tag={`1 ${dict.cpShort}`}
                data-hint={dict.actionHints.emergencyPort}
                data-hint-pos="left"
                {...hoverProps({ Turn: "Left" }, canPort)}
              >
                <span>{dict.emergencyPort}</span>
                <span className="badge badge-brass">1 {dict.cpShort}</span>
              </button>
              <button
                className="popover-action-btn"
                disabled={!canStarboard}
                onClick={() => applyAction({ Turn: "Right" })}
                data-hint-title={dict.emergencyStarboard}
                data-hint-tag={`1 ${dict.cpShort}`}
                data-hint={dict.actionHints.emergencyStarboard}
                data-hint-pos="left"
                {...hoverProps({ Turn: "Right" }, canStarboard)}
              >
                <span>{dict.emergencyStarboard}</span>
                <span className="badge badge-brass">1 {dict.cpShort}</span>
              </button>
              <button
                className="popover-action-btn"
                disabled={!canAccel}
                onClick={() => upTele && applyAction({ ChangeTelegraph: upTele })}
                data-hint-title={dict.emergencyAccel}
                data-hint-tag={`1 ${dict.cpShort}`}
                data-hint={dict.actionHints.emergencyAccel}
                data-hint-pos="left"
                {...hoverProps(upTele ? { ChangeTelegraph: upTele } : null, canAccel)}
              >
                <span>
                  {dict.emergencyAccel}
                  {upTele ? ` (${dict.telegraph[upTele]})` : ""}
                </span>
                <span className="badge badge-brass">1 {dict.cpShort}</span>
              </button>
              <button
                className="popover-action-btn"
                disabled={!canDecel}
                onClick={() => downTele && applyAction({ ChangeTelegraph: downTele })}
                data-hint-title={dict.emergencyDecel}
                data-hint-tag={`1 ${dict.cpShort}`}
                data-hint={dict.actionHints.emergencyDecel}
                data-hint-pos="left"
                {...hoverProps(downTele ? { ChangeTelegraph: downTele } : null, canDecel)}
              >
                <span>
                  {dict.emergencyDecel}
                  {downTele ? ` (${dict.telegraph[downTele]})` : ""}
                </span>
                <span className="badge badge-brass">1 {dict.cpShort}</span>
              </button>
              <button
                className="popover-action-btn"
                disabled={!canShiftFire}
                onClick={() => setInterruptSubMode("shift_fire")}
                data-hint-title={dict.emergencyShiftFire}
                data-hint-tag={`1 ${dict.cpShort}`}
                data-hint={dict.actionHints.emergencyShiftFire}
                data-hint-pos="left"
              >
                <span>{dict.emergencyShiftFire}</span>
                <span className="badge badge-brass">1 {dict.cpShort}</span>
              </button>
              <button
                className="popover-action-btn"
                disabled={!canTorpedo}
                onClick={() => setInterruptSubMode("torpedo")}
                data-hint-title={dict.emergencyTorpedo}
                data-hint-tag={`2 ${dict.cpShort}`}
                data-hint={dict.actionHints.emergencyTorpedo}
                data-hint-pos="left"
              >
                <span>
                  {dict.emergencyTorpedo} ({ship.torpedo_salvos_left})
                </span>
                <span className="badge badge-crimson">2 {dict.cpShort}</span>
              </button>
              <button
                className="popover-action-btn"
                disabled={!canExtinguishLight}
                onClick={() => applyAction("ExtinguishSearchlight")}
                data-hint-title={dict.emergencyExtinguishLight}
                data-hint-tag={`0 ${dict.cpShort}`}
                data-hint={dict.actionHints.emergencyExtinguishLight}
                data-hint-pos="left"
              >
                <span>{dict.emergencyExtinguishLight}</span>
                <span className="badge badge-green">0 {dict.cpShort}</span>
              </button>
              <button
                className="popover-action-btn"
                disabled={!canSweepLight}
                onClick={() => {
                  setSearchlightAim({ shipId: ship.id, isEmergency: true });
                  setInterruptSubMode("searchlight");
                }}
                data-hint-title={dict.emergencySweepLight}
                data-hint-tag={`1 ${dict.cpShort}`}
                data-hint={dict.actionHints.emergencySweepLight}
                data-hint-pos="left"
              >
                <span>{dict.emergencySweepLight}</span>
                <span className="badge badge-brass">1 {dict.cpShort}</span>
              </button>
              {existingAction && (
                <button
                  className="popover-action-btn"
                  style={{ color: "var(--eu-alert-ink)" }}
                  data-hint-title={dict.emergencyClearShip}
                  data-hint={dict.actionHints.emergencyClearShip}
                  data-hint-pos="left"
                  onClick={() => {
                    setEmergencyOrders((prev) => {
                      const next = { ...prev };
                      delete next[ship.id];
                      return next;
                    });
                    setHoveredEmergencyAction(null);
                  }}
                >
                  <span>{dict.emergencyClearShip}</span>
                </button>
              )}
            </div>
          )}

          {interruptSubMode === "shift_fire" && (() => {
            const alreadyCeased = Boolean(ship.cease_fire_active) || ship.primary_target == null;
            return (
              <div className="ship-popover-list">
                <div style={{ fontSize: 11, color: "var(--eu-muted)", marginBottom: 4 }}>
                  {dict.emergencyPickTarget}
                </div>
                <button
                  className="popover-action-btn"
                  disabled={alreadyCeased}
                  onClick={() => applyAction({ ShiftFire: null })}
                  data-hint-title={dict.emergencyCeaseFire}
                  data-hint-tag={`1 ${dict.cpShort}`}
                  data-hint={dict.actionHints.emergencyCeaseFire}
                  data-hint-pos="left"
                  {...hoverProps({ ShiftFire: null }, !alreadyCeased)}
                >
                  <span>{dict.emergencyCeaseFire}</span>
                </button>
                {view.spotted_enemies.map((en) => {
                  const isCurrentTarget =
                    en.id === ship.primary_target && !ship.cease_fire_active;
                  return (
                    <button
                      key={en.id}
                      className="popover-action-btn"
                      disabled={isCurrentTarget}
                      onClick={() => applyAction({ ShiftFire: en.id })}
                      data-hint-title={`${dict.shipClasses[en.ship_class] ?? en.ship_class} #${en.id}`}
                      data-hint-tag={`1 ${dict.cpShort}`}
                      data-hint={dict.actionHints.emergencyShiftTarget}
                      data-hint-pos="left"
                      {...hoverProps({ ShiftFire: en.id }, !isCurrentTarget)}
                    >
                      <span>
                        {dict.shipClasses[en.ship_class] ?? en.ship_class} #{en.id}
                      </span>
                    </button>
                  );
                })}
                <button className="btn btn-sm" onClick={() => setInterruptSubMode("menu")}>
                  {dict.back}
                </button>
              </div>
            );
          })()}

          {interruptSubMode === "searchlight" && (
            <div className="ship-popover-list">
              <div style={{ fontSize: 11, color: "var(--eu-muted)", marginBottom: 4 }}>
                {dict.illumBeaconWarning}
              </div>
              <button
                className="btn btn-sm"
                onClick={() => {
                  setSearchlightAim(null);
                  setInterruptSubMode("menu");
                }}
              >
                {dict.back}
              </button>
            </div>
          )}

          {interruptSubMode === "torpedo" && (
            <div className="ship-popover-list">
              <div style={{ fontSize: 11, color: "var(--eu-muted)", marginBottom: 4 }}>
                {dict.torpAimingHint}
              </div>
              <div className="row" style={{ marginBottom: 6 }}>
                {(["Narrow", "Wide"] as const).map((m) => (
                  <button
                    key={m}
                    className={`btn btn-sm ${interruptTorpMode === m ? "btn-primary" : ""}`}
                    onClick={() => setInterruptTorpMode(m)}
                    data-hint-title={dict.torpMode[m]}
                    data-hint={dict.actionHints.torpSpreadModes[m]}
                    data-hint-pos="left"
                  >
                    {dict.torpMode[m]}
                  </button>
                ))}
              </div>
              <div className="row" style={{ marginBottom: 6 }}>
                {(["Standard", "HighSpeed"] as const).map((sp) => (
                  <button
                    key={sp}
                    className={`btn btn-sm ${interruptTorpSpeed === sp ? "btn-navy" : ""}`}
                    onClick={() => setInterruptTorpSpeed(sp)}
                    data-hint-title={dict.torpSpeed[sp]}
                    data-hint={dict.actionHints.torpSpeedSettings[sp]}
                    data-hint-pos="left"
                  >
                    {dict.torpSpeed[sp]}
                  </button>
                ))}
              </div>
              <button className="btn btn-sm" onClick={() => setInterruptSubMode("menu")}>
                {dict.back}
              </button>
            </div>
          )}
        </div>
      ),
    };
  })();

  const visibleTorpedoes = useMemo(
    () => (view ? collectVisibleTorpedoes(view, mySide) : []),
    [view, mySide],
  );

  const selectedTorpedo = useMemo(
    () => visibleTorpedoes.find((t) => t.id === selectedTorpedoId) ?? null,
    [visibleTorpedoes, selectedTorpedoId],
  );

  const torpedoPrediction = useMemo(() => {
    if (!view || !selectedTorpedo) return null;
    const salvoUnits = visibleTorpedoes.filter(
      (t) => t.salvoId === selectedTorpedo.salvoId && t.isMine === selectedTorpedo.isMine,
    );
    return simulateTorpedoInterceptAnimation(
      salvoUnits.length > 0 ? salvoUnits : selectedTorpedo,
      pulseNum,
      view.friendly_ships,
      view.spotted_enemies,
      view.map_width,
      view.map_height,
      12,
      mySide,
      view.terrain_cells,
    );
  }, [view, selectedTorpedo, visibleTorpedoes, pulseNum, mySide]);

  // Closed/expired room notice for online PvP
  if (mode === "online" && roomClosedReason) {
    return (
      <div className="page-container">
        <div className="card" style={{ maxWidth: 520, margin: "40px auto", textAlign: "center" }}>
          <h2 className="card-title" style={{ marginBottom: 10 }}>{dict.roomWaitingTitle}</h2>
          <div className="alert alert-warn" style={{ marginBottom: 14 }}>
            {roomClosedReason === "disbanded"
              ? dict.roomClosedDisbanded
              : roomClosedReason === "empty_timeout"
                ? dict.roomClosedEmptyTimeout
                : dict.roomClosedWaitingTimeout}
          </div>
          <button className="btn btn-primary" onClick={onExit}>
            {dict.returnLobbyBtn}
          </button>
        </div>
      </div>
    );
  }

  // Waiting staging room UI for online PvP
  if (mode === "online" && phaseKind === "waiting") {
    const me = members.find((m) => m.user_id === user?.id);
    const isHost = Boolean(
      user && (roomHostId ? roomHostId === user.id : members[0]?.user_id === user.id),
    );
    const waitingUrgent = deadlineMs !== null && deadlineMs - nowMs <= 30_000;
    return (
      <div className="page-container">
        {error && <div className="alert alert-error">{error}</div>}
        <div className="card" style={{ maxWidth: 680, margin: "0 auto" }}>
          <div className="card-header">
            <div className="row">
              <h2 className="card-title">{dict.roomWaitingTitle}: {roomTitle}</h2>
              {deadlineMs !== null && (
                <span className={`badge mono ${waitingUrgent ? "badge-crimson" : "badge-navy"}`}>
                  {dict.roomExpiresInLabel}: {formatCountdown(deadlineMs, nowMs)}
                </span>
              )}
            </div>
            <div className="row" style={{ gap: 6 }}>
              {isHost && (
                <button
                  className="btn btn-sm btn-danger"
                  onClick={async () => {
                    try {
                      if (roomId) await api.disbandRoom(roomId);
                    } catch {
                      sendRoom({ type: "disband_room" });
                    }
                    onExit();
                  }}
                >
                  {dict.disbandRoomBtn}
                </button>
              )}
              <button className="btn btn-sm" onClick={onExit}>{dict.back}</button>
            </div>
          </div>

          <div className="between" style={{ marginBottom: 12 }}>
            <div className="row">
              <span className="badge badge-navy">{dict.scenarios[roomScenario] ?? roomScenario}</span>
              <span className="badge badge-brass">{roomTp} {dict.tpUnit}</span>
              {roomTurnTimerId !== null && (
                <span className="badge badge-brass mono">
                  <PixelIcon name="timer" size={10} /> {dict.turnTimerShort[roomTurnTimerId]}
                </span>
              )}
              <span className="badge badge-fog mono">
                {dict.inviteCodeLabel}: {inviteCode}
              </span>
              <button
                className="btn btn-sm"
                onClick={() => {
                  void navigator.clipboard?.writeText(inviteCode);
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1500);
                }}
              >
                {copied ? dict.copied : dict.copy}
              </button>
            </div>
          </div>

          <table className="data-table" style={{ marginBottom: 14 }}>
            <thead>
              <tr>
                <th>{dict.sideCol}</th>
                <th>{dict.commanderCol}</th>
                <th>{dict.fleetCol}</th>
                <th>{dict.statusCol}</th>
              </tr>
            </thead>
            <tbody>
              {members.map((m) => (
                <tr key={m.user_id}>
                  <td>
                    {m.side === null ? (
                      <span className="badge badge-fog">{dict.randomSidePending}</span>
                    ) : m.side === 0 ? (
                      dict.blueSide
                    ) : (
                      dict.redSide
                    )}
                  </td>
                  <td><strong>{m.display_name}</strong></td>
                  <td className="mono">
                    {m.fleet_valid ? (m.fleet_tp > 0 ? `${m.fleet_tp} ${dict.tpUnit} ✓` : "✓") : "—"}
                  </td>
                  <td>
                    <span className={`badge ${m.ready ? "badge-green" : "badge-fog"}`}>
                      {m.ready ? dict.readyBtn : dict.waitingBadge}
                    </span>
                  </td>
                </tr>
              ))}
              {members.length < 2 && (
                <tr>
                  <td colSpan={4} style={{ textAlign: "center", color: "var(--eu-muted)" }}>
                    {dict.waitingForOpponent}
                  </td>
                </tr>
              )}
            </tbody>
          </table>

          <div className="field">
            <label className="label">{dict.selectFleetLabel}</label>
            <div className="row">
              <select
                className="select"
                style={{ flex: 1 }}
                value={selectedFleetKey}
                onChange={(e) => {
                  const nextKey = e.target.value;
                  setSelectedFleetKey(nextKey);
                  sendRoom({ type: "select_fleet", fleet: resolveFleetByKey(nextKey) });
                }}
              >
                {catalog.presets.map((p) => (
                  <option
                    key={p.id}
                    value={`preset:${p.id}`}
                    disabled={p.tp_budget > roomTp}
                  >
                    {dict.presets[p.id] ?? p.id}
                  </option>
                ))}
                {localBps.map((b) => (
                  <option
                    key={b.id}
                    value={`local:${b.id}`}
                    disabled={b.tp_budget > roomTp}
                  >
                    [{dict.localTag}] {b.name} ({b.tp_budget} {dict.tpUnit})
                  </option>
                ))}
              </select>
              <button
                className="btn btn-navy btn-sm"
                onClick={() =>
                  sendRoom({ type: "select_fleet", fleet: resolveFleetByKey(selectedFleetKey) })
                }
              >
                {dict.loadBtn}
              </button>
            </div>
          </div>

          <div className="row">
            <button
              className={`btn ${me?.ready ? "btn-danger" : "btn-green"}`}
              disabled={!me?.fleet_valid && !me?.ready}
              onClick={() => sendRoom({ type: "set_ready", ready: !me?.ready })}
            >
              {me?.ready ? dict.unreadyBtn : dict.readyBtn}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const selectedGun = selectedShip
    ? catalog.guns.find((g) => g.id === selectedShip.design.main_gun_id)
    : null;
  const selectedSecondaryGun =
    selectedShip && selectedShip.design.hull.secondary_gun_id
      ? catalog.guns.find((g) => g.id === selectedShip.design.hull.secondary_gun_id) ?? null
      : null;
  const selectedSecondaryRangeHex =
    selectedSecondaryGun && selectedShip && selectedShip.design.hull.secondary_barrels > 0
      ? secondaryEffectiveRange(selectedSecondaryGun.caliber_mm, selectedSecondaryGun.max_range_hex)
      : 0;

  const resolveTriggerTarget = (trigger: InterruptTrigger): HighlightedTarget | null => {
    if (!view) return null;
    if ("NewEnemySpotted" in trigger) {
      const en = view.spotted_enemies.find((e) => e.id === trigger.NewEnemySpotted.enemy_ship_id);
      return en ? { kind: "enemy", id: en.id, hex: en.pos } : null;
    }
    if ("TorpedoWakeSpotted" in trigger) {
      const torp = visibleTorpedoes.find((t) => t.id === trigger.TorpedoWakeSpotted.spread_id);
      return torp ? { kind: "torpedo", id: torp.id, hex: torp.pos } : null;
    }
    if ("AmbushedByUnseen" in trigger) {
      const sh = view.friendly_ships.find((s) => s.id === trigger.AmbushedByUnseen.victim_ship_id);
      return sh ? { kind: "ship", id: sh.id, hex: sh.pos } : null;
    }
    if ("CriticalModuleHit" in trigger) {
      const sh = view.friendly_ships.find((s) => s.id === trigger.CriticalModuleHit.ship_id);
      return sh ? { kind: "ship", id: sh.id, hex: sh.pos } : null;
    }
    if ("FireDangerWarning" in trigger) {
      const sh = view.friendly_ships.find((s) => s.id === trigger.FireDangerWarning.ship_id);
      return sh ? { kind: "ship", id: sh.id, hex: sh.pos } : null;
    }
    return null;
  };

  const handleClickTrigger = (trigger: InterruptTrigger) => {
    const tgt = resolveTriggerTarget(trigger);
    if (!tgt) return;
    const isSame =
      highlightedTarget?.kind === tgt.kind && highlightedTarget?.id === tgt.id;
    if (isSame) {
      setHighlightedTarget(null);
      if (tgt.kind === "torpedo") setSelectedTorpedoId(null);
      return;
    }
    setHighlightedTarget(tgt);
    focusNonceRef.current += 1;
    setFocusHex({ hex: tgt.hex, nonce: focusNonceRef.current });
    if (tgt.kind === "torpedo") {
      setSelectedTorpedoId(tgt.id);
    } else if (tgt.kind === "ship") {
      setSelectedShipId(tgt.id);
    }
  };

  const hoveredEnemyEstimate = (enemy: import("@som/protocol").ShipState | import("@som/protocol").SpottedEnemyView): GunneryHitEstimate | null => {
    if (!view || !selectedShip || !selectedGun) return null;
    const shipWithOrder =
      phaseKind === "planning"
        ? {
            ...selectedShip,
            shell_pref: currentOrder.shell_pref ?? selectedShip.shell_pref,
          }
        : selectedShip;
    const targetIlluminated = Boolean(
      ("illuminated" in enemy && enemy.illuminated) ||
        enemy.searchlight_on ||
        ("illuminated_turns" in enemy && enemy.illuminated_turns > 0),
    );
    return estimateGunneryHit(
      shipWithOrder,
      selectedGun,
      enemy,
      view.weather,
      view.smoke_cells,
      view.friendly_flights,
      selectedSecondaryGun,
      catalog,
      view.terrain_cells,
      view.squall_cells,
      view.time_of_day,
      targetIlluminated,
      phaseKind === "planning" ? currentOrder : null,
      phaseKind === "planning" && lockedConcShips.has(selectedShip.id),
    );
  };

  const renderEnemyHoverTooltip = (
    enemy: import("@som/protocol").ShipState | import("@som/protocol").SpottedEnemyView,
    est: GunneryHitEstimate,
  ) => {
    const cls = "design" in enemy ? enemy.design.hull.ship_class : enemy.ship_class;
    const label = "design" in enemy ? enemy.design.name : `${dict.shipClasses[cls] ?? cls} #${enemy.id}`;
    const pct = Math.round(est.hitChance * 100);
    const zoneLbl = dict.armorZoneLabels[est.armorZone] ?? est.armorZone;
    const zoneColor =
      est.armorZone === "belt" || est.armorZone === "deck"
        ? "#8EFCE6"
        : est.armorZone === "immune"
          ? "#FFE28A"
          : est.armorZone === "overpen"
            ? "#FFAD66"
            : "#FF8787";
    return (
      <div>
        <div style={{ color: "#FFE28A", marginBottom: 2 }}>{label}</div>
        <div>
          {dict.distanceLabel}: {est.rangeHex} / {est.maxRangeHex} {dict.hexUnit}
        </div>
        <div style={{ color: est.inRange ? "#8EFCE6" : "#FF9999" }}>
          {est.terrainBlocked
            ? dict.terrainBlockedTag
            : est.inRange
              ? `${dict.hitChanceLabel}: ${pct}%`
              : dict.outOfRangeTag}
        </div>
        {est.inRange && (
          <>
            <div style={{ fontSize: 10, marginTop: 2, color: zoneColor, fontWeight: 700 }}>
              [{est.expectedShell}] {zoneLbl}
            </div>
            <div style={{ fontSize: 10, color: "#CBD7DF", fontWeight: 500, marginTop: 1 }}>
              {dict.barrelsTag}: {est.activeBarrels} ({est.readyTurrets}/{est.totalOperationalTurrets})
              {est.traversingTurrets > 0 ? ` · ${dict.turretTraversingTag} ${est.traversingTurrets}` : ""}
              {est.crossingT ? ` · ${dict.crossingTTag}` : ""}
              {est.indirectFire ? ` · ${dict.indirectFireTag}` : ""}
              {(est.squallPenalty ?? 0) > 0 ? ` · ${dict.squallPenaltyTag} -${Math.round((est.squallPenalty ?? 0) * 100)}%` : ""}
              {est.smokePenalty > 0 ? ` · ${dict.smokePenaltyTag}` : ""}
              {est.straddleBonus > 0 ? ` · ${dict.straddleTag} +${Math.round(est.straddleBonus * 100)}%` : ""}
              {est.airSpotted ? ` · ${dict.airMissionSpotting} +8%` : ""}
            </div>
          </>
        )}
        {est.inSecondaryRange && (
          <div style={{ fontSize: 10, color: "#F4C259", fontWeight: 700, marginTop: 2 }}>
            {dict.secondaryInRangeTag} ({est.secondarySide === "Port" ? dict.torpPortSlot : dict.torpStbdSlot} {est.secondaryBarrelsReady}×)
          </div>
        )}
        {!("design" in enemy) && (() => {
          const apps = enemy.zone_appearances ?? [];
          const dmgCount = apps.filter((a) => a === "Damaged").length;
          const charredCount = apps.filter((a) => a === "Charred").length;
          const burningZones = (enemy.fire_zones ?? [])
            .map((b, i) => (b ? dict.fireZoneNames[i] : null))
            .filter(Boolean);
          const destroyedTurrets = enemy.destroyed_turret_labels ?? [];
          if (
            !enemy.heavy_draft &&
            dmgCount === 0 &&
            charredCount === 0 &&
            burningZones.length === 0 &&
            destroyedTurrets.length === 0
          ) {
            return null;
          }
          return (
            <div style={{ fontSize: 9.5, color: "#FDE68A", marginTop: 3, borderTop: "1px solid #3A5468", paddingTop: 2 }}>
              {enemy.heavy_draft && <span style={{ color: "#FCA5A5", marginRight: 5 }}>[{dict.heavyDraftTag}]</span>}
              {burningZones.length > 0 && (
                <span style={{ color: "#FDBA74", marginRight: 5 }}>
                  🔥 {burningZones.join("/")}
                </span>
              )}
              {charredCount > 0 && (
                <span style={{ color: "#E5E7EB", marginRight: 5 }}>
                  {dict.zoneAppearances.Charred}×{charredCount}
                </span>
              )}
              {dmgCount > 0 && (
                <span style={{ color: "#FCD34D", marginRight: 5 }}>
                  {dict.zoneAppearances.Damaged}×{dmgCount}
                </span>
              )}
              {destroyedTurrets.length > 0 && (
                <span style={{ color: "#FCA5A5" }}>
                  {dict.turretDestroyedTag} {destroyedTurrets.join(",")}
                </span>
              )}
            </div>
          );
        })()}
      </div>
    );
  };

  const torpedoPredictionBanner = torpedoPrediction ? (
    <>
      <span style={{ color: torpedoPrediction.isMine ? "#8EFCE6" : "#FF9E98", fontWeight: 800 }}>
        {dict.torpPredTitle} #{torpedoPrediction.salvoId} ({torpedoPrediction.isMine ? dict.torpFriendlyTag : dict.torpEnemyTag} · ×{torpedoPrediction.count})
      </span>
      <span style={{ color: torpedoPrediction.impact?.friendlyFire ? "#FF6B5A" : undefined, fontWeight: torpedoPrediction.impact?.friendlyFire ? 800 : undefined }}>
        {torpedoPrediction.impact
          ? (torpedoPrediction.impact.friendlyFire ? dict.torpPredFriendlyFire : dict.torpPredImpact)
              .replace("{pulses}", String(torpedoPrediction.impact.pulsesAhead))
              .replace("{target}", torpedoPrediction.impact.targetLabel)
          : dict.torpPredMiss}
      </span>
      <span style={{ fontSize: 10, color: "#B7CBD8" }}>{dict.torpPredHint}</span>
      <button
        className="btn btn-sm"
        style={{ padding: "1px 6px", fontSize: 11 }}
        onClick={() => {
          setSelectedTorpedoId(null);
          setHighlightedTarget((prev) => (prev?.kind === "torpedo" ? null : prev));
        }}
      >
        ×
      </button>
    </>
  ) : null;
  const currentCp = view?.cp ?? 0;
  const cpStatus = view?.cp_status;
  const cpCap = view?.cp_cap ?? cpStatus?.cp_cap ?? 6;
  const cpRegenPreview = view?.cp_regen_preview ?? cpStatus?.regen_preview ?? 0;
  const plannedCoordCp = phaseKind === "planning" ? coordActions.reduce((acc, a) => acc + coordActionCost(a), 0) : 0;
  const totalCpSpend = phaseKind === "planning" ? plannedCoordCp : emergencyCpSpend;
  const remainingAfterSpend = Math.max(0, currentCp - totalCpSpend);
  const cpPipCount = Math.max(cpCap, currentCp);

  const tutorialCompletedSteps = isTutorial
    ? evaluateTutorialProgress({
        shipOrders,
        coordActions,
        turn: view?.turn ?? 1,
        ...tutorialFlags,
      })
    : evaluateTutorialProgress({
        shipOrders: {},
        coordActions: [],
        turn: 1,
        touchedMove: false,
        touchedGunnery: false,
        touchedSecondary: false,
        touchedTorpedoMulti: false,
        touchedSmoke: false,
        touchedAviation: false,
        touchedDc: false,
        touchedCoord: false,
        submittedTurn: false,
        hadInterrupt: false,
        inspectedTorpedo: false,
        firedStarShell: false,
      });

  const handleResetTutorial = () => {
    setTutorialStepIdx(0);
    setTutorialCollapsed(false);
    setTutorialFlags({
      touchedMove: false,
      touchedGunnery: false,
      touchedSecondary: false,
      touchedTorpedoMulti: false,
      touchedSmoke: false,
      touchedAviation: false,
      touchedDc: false,
      touchedCoord: false,
      submittedTurn: false,
      hadInterrupt: false,
      inspectedTorpedo: false,
      firedStarShell: false,
    });
    setTutorialResetNonce((n) => n + 1);
  };

  const handleFocusTutorialClass = (shipClass: "BB" | "CA" | "DD" | "CV") => {
    const match = view?.friendly_ships.find(
      (s) => s.alive && !s.disengaged && s.design.hull.ship_class === shipClass,
    );
    if (match) {
      setInspectedEnemyId(null);
      handleSelectShip(match.id);
      focusNonceRef.current += 1;
      setFocusHex({ hex: match.pos, nonce: focusNonceRef.current });
    }
  };

  const mountGroupLabel = (key: TorpedoMountGroupKey): string =>
    key === "Centerline"
      ? dict.torpMountGroups.Centerline
      : key === "Port"
        ? dict.torpMountGroups.Port
        : dict.torpMountGroups.Starboard;

  const renderGroupedTorpedoMounts = (
    ship: NonNullable<typeof selectedShip>,
    queued: TorpedoLaunchOrder[],
    variant: "bar" | "panel",
  ) => {
    const mounts = getShipTorpedoMounts(ship);
    const groups = groupTorpedoMounts(mounts);
    const canEdit = phaseKind === "planning" && !submittedWait;
    return (
      <div className="torp-mount-groups" style={variant === "panel" ? { borderTop: "none", paddingTop: 0 } : undefined}>
        {groups.map((grp) => (
          <div key={grp.key} className={`torp-mount-group${variant === "panel" ? " light" : ""}`}>
            <span className="torp-mount-group-label">{mountGroupLabel(grp.key)}</span>
            <div className="torp-mount-group-list">
              {grp.items.map(({ mount, groupIndex }) => {
                const queuedIdx = queued.findIndex(
                  (o) => (o.salvo_mode ?? "FullBroadside") === "SingleMount" && o.mount_id === mount.id,
                );
                const queuedOrder = queuedIdx >= 0 ? queued[queuedIdx] : null;
                const isSelected =
                  planningAimMode === "torpedo" &&
                  torpDraftSalvoMode === "SingleMount" &&
                  torpedoAimOrigin?.mountId === mount.id;
                const statusCls = isSelected
                  ? "selected"
                  : queuedOrder
                    ? "queued"
                    : mount.loaded
                      ? "ready"
                      : mount.reload_progress > 0
                        ? "reloading"
                        : "spent";
                const statusTitle = queuedOrder
                  ? dict.torpMountQueued
                  : mount.loaded
                    ? dict.torpMountReady
                    : mount.reload_progress > 0
                      ? `${dict.torpMountReloading} ${mount.reload_progress}/4`
                      : dict.torpMountSpent;
                const abbr =
                  mount.kind === "Centerline"
                    ? "C"
                    : mount.kind === "Port"
                      ? "P"
                      : mount.kind === "Starboard"
                        ? "S"
                        : mount.kind === "SubmergedPort"
                          ? "SP"
                          : "SS";
                return (
                  <div
                    key={mount.id}
                    className={`torp-mount-card ${statusCls}`}
                    role="button"
                    tabIndex={mount.loaded && canEdit ? 0 : -1}
                    data-hint-title={dict.torpMountKinds[mount.kind] ?? mount.kind}
                    data-hint-tag={statusTitle}
                    data-hint={dict.actionHints.torpMountArc[mount.kind]}
                    data-hint-pos={variant === "bar" ? "top" : "left"}
                    onClick={() => {
                      if (!mount.loaded || !canEdit) return;
                      setTorpDraftSalvoMode("SingleMount");
                      setSelectedTorpMountId(mount.id);
                      if (queuedOrder) {
                        setTorpDraftMode(queuedOrder.mode);
                        setTorpDraftSpeed(queuedOrder.speed_setting ?? "Standard");
                        setTorpDraftPulse(queuedOrder.pulse);
                      }
                      setPlanningAimMode("torpedo");
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        if (!mount.loaded || !canEdit) return;
                        setTorpDraftSalvoMode("SingleMount");
                        setSelectedTorpMountId(mount.id);
                        setPlanningAimMode("torpedo");
                      }
                    }}
                    style={!mount.loaded || !canEdit ? { cursor: "default", opacity: 0.72 } : undefined}
                  >
                    <span>
                      #{groupIndex} {abbr}×{mount.tubes}
                    </span>
                    {queuedOrder ? (
                      <>
                        <span className="torp-mount-order-meta">
                          {dict.bearings12[String(queuedOrder.dir)] ?? String(queuedOrder.dir)}·P{queuedOrder.pulse}
                        </span>
                        <button
                          type="button"
                          className="torp-mount-cancel"
                          aria-label={dict.cancel}
                          onClick={(e) => {
                            e.stopPropagation();
                            patchOrder(ship.id, {
                              launch_torpedoes: queued.filter((_, i) => i !== queuedIdx),
                            });
                          }}
                        >
                          ×
                        </button>
                      </>
                    ) : (
                      <span style={{ opacity: 0.85, fontSize: 9.5 }}>
                        {mount.loaded
                          ? dict.torpMountReady
                          : mount.reload_progress > 0
                            ? `${mount.reload_progress}/4`
                            : dict.torpMountSpent}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    );
  };

  const frameCue = resolveBattleFrameCue({
    phaseKind,
    submittedWait,
    syncMask,
    interruptPendingForMe: Boolean(view?.interrupt_pending_for_me),
  });
  const isEmergencyAlert = frameCue === "emergency";
  const remainingMs = deadlineMs !== null ? Math.max(0, deadlineMs - nowMs) : null;
  const halfAlert = evaluateCountdownHalfAlert(
    remainingMs,
    phaseTotalMs,
    (phaseKind === "planning" && !submittedWait) || isEmergencyAlert,
  );
  const formatAirReason = (reason: AviationBlockReason, ship: ShipState): string => {
    const raw = dict.airBlockReasons[reason] ?? reason;
    return raw.replace("{turns}", String(ship.flight_deck_damaged_turns));
  };

  return (
    <div className={`battle-container ${battleFrameContainerClass(frameCue)}`}>
      {error && <div className="alert alert-error" style={{ marginBottom: 0 }}>{error}</div>}
      {mode === "online" && !oppConnected && phaseKind !== "finished" && (
        <div className="alert alert-warn" style={{ marginBottom: 0 }}>{dict.opponentDisconnected}</div>
      )}

      {/* Top Battle HUD with Prominent CP Meter */}
      <div className="battle-hud">
        <div className="row">
          <span className="badge badge-brass">{mode === "local" ? dict.localPveBadge : roomTitle}</span>
          <span
            data-hint-title={dict.turnLabel}
            data-hint={dict.uiHints.turn}
            data-hint-pos="bottom"
          >
            {dict.turnLabel}: <strong>{view?.turn ?? 1}/{view?.turn_limit ?? 12}</strong>
          </span>
          {pulseNum > 0 && (
            <span>
              {dict.pulseLabel}: <strong>{pulseNum}</strong>
            </span>
          )}
          <span
            className={`badge ${phaseBadgeVariantForCue(frameCue)}`}
            data-hint-title={dict.phasePlanning}
            data-hint={dict.uiHints.phase}
            data-hint-pos="bottom"
          >
            {phaseKind === "planning"
              ? dict.phasePlanning
              : phaseKind === "interrupt"
                ? syncMask
                  ? dict.syncMaskTitle
                  : dict.phaseInterrupt
                : phaseKind === "resolving"
                  ? dict.phaseResolving
                  : dict.phaseFinished}
          </span>
          {secondsLeft !== null && phaseKind !== "finished" ? (
            <span
              className={`badge ${secondsLeft <= 10 || halfAlert.urgent ? "badge-crimson" : halfAlert.show ? "badge-brass" : "badge-green"}`}
              data-hint-title={dict.countdownHalfTitle}
              data-hint={dict.uiHints.timer}
              data-hint-pos="bottom"
            >
              {secondsLeft}s
            </span>
          ) : (
            mode === "online" &&
            roomTurnTimerId === "unlimited" &&
            phaseKind !== "finished" && (
              <span
                className="badge badge-brass mono"
                data-hint-title={dict.turnTimerLabel}
                data-hint={dict.turnTimerHints.unlimited}
                data-hint-pos="bottom"
              >
                <PixelIcon name="timer" size={10} /> {dict.turnTimerUnlimitedHud}
              </span>
            )
          )}
        </div>

        <div className="row">
          {/* Prominent Brass-Framed Dynamic CP Meter */}
          <div
            className="cp-meter-wrap"
            onMouseEnter={() => setCpPopoverOpen(true)}
            onMouseLeave={() => setCpPopoverOpen(false)}
          >
            <button
              type="button"
              className="cp-meter"
              aria-label={dict.cpFullLabel}
              aria-expanded={cpPopoverOpen}
              onClick={() => setCpPopoverOpen((v) => !v)}
            >
              <span className="cp-meter-label">{dict.cpFullLabel}</span>
              <span className="cp-meter-value">{currentCp}</span>
              <span className="cp-meter-max">/ {cpCap}</span>
              <span className={`cp-regen-badge${cpRegenPreview === 0 ? " halted" : ""}`}>
                +{cpRegenPreview}/T
              </span>
              <div className="cp-pips">
                {Array.from({ length: cpPipCount }, (_, i) => {
                  let cls = "cp-pip";
                  if (i < remainingAfterSpend) cls += i >= cpCap ? " overcap" : " filled";
                  else if (i < currentCp) cls += " spending";
                  return <span key={i} className={cls} />;
                })}
              </div>
              {totalCpSpend > 0 && (
                <span className="cp-spend-badge">-{totalCpSpend}</span>
              )}
            </button>
            {cpPopoverOpen && (
              <div className="cp-meter-popover" role="tooltip">
                <div className="cp-meter-popover-title">{dict.cpBreakdownTitle}</div>
                <div className="cp-meter-popover-row">
                  <span>{dict.cpNextTurnRegen}</span>
                  <strong>+{cpRegenPreview}</strong>
                </div>
                <div className="cp-meter-popover-row">
                  <span>
                    {cpStatus?.flagship_alive === false
                      ? dict.cpFlagshipSunk
                      : cpStatus?.flagship_bridge_damaged
                        ? dict.cpFlagshipBridgeHit
                        : dict.cpFlagshipHealthy}
                  </span>
                </div>
                {cpStatus?.flagship_has_radio && cpStatus.flagship_alive && !cpStatus.flagship_bridge_damaged && (
                  <div className="cp-meter-popover-row" style={{ color: "#a7f3d0" }}>
                    <span>{dict.cpRadioBonus}</span>
                  </div>
                )}
                {cpStatus?.backup_radio_active && (
                  <div className="cp-meter-popover-row" style={{ color: "#fde68a" }}>
                    <span>{dict.cpBackupRadio}</span>
                  </div>
                )}
                <div className="cp-meter-popover-row" style={{ marginTop: 3, borderTop: "1px solid rgba(255,255,255,0.12)", paddingTop: 3 }}>
                  <span>{dict.cpIntelTurnCap}</span>
                  <span>
                    {cpStatus?.intel_cp_earned_turn ?? 0}/{cpStatus?.intel_cp_cap_turn ?? 2}
                  </span>
                </div>
              </div>
            )}
          </div>

          <div
            className="vp-meter-wrap"
            onMouseEnter={() => setVpPopoverOpen(true)}
            onMouseLeave={() => setVpPopoverOpen(false)}
          >
            <button
              type="button"
              className="vp-meter"
              aria-label={dict.vpBreakdownTitle}
              aria-expanded={vpPopoverOpen}
              onClick={() => setVpPopoverOpen((v) => !v)}
            >
              <span className="vp-side friendly">
                <span className="vp-side-tag">{dict.vpMySideShort}</span>
                <span className={`vp-side-score${(view?.vp ?? 0) > (view?.enemy_vp ?? 0) ? " leading" : ""}`}>
                  {view?.vp ?? 0}
                </span>
              </span>
              <span className="vp-center-badge">{dict.vpLabel}</span>
              <span className="vp-side enemy">
                <span className={`vp-side-score${(view?.enemy_vp ?? 0) > (view?.vp ?? 0) ? " leading" : ""}`}>
                  {view?.enemy_vp ?? 0}
                </span>
                <span className="vp-side-tag">{dict.vpEnemySideShort}</span>
              </span>
            </button>
            {vpPopoverOpen && (() => {
              const formatShipEntryName = (entry: {
                ship_id: number;
                ship_class: string | null;
                hull_id?: string | null;
                ship_name?: string | null;
                is_merchant?: boolean;
              }) => {
                if (entry.ship_name) return entry.ship_name;
                if (entry.is_merchant) return `${dict.vpMerchantLabel} #${entry.ship_id}`;
                const hullLabel = entry.hull_id ? dict.hulls[entry.hull_id] : undefined;
                const clsLabel = entry.ship_class ? (dict.shipClasses[entry.ship_class] ?? entry.ship_class) : undefined;
                const label = hullLabel ?? clsLabel;
                return label ? `${label} #${entry.ship_id}` : `#${entry.ship_id}`;
              };
              const renderCol = (
                cls: "friendly" | "enemy",
                header: string,
                total: number,
                bd?: VpBreakdownSideView,
              ) => {
                const sunkList = bd?.sunk_ships ?? [];
                const crippledList = bd?.crippled_ships ?? [];
                const showConvoy = (bd?.convoy_vp ?? 0) > 0 || view?.scenario_mode === "Convoy";
                const showBreakthrough = (bd?.breakthrough_vp ?? 0) > 0 || view?.scenario_mode === "Breakthrough";
                const hasAny =
                  (bd?.objective_vp ?? 0) > 0 ||
                  (bd?.convoy_vp ?? 0) > 0 ||
                  (bd?.breakthrough_vp ?? 0) > 0 ||
                  (bd?.sunk_vp ?? 0) > 0 ||
                  (bd?.crippled_vp ?? 0) > 0;
                return (
                  <div className={`vp-breakdown-col ${cls}`}>
                    <div className="vp-breakdown-col-head">
                      <span>{header}</span>
                      <strong>{bd?.total_vp ?? total}</strong>
                    </div>
                    {!hasAny && !showConvoy && !showBreakthrough ? (
                      <div className="vp-breakdown-empty">{dict.vpNoEntries}</div>
                    ) : (
                      <>
                        <div className="vp-breakdown-row">
                          <span>{dict.vpObjectiveRow}</span>
                          <span>+{bd?.objective_vp ?? 0}</span>
                        </div>
                        {showConvoy && (
                          <div className="vp-breakdown-row">
                            <span>{dict.vpConvoyRow}</span>
                            <span>+{bd?.convoy_vp ?? 0}</span>
                          </div>
                        )}
                        {showBreakthrough && (
                          <div className="vp-breakdown-row">
                            <span>{dict.vpBreakthroughRow}</span>
                            <span>+{bd?.breakthrough_vp ?? 0}</span>
                          </div>
                        )}
                        <div className="vp-breakdown-row">
                          <span>{dict.vpSunkRow}</span>
                          <span>+{bd?.sunk_vp ?? 0}</span>
                        </div>
                        {sunkList.length > 0 && (
                          <div className="vp-breakdown-sublist">
                            {sunkList.map((entry) => (
                              <div key={`sunk-${entry.ship_id}`} className="vp-breakdown-subrow">
                                <span>
                                  {formatShipEntryName(entry)}
                                  {entry.bonus_flagship_or_cv && (
                                    <span className="vp-bonus-tag">{dict.vpFlagshipCvBonusTag}</span>
                                  )}
                                </span>
                                <span className="mono">+{entry.points}</span>
                              </div>
                            ))}
                          </div>
                        )}
                        {(bd?.crippled_vp ?? 0) > 0 && (
                          <>
                            <div className="vp-breakdown-row">
                              <span>{dict.vpCrippledRow}</span>
                              <span>+{bd?.crippled_vp ?? 0}</span>
                            </div>
                            <div className="vp-breakdown-sublist">
                              {crippledList.map((entry) => (
                                <div key={`crip-${entry.ship_id}`} className="vp-breakdown-subrow">
                                  <span>{formatShipEntryName(entry)}</span>
                                  <span className="mono">+{entry.points}</span>
                                </div>
                              ))}
                            </div>
                          </>
                        )}
                      </>
                    )}
                  </div>
                );
              };
              const showFogCaveat = view?.vp_breakdown?.has_fog_caveat ?? (phaseKind !== "finished");
              return (
                <div className="vp-meter-popover" role="tooltip">
                  <div className="cp-meter-popover-title">{dict.vpBreakdownTitle}</div>
                  <div className="vp-breakdown-grid">
                    {renderCol("friendly", dict.vpMyBreakdownHeader, view?.vp ?? 0, view?.vp_breakdown)}
                    {renderCol("enemy", dict.vpEnemyBreakdownHeader, view?.enemy_vp ?? 0, view?.enemy_vp_breakdown)}
                  </div>
                  {showFogCaveat && <div className="vp-fog-note">{dict.vpFogCaveatNote}</div>}
                </div>
              );
            })()}
          </div>
          {view ? (
            <div
              className="weather-hud-wrap"
              onMouseEnter={() => setWeatherPopoverOpen(true)}
              onMouseLeave={() => setWeatherPopoverOpen(false)}
            >
              <button
                type="button"
                className={`weather-hud-pill${showMetChart ? " active" : ""}`}
                onClick={() => {
                  setWeatherPopoverOpen(false);
                  setShowMetChart((v) => !v);
                }}
              >
                <span>
                  {dict.timeOfDay[view.time_of_day ?? "Day"] ?? view.time_of_day ?? "Day"} ·{" "}
                  {dict.weather[view.weather] ?? view.weather}
                </span>
                <span style={{ color: "#9FE8FF" }}>
                  {dict.bearings[String(view.wind_dir)] ?? view.wind_dir} {"▮".repeat(Math.max(1, Math.min(3, view.wind_strength ?? 1)))}
                </span>
                {(view.detailed_forecast?.length ?? 0) > 0 && (
                  <span className="weather-hud-mini-seq">
                    {(view.detailed_forecast ?? []).slice(0, 4).map((fc) => {
                      const icon =
                        fc.weather === "Clear"
                          ? "☀"
                          : fc.weather === "LightMist"
                            ? "≡"
                            : fc.weather === "DenseFog"
                              ? "▓"
                              : fc.weather === "Rain"
                                ? "⛆"
                                : fc.weather === "Rough"
                                  ? "≈"
                                  : fc.weather === "Night"
                                    ? "☾"
                                    : "?";
                      return (
                        <span
                          key={fc.turn}
                          className="weather-hud-mini-dot"
                          title={`T+${fc.turn - view.turn}: ${fc.weather ? (dict.weather[fc.weather] ?? fc.weather) : (dict.timeOfDay[fc.time_of_day] ?? fc.time_of_day)} (${fc.confidence_pct}%)`}
                        >
                          {icon}
                        </span>
                      );
                    })}
                  </span>
                )}
              </button>
              {weatherPopoverOpen && !showMetChart && (() => {
                const fx = computeCombinedWeatherEffects(view.weather, view.time_of_day ?? "Day");
                const fmtPct = (v: number) => `${v > 0 ? "+" : ""}${Math.round(v * 100)}%`;
                const airOpsText =
                  !fx.allowCarrierLaunch && !fx.allowFloatplaneLaunch
                    ? dict.weatherEffectsLabels.airOpsGrounded
                    : !fx.allowCarrierLaunch
                      ? dict.weatherEffectsLabels.airOpsFloatOnly
                      : !fx.allowTorpedoPlanes
                        ? dict.weatherEffectsLabels.airOpsNoTorp
                        : dict.weatherEffectsLabels.airOpsOpen;
                return (
                  <div className="weather-hud-popover" role="tooltip">
                    <div className="cp-meter-popover-title">
                      {dict.weatherEffectsLabels.title} · {dict.timeOfDay[fx.effectiveTime]} / {dict.weather[fx.effectiveWeather]}
                    </div>
                    <div className="weather-hud-popover-row">
                      <span>{dict.weatherEffectsLabels.visibility}</span>
                      <strong>{fx.baseVisHex} {dict.hexUnit}</strong>
                    </div>
                    <div className="weather-hud-popover-row">
                      <span>{dict.weatherEffectsLabels.gunnery}</span>
                      <strong style={{ color: fx.gunAccMod < 0 ? "#FCA5A5" : "#86EFAC" }}>{fmtPct(fx.gunAccMod)}</strong>
                    </div>
                    {fx.ddGunAccMod !== fx.gunAccMod && (
                      <div className="weather-hud-popover-row">
                        <span>{dict.weatherEffectsLabels.ddGunnery}</span>
                        <strong style={{ color: "#FCA5A5" }}>{fmtPct(fx.ddGunAccMod)}</strong>
                      </div>
                    )}
                    <div className="weather-hud-popover-row">
                      <span>{dict.weatherEffectsLabels.airOps}</span>
                      <strong style={{ color: fx.allowFloatplaneLaunch ? "#FDE68A" : "#FCA5A5" }}>{airOpsText}</strong>
                    </div>
                    <div className="weather-hud-popover-row">
                      <span>{dict.weatherEffectsLabels.airReconMult}</span>
                      <strong>{Math.round(fx.airReconMult * 100)}%</strong>
                    </div>
                    <div className="weather-hud-popover-row">
                      <span>{dict.weatherEffectsLabels.torpSpot}</span>
                      <strong>{fx.torpedoSpotShipHex} / {fx.torpedoSpotAirHex} {dict.hexUnit}</strong>
                    </div>
                    <div className="weather-hud-popover-row">
                      <span>{dict.weatherEffectsLabels.torpSpotOxygen}</span>
                      <strong>{fx.oxygenTorpedoSpotShipHex} / {fx.oxygenTorpedoSpotAirHex} {dict.hexUnit}</strong>
                    </div>
                    <div className="weather-hud-popover-row">
                      <span>{dict.weatherEffectsLabels.fireExposure}</span>
                      <strong>+{fx.fireFlashBonusHex} / +{fx.fireBurningBonusHex} {dict.hexUnit}</strong>
                    </div>
                    {fx.smokeDurationDelta !== 0 && (
                      <div className="weather-hud-popover-row">
                        <span>{dict.weatherEffectsLabels.smokeDuration}</span>
                        <strong>{fx.smokeDurationDelta > 0 ? `+${fx.smokeDurationDelta}` : fx.smokeDurationDelta} T</strong>
                      </div>
                    )}
                    {fx.fireDcMult !== 1 && (
                      <div className="weather-hud-popover-row">
                        <span>{dict.weatherEffectsLabels.fireDc}</span>
                        <strong style={{ color: "#86EFAC" }}>×{fx.fireDcMult.toFixed(2)}</strong>
                      </div>
                    )}
                    <div className="weather-hud-popover-row">
                      <span>{dict.weatherEffectsLabels.windDrift}</span>
                      <strong style={{ color: "#9FE8FF" }}>
                        {dict.bearings[String(view.wind_dir)] ?? view.wind_dir} {"▮".repeat(Math.max(1, Math.min(3, view.wind_strength ?? 1)))}
                      </strong>
                    </div>
                    {fx.torpedoRoughDeviation && (
                      <div className="weather-hud-popover-warn" style={{ display: "flex", alignItems: "center", gap: 4 }}>
                        <PixelIcon name="warn" size={11} /> <span>{dict.weatherEffectsLabels.torpRoughWarn}</span>
                      </div>
                    )}
                    <div className="weather-hud-popover-foot">
                      {dict.weatherEffectsLabels.clickForChart}
                    </div>
                  </div>
                );
              })()}
            </div>
          ) : (
            <span>
              {dict.weatherLabel}: <strong>—</strong>
            </span>
          )}
          {mode === "online" && phaseKind !== "finished" && (
            <button
              className="btn btn-sm btn-danger"
              onClick={() => sendRoom({ type: "forfeit" })}
              data-hint-title={dict.forfeitBtn}
              data-hint={dict.uiHints.forfeit}
              data-hint-pos="bottom"
            >
              {dict.forfeitBtn}
            </button>
          )}
          <button
            className="btn btn-sm"
            onClick={onExit}
            data-hint-title={dict.returnLobbyBtn}
            data-hint={dict.uiHints.returnLobby}
            data-hint-pos="bottom"
          >
            {dict.returnLobbyBtn}
          </button>
        </div>
      </div>

      {/* Draggable Meteorological Chart Panel */}
      {showMetChart && view && (
        <div
          ref={metChartDrag.elementRef}
          className="met-chart-panel"
          style={metChartDrag.style}
          onMouseDown={(e) => e.stopPropagation()}
          onMouseUp={(e) => e.stopPropagation()}
        >
          <div
            className={`met-chart-header${metChartDrag.isDragging ? " dragging" : ""}`}
            {...metChartDrag.handleProps}
          >
            <div className="row" style={{ gap: 6 }}>
              <span className="drag-grip" aria-hidden="true">⋮⋮</span>
              <span>{dict.metChartTitle}</span>
              {view.map_id && (
                <span className="badge badge-brass">
                  {dict.mapPresets[view.map_id] ?? view.map_id}
                </span>
              )}
            </div>
            <button type="button" className="btn btn-sm" onClick={() => setShowMetChart(false)}>
              {dict.close}
            </button>
          </div>
          <div className="met-chart-body">
            <div className="met-intel-bar">
              <span
                className="badge badge-navy"
                data-hint-title={dict.metTierLabel}
                data-hint={dict.uiHints.metTier}
                data-hint-pos="top"
              >
                {dict.metTierLabel} {view.met_intel?.tier ?? 0}
              </span>
              <span
                className="badge badge-fog"
                data-hint-title={dict.metStationsLabel}
                data-hint={dict.uiHints.metStations}
                data-hint-pos="top"
              >
                {dict.metStationsLabel}: {view.met_intel?.surviving_stations ?? 0}/
                {view.met_intel?.total_stations ?? 0}
              </span>
              {view.met_intel?.air_recon_synergy && (
                <span
                  className="badge badge-green"
                  data-hint-title={dict.metReconSynergy}
                  data-hint={dict.uiHints.metReconSynergy}
                  data-hint-pos="top"
                >
                  {dict.metReconSynergy}
                </span>
              )}
            </div>
            <div style={{ fontSize: 11, color: "var(--eu-ink)" }}>
              {dict.weatherLabel}:{" "}
              <strong>
                {dict.timeOfDay[view.time_of_day ?? "Day"] ?? view.time_of_day ?? "Day"} ·{" "}
                {dict.weather[view.weather] ?? view.weather}
              </strong>{" "}
              · {dict.windLabel}:{" "}
              <strong>
                {dict.bearings[String(view.wind_dir)] ?? view.wind_dir} ({dict.windStrengthLabel} {view.wind_strength ?? 1})
              </strong>
            </div>

            {(view.detailed_forecast?.length ?? 0) > 0 ? (
              <div className="met-forecast-grid">
                {(view.detailed_forecast ?? []).slice(0, 4).map((fc) => {
                  const airClass =
                    fc.air_ops === "open"
                      ? "ok"
                      : fc.air_ops === "restricted"
                        ? "limited"
                        : "grounded";
                  return (
                    <div
                      key={fc.turn}
                      className={`met-forecast-card ${fc.confidence_pct >= 90 ? "exact" : "blurred"}`}
                    >
                      <div className="between" style={{ fontFamily: "var(--font-mono)" }}>
                        <span>
                          T+{fc.turn - view.turn} (#{fc.turn})
                        </span>
                        <span
                          style={{
                            fontSize: 10,
                            color: fc.confidence_pct >= 90 ? "var(--eu-mint)" : "var(--eu-accent)",
                          }}
                        >
                          {fc.confidence_pct}%
                        </span>
                      </div>
                      <div style={{ fontSize: 10, color: "var(--eu-muted)" }}>
                        {dict.timeOfDay[fc.time_of_day] ?? fc.time_of_day}
                      </div>
                      <div style={{ fontWeight: 700 }}>
                        {fc.weather ? (dict.weather[fc.weather] ?? fc.weather) : "—"}
                      </div>
                      {fc.alt_weather && (
                        <div style={{ fontSize: 10, color: "var(--eu-warn-ink)" }}>
                          {dict.metAltWeather}: {dict.weather[fc.alt_weather] ?? fc.alt_weather}
                        </div>
                      )}
                      {fc.wind_dir != null && (
                        <div style={{ fontSize: 10, fontFamily: "var(--font-mono)", color: "var(--eu-blue-ink)" }}>
                          {dict.windLabel}: {dict.bearings[String(fc.wind_dir)] ?? fc.wind_dir}{" "}
                          {"▮".repeat(Math.max(1, Math.min(3, fc.wind_strength ?? 1)))}
                        </div>
                      )}
                      {fc.air_ops && (
                        <div style={{ fontSize: 10 }}>
                          <span className={`met-air-dot ${airClass}`} />
                          {dict.metAirOps[fc.air_ops] ?? fc.air_ops}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div style={{ fontSize: 11, color: "var(--eu-muted)" }}>{dict.metNoData}</div>
            )}

            {(view.incoming_weather_warnings?.length ?? 0) > 0 && (
              <div className="met-warning-box">
                <div style={{ fontWeight: 700, marginBottom: 3 }}>{dict.metIncomingTitle}</div>
                {(view.incoming_weather_warnings ?? []).map((w, idx) => (
                  <div key={idx} style={{ fontFamily: "var(--font-mono)", fontSize: 10.5 }}>
                    T{w.arrival_turn} · {dict.metClusterKind[w.kind] ?? w.kind} · {w.hexes.length}{dict.hexUnit}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {view?.campaign_objective_key && (
        <div className="campaign-objective-bar" role="status">
          <span className="campaign-objective-tag">{dict.campaignObjectiveLabel}</span>
          <span className="campaign-objective-text">
            {dict.campaignObjectives[view.campaign_objective_key] ?? view.campaign_objective_key}
          </span>
        </div>
      )}

      {/* Main Split: Canvas + Command Dock */}
      <div className="battle-main">
        <div ref={canvasFrameRef} className="canvas-frame">
          {isEmergencyAlert && (
            <div className="eva-emergency-overlay" aria-hidden="true">
              <div className="eva-hazard-bar top" />
              <div className="eva-hazard-bar bottom" />
              <div className="eva-corner tl" />
              <div className="eva-corner tr" />
              <div className="eva-corner bl" />
              <div className="eva-corner br" />
              <div className="eva-emergency-stamp">
                <span className="eva-emergency-dot" />
                <span>{dict.evaEmergencyStamp}</span>
                <span className="eva-emergency-dot" />
              </div>
            </div>
          )}

          {shouldShowBattleCueOverlay(frameCue) && (
            <div className={`eva-cue-overlay cue-${frameCue}`} aria-hidden="true">
              <div className="eva-cue-corner tl" />
              <div className="eva-cue-corner tr" />
              <div className="eva-cue-corner bl" />
              <div className="eva-cue-corner br" />
              <div className="eva-cue-stamp">
                <span className="eva-cue-dot" />
                <span>
                  {frameCue === "action"
                    ? dict.evaCueOrdersStamp
                    : frameCue === "standby"
                      ? dict.evaCueStandbyStamp
                      : dict.evaCueResolvingStamp}
                </span>
                <span className="eva-cue-dot" />
              </div>
            </div>
          )}

          {halfAlert.show && secondsLeft !== null && (
            <div
              className={`countdown-half-alert${halfAlert.urgent || isEmergencyAlert ? " urgent" : ""}`}
              role="status"
              aria-live="polite"
            >
              <div className="countdown-half-stripe" />
              <div className="countdown-half-body">
                <div className="countdown-half-head">
                  <span className="countdown-half-title">{dict.countdownHalfTitle}</span>
                  <span className="countdown-half-sec">{secondsLeft}s</span>
                </div>
                <div className="countdown-half-desc">
                  {isEmergencyAlert
                    ? dict.countdownHalfInterruptDesc
                    : dict.countdownHalfPlanningDesc}
                </div>
                <div className="countdown-half-bar">
                  <div
                    className="countdown-half-bar-fill"
                    style={{ width: `${Math.round(halfAlert.ratio * 100)}%` }}
                  />
                </div>
              </div>
            </div>
          )}

          {turnWeatherBanner && (
            <TurnWeatherOverlay
              key={turnWeatherBanner.nonce}
              transition={turnWeatherBanner}
              dict={dict}
            />
          )}

          {phaseKind === "resolving" && (
            <div className="pulse-playback-hud" role="status" aria-live="polite">
              <span className="pulse-playback-label">
                <span className="pulse-playback-dot" aria-hidden="true" />
                <span>{dict.pulsePlaybackTitle}</span>
              </span>
              <div className="pulse-step-track" aria-label={`P${pulseNum}/6`}>
                {[1, 2, 3, 4, 5, 6].map((p) => (
                  <span
                    key={p}
                    className={`pulse-step-chip${p < pulseNum ? " done" : p === pulseNum ? " active" : ""}`}
                  >
                    P{p}
                  </span>
                ))}
              </div>
              <button
                type="button"
                className="pulse-ctrl-btn"
                onClick={handleTogglePlaybackSpeed}
                data-hint-title={`${playbackSpeed}×`}
                data-hint={dict.pulseSpeedHint}
                data-hint-pos="top"
              >
                {playbackSpeed}×
              </button>
              <button
                type="button"
                className="pulse-ctrl-btn skip"
                onClick={handleSkipPulsePlayback}
                data-hint-title={dict.pulseSkipBtn}
                data-hint={dict.pulseSkipHint}
                data-hint-pos="top"
              >
                {dict.pulseSkipBtn} »
              </button>
            </div>
          )}

          {view && (
            <HexCanvas
              mapWidth={view.map_width}
              mapHeight={view.map_height}
              mySide={mySide}
              objectiveHexes={view.objective_hexes}
              friendlyShips={view.friendly_ships}
              enemyShips={view.spotted_enemies}
              contactCues={view.contact_cues}
              torpedoes={view.spotted_enemy_torpedoes}
              visibleTorpedoes={visibleTorpedoes}
              flights={view.friendly_flights}
              enemyFlights={view.spotted_enemy_flights ?? []}
              airTagLabels={{
                recon: dict.airTagRecon,
                spot: dict.airTagSpot,
                cap: dict.airTagCap,
                strike: dict.airTagStrike,
                rtb: dict.airTagRtb,
              }}
              committedAirPreviews={committedAirPreviews}
              airAimDraft={airAimDraft}
              onSelectAirHex={handleSelectAirHex}
              onSelectAirEnemy={handleSelectAirEnemy}
              smokeCells={view.smoke_cells}
              starShellZones={view.star_shell_zones}
              searchlightBeams={view.searchlight_beams}
              starShellAimDraft={
                starShellAimShipId !== null && phaseKind === "planning" && !submittedWait
                  ? (() => {
                      const s = view.friendly_ships.find((f) => f.id === starShellAimShipId);
                      if (!s) return null;
                      const enhanced = Boolean(s.design.has_enhanced_illum);
                      return { shipId: s.id, range: enhanced ? 14 : 12, radius: enhanced ? 3 : 2 };
                    })()
                  : null
              }
              searchlightAimDraft={
                searchlightAim
                  ? (() => {
                      const s = view.friendly_ships.find((f) => f.id === searchlightAim.shipId);
                      if (!s) return null;
                      return {
                        shipId: s.id,
                        range: s.design.has_enhanced_illum ? 9 : 7,
                        isEmergency: searchlightAim.isEmergency,
                      };
                    })()
                  : null
              }
              plannedStarShells={
                phaseKind === "planning"
                  ? Object.entries(shipOrders)
                      .map(([sidStr, o]) => {
                        if (!o.fire_star_shell) return null;
                        const s = view.friendly_ships.find((f) => f.id === Number(sidStr));
                        if (!s) return null;
                        return {
                          shipId: s.id,
                          target: o.fire_star_shell,
                          radius: s.design.has_enhanced_illum ? 3 : 2,
                        };
                      })
                      .filter((x): x is { shipId: number; target: Hex; radius: number } => x !== null)
                  : []
              }
              plannedSearchlights={
                phaseKind === "planning"
                  ? Object.entries(shipOrders)
                      .map(([sidStr, o]) => {
                        if (o.searchlight_on !== true || o.searchlight_dir == null) return null;
                        const s = view.friendly_ships.find((f) => f.id === Number(sidStr));
                        if (!s) return null;
                        return {
                          shipId: s.id,
                          origin: s.pos,
                          dir: o.searchlight_dir,
                          range: s.design.has_enhanced_illum ? 9 : 7,
                        };
                      })
                      .filter(
                        (x): x is { shipId: number; origin: Hex; dir: number; range: number } =>
                          x !== null,
                      )
                  : []
              }
              onSelectStarShellHex={(hex) => {
                if (starShellAimShipId === null) return;
                patchOrder(starShellAimShipId, { fire_star_shell: hex });
                setStarShellAimShipId(null);
              }}
              onSelectSearchlightDir={(dir12) => {
                if (!searchlightAim) return;
                if (searchlightAim.isEmergency) {
                  setEmergencyOrders((prev) => ({
                    ...prev,
                    [searchlightAim.shipId]: { SweepSearchlight: { dir: dir12 } },
                  }));
                  setInterruptSubMode("menu");
                  setInterruptMenuShipId(null);
                } else {
                  patchOrder(searchlightAim.shipId, {
                    searchlight_on: true,
                    searchlight_dir: dir12,
                  });
                }
                setSearchlightAim(null);
              }}
              selectedShipId={phaseKind === "interrupt" ? interruptMenuShipId : selectedShipId}
              inspectedEnemyId={inspectedEnemyId}
              targetShipId={currentOrder.primary_target ?? null}
              plannedTargetsByShip={plannedTargetsByShip}
              plannedSecondaryTargetsByShip={plannedSecondaryTargetsByShip}
              targetLockLabel={dict.targetLockLabel}
              secondaryLockLabel={dict.secondaryLockLabel}
              selectedShipRangeHex={selectedGun?.max_range_hex ?? 12}
              selectedShipSecondaryRangeHex={selectedSecondaryRangeHex}
              weather={view.weather}
              windDir={view.wind_dir}
              windStrength={view.wind_strength}
              timeOfDay={view.time_of_day}
              terrainCells={view.terrain_cells}
              squallCells={view.squall_cells}
              scenarioMode={catalog.scenarios.find((s) => s.id === roomScenario)?.mode}
              incomingWeatherWarnings={view.incoming_weather_warnings}
              minimapLabel={dict.minimapTitle}
              windCompassLabel={dict.windLabel}
              minimapHint={dict.uiHints.minimapToggle}
              zoomInHint={dict.uiHints.zoomIn}
              zoomOutHint={dict.uiHints.zoomOut}
              zoomFitHint={dict.uiHints.zoomFit}
              evaTheme={evaTheme}
              interactionMode={canvasInteractionMode}
              reachableMoves={reachableMoves}
              committedMovePaths={committedMovePaths}
              committedTorpedoPreviews={committedTorpedoPreviews}
              torpedoAimOrigin={torpedoAimOrigin}
              emergencyPreviews={emergencyPreviews}
              coordDraftOverlay={coordDraftOverlay}
              committedCoordOverlays={committedCoordOverlays}
              shipLockBadges={shipLockBadges}
              highlightedTarget={highlightedTarget}
              focusHex={focusHex}
              torpedoPrediction={torpedoPrediction}
              torpedoPredictionBanner={torpedoPredictionBanner}
              salvoVfx={salvoVfx}
              hoveredEnemyEstimate={hoveredEnemyEstimate}
              renderEnemyHoverTooltip={renderEnemyHoverTooltip}
              anchoredShipPopover={anchoredShipPopover}
              zoomResetLabel={dict.zoomResetBtn}
              renderCursorTooltip={renderCursorTooltip}
              onToggleCoordShip={(shipId) => {
                setCoordDraft((prev) => {
                  if (!prev) return prev;
                  if (prev.shipIds.includes(shipId)) {
                    return { ...prev, shipIds: prev.shipIds.filter((id) => id !== shipId) };
                  }
                  if (prev.shipIds.length >= 4) return prev;
                  if (!coordDraftCandidates.some((c) => c.id === shipId)) return prev;
                  return { ...prev, shipIds: [...prev.shipIds, shipId] };
                });
              }}
              onSelectCoordEnemy={(enemyId) => {
                setCoordDraft((prev) =>
                  prev ? { ...prev, targetEnemyId: enemyId, targetHex: null } : prev,
                );
              }}
              onSelectCoordHex={(hex) => {
                setCoordDraft((prev) =>
                  prev && prev.kind === "torp_wall"
                    ? { ...prev, targetEnemyId: null, targetHex: hex }
                    : prev,
                );
              }}
              onSelectTorpedo={(torpId) => {
                setSelectedTorpedoId((prev) => (prev === torpId ? null : torpId));
                if (isTutorial) {
                  setTutorialFlags((prev) => (prev.inspectedTorpedo ? prev : { ...prev, inspectedTorpedo: true }));
                }
                const t = visibleTorpedoes.find((x) => x.id === torpId);
                if (t) setHighlightedTarget({ kind: "torpedo", id: t.id, hex: t.pos });
              }}
              onSelectShip={(sid) => {
                setInspectedEnemyId(null);
                handleSelectShip(sid);
              }}
              onSelectSecondaryEnemy={(enemyId) => {
                if (
                  selectedShip &&
                  phaseKind === "planning" &&
                  !submittedWait &&
                  selectedShip.design.hull.secondary_barrels > 0
                ) {
                  patchOrder(selectedShip.id, {
                    secondary_stance: "PriorityTarget",
                    secondary_priority_target: enemyId,
                    clear_secondary_priority_target: false,
                  });
                  setPlanningAimMode("move");
                }
              }}
              onSelectEnemy={(enemyId) => {
                if (phaseKind === "interrupt" && interruptSubMode === "shift_fire" && interruptMenuShipId !== null) {
                  setEmergencyOrders((prev) => ({ ...prev, [interruptMenuShipId]: { ShiftFire: enemyId } }));
                  setInterruptSubMode("menu");
                  setInterruptMenuShipId(null);
                  setHoveredEmergencyAction(null);
                  return;
                }
                if (selectedShip && phaseKind === "planning" && !submittedWait) {
                  patchOrder(selectedShip.id, {
                    primary_target: enemyId,
                    clear_primary_target: false,
                    cease_fire: false,
                  });
                  setInspectedEnemyId(enemyId);
                  return;
                }
                setInspectedEnemyId((prev) => (prev === enemyId ? null : enemyId));
              }}
              onSelectMoveOption={(opt) => {
                if (!selectedShip || submittedWait) return;
                patchOrder(selectedShip.id, { telegraph: opt.telegraph, turn: opt.turn });
              }}
              onConfirmTorpedoDir={(dir12) => {
                if (phaseKind === "planning" && selectedShip && !submittedWait) {
                  const pose = getPredictedLaunchPose(
                    selectedShip,
                    shipOrders[selectedShip.id],
                    torpDraftPulse,
                    view.map_width,
                    view.map_height,
                  );
                  const mounts = getShipTorpedoMounts(selectedShip);
                  const side = broadsideSideForDir12(pose.facing, dir12, false);
                  const existing: TorpedoLaunchOrder[] =
                    shipOrders[selectedShip.id]?.launch_torpedoes ?? [];

                  if (torpDraftSalvoMode === "SingleMount") {
                    const queuedMountIds = new Set(
                      existing
                        .filter((o) => (o.salvo_mode ?? "FullBroadside") === "SingleMount" && o.mount_id != null)
                        .map((o) => o.mount_id as number),
                    );
                    const explicitMount =
                      selectedTorpMountId !== null
                        ? mounts.find(
                            (m) =>
                              m.id === selectedTorpMountId &&
                              m.loaded &&
                              canMountFireDir12(m.kind, pose.facing, dir12),
                          )
                        : undefined;
                    const chosenMount =
                      explicitMount ??
                      mounts.find(
                        (m) =>
                          m.loaded &&
                          !queuedMountIds.has(m.id) &&
                          canMountFireDir12(m.kind, pose.facing, dir12),
                      ) ??
                      mounts.find(
                        (m) => m.loaded && canMountFireDir12(m.kind, pose.facing, dir12),
                      );
                    if (!chosenMount) return;

                    const filtered = existing.filter((o) => {
                      const oMode = o.salvo_mode ?? "FullBroadside";
                      if (oMode === "SingleMount" && o.mount_id === chosenMount.id) return false;
                      if (oMode === "FullBroadside") {
                        const oSide = broadsideSideForDir12(pose.facing, o.dir, false);
                        if (side !== null && oSide === side) return false;
                      }
                      return true;
                    });
                    const nextOrder: TorpedoLaunchOrder = {
                      dir: dir12,
                      mode: torpDraftMode,
                      speed_setting: torpDraftSpeed,
                      salvo_mode: "SingleMount",
                      mount_id: chosenMount.id,
                      pulse: torpDraftPulse,
                    };
                    const nextList = [...filtered, nextOrder].slice(0, Math.max(2, mounts.length));
                    patchOrder(selectedShip.id, {
                      launch_torpedo: null,
                      launch_torpedoes: nextList,
                    });
                    const nextQueuedIds = new Set(
                      nextList
                        .filter((o) => (o.salvo_mode ?? "FullBroadside") === "SingleMount" && o.mount_id != null)
                        .map((o) => o.mount_id as number),
                    );
                    const nextReady = mounts.find((m) => m.loaded && !nextQueuedIds.has(m.id));
                    setSelectedTorpMountId(nextReady ? nextReady.id : null);
                    setPlanningAimMode("move");
                    return;
                  }

                  const filtered = existing.filter((o) => {
                    const oSide = broadsideSideForDir12(pose.facing, o.dir, false);
                    return side === null || oSide !== side;
                  });
                  const nextOrder: TorpedoLaunchOrder = {
                    dir: dir12,
                    mode: torpDraftMode,
                    speed_setting: torpDraftSpeed,
                    salvo_mode: "FullBroadside",
                    mount_id: null,
                    pulse: torpDraftPulse,
                  };
                  patchOrder(selectedShip.id, {
                    launch_torpedo: null,
                    launch_torpedoes: [...filtered, nextOrder].slice(0, Math.max(2, mounts.length)),
                  });
                  setPlanningAimMode("move");
                  return;
                }
                if (phaseKind === "interrupt" && interruptMenuShipId !== null) {
                  setEmergencyOrders((prev) => ({
                    ...prev,
                    [interruptMenuShipId]: {
                      EmergencyTorpedo: {
                        dir: dir12,
                        mode: interruptTorpMode,
                        speed_setting: interruptTorpSpeed,
                      },
                    },
                  }));
                  setInterruptSubMode("menu");
                  setInterruptMenuShipId(null);
                  setHoveredEmergencyAction(null);
                }
              }}
              onCancelAimMode={() => {
                setPlanningAimMode("move");
                setAirAimKind(null);
                setStarShellAimShipId(null);
                setSearchlightAim(null);
                setCoordDraft(null);
                setInterruptSubMode("menu");
                setHoveredEmergencyAction(null);
              }}
              onClickHex={() => {
                if (selectedTorpedoId !== null) {
                  setSelectedTorpedoId(null);
                }
                if (highlightedTarget !== null) {
                  setHighlightedTarget(null);
                }
                if (inspectedEnemyId !== null) {
                  setInspectedEnemyId(null);
                }
                if (phaseKind === "interrupt" && interruptMenuShipId !== null) {
                  setInterruptMenuShipId(null);
                  setInterruptSubMode("menu");
                  setHoveredEmergencyAction(null);
                }
              }}
            />
          )}

          {/* Backgroundless Auto-Hiding Left Combat Log (Reverse Chronological, Scrollable) */}
          <div className="combat-log-anchor">
            <button
              className="combat-log-toggle"
              onClick={() => setLogPinned((p) => !p)}
              style={{ opacity: logPinned || logVisible ? 0.92 : 0.45 }}
              data-hint-title={logPinned ? dict.combatLogHide : dict.combatLogShow}
              data-hint={dict.actionHints.combatLogToggle}
              data-hint-pos="right"
            >
              {logPinned ? dict.combatLogHide : dict.combatLogShow} ({eventCount})
            </button>
            <div
              className={`combat-log-overlay ${logPinned || logVisible ? "" : "hidden"}`}
              onMouseEnter={() => setLogHovered(true)}
              onMouseLeave={() => setLogHovered(false)}
              onWheel={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
            >
              {reversedLogEvents.length === 0 ? (
                <div className="combat-log-line">{dict.combatLogEmpty}</div>
              ) : (
                reversedLogEvents.map((ev, idx) => {
                  const tone = getPulseEventTone(ev);
                  return (
                    <div
                      key={`${ev.turn}-${ev.pulse}-${reversedLogEvents.length - 1 - idx}`}
                      className={`combat-log-line${tone !== "info" ? ` tone-${tone}` : ""}`}
                    >
                      <span className="combat-log-tag">
                        [T{ev.turn}·P{ev.pulse}]
                      </span>
                      {formatPulseEvent(dict, ev, view?.friendly_ships, view?.spotted_enemies)}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Non-Modal Bottom-Left Interrupt Sync Notice */}
          {phaseKind === "interrupt" && syncMask && (
            <div
              ref={syncDockDrag.elementRef}
              className={`interrupt-dock draggable-handle${syncDockDrag.isDragging ? " dragging" : ""}`}
              style={syncDockDrag.style}
              {...syncDockDrag.handleProps}
              onMouseDown={(e) => e.stopPropagation()}
              onMouseUp={(e) => e.stopPropagation()}
            >
              <div className="row" style={{ gap: 4, marginBottom: 4 }}>
                <span className="drag-grip" aria-hidden="true">⋮⋮</span>
                <div style={{ fontWeight: 800, fontSize: 13 }}>{dict.syncMaskTitle}</div>
              </div>
              <div style={{ fontSize: 12, color: "#B7CBD8" }}>{dict.syncMaskDesc}</div>
            </div>
          )}

          {/* Non-Modal Bottom-Left Active Interrupt Dock */}
          {phaseKind === "interrupt" && !syncMask && view?.interrupt_pending_for_me && (
            <div
              ref={interruptDockDrag.elementRef}
              className={`interrupt-dock${interruptDockDrag.isDragging ? " dragging" : ""}`}
              style={interruptDockDrag.style}
              {...interruptDockDrag.handleProps}
              onMouseDown={(e) => e.stopPropagation()}
              onMouseUp={(e) => e.stopPropagation()}
            >
              <div className={`between draggable-handle${interruptDockDrag.isDragging ? " dragging" : ""}`}>
                <div className="row" style={{ gap: 6 }}>
                  <span className="drag-grip" aria-hidden="true">⋮⋮</span>
                  <strong style={{ fontSize: 13, color: "#FFE28A" }}>{dict.interruptTitle}</strong>
                  <span className={`badge ${view.interrupt_post_gunnery ? "badge-brass" : "badge-crimson"}`}>
                    {view.interrupt_post_gunnery ? dict.interruptPostGunneryTag : dict.interruptPreGunneryTag}
                  </span>
                  {secondsLeft !== null && <span className="badge badge-crimson">{secondsLeft}s</span>}
                </div>
                <span className="mono" style={{ fontSize: 11, color: "#E9D295" }}>
                  {dict.cpLabel}: {remainingAfterSpend}/{currentCp}
                </span>
              </div>

              <div className="interrupt-dock-triggers">
                {view.my_interrupt_triggers.map((t, idx) => {
                  const resolved = resolveTriggerTarget(t);
                  const isActive = Boolean(
                    resolved &&
                      highlightedTarget?.kind === resolved.kind &&
                      highlightedTarget?.id === resolved.id,
                  );
                  return (
                    <button
                      type="button"
                      key={idx}
                      className={`interrupt-trigger-pill${isActive ? " active" : ""}`}
                      onClick={() => handleClickTrigger(t)}
                      data-hint-title={formatInterruptTrigger(dict, t, view.friendly_ships)}
                      data-hint={dict.interruptLocateHint}
                      data-hint-pos="top"
                    >
                      {formatInterruptTrigger(dict, t, view.friendly_ships)}
                    </button>
                  );
                })}
              </div>

              <div style={{ fontSize: 11, color: "#E9D295", marginBottom: 3 }}>
                {dict.interruptLocateHint}
              </div>
              <div style={{ fontSize: 11.5, color: "#CBD7DF", marginBottom: 6 }}>
                {dict.interruptClickShipHint}
              </div>

              {Object.keys(emergencyOrders).length > 0 ? (
                <div className="row" style={{ marginBottom: 8, gap: 4 }}>
                  {Object.entries(emergencyOrders).map(([sidStr, act]) => {
                    const sid = Number(sidStr);
                    const sName =
                      view.friendly_ships.find((s) => s.id === sid)?.design.name ?? `#${sid}`;
                    return (
                      <span
                        key={sid}
                        className="badge badge-brass"
                        style={{ cursor: "pointer", gap: 4 }}
                        data-hint-title={dict.emergencyClearShip}
                        data-hint={dict.actionHints.emergencyClearShip}
                        data-hint-pos="top"
                        onClick={() =>
                          setEmergencyOrders((prev) => {
                            const next = { ...prev };
                            delete next[sid];
                            return next;
                          })
                        }
                      >
                        {sName}: {formatEmergencyActionLabel(dict, act)} ×
                      </span>
                    );
                  })}
                </div>
              ) : (
                <div style={{ fontSize: 11, color: "#9FB3C2", marginBottom: 8 }}>
                  {dict.interruptNoOrders}
                </div>
              )}

              <div className="row">
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() => handleSubmitInterrupt(false)}
                  data-hint-title={dict.submitInterruptBtn}
                  data-hint={dict.actionHints.submitInterruptBtn}
                  data-hint-pos="top"
                >
                  {dict.submitInterruptBtn}
                </button>
                <button
                  className="btn btn-sm"
                  onClick={() => handleSubmitInterrupt(true)}
                  data-hint-title={dict.holdOrdersBtn}
                  data-hint-tag={`0 ${dict.cpShort}`}
                  data-hint={dict.actionHints.holdOrdersBtn}
                  data-hint-pos="top"
                >
                  {dict.holdOrdersBtn}
                </button>
              </div>
            </div>
          )}

          {/* Match Finished Overlay */}
          {phaseKind === "finished" && matchResult && (
            <div className="canvas-overlay">
              <div
                ref={finishedCardDrag.elementRef}
                className={`card draggable-handle${finishedCardDrag.isDragging ? " dragging" : ""}`}
                style={{ maxWidth: 420, width: "100%", textAlign: "center", ...finishedCardDrag.style }}
                {...finishedCardDrag.handleProps}
                onMouseDown={(e) => e.stopPropagation()}
                onMouseUp={(e) => e.stopPropagation()}
              >
                <div className="row" style={{ justifyContent: "center", gap: 4, marginBottom: 8 }}>
                  <span className="drag-grip" aria-hidden="true">⋮⋮</span>
                  <h2 className="card-title" style={{ fontSize: 20, margin: 0 }}>
                    {dict.battleOverTitle}
                  </h2>
                </div>
                <div style={{ marginBottom: 10 }}>
                  <span
                    className={`badge ${
                      matchResult.winner === 0
                        ? "badge-navy"
                        : matchResult.winner === 1
                          ? "badge-crimson"
                          : "badge-fog"
                    }`}
                    style={{ fontSize: 14, padding: "4px 12px" }}
                  >
                    {matchResult.winner === 0
                      ? dict.victoryBlue
                      : matchResult.winner === 1
                        ? dict.victoryRed
                        : dict.drawResult}
                  </span>
                </div>
                <div className="mono" style={{ fontSize: 13, marginBottom: 8 }}>
                  {dict.vpLabel} {matchResult.blueVp} : {matchResult.redVp} (
                  {dict.matchEndReasons[matchResult.reason] ?? matchResult.reason})
                </div>
                {campaignVerifyBusy && (
                  <div className="badge badge-warn" style={{ marginBottom: 8, fontSize: 12 }}>
                    {dict.campaignVerifyInProgress}
                  </div>
                )}
                {campaignCleared && campaignRewards && (
                  <div className="campaign-reward-box">
                    <div className="campaign-reward-title">
                      {campaignRewards.first_clear
                        ? dict.campaignFirstClearRewardsTitle
                        : dict.campaignRepeatClearNote}
                    </div>
                    {campaignRewards.first_clear && (
                      <div className="campaign-reward-chips mono">
                        {campaignRewards.supply_awarded > 0 && (
                          <span className="badge badge-ok">
                            +{campaignRewards.supply_awarded} {dict.campaignSupplyLabel}
                          </span>
                        )}
                        {campaignRewards.tp_cap_unlocked != null && (
                          <span className="badge badge-warn">
                            {dict.campaignTpCapLabel} {campaignRewards.tp_cap_unlocked} TP
                          </span>
                        )}
                        {campaignRewards.dockyard_unlocked_now && (
                          <span className="badge badge-ok">
                            {dict.campaignDockyardUnlockedBadge}
                          </span>
                        )}
                      </div>
                    )}
                    {campaignRewards.ships_marked_damaged.length > 0 && (
                      <div className="badge badge-danger">
                        {dict.campaignDamagedAfterBattleNote}{" "}
                        {campaignRewards.ships_marked_damaged.length}
                      </div>
                    )}
                  </div>
                )}
                {campaignCleared && !campaignRewards && (
                  <div className="badge badge-green" style={{ marginBottom: 10, fontSize: 12 }}>
                    {dict.campaignVictoryUnlockedNotice}
                  </div>
                )}
                {mode === "online" && (
                  <div className="mono" style={{ fontSize: 12, color: "var(--eu-muted)", marginBottom: 12 }}>
                    {dict.eloDeltaLabel}:{" "}
                    {matchResult.eloDelta >= 0 ? `+${matchResult.eloDelta}` : matchResult.eloDelta}
                  </div>
                )}
                <div className="row" style={{ justifyContent: "center", flexWrap: "wrap" }}>
                  {campaignNextStage && onLaunchCampaignNext && (
                    <button
                      className="btn btn-primary"
                      onClick={() => onLaunchCampaignNext(campaignNextStage)}
                    >
                      {dict.campaignNextStageBtn}
                    </button>
                  )}
                  {matchResult.matchId && (
                    <button
                      className="btn btn-primary"
                      onClick={() => onOpenReplay(matchResult.matchId!)}
                    >
                      {dict.watchReplayBtn}
                    </button>
                  )}
                  {mode === "local" && (
                    <button className="btn btn-primary" onClick={exportLocalReplay}>
                      {dict.exportReplayBtn}
                    </button>
                  )}
                  <button className="btn btn-navy" onClick={onExit}>
                    {localConfig?.campaignStageId
                      ? dict.campaignReturnBtn
                      : dict.returnLobbyBtn}
                  </button>
                </div>
              </div>
            </div>
          )}

          {commsQueue.length > 0 && (() => {
            const activeComms = commsQueue[0];
            return (
              <div className="campaign-comms-modal-backdrop" role="dialog" aria-modal="true">
                <div className="campaign-comms-modal" data-tone={activeComms.tone}>
                  <div className="campaign-comms-head">
                    <span>{dict.campaignCommsLabel}</span>
                    <span>
                      T{activeComms.turn}
                      {activeComms.pulse > 0 ? ` · P${activeComms.pulse}` : ""}
                    </span>
                  </div>
                  <div className="campaign-comms-speaker">
                    {dict.campaignSpeakers[activeComms.speaker_key] ?? activeComms.speaker_key}
                  </div>
                  <p className="campaign-comms-body">
                    {dict.campaignDialogues[activeComms.text_key] ?? activeComms.text_key}
                  </p>
                  <div className="campaign-comms-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={handleAcknowledgeCommsModal}
                    >
                      {dict.campaignCommsAckBtn}
                    </button>
                  </div>
                </div>
              </div>
            );
          })()}

          {isTutorial && (
            <TutorialOverlay
              dict={dict}
              boundsRef={canvasFrameRef}
              activeStepIdx={tutorialStepIdx}
              completedSteps={tutorialCompletedSteps}
              collapsed={tutorialCollapsed}
              onSelectStep={setTutorialStepIdx}
              onToggleCollapse={() => setTutorialCollapsed((c) => !c)}
              onReset={handleResetTutorial}
              onFocusRecommendedClass={handleFocusTutorialClass}
            />
          )}

          {/* Floating Coordinated Action Planner Bar */}
          {phaseKind === "planning" && !submittedWait && coordDraft && view && (() => {
            const availCp = Math.max(
              0,
              (view.cp ?? 0) - coordActions.reduce((acc, a) => acc + coordActionCost(a), 0),
            );
            const selectedShips = coordDraft.shipIds
              .map((id) => view.friendly_ships.find((s) => s.id === id))
              .filter((s): s is NonNullable<typeof s> => Boolean(s && s.alive && !s.disengaged));
            const targetEnemy = coordDraft.targetEnemyId != null
              ? view.spotted_enemies.find((e) => e.id === coordDraft.targetEnemyId) ?? null
              : null;
            const chainOk =
              selectedShips.length < 2 ||
              areShipsChainConnected(selectedShips, COORD_CHAIN_MAX_DIST);
            const outOfRangeNames =
              coordDraft.kind === "conc_fire" && targetEnemy
                ? selectedShips
                    .filter((s) => {
                      const maxRange =
                        catalog.guns.find((g) => g.id === s.design.main_gun_id)?.max_range_hex ?? 0;
                      return hexDistance(s.pos, targetEnemy.pos) > maxRange;
                    })
                    .map((s) => s.design.name)
                : [];
            const hasTarget =
              coordDraft.kind === "conc_fire"
                ? Boolean(targetEnemy)
                : Boolean(targetEnemy || coordDraft.targetHex);
            const hasOutOfArc =
              coordDraft.kind === "torp_wall" && coordDraftWallPreviews.some((p) => !p.inArc);
            const canConfirm =
              availCp >= 2 &&
              selectedShips.length >= 2 &&
              selectedShips.length <= 4 &&
              chainOk &&
              hasTarget &&
              outOfRangeNames.length === 0;
            const targetLabel = targetEnemy
              ? `${dict.shipClasses[targetEnemy.ship_class] ?? targetEnemy.ship_class} #${targetEnemy.id}`
              : coordDraft.targetHex
                ? (() => {
                    const off = hexToOffset(coordDraft.targetHex);
                    return `(${off.col},${off.row})`;
                  })()
                : null;
            const accent = coordDraft.kind === "conc_fire" ? "#FFD166" : "#5CE8CE";
            return (
              <div
                ref={coordBarDrag.elementRef}
                className={`torp-tactical-bar${coordBarDrag.isDragging ? " dragging" : ""}`}
                style={{
                  ...coordBarDrag.style,
                  borderColor: accent,
                  maxWidth: "min(680px, calc(100% - 20px))",
                }}
                {...coordBarDrag.handleProps}
                onMouseDown={(e) => e.stopPropagation()}
                onMouseUp={(e) => e.stopPropagation()}
              >
                <span className="drag-grip draggable-handle" aria-hidden="true">⋮⋮</span>
                <div className="torp-tactical-group" style={{ gap: 6 }}>
                  <strong style={{ color: accent, fontSize: 11.5, whiteSpace: "nowrap" }}>
                    {coordDraft.kind === "conc_fire" ? dict.coordConcFire : dict.coordTorpWall} (2 CP)
                  </strong>
                  <span style={{ fontSize: 10.5, color: "#CBD7DF" }}>
                    {selectedShips.length}/4
                  </span>
                </div>
                <div className="torp-tactical-group" style={{ flexWrap: "wrap", gap: 3 }}>
                  {selectedShips.length === 0 && (
                    <span style={{ fontSize: 10.5, color: "#9FB3C2" }}>
                      {dict.coordPlannerSelectShips}
                    </span>
                  )}
                  {selectedShips.map((s) => (
                    <span
                      key={s.id}
                      className="torp-slot-badge"
                      style={{
                        background: coordDraft.kind === "conc_fire" ? "rgba(255,209,102,0.18)" : "rgba(92,232,206,0.18)",
                        color: accent,
                      }}
                    >
                      {s.design.name}
                      <button
                        type="button"
                        style={{
                          background: "none",
                          border: "none",
                          color: accent,
                          cursor: "pointer",
                          padding: 0,
                          fontSize: 11,
                        }}
                        onClick={() =>
                          setCoordDraft((prev) =>
                            prev ? { ...prev, shipIds: prev.shipIds.filter((id) => id !== s.id) } : prev,
                          )
                        }
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
                {coordDraft.kind === "torp_wall" && (
                  <>
                    <div className="torp-tactical-group">
                      {[1, 2, 3, 4, 5, 6].map((p) => (
                        <button
                          key={p}
                          type="button"
                          className={`btn btn-sm ${coordDraft.pulse === p ? "btn-primary" : ""}`}
                          style={{ padding: "2px 5px", fontSize: 10.5 }}
                          data-hint-title={`${dict.torpPulseLabel} P${p}`}
                          data-hint={dict.actionHints.torpPulse.replace("{pulse}", String(p))}
                          data-hint-pos="top"
                          onClick={() =>
                            setCoordDraft((prev) => (prev ? { ...prev, pulse: p } : prev))
                          }
                        >
                          P{p}
                        </button>
                      ))}
                    </div>
                    <div className="torp-tactical-group">
                      {(["Standard", "HighSpeed"] as const).map((sp) => (
                        <button
                          key={sp}
                          type="button"
                          className={`btn btn-sm ${coordDraft.speedSetting === sp ? "btn-navy" : ""}`}
                          style={{ padding: "2px 6px", fontSize: 10.5 }}
                          data-hint-title={dict.torpSpeed[sp]}
                          data-hint={dict.actionHints.torpSpeedSettings[sp]}
                          data-hint-pos="top"
                          onClick={() =>
                            setCoordDraft((prev) => (prev ? { ...prev, speedSetting: sp } : prev))
                          }
                        >
                          {dict.torpSpeed[sp]}
                        </button>
                      ))}
                    </div>
                  </>
                )}
                <div className="torp-tactical-group" style={{ fontSize: 10.5, gap: 4 }}>
                  {targetLabel ? (
                    <span style={{ color: "#E2E8F0", fontWeight: 700 }}>
                      ◎ {targetLabel}
                    </span>
                  ) : (
                    <span style={{ color: "#9FB3C2" }}>
                      {dict.coordPlannerSelectTarget}
                      {coordDraft.kind === "torp_wall" ? ` · ${dict.coordPlannerAreaHint}` : ""}
                    </span>
                  )}
                </div>
                {!chainOk && (
                  <span style={{ fontSize: 10, color: "#FF8A7A", fontWeight: 700, display: "inline-flex", alignItems: "center", gap: 3 }}>
                    <PixelIcon name="warn" size={10} /> {dict.coordPlannerChainWarn}
                  </span>
                )}
                {outOfRangeNames.length > 0 && (
                  <span style={{ fontSize: 10, color: "#FF8A7A", fontWeight: 700, display: "inline-flex", alignItems: "center", gap: 3 }}>
                    <PixelIcon name="warn" size={10} /> {outOfRangeNames.join(", ")}
                  </span>
                )}
                {hasOutOfArc && (
                  <span style={{ fontSize: 10, color: "#FF8A7A", fontWeight: 700, display: "inline-flex", alignItems: "center", gap: 3 }}>
                    <PixelIcon name="warn" size={10} /> {dict.coordPlannerOutOfArc}
                  </span>
                )}
                <div className="torp-tactical-group" style={{ gap: 4 }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={!canConfirm}
                    data-hint-title={dict.coordPlannerConfirmBtn}
                    data-hint-tag={`2 ${dict.cpShort}`}
                    data-hint={dict.actionHints.coordConfirmBtn}
                    data-hint-pos="top"
                    onClick={() => {
                      const action: CoordinatedAction =
                        coordDraft.kind === "conc_fire"
                          ? {
                              ConcentratedFire: {
                                ship_ids: selectedShips.map((s) => s.id),
                                target_ship_id: targetEnemy!.id,
                              },
                            }
                          : {
                              TorpedoWall: {
                                ship_ids: selectedShips.map((s) => s.id),
                                target_ship_id: targetEnemy ? targetEnemy.id : null,
                                target_hex: targetEnemy ? null : coordDraft.targetHex,
                                pulse: coordDraft.pulse,
                                speed_setting: coordDraft.speedSetting,
                              },
                            };
                      setCoordActions((prev) => [...prev, action]);
                      if (isTutorial) {
                        setTutorialFlags((prev) =>
                          prev.touchedCoord ? prev : { ...prev, touchedCoord: true },
                        );
                      }
                      setCoordDraft(null);
                    }}
                  >
                    {dict.coordPlannerConfirmBtn}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-hint-title={dict.coordPlannerCancelBtn}
                    data-hint={dict.actionHints.coordCancelBtn}
                    data-hint-pos="top"
                    onClick={() => setCoordDraft(null)}
                  >
                    {dict.coordPlannerCancelBtn}
                  </button>
                </div>
              </div>
            );
          })()}

          {/* Compact Bottom Tactical Torpedo Control Bar anchored inside canvas-frame */}
          {phaseKind === "planning" &&
            !coordDraft &&
            selectedShip &&
            !lockedWallShips.has(selectedShip.id) &&
            findShipTorpedoDef(selectedShip, catalog) && (() => {
            const mounts = getShipTorpedoMounts(selectedShip);
            const queued = currentOrder.launch_torpedoes ?? [];
            const readyCount = mounts.filter((m) => m.loaded).length;
            const fullBroadsideQueued = queued.filter(
              (o) => (o.salvo_mode ?? "FullBroadside") === "FullBroadside",
            );
            return (
              <div
                ref={torpBarDrag.elementRef}
                className={`torp-tactical-bar${torpBarDrag.isDragging ? " dragging" : ""}`}
                style={torpBarDrag.style}
                {...torpBarDrag.handleProps}
                onMouseDown={(e) => e.stopPropagation()}
                onMouseUp={(e) => e.stopPropagation()}
              >
                <span className="drag-grip draggable-handle" aria-hidden="true">⋮⋮</span>
                <div className="torp-tactical-group">
                  <button
                    className={`btn btn-sm ${planningAimMode === "torpedo" ? "btn-primary" : "btn-navy"}`}
                    disabled={submittedWait || readyCount === 0}
                    data-hint-title={dict.torpAimBtn}
                    data-hint={dict.actionHints.torpAimBtn}
                    data-hint-pos="top"
                    onClick={() => setPlanningAimMode((m) => (m === "torpedo" ? "move" : "torpedo"))}
                  >
                    {planningAimMode === "torpedo" ? dict.cancel : dict.torpAimBtn}
                  </button>
                </div>
                <div className="torp-tactical-group">
                  {(["SingleMount", "FullBroadside"] as const).map((sm) => (
                    <button
                      key={sm}
                      className={`btn btn-sm ${torpDraftSalvoMode === sm ? "btn-primary" : ""}`}
                      style={{ padding: "2px 6px", fontSize: 10.5 }}
                      data-hint-title={dict.torpSalvoMode[sm]}
                      data-hint={dict.actionHints.torpSalvoModes[sm]}
                      data-hint-pos="top"
                      onClick={() => {
                        setTorpDraftSalvoMode(sm);
                        if (sm === "FullBroadside") setSelectedTorpMountId(null);
                      }}
                    >
                      {dict.torpSalvoMode[sm]}
                    </button>
                  ))}
                </div>
                <div className="torp-tactical-group">
                  {(["Narrow", "Wide"] as const).map((m) => (
                    <button
                      key={m}
                      className={`btn btn-sm ${torpDraftMode === m ? "btn-primary" : ""}`}
                      style={{ padding: "2px 6px", fontSize: 10.5 }}
                      data-hint-title={dict.torpMode[m]}
                      data-hint={dict.actionHints.torpSpreadModes[m]}
                      data-hint-pos="top"
                      onClick={() => setTorpDraftMode(m)}
                    >
                      {dict.torpMode[m]}
                    </button>
                  ))}
                </div>
                <div className="torp-tactical-group">
                  {(["Standard", "HighSpeed"] as const).map((sp) => (
                    <button
                      key={sp}
                      className={`btn btn-sm ${torpDraftSpeed === sp ? "btn-navy" : ""}`}
                      style={{ padding: "2px 6px", fontSize: 10.5 }}
                      data-hint-title={dict.torpSpeed[sp]}
                      data-hint={dict.actionHints.torpSpeedSettings[sp]}
                      data-hint-pos="top"
                      onClick={() => setTorpDraftSpeed(sp)}
                    >
                      {dict.torpSpeed[sp]}
                    </button>
                  ))}
                </div>
                <div className="torp-tactical-group">
                  {[1, 2, 3, 4, 5, 6].map((p) => (
                    <button
                      key={p}
                      className={`btn btn-sm ${torpDraftPulse === p ? "btn-navy" : ""}`}
                      style={{ padding: "2px 5px", fontSize: 10.5 }}
                      data-hint-title={`${dict.torpPulseLabel} P${p}`}
                      data-hint={dict.actionHints.torpPulse.replace("{pulse}", String(p))}
                      data-hint-pos="top"
                      onClick={() => setTorpDraftPulse(p)}
                    >
                      P{p}
                    </button>
                  ))}
                </div>
                {torpDraftSalvoMode === "FullBroadside" && fullBroadsideQueued.map((tord, idx) => {
                  const side = broadsideSideForDir12(selectedShip.facing, tord.dir, false);
                  const sideLbl = side === "Port" ? dict.torpPortSlot : side === "Starboard" ? dict.torpStbdSlot : "";
                  return (
                    <span key={`${tord.dir}-${idx}`} className="torp-slot-badge">
                      {sideLbl ? `${sideLbl}:` : ""}
                      {dict.bearings12[String(tord.dir)] ?? String(tord.dir)}·P{tord.pulse}
                      <button
                        style={{ background: "none", border: "none", color: "#FFE28A", cursor: "pointer", padding: 0, fontSize: 11 }}
                        onClick={() =>
                          patchOrder(selectedShip.id, {
                            launch_torpedoes: queued.filter((o) => o !== tord),
                          })
                        }
                      >
                        ×
                      </button>
                    </span>
                  );
                })}
                {queued.length > 0 && (
                  <button
                    className="btn btn-sm btn-danger"
                    style={{ padding: "2px 6px", fontSize: 10.5 }}
                    data-hint-title={dict.torpClearBtn}
                    data-hint={dict.actionHints.torpClearBtn}
                    data-hint-pos="top"
                    onClick={() => {
                      setSelectedTorpMountId(null);
                      patchOrder(selectedShip.id, { launch_torpedoes: [] });
                    }}
                  >
                    {dict.torpClearBtn}
                  </button>
                )}
                {renderGroupedTorpedoMounts(selectedShip, queued, "bar")}
              </div>
            );
          })()}
        </div>

        {/* Right Command Dock (Combat Log moved to left transparent overlay) */}
        <aside className="side-dock">
          <div className="side-dock-scroll">
          {/* Friendly Ship Roster */}
          <div className="card" style={{ padding: 10 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {(view?.friendly_ships ?? [])
                .filter((s) => s.alive && !s.disengaged)
                .map((s) => {
                  const isSel =
                    phaseKind === "interrupt"
                      ? s.id === interruptMenuShipId
                      : s.id === selectedShipId;
                  const queuedEmerg = emergencyOrders[s.id];
                  const hasMoveOrder = Boolean(shipOrders[s.id]?.telegraph || (shipOrders[s.id]?.turn && shipOrders[s.id]?.turn !== "None"));
                  return (
                    <div
                      key={s.id}
                      onClick={() => handleSelectShip(s.id)}
                      data-hint-title={`${s.design.name} (${s.design.hull.ship_class})`}
                      data-hint={dict.uiHints.shipRoster}
                      data-hint-pos="left"
                      style={{
                        padding: "5px 8px",
                        border: `1px solid ${isSel ? "var(--eu-accent)" : "var(--eu-border-soft)"}`,
                        background: isSel ? "var(--eu-accent-soft)" : "var(--eu-surface-2)",
                        boxShadow: isSel ? "var(--eu-glow)" : undefined,
                        color: "var(--eu-ink)",
                        cursor: "pointer",
                        fontSize: 12,
                      }}
                    >
                      <div className="between" style={{ gap: 6 }}>
                        <div className="row" style={{ gap: 6, minWidth: 0 }}>
                          <ShipPixelPortrait
                            hull={s.design.hull}
                            variant="thumbnail"
                            faction={s.is_merchant ? "merchant" : s.side === 0 ? "blue" : "red"}
                            flagship={s.is_flagship}
                            fireStacks={s.fire_stacks}
                            floodingSeverity={s.flooding_severity}
                          />
                          <strong
                            style={{
                              whiteSpace: "nowrap",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                            }}
                          >
                            {s.design.name}
                          </strong>
                        </div>
                        <div className="row" style={{ gap: 4, flexShrink: 0 }}>
                          {phaseKind === "interrupt" && queuedEmerg && (
                            <span className="badge badge-crimson" style={{ fontSize: 9 }}>!</span>
                          )}
                          {phaseKind === "planning" && hasMoveOrder && (
                            <span className="badge badge-green" style={{ fontSize: 9 }}>
                              <PixelIcon name="check" size={9} />
                            </span>
                          )}
                          <span className="mono">{s.design.hull.ship_class}</span>
                        </div>
                      </div>
                      <div className="hp-bar" style={{ marginTop: 3 }}>
                        <div
                          className="hp-fill-struct"
                          style={{
                            width: `${Math.round((s.structure / Math.max(1, s.max_structure)) * 100)}%`,
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>

          {inspectedEnemy && (
            <EnemyOpticalRecognitionCard
              enemy={inspectedEnemy}
              dict={dict}
              catalog={catalog}
              faction={mySide === 0 ? "red" : "blue"}
              onClose={() => setInspectedEnemyId(null)}
            />
          )}

          {/* Selected Ship Order Controls */}
          <div className="card" style={{ padding: 10 }}>
            <h4 className="card-title" style={{ marginBottom: 8 }}>{dict.selectedShipTitle}</h4>
            {!selectedShip ? (
              <div style={{ fontSize: 12, color: "var(--eu-muted)" }}>{dict.noShipSelected}</div>
            ) : (
              <div style={{ fontSize: 12 }}>
                <ShipPixelHullPreview
                  ship={selectedShip}
                  dict={dict}
                  secondaryStanceOverride={
                    currentOrder.secondary_stance ?? selectedShip.secondary_stance ?? "Auto"
                  }
                  ceaseFireOverride={
                    currentOrder.cease_fire !== undefined
                      ? Boolean(currentOrder.cease_fire)
                      : Boolean(selectedShip.cease_fire_active)
                  }
                  onToggleTorpedoAim={
                    phaseKind === "planning" &&
                    !submittedWait &&
                    !selectedShip.is_merchant &&
                    !lockedDcShips.has(selectedShip.id) &&
                    Boolean(findShipTorpedoDef(selectedShip, catalog))
                      ? () =>
                          setPlanningAimMode((m) => (m === "torpedo" ? "move" : "torpedo"))
                      : undefined
                  }
                  onCycleSecondaryStance={
                    phaseKind === "planning" &&
                    !submittedWait &&
                    !selectedShip.is_merchant &&
                    !lockedDcShips.has(selectedShip.id) &&
                    selectedShip.design.hull.secondary_barrels > 0
                      ? () => {
                          const cur: SecondaryStance =
                            currentOrder.secondary_stance ??
                            selectedShip.secondary_stance ??
                            "Auto";
                          const next: SecondaryStance =
                            cur === "Auto"
                              ? "PriorityTarget"
                              : cur === "PriorityTarget"
                                ? "HoldFire"
                                : "Auto";
                          patchOrder(selectedShip.id, { secondary_stance: next });
                        }
                      : undefined
                  }
                />

                {(() => {
                  const sealedLoss = Math.max(0, selectedShip.sealed_buoyancy_loss ?? 0);
                  const effMaxBuoy = Math.round(
                    Math.max(selectedShip.max_buoyancy * 0.2, selectedShip.max_buoyancy - sealedLoss),
                  );
                  const fireZones = selectedShip.fire_zones ?? [false, false, false, false];
                  const activeFires = fireZones
                    .map((b, i) => (b ? dict.fireZoneNames[i] : null))
                    .filter((x): x is string => Boolean(x));
                  const hasPills =
                    activeFires.length > 0 ||
                    (selectedShip.boiler_rooms_destroyed ?? 0) > 0 ||
                    (selectedShip.shafts_damaged ?? 0) > 0 ||
                    Boolean(selectedShip.bow_trim_penalty) ||
                    Boolean(selectedShip.design.has_radar_fc) ||
                    Boolean(selectedShip.design.has_aa_director) ||
                    Boolean(selectedShip.design.has_torpedo_director) ||
                    Boolean(selectedShip.design.has_elite_dc) ||
                    Boolean(selectedShip.design.has_aux_steering);
                  return (
                    <div style={{ marginBottom: 8 }}>
                      <div className="mono" style={{ color: "var(--eu-muted)" }}>
                        {dict.structureLabel}: {Math.round(selectedShip.structure)}/{selectedShip.max_structure} ·{" "}
                        {dict.buoyancyLabel}: {Math.round(selectedShip.buoyancy)}/{effMaxBuoy}
                        {sealedLoss >= 1 && (
                          <span style={{ color: "var(--eu-muted)", fontSize: 10.5 }}>
                            {" "}({dict.sealedLossLabel}: -{Math.round(sealedLoss)})
                          </span>
                        )}
                        <br />
                        {dict.fireFloodLabel}: {selectedShip.fire_stacks}/{selectedShip.flooding_severity.toFixed(1)} ·{" "}
                        {dict.ammoLabel}: {selectedShip.torpedo_salvos_left}/{selectedShip.smoke_charges_left}
                      </div>
                      {hasPills && (
                        <div className="row" style={{ gap: 4, flexWrap: "wrap", marginTop: 4 }}>
                          {activeFires.map((zoneLabel) => (
                            <span
                              key={zoneLabel}
                              className="badge badge-crimson"
                              data-hint-title={`${zoneLabel} ${dict.zoneBurningTag}`}
                              data-hint={dict.uiHints.damageFire}
                              data-hint-pos="left"
                              style={{ fontSize: 9.5, padding: "1px 5px" }}
                            >
                              🔥 {zoneLabel} {dict.zoneBurningTag}
                            </span>
                          ))}
                          {(selectedShip.boiler_rooms_destroyed ?? 0) > 0 && (
                            <span
                              className="badge badge-crimson"
                              data-hint-title={dict.crits.BoilerRoomDestroyed}
                              data-hint={dict.uiHints.damageBoiler}
                              data-hint-pos="left"
                              style={{ fontSize: 9.5, padding: "1px 5px" }}
                            >
                              {dict.crits.BoilerRoomDestroyed} ×{selectedShip.boiler_rooms_destroyed}
                            </span>
                          )}
                          {(selectedShip.shafts_damaged ?? 0) > 0 && (
                            <span
                              className="badge badge-crimson"
                              data-hint-title={dict.crits.PropellerShaftHit}
                              data-hint={dict.uiHints.damageShaft}
                              data-hint-pos="left"
                              style={{ fontSize: 9.5, padding: "1px 5px" }}
                            >
                              {dict.crits.PropellerShaftHit} ×{selectedShip.shafts_damaged}
                            </span>
                          )}
                          {selectedShip.bow_trim_penalty && (
                            <span
                              className="badge badge-brass"
                              data-hint-title={`${dict.hullZonesShort.Bow} -Turn`}
                              data-hint={dict.uiHints.damageBowTrim}
                              data-hint-pos="left"
                              style={{ fontSize: 9.5, padding: "1px 5px" }}
                            >
                              {dict.hullZonesShort.Bow} -Turn
                            </span>
                          )}
                          {selectedShip.design.has_radar_fc && (
                            <span className="badge badge-navy" style={{ fontSize: 9.5, padding: "1px 5px" }}>
                              {dict.equipment.radar_fc}
                            </span>
                          )}
                          {selectedShip.design.has_aa_director && (
                            <span className="badge badge-navy" style={{ fontSize: 9.5, padding: "1px 5px" }}>
                              {dict.equipment.aa_director}
                            </span>
                          )}
                          {selectedShip.design.has_torpedo_director && (
                            <span
                              className="badge badge-brass"
                              style={{ fontSize: 9.5, padding: "1px 5px" }}
                              data-hint-title={dict.equipment.shimakaze_torp_director}
                              data-hint={dict.actionHints.equipment.shimakaze_torp_director}
                              data-hint-pos="left"
                            >
                              {dict.equipment.shimakaze_torp_director}
                            </span>
                          )}
                          {selectedShip.design.has_elite_dc && (
                            <span className="badge badge-navy" style={{ fontSize: 9.5, padding: "1px 5px" }}>
                              {dict.equipment.elite_dc}
                            </span>
                          )}
                          {selectedShip.design.has_aux_steering && (
                            <span className="badge badge-navy" style={{ fontSize: 9.5, padding: "1px 5px" }}>
                              {dict.equipment.aux_steering}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {phaseKind === "planning" && (
                  <div
                    style={{
                      fontSize: 11,
                      color: "var(--eu-ink)",
                      background: "var(--eu-accent-soft)",
                      padding: "4px 7px",
                      marginBottom: 8,
                      borderLeft: "2px solid var(--eu-accent)",
                    }}
                  >
                    {planningAimMode === "torpedo"
                      ? dict.torpAimingHint
                      : planningAimMode === "secondary_target"
                        ? dict.secondaryHint
                        : dict.moveHint}
                  </div>
                )}

                {lockedDcShips.has(selectedShip.id) && (
                  <div
                    style={{
                      fontSize: 10.5,
                      color: "var(--eu-alert-ink)",
                      background: "var(--eu-alert-soft)",
                      borderLeft: "2px solid var(--eu-alert)",
                      padding: "3px 6px",
                      marginBottom: 6,
                    }}
                  >
                    {dict.coordLockDc}
                  </div>
                )}
                {lockedConcShips.has(selectedShip.id) && (
                  <div
                    style={{
                      fontSize: 10.5,
                      color: "var(--eu-warn-ink)",
                      background: "var(--eu-accent-soft)",
                      borderLeft: "2px solid var(--eu-accent)",
                      padding: "3px 6px",
                      marginBottom: 6,
                    }}
                  >
                    {dict.coordLockConc}
                  </div>
                )}
                {lockedWallShips.has(selectedShip.id) && (
                  <div
                    style={{
                      fontSize: 10.5,
                      color: "var(--eu-mint)",
                      background: "var(--eu-mint-soft)",
                      borderLeft: "2px solid var(--eu-mint)",
                      padding: "3px 6px",
                      marginBottom: 6,
                    }}
                  >
                    {dict.coordLockWall}
                  </div>
                )}

                {(() => {
                  const canEditMove = phaseKind === "planning" && !submittedWait;
                  const dcLockedShip = lockedDcShips.has(selectedShip.id);
                  const dcForcedHalf =
                    dcLockedShip &&
                    (selectedShip.telegraph === "Full" || selectedShip.telegraph === "Flank");
                  const rawTele = currentOrder.telegraph ?? selectedShip.telegraph;
                  const shownTele: Telegraph =
                    dcLockedShip && (rawTele === "Full" || rawTele === "Flank")
                      ? "Half"
                      : rawTele;
                  const effTele = dcForcedHalf
                    ? "Half"
                    : stepTelegraph(
                        selectedShip.telegraph,
                        shownTele,
                        planningMaxDelta(selectedShip),
                      );
                  const effSpd = telegraphSpeedHex(effTele, effectiveMaxSpeed(selectedShip));
                  const turnAllowedNow = canTurnNow(selectedShip, effTele, effSpd);
                  const dcPriorityField = (
                    <div
                      className="field"
                      data-hint-title={dict.dcPriorityLabel}
                      data-hint={buildSelectHint(
                        dict.actionHints.dcPriorityHeader,
                        ["Balanced", "Flooding", "Fire", "PropulsionAndFc"] as const,
                        (currentOrder.dc_priority ?? selectedShip.dc_priority) as DcPriority,
                        dict.dcPriority,
                        dict.actionHints.dcPriorityOptions,
                      )}
                      data-hint-pos="left"
                    >
                      <label className="label">{dict.dcPriorityLabel}</label>
                      <select
                        className="select"
                        disabled={!canEditMove}
                        value={currentOrder.dc_priority ?? selectedShip.dc_priority}
                        onChange={(e) =>
                          patchOrder(selectedShip.id, { dc_priority: e.target.value as DcPriority })
                        }
                      >
                        {(["Balanced", "Flooding", "Fire", "PropulsionAndFc"] as const).map((p) => (
                          <option key={p} value={p}>{dict.dcPriority[p]}</option>
                        ))}
                      </select>
                    </div>
                  );
                  return (
                    <>
                      <div className="grid-2">
                        <div
                          className="field"
                          data-hint-title={dict.telegraphLabel}
                          data-hint={buildSelectHint(
                            dict.actionHints.telegraphHeader,
                            ["Stop", "Slow", "Half", "Full", "Flank"] as const,
                            shownTele,
                            dict.telegraph,
                            dict.actionHints.telegraphOptions,
                          )}
                          data-hint-pos="left"
                        >
                          <label className="label">{dict.telegraphLabel}</label>
                          <select
                            className="select"
                            disabled={!canEditMove}
                            value={shownTele}
                            onChange={(e) => patchOrder(selectedShip.id, { telegraph: e.target.value as Telegraph })}
                          >
                            {(["Stop", "Slow", "Half", "Full", "Flank"] as const).map((t) => {
                              const optDisabled = dcForcedHalf
                                ? t !== "Half"
                                : stepTelegraph(
                                    selectedShip.telegraph,
                                    t,
                                    planningMaxDelta(selectedShip),
                                  ) !== t ||
                                  (dcLockedShip && (t === "Full" || t === "Flank"));
                              return (
                                <option key={t} value={t} disabled={optDisabled}>
                                  {dict.telegraph[t]}
                                </option>
                              );
                            })}
                          </select>
                        </div>
                        <div
                          className="field"
                          data-hint-title={dict.turnCmdLabel}
                          data-hint={buildSelectHint(
                            dict.actionHints.turnHeader,
                            ["None", "Left", "Right"] as const,
                            (currentOrder.turn ?? "None") as TurnCmd,
                            dict.turnCmd,
                            dict.actionHints.turnOptions,
                          )}
                          data-hint-pos="left"
                        >
                          <label className="label">{dict.turnCmdLabel}</label>
                          <select
                            className="select"
                            disabled={!canEditMove}
                            value={currentOrder.turn ?? "None"}
                            onChange={(e) => patchOrder(selectedShip.id, { turn: e.target.value as TurnCmd })}
                          >
                            {(["None", "Left", "Right"] as const).map((t) => (
                              <option
                                key={t}
                                value={t}
                                disabled={t !== "None" && !turnAllowedNow}
                              >
                                {dict.turnCmd[t]}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {selectedShip.is_merchant ? (
                        dcPriorityField
                      ) : (
                        <>
                          <div
                            className="field"
                            data-hint-title={dict.primaryTargetLabel}
                            data-hint={dict.actionHints.primaryTarget}
                            data-hint-pos="left"
                          >
                            <label className="label">{dict.primaryTargetLabel}</label>
                            <select
                              className="select"
                              disabled={dcLockedShip || lockedConcShips.has(selectedShip.id)}
                              value={
                                currentOrder.primary_target !== undefined && currentOrder.primary_target !== null
                                  ? currentOrder.primary_target
                                  : currentOrder.clear_primary_target
                                    ? ""
                                    : (selectedShip.primary_target ?? "")
                              }
                              onChange={(e) => {
                                const val = e.target.value ? Number(e.target.value) : null;
                                patchOrder(
                                  selectedShip.id,
                                  val !== null
                                    ? { primary_target: val, clear_primary_target: false, cease_fire: false }
                                    : { primary_target: null, clear_primary_target: true },
                                );
                              }}
                            >
                              <option value="">{dict.noneOption}</option>
                              {(view?.spotted_enemies ?? []).map((en) => (
                                <option key={en.id} value={en.id}>
                                  {dict.shipClasses[en.ship_class] ?? en.ship_class} #{en.id}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="grid-2">
                            <div
                              className="field"
                              data-hint-title={dict.shellPrefLabel}
                              data-hint={buildSelectHint(
                                dict.actionHints.shellPrefHeader,
                                ["Auto", "PreferAP", "PreferHE"] as const,
                                (currentOrder.shell_pref ?? selectedShip.shell_pref) as ShellPreference,
                                dict.shellPref,
                                dict.actionHints.shellPrefOptions,
                              )}
                              data-hint-pos="left"
                            >
                              <label className="label">{dict.shellPrefLabel}</label>
                              <select
                                className="select"
                                value={currentOrder.shell_pref ?? selectedShip.shell_pref}
                                onChange={(e) =>
                                  patchOrder(selectedShip.id, { shell_pref: e.target.value as ShellPreference })
                                }
                              >
                                {(["Auto", "PreferAP", "PreferHE"] as const).map((p) => (
                                  <option key={p} value={p}>{dict.shellPref[p]}</option>
                                ))}
                              </select>
                            </div>
                            {dcPriorityField}
                          </div>

                          <div className="row" style={{ marginBottom: 8 }}>
                            <label
                              className="row"
                              style={{ cursor: "pointer" }}
                              data-hint-title={dict.ceaseFireLabel}
                              data-hint={dict.actionHints.ceaseFire}
                              data-hint-pos="left"
                            >
                              <input
                                type="checkbox"
                                disabled={dcLockedShip || lockedConcShips.has(selectedShip.id)}
                                checked={
                                  dcLockedShip
                                    ? true
                                    : lockedConcShips.has(selectedShip.id)
                                      ? false
                                      : currentOrder.cease_fire !== undefined
                                        ? Boolean(currentOrder.cease_fire)
                                        : Boolean(selectedShip.cease_fire_active)
                                }
                                onChange={(e) => patchOrder(selectedShip.id, { cease_fire: e.target.checked })}
                              />
                              {dict.ceaseFireLabel}
                            </label>
                            <label
                              className="row"
                              style={{ cursor: "pointer" }}
                              data-hint-title={dict.emitSmokeLabel}
                              data-hint-tag={`${selectedShip.smoke_charges_left}`}
                              data-hint={dict.actionHints.emitSmoke}
                              data-hint-pos="left"
                            >
                              <input
                                type="checkbox"
                                checked={Boolean(currentOrder.emit_smoke)}
                                disabled={selectedShip.smoke_charges_left <= 0 || dcLockedShip}
                                onChange={(e) => patchOrder(selectedShip.id, { emit_smoke: e.target.checked })}
                              />
                              {dict.emitSmokeLabel}
                            </label>
                          </div>
                        </>
                      )}
                    </>
                  );
                })()}

                {!selectedShip.is_merchant && (() => {
                  const mainTurrets = getShipMainTurrets(selectedShip);
                  const secState = getShipSecondaryState(selectedShip);
                  const activeSecStance: SecondaryStance =
                    currentOrder.secondary_stance ?? selectedShip.secondary_stance ?? "Auto";
                  const activeSecTarget =
                    currentOrder.secondary_priority_target !== undefined &&
                    currentOrder.secondary_priority_target !== null
                      ? currentOrder.secondary_priority_target
                      : currentOrder.clear_secondary_priority_target
                        ? null
                        : (selectedShip.secondary_priority_target ?? null);
                  const canEdit = phaseKind === "planning" && !submittedWait;
                  if (mainTurrets.length === 0 && selectedShip.design.hull.secondary_barrels <= 0) {
                    return null;
                  }

                  return (
                    <div
                      style={{
                        borderTop: "1px solid var(--eu-border-soft)",
                        paddingTop: 8,
                        marginBottom: 8,
                      }}
                    >
                      {mainTurrets.length > 0 && (
                        <div style={{ marginBottom: 6 }}>
                          <div style={{ fontSize: 10.5, fontWeight: 700, color: "var(--eu-muted)", marginBottom: 3 }}>
                            {dict.mainTurretsLabel} ({mainTurrets.filter((t) => (t.status ?? "Operational") === "Operational").length}/{mainTurrets.length})
                          </div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 3 }}>
                            {mainTurrets.map((t, idx) => {
                              const statusObj = t.status ?? "Operational";
                              const isDestroyed = statusObj === "Destroyed";
                              const isJammed = typeof statusObj === "object" && "Jammed" in statusObj;
                              const travPulses = t.traverse_pulses_left ?? 0;
                              const isTrav = !isDestroyed && !isJammed && travPulses > 0;
                              const cls = isDestroyed
                                ? "destroyed"
                                : isJammed
                                  ? "jammed"
                                  : isTrav
                                    ? "traversing"
                                    : "ready";
                              const stateLbl = isDestroyed
                                ? dict.turretStates.Destroyed ?? "Destroyed"
                                : isJammed
                                  ? `${dict.turretStates.Jammed ?? "Jammed"} (${statusObj.Jammed.turns_left}T)`
                                  : isTrav
                                    ? `${dict.turretStates.Traversing ?? "Traversing"} (${travPulses}P)`
                                    : dict.turretStates.Operational ?? "Operational";
                              const mountLbl = dict.turretMounts[t.mount] ?? t.mount;
                              const suffix = isJammed
                                ? `·${statusObj.Jammed.turns_left}T`
                                : isTrav
                                  ? `·${travPulses}P`
                                  : "";
                              return (
                                <span
                                  key={`${t.label}-${idx}`}
                                  className={`turret-chip ${cls}`}
                                  data-hint-title={`${t.label}×${t.barrels} · ${mountLbl}`}
                                  data-hint-tag={stateLbl}
                                  data-hint={dict.actionHints.turretChip}
                                  data-hint-pos="left"
                                >
                                  {t.label}×{t.barrels}
                                  {suffix}
                                </span>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {selectedShip.design.hull.secondary_barrels > 0 && (
                        <div
                          style={{
                            borderTop: "1px dashed var(--eu-border-soft)",
                            paddingTop: 6,
                            marginTop: 6,
                          }}
                        >
                          <div className="between" style={{ marginBottom: 4 }}>
                            <span style={{ fontSize: 11, fontWeight: 700, color: "var(--eu-accent)" }}>
                              {dict.secondaryBatteryLabel}
                            </span>
                            <span className="mono" style={{ fontSize: 10.5, color: "var(--eu-muted)" }}>
                              {dict.torpPortSlot} {secState.port.operational}/{secState.port.total_barrels} ·{" "}
                              {dict.torpStbdSlot} {secState.starboard.operational}/{secState.starboard.total_barrels}
                            </span>
                          </div>

                          <div className="fc-toggle-row">
                            <span style={{ fontSize: 10.5, color: "var(--eu-muted)", marginRight: 2 }}>
                              {dict.secondaryStanceLabel}:
                            </span>
                            {(["Auto", "PriorityTarget", "HoldFire"] as const).map((stance) => (
                              <button
                                key={stance}
                                type="button"
                                className={`btn btn-sm ${activeSecStance === stance ? "btn-primary" : "btn-navy"}`}
                                style={{ padding: "1px 6px", fontSize: 10 }}
                                data-hint-title={dict.secondaryStances[stance] ?? stance}
                                data-hint={dict.actionHints.secondaryStances[stance]}
                                data-hint-pos="left"
                                disabled={!canEdit || lockedDcShips.has(selectedShip.id)}
                                onClick={() =>
                                  patchOrder(selectedShip.id, { secondary_stance: stance })
                                }
                              >
                                {dict.secondaryStances[stance] ?? stance}
                              </button>
                            ))}
                          </div>

                          <div className="row" style={{ gap: 4, marginBottom: 3, alignItems: "center" }}>
                            <select
                              className="select"
                              style={{ flex: 1, fontSize: 11, padding: "2px 4px" }}
                              data-hint-title={dict.secondaryTargetLabel}
                              data-hint={dict.actionHints.secondaryTarget}
                              data-hint-pos="left"
                              disabled={!canEdit || lockedDcShips.has(selectedShip.id)}
                              value={activeSecTarget ?? ""}
                              onChange={(e) => {
                                const val = e.target.value ? Number(e.target.value) : null;
                                patchOrder(
                                  selectedShip.id,
                                  val !== null
                                    ? {
                                        secondary_priority_target: val,
                                        clear_secondary_priority_target: false,
                                        secondary_stance: "PriorityTarget" as SecondaryStance,
                                      }
                                    : {
                                        secondary_priority_target: null,
                                        clear_secondary_priority_target: true,
                                        ...(activeSecStance === "PriorityTarget"
                                          ? { secondary_stance: "Auto" as SecondaryStance }
                                          : {}),
                                      },
                                );
                              }}
                            >
                              <option value="">{dict.noneOption}</option>
                              {(view?.spotted_enemies ?? []).map((en) => (
                                <option key={en.id} value={en.id}>
                                  {dict.shipClasses[en.ship_class] ?? en.ship_class} #{en.id}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              className={`btn btn-sm ${planningAimMode === "secondary_target" ? "btn-primary" : "btn-navy"}`}
                              style={{ fontSize: 10.5, padding: "2px 6px", whiteSpace: "nowrap" }}
                              data-hint-title={dict.secondaryPickBtn}
                              data-hint={dict.actionHints.secondaryPickBtn}
                              data-hint-pos="left"
                              disabled={!canEdit || lockedDcShips.has(selectedShip.id)}
                              onClick={() =>
                                setPlanningAimMode((m) =>
                                  m === "secondary_target" ? "move" : "secondary_target",
                                )
                              }
                            >
                              {dict.secondaryPickBtn}
                            </button>
                          </div>

                          <div style={{ fontSize: 10, color: "var(--eu-muted)", lineHeight: 1.3 }}>
                            {dict.secondaryHint}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}

                {selectedShip && !selectedShip.is_merchant && findShipTorpedoDef(selectedShip, catalog) && (() => {
                  const mounts = getShipTorpedoMounts(selectedShip);
                  const queued = currentOrder.launch_torpedoes ?? [];
                  const readyCount = mounts.filter((m) => m.loaded).length;
                  return (
                    <div
                      style={{
                        borderTop: "1px solid var(--eu-border-soft)",
                        paddingTop: 8,
                        marginBottom: 8,
                      }}
                    >
                      <div className="between" style={{ marginBottom: 4 }}>
                        <span style={{ fontSize: 11, fontWeight: 700, color: "var(--eu-accent)" }}>
                          {dict.torpMountsLabel} ({readyCount}/{mounts.length})
                        </span>
                        <button
                          className={`btn btn-sm ${planningAimMode === "torpedo" ? "btn-primary" : "btn-navy"}`}
                          data-hint-title={dict.torpAimBtn}
                          data-hint={dict.actionHints.torpAimBtn}
                          data-hint-pos="left"
                          disabled={
                            phaseKind !== "planning" ||
                            submittedWait ||
                            readyCount === 0 ||
                            lockedDcShips.has(selectedShip.id) ||
                            lockedWallShips.has(selectedShip.id)
                          }
                          onClick={() =>
                            setPlanningAimMode((m) => (m === "torpedo" ? "move" : "torpedo"))
                          }
                        >
                          {dict.torpAimBtn}
                        </button>
                      </div>
                      <div style={{ fontSize: 10, color: "var(--eu-muted)", marginBottom: 5 }}>
                        {dict.torpMultiHint}
                      </div>
                      {renderGroupedTorpedoMounts(selectedShip, queued, "panel")}
                    </div>
                  );
                })()}

                {/* Floatplane Catapult Panel & Early Carrier Flight Deck/Hangar Panel */}
                {view && selectedShip && !selectedShip.is_merchant && (() => {
                  const isCv = selectedShip.design.hull.ship_class === "CV";
                  const myShipFlights = view.friendly_flights.filter(
                    (f) => f.active && f.home_ship_id === selectedShip.id,
                  );
                  const fpRearming = selectedShip.rearming_floatplanes ?? [];
                  const hasFloatplaneCap =
                    !isCv && (selectedShip.design.floatplanes > 0 || myShipFlights.length > 0 || fpRearming.length > 0);
                  if (!isCv && !hasFloatplaneCap) return null;

                  const canEdit = phaseKind === "planning" && !submittedWait;
                  const queued = getQueuedAirMissions(currentOrder);
                  const missionTag = (m: AirMission): string => {
                    if (m === "ReturnToCarrier") return dict.airTagRtb;
                    if ("SectorRecon" in m) return dict.airTagRecon;
                    if ("ArtillerySpotting" in m) return dict.airTagSpot;
                    if ("FighterIntercept" in m) return dict.airTagCap;
                    return dict.airTagStrike;
                  };
                  const missionTitle = (m: AirMission): string => {
                    if (m === "ReturnToCarrier") return dict.airTagRtb;
                    if ("SectorRecon" in m) return `${dict.airMissionRecon} (${m.SectorRecon.center.q},${m.SectorRecon.center.r})`;
                    if ("ArtillerySpotting" in m) {
                      const en = view.spotted_enemies.find((e) => e.id === m.ArtillerySpotting.target_ship_id);
                      const enLabel = en ? `${dict.shipClasses[en.ship_class] ?? en.ship_class} #${en.id}` : `#${m.ArtillerySpotting.target_ship_id}`;
                      const benShip = view.friendly_ships.find((s) => s.id === (m.ArtillerySpotting.spot_for_ship_id ?? selectedShip.id));
                      return `${dict.airMissionSpotting} → ${enLabel}${benShip ? ` (${benShip.design.name})` : ""}`;
                    }
                    if ("FighterIntercept" in m) {
                      const escId = m.FighterIntercept.escort_ship_id;
                      if (escId != null) {
                        const escShip = view.friendly_ships.find((s) => s.id === escId);
                        const escLabel = escShip ? escShip.design.name : `#${escId}`;
                        return interpolate(dict.airMissionCapEscort, { ship: escLabel });
                      }
                      return `${dict.airMissionCap} (${m.FighterIntercept.center.q},${m.FighterIntercept.center.r})`;
                    }
                    const en = view.spotted_enemies.find((e) => e.id === m.TorpedoHarassment.target_ship_id);
                    const enLabel = en ? `${dict.shipClasses[en.ship_class] ?? en.ship_class} #${en.id}` : `#${m.TorpedoHarassment.target_ship_id}`;
                    return `${dict.airMissionStrike} → ${enLabel}`;
                  };
                  const removeQueuedAt = (idx: number) => {
                    const next = queued.filter((_, i) => i !== idx);
                    patchOrder(selectedShip.id, { launch_air_missions: next, launch_air: null });
                  };
                  const formatAirborne = (f: (typeof myShipFlights)[number]) =>
                    dict.airborneChip
                      .replace("{id}", String(f.id))
                      .replace("{tag}", missionTag(f.mission))
                      .replace("{turns}", String(f.endurance_turns))
                      .replace("{hp}", String(f.strength))
                      .replace("{max}", String(f.max_strength ?? (f.is_floatplane ? 2 : 3)));

                  if (!isCv) {
                    const catapultCap = getShipCatapults(selectedShip);
                    const availFp = Math.max(0, selectedShip.floatplanes_left - queued.length);
                    const fpReconReasons = evaluateFloatplaneBlockReasons({
                      ship: selectedShip,
                      weather: view.weather,
                      timeOfDay: view.time_of_day,
                      canEdit,
                      dcLocked: lockedDcShips.has(selectedShip.id),
                      queuedCount: queued.length,
                      spottedEnemyCount: view.spotted_enemies.length,
                      mission: "recon",
                    });
                    const fpSpotReasons = evaluateFloatplaneBlockReasons({
                      ship: selectedShip,
                      weather: view.weather,
                      timeOfDay: view.time_of_day,
                      canEdit,
                      dcLocked: lockedDcShips.has(selectedShip.id),
                      queuedCount: queued.length,
                      spottedEnemyCount: view.spotted_enemies.length,
                      mission: "spotting",
                    });
                    const fpOpBlocks = fpReconReasons.filter((r) => r !== "not_planning");
                    const fpReconBlockedText =
                      fpReconReasons.length > 0
                        ? fpReconReasons.map((r) => formatAirReason(r, selectedShip)).join(" / ")
                        : "";
                    const fpSpotBlockedText =
                      fpSpotReasons.length > 0
                        ? fpSpotReasons.map((r) => formatAirReason(r, selectedShip)).join(" / ")
                        : "";
                    const aimingFp = airAimKind === "fp_recon" || airAimKind === "fp_spot";
                    return (
                      <div
                        style={{
                          borderTop: "1px solid var(--eu-border-soft)",
                          paddingTop: 8,
                          marginBottom: 8,
                        }}
                      >
                        <div className="between" style={{ marginBottom: 4, gap: 6 }}>
                          <span
                            style={{ fontSize: 11, fontWeight: 700, color: "var(--eu-accent)", cursor: "help" }}
                            data-hint-title={dict.aircraftTypeNames.floatplane}
                            data-hint={dict.aircraftTypeEffects.floatplane}
                            data-hint-pos="left"
                          >
                            {dict.floatplanePanelTitle}
                          </span>
                          <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                            <span
                              className="mono"
                              data-hint-title={dict.floatplanePanelTitle}
                              data-hint={dict.actionHints.floatplaneCatapult}
                              data-hint-pos="left"
                              style={{
                                fontSize: 10,
                                fontWeight: 700,
                                padding: "1px 5px",
                                borderRadius: 0,
                                background:
                                  queued.length >= catapultCap && catapultCap > 0
                                    ? "var(--eu-mint-soft)"
                                    : "var(--eu-surface-2)",
                                color: "var(--eu-ink)",
                                border: "1px solid var(--eu-border-soft)",
                              }}
                            >
                              {dict.catapultCapBadge
                                .replace("{used}", String(queued.length))
                                .replace("{cap}", String(catapultCap))}
                            </span>
                            <span
                              className="mono"
                              data-hint-title={dict.aircraftTypeNames.floatplane}
                              data-hint={dict.aircraftTypeEffects.floatplane}
                              data-hint-pos="left"
                              style={{ fontSize: 10, color: "var(--eu-muted)", cursor: "help" }}
                            >
                              <PixelIcon name="plane" size={10} /> {availFp}/{selectedShip.design.floatplanes}
                            </span>
                          </div>
                        </div>

                        {(myShipFlights.length > 0 || fpRearming.length > 0) && (
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 3, marginBottom: 5 }}>
                            {myShipFlights.map((f) => (
                              <span
                                key={f.id}
                                className="mono"
                                data-hint-title={dict.aircraftTypeNames.floatplane}
                                data-hint={`${dict.aircraftTypeEffects.floatplane}\n${dict.uiHints.airborneChip}`}
                                data-hint-pos="left"
                                style={{
                                  fontSize: 9.5,
                                  padding: "1px 5px",
                                  borderRadius: 0,
                                  background: "var(--eu-surface-3)",
                                  border: "1px solid var(--eu-border-soft)",
                                  color: f.mission === "ReturnToCarrier" ? "var(--eu-muted)" : "var(--eu-blue-ink)",
                                }}
                              >
                                {formatAirborne(f)}
                              </span>
                            ))}
                            {fpRearming.map((rem, idx) => (
                              <span
                                key={`fp-rearm-${idx}`}
                                className="mono"
                                data-hint-title={dict.aircraftTypeNames.floatplane}
                                data-hint={`${dict.aircraftTypeEffects.floatplane}\n${dict.uiHints.rearmingChip}`}
                                data-hint-pos="left"
                                style={{
                                  fontSize: 9.5,
                                  padding: "1px 5px",
                                  borderRadius: 0,
                                  background: "var(--eu-accent-soft)",
                                  color: "var(--eu-warn-ink)",
                                  border: "1px solid var(--eu-accent)",
                                }}
                              >
                                {dict.airRearmingChip.replace("{turns}", String(rem))}
                              </span>
                            ))}
                          </div>
                        )}

                        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                          <span
                            className="hint-btn-wrap"
                            data-hint-title={dict.airMissionRecon}
                            data-hint-tag={fpReconReasons.length > 0 ? dict.airUnavailableTag : undefined}
                            data-hint={
                              fpReconReasons.length > 0
                                ? `${dict.actionHints.airRecon}\n⚠ ${dict.airBlockedPrefix}${fpReconBlockedText}`
                                : dict.actionHints.airRecon
                            }
                            data-hint-pos="left"
                          >
                            <button
                              className={`btn btn-sm ${airAimKind === "fp_recon" ? "btn-primary" : ""}`}
                              disabled={fpReconReasons.length > 0}
                              onClick={() => {
                                setPlanningAimMode("move");
                                setAirAimKind((k) => (k === "fp_recon" ? null : "fp_recon"));
                              }}
                            >
                              {dict.airMissionRecon}
                            </button>
                          </span>
                          <span
                            className="hint-btn-wrap"
                            data-hint-title={dict.airMissionSpotting}
                            data-hint-tag={fpSpotReasons.length > 0 ? dict.airUnavailableTag : undefined}
                            data-hint={
                              fpSpotReasons.length > 0
                                ? `${dict.actionHints.airSpotting}\n⚠ ${dict.airBlockedPrefix}${fpSpotBlockedText}`
                                : dict.actionHints.airSpotting
                            }
                            data-hint-pos="left"
                          >
                            <button
                              className={`btn btn-sm ${airAimKind === "fp_spot" ? "btn-primary" : ""}`}
                              disabled={fpSpotReasons.length > 0}
                              onClick={() => {
                                setPlanningAimMode("move");
                                setAirAimKind((k) => (k === "fp_spot" ? null : "fp_spot"));
                              }}
                            >
                              {dict.airMissionSpotting}
                            </button>
                          </span>
                        </div>

                        {fpOpBlocks.length > 0 && (
                          <div className="air-block-banner" role="status">
                            <PixelIcon name="warn" size={10} /> {dict.airBlockedPrefix}
                            {fpOpBlocks.map((r) => formatAirReason(r, selectedShip)).join(" · ")}
                          </div>
                        )}

                        {aimingFp && (
                          <div
                            style={{
                              marginTop: 4,
                              padding: "3px 6px",
                              borderRadius: 0,
                              background: "var(--eu-blue-soft)",
                              border: "1px solid var(--eu-blue)",
                              fontSize: 10,
                              color: "var(--eu-blue-ink)",
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: 4,
                            }}
                          >
                            <span>{airAimKind === "fp_recon" ? dict.airAimPromptHex : dict.airAimPromptEnemy}</span>
                            <button className="btn btn-sm" style={{ padding: "0 5px", fontSize: 9.5 }} onClick={() => setAirAimKind(null)}>
                              {dict.cancel}
                            </button>
                          </div>
                        )}

                        {queued.length > 0 && (
                          <div style={{ marginTop: 5 }}>
                            <div style={{ fontSize: 9.5, fontWeight: 700, color: "var(--eu-muted)", marginBottom: 2 }}>
                              {dict.airQueuedHeader}
                            </div>
                            <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                              {queued.map((m, idx) => (
                                <div
                                  key={`fp-q-${idx}`}
                                  className="between"
                                  style={{
                                    fontSize: 10,
                                    background: "var(--eu-surface-2)",
                                    border: "1px solid var(--eu-border-soft)",
                                    borderRadius: 0,
                                    color: "var(--eu-ink)",
                                    padding: "2px 6px",
                                  }}
                                >
                                  <span>{missionTitle(m)}</span>
                                  <button
                                    className="btn btn-sm"
                                    data-hint-title={dict.cancel}
                                    data-hint={dict.actionHints.airCancel}
                                    data-hint-pos="left"
                                    style={{ padding: "0 5px", fontSize: 10 }}
                                    disabled={!canEdit}
                                    onClick={() => removeQueuedAt(idx)}
                                  >
                                    ×
                                  </button>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                        <div style={{ fontSize: 9.5, color: "#6A8292", marginTop: 3 }}>{dict.airLockNotice}</div>
                      </div>
                    );
                  }

                  // Early Carrier Flight Deck & Hangar Panel
                  const deck = evaluateCarrierFlightDeck(
                    selectedShip,
                    currentOrder,
                    view.weather,
                    view.time_of_day,
                  );
                  const cvDcLocked = lockedDcShips.has(selectedShip.id);
                  const cvReconReasons = evaluateCarrierMissionBlockReasons({
                    ship: selectedShip,
                    order: currentOrder,
                    weather: view.weather,
                    timeOfDay: view.time_of_day,
                    canEdit,
                    dcLocked: cvDcLocked,
                    spottedEnemyCount: view.spotted_enemies.length,
                    mission: "recon",
                  });
                  const cvSpotReasons = evaluateCarrierMissionBlockReasons({
                    ship: selectedShip,
                    order: currentOrder,
                    weather: view.weather,
                    timeOfDay: view.time_of_day,
                    canEdit,
                    dcLocked: cvDcLocked,
                    spottedEnemyCount: view.spotted_enemies.length,
                    mission: "spotting",
                  });
                  const cvCapReasons = evaluateCarrierMissionBlockReasons({
                    ship: selectedShip,
                    order: currentOrder,
                    weather: view.weather,
                    timeOfDay: view.time_of_day,
                    canEdit,
                    dcLocked: cvDcLocked,
                    spottedEnemyCount: view.spotted_enemies.length,
                    mission: "cap",
                  });
                  const cvStrikeReasons = evaluateCarrierMissionBlockReasons({
                    ship: selectedShip,
                    order: currentOrder,
                    weather: view.weather,
                    timeOfDay: view.time_of_day,
                    canEdit,
                    dcLocked: cvDcLocked,
                    spottedEnemyCount: view.spotted_enemies.length,
                    mission: "strike",
                  });
                  const cvOpBlocks = Array.from(
                    new Set(
                      cvReconReasons.filter((r) => r !== "not_planning" && r !== "no_aircraft"),
                    ),
                  );
                  const cvTorpOnlyBlocks = cvStrikeReasons.filter(
                    (r) => r === "twilight_torpedo" || r === "weather_rain_torpedo",
                  );
                  const queuedMission = queued[0] ?? null;
                  const queuedKind =
                    queuedMission && typeof queuedMission === "object"
                      ? "FighterIntercept" in queuedMission
                        ? "Fighter"
                        : "TorpedoHarassment" in queuedMission
                          ? "Torpedo"
                          : "Recon"
                      : null;
                  const readyRecon = Math.max(0, selectedShip.recon_flights_left - (queuedKind === "Recon" ? 1 : 0));
                  const readyFighter = Math.max(0, selectedShip.fighter_flights_left - (queuedKind === "Fighter" ? 1 : 0));
                  const readyTorpedo = Math.max(0, selectedShip.torpedo_flights_left - (queuedKind === "Torpedo" ? 1 : 0));
                  const rearmRecon = selectedShip.rearming_flights.filter(([k]) => k === "Recon").map(([, t]) => t);
                  const rearmFighter = selectedShip.rearming_flights.filter(([k]) => k === "Fighter").map(([, t]) => t);
                  const rearmTorpedo = selectedShip.rearming_flights.filter(([k]) => k === "Torpedo").map(([, t]) => t);
                  const aliveFriendly = view.friendly_ships.filter((s) => s.alive && !s.disengaged && !s.is_merchant);
                  const currentBenId = resolveCvBeneficiaryId(selectedShip.id);
                  const aimingCv = Boolean(airAimKind && airAimKind.startsWith("cv_"));

                  const checklist: Array<{ ok: boolean; label: string; hint: string; failReason?: AviationBlockReason }> = [
                    {
                      ok: deck.deckIntact,
                      label: dict.cvCheckDeck,
                      hint: dict.uiHints.cvCheckDeck,
                      failReason: "flight_deck_damaged",
                    },
                    {
                      ok: deck.speedOk,
                      label: dict.cvCheckSpeed,
                      hint: dict.uiHints.cvCheckSpeed,
                      failReason: "cv_speed",
                    },
                    {
                      ok: deck.courseStraight,
                      label: dict.cvCheckCourse,
                      hint: dict.uiHints.cvCheckCourse,
                      failReason: "cv_turning",
                    },
                    {
                      ok: deck.fireAndSmokeOk,
                      label: dict.cvCheckFireSmoke,
                      hint: dict.uiHints.cvCheckFireSmoke,
                      failReason: "cv_fire_or_smoke",
                    },
                    {
                      ok: deck.weatherReconCapOk,
                      label: dict.cvCheckWeather,
                      hint: dict.uiHints.cvCheckWeather,
                      failReason:
                        view.time_of_day === "Night" || view.weather === "Night"
                          ? "night"
                          : view.weather === "DenseFog"
                            ? "weather_dense_fog"
                            : "weather_rough",
                    },
                  ];

                  const squadrons = [
                    {
                      kind: "Recon" as const,
                      label: dict.cvHangarRecon,
                      ready: readyRecon,
                      rearm: rearmRecon,
                      air: myShipFlights.filter((f) => f.kind === "Recon"),
                    },
                    {
                      kind: "Fighter" as const,
                      label: dict.cvHangarFighter,
                      ready: readyFighter,
                      rearm: rearmFighter,
                      air: myShipFlights.filter((f) => f.kind === "Fighter"),
                    },
                    {
                      kind: "Torpedo" as const,
                      label: dict.cvHangarTorpedo,
                      ready: readyTorpedo,
                      rearm: rearmTorpedo,
                      air: myShipFlights.filter((f) => f.kind === "Torpedo"),
                    },
                  ];

                  const renderCvBtn = (
                    kind: "cv_recon" | "cv_spot" | "cv_cap" | "cv_strike",
                    label: string,
                    baseHint: string,
                    reasons: AviationBlockReason[],
                  ) => (
                    <span
                      className="hint-btn-wrap"
                      data-hint-title={label}
                      data-hint-tag={reasons.length > 0 ? dict.airUnavailableTag : undefined}
                      data-hint={
                        reasons.length > 0
                          ? `${baseHint}\n⚠ ${dict.airBlockedPrefix}${reasons.map((r) => formatAirReason(r, selectedShip)).join(" / ")}`
                          : baseHint
                      }
                      data-hint-pos="left"
                    >
                      <button
                        className={`btn btn-sm ${airAimKind === kind ? "btn-primary" : ""}`}
                        disabled={reasons.length > 0}
                        onClick={() => {
                          setPlanningAimMode("move");
                          setAirAimKind((k) => (k === kind ? null : kind));
                        }}
                      >
                        {label}
                      </button>
                    </span>
                  );

                  return (
                    <div
                      style={{
                        borderTop: "1px solid var(--eu-border-soft)",
                        paddingTop: 8,
                        marginBottom: 8,
                      }}
                    >
                      <div className="between" style={{ marginBottom: 4, gap: 6 }}>
                        <span style={{ fontSize: 11, fontWeight: 700, color: "var(--eu-accent)" }}>
                          {dict.cvPanelTitle}
                        </span>
                        <span
                          data-hint-title={dict.cvPanelTitle}
                          data-hint={
                            cvOpBlocks.length > 0
                              ? `${dict.actionHints.cvDeckStatus}\n⚠ ${dict.airBlockedPrefix}${cvOpBlocks.map((r) => formatAirReason(r, selectedShip)).join(" / ")}`
                              : dict.actionHints.cvDeckStatus
                          }
                          data-hint-pos="left"
                          style={{
                            fontSize: 9.5,
                            fontWeight: 700,
                            padding: "1px 6px",
                            borderRadius: 0,
                            background: deck.canLaunchAny && !cvDcLocked ? "var(--eu-mint-soft)" : "var(--eu-alert-soft)",
                            color: deck.canLaunchAny && !cvDcLocked ? "var(--eu-mint)" : "var(--eu-alert-ink)",
                            border: `1px solid ${deck.canLaunchAny && !cvDcLocked ? "var(--eu-mint)" : "var(--eu-alert)"}`,
                          }}
                        >
                          {deck.canLaunchAny && !cvDcLocked
                            ? deck.launchPulse && deck.launchPulse > 1
                              ? interpolate(dict.cvLaunchDeferred, { pulse: deck.launchPulse })
                              : dict.cvDeckReady
                            : dict.cvDeckBlocked}
                        </span>
                      </div>

                      {/* 5-pill omnidirectional flight deck checklist */}
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 3, marginBottom: 6 }}>
                        {checklist.map((item) => (
                          <span
                            key={item.label}
                            data-hint-title={item.label}
                            data-hint={
                              !item.ok && item.failReason
                                ? `${item.hint}\n⚠ ${formatAirReason(item.failReason, selectedShip)}`
                                : item.hint
                            }
                            data-hint-pos="left"
                            style={{
                              fontSize: 9.5,
                              padding: "1px 5px",
                              borderRadius: 0,
                              background: item.ok ? "var(--eu-mint-soft)" : "var(--eu-alert-soft)",
                              color: item.ok ? "var(--eu-mint)" : "var(--eu-alert-ink)",
                              border: `1px solid ${item.ok ? "var(--eu-mint)" : "var(--eu-alert)"}`,
                            }}
                          >
                            <PixelIcon name={item.ok ? "check" : "cross"} size={9} /> {item.label}
                          </span>
                        ))}
                      </div>

                      {/* Hangar 3-squadron card */}
                      <div
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          gap: 3,
                          background: "var(--eu-surface-2)",
                          border: "1px solid var(--eu-border-soft)",
                          borderRadius: 0,
                          padding: "4px 6px",
                          marginBottom: 6,
                        }}
                      >
                        {squadrons.map((sq) => {
                          const typeKey =
                            sq.kind === "Fighter"
                              ? "cv_fighter"
                              : sq.kind === "Torpedo"
                                ? "cv_torpedo"
                                : "cv_recon";
                          return (
                            <div key={sq.kind} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 4, fontSize: 10 }}>
                              <span
                                style={{ fontWeight: 700, color: "var(--eu-accent)", minWidth: 52, cursor: "help" }}
                                data-hint-title={dict.aircraftTypeNames[typeKey]}
                                data-hint={dict.aircraftTypeEffects[typeKey]}
                                data-hint-pos="left"
                              >
                                {sq.label}
                              </span>
                              <span className="mono" style={{ color: sq.ready > 0 ? "var(--eu-mint)" : "var(--eu-muted)" }}>
                                ×{sq.ready}
                              </span>
                              {sq.air.map((f) => (
                                <span
                                  key={f.id}
                                  className="mono"
                                  data-hint-title={dict.aircraftTypeNames[typeKey]}
                                  data-hint={`${dict.aircraftTypeEffects[typeKey]}\n${dict.uiHints.airborneChip}`}
                                  data-hint-pos="left"
                                  style={{
                                    fontSize: 9,
                                    padding: "0 4px",
                                    borderRadius: 0,
                                    background: "var(--eu-surface-3)",
                                    border: "1px solid var(--eu-border-soft)",
                                    color: f.mission === "ReturnToCarrier" ? "var(--eu-muted)" : "var(--eu-blue-ink)",
                                  }}
                                >
                                  #{f.id} {f.endurance_turns}T {f.strength}/{f.max_strength ?? 3}
                                </span>
                              ))}
                              {sq.rearm.map((rem, idx) => (
                                <span
                                  key={`${sq.kind}-rearm-${idx}`}
                                  className="mono"
                                  data-hint-title={dict.aircraftTypeNames[typeKey]}
                                  data-hint={`${dict.aircraftTypeEffects[typeKey]}\n${dict.uiHints.rearmingChip}`}
                                  data-hint-pos="left"
                                  style={{
                                    fontSize: 9,
                                    padding: "0 4px",
                                    borderRadius: 0,
                                    background: "var(--eu-accent-soft)",
                                    border: "1px solid var(--eu-accent)",
                                    color: "var(--eu-warn-ink)",
                                  }}
                                >
                                  {dict.airRearmingChip.replace("{turns}", String(rem))}
                                </span>
                              ))}
                            </div>
                          );
                        })}
                      </div>

                      {/* Beneficiary selector for CV Artillery Spotting */}
                      <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
                        <label style={{ fontSize: 10, fontWeight: 700, color: "var(--eu-muted)", whiteSpace: "nowrap" }}>
                          {dict.cvSpotForLabel}
                        </label>
                        <select
                          className="input"
                          data-hint-title={dict.cvSpotForLabel}
                          data-hint={dict.actionHints.cvSpotBeneficiary}
                          data-hint-pos="left"
                          style={{ fontSize: 10.5, padding: "2px 4px", flex: 1 }}
                          disabled={!canEdit}
                          value={currentBenId}
                          onChange={(e) =>
                            setCvSpotBeneficiaryByShip((prev) => ({
                              ...prev,
                              [selectedShip.id]: Number(e.target.value),
                            }))
                          }
                        >
                          {aliveFriendly.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.is_flagship ? "★ " : ""}
                              {s.design.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* 4 map-aiming launch buttons (max 1 flight/turn) */}
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                        {renderCvBtn("cv_recon", dict.airMissionRecon, dict.actionHints.airRecon, cvReconReasons)}
                        {renderCvBtn("cv_spot", dict.airMissionSpotting, dict.actionHints.airSpotting, cvSpotReasons)}
                        {renderCvBtn("cv_cap", dict.airMissionCap, dict.actionHints.airCap, cvCapReasons)}
                        {renderCvBtn("cv_strike", dict.airMissionStrike, dict.actionHints.airStrike, cvStrikeReasons)}
                      </div>

                      {cvOpBlocks.length > 0 ? (
                        <div className="air-block-banner" role="status">
                          <PixelIcon name="warn" size={10} /> {dict.airBlockedPrefix}
                          {cvOpBlocks.map((r) => formatAirReason(r, selectedShip)).join(" · ")}
                        </div>
                      ) : (
                        cvTorpOnlyBlocks.length > 0 && (
                          <div className="air-block-banner warn" role="status">
                            <PixelIcon name="warn" size={10} /> {cvTorpOnlyBlocks.map((r) => formatAirReason(r, selectedShip)).join(" · ")}
                          </div>
                        )
                      )}

                      {aimingCv && (
                        <div
                          style={{
                            marginTop: 4,
                            padding: "4px 6px",
                            borderRadius: 0,
                            background: airAimKind === "cv_cap" ? "var(--eu-mint-soft)" : "var(--eu-blue-soft)",
                            border: `1px solid ${airAimKind === "cv_cap" ? "var(--eu-mint)" : "var(--eu-blue)"}`,
                            fontSize: 10,
                            color: airAimKind === "cv_cap" ? "var(--eu-mint)" : "var(--eu-blue-ink)",
                            display: "flex",
                            flexDirection: "column",
                            gap: 4,
                          }}
                        >
                          <div className="between" style={{ gap: 4 }}>
                            <span>
                              {airAimKind === "cv_cap"
                                ? dict.airAimPromptCap
                                : airAimKind === "cv_recon"
                                  ? dict.airAimPromptHex
                                  : dict.airAimPromptEnemy}
                            </span>
                            <button className="btn btn-sm" style={{ padding: "0 5px", fontSize: 9.5 }} onClick={() => setAirAimKind(null)}>
                              {dict.cancel}
                            </button>
                          </div>
                          {airAimKind === "cv_cap" && aliveFriendly.length > 0 && (
                            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
                              <span style={{ color: "var(--eu-muted)", fontSize: 9.5 }}>
                                {dict.cvEscortQuickLabel}
                              </span>
                              {aliveFriendly.map((fs) => (
                                <button
                                  key={fs.id}
                                  type="button"
                                  className="btn btn-sm"
                                  style={{ padding: "1px 5px", fontSize: 9.5 }}
                                  onClick={() =>
                                    queueAirMission({
                                      FighterIntercept: {
                                        center: fs.pos,
                                        escort_ship_id: fs.id,
                                      },
                                    })
                                  }
                                >
                                  {fs.design.name}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {queuedMission && (
                        <div style={{ marginTop: 5 }}>
                          <div style={{ fontSize: 9.5, fontWeight: 700, color: "var(--eu-muted)", marginBottom: 2 }}>
                            {dict.airQueuedHeader}
                          </div>
                          <div
                            className="between"
                            style={{
                              fontSize: 10,
                              background: "var(--eu-surface-2)",
                              border: "1px solid var(--eu-border-soft)",
                              borderRadius: 0,
                              color: "var(--eu-ink)",
                              padding: "2px 6px",
                            }}
                          >
                            <span>{missionTitle(queuedMission)}</span>
                            <button
                              className="btn btn-sm"
                              data-hint-title={dict.cancel}
                              data-hint={dict.actionHints.airCancel}
                              data-hint-pos="left"
                              style={{ padding: "0 5px", fontSize: 10 }}
                              disabled={!canEdit}
                              onClick={() => removeQueuedAt(0)}
                            >
                              ×
                            </button>
                          </div>
                        </div>
                      )}
                      <div style={{ fontSize: 9.5, color: "var(--eu-muted)", marginTop: 3 }}>{dict.cvOnePerTurnNote}</div>
                    </div>
                  );
                })()}

                {/* Star Shell & Searchlight Controls (always visible for surface warships) */}
                {view &&
                  selectedShip &&
                  !selectedShip.is_merchant &&
                  selectedShip.design.hull.ship_class !== "CV" && (() => {
                    const canEdit = phaseKind === "planning" && !submittedWait;
                    const dcPlanned = coordActions.some(
                      (a) => "EmergencyDcPush" in a && a.EmergencyDcPush.ship_id === selectedShip.id,
                    );
                    const illumEval = evaluateIlluminationBlockReasons(
                      selectedShip,
                      view.weather,
                      view.time_of_day,
                      dcPlanned,
                    );
                    const ssBlockText = illumEval.starShellBlockReasons
                      .map((r) => dict.illumBlockReasons[r])
                      .join(" / ");
                    const slBlockText = illumEval.searchlightBlockReasons
                      .map((r) => dict.illumBlockReasons[r])
                      .join(" / ");
                    const ssDisabled = !canEdit || illumEval.starShellBlockReasons.length > 0;
                    const slOnDisabled = !canEdit || illumEval.searchlightBlockReasons.length > 0;
                    const slEffectiveOn =
                      currentOrder.searchlight_on !== undefined && currentOrder.searchlight_on !== null
                        ? currentOrder.searchlight_on
                        : Boolean(selectedShip.searchlight_on);
                    const activeBearing = dict.bearings12[String(selectedShip.searchlight_dir ?? 0)] ?? "0";
                    const plannedBearing =
                      currentOrder.searchlight_dir != null
                        ? (dict.bearings12[String(currentOrder.searchlight_dir)] ?? String(currentOrder.searchlight_dir))
                        : activeBearing;
                    const ssAiming = starShellAimShipId === selectedShip.id;
                    const slAiming = searchlightAim?.shipId === selectedShip.id && !searchlightAim.isEmergency;
                    const canTurnOff =
                      canEdit && (Boolean(selectedShip.searchlight_on) || currentOrder.searchlight_on === true);

                    return (
                      <div className="illum-panel" style={{ marginTop: 6, marginBottom: 8 }}>
                        <div className="illum-panel-header">
                          <span>☀ {dict.illumSectionTitle}</span>
                          <div className="row" style={{ gap: 4 }}>
                            {selectedShip.illuminated_turns > 0 && (
                              <span className="illum-badge">{dict.illumIlluminatedBadge}</span>
                            )}
                            <span className={`illum-badge${selectedShip.searchlight_on ? "" : " off"}`}>
                              {selectedShip.searchlight_on
                                ? interpolate(dict.illumSearchlightStatusOn, { bearing: activeBearing })
                                : dict.illumSearchlightStatusOff}
                            </span>
                          </div>
                        </div>

                        {!illumEval.illumOpsAllowed && (
                          <div className="air-block-banner" style={{ margin: 0, fontSize: 10 }}>
                            {dict.illumBlockedPrefix}
                            {illumEval.searchlightBlockReasons.map((r) => dict.illumBlockReasons[r]).join(" / ")}
                          </div>
                        )}

                        <div className="between" style={{ gap: 6, flexWrap: "wrap" }}>
                          <span style={{ fontSize: 10.5, color: "#E2E8F0", fontFamily: "var(--font-mono)" }}>
                            {interpolate(dict.illumStarShellAmmo, {
                              count: selectedShip.star_shells_left,
                              range: illumEval.starShellRange,
                              radius: illumEval.starShellRadius,
                            })}
                          </span>
                          <span
                            className="hint-btn-wrap"
                            data-hint-title={dict.starShellLabel}
                            data-hint-tag={`${selectedShip.star_shells_left}`}
                            data-hint={ssBlockText ? `${dict.illumBlockedPrefix}${ssBlockText}` : dict.actionHints.starShellFire}
                            data-hint-pos="left"
                          >
                            {currentOrder.fire_star_shell ? (
                              <button
                                type="button"
                                className="btn btn-sm btn-primary"
                                disabled={!canEdit}
                                onClick={() => {
                                  patchOrder(selectedShip.id, { fire_star_shell: null });
                                  setStarShellAimShipId(null);
                                }}
                              >
                                {dict.illumStarShellCancelBtn}
                              </button>
                            ) : (
                              <button
                                type="button"
                                className={`btn btn-sm ${ssAiming ? "btn-primary" : "btn-navy"}`}
                                disabled={ssDisabled}
                                onClick={() => {
                                  setPlanningAimMode("move");
                                  setAirAimKind(null);
                                  setSearchlightAim(null);
                                  setStarShellAimShipId((prev) => (prev === selectedShip.id ? null : selectedShip.id));
                                }}
                              >
                                {ssAiming ? dict.cancel : dict.illumStarShellAimBtn}
                              </button>
                            )}
                          </span>
                        </div>
                        {currentOrder.fire_star_shell && (
                          <div style={{ fontSize: 10, color: "#FFE27A", fontFamily: "var(--font-mono)" }}>
                            {interpolate(dict.illumStarShellPlanned, {
                              q: currentOrder.fire_star_shell.q,
                              r: currentOrder.fire_star_shell.r,
                            })}
                          </div>
                        )}

                        <div className="between" style={{ gap: 6, flexWrap: "wrap", borderTop: "1px solid rgba(255,255,255,0.12)", paddingTop: 5 }}>
                          <span style={{ fontSize: 10.5, color: "#E2E8F0", fontFamily: "var(--font-mono)" }}>
                            {interpolate(dict.illumSearchlightLabel, { range: illumEval.searchlightRange })}
                          </span>
                          <div className="row" style={{ gap: 4 }}>
                            <span
                              className="hint-btn-wrap"
                              data-hint-title={dict.illumSearchlightOnBtn}
                              data-hint={slBlockText ? `${dict.illumBlockedPrefix}${slBlockText}` : dict.illumBeaconWarning}
                              data-hint-pos="left"
                            >
                              <button
                                type="button"
                                className={`btn btn-sm ${slAiming ? "btn-primary" : "btn-navy"}`}
                                disabled={slOnDisabled}
                                onClick={() => {
                                  setPlanningAimMode("move");
                                  setAirAimKind(null);
                                  setStarShellAimShipId(null);
                                  setSearchlightAim((prev) =>
                                    prev?.shipId === selectedShip.id && !prev.isEmergency
                                      ? null
                                      : { shipId: selectedShip.id, isEmergency: false },
                                  );
                                }}
                              >
                                {slAiming
                                  ? dict.cancel
                                  : slEffectiveOn
                                    ? dict.illumSearchlightAimBtn
                                    : dict.illumSearchlightOnBtn}
                              </button>
                            </span>
                            {canTurnOff && (
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => {
                                  setSearchlightAim(null);
                                  patchOrder(selectedShip.id, { searchlight_on: false });
                                }}
                              >
                                {dict.illumSearchlightOffBtn}
                              </button>
                            )}
                          </div>
                        </div>
                        {currentOrder.searchlight_on === true && (
                          <div style={{ fontSize: 10, color: "#FFF0A8", fontFamily: "var(--font-mono)" }}>
                            {interpolate(dict.illumSearchlightPlannedOn, { bearing: plannedBearing })}
                          </div>
                        )}
                        {currentOrder.searchlight_on === false && (
                          <div style={{ fontSize: 10, color: "#CBD5E1", fontFamily: "var(--font-mono)" }}>
                            {dict.illumSearchlightPlannedOff}
                          </div>
                        )}
                        {slEffectiveOn && illumEval.illumOpsAllowed && (
                          <div className="illum-beacon-warn" style={{ display: "flex", alignItems: "center", gap: 4 }}>
                            <PixelIcon name="warn" size={10} /> <span>{dict.illumBeaconWarning}</span>
                          </div>
                        )}
                      </div>
                    );
                  })()}
              </div>
            )}

            {/* Coordinated Fleet Actions (CP) */}
            {view && phaseKind === "planning" && (() => {
              const aliveFriendly = view.friendly_ships.filter((s) => s.alive && !s.disengaged && s.fire_stacks < 4);
              const coordUsedCp = coordActions.reduce((acc, a) => acc + coordActionCost(a), 0);
              const availCp = Math.max(0, (view.cp ?? 0) - coordUsedCp);
              const canEdit = !submittedWait;
              const pushCoord = (action: CoordinatedAction) => {
                setCoordActions((prev) => [...prev, action]);
                if (isTutorial) {
                  setTutorialFlags((prev) => (prev.touchedCoord ? prev : { ...prev, touchedCoord: true }));
                }
              };
              const concCandidates = aliveFriendly.filter((s) => {
                if (s.is_merchant || lockedDcShips.has(s.id) || lockedConcShips.has(s.id)) return false;
                const turrets = getShipMainTurrets(s);
                return turrets.length === 0 || turrets.some((t) => (t.status ?? "Operational") === "Operational");
              });
              const torpCapable = aliveFriendly.filter((s) => {
                if (
                  s.is_merchant ||
                  lockedDcShips.has(s.id) ||
                  lockedWallShips.has(s.id) ||
                  (s.collision_stun_pulses ?? 0) > 0 ||
                  s.torpedo_salvos_left <= 0 ||
                  !s.design.hull.torpedo_id
                ) {
                  return false;
                }
                const mounts = getShipTorpedoMounts(s);
                return mounts.length === 0 || mounts.some((m) => m.loaded);
              });
              const selectedHasDcHazard = Boolean(
                selectedShip &&
                  (selectedShip.fire_stacks > 0 ||
                    (selectedShip.fire_zones ?? []).some(Boolean) ||
                    selectedShip.flooding_severity > 0 ||
                    selectedShip.rudder_jam_turns > 0 ||
                    (selectedShip.rudder_damaged_turns ?? 0) > 0 ||
                    selectedShip.boiler_damage_turns > 0 ||
                    selectedShip.fc_damage_turns > 0 ||
                    selectedShip.flight_deck_damaged_turns > 0 ||
                    getShipMainTurrets(selectedShip).some(
                      (t) =>
                        typeof t.status === "object" &&
                        t.status !== null &&
                        "Jammed" in t.status,
                    ) ||
                    getShipSecondaryState(selectedShip).port.jammed > 0 ||
                    getShipSecondaryState(selectedShip).starboard.jammed > 0),
              );
              const concOpen = coordDraft?.kind === "conc_fire";
              const wallOpen = coordDraft?.kind === "torp_wall";
              return (
                <div
                  style={{
                    borderTop: "1px solid var(--eu-border-soft)",
                    paddingTop: 8,
                    marginBottom: 6,
                  }}
                >
                  <div className="between" style={{ marginBottom: 4 }}>
                    <span style={{ fontSize: 11, fontWeight: 700, color: "var(--eu-accent)" }}>
                      {dict.coordActionsTitle}
                    </span>
                    <span className="mono" style={{ fontSize: 10, color: "var(--eu-muted)" }}>
                      CP {availCp}/{view.cp ?? 0}
                    </span>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      data-hint-title={dict.coordDcPush}
                      data-hint-tag={`1 ${dict.cpShort}`}
                      data-hint={dict.actionHints.coordDcPush}
                      data-hint-pos="left"
                      disabled={
                        !canEdit ||
                        availCp < 1 ||
                        !selectedShip ||
                        selectedShip.is_merchant ||
                        !selectedHasDcHazard ||
                        lockedDcShips.has(selectedShip.id) ||
                        lockedConcShips.has(selectedShip.id) ||
                        lockedWallShips.has(selectedShip.id)
                      }
                      onClick={() =>
                        selectedShip &&
                        pushCoord({
                          EmergencyDcPush: { ship_id: selectedShip.id },
                        })
                      }
                    >
                      {dict.coordDcPush} (1 CP)
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm ${concOpen ? "btn-primary" : ""}`}
                      data-hint-title={dict.coordConcFire}
                      data-hint-tag={`2 ${dict.cpShort}`}
                      data-hint={dict.actionHints.coordConcFire}
                      data-hint-pos="left"
                      disabled={!concOpen && (!canEdit || availCp < 2 || concCandidates.length < 2)}
                      onClick={() => {
                        if (concOpen) {
                          setCoordDraft(null);
                          return;
                        }
                        setPlanningAimMode("move");
                        const seed =
                          selectedShip && concCandidates.some((c) => c.id === selectedShip.id)
                            ? [selectedShip.id]
                            : [];
                        setCoordDraft({
                          kind: "conc_fire",
                          shipIds: seed,
                          targetEnemyId: null,
                          targetHex: null,
                          pulse: 2,
                          speedSetting: "Standard",
                        });
                      }}
                    >
                      {dict.coordConcFire} (2 CP)
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm ${wallOpen ? "btn-primary" : ""}`}
                      data-hint-title={dict.coordTorpWall}
                      data-hint-tag={`2 ${dict.cpShort}`}
                      data-hint={dict.actionHints.coordTorpWall}
                      data-hint-pos="left"
                      disabled={!wallOpen && (!canEdit || availCp < 2 || torpCapable.length < 2)}
                      onClick={() => {
                        if (wallOpen) {
                          setCoordDraft(null);
                          return;
                        }
                        setPlanningAimMode("move");
                        const seed =
                          selectedShip && torpCapable.some((c) => c.id === selectedShip.id)
                            ? [selectedShip.id]
                            : [];
                        setCoordDraft({
                          kind: "torp_wall",
                          shipIds: seed,
                          targetEnemyId: null,
                          targetHex: null,
                          pulse: 2,
                          speedSetting: "Standard",
                        });
                      }}
                    >
                      {dict.coordTorpWall} (2 CP)
                    </button>
                  </div>
                  {coordActions.length > 0 && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 3, marginTop: 4 }}>
                      {coordActions.map((a, idx) => {
                        const cost = coordActionCost(a);
                        const label =
                          "ConcentratedFire" in a
                            ? `${dict.coordConcFire} (${cost})`
                            : "TorpedoWall" in a
                              ? `${dict.coordTorpWall} (${cost})`
                              : `${dict.coordDcPush} (${cost})`;
                        return (
                          <span
                            key={idx}
                            className="torp-slot-badge"
                            style={{
                              color: "var(--eu-mint)",
                              background: "var(--eu-mint-soft)",
                              border: "1px solid var(--eu-mint)",
                              borderRadius: 0,
                            }}
                          >
                            {label}
                            <button
                              type="button"
                              style={{ background: "none", border: "none", cursor: "pointer", padding: 0, color: "var(--eu-mint)" }}
                              onClick={() => setCoordActions((prev) => prev.filter((_, i) => i !== idx))}
                            >
                              ×
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
          </div>

          <div className="side-dock-footer">
            {isEmergencyAlert ? (
              <>
                <div className="side-dock-footer-meta">
                  <span>
                    {interpolate(dict.stickyFooterInterrupt, {
                      cp: Math.max(0, (view?.cp ?? 0) - emergencyCpSpend),
                    })}
                  </span>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <button
                    className="btn btn-primary side-dock-submit-btn"
                    style={{ flex: 1 }}
                    onClick={() => handleSubmitInterrupt(false)}
                    data-hint-title={dict.submitInterruptBtn}
                    data-hint={dict.actionHints.submitInterruptBtn}
                    data-hint-pos="top"
                  >
                    {dict.submitInterruptBtn}
                  </button>
                  <button
                    className="btn btn-sm"
                    onClick={() => handleSubmitInterrupt(true)}
                    data-hint-title={dict.holdOrdersBtn}
                    data-hint-tag={`0 ${dict.cpShort}`}
                    data-hint={dict.actionHints.holdOrdersBtn}
                    data-hint-pos="top"
                  >
                    {dict.holdOrdersBtn}
                  </button>
                </div>
              </>
            ) : phaseKind === "resolving" ? (
              <>
                <div className="side-dock-footer-meta">
                  <span>{interpolate(dict.stickyFooterResolving, { pulse: pulseNum })}</span>
                  <span>{playbackSpeed}×</span>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={handleTogglePlaybackSpeed}
                    data-hint-title={`${playbackSpeed}×`}
                    data-hint={dict.pulseSpeedHint}
                    data-hint-pos="top"
                  >
                    {playbackSpeed}×
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary side-dock-submit-btn"
                    style={{ flex: 1 }}
                    onClick={handleSkipPulsePlayback}
                    data-hint-title={dict.pulseSkipBtn}
                    data-hint={dict.pulseSkipHint}
                    data-hint-pos="top"
                  >
                    {dict.pulseSkipBtn} »
                  </button>
                </div>
              </>
            ) : (
              <>
                {view && (() => {
                  const aliveWarships = view.friendly_ships.filter(
                    (s) => s.alive && !s.disengaged && !s.is_merchant,
                  );
                  const orderedCount = aliveWarships.filter((s) => {
                    const o = shipOrders[s.id];
                    if (!o) return false;
                    return Boolean(
                      o.telegraph ||
                        (o.turn && o.turn !== "None") ||
                        o.primary_target != null ||
                        o.cease_fire ||
                        o.emit_smoke ||
                        o.fire_star_shell ||
                        o.searchlight_on != null ||
                        (o.launch_torpedoes?.length ?? 0) > 0 ||
                        (o.launch_air_missions?.length ?? 0) > 0,
                    );
                  }).length;
                  return (
                    <div className="side-dock-footer-meta">
                      <span>
                        {interpolate(dict.stickyFooterReady, {
                          ordered: orderedCount,
                          total: aliveWarships.length,
                        })}
                      </span>
                      <span>
                        {dict.cpShort}: {view.cp}
                      </span>
                    </div>
                  );
                })()}
                <button
                  className="btn btn-primary side-dock-submit-btn"
                  disabled={phaseKind !== "planning" || submittedWait}
                  onClick={handleSubmitOrders}
                  data-hint-title={dict.submitOrdersBtn}
                  data-hint={dict.actionHints.submitOrdersBtn}
                  data-hint-pos="top"
                >
                  {submittedWait || phaseKind === "interrupt" ? dict.submittedWaitBtn : dict.submitOrdersBtn}
                </button>
              </>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
};
