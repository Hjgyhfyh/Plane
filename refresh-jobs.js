import { randomUUID } from "node:crypto";
import { RequestError } from "./request-error.js";
import { profileFields } from "./telegram-profile.js";
import { interrupted, maxBatchNetworkFailures } from "./telegram-queue.js";

export function createRefreshJobs({ backups, queue, refresh }) {
  const jobs = new Map();
  let active;

  function view(job) {
    const { id, current, total, etaMs, results, done } = job;
    return { id, current, total, etaMs, results, done };
  }

  async function run(job, accounts) {
    let failed = 0;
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
      let result;
      try {
        result = await refresh(account, job.controller.signal);
      } catch (error) {
        result = {
          state: "skipped", code: error.code ?? "CHECK_FAILED", reason: error.status ? error.message : "Проверка прервана.",
          scope: error.scope ?? null, retryAt: error.retryAt ?? null, lastSuccessAt: account.lastSuccessAt,
        };
      }
      job.results.push({ id: account.id, ...result });
      if (result.scope === "global") {
        stop = { code: result.code, reason: result.reason, scope: result.scope, retryAt: result.retryAt };
      } else if (result.transient && ++failed >= maxBatchNetworkFailures) {
        stop = { code: "GROUP_UNAVAILABLE", reason: "Проверка остановлена после трёх ошибок подключения." };
      }
    }
    job.current = null;
    job.etaMs = 0;
    job.done = true;
  }

  function find(id) {
    const job = jobs.get(id);
    if (!job) throw new RequestError(404, "Проверка не найдена.");
    return job;
  }

  return {
    /** @param {any} [body] */
    start(body = {}) {
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new RequestError(400, "Укажите аккаунты и поля для проверки.");
      }
      const { ids, stale = false, fields = Object.keys(profileFields) } = body;
      if (typeof stale !== "boolean" ||
          (ids !== undefined && (!Array.isArray(ids) || !ids.length ||
            ids.some((id) => typeof id !== "string" || !/^\d{1,20}$/.test(id)))) ||
          !Array.isArray(fields) || fields.some((field) => typeof field !== "string" || !Object.hasOwn(profileFields, field))) {
        throw new RequestError(400, "Укажите аккаунты и поля для проверки.");
      }
      const chosen = [...new Set(["profile", ...fields])].sort();
      const selected = ids && new Set(ids);
      const requestedIds = selected ? [...selected].sort() : null;
      const now = queue.now();
      const accounts = [];
      const results = [];
      for (const profile of backups.list()) {
        if (selected && !selected.delete(profile.id)) continue;
        const due = chosen.filter((field) => !stale || now - (profile.freshness[field] ?? -Infinity) >= profileFields[field]);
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
      const job = {
        id: randomUUID(), signature: snapshot, controller: new AbortController(), total: accounts.length + results.length,
        current: null, etaMs: accounts.length * (queue.interval + 1_000), results, done: !accounts.length,
      };
      active = job;
      jobs.set(job.id, job);
      if (jobs.size > 8) jobs.delete(jobs.keys().next().value);
      job.completion = run(job, accounts);
      return view(job);
    },
    get: (id) => view(find(id)),
    isRunning: () => Boolean(active && !active.done),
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
