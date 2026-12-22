import React, { useState } from "react";
import { Check, LoaderCircle, Shield, UploadCloud } from "lucide-react";
import { useTranslation } from "react-i18next";
import { failureMessage } from "./i18n.js";

function fileName(path) {
  return typeof path === "string" ? path.split(/[\\/]/).pop() || path : "";
}

export function PlaneBackup({ onBusy }) {
  const { t } = useTranslation();
  const desktop = typeof window !== "undefined" ? window.planeDesktop : null;
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [exportPassword, setExportPassword] = useState("");
  const [exportRepeat, setExportRepeat] = useState("");
  const [restorePassword, setRestorePassword] = useState("");
  const [includes, setIncludes] = useState({ sessions: false, credentials: false, proxy: false });

  async function run(kind, work) {
    if (busy) return;
    setBusy(kind);
    setError("");
    setDone("");
    onBusy?.(true);
    try {
      await work();
    } catch (failure) {
      setError(failureMessage(failure, t) || t("backup.operationFailed"));
    } finally {
      setBusy("");
      setExportPassword("");
      setExportRepeat("");
      setRestorePassword("");
      onBusy?.(false);
    }
  }

  async function createBackup(event) {
    event.preventDefault();
    if (!desktop?.exportBackup) {
      setError(t("backup.desktopOnly"));
      return;
    }
    if ([...exportPassword].length < 8) {
      setError(t("backup.passwordShort"));
      return;
    }
    if (exportPassword !== exportRepeat) {
      setError(t("backup.passwordsMismatch"));
      return;
    }
    await run("export", async () => {
      const result = await desktop.exportBackup({
        password: exportPassword,
        sessions: includes.sessions,
        credentials: includes.credentials,
        proxy: includes.proxy,
      });
      if (result?.canceled) return;
      if (result?.error) {
        throw Object.assign(new Error(result.error), { code: result.code ?? result.error });
      }
      setDone(t("backup.saved", { file: fileName(result.path), accounts: result.accounts }));
    });
  }

  async function restoreBackup(event) {
    event.preventDefault();
    if (!desktop?.restoreBackup) {
      setError(t("backup.restoreDesktopOnly"));
      return;
    }
    if (!restorePassword) {
      setError(t("backup.passwordRequired"));
      return;
    }
    await run("restore", async () => {
      const result = await desktop.restoreBackup(restorePassword);
      if (result?.canceled) return;
      if (result?.error) {
        throw Object.assign(new Error(result.error), { code: result.code ?? result.error });
      }
      setDone(t("backup.restored"));
    });
  }

  function toggle(name, checked) {
    setIncludes((current) => ({ ...current, [name]: checked }));
  }

  return (
    <div className="backup-center">
      <section className="backup-section">
        <h3>{t("backup.title")}</h3>
        <p className="account-help">{t("backup.help")}</p>
        <form className="account-form" aria-busy={busy === "export"} onSubmit={createBackup}>
          <fieldset disabled={Boolean(busy)}>
            <label className="account-field">
              <span>{t("backup.passwordLabel")}</span>
              <input type="password" name="backup-password" autoComplete="new-password" minLength={8} maxLength={256}
                required value={exportPassword} onChange={(event) => setExportPassword(event.target.value)} />
            </label>
            <label className="account-field">
              <span>{t("backup.repeatLabel")}</span>
              <input type="password" name="backup-repeat" autoComplete="new-password" minLength={8} maxLength={256}
                required value={exportRepeat} onChange={(event) => setExportRepeat(event.target.value)} />
            </label>
            <div className="backup-options" role="group" aria-label={t("backup.optionsAria")}>
              <label className="backup-option">
                <input type="checkbox" checked={includes.credentials} onChange={(event) => toggle("credentials", event.target.checked)} />
                <span>{t("backup.credentials")}</span>
              </label>
              <label className="backup-option">
                <input type="checkbox" checked={includes.proxy} onChange={(event) => toggle("proxy", event.target.checked)} />
                <span>{t("backup.proxy")}</span>
              </label>
              <label className="backup-option">
                <input type="checkbox" checked={includes.sessions} onChange={(event) => toggle("sessions", event.target.checked)} />
                <span>{t("backup.sessions")} <small>{t("backup.sessionsNote")}</small></span>
              </label>
            </div>
          </fieldset>
          <button className="primary" type="submit" disabled={Boolean(busy)}>
            {busy === "export" ? <LoaderCircle className="import-spinner" aria-hidden="true" /> : <Shield aria-hidden="true" />}
            {busy === "export" ? t("common.saving") : t("backup.create")}
          </button>
        </form>
      </section>
      <section className="backup-section">
        <h3>{t("backup.restoreTitle")}</h3>
        <p className="account-help">{t("backup.restoreHelp")}</p>
        <form className="account-form" aria-busy={busy === "restore"} onSubmit={restoreBackup}>
          <fieldset disabled={Boolean(busy)}>
            <label className="account-field">
              <span>{t("backup.passwordLabel")}</span>
              <input type="password" name="restore-password" autoComplete="current-password" maxLength={256}
                required value={restorePassword} onChange={(event) => setRestorePassword(event.target.value)} />
            </label>
          </fieldset>
          <button type="submit" className="backup-restore-button" disabled={Boolean(busy)}>
            {busy === "restore" ? <LoaderCircle className="import-spinner" aria-hidden="true" /> : <UploadCloud aria-hidden="true" />}
            {busy === "restore" ? t("backup.restoring") : t("backup.restore")}
          </button>
        </form>
      </section>
      {done && <p className="backup-success" role="status"><Check aria-hidden="true" />{done}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  );
}
