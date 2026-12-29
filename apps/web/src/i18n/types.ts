export type LangCode = "zh-TW" | "zh-CN" | "ja" | "en";

export interface TranslationDict {
  appTitle: string;
  appSubtitle: string;
  navLobby: string;
  navDockyard: string;
  navReplay: string;
  navLeaderboard: string;
  loadingEngine: string;
  errorPrefix: string;
  close: string;
  cancel: string;
  confirm: string;
  copy: string;
  copied: string;
  save: string;
  delete: string;
  exportJson: string;
  importJson: string;
  back: string;
  // Common table/label tokens
  sideCol: string;
  fleetCol: string;
  statusCol: string;
  blueSide: string;
  redSide: string;
  botName: string;
  localTag: string;
  matchupCol: string;
  tpUnit: string;
  hexUnit: string;
  winAbbr: string;
  lossAbbr: string;
  drawAbbr: string;
  passkeyIdCol: string;
  wsConnectionError: string;
  matchmakerConnectionError: string;
  jsonImportedNotice: string;
  invalidBlueprintJson: string;
  defaultCustomFleetName: string;
  importedFleetName: string;
  defaultBlueprintName: string;
  passkeyRegisteredNotice: string;
  defaultDeviceName: string;
  callsignPlaceholder: string;
  replayStartLabel: string;
  replayFinishedLabel: string;
  replayInterruptTag: string;
  // Auth
  signIn: string;
  signOut: string;
  guestTag: string;
  passkeyTag: string;
  eloLabel: string;
  recordLabel: string;
  accountTitle: string;
  guestLoginBtn: string;
  passkeyLoginBtn: string;
  passkeyRegisterBtn: string;
  passkeyUpgradeBtn: string;
  upgradeHint: string;
  importLocalBlueprintsLabel: string;
  displayNameLabel: string;
  deviceNameLabel: string;
  saveProfileBtn: string;
  registeredPasskeysTitle: string;
  addPasskeyBtn: string;
  passkeyMinOneHint: string;
  noRecoveryCodeHint: string;
  authErrorPrefix: string;
  // Lobby
  localPveTitle: string;
  localPveDesc: string;
  startPveBtn: string;
  playerFleetLabel: string;
  enemyFleetLabel: string;
  scenarioLabel: string;
  tpBudgetLabel: string;
  matchmakingTitle: string;
  casualQueueBtn: string;
  rankedQueueBtn: string;
  rankedRequiresPasskey: string;
  cancelQueueBtn: string;
  queuingStatus: string;
  queueTimeoutNotice: string;
  roomExpiresInLabel: string;
  roomClosedWaitingTimeout: string;
  roomClosedEmptyTimeout: string;
  roomClosedDisbanded: string;
  disbandRoomBtn: string;
  updateAvailableMsg: string;
  updateInBattleHint: string;
  refreshNowBtn: string;
  laterBtn: string;
  publicRoomsTitle: string;
  onlineCountLabel: string;
  createRoomBtn: string;
  roomTitleLabel: string;
  roomPasswordLabel: string;
  roomPublicLabel: string;
  joinByCodeLabel: string;
  joinBtn: string;
  noRoomsMsg: string;
  waitingBadge: string;
  activeBadge: string;
  finishedBadge: string;
  rankedBadge: string;
  casualBadge: string;
  lockedBadge: string;
  privateBadge: string;
  // Dockyard
  dockyardTitle: string;
  presetLabel: string;
  loadPresetBtn: string;
  addShipBtn: string;
  removeShipBtn: string;
  flagshipLabel: string;
  hullLabel: string;
  mainGunLabel: string;
  beltArmorLabel: string;
  deckArmorLabel: string;
  equipmentLabel: string;
  shipNameLabel: string;
  tpUsedLabel: string;
  fleetValidBadge: string;
  fleetInvalidBadge: string;
  ballisticsTitle: string;
  refGunLabel: string;
  immunityZoneLabel: string;
  noImmunityZone: string;
  rangeHexCol: string;
  beltPenCol: string;
  deckPenCol: string;
  angleCol: string;
  accCol: string;
  zoneCol: string;
  zoneBelt: string;
  zoneDeck: string;
  zoneImmune: string;
  localBlueprintsTitle: string;
  cloudBlueprintsTitle: string;
  blueprintNameLabel: string;
  saveLocalBtn: string;
  saveCloudBtn: string;
  publishPublicLabel: string;
  shareCodeLabel: string;
  loadShareCodeBtn: string;
  loadBtn: string;
  cloudPasskeyHint: string;
  overweightBadge: string;
  overweightPenaltyBadge: string;
  dispExceededBadge: string;
  dispSafeBadge: string;
  displacementLabel: string;
  stdTonnageLabel: string;
  owThresholdLabel: string;
  tpRefundNote: string;
  baseTpLabel: string;
  secondaryPackageLabel: string;
  secondaryPackages: Record<
    "Stock" | "HeavyAntiSurface" | "DualPurposeAa" | "CloseInAaBoost" | "Removed",
    string
  >;
  torpedoPackageLabel: string;
  torpedoPackages: Record<"Stock" | "HeavyOrOxygen" | "HeavyOxygenIjn" | "Removed", string>;
  propulsionPackageLabel: string;
  propulsionPackages: Record<"Stock" | "HighPressureBoost" | "CompartmentalizedRedundancy", string>;
  cvAirWingLabel: string;
  airKinds: Record<"Recon" | "Fighter" | "Torpedo", string>;
  armorSchemeLabel: string;
  armorSchemes: Record<"AllOrNothing" | "Distributed", string>;
  turretArmorLabel: string;
  tdsLevelLabel: string;
  mutexConflictLabel: string;
  mutexBadge: string;
  turretImmunityZoneLabel: string;
  turretPenCol: string;
  turretPenYes: string;
  turretPenNo: string;
  // Battle
  speedCapTag: string;
  nonVitalZoneTag: string;
  saturationLabel: string;
  zoneBurningTag: string;
  sealedLossLabel: string;
  hullZones: Record<
    "Bow" | "ForeTurrets" | "Superstructure" | "MidshipsCitadel" | "AftTurrets" | "Stern",
    string
  >;
  hullZonesShort: Record<
    "Bow" | "ForeTurrets" | "Superstructure" | "MidshipsCitadel" | "AftTurrets" | "Stern",
    string
  >;
  zoneAppearances: Record<"Intact" | "Damaged" | "Charred", string>;
  fireZoneNames: [string, string, string, string];
  opticalReconTitle: string;
  heavyDraftTag: string;
  turretDestroyedTag: string;
  opticalNoExtraSigns: string;
  opticalFowNotice: string;
  criticalHitLog: string;
  roomWaitingTitle: string;
  inviteCodeLabel: string;
  selectFleetLabel: string;
  readyBtn: string;
  unreadyBtn: string;
  waitingForOpponent: string;
  opponentDisconnected: string;
  forfeitBtn: string;
  turnLabel: string;
  pulseLabel: string;
  cpLabel: string;
  cpFullLabel: string;
  cpShort: string;
  vpLabel: string;
  weatherLabel: string;
  windLabel: string;
  forecastLabel: string;
  phasePlanning: string;
  phaseResolving: string;
  phaseInterrupt: string;
  phaseEndOfTurn: string;
  phaseFinished: string;
  submitOrdersBtn: string;
  submittedWaitBtn: string;
  submitInterruptBtn: string;
  holdOrdersBtn: string;
  syncMaskTitle: string;
  syncMaskDesc: string;
  interruptTitle: string;
  interruptClickShipHint: string;
  interruptQueuedLabel: string;
  interruptNoOrders: string;
  emergencyOrderLabel: string;
  emergencyPort: string;
  emergencyStarboard: string;
  emergencyAccel: string;
  emergencyDecel: string;
  emergencyPopSmoke: string;
  emergencyShiftFire: string;
  emergencyTorpedo: string;
  emergencyClearShip: string;
  emergencyPickTarget: string;
  emergencyCeaseFire: string;
  selectedShipTitle: string;
  noShipSelected: string;
  moveHint: string;
  telegraphLabel: string;
  turnCmdLabel: string;
  primaryTargetLabel: string;
  secondaryTargetLabel: string;
  noneOption: string;
  ceaseFireLabel: string;
  shellPrefLabel: string;
  emitSmokeLabel: string;
  launchTorpLabel: string;
  torpAimBtn: string;
  torpAimingHint: string;
  torpClearBtn: string;
  torpBlockedArc: string;
  torpDirLabel: string;
  torpModeLabel: string;
  torpPulseLabel: string;
  rudderLagHint: string;
  cannotTurnHint: string;
  dcPriorityLabel: string;
  fireStarShellLabel: string;
  structureLabel: string;
  buoyancyLabel: string;
  fireFloodLabel: string;
  speedLabel: string;
  ammoLabel: string;
  eventLogTitle: string;
  combatLogShow: string;
  combatLogHide: string;
  combatLogEmpty: string;
  zoomResetBtn: string;
  distanceLabel: string;
  hitChanceLabel: string;
  outOfRangeTag: string;
  crossingTTag: string;
  smokePenaltyTag: string;
  straddleTag: string;
  barrelsTag: string;
  torpPredTitle: string;
  torpPredImpact: string;
  torpPredFriendlyFire: string;
  torpPredMiss: string;
  torpPredHint: string;
  torpFriendlyTag: string;
  torpEnemyTag: string;
  torpSpeedLabel: string;
  torpSalvoLabel: string;
  torpMountsLabel: string;
  torpFriendlyWarn: string;
  torpUnarmedLabel: string;
  torpPortSlot: string;
  torpStbdSlot: string;
  targetLockLabel: string;
  secondaryLockLabel: string;
  salvoModeLabel: string;
  mainTurretsLabel: string;
  secondaryBatteryLabel: string;
  secondaryStanceLabel: string;
  secondaryPickBtn: string;
  secondaryHint: string;
  secondaryInRangeTag: string;
  turretTraversingTag: string;
  hullPreviewTitle: string;
  hullPreviewIdleHint: string;
  flightDeckDamagedLabel: string;
  armorZoneLabels: Record<string, string>;
  salvoModes: Record<string, string>;
  secondaryStances: Record<string, string>;
  turretStates: Record<string, string>;
  turretMounts: Record<string, string>;
  interruptLocateHint: string;
  battleOverTitle: string;
  victoryBlue: string;
  victoryRed: string;
  drawResult: string;
  watchReplayBtn: string;
  exportReplayBtn: string;
  returnLobbyBtn: string;
  eloDeltaLabel: string;
  localPveBadge: string;
  // Replay
  replayTitle: string;
  loadReplayFileBtn: string;
  perspectiveLabel: string;
  viewGod: string;
  viewBlue: string;
  viewRed: string;
  playBtn: string;
  pauseBtn: string;
  prevBtn: string;
  nextBtn: string;
  noReplayLoaded: string;
  // Leaderboard
  leaderboardTitle: string;
  matchesTitle: string;
  recentTab: string;
  mineTab: string;
  rankCol: string;
  commanderCol: string;
  resultCol: string;
  reasonCol: string;
  turnsCol: string;
  actionCol: string;
  // Enums & Data Entities
  weather: Record<string, string>;
  telegraph: Record<string, string>;
  turnCmd: Record<string, string>;
  shellPref: Record<string, string>;
  dcPriority: Record<string, string>;
  torpMode: Record<string, string>;
  torpSpeed: Record<string, string>;
  torpSalvoMode: Record<string, string>;
  torpMountKinds: Record<string, string>;
  bearings: Record<string, string>;
  bearings12: Record<string, string>;
  shipClasses: Record<string, string>;
  crits: Record<string, string>;
  interruptTriggers: Record<string, string>;
  logEvents: Record<string, string>;
  hulls: Record<string, string>;
  guns: Record<string, string>;
  torpedoes: Record<string, string>;
  equipment: Record<string, string>;
  scenarios: Record<string, string>;
  presets: Record<string, string>;
  errors: Record<string, string>;
  // Tutorial, grouped torpedo launchers, aviation, star shell, coordinated actions
  navTutorial: string;
  tutorialBannerTitle: string;
  tutorialBannerDesc: string;
  tutorialStartBtn: string;
  tutorialStepProgress: string;
  tutorialCompleted: string;
  tutorialPrev: string;
  tutorialNext: string;
  tutorialCollapse: string;
  tutorialExpand: string;
  tutorialReset: string;
  tutorialAllDone: string;
  tutorialSteps: Record<
    | "movement"
    | "gunnery"
    | "secondary"
    | "torpedo_multi"
    | "smoke_spotting"
    | "aviation"
    | "damage_control"
    | "cp_coord"
    | "interrupt_resolve"
    | "weather_victory",
    { title: string; body: string; task: string }
  >;
  torpMountGroups: Record<"Centerline" | "Port" | "Starboard", string>;
  torpMountReady: string;
  torpMountQueued: string;
  torpMountReloading: string;
  torpMountSpent: string;
  torpMultiHint: string;
  aviationLabel: string;
  airMissionRecon: string;
  airMissionSpotting: string;
  airMissionCap: string;
  airMissionStrike: string;
  floatplanePanelTitle: string;
  catapultCapBadge: string;
  airRearmingChip: string;
  airborneChip: string;
  airLockNotice: string;
  cvPanelTitle: string;
  cvDeckReady: string;
  cvDeckBlocked: string;
  cvCheckDeck: string;
  cvCheckSpeed: string;
  cvCheckCourse: string;
  cvCheckFireSmoke: string;
  cvCheckWeather: string;
  cvHangarRecon: string;
  cvHangarFighter: string;
  cvHangarTorpedo: string;
  cvSpotForLabel: string;
  cvOnePerTurnNote: string;
  airQueuedHeader: string;
  airTagRecon: string;
  airTagSpot: string;
  airTagCap: string;
  airTagStrike: string;
  airTagRtb: string;
  airAimPromptHex: string;
  airAimPromptEnemy: string;
  airAaWarnInner: string;
  airAaWarnOuter: string;
  airAvoidSafe: string;
  airMissionNameRecon: string;
  airMissionNameSpotting: string;
  airMissionNameCap: string;
  airMissionNameStrike: string;
  starShellLabel: string;
  starShellFireBtn: string;
  coordActionsTitle: string;
  coordConcFire: string;
  coordTorpWall: string;
  coordDcPush: string;
  cpBreakdownTitle: string;
  cpNextTurnRegen: string;
  cpFlagshipHealthy: string;
  cpFlagshipBridgeHit: string;
  cpFlagshipSunk: string;
  cpRadioBonus: string;
  cpBackupRadio: string;
  cpIntelTurnCap: string;
  cpReasons: Record<
    | "flagship_turn_regen"
    | "flagship_radio_regen"
    | "backup_radio_regen"
    | "intel_spotting"
    | "main_straddle"
    | "enemy_sunk"
    | "enemy_flagship_sunk"
    | "coordinated_action"
    | "emergency_order",
    string
  >;
  coordPlannerSelectShips: string;
  coordPlannerSelectTarget: string;
  coordPlannerAreaHint: string;
  coordPlannerChainWarn: string;
  coordPlannerOutOfArc: string;
  coordPlannerConfirmBtn: string;
  coordPlannerCancelBtn: string;
  coordLockDc: string;
  coordLockConc: string;
  coordLockWall: string;
  coordBadgeDc: string;
  coordBadgeConc: string;
  coordBadgeWall: string;
  coordDcHint: string;
  coordEmergBlockedDc: string;
  coordEmergBlockedConc: string;
  actionHints: {
    telegraphHeader: string;
    telegraphOptions: Record<"Stop" | "Slow" | "Half" | "Full" | "Flank", string>;
    turnHeader: string;
    turnOptions: Record<"None" | "Left" | "Right", string>;
    primaryTarget: string;
    shellPrefHeader: string;
    shellPrefOptions: Record<"Auto" | "PreferAP" | "PreferHE", string>;
    dcPriorityHeader: string;
    dcPriorityOptions: Record<"Balanced" | "Flooding" | "Fire" | "PropulsionAndFc", string>;
    ceaseFire: string;
    emitSmoke: string;
    salvoModes: Record<"FullSalvo" | "HalfSalvo", string>;
    turretChip: string;
    secondaryStances: Record<"Auto" | "PriorityTarget" | "HoldFire", string>;
    secondaryTarget: string;
    secondaryPickBtn: string;
    torpAimBtn: string;
    torpSalvoModes: Record<"SingleMount" | "FullBroadside", string>;
    torpSpreadModes: Record<"Narrow" | "Wide", string>;
    torpSpeedSettings: Record<"Standard" | "HighSpeed", string>;
    torpPulse: string;
    torpClearBtn: string;
    torpMountArc: Record<
      "Centerline" | "Port" | "Starboard" | "SubmergedPort" | "SubmergedStarboard",
      string
    >;
    airRecon: string;
    airSpotting: string;
    airCap: string;
    airStrike: string;
    airCancel: string;
    cvSpotBeneficiary: string;
    cvDeckStatus: string;
    floatplaneCatapult: string;
    starShellFire: string;
    coordDcPush: string;
    coordConcFire: string;
    coordTorpWall: string;
    coordConfirmBtn: string;
    coordCancelBtn: string;
    submitOrdersBtn: string;
    forfeitBtn: string;
    returnLobbyBtn: string;
    combatLogToggle: string;
    emergencyPort: string;
    emergencyStarboard: string;
    emergencyAccel: string;
    emergencyDecel: string;
    emergencyPopSmoke: string;
    emergencyShiftFire: string;
    emergencyCeaseFire: string;
    emergencyShiftTarget: string;
    emergencyTorpedo: string;
    emergencyClearShip: string;
    submitInterruptBtn: string;
    holdOrdersBtn: string;
    equipment: Record<
      | "met_station"
      | "anti_flash"
      | "enhanced_fc"
      | "radar_fc"
      | "aa_director"
      | "elite_dc"
      | "aux_steering"
      | "floatplane_rig"
      | "heavy_smoke"
      | "torp_reload"
      | "star_shells"
      | "fleet_radio",
      string
    >;
    flagship: string;
    beltArmor: string;
    deckArmor: string;
    displacement: string;
    mainGunSwap: string;
    secondaryPackage: string;
    torpedoPackage: string;
    propulsionPackage: string;
    cvAirWing: string;
    armorScheme: string;
    turretArmor: string;
    tdsLevel: string;
    scenarios: Record<"meeting" | "convoy" | "breakthrough" | "sea_control", string>;
    casualQueue: string;
    rankedQueue: string;
  };
  // Single-player campaign framework
  navCampaign: string;
  campaignTitle: string;
  campaignSubtitle: string;
  campaignLocalOnlyBadge: string;
  campaignSeriesLabel: string;
  campaignSeriesProgressLabel: string;
  campaignResetProgressBtn: string;
  campaignResetProgressConfirmBtn: string;
  campaignNoStage: string;
  campaignClearedBadge: string;
  campaignUnlockedBadge: string;
  campaignLockedBadge: string;
  campaignShipsUnit: string;
  campaignBestRecordLabel: string;
  campaignRequiresPrereq: string;
  campaignEnemyCountLabel: string;
  campaignResetDefaultBtn: string;
  campaignLaunchBtn: string;
  campaignRulesTitle: string;
  campaignRuleRemoveAllowed: string;
  campaignRuleRemoveForbidden: string;
  campaignRuleSwapHullAllowed: string;
  campaignRuleSwapHullForbidden: string;
  campaignRuleAddAllowed: string;
  campaignRuleAddForbidden: string;
  campaignAllClassesLabel: string;
  campaignRuleStageBannedEq: string;
  campaignRuleStageAllowedEq: string;
  campaignRuleNewShipAllowedEq: string;
  campaignRuleNewShipMaxSlots: string;
  campaignRuleBannedTorpPkg: string;
  campaignRuleGunLocked: string;
  campaignRuleArmorLocked: string;
  campaignNoneLabel: string;
  campaignRosterTitle: string;
  campaignAddedCountLabel: string;
  campaignAddNewShipBtn: string;
  campaignInitialShipBadge: string;
  campaignNewShipBadge: string;
  campaignLockedFittingBadge: string;
  campaignHullLockedHint: string;
  campaignStageBannedBadge: string;
  campaignNewShipBannedBadge: string;
  campaignClassMismatchBadge: string;
  campaignVictoryUnlockedNotice: string;
  campaignNextStageBtn: string;
  campaignReturnBtn: string;
  campaigns: Record<string, { name: string; description: string }>;
  campaignStages: Record<string, { name: string; briefing: string }>;
  // Maps, terrain, dual-dimension weather forecast, compass, minimap
  mapLabel: string;
  timeScheduleLabel: string;
  mapPresets: Record<string, string>;
  timeSchedules: Record<string, string>;
  terrain: Record<string, string>;
  timeOfDay: Record<string, string>;
  metChartTitle: string;
  metTierLabel: string;
  metStationsLabel: string;
  metReconSynergy: string;
  metConfidenceLabel: string;
  metAltWeather: string;
  metAirOps: Record<string, string>;
  metIncomingTitle: string;
  metClusterKind: Record<string, string>;
  metNoData: string;
  windStrengthLabel: string;
  minimapTitle: string;
  terrainBlockedTag: string;
  indirectFireTag: string;
  squallPenaltyTag: string;
}
