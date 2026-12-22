import React, { useState } from "react";
import { CalendarDays, Check, Sparkles, X } from "lucide-react";
import { post } from "./profiles.js";
import { daysUntil } from "./catalog-values.js";

const dateLabel = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric" });
const monthsLabel = new Intl.NumberFormat("ru-RU", { style: "unit", unit: "month", unitDisplay: "long" });
const daysLabel = new Intl.NumberFormat("ru-RU", { style: "unit", unit: "day", unitDisplay: "long" });

/** @typedef {import("./types/contracts.js").AccountProfile} AccountProfile */

/** @param {{ user: AccountProfile, onProfileChange: (id: string, field: string, value: unknown) => void }} props */
export function PremiumDetails({ user, onProfileChange }) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  /** @param {string | null} date */
  async function save(date) {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await post(`accounts/${user.id}/premium-end`, { date });
      onProfileChange(user.id, "premiumEndsOn", date);
      setEditing(false);
    } catch (failure) {
      setError(failure instanceof TypeError ? "Не удалось связаться с Plane." : /** @type {{ message: string }} */ (failure).message);
    } finally {
      setSaving(false);
    }
  }

  const details = user.premiumDetails;
  const active = user.premium;
  const knownDate = details?.date;
  const manual = user.premiumEndsOn;
  const date = knownDate ? new Date(knownDate.timestamp) : manual ? new Date(manual + "T00:00:00") : null;
  const days = date ? daysUntil(date) : null;
  const datePrefix = knownDate ? knownDate.kind === "renewal" ? "Продление" : "Окончание" : "Указано вручную";

  return (
    <div className="premium-row">
      <dt><Sparkles className={active ? "premium-sparkles" : undefined} aria-hidden="true" />Premium</dt>
      <dd className={active ? "premium-active" : undefined}>
        {active ? "Активен" : "Нет подписки"}
      </dd>
      {active && (
        <dd className="premium-detail">
          {date && (
            <div className="premium-date-line">
              <span>{datePrefix} {dateLabel.format(date)}</span>
              <span>{/** @type {number} */ (days) > 0 ? daysLabel.format(/** @type {number} */ (days)) : days === 0 ? "Сегодня" : "Дата прошла"}</span>
            </div>
          )}
          {details?.months && <p>Период подписки · {monthsLabel.format(details.months)}</p>}
          {details?.status && !knownDate && <p>{details.status}</p>}
          {!date && !details?.months && !details?.status && <p>Срок недоступен</p>}
          {!knownDate && (
            editing ? (
              <form className="premium-date-form" onSubmit={(event) => {
                event.preventDefault();
                const value = new FormData(event.currentTarget).get("date");
                if (value) void save(/** @type {string} */ (value));
              }}>
                <input type="date" name="date" aria-label="Дата окончания Premium" defaultValue={manual || ""} required />
                <button type="submit" disabled={saving} aria-label="Сохранить дату"><Check aria-hidden="true" /></button>
                <button type="button" disabled={saving} aria-label="Отменить" onClick={() => setEditing(false)}>
                  <X aria-hidden="true" />
                </button>
                {manual && <button className="premium-date-clear" type="button" disabled={saving}
                  onClick={() => save(null)}>Убрать дату</button>}
              </form>
            ) : (
              <button type="button" className="premium-date-button" onClick={() => { setError(""); setEditing(true); }}>
                <CalendarDays aria-hidden="true" />{manual ? "Изменить дату" : "Указать дату"}
              </button>
            )
          )}
          {error && <p className="form-error" role="alert">{error}</p>}
        </dd>
      )}
    </div>
  );
}
