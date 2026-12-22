import React, { useCallback, useEffect, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import "./diagnostics.css";

const resultLabels = {
  OK: "Успешно", ERROR: "Ошибка", PARTIAL: "Частично", CANCELLED: "Отменено",
  SKIPPED: "Пропущено", TIMEOUT: "Таймаут", DENIED: "Запрещено", UNAVAILABLE: "Недоступно",
  LIMITED: "Ограничено", INVALID: "Некорректно", SAVED: "Сохранено", NOT_FOUND: "Не найдено",
};

const timeFormat = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "medium" });

function formatTime(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? timeFormat.format(date) : "—";
}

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
  const [entries, setEntries] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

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
      setError("Не удалось открыть локальный журнал диагностики.");
    } finally {
      setLoading(false);
    }
  }, []);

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
          setStatus(`Архив сохранён: ${result.fileName}`);
          await load();
        } else if (result?.canceled) {
          setStatus("Сохранение отменено.");
        } else {
          setError("Не удалось сохранить архив диагностики.");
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
        setStatus(`Архив сохранён: ${fileName}`);
        await load();
      }
    } catch {
      setError("Не удалось сохранить архив диагностики.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="diagnostics-panel">
      <p className="diagnostics-note">
        Журнал хранится только на этом компьютере. Автоматическая отправка отключена.
        Записываются версия, модуль, код события, длительность, число записей, результат
        и случайный ID операции.
      </p>
      <div className="diagnostics-actions">
        <button type="button" onClick={load} disabled={loading || saving}>
          <RefreshCw aria-hidden="true" />Обновить
        </button>
        <button type="button" className="diagnostics-save" onClick={saveArchive} disabled={saving}>
          <Download aria-hidden="true" />{saving ? "Сохранение…" : "Сохранить архив"}
        </button>
      </div>
      {status && <p className="diagnostics-status" role="status">{status}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {entries.length === 0 ? (
        <p className="diagnostics-empty">{loading ? "Загрузка журнала…" : "Журнал пока пуст."}</p>
      ) : (
        <>
          <p className="diagnostics-count">Показано {entries.length} из {total}</p>
          <ol className="diagnostics-entries" aria-label="События диагностики">
            {entries.map((entry, index) => (
              <li key={`${entry.timestamp}-${entry.operationId}-${index}`} className="diagnostics-entry">
                <time dateTime={new Date(entry.timestamp).toISOString()}>{formatTime(entry.timestamp)}</time>
                <span className="diagnostics-code">{entry.module} · {entry.event}</span>
                <span className="diagnostics-result" data-result={entry.result}>
                  {resultLabels[entry.result] || entry.result}
                </span>
                <span className="diagnostics-meta">
                  {entry.durationMs !== undefined && <span>{entry.durationMs} мс</span>}
                  {entry.count !== undefined && <span>записей: {entry.count}</span>}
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
