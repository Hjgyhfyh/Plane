import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

const options = [
  { key: "trayEnabled", labelKey: "desktopSettings.trayLabel", hintKey: "desktopSettings.trayHint" },
  { key: "autoStart", labelKey: "desktopSettings.autoStartLabel", hintKey: "desktopSettings.autoStartHint" },
  {
    key: "loginNotifications",
    labelKey: "desktopSettings.notificationsLabel",
    hintKey: "desktopSettings.notificationsHint",
  },
  { key: "copyLoginCode", labelKey: "desktopSettings.copyLabel", hintKey: "desktopSettings.copyHint" },
];

export function DesktopSettings() {
  const { t } = useTranslation();
  const desktop = window.planeDesktop;
  const [settings, setSettings] = useState(null);
  const [pending, setPending] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    desktop.desktopSettings().then((value) => {
      if (active) setSettings(value);
    }).catch(() => {
      if (active) setError(t("desktopSettings.loadFailed"));
    });
    const unsubscribe = desktop.onDesktopSettings?.((value) => {
      if (active) setSettings(value);
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [desktop, t]);

  async function change(key, checked) {
    if (pending) return;
    setPending(key);
    setError("");
    try {
      const result = await desktop.setDesktopSetting(key, checked);
      if (result?.settings) setSettings(result.settings);
      if (result?.error) setError(result.error);
    } catch {
      setError(t("desktopSettings.saveFailed"));
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="desktop-settings">
      {!settings && !error && <p>{t("desktopSettings.loading")}</p>}
      {settings && options.map(({ key, labelKey, hintKey }) => (
        <label className="desktop-setting" key={key}>
          <input type="checkbox" checked={settings[key] === true} aria-busy={pending === key || undefined}
            onChange={(event) => void change(key, event.target.checked)} />
          <span className="desktop-setting-text">
            <span className="desktop-setting-label">{t(labelKey)}</span>
            <span className="desktop-setting-hint">{t(hintKey)}</span>
          </span>
        </label>
      ))}
      {error && <p className="form-error" role="alert">{error}</p>}
      <p className="desktop-settings-note">{t("desktopSettings.note")}</p>
      <button type="button" className="desktop-quit" onClick={() => desktop.quit()}>{t("desktopSettings.quit")}</button>
    </div>
  );
}
