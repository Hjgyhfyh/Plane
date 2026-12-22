import React, { useEffect, useState } from "react";
import { Link2, ShieldCheck, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { failureMessage, hasTextKey } from "./i18n.js";
import { del, get, post } from "./profiles.js";

const emptyView = {
  mode: "direct", protocol: "direct", configured: false, valid: true,
  masked: null, warning: null, host: null, port: null, secure: true,
};

const resultCodeKeys = {
  OK: "proxy.results.OK",
  PROXY_TIMEOUT: "proxy.results.PROXY_TIMEOUT",
  PROXY_PORT_UNREACHABLE: "proxy.results.PROXY_PORT_UNREACHABLE",
  PROXY_PORT_ONLY: "proxy.results.PROXY_PORT_ONLY",
  PROXY_PROTOCOL_ERROR: "proxy.results.PROXY_PROTOCOL_ERROR",
  PROXY_AUTH_FAILED: "proxy.results.PROXY_AUTH_FAILED",
  PROXY_ROUTE_REFUSED: "proxy.results.PROXY_ROUTE_REFUSED",
  TELEGRAM_UNREACHABLE: "proxy.results.TELEGRAM_UNREACHABLE",
};

export function ProxySettings({ onBusy }) {
  const { t } = useTranslation();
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
      if (active) setError(failureMessage(failure, t));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [t]);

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
      setError(failureMessage(failure, t));
    } finally {
      setBusy("");
      onBusy?.(false);
    }
  }

  function save(event) {
    event.preventDefault();
    const candidate = url.trim();
    if (!candidate) {
      setError(t("proxy.emptyUrl"));
      return;
    }
    return run("save", async () => {
      const data = await post("proxy", { url: candidate });
      setView(data);
      setUrl("");
      setResult(null);
      setNotice(t("proxy.saved"));
    });
  }

  function remove() {
    return run("remove", async () => {
      const data = await del("proxy");
      setView(data);
      setUrl("");
      setResult(null);
      setNotice(t("proxy.removed"));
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

  function resultMessage(result) {
    if (!result) return "";
    if (result.code === "OK") {
      const key = result.protocol === "direct" ? "proxy.results.OK_DIRECT" : "proxy.results.OK";
      return hasTextKey(t, key) ? t(key) : result.message;
    }
    const key = resultCodeKeys[result.code];
    return key && hasTextKey(t, key) ? t(key) : result.message;
  }

  function warningMessage(warning) {
    return warning ? t("proxy.httpWarning") : "";
  }

  const invalidViewMessage = view.code && hasTextKey(t, `errors.${view.code}`)
    ? t(`errors.${view.code}`, view.params || {})
    : t("proxy.invalid");
  const resultClass = result?.ok
    ? (result.routeChecked ? "proxy-result-ok" : "proxy-result-warn")
    : "form-error";
  const warning = result ? warningMessage(result.warning) : warningMessage(view.warning);

  return (
    <form className="account-form api-form proxy-form" onSubmit={save} aria-busy={Boolean(busy)}>
      <div className="proxy-heading">
        <h3>{t("proxy.title")}</h3>
        <p>{t("proxy.help")}</p>
      </div>
      <div className="proxy-current">
        {loading ? t("proxy.loading") : !view.valid ? (
          <span className="form-error" role="alert">{invalidViewMessage}</span>
        ) : view.configured ? (
          <>{t("proxy.configured")} <code>{view.masked}</code></>
        ) : t("proxy.direct")}
      </div>
      <fieldset disabled={Boolean(busy)}>
        <label className="account-field">
          <span>{t("proxy.addressLabel")}</span>
          <input name="proxyUrl" type="password" autoComplete="off" spellCheck={false} maxLength={4096}
            placeholder={t("proxy.addressPlaceholder")} value={url}
            onChange={(event) => setUrl(event.target.value)} />
        </label>
      </fieldset>
      {error && <p className="form-error" role="alert">{error}</p>}
      {warning && <p className="proxy-warning" role="status">{warning}</p>}
      {notice && <p className="proxy-notice" role="status">{notice}</p>}
      {result && <p className={resultClass} role={result.ok ? "status" : "alert"}>{resultMessage(result)}</p>}
      <div className="proxy-actions">
        <button className="primary" type="submit" disabled={Boolean(busy)}>
          <Link2 aria-hidden="true" />{busy === "save" ? t("proxy.saving") : t("proxy.save")}
        </button>
        <button type="button" disabled={Boolean(busy)} onClick={check}>
          <ShieldCheck aria-hidden="true" />{busy === "check" ? t("proxy.checking") : t("proxy.check")}
        </button>
        {view.configured && (
          <button type="button" className="proxy-remove" disabled={Boolean(busy)} onClick={remove}>
            <Trash2 aria-hidden="true" />{busy === "remove" ? t("proxy.removing") : t("proxy.remove")}
          </button>
        )}
      </div>
      <p className="proxy-note">{t("proxy.note")}</p>
    </form>
  );
}
