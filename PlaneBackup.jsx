import React, { useState } from "react";
import { Check, LoaderCircle, Shield, UploadCloud } from "lucide-react";

function fileName(path) {
  return typeof path === "string" ? path.split(/[\\/]/).pop() || path : "";
}

export function PlaneBackup({ onBusy }) {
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
      setError(failure?.message || "Не удалось выполнить операцию.");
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
      setError("Резервные копии доступны в приложении Plane для Windows.");
      return;
    }
    if ([...exportPassword].length < 8) {
      setError("Пароль резервной копии должен содержать не менее 8 символов.");
      return;
    }
    if (exportPassword !== exportRepeat) {
      setError("Пароли не совпадают.");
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
      if (result?.error) throw new Error(result.error);
      setDone(`Копия сохранена: ${fileName(result.path)}. Аккаунтов: ${result.accounts}.`);
    });
  }

  async function restoreBackup(event) {
    event.preventDefault();
    if (!desktop?.restoreBackup) {
      setError("Восстановление доступно в приложении Plane для Windows.");
      return;
    }
    if (!restorePassword) {
      setError("Введите пароль резервной копии.");
      return;
    }
    await run("restore", async () => {
      const result = await desktop.restoreBackup(restorePassword);
      if (result?.canceled) return;
      if (result?.error) throw new Error(result.error);
      setDone("Хранилище восстановлено из резервной копии.");
    });
  }

  function toggle(name, checked) {
    setIncludes((current) => ({ ...current, [name]: checked }));
  }

  return (
    <div className="backup-center">
      <section className="backup-section">
        <h3>Резервная копия Plane</h3>
        <p className="account-help">Профили и локальные метки в зашифрованном файле. Пароль не восстанавливается: без него копию открыть нельзя.</p>
        <form className="account-form" aria-busy={busy === "export"} onSubmit={createBackup}>
          <fieldset disabled={Boolean(busy)}>
            <label className="account-field">
              <span>Пароль резервной копии</span>
              <input type="password" name="backup-password" autoComplete="new-password" minLength={8} maxLength={256}
                required value={exportPassword} onChange={(event) => setExportPassword(event.target.value)} />
            </label>
            <label className="account-field">
              <span>Повторите пароль</span>
              <input type="password" name="backup-repeat" autoComplete="new-password" minLength={8} maxLength={256}
                required value={exportRepeat} onChange={(event) => setExportRepeat(event.target.value)} />
            </label>
            <div className="backup-options" role="group" aria-label="Состав резервной копии">
              <label className="backup-option">
                <input type="checkbox" checked={includes.credentials} onChange={(event) => toggle("credentials", event.target.checked)} />
                <span>API ID и API Hash</span>
              </label>
              <label className="backup-option">
                <input type="checkbox" checked={includes.proxy} onChange={(event) => toggle("proxy", event.target.checked)} />
                <span>Настройки прокси</span>
              </label>
              <label className="backup-option">
                <input type="checkbox" checked={includes.sessions} onChange={(event) => toggle("sessions", event.target.checked)} />
                <span>Действующие сессии <small>нужно отдельное подтверждение</small></span>
              </label>
            </div>
          </fieldset>
          <button className="primary" type="submit" disabled={Boolean(busy)}>
            {busy === "export" ? <LoaderCircle className="import-spinner" aria-hidden="true" /> : <Shield aria-hidden="true" />}
            {busy === "export" ? "Сохранение…" : "Создать резервную копию"}
          </button>
        </form>
      </section>
      <section className="backup-section">
        <h3>Восстановление</h3>
        <p className="account-help">Plane проверит копию и заменит данные только после проверки. Текущая база сохраняется отдельным файлом.</p>
        <form className="account-form" aria-busy={busy === "restore"} onSubmit={restoreBackup}>
          <fieldset disabled={Boolean(busy)}>
            <label className="account-field">
              <span>Пароль резервной копии</span>
              <input type="password" name="restore-password" autoComplete="current-password" maxLength={256}
                required value={restorePassword} onChange={(event) => setRestorePassword(event.target.value)} />
            </label>
          </fieldset>
          <button type="submit" className="backup-restore-button" disabled={Boolean(busy)}>
            {busy === "restore" ? <LoaderCircle className="import-spinner" aria-hidden="true" /> : <UploadCloud aria-hidden="true" />}
            {busy === "restore" ? "Восстановление…" : "Восстановить из копии"}
          </button>
        </form>
      </section>
      {done && <p className="backup-success" role="status"><Check aria-hidden="true" />{done}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  );
}
