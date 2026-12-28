import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CircleAlert, LoaderCircle, Shield } from "lucide-react";
import { failureMessage } from "./i18n.js";
import { get, post } from "./profiles.js";
import { twoFactorLimits } from "./two-factor.js";

/** @typedef {import("./types/contracts.js").AccountProfile} AccountProfile */
/** @typedef {import("./two-factor.js").TwoFactorStatus} TwoFactorStatus */
/** @typedef {"enabled" | "changed" | "removed"} TwoFactorOutcome */

/**
 * Dialog for enabling, changing and disabling the Telegram two-step verification password.
 * Passwords live only in form state and are sent to the local Plane API.
 *
 * @param {{
 *   account: AccountProfile,
 *   onBusy: (busy: boolean) => void,
 *   onSaved: (outcome: TwoFactorOutcome) => void,
 *   onClose: () => void,
 * }} props
 */
export function TwoFactorSettings({ account, onBusy, onSaved, onClose }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState(/** @type {TwoFactorStatus | null} */ (null));
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(/** @type {unknown} */ (null));
  const [reload, setReload] = useState(0);
  const [removing, setRemoving] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [hint, setHint] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const mounted = useRef(true);
  const removeInput = useRef(/** @type {HTMLInputElement | null} */ (null));

  useEffect(() => {
    if (removing) removeInput.current?.focus();
  }, [removing]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      onBusy(false);
    };
  }, [onBusy]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    get(`accounts/${account.id}/two-factor`).then((result) => {
      if (!active) return;
      const value = result && typeof result === "object" ? result : {};
      setStatus({
        enabled: Boolean(value.enabled),
        hint: typeof value.hint === "string" ? value.hint : "",
        hasRecovery: Boolean(value.hasRecovery),
      });
      setHint(typeof value.hint === "string" ? value.hint : "");
      setLoading(false);
    }, (failure) => {
      if (!active) return;
      setLoadError(failure);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [account.id, reload]);

  /** @param {boolean} remove */
  function validate(remove) {
    if (!status) return "";
    if ((remove || status.enabled) && !currentPassword) return t("twoFactor.currentRequired");
    if (remove) return "";
    if (!password) return t("errors.TWO_FACTOR_PASSWORD_REQUIRED");
    if ([...password].length < twoFactorLimits.minPasswordLength) {
      return t("errors.TWO_FACTOR_PASSWORD_SHORT", { min: twoFactorLimits.minPasswordLength });
    }
    if (password !== confirm) return t("twoFactor.passwordsMismatch");
    return "";
  }

  /** @param {import("react").FormEvent<HTMLFormElement>} event */
  async function submit(event) {
    event.preventDefault();
    if (!status || saving) return;
    const problem = validate(removing);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError("");
    onBusy(true);
    try {
      await post(`accounts/${account.id}/two-factor`, removing
        ? { action: "remove", currentPassword }
        : status.enabled
          ? { action: "change", currentPassword, password, hint }
          : { action: "enable", password, hint });
      if (!mounted.current) return;
      setCurrentPassword("");
      setPassword("");
      setConfirm("");
      setSaving(false);
      onBusy(false);
      onSaved(removing ? "removed" : status.enabled ? "changed" : "enabled");
    } catch (failure) {
      if (!mounted.current) return;
      setError(failureMessage(failure, t));
      setSaving(false);
      onBusy(false);
    }
  }

  const enabled = Boolean(status?.enabled);
  const title = loading || !status ? t("twoFactor.title")
    : removing ? t("twoFactor.removeTitle")
      : enabled ? t("twoFactor.changeTitle") : t("twoFactor.setupTitle");

  return (
    <>
      <h2 id="account-dialog-title">{title}</h2>
      {loading ? (
        <p className="account-help two-factor-loading" role="status">
          <LoaderCircle className="import-spinner" aria-hidden="true" />{t("twoFactor.loading")}
        </p>
      ) : !status ? (
        <div className="two-factor-form">
          <p className="form-error" role="alert">
            <CircleAlert aria-hidden="true" />{loadError ? failureMessage(loadError, t) : t("errors.TELEGRAM_FAILED")}
          </p>
          <div className="dialog-actions">
            <button type="button" onClick={onClose}>{t("common.close")}</button>
            <button type="button" autoFocus onClick={() => {
              setError("");
              setReload((value) => value + 1);
            }}>{t("twoFactor.retry")}</button>
          </div>
        </div>
      ) : removing ? (
        <>
          <div className="dialog-warning two-factor-warning" role="note">
            <p>{t("twoFactor.removeHelp")}</p>
          </div>
          <form className="account-form two-factor-form" onSubmit={submit} aria-busy={saving} noValidate>
            <fieldset disabled={saving}>
              <label className="account-field">
                <span>{t("twoFactor.currentPassword")}</span>
                <input ref={removeInput} type="password" name="currentPassword" autoComplete="current-password"
                  maxLength={twoFactorLimits.maxCurrentPasswordBytes} value={currentPassword} autoFocus
                  onChange={(event) => {
                    setCurrentPassword(event.target.value);
                    setError("");
                  }} />
              </label>
            </fieldset>
            {error && <p className="form-error" role="alert"><CircleAlert aria-hidden="true" />{error}</p>}
            <div className="dialog-actions">
              <button type="button" disabled={saving} onClick={() => {
                setError("");
                setRemoving(false);
              }}>{t("twoFactor.back")}</button>
              <button className="danger-action" type="submit" disabled={saving}>
                {saving ? <LoaderCircle className="import-spinner" aria-hidden="true" /> : null}
                {saving ? t("twoFactor.removing") : t("twoFactor.removeSubmit")}
              </button>
            </div>
          </form>
        </>
      ) : (
        <>
          <p className="account-help">{enabled ? t("twoFactor.changeHelp") : t("twoFactor.setupHelp")}</p>
          <form className="account-form two-factor-form" onSubmit={submit} aria-busy={saving} noValidate>
            <fieldset disabled={saving}>
              {enabled && (
                <label className="account-field">
                  <span>{t("twoFactor.currentPassword")}</span>
                  <input type="password" name="currentPassword" autoComplete="current-password"
                    maxLength={twoFactorLimits.maxCurrentPasswordBytes} value={currentPassword} autoFocus
                    onChange={(event) => {
                      setCurrentPassword(event.target.value);
                      setError("");
                    }} />
                </label>
              )}
              <label className="account-field">
                <span>{t("twoFactor.newPassword")}</span>
                <input type="password" name="newPassword" autoComplete="new-password"
                  minLength={twoFactorLimits.minPasswordLength} maxLength={twoFactorLimits.maxPasswordBytes}
                  aria-describedby="two-factor-password-hint" value={password} autoFocus={!enabled}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    setError("");
                  }} />
                <small id="two-factor-password-hint" className="two-factor-requirement">
                  {t("twoFactor.passwordRequirement", { min: twoFactorLimits.minPasswordLength })}
                </small>
              </label>
              <label className="account-field">
                <span>{t("twoFactor.confirmPassword")}</span>
                <input type="password" name="confirmPassword" autoComplete="new-password"
                  minLength={twoFactorLimits.minPasswordLength} maxLength={twoFactorLimits.maxPasswordBytes}
                  value={confirm}
                  onChange={(event) => {
                    setConfirm(event.target.value);
                    setError("");
                  }} />
              </label>
              <label className="account-field">
                <span>{t("twoFactor.hint")}</span>
                <input type="text" name="hint" autoComplete="off" maxLength={twoFactorLimits.maxHintLength}
                  placeholder={t("twoFactor.hintPlaceholder")} value={hint}
                  onChange={(event) => {
                    setHint(event.target.value);
                    setError("");
                  }} />
              </label>
            </fieldset>
            {error && <p className="form-error" role="alert"><CircleAlert aria-hidden="true" />{error}</p>}
            <button className="primary" type="submit" disabled={saving}>
              {saving ? <LoaderCircle className="import-spinner" aria-hidden="true" /> : <Shield aria-hidden="true" />}
              {saving ? t("twoFactor.saving") : enabled ? t("twoFactor.changeSubmit") : t("twoFactor.setupSubmit")}
            </button>
            {enabled && (
              <button className="change-phone two-factor-disable-toggle" type="button" disabled={saving}
                onClick={() => {
                  setError("");
                  setRemoving(true);
                  setPassword("");
                  setConfirm("");
                }}>
                {t("twoFactor.disableAction")}
              </button>
            )}
          </form>
        </>
      )}
    </>
  );
}
