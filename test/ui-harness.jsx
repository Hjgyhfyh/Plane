import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import "../theme.css";
import "../style.css";
import { AddAccount } from "../AddAccount.jsx";
import { ApiSettings } from "../ApiSettings.jsx";
import { BackupImport } from "../BackupImport.jsx";
import { ReleaseUpdates } from "../ReleaseUpdates.jsx";

const params = new URLSearchParams(location.search);
const scenario = params.get("case") ?? "buttons";
const theme = params.get("theme");

// Synthetic neutral palette mirroring the #31 palette contract: an app theme
// overrides the shared glass variables and the button state tokens.
if (theme === "neutral") {
  const style = document.createElement("style");
  style.textContent = `
    :root[data-theme="neutral"] {
      --glass-edge: #ffffff1f;
      --glass-edge-hover: #ffffff38;
      --glass-light: inset 0 1px 0 #ffffff1c;
      --glass-clear: linear-gradient(155deg, #ffffff14, #ffffff05 55%, #ffffff0a);
      --glass-control: linear-gradient(160deg, #ffffff20, #ffffff0b 64%, #ffffff14);
      --glass-regular: linear-gradient(152deg, #2b2b2b, #1b1b1b 61%, #222222);
      --text-secondary: #c9c9c9;
      --text-muted: #a6a6a6;
      --accent-strong: #ededed;
      --button-focus: #f2f2f2;
      --button-disabled-text: #b8b8b8;
      --button-disabled-bg: #1b1b1b;
      --button-primary-text: #171717;
      --button-primary-bg: linear-gradient(170deg, #fafafa, #d4d4d4);
      --button-primary-bg-hover: linear-gradient(170deg, #ffffff, #e0e0e0);
      --button-primary-bg-active: linear-gradient(170deg, #e8e8e8, #c6c6c6);
      --button-primary-bg-disabled: linear-gradient(170deg, #d2d2d2, #b0b0b0);
      --button-primary-border: #ffffff5c;
      --button-primary-border-disabled: #ffffff36;
      --button-primary-shadow: inset 0 1px #fff, 0 6px 20px #00000058;
      --button-primary-shadow-disabled: inset 0 1px #ffffff80, 0 2px 8px #00000038;
    }
  `;
  document.head.append(style);
}
if (theme) document.documentElement.dataset.theme = theme;

const requests = [];
const pending = [];
let releaseRequest = null;

window.fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("/api/")) {
    requests.push({ url, method: init?.method ?? "GET", body: init?.body instanceof FormData ? "form" : init?.body });
    return new Promise((resolve, reject) => pending.push({ resolve, reject }));
  }
  return Promise.reject(new Error(`Unexpected fetch: ${url}`));
};

window.__uiTest = {
  requests,
  pendingCount: () => pending.length,
  respond({ status = 200, body = {} } = {}) {
    const item = pending.shift();
    if (!item) throw new Error("No pending API request");
    item.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
  },
  release: {
    pending: () => Boolean(releaseRequest),
    resolve(status = { currentVersion: "1.2.3", availableVersion: "1.3.0", lastCheckedAt: null, releases: [] }) {
      const item = releaseRequest;
      releaseRequest = null;
      if (!item) throw new Error("No pending release request");
      item.resolve(status);
      return status;
    },
    reject() {
      const item = releaseRequest;
      releaseRequest = null;
      if (!item) throw new Error("No pending release request");
      item.reject(new Error("synthetic release failure"));
    },
  },
};

const releaseControls = {
  releaseStatus: async () => ({ currentVersion: "1.2.3", availableVersion: null, lastCheckedAt: null, releases: [] }),
  checkReleases: () => {
    requests.push({ url: "release:check", method: "IPC" });
    return new Promise((resolve, reject) => { releaseRequest = { resolve, reject }; });
  },
  openReleases: async () => true,
};

function AddDialog() {
  const [busy, setBusy] = useState(false);
  return (
    <dialog open className="add-dialog">
      <AddAccount initialFiles={null} onDropHandled={() => {}} busy={busy} setBusy={setBusy} onAdded={() => {}} />
    </dialog>
  );
}

function ImportDialog() {
  const [busy, setBusy] = useState(false);
  return (
    <dialog open className="add-dialog">
      <h2>Добавить аккаунт</h2>
      <BackupImport incomingFiles={null} onDropHandled={() => {}} busy={busy} setBusy={setBusy} onAdded={() => {}} />
    </dialog>
  );
}

function ApiWelcome() {
  const [saved, setSaved] = useState(false);
  return (
    <main className="plane-window">
      <div className="welcome api-welcome">
        <h1>Настройка Telegram</h1>
        <ApiSettings onSaved={() => setSaved(true)} showProxy={false} />
        {saved && <p data-test="saved">Сохранено</p>}
      </div>
    </main>
  );
}

function ReleaseScenario() {
  return (
    <main className="plane-window">
      <ReleaseUpdates locale="ru" controls={releaseControls} onOpen={() => {}} />
    </main>
  );
}

function ButtonCatalog() {
  return (
    <>
      <main className="plane-window">
        <div className="workspace">
          <aside>
            <button type="button" className="add" data-test="add">Добавить аккаунт</button>
            <button type="button" className="add" data-test="add-disabled" disabled>Добавить аккаунт</button>
            <button type="button" className="purge-inactive" data-test="purge" disabled aria-label="Очистить">×</button>
          </aside>
          <section>
            <button type="button" className="primary" data-test="primary">Добавить аккаунт</button>
            <button type="button" className="primary" data-test="primary-disabled" disabled>Добавляем аккаунты…</button>
            <div className="account-tabs segmented" role="group" aria-label="Вкладки">
              <button type="button" aria-pressed="true" data-test="seg-on-select">Профиль</button>
              <button type="button" data-test="seg-on-idle">Коды</button>
            </div>
            <div className="account-tabs segmented" role="group" aria-label="Вкладки заняты">
              <button type="button" aria-pressed="true" disabled data-test="seg-off-select">Профиль</button>
              <button type="button" disabled data-test="seg-off-idle">Коды</button>
            </div>
            <div className="account-backups">
              <button type="button" data-test="secondary">Скачать .session</button>
              <button type="button" disabled data-test="secondary-disabled">Скачиваем…</button>
            </div>
          </section>
        </div>
      </main>
      <div style={{ padding: 24, color: "white", background: "linear-gradient(152deg, #29283f, #191a2b 61%, #1f2136)" }}>
        <div className="dialog-actions">
          <button type="button" data-test="dialog-secondary">Отмена</button>
          <button type="button" className="danger-action" data-test="danger">Удалить</button>
        </div>
        <div className="dialog-actions">
          <button type="button" disabled data-test="dialog-secondary-disabled">Отмена</button>
          <button type="button" className="danger-action" disabled data-test="danger-disabled">Удаляем…</button>
        </div>
      </div>
    </>
  );
}

let content;
switch (scenario) {
  case "import": content = <ImportDialog />; break;
  case "api": content = <ApiWelcome />; break;
  case "add": content = <AddDialog />; break;
  case "release": content = <ReleaseScenario />; break;
  default: content = <ButtonCatalog />;
}
createRoot(document.getElementById("root")).render(content);
