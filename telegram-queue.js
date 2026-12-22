import { setTimeout as delay } from "node:timers/promises";
import { tl } from "@mtcute/core";
import { RequestError } from "./request-error.js";

/**
 * @typedef {import("./types/contracts.js").BackupStore} BackupStore
 * @typedef {import("./types/contracts.js").Pause} Pause
 * @typedef {import("./types/contracts.js").SdkAction} SdkAction
 * @typedef {import("./types/contracts.js").QueueContext} QueueContext
 * @typedef {{
 *   backups: BackupStore, now?: () => number, interval?: number, jitter?: () => number,
 *   wait?: (ms: number, signal?: AbortSignal) => Promise<void>, onPause?: () => Promise<void> | void,
 *   proxyFailure?: (error: any) => any,
 * }} QueueCreateOptions
 * @typedef {{ key: string, renew(): void }} ConnectionLease
 * @typedef {{ controller: AbortController, accountId?: string, subscribers: number, result?: Promise<any> }} QueueJob
 */

export class TelegramFailure extends RequestError {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   * @param {{ retryAt?: number | null, scope?: string | null, transient?: boolean, resumeAfter?: number | null }} [options]
   */
  constructor(status, code, message, { retryAt = null, scope = null, transient = false, resumeAfter } = {}) {
    super(status, message);
    this.code = code;
    this.retryAt = retryAt;
    this.scope = scope;
    this.transient = transient;
    this.resumeAfter = resumeAfter;
  }
}

export const interrupted = () => new TelegramFailure(409, "CANCELLED", "Операция отменена.");
export const staleSession = () => new TelegramFailure(409, "SESSION_CHANGED", "Сессия изменена или удалена.");
export const maxBatchNetworkFailures = 3;
const unknownFloodCooldown = 60 * 60_000;

/** @param {Pause} pause */
export function pauseFailure(pause) {
  const { code, retryAt, scope, resumeAfter } = pause;
  if (code === "AUTH_KEY_DUPLICATED") {
    return new TelegramFailure(401, code, "Telegram аннулировал дублированную сессию. Войдите заново.", {
      scope: "session",
    });
  }
  return new TelegramFailure(429, code, retryAt === null
    ? "Telegram ограничил запросы и не указал срок ожидания."
    : "Telegram приостановил запросы. Дождитесь окончания паузы.", { retryAt, scope, resumeAfter });
}

/**
 * @param {any} error
 * @param {number} now
 * @returns {{ code: string, retryAt: number | null, scope: string } | null}
 */
export function floodWait(error, now) {
  const text = error?.text || error?.message || "";
  const typed = tl.RpcError.is(error, "FLOOD_WAIT_%d") ? "FLOOD_WAIT"
    : tl.RpcError.is(error, "FLOOD_PREMIUM_WAIT_%d") ? "FLOOD_PREMIUM_WAIT" : null;
  const match = /\b(FLOOD_(?:PREMIUM_)?WAIT)(?:_(\d+))?\b/.exec(text);
  if (!typed && !match && error?.code !== 420) return null;
  const code = typed || match?.[1] || "FLOOD_WAIT";
  const seconds = typed ? error.seconds : Number(match?.[2]);
  const deadline = now + Math.max(1, seconds) * 1000;
  const known = Number.isSafeInteger(seconds) && seconds >= 0 && deadline <= 8.64e15;
  return { code: known ? code : "FLOOD_WAIT_UNKNOWN", retryAt: known ? deadline : null, scope: "global" };
}

/** @param {any} error @returns {boolean} */
export function temporaryFailure(error) {
  const text = error?.text || error?.message || "";
  return error?.name === "TimeoutError" || error?.name === "MtTimeoutError" ||
    (Number.isInteger(error?.code) && error.code >= 500 && error.code < 600) ||
    /TIMEOUT|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ENETUNREACH|EHOSTUNREACH/i.test(error?.code || text);
}

/**
 * @param {QueueCreateOptions} options
 * @returns {import("./types/contracts.js").TelegramQueue}
 */
