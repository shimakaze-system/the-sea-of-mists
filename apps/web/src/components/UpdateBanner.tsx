import React from "react";
import type { TranslationDict } from "../i18n";

interface UpdateBannerProps {
  dict: TranslationDict;
  newVersion: string;
  inBattle: boolean;
  onRefresh: () => void;
  onDismiss: () => void;
}

export const UpdateBanner: React.FC<UpdateBannerProps> = ({
  dict,
  newVersion,
  inBattle,
  onRefresh,
  onDismiss,
}) => {
  return (
    <div
      role="status"
      style={{
        background: "var(--eu-surface-2)",
        color: "var(--eu-accent)",
        borderBottom: "2px solid var(--eu-accent)",
        fontFamily: "var(--eva-mono)",
        padding: "8px 18px",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        flexWrap: "wrap",
        fontSize: 13,
      }}
    >
      <div>
        <strong>{dict.updateAvailableMsg}</strong>{" "}
        <span className="mono" style={{ opacity: 0.9, fontSize: 11 }}>
          ({newVersion.slice(0, 8)})
        </span>
        {inBattle && (
          <div style={{ fontSize: 11, opacity: 0.92, marginTop: 2 }}>
            {dict.updateInBattleHint}
          </div>
        )}
      </div>
      <div className="row">
        <button className="btn btn-sm btn-navy" onClick={onRefresh}>
          {dict.refreshNowBtn}
        </button>
        <button className="btn btn-sm" onClick={onDismiss}>
          {dict.laterBtn}
        </button>
      </div>
    </div>
  );
};
