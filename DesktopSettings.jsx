import React, { useEffect, useState } from "react";

const options = [
  {
    key: "trayEnabled",
    label: "Значок Plane в области уведомлений",
    hint: "Меню значка: открыть окно, «Заблокировать» и «Выйти». Закрытие окна блокирует хранилище.",
  },
  {
    key: "autoStart",
    label: "Запускать Plane при входе в Windows",
    hint: "Только с заблокированным хранилищем и без подключения аккаунтов",
  },
  {
    key: "loginNotifications",
    label: "Системные уведомления о событиях входа",
    hint: "Только во время явно начатой проверки, без имён, номеров и кодов",
  },
  {
    key: "copyLoginCode",
    label: "Копировать код входа в буфер обмена",
    hint: "По умолчанию выключено. Добавляет кнопку; код остаётся в буфере обмена до замены",
  },
];

export function DesktopSettings() {
  const desktop = window.planeDesktop;
  const [settings, setSettings] = useState(null);
  const [pending, setPending] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    desktop.desktopSettings().then((value) => {
      if (active) setSettings(value);
    }).catch(() => {
      if (active) setError("Не удалось загрузить настройки.");
    });
    const unsubscribe = desktop.onDesktopSettings?.((value) => {
      if (active) setSettings(value);
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [desktop]);

  async function change(key, checked) {
    if (pending) return;
    setPending(key);
    setError("");
    try {
      const result = await desktop.setDesktopSetting(key, checked);
      if (result?.settings) setSettings(result.settings);
      if (result?.error) setError(result.error);
    } catch {
      setError("Не удалось сохранить настройку.");
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="desktop-settings">
      {!settings && !error && <p>Загрузка настроек…</p>}
      {settings && options.map(({ key, label, hint }) => (
        <label className="desktop-setting" key={key}>
          <input type="checkbox" checked={settings[key] === true} aria-busy={pending === key || undefined}
            onChange={(event) => void change(key, event.target.checked)} />
          <span className="desktop-setting-text">
            <span className="desktop-setting-label">{label}</span>
            <span className="desktop-setting-hint">{hint}</span>
          </span>
        </label>
      ))}
      {error && <p className="form-error" role="alert">{error}</p>}
      <p className="desktop-settings-note">Настройки хранятся только на этом компьютере.</p>
      <button type="button" className="desktop-quit" onClick={() => desktop.quit()}>Выйти из Plane</button>
    </div>
  );
}
