import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { hasTextKey, normalizeLocale } from "./i18n.js";
import "./diagnostics.css";

const resultLabels = {
  OK: "diagnostics.results.OK", ERROR: "diagnostics.results.ERROR", PARTIAL: "diagnostics.results.PARTIAL",
  CANCELLED: "diagnostics.results.CANCELLED", SKIPPED: "diagnostics.results.SKIPPED",
  TIMEOUT: "diagnostics.results.TIMEOUT", DENIED: "diagnostics.results.DENIED",
  UNAVAILABLE: "diagnostics.results.UNAVAILABLE", LIMITED: "diagnostics.results.LIMITED",
  INVALID: "diagnostics.results.INVALID", SAVED: "diagnostics.results.SAVED",
  NOT_FOUND: "diagnostics.results.NOT_FOUND",
};

function downloadLocally(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function DiagnosticsPanel() {
  const { t, i18n } = useTranslation();
  const locale = normalizeLocale(i18n.resolvedLanguage || i18n.language);
  const timeFormat = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium" }),
    [locale],
  );
  const [entries, setEntries] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  const formatTime = useCallback((value) => {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? timeFormat.format(date) : "—";
  }, [timeFormat]);

  const resultLabel = useCallback((code) => {
    const key = resultLabels[code];
    return key && hasTextKey(t, key) ? t(key) : code;
  }, [t]);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/diagnostics", {
        signal: AbortSignal.timeout(8_000), cache: "no-store",
      });
      if (!response.ok) throw new Error();
      const data = await response.json();
      setEntries(Array.isArray(data.entries) ? data.entries : []);
      setTotal(Number.isInteger(data.total) ? data.total : 0);
    } catch {
      setError(t("diagnostics.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveArchive() {
    if (saving) return;
    setSaving(true);
    setError("");
    setStatus("");
    try {
      if (window.planeDesktop?.saveDiagnostics) {
        const result = await window.planeDesktop.saveDiagnostics();
        if (result?.saved) {
          setStatus(t("diagnostics.saved", { fileName: result.fileName }));
          await load();
        } else if (result?.canceled) {
          setStatus(t("diagnostics.saveCanceled"));
        } else {
          setError(t("diagnostics.saveFailed"));
        }
      } else {
        const response = await fetch("/api/diagnostics/archive", {
          signal: AbortSignal.timeout(15_000), cache: "no-store",
        });
        if (!response.ok) throw new Error();
        const blob = await response.blob();
        const disposition = response.headers.get("content-disposition") || "";
        const fileName = /filename="([^"]+)"/.exec(disposition)?.[1] || "plane-diagnostics.zip";
        downloadLocally(blob, fileName);
        setStatus(t("diagnostics.saved", { fileName }));
        await load();
      }
    } catch {
      setError(t("diagnostics.saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="diagnostics-panel">
      <p className="diagnostics-note">{t("diagnostics.note")}</p>
      <div className="diagnostics-actions">
        <button type="button" onClick={load} disabled={loading || saving}>
          <RefreshCw aria-hidden="true" />{t("diagnostics.refresh")}
        </button>
        <button type="button" className="diagnostics-save" onClick={saveArchive} disabled={saving}>
          <Download aria-hidden="true" />{saving ? t("diagnostics.saving") : t("diagnostics.save")}
        </button>
      </div>
      {status && <p className="diagnostics-status" role="status">{status}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {entries.length === 0 ? (
        <p className="diagnostics-empty">{loading ? t("diagnostics.loading") : t("diagnostics.empty")}</p>
      ) : (
        <>
          <p className="diagnostics-count">{t("diagnostics.shown", { shown: entries.length, total })}</p>
          <ol className="diagnostics-entries" aria-label={t("diagnostics.entriesAria")}>
            {entries.map((entry, index) => (
              <li key={`${entry.timestamp}-${entry.operationId}-${index}`} className="diagnostics-entry">
                <time dateTime={new Date(entry.timestamp).toISOString()}>{formatTime(entry.timestamp)}</time>
                <span className="diagnostics-code">{entry.module} · {entry.event}</span>
                <span className="diagnostics-result" data-result={entry.result}>
                  {resultLabel(entry.result)}
                </span>
                <span className="diagnostics-meta">
                  {entry.durationMs !== undefined && <span>{t("diagnostics.duration", { ms: entry.durationMs })}</span>}
                  {entry.count !== undefined && <span>{t("diagnostics.count", { count: entry.count })}</span>}
                  {entry.version && <span>v{entry.version}</span>}
                </span>
                <span className="diagnostics-operation" title={entry.operationId}>{entry.operationId.slice(0, 8)}</span>
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}
