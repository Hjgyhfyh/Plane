import React, { useMemo, useState } from "react";
import LiquidGlass from "liquid-glass-react";
import { Check, LoaderCircle, Shield } from "lucide-react";

function fileName(path) {
  return typeof path === "string" ? path.split(/[\\/]/).pop() || path : "";
}

export function GroupExport({ profiles, onBusy }) {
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
      setError("Выберите аккаунты для архива.");
      return;
    }
    if (!desktop?.exportBackup) {
      setError("Защищённый архив доступен в приложении Plane для Windows.");
      return;
    }
    if ([...password].length < 8) {
      setError("Пароль архива должен содержать не менее 8 символов.");
      return;
    }
    if (password !== repeat) {
      setError("Пароли не совпадают.");
      return;
    }
    if (!confirmed) {
      setError("Подтвердите экспорт выбранных профилей в зашифрованный архив.");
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
      if (result?.error) throw new Error(result.error);
      const sessionsText = result.sessions ? `, сессий: ${result.sessions}` : "";
      setDone(`Архив сохранён: ${fileName(result.path)}. Профилей: ${result.accounts}${sessionsText}.`);
    } catch (failure) {
      setError(failure?.message || "Не удалось создать защищённый архив.");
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
            <strong>Выбранные профили: {accounts.length}</strong>
            <p>{names.join(", ")}{rest > 0 ? ` и ещё ${rest}` : ""}</p>
          </div>
        </div>
      </LiquidGlass>
      <p className="account-help">
        Только зашифрованный архив .planebackup: открытой выгрузки группы сессий нет.
        Это копия выбранных профилей, а не всей базы Plane; восстановление заменит текущие данные Plane.
      </p>
      <form className="account-form" aria-busy={busy} onSubmit={createArchive}>
        <fieldset disabled={busy}>
          <label className="account-field">
            <span>Пароль архива</span>
            <input type="password" name="group-password" autoComplete="new-password" minLength={8} maxLength={256}
              required value={password} onChange={(event) => setPassword(event.target.value)} />
          </label>
          <label className="account-field">
            <span>Повторите пароль</span>
            <input type="password" name="group-repeat" autoComplete="new-password" minLength={8} maxLength={256}
              required value={repeat} onChange={(event) => setRepeat(event.target.value)} />
          </label>
          <div className="backup-options" role="group" aria-label="Состав архива">
            <label className="backup-option">
              <input type="checkbox" checked={sessions} onChange={(event) => setSessions(event.target.checked)} />
              <span>Действующие сессии выбранных аккаунтов <small>нужно отдельное подтверждение</small></span>
            </label>
            <label className="backup-option">
              <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
              <span>Подтверждаю экспорт выбранных профилей в зашифрованный архив</span>
            </label>
          </div>
        </fieldset>
        <button className="primary" type="submit" disabled={busy || !confirmed || !accounts.length}>
          {busy ? <LoaderCircle className="import-spinner" aria-hidden="true" /> : <Shield aria-hidden="true" />}
          {busy ? "Сохранение…" : "Создать защищённый архив"}
        </button>
      </form>
      {done && <p className="backup-success" role="status"><Check aria-hidden="true" />{done}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  );
}
