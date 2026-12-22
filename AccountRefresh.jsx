import React, { useEffect, useRef, useState } from "react";
import {
  cancelPremiumCheck, cancelRefresh, post, premiumCheckStatus, refreshStatus, startPremiumCheck, startRefresh,
} from "./profiles.js";

/** @typedef {import("./types/contracts.js").Pause} Pause */
/** @typedef {import("./types/contracts.js").RefreshJobView} RefreshJobView */
/** @typedef {import("./types/contracts.js").AccountProfile} AccountProfile */
/** @typedef {{ message?: string, status?: number }} UiFailure */

const fieldNames = [
  ["twoFactor", "2FA"],
  ["stars", "Stars"],
  ["premium", "Срок Premium"],
];
/** @type {Record<string, string>} */
const resultLabels = { updated: "Обновлён", failed: "Ошибка", partial: "Частично", skipped: "Пропущен" };
/** @type {Record<string, string>} */
const skippedLabels = { FRESH: "Данные свежие.", INACTIVE: "Сессия неактивна.", SESSION_CHANGED: "Сессия изменилась." };
const resultDetail = ({ state, reason, code }) => {
  if (state === "updated") return "";
  const detail = reason || skippedLabels[code] || (code && code !== "OK" ? code : "");
  return detail ? ` · ${detail}` : "";
};

