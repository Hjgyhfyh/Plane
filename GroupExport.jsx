import React, { useMemo, useState } from "react";
import LiquidGlass from "liquid-glass-react";
import { Check, LoaderCircle, Shield } from "lucide-react";
import { useTranslation } from "react-i18next";
import { failureMessage } from "./i18n.js";

function fileName(path) {
  return typeof path === "string" ? path.split(/[\\/]/).pop() || path : "";
}

export function GroupExport({ profiles, onBusy }) {
  const { t } = useTranslation();
  const desktop = typeof window !== "undefined" ? window.planeDesktop : null;
  const selected = useMemo(() => {
    const seen = new Set();
    return (profiles || []).filter((profile) => {
      if (!profile?.id || seen.has(profile.id)) return false;
      seen.add(profile.id);
      return true;
    });
  }, [profiles]);
  const accounts = useMemo(() => selected.map(({ id }) => id).sort(), [selected]);
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [sessions, setSessions] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const names = selected.slice(0, 4).map((profile) => profile.name || profile.id);
  const rest = selected.length - names.length;

  async function createArchive(event) {
    event.preventDefault();
    if (busy) return;
    if (!accounts.length) {
      setError(t("groupExport.selectAccounts"));
      return;
    }
    if (!desktop?.exportBackup) {
      setError(t("groupExport.desktopOnly"));
      return;
    }
    if ([...password].length < 8) {
      setError(t("groupExport.passwordShort"));
      return;
    }
    if (password !== repeat) {
      setError(t("groupExport.passwordsMismatch"));
      return;
    }
    if (!confirmed) {
      setError(t("groupExport.confirmRequired"));
      return;
    }
    setBusy(true);
    setError("");
    setDone("");
    onBusy?.(true);
    try {
      const result = await desktop.exportBackup({
        password,
        sessions,
        credentials: false,
        proxy: false,
        accounts,
      });
      if (result?.canceled) return;
      if (result?.error) {
        throw Object.assign(new Error(result.error), { code: result.code ?? result.error });
      }
      setDone(t(result.sessions ? "groupExport.savedSessions" : "groupExport.saved", {
        file: fileName(result.path), accounts: result.accounts, sessions: result.sessions,
      }));
    } catch (failure) {
      setError(failureMessage(failure, t) || t("groupExport.operationFailed"));
    } finally {
      setBusy(false);
      setPassword("");
      setRepeat("");
      onBusy?.(false);
    }
  }

  return (
    <div className="group-export">
      <LiquidGlass
        className="group-export-summary"
        displacementScale={24}
        blurAmount={0.08}
        saturation={115}
        aberrationIntensity={0}
        elasticity={0}
        cornerRadius={12}
        padding="12px"
        overLight={false}
      >
        <div className="group-export-summary-body">
          <Shield aria-hidden="true" />
          <div>
            <strong>{t("groupExport.selectedCount", { count: accounts.length })}</strong>
            <p>{names.join(", ")}{rest > 0 ? ` ${t("groupExport.more", { count: rest })}` : ""}</p>
          </div>
        </div>
      </LiquidGlass>
      <p className="account-help">{t("groupExport.help")}</p>
      <form className="account-form" aria-busy={busy} onSubmit={createArchive}>
        <fieldset disabled={busy}>
          <label className="account-field">
            <span>{t("groupExport.passwordLabel")}</span>
            <input type="password" name="group-password" autoComplete="new-password" minLength={8} maxLength={256}
              required value={password} onChange={(event) => setPassword(event.target.value)} />
          </label>
          <label className="account-field">
            <span>{t("groupExport.repeatLabel")}</span>
            <input type="password" name="group-repeat" autoComplete="new-password" minLength={8} maxLength={256}
              required value={repeat} onChange={(event) => setRepeat(event.target.value)} />
          </label>
          <div className="backup-options" role="group" aria-label={t("groupExport.optionsAria")}>
            <label className="backup-option">
              <input type="checkbox" checked={sessions} onChange={(event) => setSessions(event.target.checked)} />
              <span>{t("groupExport.sessions")} <small>{t("groupExport.sessionsNote")}</small></span>
            </label>
            <label className="backup-option">
              <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
              <span>{t("groupExport.confirm")}</span>
            </label>
          </div>
        </fieldset>
        <button className="primary" type="submit" disabled={busy || !confirmed || !accounts.length}>
          {busy ? <LoaderCircle className="import-spinner" aria-hidden="true" /> : <Shield aria-hidden="true" />}
          {busy ? t("common.saving") : t("groupExport.create")}
        </button>
      </form>
      {done && <p className="backup-success" role="status"><Check aria-hidden="true" />{done}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  );
}
