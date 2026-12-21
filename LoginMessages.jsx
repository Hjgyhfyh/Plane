import React, { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";

const loginCodePrefix = /^\s*(?:login\s+code|(?:ваш\s+)?код\s+(?:для\s+)?входа(?:\s+в\s+(?:Telegram|Телеграм|аккаунт(?:\s+Telegram)?))?)\s*[:：]\s*([0-9]{5,6})(?![0-9])/iu;

export function LoginMessages({ accountId, enabled }) {
  const [messages, setMessages] = useState(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(null);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let timer;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/accounts/${accountId}/login-messages`, {
          signal: controller.signal,
          cache: "no-store",
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Не удалось загрузить сообщения.");
        if (active) {
          setMessages(body);
          setError("");
        }
      } catch (failure) {
        if (active) setError(failure.message || "Не удалось загрузить сообщения.");
      } finally {
        if (active) timer = setTimeout(load, 10_000);
      }
    }
    load();
    return () => {
      active = false;
      controller.abort();
      clearTimeout(timer);
    };
  }, [accountId, enabled]);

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
      {error && <p className="form-error" role="alert">{error}</p>}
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
