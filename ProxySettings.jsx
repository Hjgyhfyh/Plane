import React, { useEffect, useState } from "react";
import { Link2, ShieldCheck, Trash2 } from "lucide-react";
import { del, get, post } from "./profiles.js";

const emptyView = {
  mode: "direct", protocol: "direct", configured: false, valid: true,
  masked: null, warning: null, host: null, port: null, secure: true,
};

function failureMessage(failure) {
  return failure instanceof TypeError ? "Не удалось связаться с Plane." : failure.message;
}

export function ProxySettings({ onBusy }) {
  const [view, setView] = useState(emptyView);
  const [loading, setLoading] = useState(true);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [result, setResult] = useState(null);

  useEffect(() => {
    let active = true;
    get("proxy").then((data) => {
      if (active) setView(data);
    }).catch((failure) => {
      if (active) setError(failureMessage(failure));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);

  async function run(action, work) {
    if (busy) return;
    setBusy(action);
    onBusy?.(true);
    setError("");
    setNotice("");
    if (action !== "check") setResult(null);
    try {
      await work();
    } catch (failure) {
      setError(failureMessage(failure));
    } finally {
      setBusy("");
      onBusy?.(false);
    }
  }

  function save(event) {
    event.preventDefault();
    const candidate = url.trim();
    if (!candidate) {
      setError("Вставьте адрес прокси.");
      return;
    }
    return run("save", async () => {
      const data = await post("proxy", { url: candidate });
      setView(data);
      setUrl("");
      setResult(null);
      setNotice("Прокси сохранён");
    });
  }

  function remove() {
    return run("remove", async () => {
      const data = await del("proxy");
      setView(data);
      setUrl("");
      setResult(null);
      setNotice("Прокси удалён. Используется прямое подключение");
    });
  }

  function check() {
    const candidate = url.trim();
    return run("check", async () => {
      setResult(null);
      const data = await post("proxy/check", candidate ? { url: candidate } : {});
      setResult(data);
    });
  }

  const resultClass = result?.ok
    ? (result.routeChecked ? "proxy-result-ok" : "proxy-result-warn")
    : "form-error";
  const warning = result ? result.warning : view.warning;

  return (
    <form className="account-form api-form proxy-form" onSubmit={save} aria-busy={Boolean(busy)}>
      <div className="proxy-heading">
        <h3>Прокси Telegram</h3>
        <p>Используется только для запросов Telegram в Plane. Системные прокси Windows не меняются.</p>
      </div>
      <div className="proxy-current">
        {loading ? "Загрузка настроек прокси…" : !view.valid ? (
          <span className="form-error" role="alert">{view.error || "Сохранённый прокси настроен неверно."}</span>
        ) : view.configured ? (
          <>Сохранённый прокси: <code>{view.masked}</code></>
        ) : "Прокси не используется: прямое подключение"}
      </div>
      <fieldset disabled={Boolean(busy)}>
        <label className="account-field">
          <span>Адрес прокси</span>
          <input name="proxyUrl" type="password" autoComplete="off" spellCheck={false} maxLength={4096}
            placeholder="socks5://логин:пароль@хост:порт" value={url}
            onChange={(event) => setUrl(event.target.value)} />
        </label>
      </fieldset>
      {error && <p className="form-error" role="alert">{error}</p>}
      {warning && <p className="proxy-warning" role="status">{warning}</p>}
      {notice && <p className="proxy-notice" role="status">{notice}</p>}
      {result && <p className={resultClass} role={result.ok ? "status" : "alert"}>{result.message}</p>}
      <div className="proxy-actions">
        <button className="primary" type="submit" disabled={Boolean(busy)}>
          <Link2 aria-hidden="true" />{busy === "save" ? "Сохранение…" : "Сохранить прокси"}
        </button>
        <button type="button" disabled={Boolean(busy)} onClick={check}>
          <ShieldCheck aria-hidden="true" />{busy === "check" ? "Проверка…" : "Проверить подключение"}
        </button>
        {view.configured && (
          <button type="button" className="proxy-remove" disabled={Boolean(busy)} onClick={remove}>
            <Trash2 aria-hidden="true" />{busy === "remove" ? "Удаление…" : "Удалить прокси"}
          </button>
        )}
      </div>
      <p className="proxy-note">
        Проверка подключения выполняется только по нажатию кнопки и не авторизует аккаунт Telegram.
        Проверка обновлений Plane остаётся ручной в основном процессе и не использует прокси Telegram.
      </p>
    </form>
  );
}
