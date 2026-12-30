import React, { useEffect, useState } from "react";
import type { MatchSummary, UserProfile } from "@som/protocol";
import type { TranslationDict } from "../i18n";
import { formatRecord } from "../i18n/format";
import { api } from "../lib/api";

interface LeaderboardPageProps {
  dict: TranslationDict;
  user: UserProfile | null;
  onOpenReplay: (matchId: string) => void;
}

export const LeaderboardPage: React.FC<LeaderboardPageProps> = ({
  dict,
  user,
  onOpenReplay,
}) => {
  const [players, setPlayers] = useState<
    Array<{ id: string; display_name: string; elo: number; wins: number; losses: number; draws: number }>
  >([]);
  const [matches, setMatches] = useState<MatchSummary[]>([]);
  const [tab, setTab] = useState<"recent" | "mine">("recent");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .leaderboard()
      .then((res) => setPlayers(res.players))
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  useEffect(() => {
    api
      .matches(tab)
      .then((res) => setMatches(res.matches))
      .catch(() => setMatches([]));
  }, [tab, user?.id]);

  return (
    <div className="page-container">
      {error && <div className="alert alert-error">{error}</div>}
      <div className="grid-2">
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">{dict.leaderboardTitle}</h2>
            <span className="badge badge-brass">{dict.passkeyTag}</span>
          </div>
          <table className="data-table">
            <thead>
              <tr>
                <th>{dict.rankCol}</th>
                <th>{dict.commanderCol}</th>
                <th>{dict.eloLabel}</th>
                <th>{dict.recordLabel}</th>
              </tr>
            </thead>
            <tbody>
              {players.map((p, idx) => (
                <tr key={p.id}>
                  <td className="mono">#{idx + 1}</td>
                  <td><strong>{p.display_name}</strong></td>
                  <td className="mono">{p.elo}</td>
                  <td className="mono">
                    {formatRecord(dict, p.wins, p.losses, p.draws)}
                  </td>
                </tr>
              ))}
              {players.length === 0 && (
                <tr>
                  <td colSpan={4} style={{ textAlign: "center", color: "var(--eu-muted)" }}>
                    —
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>

        <section className="card">
          <div className="card-header">
            <h2 className="card-title">{dict.matchesTitle}</h2>
            <div className="row">
              <button
                className={`btn btn-sm ${tab === "recent" ? "btn-navy" : ""}`}
                onClick={() => setTab("recent")}
              >
                {dict.recentTab}
              </button>
              <button
                className={`btn btn-sm ${tab === "mine" ? "btn-navy" : ""}`}
                disabled={!user}
                onClick={() => setTab("mine")}
              >
                {dict.mineTab}
              </button>
            </div>
          </div>

          <div style={{ overflowX: "auto" }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>{dict.scenarioLabel}</th>
                  <th>{dict.matchupCol}</th>
                  <th>{dict.resultCol}</th>
                  <th>{dict.turnsCol}</th>
                  <th>{dict.actionCol}</th>
                </tr>
              </thead>
              <tbody>
                {matches.map((m) => (
                  <tr key={m.id}>
                    <td>{dict.scenarios[m.scenario_id] ?? m.scenario_id}</td>
                    <td>
                      {m.blue_name} vs {m.red_name}
                    </td>
                    <td>
                      <span
                        className={`badge ${
                          m.winner_side === 0
                            ? "badge-navy"
                            : m.winner_side === 1
                              ? "badge-crimson"
                              : "badge-fog"
                        }`}
                      >
                        {m.winner_side === 0
                          ? dict.victoryBlue
                          : m.winner_side === 1
                            ? dict.victoryRed
                            : dict.drawResult}
                      </span>
                    </td>
                    <td className="mono">{m.turns}</td>
                    <td>
                      <button
                        className="btn btn-sm btn-primary"
                        onClick={() => onOpenReplay(m.id)}
                      >
                        {dict.watchReplayBtn}
                      </button>
                    </td>
                  </tr>
                ))}
                {matches.length === 0 && (
                  <tr>
                    <td colSpan={5} style={{ textAlign: "center", color: "var(--eu-muted)" }}>
                      —
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
};
