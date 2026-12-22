import React from "react";
import { createRoot } from "react-dom/client";
import "./theme.css";
import { Accounts } from "./Accounts.jsx";
import "./desktop.css";
import "./desktop/window-controls.css";
if (window.planeDesktop) {
  document.documentElement.classList.add("plane-desktop");
  for (const event of ["pointerdown", "keydown", "wheel"]) {
    window.addEventListener(event, (activity) => {
      if (activity.isTrusted) window.planeDesktop.activity();
    }, { passive: true });
  }
}
const root = createRoot(document.getElementById("root"));
/** @type {string | undefined} */
let version;
let configRequest = 0;

async function updateConfig() {
  const request = ++configRequest;
  const response = await fetch("/api/config", { signal: AbortSignal.timeout(5_000) });
  if (!response.ok) throw new Error("Plane недоступен.");
  const config = await response.json();
  if (request !== configRequest) return;
  if (version && config.version && config.version !== version) {
    location.reload();
    return;
  }
  version = config.version ?? version;
  root.render(<Accounts configured={config.configured} pause={config.pause} initialLocale={config.locale}
    onPauseAcknowledged={updateConfig} />);
}

async function checkConfig() {
  try {
    if (!document.hidden) await updateConfig();
  } catch {
    // Keep the catalogue open if the service is briefly unavailable.
  }
  setTimeout(checkConfig, 5_000);
}

updateConfig()
  .then(() => setTimeout(checkConfig, 5_000))
  .catch(() =>
    root.render(
      <button onClick={() => location.reload()}>
        Ошибка подключения · Повторить
      </button>,
    ),
  );
