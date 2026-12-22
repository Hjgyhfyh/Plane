import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Copy, Eye, EyeOff } from "lucide-react";
import { loginEventAge } from "./login-event-text.js";

/**
 * @typedef {import("./types/contracts.js").LoginEvent} LoginEvent
 * @typedef {import("./types/contracts.js").Pause} Pause
 * @typedef {import("./types/contracts.js").LoginText} LoginText
 * @typedef {{ status?: number, code?: string, retryAt?: number | null }} RequestFailure
 * @typedef {{ kind: string, retryAt?: number | null }} LoginIssue
 */

const pollInterval = 10_000;
const revealDuration = 15_000;
const foreground = () => !document.hidden && document.hasFocus();

/**
 * @param {string} path
 * @param {{ method?: string, body?: any, signal?: AbortSignal }} [options]
 */
async function loginRequest(path, { method = "GET", body, signal } = {}) {
  const deadline = AbortSignal.timeout(25_000);
  const response = await fetch(`/api/${path}`, {
    method, cache: "no-store", signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    throw Object.assign(new Error(), { status: response.status, code: result?.code, retryAt: result?.retryAt });
  }
  return result;
}

/** @param {unknown} rows @returns {LoginEvent[]} */
function safeMetadata(rows) {
  if (!Array.isArray(rows)) throw new Error();
  return /** @type {any[]} */ (rows).filter((event) => event && Number.isSafeInteger(event.receivedAt) && event.receivedAt > 0 &&
    event.receivedAt <= 8.64e15 && ["login_code", "new_login", "settings_changed"].includes(event.type))
    .map(({ id, type, receivedAt, canReveal }) => ({ id, type, receivedAt, canReveal: canReveal === true }));
}

/** @param {RequestFailure} error @returns {LoginIssue} */
function pollingIssue(error) {
  if (error.status === 429) return { kind: "paused", retryAt: error.retryAt };
  if (error.code === "LOGIN_EVENT_UNAVAILABLE") return { kind: "missing" };
  if (error.status === 401) return { kind: "inactive" };
  return { kind: "failed" };
}

function LoginHistory({ accountId, time, revision }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState(/** @type {{ enabled: boolean, events: LoginEvent[] } | null} */ (null));
  const [saving, setSaving] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  /** @param {{ enabled: boolean, events: unknown }} value */
  function apply({ enabled, events }) {
    setResult({ enabled, events: safeMetadata(events) });
  }

  useEffect(() => {
    if (!open || saving) return;
    const request = new AbortController();
    loginRequest(`accounts/${accountId}/login-history`, { signal: request.signal }).then((result) => {
      if (!request.signal.aborted) {
        apply(result);
        setLoadFailed(false);
      }
    }).catch(() => {
      if (!request.signal.aborted) setLoadFailed(true);
    });
    return () => request.abort();
  }, [open, saving, revision, accountId]);

  /** @param {import("react").ChangeEvent<HTMLInputElement>} event */
  async function change(event) {
    const enabled = event.target.checked;
    setSaving(true);
    setSaveFailed(false);
    try {
      apply(await loginRequest(`accounts/${accountId}/login-history`, { method: "POST", body: { enabled } }));
    } catch {
      setSaveFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <details className="login-history" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{t("login.history")}</summary>
      <label>
        <input type="checkbox" checked={result?.enabled ?? false} disabled={!result || saving} onChange={change} />
        {t("login.historyOptIn")}
      </label>
      <p>{t("login.historyInfo")}</p>
      {(loadFailed || saveFailed) && <p className="form-error" role="alert">{t("login.historyError")}</p>}
      {result && result.enabled && !result.events.length && <p>{t("login.historyEmpty")}</p>}
      {result && result.events.length > 0 && (
        <ul className="login-messages-list" aria-label={t("login.history")}>
          {result.events.map(({ type, receivedAt }) => (
            <li className="login-message" key={`${receivedAt}/${type}`}><span>{t(`login.${type}`)}</span>{time(receivedAt)}</li>
          ))}
        </ul>
      )}
    </details>
  );
}

/** @param {{ accountId: string, locale: string, pause: Pause | null | undefined, inactive: boolean }} props */
export function LoginMessages({ accountId, locale, pause, inactive }) {
  const { t, i18n } = useTranslation();
  const activeLocale = locale || i18n.resolvedLanguage || i18n.language || "ru";
  const desktop = window.planeDesktop;
  const date = useMemo(() => new Intl.DateTimeFormat(activeLocale, { dateStyle: "medium", timeStyle: "short" }), [activeLocale]);
  const relative = useMemo(() => new Intl.RelativeTimeFormat(activeLocale, { style: "short" }), [activeLocale]);
  const [now, setNow] = useState(Date.now);
  const [events, setEvents] = useState(/** @type {LoginEvent[] | null} */ (null));
  const [issue, setIssue] = useState(/** @type {LoginIssue | null} */ (null));
  const [running, setRunning] = useState(false);
  const [protectedWindow, setProtectedWindow] = useState(/** @type {boolean | null} */ (null));
  const [opening, setOpening] = useState(/** @type {number | null} */ (null));
  const [revealed, setRevealed] = useState(/** @type {{ id: number, code: string } | null} */ (null));
  const [desktopSettings, setDesktopSettings] = useState(/** @type {AppSettings | null} */ (null));
  const [copied, setCopied] = useState(/** @type {number | null} */ (null));
  /** @type {import("react").MutableRefObject<{ controller: AbortController, timer?: ReturnType<typeof setTimeout>, session?: number | null } | null>} */
  const poll = useRef(null);
  /** @type {import("react").MutableRefObject<{ id: number, controller: AbortController, timer?: ReturnType<typeof setTimeout> } | null>} */
  const disclosure = useRef(null);
  const knownEvents = useRef(null);

  const hideCode = useCallback((update = true) => {
    const current = disclosure.current;
    disclosure.current = null;
    current?.controller.abort();
    clearTimeout(current?.timer);
    if (update) {
      setOpening(null);
      setRevealed(null);
      setCopied(null);
    }
  }, []);

  const stop = useCallback((update = true) => {
    const current = poll.current;
    poll.current = null;
    knownEvents.current = null;
    current?.controller.abort();
    clearTimeout(current?.timer);
    if (desktop && current?.session != null) desktop.stopLoginWatch?.(current.session);
    hideCode(update);
    if (update) setRunning(false);
  }, [desktop, hideCode]);

  useEffect(() => {
    let active = true;
    if (!desktop?.desktopSettings) return;
    desktop.desktopSettings().then((settings) => {
      if (active) setDesktopSettings(settings);
    }).catch(() => {});
    const unsubscribe = desktop.onDesktopSettings?.((settings) => {
      if (active) setDesktopSettings(settings);
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [desktop]);

  useEffect(() => {
    let active = true;
    if (desktop) {
      desktop.protectLoginCodes(true).catch(() => false).then((protectedWindow) => {
        if (active) setProtectedWindow(protectedWindow);
      });
    }
    return () => {
      active = false;
      stop(false);
      void desktop?.protectLoginCodes(false).catch(() => {});
    };
  }, [desktop, stop]);

  useEffect(() => {
    function hideWindow() {
      if (poll.current) setIssue({ kind: "hidden" });
      stop();
    }
    function visibility() {
      if (document.hidden) hideWindow();
    }
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("blur", hideWindow);
    window.addEventListener("pagehide", hideWindow);
    const timer = setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 1_000);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("blur", hideWindow);
      window.removeEventListener("pagehide", hideWindow);
    };
  }, [stop]);

  useEffect(() => {
    if (pause?.code || inactive) stop();
  }, [pause?.code, inactive, stop]);

  function start() {
    if (poll.current || pause || inactive || !foreground()) return;
    /** @type {{ controller: AbortController, timer?: ReturnType<typeof setTimeout>, session: number | null }} */
    const current = { controller: new AbortController(), timer: undefined, session: null };
    poll.current = current;
    knownEvents.current = null;
    setRunning(true);
    setIssue(null);
    setEvents(null);
    const watching = desktop?.startLoginWatch
      ? Promise.resolve().then(() => desktop.startLoginWatch(accountId, locale)).then((session) => {
          if (poll.current === current) current.session = session;
          else if (session != null) desktop.stopLoginWatch?.(session);
        }).catch(() => {})
      : Promise.resolve();
    async function read() {
      if (poll.current !== current) return;
      if (!foreground()) {
        stop();
        setIssue({ kind: "hidden" });
        return;
      }
      try {
        const result = await loginRequest(`accounts/${accountId}/login-messages`, {
          method: "POST", signal: current.controller.signal,
        });
        if (poll.current !== current) return;
        if (!foreground()) {
          stop();
          setIssue({ kind: "hidden" });
          return;
        }
        const rows = safeMetadata(result.events);
        const known = knownEvents.current;
        if (known) {
          for (const { id } of rows) {
            if (!known.has(id)) desktop?.notifyLoginEvent?.(accountId, id);
          }
        }
        knownEvents.current = new Set(rows.map(({ id }) => id));
        const disclosureId = disclosure.current?.id;
        if (disclosureId !== undefined && !rows.some(({ id, canReveal }) => id === disclosureId && canReveal)) hideCode();
        setEvents(rows);
        setNow(Date.now());
        current.timer = setTimeout(read, pollInterval);
      } catch (error) {
        if (poll.current !== current) return;
        stop();
        setIssue(pollingIssue(/** @type {RequestFailure} */ (error)));
      }
    }
    void watching.then(read);
  }

  async function copyRevealedCode() {
    if (!revealed?.code || desktopSettings?.copyLoginCode !== true) return;
    try {
      await navigator.clipboard.writeText(revealed.code);
      setCopied(revealed.id);
    } catch {
      // Keep the code hidden from error output.
    }
  }

  /** @param {number} id */
  async function reveal(id) {
    if (!poll.current || !protectedWindow || pause || inactive || !foreground()) return;
    hideCode();
    setIssue(null);
    /** @type {{ id: number, controller: AbortController, timer?: ReturnType<typeof setTimeout> }} */
    const current = { id, controller: new AbortController(), timer: undefined };
    disclosure.current = current;
    setOpening(id);
    try {
      const { code } = await loginRequest(`accounts/${accountId}/login-messages/reveal`, {
        method: "POST", body: { id }, signal: current.controller.signal,
      });
      if (disclosure.current !== current) return;
      if (!foreground()) {
        stop();
        setIssue({ kind: "hidden" });
        return;
      }
      if (typeof code !== "string" || !/^[0-9]{5,7}$/.test(code)) throw new Error();
      setOpening(null);
      setRevealed({ id, code });
      current.timer = setTimeout(hideCode, revealDuration);
    } catch (error) {
      if (disclosure.current !== current) return;
      stop();
      setIssue(pollingIssue(/** @type {RequestFailure} */ (error)));
    }
  }

  /** @param {number} receivedAt */
  function time(receivedAt) {
    return <time dateTime={new Date(receivedAt).toISOString()} title={date.format(receivedAt)}>
      {t("login.received", { age: loginEventAge(now, receivedAt, relative) })}
    </time>;
  }

  const failure = pause ? { kind: "paused", retryAt: pause.retryAt } : inactive ? { kind: "inactive" } : issue;
  const retryAt = failure?.kind === "paused" ? failure.retryAt : null;
  const until = typeof retryAt === "number" && retryAt > 0 && retryAt <= 8.64e15 ? date.format(retryAt) : null;
  return (
    <div className="login-messages" lang={activeLocale}>
      <div className="login-actions">
        {running && !pause && !inactive ? <button type="button" onClick={() => stop()}>{t("login.stop")}</button>
          : <button type="button" disabled={Boolean(pause) || inactive} onClick={start}>{t("login.start")}</button>}
      </div>
      {failure ? <p className="form-error" role="alert">{until ? t("login.pausedUntil", { date: until }) : t(`login.${failure.kind}`)}</p>
        : !events?.length && <p role="status">{events ? t("login.empty") : running ? t("login.waiting") : t("login.instructions")}</p>}
      {!desktop && <p>{t("login.desktopOnly")}</p>}
      {desktop && protectedWindow === false && <p>{t("login.protectionError")}</p>}
      {events && events.length > 0 && (
        <ul className="login-messages-list" aria-label={t("login.list")}>
          {events.map(({ id, receivedAt, type, canReveal }) => {
            const showSecret = running && !pause && !inactive && revealed?.id === id;
            return (
              <li className="login-message" key={id}>
                <span>{t(`login.${type}`)}</span>{time(receivedAt)}
                {canReveal && running && protectedWindow && !pause && !inactive && (
                  <button type="button" className="login-message-code" disabled={opening === id}
                    onClick={() => { if (showSecret) hideCode(); else void reveal(id); }}>
                    {showSecret ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                    {showSecret ? t("login.hide") : opening === id ? t("login.showing") : t("login.show")}
                  </button>
                )}
                {showSecret && revealed && <span className="login-secret" onCopy={(event) => event.preventDefault()}
                  onContextMenu={(event) => event.preventDefault()}>{revealed.code}</span>}
                {showSecret && desktopSettings?.copyLoginCode === true && (
                  <button type="button" className="login-message-code login-code-copy" onClick={() => void copyRevealedCode()}>
                    <Copy aria-hidden="true" />{copied === revealed.id ? t("login.copied") : t("login.copyCode")}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {desktop && <LoginHistory accountId={accountId} time={time} revision={events} />}
    </div>
  );
}
