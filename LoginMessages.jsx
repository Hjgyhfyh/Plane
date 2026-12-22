import React, { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";

const loginCodePrefix = /^\s*(?:login\s+code|(?:ваш\s+)?код\s+(?:для\s+)?входа(?:\s+в\s+(?:Telegram|Телеграм|аккаунт(?:\s+Telegram)?))?)\s*[:：]\s*([0-9]{5,6})(?![0-9])/iu;

export function LoginMessages({ accountId }) {
  const [messages, setMessages] = useState(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(null);
  const [attempt, retry] = useState(0);

  useEffect(() => {
    let active = true;
    let timer;
    const controller = new AbortController();
    function stopIfHidden() {
      if (!document.hidden) return;
      controller.abort();
      clearTimeout(timer);
      setMessages(null);
      setError("Опрос остановлен.");
    }
    async function load() {
      try {
        const response = await fetch(`/api/accounts/${accountId}/login-messages`, {
          method: "POST",
          signal: controller.signal,
          cache: "no-store",
        });
        const body = await response.json();
        if (!response.ok) {
          const until = body.retryAt ? " До " + new Date(body.retryAt).toLocaleString("ru-RU") + "." : "";
          throw new Error((body.error || "Не удалось загрузить сообщения.") + until);
        }
        if (active && !controller.signal.aborted) {
          setMessages(body);
          setError("");
          timer = setTimeout(load, 10_000);
        }
      } catch (failure) {
        if (active && !controller.signal.aborted) setError(failure.message || "Не удалось загрузить сообщения.");
      }
    }
    document.addEventListener("visibilitychange", stopIfHidden);
    if (document.hidden) stopIfHidden();
    else void load();
    return () => {
      active = false;
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", stopIfHidden);
    };
  }, [accountId, attempt]);

  async function copy(text, id) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
    } catch {
      setError("Не удалось скопировать код.");
    }
  }

  const codes = messages?.flatMap(({ id, text, date, code }) => {
    const value = text.match(loginCodePrefix)?.[1] ?? code;
    return value ? [{ id, date, value }] : [];
  });

  return (
    <div className="login-messages">
      {error && <>
        <p className="form-error" role="alert">{error}</p>
        <button type="button" onClick={() => { setError(""); retry(attempt + 1); }}>Загрузить снова</button>
      </>}
      {!messages && !error && <p>Загрузка кодов…</p>}
      {codes?.length === 0 && !error && <p>Кодов пока нет.</p>}
      {codes?.length > 0 && (
        <ul className="login-messages-list" aria-label="Коды входа">
          {codes.map(({ id, date, value }) => (
            <li className="login-message" key={id}>
              <button className="login-message-code" type="button" onClick={() => copy(value, id)}
                aria-label={`Копировать код ${value}`} title="Копировать код">
                <span>{value}</span>
                {copied === id ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              </button>
              <time dateTime={date}>{new Date(date).toLocaleString("ru-RU", {
                day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
              })}</time>
            </li>
          ))}
        </ul>
      )}
      <span className="visually-hidden" role="status">{copied != null ? "Код скопирован" : ""}</span>
    </div>
  );
}
