import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, KeyRound } from "lucide-react";
import { failureMessage } from "./i18n.js";
import { post } from "./profiles.js";
import { ProxySettings } from "./ProxySettings.jsx";

/** @param {{ onSaved: () => void, onBusy?: (busy: boolean) => void, showProxy?: boolean }} props */
export function ApiSettings({ onSaved, onBusy, showProxy = true }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(/** @type {unknown} */ (null));

  /** @param {import("react").FormEvent<HTMLFormElement>} event */
  async function save(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    onBusy?.(true);
    setError(null);
    const fields = new FormData(event.currentTarget);
    try {
      await post("config", { apiId: fields.get("apiId"), apiHash: fields.get("apiHash") });
      onSaved();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  }

  return (
    <>
      <form className="account-form api-form" onSubmit={save} aria-busy={busy}>
        <fieldset disabled={busy}>
          <label className="account-field">
            <span>API ID</span>
            <input name="apiId" inputMode="numeric" pattern="[0-9]{1,10}" autoComplete="off" maxLength={10} required />
          </label>
          <label className="account-field">
            <span>API Hash</span>
            <input name="apiHash" type="password" pattern="[a-fA-F0-9]{32}" autoComplete="off" maxLength={32} required />
          </label>
        </fieldset>
        {error && <p className="form-error" role="alert">{failureMessage(error, t)}</p>}
        <button className="primary" type="submit" disabled={busy}>
          <KeyRound aria-hidden="true" />{busy ? t("api.saving") : t("api.save")}
        </button>
        <a className="api-link" href="https://my.telegram.org/apps" target="_blank" rel="noreferrer">
          {t("api.getCredentials")} <ArrowUpRight aria-hidden="true" />
        </a>
      </form>
      {showProxy && <ProxySettings onBusy={onBusy} />}
    </>
  );
}
