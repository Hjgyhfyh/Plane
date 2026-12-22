import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { CalendarDays, Check, Sparkles, X } from "lucide-react";
import { failureMessage } from "./i18n.js";
import { premiumView } from "./premium-display.js";
import { post } from "./profiles.js";

/** @typedef {import("./types/contracts.js").AccountProfile} AccountProfile */

/** @param {{ user: AccountProfile, onProfileChange: (id: string, field: string, value: unknown) => void }} props */
export function PremiumDetails({ user, onProfileChange }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language || "ru";
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(/** @type {unknown} */ (null));

  /** @param {string | null} date */
  async function save(date) {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await post(`accounts/${user.id}/premium-end`, { date });
      onProfileChange(user.id, "premiumEndsOn", date);
      setEditing(false);
    } catch (failure) {
      setError(failure);
    } finally {
      setSaving(false);
    }
  }

  const view = premiumView(user, { locale, t });
  const active = view.active;

  return (
    <div className="premium-row">
      <dt><Sparkles className={active ? "premium-sparkles" : undefined} aria-hidden="true" />{view.title}</dt>
      <dd className={active ? "premium-active" : undefined}>
        {active ? t("premium.active") : t("premium.inactive")}
      </dd>
      {active && (
        <dd className="premium-detail">
          {view.hasDate ? (
            <div className="premium-date-line">
              <span>{view.dateLabel} {view.dateText}</span>
              <span>{view.daysText}</span>
            </div>
          ) : (
            <p className="premium-unknown-date">{view.dateLabel}</p>
          )}
          {view.editable && (
            editing ? (
              <form className="premium-date-form" onSubmit={(event) => {
                event.preventDefault();
                const value = new FormData(event.currentTarget).get("date");
                if (value) void save(/** @type {string} */ (value));
              }}>
                <input type="date" name="date" aria-label={t("premium.endDateAria")} defaultValue={view.manual || ""} required />
                <button type="submit" disabled={saving} aria-label={t("premium.saveDate")}><Check aria-hidden="true" /></button>
                <button type="button" disabled={saving} aria-label={t("premium.cancelDate")} onClick={() => setEditing(false)}>
                  <X aria-hidden="true" />
                </button>
                {view.hasManual && <button className="premium-date-clear" type="button" disabled={saving}
                  onClick={() => save(null)}>{t("premium.removeDate")}</button>}
              </form>
            ) : (
              <button type="button" className="premium-date-button" onClick={() => { setError(null); setEditing(true); }}>
                <CalendarDays aria-hidden="true" />{view.hasManual ? t("premium.editDate") : t("premium.setDate")}
              </button>
            )
          )}
          {error && <p className="form-error" role="alert">{failureMessage(error, t)}</p>}
        </dd>
      )}
    </div>
  );
}
