import React, { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { CalendarDays, Check, Sparkles, X } from "lucide-react";
import { daysUntil } from "./catalog-values.js";
import { failureMessage } from "./i18n.js";
import { isCalendarDate } from "./premium.js";
import { post } from "./profiles.js";

export function PremiumDetails({ user, onProfileChange }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language || "ru";
  const formatters = useMemo(() => ({
    date: new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric" }),
    months: new Intl.NumberFormat(locale, { style: "unit", unit: "month", unitDisplay: "long" }),
    days: new Intl.NumberFormat(locale, { style: "unit", unit: "day", unitDisplay: "long" }),
  }), [locale]);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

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

  const details = user.premiumDetails;
  const active = user.premium;
  const knownDate = details?.date && Number.isFinite(details.date.timestamp) ? details.date : null;
  const manual = user.premiumEndsOn;
  const date = knownDate ? new Date(knownDate.timestamp)
    : manual && isCalendarDate(manual) ? new Date(manual + "T00:00:00") : null;
  const validDate = date && Number.isFinite(date.getTime()) ? date : null;
  const days = validDate ? daysUntil(validDate) : null;
  const datePrefix = knownDate ? (knownDate.kind === "renewal" ? t("premium.renewal") : t("premium.expiry"))
    : t("premium.manual");

  return (
    <div className="premium-row">
      <dt><Sparkles className={active ? "premium-sparkles" : undefined} aria-hidden="true" />Premium</dt>
      <dd className={active ? "premium-active" : undefined}>
        {active ? t("premium.active") : t("premium.inactive")}
      </dd>
      {active && (
        <dd className="premium-detail">
          {validDate && (
            <div className="premium-date-line">
              <span>{datePrefix} {formatters.date.format(validDate)}</span>
              <span>{days > 0 ? formatters.days.format(days) : days === 0 ? t("premium.today") : t("premium.passed")}</span>
            </div>
          )}
          {details?.months && <p>{t("premium.period")} · {formatters.months.format(details.months)}</p>}
          {details?.status && !knownDate && <p>{details.status}</p>}
          {!validDate && !details?.months && !details?.status && <p>{t("premium.unavailable")}</p>}
          {!knownDate && (
            editing ? (
              <form className="premium-date-form" onSubmit={(event) => {
                event.preventDefault();
                const value = new FormData(event.currentTarget).get("date");
                if (value) void save(value);
              }}>
                <input type="date" name="date" aria-label={t("premium.endDateAria")} defaultValue={manual || ""} required />
                <button type="submit" disabled={saving} aria-label={t("premium.saveDate")}><Check aria-hidden="true" /></button>
                <button type="button" disabled={saving} aria-label={t("premium.cancelDate")} onClick={() => setEditing(false)}>
                  <X aria-hidden="true" />
                </button>
                {manual && <button className="premium-date-clear" type="button" disabled={saving}
                  onClick={() => save(null)}>{t("premium.removeDate")}</button>}
              </form>
            ) : (
              <button type="button" className="premium-date-button" onClick={() => { setError(null); setEditing(true); }}>
                <CalendarDays aria-hidden="true" />{manual ? t("premium.editDate") : t("premium.setDate")}
              </button>
            )
          )}
          {error && <p className="form-error" role="alert">{failureMessage(error, t)}</p>}
        </dd>
      )}
    </div>
  );
}
