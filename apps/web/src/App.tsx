import React, { useEffect, useState } from "react";
import type { CatalogData, UserProfile } from "@som/protocol";
import { AccountModal } from "./components/AccountModal";
import { ActionHintTooltip } from "./components/ActionHintTooltip";
import { HeaderBar, type RouteView } from "./components/HeaderBar";
import { UpdateBanner } from "./components/UpdateBanner";
import { detectLang, DICTS, persistLang, type LangCode } from "./i18n";
import { api } from "./lib/api";
import { detectEvaTheme, persistEvaTheme, type EvaTheme } from "./lib/evaTheme";
import { startVersionWatcher } from "./lib/versionCheck";
import { BattlePage } from "./pages/BattlePage";
import { CampaignPage } from "./pages/CampaignPage";
import { DockyardPage } from "./pages/DockyardPage";
import { LeaderboardPage } from "./pages/LeaderboardPage";
import { LobbyPage, type LocalPveLaunchConfig } from "./pages/LobbyPage";
import { ReplayPage } from "./pages/ReplayPage";
import { getCatalog, initWasm } from "./wasm/engine";
import {
  TUTORIAL_BLUE_FLEET,
  TUTORIAL_RED_FLEET,
  TUTORIAL_SCENARIO_ID,
  TUTORIAL_TP_BUDGET,
} from "./lib/tutorial";
import { loadCampaignStageFleet } from "./lib/campaign";

interface ParsedRoute {
  view: RouteView;
  roomId?: string;
  matchId?: string;
  shareCode?: string;
  stageId?: string;
}

function parsePath(pathname: string): ParsedRoute {
  const parts = pathname.split("/").filter(Boolean);
  if (parts[0] === "campaign") return { view: "campaign", stageId: parts[1] };
  if (parts[0] === "tutorial") return { view: "tutorial" };
  if (parts[0] === "dockyard") return { view: "dockyard" };
  if (parts[0] === "bp" && parts[1]) return { view: "dockyard", shareCode: parts[1] };
  if (parts[0] === "leaderboard") return { view: "leaderboard" };
  if (parts[0] === "replay") return { view: "replay", matchId: parts[1] };
  if (parts[0] === "room" && parts[1]) return { view: "battle", roomId: parts[1] };
  if (parts[0] === "battle" && parts[1] === "local") return { view: "battle" };
  return { view: "lobby" };
}