/** @param {() => Promise<void> | void} reload */
export function useAccountRefresh(reload) {
  const [job, setJob] = useState(/** @type {RefreshJobView | null} */ (null));
  const [kind, setKind] = useState("refresh");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [fields, setFields] = useState(fieldNames.map(([field]) => field));
  const submitting = useRef(false);
  const id = job?.id;
  const done = job?.done;
  useEffect(() => {
    if (!id || done) return;
    const currentId = id;
    const controller = new AbortController();
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    let completed = 0;
    const readStatus = kind === "premium" ? premiumCheckStatus : refreshStatus;
    async function check() {
      try {
        const status = await readStatus(currentId, controller.signal);
        if (controller.signal.aborted) return;
        const count = status.results.filter(({ state }) => state !== "skipped").length;
        if (count > completed) {
          completed = count;
          void reload();
        }
        setJob(status);
        setError("");
        if (!status.done) timer = setTimeout(check, 500);
      } catch (failure) {
        const details = /** @type {UiFailure} */ (failure);
        if (!controller.signal.aborted) {
          setError(details.message ?? "");
          if (details.status === 404 || details.status === 423) setJob(null);
          else timer = setTimeout(check, 2_000);
        }
      }
    }
    void check();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [id, done, kind, reload]);

  /**
   * @param {"refresh" | "premium"} nextKind
   * @param {() => Promise<RefreshJobView>} work
   */
  async function launch(nextKind, work) {
    if (submitting.current || (job && !job.done)) return;
    submitting.current = true;
    setPending(true);
    setError("");
    try {
      const nextJob = await work();
      setKind(nextKind);
      setJob(nextJob);
    } catch (failure) {
      setError(/** @type {UiFailure} */ (failure).message ?? "");
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  /** @param {Record<string, unknown>} options */
  async function start(options) {
    await launch("refresh", () => startRefresh({ fields, ...options }));
  }

  async function startPremium(ids) {
    await launch("premium", () => startPremiumCheck({ ids }));
  }

  async function cancel() {
    if (!job || job.done || pending) return;
    setPending(true);
    try {
      await (kind === "premium" ? cancelPremiumCheck(job.id) : cancelRefresh(job.id));
    } catch (failure) {
      setError(/** @type {UiFailure} */ (failure).message ?? "");
    } finally {
      setPending(false);
    }
  }

  const active = Boolean(job && !job.done);
  return { job, kind, pending, active, busy: pending || active, error, fields, setFields, start, startPremium, cancel };
}

/** @param {{ pause: Pause | null | undefined, onAcknowledged: () => Promise<void> | void }} props */
export function TelegramPause({ pause, onAcknowledged }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const resumeAfter = pause?.resumeAfter;
  useEffect(() => setError(""), [resumeAfter]);
  if (!pause) return null;

  const unknown = pause.code === "FLOOD_WAIT_UNKNOWN";
  const ready = unknown && Number.isFinite(resumeAfter) && /** @type {number} */ (resumeAfter) <= Date.now();
  async function acknowledge() {
    if (!window.confirm("Возобновить доступ к Telegram? Затем запустите нужную операцию вручную.")) return;
    setPending(true);
    setError("");
    try {
      await post("telegram/pause/acknowledge", { confirm: true });
      await onAcknowledged();
    } catch (failure) {
      setError(/** @type {UiFailure} */ (failure).message ?? "");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="account-refresh" role="status">
      {unknown ? (
        <p>Telegram не указал срок паузы.
          {!ready && Number.isFinite(resumeAfter) && ` Ручное возобновление с ${new Date(/** @type {number} */ (resumeAfter)).toLocaleString("ru-RU")}.`}
        </p>
      ) : <p>Пауза Telegram до {new Date(/** @type {number} */ (pause.retryAt)).toLocaleString("ru-RU")}</p>}
      {unknown && <button type="button" disabled={!ready || pending} onClick={acknowledge}>Возобновить вручную</button>}
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}

/**
 * @param {{
 *   refresh: ReturnType<typeof useAccountRefresh>, selected: string[], list: AccountProfile[],
 *   blocked: boolean, onGroupExport?: (() => void) | null,
 * }} props
 */
export function AccountRefresh({ refresh, selected, list, blocked, onGroupExport }) {
  const { active, busy, pending, job, kind, error, fields, setFields, start, startPremium, cancel } = refresh;
  const names = new Map(list.map(({ id, name }) => [id, name || id]));
  const premium = kind === "premium";
  const resultsTitle = premium ? `Результаты Premium (${job?.results.length ?? 0})` : `Результаты (${job?.results.length ?? 0})`;
  return (
    <div className="account-refresh">
      <div className="refresh-actions" role="group" aria-label="Обновление аккаунтов">
        <button type="button" disabled={busy || blocked} onClick={() => start({})}>Обновить все</button>
        <button type="button" disabled={busy || blocked} onClick={() => start({ stale: true })}>Обновить устаревшие</button>
        {selected.length > 0 && <button type="button" disabled={busy || blocked} onClick={() => start({ ids: selected })}>
          Проверить выбранные ({selected.length})
        </button>}
        {selected.length > 0 && <button type="button" disabled={busy || blocked} onClick={() => startPremium(selected)}>
          Проверить Premium выбранных ({selected.length})
        </button>}
        {selected.length > 0 && onGroupExport && <button type="button" disabled={busy} onClick={onGroupExport}>
          Экспортировать выбранные в архив ({selected.length})
        </button>}
        {active && <button type="button" disabled={pending} onClick={cancel}>Остановить</button>}
      </div>
      <details>
        <summary>Поля обновления</summary>
        <div className="refresh-fields">
          {fieldNames.map(([field, label]) => <label key={field}>
            <input type="checkbox" checked={fields.includes(field)}
              onChange={(event) => setFields(event.target.checked ? [...fields, field] : fields.filter((item) => item !== field))} />
            {label}
          </label>)}
        </div>
      </details>
      <div role="status">
        {error && <p className="form-error">{error}</p>}
        {active && job && <p>{job.results.length} из {job.total}
          {job.current && ` · ${job.current.name || job.current.id}`}
          {job.etaMs > 0 && ` · примерно ${Math.ceil(job.etaMs / 1000)} с`}</p>}
        {active && <progress max={Math.max(1, job.total)} value={job.results.length}
          aria-label={premium ? "Прогресс проверки Premium" : "Прогресс обновления"} />}
      </div>
      {job?.done && <details open={premium}>
        <summary>{resultsTitle}</summary>
        <ul className="refresh-results">
          {job.results.map(({ id, state, reason, code }) => <li key={id}>
            {names.get(id) || id} · {resultLabels[state]}{resultDetail({ state, reason, code })}
          </li>)}
        </ul>
      </details>}
    </div>
  );
}
