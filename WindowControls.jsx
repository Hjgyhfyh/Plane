import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Copy, LockKeyhole, Minus, Square, X } from "lucide-react";
import { ReleaseUpdates } from "./ReleaseUpdates.jsx";

/** @param {{ locale: string, onReleaseOpen: () => void }} props */
export function WindowControls({ locale, onReleaseOpen }) {
  const [maximized, setMaximized] = useState(false);
  const { t } = useTranslation();
  const controls = window.planeDesktop;
  useEffect(() => controls.onMaximized(setMaximized), [controls]);

  return (
    <>
      <div className="desktop-drag" aria-hidden="true" />
      <div className="window-controls" role="group" lang={locale} aria-label={t("window.controls")}>
        <ReleaseUpdates locale={locale} controls={controls} onOpen={onReleaseOpen} />
        <button type="button" onClick={controls.lock} aria-label={t("window.lock")} title={t("window.lock")}>
          <LockKeyhole aria-hidden="true" />
        </button>
        <button type="button" onClick={controls.minimize} aria-label={t("window.minimize")} title={t("window.minimize")}>
          <Minus aria-hidden="true" />
        </button>
        <button type="button" onClick={controls.toggleMaximize}
          aria-label={maximized ? t("window.restore") : t("window.maximize")}
          title={maximized ? t("window.restore") : t("window.maximize")}>
          {maximized ? <Copy aria-hidden="true" /> : <Square aria-hidden="true" />}
        </button>
        <button type="button" onClick={controls.close} aria-label={t("window.close")} title={t("window.close")}>
          <X aria-hidden="true" />
        </button>
      </div>
    </>
  );
}