export const App: React.FC = () => {
  const [lang, setLang] = useState<LangCode>(() => detectLang());
  const [evaTheme, setEvaTheme] = useState<EvaTheme>(() => detectEvaTheme());
  const dict = DICTS[lang];

  const [ready, setReady] = useState(false);
  const [catalog, setCatalog] = useState<CatalogData | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [showAccount, setShowAccount] = useState(false);
  const [updateVersion, setUpdateVersion] = useState<string | null>(null);
  const [updateDismissed, setUpdateDismissed] = useState(false);

  const [path, setPath] = useState(() => window.location.pathname);
  const [localCfg, setLocalCfg] = useState<LocalPveLaunchConfig | null>(null);
  const [roomPassword, setRoomPassword] = useState<string | undefined>(undefined);

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.title = `${dict.appTitle} · ${dict.appSubtitle}`;
  }, [lang, dict.appTitle, dict.appSubtitle]);

  useEffect(() => {
    if (!import.meta.env.PROD) return;
    return startVersionWatcher(__APP_VERSION__, (nextVersion) => {
      setUpdateVersion(nextVersion);
      setUpdateDismissed(false);
    });
  }, []);

  useEffect(() => {
    initWasm()
      .then(() => {
        setCatalog(getCatalog());
        setReady(true);
      })
      .catch((err) => setBootError(err instanceof Error ? err.message : String(err)));

    api
      .me()
      .then((res) => setUser(res.user))
      .catch(() => {
        // user not signed in or offline
      });
  }, []);

  const navigate = (nextPath: string) => {
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, "", nextPath);
    }
    setPath(nextPath);
  };

  const handleLangChange = (next: LangCode) => {
    setLang(next);
    persistLang(next);
  };

  const handleEvaThemeChange = (next: EvaTheme) => {
    setEvaTheme(next);
    persistEvaTheme(next);
  };

  const parsed = parsePath(path);

  if (bootError) {
    return (
      <div className="app-shell" data-eva-theme={evaTheme} style={{ padding: 32 }}>
        <div className="alert alert-error">{dict.errorPrefix}{bootError}</div>
      </div>
    );
  }

  if (!ready || !catalog) {
    return (
      <div className="app-shell" data-eva-theme={evaTheme} style={{ display: "grid", placeItems: "center", color: "var(--eu-accent)" }}>
        <div className="mono">{dict.loadingEngine}</div>
      </div>
    );
  }

  return (
    <div className="app-shell" data-eva-theme={evaTheme}>
      <HeaderBar
        dict={dict}
        lang={lang}
        onChangeLang={handleLangChange}
        evaTheme={evaTheme}
        onChangeEvaTheme={handleEvaThemeChange}
        route={parsed.view}
        onNavigate={navigate}
        user={user}
        onOpenAccount={() => setShowAccount(true)}
      />

      {updateVersion && !updateDismissed && (
        <UpdateBanner
          dict={dict}
          newVersion={updateVersion}
          inBattle={parsed.view === "battle" || parsed.view === "tutorial"}
          onRefresh={() => window.location.reload()}
          onDismiss={() => setUpdateDismissed(true)}
        />
      )}

      {parsed.view === "lobby" && (
        <LobbyPage
          dict={dict}
          catalog={catalog}
          user={user}
          onOpenAccount={() => setShowAccount(true)}
          onStartLocalPve={(cfg) => {
            setLocalCfg(cfg);
            navigate("/battle/local");
          }}
          onStartTutorial={() => navigate("/tutorial")}
          onEnterRoom={(roomId, pwd) => {
            setRoomPassword(pwd);
            navigate(`/room/${roomId}`);
          }}
        />
      )}

      {parsed.view === "campaign" && (
        <CampaignPage
          dict={dict}
          catalog={catalog}
          user={user}
          onOpenAccount={() => setShowAccount(true)}
          initialStageId={parsed.stageId}
          onSelectStageUrl={(stageId) => navigate(`/campaign/${stageId}`)}
          onLaunchCampaign={(cfg) => {
            setLocalCfg(cfg);
            navigate("/battle/local");
          }}
        />
      )}

      {parsed.view === "dockyard" && (
        <DockyardPage
          dict={dict}
          catalog={catalog}
          user={user}
          initialShareCode={parsed.shareCode}
        />
      )}

      {(parsed.view === "battle" || parsed.view === "tutorial") && (
        <BattlePage
          dict={dict}
          catalog={catalog}
          user={user}
          evaTheme={evaTheme}
          mode={parsed.roomId ? "online" : "local"}
          isTutorial={parsed.view === "tutorial"}
          localConfig={
            parsed.view === "tutorial"
              ? {
                  scenarioId: TUTORIAL_SCENARIO_ID,
                  tpBudget: TUTORIAL_TP_BUDGET,
                  blueFleet: TUTORIAL_BLUE_FLEET,
                  redFleet: TUTORIAL_RED_FLEET,
                }
              : localCfg
          }
          roomId={parsed.roomId}
          roomPassword={roomPassword}
          onExit={() =>
            navigate(
              parsed.roomId
                ? "/"
                : localCfg?.campaignStageId
                  ? `/campaign/${localCfg.campaignStageId}`
                  : "/",
            )
          }
          onLaunchCampaignNext={(nextStage) => {
            setLocalCfg({
              scenarioId: nextStage.scenario_id,
              tpBudget: nextStage.blue_tp_budget,
              blueFleet: loadCampaignStageFleet(nextStage),
              redFleet: nextStage.red_fleet,
              campaignId: nextStage.campaign_id,
              campaignStageId: nextStage.id,
              seed: nextStage.seed ?? undefined,
            });
            navigate("/battle/local");
          }}
          onOpenReplay={(matchId) => navigate(`/replay/${matchId}`)}
          onOpenAccount={() => setShowAccount(true)}
        />
      )}

      {parsed.view === "replay" && (
        <ReplayPage dict={dict} evaTheme={evaTheme} initialMatchId={parsed.matchId} />
      )}

      {parsed.view === "leaderboard" && (
        <LeaderboardPage
          dict={dict}
          user={user}
          onOpenReplay={(matchId) => navigate(`/replay/${matchId}`)}
        />
      )}

      {showAccount && (
        <AccountModal
          dict={dict}
          user={user}
          onUserChange={setUser}
          onClose={() => setShowAccount(false)}
        />
      )}
      <ActionHintTooltip />
    </div>
  );
};
