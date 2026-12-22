import { randomUUID } from "node:crypto";
import { RequestError } from "./request-error.js";
import { profileFields } from "./telegram-profile.js";
import { interrupted, maxBatchNetworkFailures } from "./telegram-queue.js";

/**
 * @typedef {import("./types/contracts.js").BackupStore} BackupStore
 * @typedef {import("./types/contracts.js").TelegramQueue} TelegramQueue
 * @typedef {import("./types/contracts.js").RefreshJobView} RefreshJobView
 * @typedef {import("./types/contracts.js").RefreshResult} RefreshResult
 * @typedef {Omit<RefreshResult, "id">} RefreshUpdate
 * @typedef {{
 *   id: string, name?: string, version: string, fields: string[], lastSuccessAt: number | null,
 * }} RefreshAccount
 * @typedef {{
 *   id: string, signature: string, controller: AbortController, total: number,
 *   current: { id: string, name?: string } | null, etaMs: number, results: RefreshResult[],
 *   done: boolean, completion?: Promise<void>,
 * }} RefreshJob
 */

/**
 * @param {{
 *   backups: BackupStore,
 *   queue: TelegramQueue,
 *   refresh: (account: RefreshAccount, signal: AbortSignal) => Promise<RefreshUpdate>,
 * }} dependencies
 */
export function createRefreshJobs({ backups, queue, refresh }) {
  /** @type {Map<string, RefreshJob>} */
  const jobs = new Map();
  /** @type {RefreshJob | undefined} */
  let active;

  /** @param {RefreshJob} job @returns {RefreshJobView} */
  function view(job) {
    const { id, current, total, etaMs, results, done } = job;
    return { id, current, total, etaMs, results, done };
  }

  /** @param {RefreshJob} job @param {RefreshAccount[]} accounts */
  async function run(job, accounts) {
    let failed = 0;
    /** @type {{ code: string, reason: string, scope?: string, retryAt?: number | null } | null} */
    let stop = null;
    for (const [index, account] of accounts.entries()) {
      if (job.controller.signal.aborted) {
        stop = { code: "CANCELLED", reason: "Операция отменена." };
      }
      if (stop) {
        job.results.push({ id: account.id, state: "skipped", ...stop });
        continue;
      }
      job.current = { id: account.id, name: account.name };
      job.etaMs = (accounts.length - index) * (queue.interval + 1_000);
      /** @type {RefreshUpdate} */
      let result;
      try {
        result = await refresh(account, job.controller.signal);
      } catch (error) {
        const failure = /** @type {{ code?: string, status?: number, message?: string, scope?: string | null, retryAt?: number | null }} */ (error);
        result = {
          state: "skipped", code: failure.code ?? "CHECK_FAILED", reason: failure.status ? failure.message : "Проверка прервана.",
          scope: failure.scope ?? null, retryAt: failure.retryAt ?? null, lastSuccessAt: account.lastSuccessAt,
        };
      }
      job.results.push({ id: account.id, ...result });
      if (result.scope === "global") {
        stop = { code: /** @type {string} */ (result.code), reason: /** @type {string} */ (result.reason), scope: result.scope, retryAt: result.retryAt };
      } else if (result.transient && ++failed >= maxBatchNetworkFailures) {
        stop = { code: "GROUP_UNAVAILABLE", reason: "Проверка остановлена после трёх ошибок подключения." };
      }
    }
    job.current = null;
    job.etaMs = 0;
    job.done = true;
  }

  /** @param {string} id */
  function find(id) {
    const job = jobs.get(id);
    if (!job) throw new RequestError(404, "Проверка не найдена.");
    return job;
  }

  return {
    /** @param {Record<string, unknown>} [body] @returns {RefreshJobView} */
    start(body = {}) {
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new RequestError(400, "Укажите аккаунты и поля для проверки.");
      }
      const { ids, stale = false, fields = Object.keys(profileFields) } =
        /** @type {{ ids?: unknown, stale?: unknown, fields?: unknown }} */ (body);
      if (typeof stale !== "boolean" ||
          (ids !== undefined && (!Array.isArray(ids) || !ids.length ||
            ids.some((id) => typeof id !== "string" || !/^\d{1,20}$/.test(id)))) ||
          !Array.isArray(fields) || fields.some((field) => typeof field !== "string" || !Object.hasOwn(profileFields, field))) {
        throw new RequestError(400, "Укажите аккаунты и поля для проверки.");
      }
      const validIds = /** @type {string[] | undefined} */ (ids);
      const validFields = /** @type {string[]} */ (fields);
      const chosen = [...new Set(["profile", ...validFields])].sort();
      const selected = validIds && new Set(validIds);
      const requestedIds = selected ? [...selected].sort() : null;
      const now = queue.now();
      /** @type {RefreshAccount[]} */
      const accounts = [];
      /** @type {RefreshResult[]} */
      const results = [];
      for (const profile of backups.list()) {
        if (selected && !selected.delete(profile.id)) continue;
        const due = chosen.filter((field) => !stale ||
          now - (profile.freshness?.[field] ?? -Infinity) >= /** @type {Record<string, number>} */ (profileFields)[field]);
        const version = backups.sessionVersion(profile.id);
        if ((stale && profile.sessionHealth?.state === "inactive") || !due.length || !version) {
          results.push({ id: profile.id, state: "skipped", code: due.length ? "INACTIVE" : "FRESH" });
        } else {
          accounts.push({
            id: profile.id, name: profile.name, version, fields: due,
            lastSuccessAt: profile.sessionHealth?.lastSuccessAt ?? null,
          });
        }
      }
      for (const id of selected ?? []) results.push({ id, state: "skipped", code: "SESSION_CHANGED" });
      const snapshot = JSON.stringify([
        requestedIds, chosen, stale,
        accounts.map(({ id, version, fields: due }) => ({ id, version, fields: due }))
          .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        results.map(({ id, state, code }) => ({ id, state, code: code ?? null }))
          .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      ]);
      if (active && !active.done) {
        if (active.signature === snapshot) return view(active);
        throw new RequestError(409, "Состав, версии сессий или поля проверки изменились. Дождитесь завершения текущей проверки и повторите.");
      }
      /** @type {RefreshJob} */
      const job = {
        id: randomUUID(), signature: snapshot, controller: new AbortController(), total: accounts.length + results.length,
        current: null, etaMs: accounts.length * (queue.interval + 1_000), results, done: !accounts.length,
      };
      active = job;
      jobs.set(job.id, job);
      if (jobs.size > 8) jobs.delete(jobs.keys().next().value ?? "");
      job.completion = run(job, accounts);
      return view(job);
    },
    /** @param {string} id */
    get: (id) => view(find(id)),
    isRunning: () => Boolean(active && !active.done),
    /** @param {string} id */
    cancel(id) {
      const job = find(id);
      job.controller.abort(interrupted());
      return view(job);
    },
    stop() {
      active?.controller.abort(interrupted());
      return active?.completion;
    },
  };
}
