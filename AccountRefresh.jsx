import React, { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { failureMessage, refreshResultDetail } from "./i18n.js";
import {
  cancelPremiumCheck, cancelRefresh, post, premiumCheckStatus, refreshStatus, startPremiumCheck, startRefresh,
} from "./profiles.js";

/** @typedef {import("./types/contracts.js").Pause} Pause */
/** @typedef {import("./types/contracts.js").RefreshJobView} RefreshJobView */
/** @typedef {import("./types/contracts.js").AccountProfile} AccountProfile */
/** @typedef {{ message?: string, status?: number }} UiFailure */

/** @type {string[]} */
const fieldNames = ["twoFactor", "stars", "premium"];
const resultStates = ["updated", "failed", "partial", "skipped"];

/** @param {() => Promise<void> | void} reload */
export function useAccountRefresh(reload) {
  const [job, setJob] = useState(/** @type {RefreshJobView | null} */ (null));
  const [kind, setKind] = useState("refresh");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(/** @type {unknown} */ (null));
  const [fields, setFields] = useState(fieldNames);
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
        setError(null);
        if (!status.done) timer = setTimeout(check, 500);
      } catch (failure) {
        const details = /** @type {UiFailure} */ (failure);
        if (!controller.signal.aborted) {
          setError(failure);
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
    setError(null);
    try {
      const nextJob = await work();
      setKind(nextKind);
      setJob(nextJob);
    } catch (failure) {
      setError(failure);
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
      setError(failure);
    } finally {
      setPending(false);
    }
  }

  const active = Boolean(job && !job.done);
  return { job, kind, pending, active, busy: pending || active, error, fields, setFields, start, startPremium, cancel };
}

/** @param {{ pause: Pause | null | undefined, onAcknowledged: () => Promise<void> | void }} props */
export function TelegramPause({ pause, onAcknowledged }) {
  const { t, i18n } = useTranslation();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(/** @type {unknown} */ (null));
  const resumeAfter = pause?.resumeAfter;
  const locale = i18n.resolvedLanguage || i18n.language || "ru";
  const date = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }),
    [locale],
  );
  useEffect(() => setError(null), [resumeAfter]);
  if (!pause) return null;

  const unknown = pause.code === "FLOOD_WAIT_UNKNOWN";
  const ready = unknown && Number.isFinite(resumeAfter) && /** @type {number} */ (resumeAfter) <= Date.now();
  const retryDate = Number.isFinite(pause.retryAt) ? date.format(pause.retryAt) : "";
  async function acknowledge() {
    if (!window.confirm(t("refresh.resumeConfirm"))) return;
    setPending(true);
    setError(null);
    try {
      await post("telegram/pause/acknowledge", { confirm: true });
      await onAcknowledged();
    } catch (failure) {
      setError(failure);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="account-refresh" role="status">
      {unknown ? (
        <p>{t("refresh.pauseUnknown")}
          {!ready && Number.isFinite(resumeAfter) && ` ${t("refresh.manualResumeFrom", { date: date.format(/** @type {number} */ (resumeAfter)) })}`}
        </p>
      ) : <p>{t("refresh.pauseUntil", { date: retryDate })}</p>}
      {unknown && <button type="button" disabled={!ready || pending} onClick={acknowledge}>{t("refresh.resumeManual")}</button>}
      {error && <p className="form-error">{failureMessage(error, t)}</p>}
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
  const { t, i18n } = useTranslation();
  const { active, busy, pending, job, kind, error, fields, setFields, start, startPremium, cancel } = refresh;
  const locale = i18n.resolvedLanguage || i18n.language || "ru";
  const number = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  const names = new Map(list.map(({ id, name }) => [id, name || id]));
  const premium = kind === "premium";
  const count = number.format(selected.length);
  const resultsTitle = premium
    ? t("refresh.resultsPremiumTitle", { count: number.format(job?.results.length ?? 0) })
    : t("refresh.resultsTitle", { count: number.format(job?.results.length ?? 0) });
  return (
    <div className="account-refresh">
      <div className="refresh-actions" role="group" aria-label={t("refresh.group")}>
        <button type="button" disabled={busy || blocked} onClick={() => start({})}>{t("refresh.refreshAll")}</button>
        <button type="button" disabled={busy || blocked} onClick={() => start({ stale: true })}>{t("refresh.refreshStale")}</button>
        {selected.length > 0 && <button type="button" disabled={busy || blocked} onClick={() => start({ ids: selected })}>
          {t("refresh.refreshSelected", { count })}
        </button>}
        {selected.length > 0 && <button type="button" disabled={busy || blocked} onClick={() => startPremium(selected)}>
          {t("refresh.refreshPremiumSelected", { count })}
        </button>}
        {selected.length > 0 && onGroupExport && <button type="button" disabled={busy} onClick={onGroupExport}>
          {t("refresh.groupExport", { count })}
        </button>}
        {active && <button type="button" disabled={pending} onClick={cancel}>{t("refresh.stop")}</button>}
      </div>
      <details>
        <summary>{t("refresh.fieldsTitle")}</summary>
        <div className="refresh-fields">
          {fieldNames.map((field) => <label key={field}>
            <input type="checkbox" checked={fields.includes(field)}
              onChange={(event) => setFields(event.target.checked ? [...fields, field] : fields.filter((item) => item !== field))} />
            {t(`refresh.fields.${field}`)}
          </label>)}
        </div>
      </details>
      <div role="status">
        {error && <p className="form-error">{failureMessage(error, t)}</p>}
        {active && job && <p>{t("refresh.progress", { done: number.format(job.results.length), total: number.format(job.total) })}
          {job.current && ` · ${job.current.name || job.current.id}`}
          {job.etaMs > 0 && ` · ${t("refresh.eta", { seconds: number.format(Math.ceil(job.etaMs / 1000)) })}`}</p>}
        {active && job && <progress max={Math.max(1, job.total)} value={job.results.length}
          aria-label={premium ? t("refresh.progressPremium") : t("refresh.progressRefresh")} />}
      </div>
      {job?.done && <details open={premium}>
        <summary>{resultsTitle}</summary>
        <ul className="refresh-results">
          {job.results.map(({ id, state, reason, code }) => {
            const detail = refreshResultDetail(code, reason, t);
            const stateLabel = resultStates.includes(state) ? t(`refresh.result.${state}`) : state;
            return <li key={id}>
              {names.get(id) || id} · {stateLabel}{detail ? ` · ${detail}` : ""}
            </li>;
          })}
        </ul>
      </details>}
    </div>
  );
}
