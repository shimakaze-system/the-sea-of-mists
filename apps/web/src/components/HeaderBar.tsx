import React from "react";
import type { UserProfile } from "@som/protocol";
import { LANG_OPTIONS, type LangCode, type TranslationDict } from "../i18n";
import { EVA_THEMES, type EvaTheme } from "../lib/evaTheme";
import { PixelIcon } from "./PixelIcon";

export type RouteView =
  | "lobby"
  | "campaign"
  | "dockyard"
  | "replay"
  | "leaderboard"
  | "battle"
  | "tutorial";

interface HeaderBarProps {
  dict: TranslationDict;
  lang: LangCode;
  onChangeLang: (lang: LangCode) => void;
  evaTheme: EvaTheme;
  onChangeEvaTheme: (theme: EvaTheme) => void;
  route: RouteView;
  onNavigate: (path: string) => void;
  user: UserProfile | null;
  onOpenAccount: () => void;
}

export const HeaderBar: React.FC<HeaderBarProps> = ({
  dict,
  lang,
  onChangeLang,
  evaTheme,
  onChangeEvaTheme,
  route,
  onNavigate,
  user,
  onOpenAccount,
}) => {
  return (
    <header className="topbar">
      <div className="brand" onClick={() => onNavigate("/")}>
        <div className="brand-mark" aria-hidden="true">
          <PixelIcon name="shipMark" size={16} />
        </div>
        <div>
          <div className="brand-title">{dict.appTitle}</div>
          <div className="brand-sub">{dict.appSubtitle}</div>
        </div>
      </div>

      <nav className="nav-tabs">
        <button
          className={`nav-btn ${route === "lobby" ? "active" : ""}`}
          onClick={() => onNavigate("/")}
          data-hint-title={dict.navLobby}
          data-hint={dict.uiHints.navLobby}
          data-hint-pos="bottom"
        >
          {dict.navLobby}
        </button>
        <button
          className={`nav-btn ${route === "campaign" ? "active" : ""}`}
          onClick={() => onNavigate("/campaign")}
          data-hint-title={dict.navCampaign}
          data-hint={dict.uiHints.navCampaign}
          data-hint-pos="bottom"
        >
          {dict.navCampaign}
        </button>
        <button
          className={`nav-btn ${route === "tutorial" ? "active" : ""}`}
          onClick={() => onNavigate("/tutorial")}
          data-hint-title={dict.navTutorial}
          data-hint={dict.uiHints.navTutorial}
          data-hint-pos="bottom"
        >
          {dict.navTutorial}
        </button>
        <button
          className={`nav-btn ${route === "dockyard" ? "active" : ""}`}
          onClick={() => onNavigate("/dockyard")}
          data-hint-title={dict.navDockyard}
          data-hint={dict.uiHints.navDockyard}
          data-hint-pos="bottom"
        >
          {dict.navDockyard}
        </button>
        <button
          className={`nav-btn ${route === "replay" ? "active" : ""}`}
          onClick={() => onNavigate("/replay")}
          data-hint-title={dict.navReplay}
          data-hint={dict.uiHints.navReplay}
          data-hint-pos="bottom"
        >
          {dict.navReplay}
        </button>
        <button
          className={`nav-btn ${route === "leaderboard" ? "active" : ""}`}
          onClick={() => onNavigate("/leaderboard")}
          data-hint-title={dict.navLeaderboard}
          data-hint={dict.uiHints.navLeaderboard}
          data-hint-pos="bottom"
        >
          {dict.navLeaderboard}
        </button>
      </nav>

      <div className="topbar-right">
        <div
          className="eva-theme-seg"
          role="group"
          aria-label="EVA-UI Theme"
          data-hint-title="EVA-UI"
          data-hint={dict.uiHints.evaThemeSwitch}
          data-hint-pos="bottom"
        >
          {EVA_THEMES.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`eva-theme-btn${evaTheme === t.id ? " active" : ""}`}
              aria-pressed={evaTheme === t.id}
              onClick={() => onChangeEvaTheme(t.id)}
            >
              {t.shortLabel}
            </button>
          ))}
        </div>

        <select
          aria-label="Language"
          className="select-inline"
          value={lang}
          onChange={(e) => onChangeLang(e.target.value as LangCode)}
          data-hint-title="Language"
          data-hint={dict.uiHints.langSelect}
          data-hint-pos="bottom"
        >
          {LANG_OPTIONS.map((opt) => (
            <option key={opt.code} value={opt.code}>
              {opt.label}
            </option>
          ))}
        </select>

        <button
          className="btn btn-primary btn-sm"
          onClick={onOpenAccount}
          data-hint-title={user ? user.display_name : dict.signIn}
          data-hint={dict.uiHints.accountBtn}
          data-hint-pos="bottom"
        >
          {user ? (
            <>
              <span>{user.display_name}</span>
              <span className="badge badge-navy">
                {user.is_guest ? dict.guestTag : `${dict.eloLabel} ${user.elo}`}
              </span>
            </>
          ) : (
            dict.signIn
          )}
        </button>
      </div>
    </header>
  );
};
