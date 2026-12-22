import React, { useEffect, useState } from "react";
import { Copy, LockKeyhole, Minus, Square, X } from "lucide-react";
import { ReleaseUpdates } from "./ReleaseUpdates.jsx";

/** @param {{ locale: string, onReleaseOpen: () => void }} props */
export function WindowControls({ locale, onReleaseOpen }) {
  const [maximized, setMaximized] = useState(false);
  const controls = window.planeDesktop;
  useEffect(() => controls.onMaximized(setMaximized), [controls]);

  return (
    <>
      <div className="desktop-drag" aria-hidden="true" />
      <div className="window-controls" role="group" aria-label="Управление окном">
        <ReleaseUpdates locale={locale} controls={controls} onOpen={onReleaseOpen} />
        <button type="button" onClick={controls.lock} aria-label="Заблокировать хранилище" title="Заблокировать хранилище">
          <LockKeyhole aria-hidden="true" />
        </button>
        <button type="button" onClick={controls.minimize} aria-label="Свернуть" title="Свернуть">
          <Minus aria-hidden="true" />
        </button>
        <button type="button" onClick={controls.toggleMaximize} aria-label={maximized ? "Восстановить" : "Развернуть"}
          title={maximized ? "Восстановить" : "Развернуть"}>
          {maximized ? <Copy aria-hidden="true" /> : <Square aria-hidden="true" />}
        </button>
        <button type="button" onClick={controls.close} aria-label="Закрыть Plane" title="Закрыть Plane">
          <X aria-hidden="true" />
        </button>
      </div>
    </>
  );
}
