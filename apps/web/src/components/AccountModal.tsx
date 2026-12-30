import React, { useRef, useState } from "react";
import type { UserProfile } from "@som/protocol";
import { translateError, type TranslationDict } from "../i18n";
import { formatRecord } from "../i18n/format";
import { api } from "../lib/api";
import { loginPasskeyFlow, registerPasskeyFlow } from "../lib/passkey";
import { loadLocalBlueprints } from "../lib/storage";
import { useDraggable } from "../lib/useDraggable";

interface AccountModalProps {
  dict: TranslationDict;
  user: UserProfile | null;
  onUserChange: (u: UserProfile | null) => void;
  onClose: () => void;
}

export const AccountModal: React.FC<AccountModalProps> = ({
  dict,
  user,
  onUserChange,
  onClose,
}) => {
  const [displayName, setDisplayName] = useState(user?.display_name ?? "");
  const [deviceName, setDeviceName] = useState(
    typeof navigator !== "undefined" ? navigator.platform || dict.defaultDeviceName : dict.defaultDeviceName,
  );
  const [importLocal, setImportLocal] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const backdropDownRef = useRef(false);
  const drag = useDraggable<HTMLDivElement>({ margin: 8 });

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(`${dict.authErrorPrefix}${translateError(dict, msg)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleGuest = () =>
    run(async () => {
      const { user: u } = await api.loginGuest(displayName.trim() || undefined);
      onUserChange(u);
      onClose();
    });

  const handlePasskeyLogin = () =>
    run(async () => {
      const u = await loginPasskeyFlow();
      onUserChange(u);
      onClose();
    });

  const handlePasskeyRegister = () =>
    run(async () => {
      const bps = importLocal
        ? loadLocalBlueprints().map((b) => ({
            name: b.name,
            tp_budget: b.tp_budget,
            ships: b.ships,
          }))
        : undefined;
      const u = await registerPasskeyFlow({
        displayName: displayName.trim() || undefined,
        deviceName: deviceName.trim() || dict.defaultDeviceName,
        importBlueprints: bps,
      });
      onUserChange(u);
      setNotice(dict.passkeyRegisteredNotice);
    });

  const handleSaveName = () =>
    run(async () => {
      const { user: u } = await api.updateProfile(displayName.trim());
      onUserChange(u);
      setNotice(dict.save);
    });

  const handleDeleteKey = (id: string) =>
    run(async () => {
      const { user: u } = await api.deletePasskey(id);
      onUserChange(u);
    });

  const handleLogout = () =>
    run(async () => {
      await api.logout();
      onUserChange(null);
      onClose();
    });

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        backdropDownRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (backdropDownRef.current && e.target === e.currentTarget) {
          onClose();
        }
        backdropDownRef.current = false;
      }}
    >
      <div
        ref={drag.elementRef}
        className="card modal-card"
        style={drag.style}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className={`card-header draggable-handle${drag.isDragging ? " dragging" : ""}`}
          {...drag.handleProps}
        >
          <div className="row" style={{ gap: 4 }}>
            <span className="drag-grip" aria-hidden="true">⋮⋮</span>
            <h3 className="card-title">{dict.accountTitle}</h3>
          </div>
          <button className="btn btn-sm" onClick={onClose}>
            {dict.close}
          </button>
        </div>

        {error && <div className="alert alert-error">{error}</div>}
        {notice && <div className="alert alert-ok">{notice}</div>}

        {!user ? (
          <div>
            <div className="field">
              <label className="label">{dict.displayNameLabel}</label>
              <input
                className="input"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={dict.callsignPlaceholder}
                maxLength={24}
              />
            </div>

            <div className="field">
              <label className="label">{dict.deviceNameLabel}</label>
              <input
                className="input"
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                maxLength={24}
              />
            </div>

            <div className="row" style={{ marginBottom: 12 }}>
              <button className="btn btn-primary" disabled={busy} onClick={handleGuest}>
                {dict.guestLoginBtn}
              </button>
              <button className="btn btn-navy" disabled={busy} onClick={handlePasskeyLogin}>
                {dict.passkeyLoginBtn}
              </button>
              <button className="btn btn-green" disabled={busy} onClick={handlePasskeyRegister}>
                {dict.passkeyRegisterBtn}
              </button>
            </div>

            <p style={{ fontSize: 12, color: "var(--eu-muted)", margin: 0 }}>{dict.noRecoveryCodeHint}</p>
          </div>
        ) : (
          <div>
            <div className="between" style={{ marginBottom: 12 }}>
              <div className="row">
                <span className={`badge ${user.is_guest ? "badge-fog" : "badge-green"}`}>
                  {user.is_guest ? dict.guestTag : dict.passkeyTag}
                </span>
                <span className="mono" style={{ fontWeight: 700 }}>
                  {dict.eloLabel} {user.elo}
                </span>
                <span className="mono" style={{ fontSize: 12, color: "var(--eu-muted)" }}>
                  {formatRecord(dict, user.wins, user.losses, user.draws)}
                </span>
              </div>
              <button className="btn btn-sm btn-danger" disabled={busy} onClick={handleLogout}>
                {dict.signOut}
              </button>
            </div>

            <div className="field">
              <label className="label">{dict.displayNameLabel}</label>
              <div className="row">
                <input
                  className="input"
                  style={{ flex: 1 }}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  maxLength={24}
                />
                <button
                  className="btn btn-navy btn-sm"
                  disabled={busy || displayName.trim().length < 2}
                  onClick={handleSaveName}
                >
                  {dict.saveProfileBtn}
                </button>
              </div>
            </div>

            <div className="field">
              <label className="label">{dict.deviceNameLabel}</label>
              <input
                className="input"
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                maxLength={24}
              />
            </div>

            {user.is_guest ? (
              <div className="alert alert-warn">
                <div style={{ marginBottom: 6 }}>{dict.upgradeHint}</div>
                <label className="row" style={{ fontSize: 12, marginBottom: 8, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={importLocal}
                    onChange={(e) => setImportLocal(e.target.checked)}
                  />
                  {dict.importLocalBlueprintsLabel}
                </label>
                <button className="btn btn-green" disabled={busy} onClick={handlePasskeyRegister}>
                  {dict.passkeyUpgradeBtn}
                </button>
              </div>
            ) : (
              <div>
                <div className="between" style={{ marginBottom: 6 }}>
                  <strong style={{ fontSize: 13 }}>{dict.registeredPasskeysTitle}</strong>
                  <button
                    className="btn btn-sm btn-green"
                    disabled={busy}
                    onClick={handlePasskeyRegister}
                  >
                    {dict.addPasskeyBtn}
                  </button>
                </div>
                <div style={{ fontSize: 11, color: "var(--eu-muted)", marginBottom: 8 }}>
                  {dict.passkeyMinOneHint}
                </div>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>{dict.deviceNameLabel}</th>
                      <th>{dict.passkeyIdCol}</th>
                      <th>{dict.actionCol}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(user.passkeys ?? []).map((pk) => (
                      <tr key={pk.id}>
                        <td>{pk.device_name}</td>
                        <td className="mono">{pk.id.slice(0, 12)}…</td>
                        <td>
                          <button
                            className="btn btn-sm btn-danger"
                            disabled={busy || (user.passkeys?.length ?? 0) <= 1}
                            onClick={() => handleDeleteKey(pk.id)}
                          >
                            {dict.delete}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
