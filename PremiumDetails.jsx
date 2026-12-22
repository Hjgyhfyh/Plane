import React, { useEffect, useState } from "react";
import { CalendarDays, Check, Sparkles, X } from "lucide-react";
import { accountPremium, post } from "./profiles.js";

const dateLabel = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric" });
const monthsLabel = new Intl.NumberFormat("ru-RU", { style: "unit", unit: "month", unitDisplay: "long" });
const daysLabel = new Intl.NumberFormat("ru-RU", { style: "unit", unit: "day", unitDisplay: "long" });

function daysUntil(date, now = new Date()) {
  const utcDay = (value) => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());
  return Math.round((utcDay(date) - utcDay(now)) / 86_400_000);
}

export function PremiumDetails({ user, enabled, onProfileChange }) {
  const [details, setDetails] = useState(null);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!enabled) return;
    const request = new AbortController();
    setLoading(true);
    accountPremium(user.id, request.signal).then((value) => {
      if (request.signal.aborted) return;
      setDetails(value);
      onProfileChange(user.id, "premium", value.active);
    }).catch(() => {}).finally(() => {
      if (!request.signal.aborted) setLoading(false);
    });
    return () => request.abort();
  }, [enabled, user.id, onProfileChange]);

  async function save(date) {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await post(`accounts/${user.id}/premium-end`, { date });
      onProfileChange(user.id, "premiumEndsOn", date);
      setEditing(false);
    } catch (failure) {
      setError(failure instanceof TypeError ? "Не удалось связаться с Plane." : failure.message);
    } finally {
      setSaving(false);
    }
  }

  const active = details?.active ?? user.premium;
  const knownDate = details?.date;
  const manual = user.premiumEndsOn;
  const date = knownDate ? new Date(knownDate.timestamp) : manual ? new Date(manual + "T00:00:00") : null;
  const days = date ? daysUntil(date) : null;
  const datePrefix = knownDate?.kind === "renewal" ? "Продление" : "До";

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
              <span>{days > 0 ? daysLabel.format(days) : days === 0 ? "Сегодня" : "Дата прошла"}</span>
            </div>
          )}
          {details?.months && <p>Период подписки · {monthsLabel.format(details.months)}</p>}
          {details?.status && !knownDate && <p>{details.status}</p>}
          {!date && !details?.months && !details?.status && <p>{loading ? "Проверяем срок…" : "Срок недоступен"}</p>}
          {!knownDate && (
            editing ? (
              <form className="premium-date-form" onSubmit={(event) => {
                event.preventDefault();
                const value = new FormData(event.currentTarget).get("date");
                if (value) void save(value);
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