export function createTelegramQueue({
  backups, now = Date.now, interval = 3_500, jitter = () => Math.floor(Math.random() * 1_000),
  wait = (/** @type {number} */ ms, /** @type {AbortSignal | undefined} */ signal) => delay(ms, undefined, { signal }),
  onPause, proxyFailure,
}) {
  /** @type {Map<string, QueueJob>} */
  const jobs = new Map();
  let tail = Promise.resolve();
  /** @type {{ target: string | undefined, timestamp: number } | undefined} */
  let previous;
  let stopped = false;
  backups.initializeUnknownPause(now() + unknownFloodCooldown);
  const pause = () => backups.pause("global", now());

  /** @param {string} [key] */
  function guard(key) {
    const active = pause() ?? (key && backups.pause("key:" + key, now()));
    if (active) throw pauseFailure(active);
  }

  /**
   * @param {AbortSignal} signal
   * @param {SdkAction} action
   * @param {number} retries
   * @param {ConnectionLease} [lease]
   */
  async function attempt(signal, action, retries, lease) {
    for (let index = 0; ; index++) {
      signal.throwIfAborted();
      guard(lease?.key);
      lease?.renew();
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
      try {
        const result = await action({
          abortSignal: requestSignal, timeout: 15_000, floodSleepThreshold: 0, maxRetryCount: 0,
        });
        requestSignal.throwIfAborted();
        lease?.renew();
        return result;
      } catch (error) {
        const observedAt = now();
        const flood = floodWait(error, observedAt);
        if (flood) {
          if (flood.retryAt === null) backups.setUnknownPause(observedAt + unknownFloodCooldown);
          else backups.setPause(flood.scope, flood.code, flood.retryAt);
          await onPause?.();
          throw pauseFailure(pause() ?? flood);
        }
        if (lease?.key && /\bAUTH_KEY_DUPLICATED\b/.test(/** @type {any} */ (error)?.text || /** @type {any} */ (error)?.message || "")) {
          const scope = "key:" + lease.key;
          backups.setPause(scope, "AUTH_KEY_DUPLICATED", null);
          throw pauseFailure({ code: "AUTH_KEY_DUPLICATED", scope, retryAt: null });
        }
        signal.throwIfAborted();
        const failure = requestSignal.aborted ? requestSignal.reason : error;
        const routeFailure = proxyFailure?.(failure);
        if (routeFailure) throw routeFailure;
        if (!temporaryFailure(failure)) throw failure;
        if (index >= retries) {
          throw new TelegramFailure(502, "NETWORK_UNAVAILABLE", "Не удалось получить ответ от Telegram.", { transient: true });
        }
        await wait([5_000, 15_000][index] + jitter(), signal);
      }
    }
  }

  /**
   * @param {{ key: string, target?: string, accountId?: string, signal?: AbortSignal }} options
   * @param {(context: QueueContext) => Promise<any>} work
   * @returns {Promise<any>}
   */
  function run({ key, target, accountId, signal }, work) {
    if (stopped || signal?.aborted) return Promise.reject(signal?.reason ?? interrupted());
    const active = pause();
    if (active) return Promise.reject(pauseFailure(active));
    let job = jobs.get(key);
    if (!job || job.controller.signal.aborted) {
      if (jobs.size >= 256) return Promise.reject(new TelegramFailure(409, "QUEUE_FULL", "Дождитесь завершения запросов."));
      const controller = new AbortController();
      job = { controller, accountId, subscribers: 0 };
      const entry = job;
      jobs.set(key, entry);
      const jobSignal = controller.signal;
      job.result = tail.then(async () => {
        jobSignal.throwIfAborted();
        guard();
        if (previous && previous.target !== target) {
          const remaining = Math.min(interval, interval - (now() - previous.timestamp));
          if (remaining > 0) await wait(remaining, jobSignal);
        }
        jobSignal.throwIfAborted();
        guard();
        try {
          return await work({
            signal: jobSignal,
            now,
            guard,
            read: (action, lease) => attempt(jobSignal, action, 2, lease),
            call: (action, lease) => attempt(jobSignal, action, 0, lease),
          });
        } finally {
          previous = { target, timestamp: now() };
        }
      }).finally(() => {
        if (jobs.get(key) === entry) jobs.delete(key);
      });
      tail = job.result.then(() => {}, () => {});
    }
    const currentJob = /** @type {QueueJob} */ (job);
    currentJob.subscribers++;
    return new Promise((resolve, reject) => {
      function unsubscribe() {
        signal?.removeEventListener("abort", abort);
        currentJob.subscribers--;
      }
      function abort() {
        unsubscribe();
        if (!currentJob.subscribers) currentJob.controller.abort(signal?.reason);
        reject(signal?.reason);
      }
      signal?.addEventListener("abort", abort, { once: true });
      /** @type {Promise<any>} */ (currentJob.result).then(
        (/** @type {any} */ value) => {
          if (signal?.aborted) return;
          unsubscribe();
          resolve(value);
        },
        (/** @type {any} */ error) => {
          if (signal?.aborted) return;
          unsubscribe();
          reject(error);
        },
      );
    });
  }

  return {
    now, interval, pause, run,
    isIdle: () => jobs.size === 0,
    cancelAccount(id) {
      for (const job of jobs.values()) {
        if (job.accountId === id) job.controller.abort(staleSession());
      }
    },
    cancelAll() {
      for (const job of jobs.values()) job.controller.abort(interrupted());
      return tail;
    },
    stop() {
      stopped = true;
      return this.cancelAll();
    },
  };
}
