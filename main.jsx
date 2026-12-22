import React from "react";
import { createRoot } from "react-dom/client";
import { Accounts } from "./Accounts.jsx";
import "./desktop.css";
if (window.planeDesktop) {
  document.documentElement.classList.add("plane-desktop");
  for (const event of ["pointerdown", "keydown", "wheel"]) {
    window.addEventListener(event, (activity) => {
      if (activity.isTrusted) window.planeDesktop.activity();
    }, { passive: true });
  }
}
const root = createRoot(document.getElementById("root"));

async function loadConfig() {
  const response = await fetch("/api/config", { signal: AbortSignal.timeout(5_000) });
  if (!response.ok) throw new Error("Plane недоступен.");
  return response.json();
}

async function checkVersion(version) {
  try {
    const current = await loadConfig();
    if (current.version && current.version !== version) {
      location.reload();
      return;
    }
  } catch {
    // The server can be briefly unavailable during an update.
  }
  setTimeout(() => checkVersion(version), 5_000);
}

loadConfig()
  .then((config) => {
    root.render(<Accounts configured={config.configured} pause={config.pause} />);
    if (config.version) setTimeout(() => checkVersion(config.version), 5_000);
  })
  .catch(() =>
    root.render(
      <button onClick={() => location.reload()}>
        Ошибка подключения · Повторить
      </button>,
    ),
  );
