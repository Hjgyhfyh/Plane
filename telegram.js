import { randomUUID } from "node:crypto";
import { Router, json } from "express";
import multer from "multer";
import {
  HttpProxyConnectionError, HttpProxyTcpTransport, MemoryStorage, MtProxyTcpTransport,
  SocksProxyConnectionError, SocksProxyTcpTransport, TelegramClient, proxyTransportFromUrl,
} from "@mtcute/node";
import { Long } from "@mtcute/core";
import { BackupInputError, collectBackupSources, createImportBudget, uploadBackups } from "./backup-import.js";
import { readSavedFilters, validateSavedFilters, validateTags } from "./filters.js";
import { maxImportDurationMs, sqliteIsolationTimeoutMs } from "./import-formats.js";
import { validLanguage } from "./language.js";
import { canRevealLoginCode, loginServiceId, messageId, recognizeLoginEvent } from "./login-events.js";
import { isCalendarDate } from "./premium.js";
import { checkProxyConnection } from "./proxy-check.js";
import {
  invalidProxyView, parseProxyUrl, ProxyProfileError, publicProxyView,
} from "./proxy-profile.js";
import { inactiveSession } from "./session-health.js";
import { RequestError } from "./request-error.js";
import { desktopSessions, readSession } from "./session-import.js";
import { createRefreshJobs } from "./refresh-jobs.js";
import { getProfile, profileFields, sessionStatus } from "./telegram-profile.js";
import {
  createTelegramQueue, interrupted, maxBatchNetworkFailures, pauseFailure, staleSession, TelegramFailure,
} from "./telegram-queue.js";
import { sessionKey, withOwnedSession } from "./telegram-session.js";
import { parseTwoFactorRequest, twoFactorStatusFrom } from "./two-factor.js";

/**
 * @typedef {import("./types/contracts.js").BackupStore} BackupStore
 * @typedef {import("./types/contracts.js").AppSettings} AppSettings
 * @typedef {import("./types/contracts.js").QueueOptions} QueueOptions
 * @typedef {import("./types/contracts.js").QueueContext} QueueContext
 * @typedef {import("./types/contracts.js").SdkAction} SdkAction
 * @typedef {import("./types/contracts.js").TelegramCredentials} TelegramCredentials
 * @typedef {import("./types/contracts.js").AccountProfile} AccountProfile
 * @typedef {import("./types/contracts.js").SessionHealth} SessionHealth
 * @typedef {import("./types/contracts.js").SessionEntry} SessionEntry
 * @typedef {import("./types/contracts.js").RefreshUpdate} RefreshUpdate
 * @typedef {import("./types/contracts.js").Pause} Pause
 * @typedef {import("./types/contracts.js").AccountWrite} AccountWrite
 * @typedef {import("./types/contracts.js").LoginEvent} LoginEvent
 * @typedef {import("express").Response} ExpressResponse
 * @typedef {import("express").Request} ExpressRequest
 * @typedef {import("express").NextFunction} NextFunction
 * @typedef {RequestError & {
 *   code?: string, retryAt?: number | null, scope?: string | null, resumeAfter?: number | null, transient?: boolean,
 * }} ApiFailure
 * @typedef {import("./types/contracts.js").QueueOptions & { backups: BackupStore }} QueueFactoryOptions
 * @typedef {{
 *   backups: BackupStore, diagnostics?: { record?: (entry: Record<string, unknown>) => unknown },
 *   environmentCredentials: TelegramCredentials, proxyUrl?: string,
 *   clientFactory?: (options: any) => any, queueOptions?: QueueOptions, allowCodeReveal?: boolean,
 *   proxyCheck?: (profile: any, options?: any) => Promise<any>, proxyCheckOptions?: any,
 * }} TelegramRoutesOptions
 * @typedef {{
 *   profile: AccountProfile, version: string, failures: Array<{ field: string, failure: ApiFailure }>,
 * }} ImportResult
 * @typedef {{
 *   phone: string, write: AccountWrite, controller: AbortController, stage: "code" | "password",
 *   attempts: number, busy: boolean, hash?: string, delivery?: string,
 *   timer?: ReturnType<typeof setTimeout>, client?: any, closed?: Promise<void>,
 * }} PhoneFlow
 */

const proxyUnavailable = () => new TelegramFailure(502, "PROXY_UNAVAILABLE", {}, { scope: "global" });

function proxyInputFailure(error) {
  if (error instanceof ProxyProfileError) return new TelegramFailure(400, error.code || "PROXY_INVALID", error.message);
  return new TelegramFailure(400, "PROXY_INVALID");
}

function isProxyNetworkError(error) {
  if (error instanceof SocksProxyConnectionError || error instanceof HttpProxyConnectionError) return true;
  const code = String(error?.code || error?.text || error?.message || "");
  if (error?.name === "TimeoutError" || error?.name === "MtTimeoutError" || error?.name === "ConnectionClosedError") {
    return true;
  }
  return /TIMEOUT|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ENETUNREACH|EHOSTUNREACH|ERR_TLS|CERT_|UNABLE_TO_VERIFY|SELF_SIGNED|DEPTH_ZERO|Connection closed/i.test(code);
}

function createProxyTransport(profile) {
  let transport;
  try {
    transport = proxyTransportFromUrl(profile.url);
  } catch {
    throw new ProxyProfileError("PROXY_INVALID", "PROXY_INVALID");
  }
  if (profile.protocol === "socks4" || profile.protocol === "socks5") {
    if (!(transport instanceof SocksProxyTcpTransport)) {
      throw new ProxyProfileError("PROXY_INVALID", "PROXY_INVALID");
    }
    transport.proxy.user = profile.username;
    transport.proxy.password = profile.password;
  } else if (profile.protocol === "http" || profile.protocol === "https") {
    if (!(transport instanceof HttpProxyTcpTransport) || transport.proxy.tls !== (profile.protocol === "https")) {
      throw new ProxyProfileError("PROXY_INVALID", "PROXY_INVALID");
    }
    transport.proxy.user = profile.username;
    transport.proxy.password = profile.password;
  } else if (profile.protocol === "mtproxy") {
    if (!(transport instanceof MtProxyTcpTransport)) {
      throw new ProxyProfileError("PROXY_INVALID", "PROXY_INVALID");
    }
  } else {
    throw new ProxyProfileError("PROXY_UNSUPPORTED", "PROXY_UNSUPPORTED");
  }
  return transport;
}

/**
 * @param {any} error
 * @param {boolean} [proxyActive]
 * @returns {RequestError & {code?: string, retryAt?: number|null, scope?: string|null, transient?: boolean, resumeAfter?: number|null}}
 */
function telegramError(error, proxyActive = false) {
  if (error instanceof RequestError || error instanceof BackupInputError) return /** @type {any} */ (error);
  const code = error?.text || error?.message || "";
  const inactive = inactiveSession(error);
  if (inactive) return new RequestError(401, inactive.code);
  if (proxyActive && isProxyNetworkError(error)) return proxyUnavailable();
  if (error?.name === "TimeoutError" || /\b(TIMEOUT|ETIMEDOUT)\b/i.test(code)) {
    if (proxyActive) return proxyUnavailable();
    return new RequestError(504, "TELEGRAM_TIMEOUT");
  }
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ENETUNREACH|EHOSTUNREACH/.test(error?.code || code)) {
    if (proxyActive) return proxyUnavailable();
    return new RequestError(502, "TELEGRAM_UNREACHABLE");
  }
  if (/PHONE_NUMBER_BANNED/.test(code))
    return new RequestError(403, "PHONE_BANNED");
  const floodSeconds = code.match(/\bFLOOD_(?:PREMIUM_)?WAIT_(\d+)\b/)?.[1];
  if (floodSeconds) return new RequestError(429, "FLOOD_WAIT_SECONDS", { seconds: Number(floodSeconds) });
  if (/FLOOD/.test(code)) return new RequestError(429, "FLOOD_WAIT");
  if (/API_ID_INVALID|API_HASH_INVALID/.test(code))
    return new RequestError(503, "API_CREDENTIALS_INVALID");
  if (/PHONE_CODE_INVALID|PHONE_CODE_EMPTY|EMAIL_VERIFY_EXPIRED|EMAIL_CODE_INVALID/.test(code))
    return new RequestError(400, "CODE_INVALID");
  if (/PASSWORD_HASH_INVALID/.test(code))
    return new RequestError(400, "PASSWORD_INVALID");
  if (/SRP_ID_INVALID/.test(code))
    return new RequestError(409, "TWO_FACTOR_RETRY");
  if (/PHONE_NUMBER_INVALID|PHONE_NUMBER_UNOCCUPIED|sign.?up/i.test(code))
    return new RequestError(400, "PHONE_INVALID");
  if (/PHONE_CODE_EXPIRED|PHONE_CODE_HASH_INVALID/.test(code))
    return new RequestError(410, "CODE_EXPIRED");
  if (/SESSION_PASSWORD_NEEDED/.test(code))
    return new RequestError(401, "PASSWORD_REQUIRED");
  if (/AUTH_KEY_PERM_EMPTY/.test(code))
    return new RequestError(401, "SESSION_KEY_MISSING");
  if (/Payment is required/.test(code))
    return new RequestError(422, "CONFIRM_IN_APP");
  return new RequestError(502, "TELEGRAM_FAILED");
}

/**
 * @param {any} error
 * @param {string} fallback
 * @returns {RequestError}
 */
function localValidationError(error, fallback) {
  const code = typeof error?.code === "string" && error.code ? error.code : fallback;
  const params = error?.params && typeof error.params === "object" && !Array.isArray(error.params) ? error.params : {};
  return new RequestError(400, code, params);
}
/** @param {{ apiId?: unknown, apiHash?: unknown }} [credentials] */
function validCredentials({ apiId, apiHash } = {}) {
  return typeof apiId === "number" && Number.isInteger(apiId) && apiId > 0 && apiId <= 0x7fffffff &&
    typeof apiHash === "string" && /^[a-f\d]{32}$/i.test(apiHash);
}

/** @param {ExpressResponse} res @returns {AbortSignal} */
function requestSignal(res) {
  const controller = new AbortController();
  if (res.destroyed) controller.abort(interrupted());
  res.once("close", () => {
    if (!res.writableFinished) controller.abort(interrupted());
  });
  return controller.signal;
}

/** @param {unknown} id */
const accountId = (id) => typeof id === "string" && /^\d{1,20}$/.test(id);
export const maxPremiumCheckAccounts = 200;
const loginService = { _: "inputPeerUser", userId: loginServiceId, accessHash: Long.ZERO };
const loginSnapshotLifetime = 90_000;

function confirmedAccounts(value) {
  if (!Array.isArray(value) || !value.length || value.length > 1000) {
    throw new RequestError(400, "ACCOUNT_CONFIRMATION_INVALID");
  }
  const seen = new Set();
  return value.map((entry) => {
    const id = entry?.id;
    const version = entry?.version;
    if (!accountId(id) || !(version === null || typeof version === "string" && version.length > 0 && version.length <= 100) ||
        seen.has(id)) {
      throw new RequestError(400, "ACCOUNT_CONFIRMATION_INVALID");
    }
    seen.add(id);
    return { id, version };
  });
}

function confirmedVersion(value) {
  if (value === null) return null;
  if (typeof value !== "string" || !value || value.length > 100) {
    throw new RequestError(400, "ACCOUNT_VERSION_INVALID");
  }
  return value;
}

function premiumCheckIds(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new RequestError(400, "PREMIUM_IDS_INVALID");
  }
  const { ids } = body;
  if (!Array.isArray(ids) || !ids.length || ids.some((id) => !accountId(id))) {
    throw new RequestError(400, "PREMIUM_IDS_INVALID");
  }
  const unique = [...new Set(ids)];
  if (unique.length > maxPremiumCheckAccounts) {
    throw new RequestError(400, "PREMIUM_CHECK_LIMIT", { max: maxPremiumCheckAccounts });
  }
  return unique;
}

/**
 * @param {TelegramRoutesOptions} options
 * @returns {import("express").Router & { stop: () => Promise<void> }}
 */
export function telegramRoutes({
  backups, diagnostics, environmentCredentials, proxyUrl,
  clientFactory = (/** @type {any} */ options) => new TelegramClient(options),
  queueOptions, allowCodeReveal = false, proxyCheck = checkProxyConnection, proxyCheckOptions = {},
}) {
  const api = Router();
  const elapsed = (started) => Math.min(86_400_000, Math.max(0, Date.now() - started));
  const observe = (entry) => {
    try {
      diagnostics?.record?.(entry);
    } catch {
      // Diagnostics must never interrupt an operation.
    }
  };
  let credentials = backups.credentials() ?? environmentCredentials;
  const environmentProxy = typeof proxyUrl === "string" && proxyUrl.trim() ? proxyUrl.trim() : null;
  function resolveProxyRoute() {
    if (backups.setting("telegram-proxy-mode") === "direct") return { raw: null, profile: null, error: null };
    const raw = backups.setting("telegram-proxy") ?? environmentProxy;
    if (!raw) return { raw: null, profile: null, error: null };
    try {
      const profile = parseProxyUrl(raw);
      createProxyTransport(profile);
      return { raw, profile, error: null };
    } catch (error) {
      return {
        raw, profile: null,
        error: error instanceof ProxyProfileError
          ? error
          : new ProxyProfileError("PROXY_INVALID", "PROXY_INVALID"),
      };
    }
  }
  let proxyRoute = resolveProxyRoute();
  const proxyActive = () => Boolean(proxyRoute.raw);
  const proxyFailure = (error) => proxyActive() && isProxyNetworkError(error) ? proxyUnavailable() : null;
  const readableError = (error) => telegramError(error, proxyActive());
  /** @type {Map<string, PhoneFlow>} */
  const flows = new Map();
  const queue = createTelegramQueue({
    ...queueOptions, backups, proxyFailure,
    onPause: async () => {
      await Promise.all(Array.from(flows).filter(([, flow]) => !flow.busy).map(([id]) => closeFlow(id)));
    },
  });
  /** @type {Map<string, { version: string, expiresAt: number, events: LoginEvent[] }>} */
  const loginSnapshots = new Map();
  const runMaintenance = () => {
    try {
      backups.maintenance(queue.now());
    } catch { /* Retry cleanup on the next access. */ }
  };
  runMaintenance();
  const historyCleanup = setInterval(runMaintenance, 60 * 60_000).unref();
  const lifetime = 5 * 60_000;
  let activeImports = 0;
  let closing = false;
  let proxyChecking = false;
  const updatesRoute = Object.freeze({ mode: "manual", usesTelegramProxy: false });

  function proxyView() {
    if (!proxyRoute.raw) return { ...publicProxyView(null), updates: updatesRoute };
    if (!proxyRoute.profile) {
      return {
        ...invalidProxyView(proxyRoute.error?.code || "PROXY_INVALID", proxyRoute.error?.params || {}),
        updates: updatesRoute,
      };
    }
    return { ...publicProxyView(proxyRoute.profile), updates: updatesRoute };
  }

  function validateProxyInput(raw) {
    let profile;
    try {
      profile = parseProxyUrl(raw);
      createProxyTransport(profile);
    } catch (error) {
      throw proxyInputFailure(error);
    }
    return profile;
  }

  const makeClient = () => {
    const route = proxyRoute;
    /** @type {Record<string, any>} */
    const options = {
      ...credentials,
      storage: new MemoryStorage(),
      disableUpdates: true,
      logLevel: 0,
      initConnectionOptions: { deviceModel: "Plane" },
    };
    if (route.raw) {
      if (!route.profile) {
        throw new TelegramFailure(400, route.error?.code || "PROXY_INVALID",
          route.error?.message || "PROXY_INVALID", { scope: "global" });
      }
      options.transport = createProxyTransport(route.profile);
    }
    return clientFactory(options);
  };

  /**
   * @template T
   * @param {string | object} session
   * @param {string} key
   * @param {QueueContext} context
   * @param {(client: any, context: QueueContext & { assertCurrent: () => void }) => Promise<T>} work
   * @returns {Promise<T>}
   */
  function owned(session, key, context, work) {
    return /** @type {Promise<T>} */ (withOwnedSession({ backups, makeClient, session, key, context }, work));
  }

  /**
   * @param {{ id: string, version: string, fields: string[] }} account
   * @param {AbortSignal} signal
   * @returns {Promise<RefreshUpdate>}
   */
  async function refresh({ id, version, fields }, signal) {
    const stored = backups.sessionEntry(id);
    if (!stored || stored.version !== version) throw staleSession();
    const key = sessionKey(stored.session);
    const started = Date.now();
    try {
      const result = await queue.run({ key: JSON.stringify(["refresh", id, version, fields]), target: key, accountId: id, signal }, async (ctx) => {
        if (backups.sessionVersion(id) !== version) throw staleSession();
        const previous = backups.profile(id);
        /** @type {Awaited<ReturnType<typeof getProfile>> | undefined} */
        let update;
        try {
          update = await owned(stored.session, key, ctx, async (client, context) => {
            const value = await getProfile(client, context, {
              expectedId: id, readPrevious: () => previous, fields, readableError,
            });
            context.assertCurrent();
            const saved = backups.updateProfile(id, version, value.profile, value.health, value.freshness);
            if (!saved) throw staleSession();
            return value;
          });
        } catch (error) {
          ctx.signal.throwIfAborted();
          const failure = readableError(error);
          const health = sessionStatus(previous?.sessionHealth, ctx.now(), false, failure);
          if (!backups.updateProfile(id, version, {}, health, {})) throw staleSession();
          return {
            state: "failed", code: health.code, reason: health.reason, retryAt: health.retryAt,
            scope: health.scope, lastSuccessAt: health.lastSuccessAt, transient: Boolean(failure.transient),
          };
        }
        const { health, failures } = update;
        return {
          state: failures.length ? "partial" : "updated",
          ...(health.code ? { code: health.code } : {}),
          reason: health.reason,
          retryAt: health.retryAt ?? null, scope: health.scope ?? null, lastSuccessAt: health.lastSuccessAt,
          transient: failures.some(({ failure }) => failure.transient),
          fields: failures.map(({ field }) => field),
        };
      });
      observe({
        module: "telegram", event: "PROFILE_REFRESH", count: 1, durationMs: elapsed(started),
        result: result.state === "updated" ? "OK" : result.state === "partial" ? "PARTIAL" : "ERROR",
      });
      return result;
    } catch (error) {
      observe({
        module: "telegram", event: "PROFILE_REFRESH", count: 1, durationMs: elapsed(started),
        result: error?.code === "CANCELLED" ? "CANCELLED" : error?.code === "SESSION_CHANGED" || error?.status === 409
          ? "SKIPPED" : "ERROR",
      });
      throw error;
    }
  }

  const batch = createRefreshJobs({ backups, queue, refresh });

  api.use((_, res, next) => closing ? res.status(423).json({ error: "STORAGE_CLOSING", code: "STORAGE_CLOSING", params: {} }) : next());
  api.get("/config", (_, res) => {
    const locale = backups.setting("language");
    res.json({
      configured: validCredentials(credentials),
      version: process.env.PLANE_VERSION || null,
      pause: queue.pause(),
      locale: validLanguage(locale) ? locale : "ru",
    });
  });
  api.post("/preferences/language", json({ limit: "1kb" }), (req, res) => {
    const locale = req.body?.locale;
    if (!validLanguage(locale)) throw new RequestError(400, "LANGUAGE_UNSUPPORTED");
    backups.saveSetting("language", locale);
    observe({ module: "settings", event: "LANGUAGE_CHANGE", result: "OK", count: 1 });
    res.sendStatus(204);
  });
  api.get("/preferences/filters", (_, res) => {
    res.json({ filters: readSavedFilters(backups.setting("saved-filters")) });
  });
  api.put("/preferences/filters", json({ limit: "32kb" }), (req, res) => {
    let filters;
    try {
      filters = validateSavedFilters(req.body?.filters);
    } catch (error) {
      throw localValidationError(error, "FILTERS_INVALID");
    }
    backups.saveSetting("saved-filters", JSON.stringify(filters));
    res.json({ filters });
  });
  api.get("/accounts/:id/login-history", (req, res) => {
    const { id } = req.params;
    if (!accountId(id) || !backups.profile(id)) throw new RequestError(404, "ACCOUNT_NOT_FOUND");
    res.json(allowCodeReveal ? backups.loginHistory(id, queue.now()) : { enabled: false, events: [] });
  });
  api.post("/accounts/:id/login-history", json({ limit: "1kb" }), (req, res) => {
    if (!allowCodeReveal) throw new RequestError(403, "HISTORY_DESKTOP_ONLY");
    const { id } = req.params;
    if (!accountId(id) || !backups.profile(id)) throw new RequestError(404, "ACCOUNT_NOT_FOUND");
    if (typeof req.body?.enabled !== "boolean") throw new RequestError(400, "HISTORY_STATE_REQUIRED");
    backups.setLoginHistory(id, req.body.enabled);
    res.json(backups.loginHistory(id, queue.now()));
  });
  api.post("/telegram/pause/acknowledge", json({ limit: "4kb" }), (req, res) => {
    if (req.body?.confirm !== true) throw new RequestError(400, "PAUSE_CONFIRM_REQUIRED");
    const now = queue.now();
    const pause = backups.pause("global", now);
    if (pause) {
      if (pause.code !== "FLOOD_WAIT_UNKNOWN" || /** @type {number} */ (pause.resumeAfter) > now) throw pauseFailure(pause);
      if (activeImports || flows.size || batch.isRunning() || !queue.isIdle()) {
        throw new RequestError(409, "TELEGRAM_BUSY");
      }
      backups.clearUnknownPause(now);
    }
    const remaining = queue.pause();
    if (remaining) throw pauseFailure(remaining);
    if (pause) observe({ module: "queue", event: "PAUSE_CLEAR", result: "OK", count: 1 });
    res.json({ pause: null });
  });
  api.post("/config", json({ limit: "4kb" }), async (req, res) => {
    const started = Date.now();
    const id = typeof req.body?.apiId === "string" ? req.body.apiId.trim() : "";
    const hash = typeof req.body?.apiHash === "string" ? req.body.apiHash.trim().toLowerCase() : "";
    const next = { apiId: /^\d+$/.test(id) ? Number(id) : NaN, apiHash: hash };
    if (!validCredentials(next)) {
      throw new RequestError(400, "API_CREDENTIALS_FORMAT");
    }
    backups.saveCredentials(next.apiId, next.apiHash);
    credentials = next;
    await stopActiveWork();
    observe({ module: "settings", event: "CONFIG_SAVE", result: "OK", count: 1, durationMs: elapsed(started) });
    res.json({ configured: true });
  });
  api.get("/proxy", (_, res) => res.json(proxyView()));
  api.post("/proxy", json({ limit: "8kb" }), async (req, res) => {
    const started = Date.now();
    const raw = req.body?.url;
    if (typeof raw !== "string") throw new RequestError(400, "PROXY_URL_REQUIRED");
    const profile = validateProxyInput(raw);
    const oldRaw = proxyRoute.raw;
    backups.saveSetting("telegram-proxy", profile.url);
    backups.saveSetting("telegram-proxy-mode", "proxy");
    proxyRoute = resolveProxyRoute();
    if (oldRaw !== proxyRoute.raw) await stopActiveWork();
    observe({ module: "proxy", event: "PROXY_SAVE", result: "OK", count: 1, durationMs: elapsed(started) });
    res.json(proxyView());
  });
  api.delete("/proxy", async (_, res) => {
    const started = Date.now();
    const oldRaw = proxyRoute.raw;
    backups.deleteSetting("telegram-proxy");
    backups.saveSetting("telegram-proxy-mode", "direct");
    proxyRoute = resolveProxyRoute();
    if (oldRaw !== proxyRoute.raw) await stopActiveWork();
    observe({ module: "proxy", event: "PROXY_REMOVE", result: "OK", count: 1, durationMs: elapsed(started) });
    res.json(proxyView());
  });
  api.post("/proxy/check", json({ limit: "8kb" }), async (req, res) => {
    const started = Date.now();
    const body = req.body ?? {};
    if (body.url !== undefined && typeof body.url !== "string") {
      throw new RequestError(400, "PROXY_URL_STRING");
    }
    let profile;
    if (typeof body.url === "string" && body.url.trim()) {
      profile = validateProxyInput(body.url);
    } else if (proxyRoute.raw) {
      if (!proxyRoute.profile) throw proxyInputFailure(proxyRoute.error);
      profile = proxyRoute.profile;
    } else {
      profile = null;
    }
    if (proxyChecking) throw new RequestError(409, "PROXY_CHECK_BUSY");
    proxyChecking = true;
    try {
      const result = await proxyCheck(profile, proxyCheckOptions);
      observe({
        module: "proxy", event: "PROXY_CHECK", count: 1, durationMs: elapsed(started),
        result: result.ok ? "OK" : result.code === "PROXY_TIMEOUT" ? "TIMEOUT" : "ERROR",
      });
      res.json({ ...result, warning: profile?.warning ?? null });
    } finally {
      proxyChecking = false;
    }
  });
  api.get("/accounts", (_, res) => res.json(backups.list()));
  api.get("/accounts/health", (_, res) => res.json(backups.health()));

  api.delete("/accounts", json({ limit: "64kb" }), (req, res) => {
    const started = Date.now();
    const confirmed = confirmedAccounts(req.body?.accounts);
    const result = backups.removeConfirmed(confirmed);
    result.removed.forEach((id) => {
      queue.cancelAccount(id);
      loginSnapshots.delete(id);
    });
    observe({
      module: "accounts", event: "ACCOUNT_REMOVE", result: "OK", count: result.removed.length, durationMs: elapsed(started),
    });
    res.json(result);
  });
  api.delete("/accounts/inactive", json({ limit: "64kb" }), (req, res) => {
    const started = Date.now();
    const confirmed = confirmedAccounts(req.body?.accounts);
    const result = backups.removeInactive(confirmed);
    result.removed.forEach((id) => queue.cancelAccount(id));
    observe({
      module: "accounts", event: "ACCOUNT_REMOVE", result: "OK", count: result.removed.length, durationMs: elapsed(started),
    });
    res.json(result);
  });
  api.delete("/accounts/:id/inactive", json({ limit: "4kb" }), (req, res) => {
    if (!accountId(req.params.id)) throw new RequestError(404, "ACCOUNT_NOT_FOUND");
    const started = Date.now();
    const version = confirmedVersion(req.body?.version);
    const result = backups.removeInactive([{ id: req.params.id, version }]);
    if (!result.removed.length) {
      const active = result.skipped[0]?.reason === "active";
      throw new RequestError(409, active ? "SESSION_ACTIVE_AGAIN" : "SESSION_CHANGED_OR_MISSING");
    }
    queue.cancelAccount(req.params.id);
    observe({
      module: "accounts", event: "ACCOUNT_REMOVE", result: "OK", count: result.removed.length, durationMs: elapsed(started),
    });
    res.json({ removed: result.removed });
  });
  api.delete("/accounts/:id", json({ limit: "4kb" }), (req, res) => {
    if (!accountId(req.params.id)) throw new RequestError(404, "ACCOUNT_NOT_FOUND");
    const started = Date.now();
    const version = confirmedVersion(req.body?.version);
    if (!backups.remove(req.params.id, version).changes) {
      throw new RequestError(409, "ACCOUNT_VERSION_CONFLICT");
    }
    queue.cancelAccount(req.params.id);
    loginSnapshots.delete(req.params.id);
    observe({
      module: "accounts", event: "ACCOUNT_REMOVE", result: "OK", count: 1, durationMs: elapsed(started),
    });
    res.sendStatus(204);
  });
  api.all("/accounts/:id/backup/:format", (_, res) => {
    res.status(410).json({
      error: "BACKUP_EXPORT_DESKTOP_ONLY", code: "BACKUP_EXPORT_DESKTOP_ONLY", params: {},
    });
  });

  api.get("/accounts/:id/premium", (req, res) => {
    const profile = accountId(req.params.id) && backups.profile(req.params.id);
    if (!profile) throw new RequestError(404, "ACCOUNT_NOT_FOUND");
    res.json(profile.premiumDetails ?? { active: Boolean(profile.premium), months: null, status: null, date: null });
  });
  api.post("/accounts/:id/premium-end", json({ limit: "4kb" }), (req, res) => {
    const { date } = req.body ?? {};
    if (date !== null && !isCalendarDate(date)) throw new RequestError(400, "PREMIUM_DATE_REQUIRED");
    if (!accountId(req.params.id) || !backups.setPremiumEnd(req.params.id, date)) {
      throw new RequestError(404, "ACCOUNT_NOT_FOUND");
    }
    res.json({ date });
  });
  api.post("/accounts/:id/favorite", json({ limit: "1kb" }), (req, res) => {
    const { id } = req.params;
    if (!accountId(id)) throw new RequestError(404, "ACCOUNT_NOT_FOUND");
    if (typeof req.body?.favorite !== "boolean") throw new RequestError(400, "FAVORITE_STATE_INVALID");
    const profile = backups.setFavorite(id, req.body.favorite);
    if (!profile) throw new RequestError(404, "ACCOUNT_NOT_FOUND");
    res.json({ profile });
  });
  api.post("/accounts/:id/tags", json({ limit: "4kb" }), (req, res) => {
    const { id } = req.params;
    if (!accountId(id)) throw new RequestError(404, "ACCOUNT_NOT_FOUND");
    let tags;
    try {
      tags = validateTags(req.body?.tags);
    } catch (error) {
      throw localValidationError(error, "TAGS_INVALID");
    }
    const profile = backups.setTags(id, tags);
    if (!profile) throw new RequestError(404, "ACCOUNT_NOT_FOUND");
    res.json({ profile });
  });
  api.patch("/accounts/:id/local", json({ limit: "4kb" }), (req, res) => {
    const { id } = req.params;
    if (!accountId(id)) throw new RequestError(404, "ACCOUNT_NOT_FOUND");
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    /** @type {{favorite?: boolean, tags?: string[]}} */
    const changes = {};
    if (Object.hasOwn(body, "favorite")) {
      if (typeof body.favorite !== "boolean") throw new RequestError(400, "FAVORITE_STATE_INVALID");
      changes.favorite = body.favorite;
    }
    if (Object.hasOwn(body, "tags")) {
      try {
        changes.tags = validateTags(body.tags);
      } catch (error) {
        throw localValidationError(error, "TAGS_INVALID");
      }
    }
    if (changes.favorite === undefined && changes.tags === undefined) {
      throw new RequestError(400, "LOCAL_CHANGES_REQUIRED");
    }
    const profile = backups.setLocal(id, changes);
    if (!profile) throw new RequestError(404, "ACCOUNT_NOT_FOUND");
    res.json({ profile });
  });

  api.get("/folders", (_, res) => res.json(backups.listFolders()));
  api.post("/folders", json({ limit: "4kb" }), (req, res) => {
    res.json(backups.createFolder(req.body?.name));
  });
  api.patch("/folders/:id", json({ limit: "4kb" }), (req, res) => {
    res.json(backups.renameFolder(req.params.id, req.body?.name));
  });
  api.delete("/folders/:id", (req, res) => {
    backups.deleteFolder(req.params.id);
    res.sendStatus(204);
  });
  api.post("/accounts/:id/notes", json({ limit: "24kb" }), (req, res) => {
    if (!accountId(req.params.id)) throw new RequestError(404, "ACCOUNT_NOT_FOUND");
    if (typeof req.body?.notes !== "string") throw new RequestError(400, "NOTES_INVALID");
    res.json(backups.setNotes(req.params.id, req.body.notes));
  });
  api.post("/accounts/:id/folder", json({ limit: "4kb" }), (req, res) => {
    if (!accountId(req.params.id)) throw new RequestError(404, "ACCOUNT_NOT_FOUND");
    const { folderId } = req.body ?? {};
    if (folderId !== null && typeof folderId !== "string") {
      throw new RequestError(400, "ACCOUNT_FOLDER_INVALID");
    }
    res.json(backups.moveAccount(req.params.id, folderId));
  });

  api.post("/accounts/refresh", json({ limit: "32kb" }), (req, res) => {
    if (!validCredentials(credentials)) throw new RequestError(503, "CREDENTIALS_MISSING");
    res.status(202).json(batch.start(req.body ?? {}));
  });
  api.get("/accounts/refresh/:job", (req, res) => res.json(batch.get(req.params.job)));
  api.delete("/accounts/refresh/:job", (req, res) => res.json(batch.cancel(req.params.job)));
  api.post("/accounts/premium/check", json({ limit: "16kb" }), (req, res) => {
    if (!validCredentials(credentials)) throw new RequestError(503, "CREDENTIALS_MISSING");
    const ids = premiumCheckIds(req.body);
    res.status(202).json(batch.start({ ids, fields: ["premium"], stale: false }));
  });
  api.get("/accounts/premium/check/:job", (req, res) => res.json(batch.get(req.params.job)));
  api.delete("/accounts/premium/check/:job", (req, res) => res.json(batch.cancel(req.params.job)));

  api.use((_, res, next) => {
    if (!validCredentials(credentials)) {
      return res.status(503).json({ error: "CREDENTIALS_MISSING", code: "CREDENTIALS_MISSING", params: {} });
    }
    next();
  }, json({ limit: "4kb" }));

  /** @param {string} id @returns {SessionEntry} */
  function loginSession(id) {
    if (!accountId(id)) throw new RequestError(404, "ACCOUNT_NOT_FOUND");
    const stored = backups.sessionEntry(id);
    if (!stored) throw new RequestError(404, "LOCAL_SESSION_NOT_FOUND");
    return stored;
  }

  /**
   * @param {string} id
   * @param {SessionEntry} stored
   * @param {ExpressResponse} res
   * @param {string | number} operation
   * @param {(client: any, context: QueueContext & { assertCurrent: () => void }) => Promise<any>} work
   * @returns {Promise<any>}
   */
  async function readLoginEvents(id, stored, res, operation, work) {
    const key = sessionKey(stored.session);
    const result = await queue.run({
      key: JSON.stringify(["login-events", id, stored.version, operation]), target: key, accountId: id, signal: requestSignal(res),
    }, async (ctx) => {
      if (backups.sessionVersion(id) !== stored.version) throw staleSession();
      try {
        return await owned(stored.session, key, ctx, work);
      } catch (error) {
        const inactive = inactiveSession(error);
        if (inactive && !ctx.signal.aborted) {
          const profile = backups.profile(id);
          const failure = readableError(error);
          backups.updateProfile(id, stored.version, {}, sessionStatus(profile?.sessionHealth, ctx.now(), false, failure), {});
        }
        throw error;
      }
    });
    if (closing || backups.sessionVersion(id) !== stored.version) throw staleSession();
    return result;
  }

  /**
   * @param {string} id
   * @param {SessionEntry} stored
   * @param {ExpressResponse} res
   * @param {string} operation
   * @param {(client: any, context: QueueContext & { assertCurrent: () => void }) => Promise<any>} work
   * @returns {Promise<any>}
   */
  function twoFactorOperation(id, stored, res, operation, work) {
    const key = sessionKey(stored.session);
    return queue.run({
      key: JSON.stringify(["two-factor", id, stored.version, operation]), target: key, accountId: id, signal: requestSignal(res),
    }, async (ctx) => {
      if (backups.sessionVersion(id) !== stored.version) throw staleSession();
      try {
        return await owned(stored.session, key, ctx, work);
      } catch (error) {
        const inactive = inactiveSession(error);
        if (inactive && !ctx.signal.aborted) {
          const profile = backups.profile(id);
          const failure = readableError(error);
          backups.updateProfile(id, stored.version, {}, sessionStatus(profile?.sessionHealth, ctx.now(), false, failure), {});
        }
        throw error;
      }
    });
  }

  api.get("/accounts/:id/two-factor", async (req, res) => {
    const { id } = req.params;
    const stored = loginSession(id);
    const status = await twoFactorOperation(id, stored, res, "status", async (client, ctx) => {
      const password = await ctx.read((options) => client.withParams(options).call({ _: "account.getPassword" }));
      return twoFactorStatusFrom(password);
    });
    if (closing || backups.sessionVersion(id) !== stored.version) throw staleSession();
    if (!res.destroyed) res.json(status);
  });

  api.post("/accounts/:id/two-factor", async (req, res) => {
    const { id } = req.params;
    const started = Date.now();
    const stored = loginSession(id);
    const parsed = parseTwoFactorRequest(req.body);
    if (!parsed.ok || !parsed.value) {
      throw new RequestError(400, parsed.code ?? "TWO_FACTOR_ACTION_INVALID", parsed.params ?? {});
    }
    const input = parsed.value;
    const status = await twoFactorOperation(id, stored, res, `update:${randomUUID()}`, async (client, ctx) => {
      const password = await ctx.read((options) => client.withParams(options).call({ _: "account.getPassword" }));
      const current = twoFactorStatusFrom(password);
      if (input.action === "enable") {
        if (current.enabled) throw new TelegramFailure(409, "TWO_FACTOR_ALREADY_ENABLED");
        await ctx.call((options) => client.withParams(options).enableCloudPassword({
          password: input.password, hint: input.hint,
        }));
        return { ...current, enabled: true, hint: input.hint };
      }
      if (!current.enabled) throw new TelegramFailure(409, "TWO_FACTOR_NOT_ENABLED");
      if (input.action === "change") {
        await ctx.call((options) => client.withParams(options).changeCloudPassword({
          currentPassword: input.currentPassword, newPassword: input.password, hint: input.hint,
        }));
        return { ...current, enabled: true, hint: input.hint };
      }
      await ctx.call((options) => client.withParams(options).removeCloudPassword(input.currentPassword));
      return { ...current, enabled: false, hint: "" };
    });
    backups.updateProfile(id, stored.version, { twoFactor: status.enabled }, undefined, { twoFactor: queue.now() });
    observe({
      module: "telegram", event: "TWO_FACTOR_UPDATE", result: "OK", count: 1, durationMs: elapsed(started),
    });
    if (!res.destroyed) res.json(status);
  });

  api.post("/accounts/:id/login-messages", async (req, res) => {
    const { id } = req.params;
    const started = Date.now();
    const stored = loginSession(id);
    const events = await readLoginEvents(id, stored, res, "metadata", async (client, ctx) => {
      const rows = /** @type {Array<{ raw: any }>} */ (await ctx.call((options) =>
        client.withParams(options).getHistory(loginService, { limit: 10 })));
      const now = ctx.now();
      return rows.slice(0, 10).flatMap(({ raw }) => {
        const event = recognizeLoginEvent(raw, now);
        if (!event) return [];
        const { id, type, receivedAt } = event;
        return [{ id, type, receivedAt, canReveal: allowCodeReveal && canRevealLoginCode(event, now) }];
      });
    });
    if (res.destroyed) return;
    if (allowCodeReveal) {
      const now = queue.now();
      loginSnapshots.delete(id);
      loginSnapshots.set(id, { version: stored.version, expiresAt: now + loginSnapshotLifetime, events });
      if (loginSnapshots.size > 32) {
        const oldest = loginSnapshots.keys().next().value;
        if (oldest !== undefined) loginSnapshots.delete(oldest);
      }
      backups.loginHistory(id, now, events);
    }
    observe({
      module: "telegram", event: "LOGIN_EVENTS_CHECK", result: "OK", count: events.length, durationMs: elapsed(started),
    });
    res.json({ events });
  });

  api.post("/accounts/:id/login-messages/reveal", async (req, res) => {
    if (!allowCodeReveal) throw new RequestError(403, "REVEAL_DESKTOP_ONLY");
    const { id } = req.params;
    const stored = loginSession(id);
    const selected = req.body?.id;
    if (!messageId(selected)) throw new RequestError(400, "LOGIN_EVENT_REQUIRED");
    const unavailable = () => new TelegramFailure(404, "LOGIN_EVENT_UNAVAILABLE");
    const snapshot = loginSnapshots.get(id);
    const event = snapshot?.events.find((item) => item.id === selected && item.canReveal);
    const now = queue.now();
    if (!event || !snapshot || snapshot.version !== stored.version || snapshot.expiresAt <= now || !canRevealLoginCode(event, now)) {
      throw unavailable();
    }
    const code = await readLoginEvents(id, stored, res, selected, async (client, ctx) => {
      if (snapshot.expiresAt <= ctx.now() || !canRevealLoginCode(event, ctx.now())) throw unavailable();
      const [row] = await ctx.call((options) => client.withParams(options).getMessages(loginService, [selected]));
      const fresh = recognizeLoginEvent(row?.raw, ctx.now());
      if (!fresh?.code || fresh.id !== selected || fresh.receivedAt !== event.receivedAt || !canRevealLoginCode(fresh, ctx.now())) {
        throw unavailable();
      }
      return fresh.code;
    });
    if (!res.destroyed) res.json({ code });
  });

  /** @param {number} files @param {number} fileSize @param {number} fields */
  const upload = (files, fileSize, fields) => multer({
    limits: { files, fileSize, fields, fieldSize: 1024 },
    storage: multer.memoryStorage(),
  });

  /**
   * @param {any} client
   * @param {QueueContext & { assertCurrent?: () => void }} context
   * @param {AccountWrite} write
   * @returns {Promise<ImportResult>}
   */
  async function saveEnteredProfile(client, context, write) {
    const value = await getProfile(client, context, {
      fields: Object.keys(profileFields), readableError,
      readPrevious(id) {
        if (!write.isCurrent(id)) throw staleSession();
        return backups.profile(id);
      },
    });
    if (value.health.state === "inactive") throw /** @type {{ failure: any }} */ (value.failures.at(-1)).failure;
    const session = await client.exportSession();
    context.signal.throwIfAborted();
    context.assertCurrent?.();
    const saved = write.save({ ...value.profile, sessionHealth: value.health }, session, value.freshness);
    if (!saved) throw staleSession();
    return { ...saved, failures: value.failures };
  }

  /**
   * @param {string | { authKey: Buffer | Uint8Array }} session
   * @param {AbortSignal} signal
   * @param {AccountWrite} write
   * @returns {Promise<ImportResult>}
   */
  function importProfile(session, signal, write) {
    const key = sessionKey(session);
    return queue.run({ key: `import:${write.revision}:${key}`, target: key, signal }, (ctx) =>
      owned(session, key, ctx, (client, context) => saveEnteredProfile(client, context, write)));
  }

  /**
   * @param {ExpressRequest} req
   * @param {ExpressResponse} res
   * @param {NextFunction} next
   */
  function limitImports(req, res, next) {
    const pause = queue.pause();
    if (pause) throw pauseFailure(pause);
    if (activeImports >= 2) throw new RequestError(429, "IMPORT_BUSY");
    /** @type {any} */ (req).importStartedAt ??= Date.now();
    const write = backups.beginAccountWrite();
    res.locals.accountWrite = write;
    res.locals.diagnosticStarted = Date.now();
    activeImports++;
    res.once("close", () => {
      activeImports--;
      write.release();
    });
    next();
  }

  /**
   * @param {ExpressResponse} res
   * @param {Array<() => any>} jobs
   * @param {string[]} [issues]
   * @param {{ checkTime: () => void, remainingMs: () => number }} [budget]
   */
  async function finishImport(res, jobs, issues = [], budget) {
    const signal = requestSignal(res);
    const write = /** @type {AccountWrite} */ (res.locals.accountWrite);
    /** @type {Map<string, ImportResult>} */
    const profiles = new Map();
    let skipped = issues.length;
    /** @type {ApiFailure | undefined} */
    let lastFailure;
    /** @type {ApiFailure | undefined} */
    let stop;
    let networkFailures = 0;
    for (const [index, read] of jobs.entries()) {
      if (signal.aborted || closing) return;
      /** @type {ApiFailure[]} */
      let failures;
      try {
        budget?.checkTime?.();
        const result = await importProfile(await read(), signal, write);
        profiles.set(result.profile.id, result);
        failures = result.failures.map(({ failure }) => /** @type {ApiFailure} */ (failure));
      } catch (error) {
        lastFailure = readableError(error);
        skipped++;
        failures = [lastFailure];
        if (lastFailure instanceof BackupInputError) stop = lastFailure;
      }
      issues.push(...failures.map((failure) => failure.code));
      if (!stop) stop = failures.find((failure) => failure.scope === "global");
      if (!stop && failures.some((failure) => failure.transient) && ++networkFailures >= maxBatchNetworkFailures) {
        stop = new TelegramFailure(502, "GROUP_UNAVAILABLE");
        issues.push(stop.code);
      }
      if (stop) {
        skipped += jobs.length - index - 1;
        break;
      }
    }
    for (const [id, { version }] of profiles) {
      if (backups.sessionVersion(id) === version) continue;
      profiles.delete(id);
      skipped++;
      lastFailure = staleSession();
      issues.push(lastFailure.code);
    }
    if (!profiles.size) throw stop ?? lastFailure ?? new RequestError(400, issues[0] || "IMPORT_EMPTY");
    observe({
      module: "import", event: "ACCOUNT_IMPORT", result: skipped ? "PARTIAL" : "OK", count: profiles.size,
      durationMs: elapsed(res.locals.diagnosticStarted ?? Date.now()),
    });
    res.json({
      profiles: [...profiles.values()].map(({ profile }) => profile), skipped, issues: [...new Set(issues)].slice(0, 3),
      ...(stop && { code: stop.code, retryAt: stop.retryAt, scope: stop.scope }),
    });
  }

  function importBudget(req) {
    const started = Number.isFinite(/** @type {any} */ (req).importStartedAt) ? /** @type {any} */ (req).importStartedAt : Date.now();
    return createImportBudget({ deadline: started + maxImportDurationMs });
  }

  api.post("/import/session", limitImports, upload(1, 16 * 1024 * 1024, 0).single("session"), async (req, res) => {
    const budget = importBudget(req);
    const timeoutMs = Math.max(1, Math.min(sqliteIsolationTimeoutMs, budget.remainingMs()));
    await finishImport(res, [() => readSession(req.file, { timeoutMs })], [], budget);
  });
  api.post("/import/tdata", limitImports, upload(32, 128 * 1024, 1).array("files", 32), async (req, res) => {
    const passcode = req.body?.passcode ?? "";
    if (typeof passcode !== "string" || passcode.length > 256) throw new RequestError(400, "PASSCODE_INVALID");
    const budget = importBudget(req);
    await finishImport(res, await desktopSessions(req.files || [], passcode, { budget }), [], budget);
  });

  api.post("/import/backups", limitImports, uploadBackups, async (req, res) => {
    const passcode = req.body?.passcode ?? "";
    if (typeof passcode !== "string" || passcode.length > 256) {
      throw new RequestError(400, "TDATA_PASSCODE_INVALID");
    }
    const budget = importBudget(req);
    const { sources, issues } = await collectBackupSources(req.files || [], { budget });
    /** @type {Array<() => any>} */
    const jobs = [];
    for (const source of sources) {
      if (source.type === "session") {
        jobs.push(() => {
          const timeoutMs = Math.max(1, Math.min(sqliteIsolationTimeoutMs, budget.remainingMs()));
          return readSession(source.file, { timeoutMs });
        });
      } else {
        try {
          jobs.push(...await desktopSessions(source.files, passcode, { budget }));
        } catch (error) {
          issues.push(readableError(error).code);
        }
      }
    }
    if (jobs.length > 100) throw new RequestError(400, "IMPORT_LIMIT", { max: 100 });
    await finishImport(res, jobs, issues, budget);
  });

  /** @param {string | undefined} id @param {boolean} [cancel] @returns {Promise<void> | undefined} */
  function closeFlow(id, cancel = true) {
    if (id === undefined) return;
    const flow = flows.get(id);
    if (!flow) return;
    flows.delete(id);
    flow.write.release();
    if (cancel) flow.controller.abort(interrupted());
    clearTimeout(flow.timer);
    return disposeFlow(flow);
  }

  async function stopActiveWork() {
    await Promise.all([
      batch.stop(),
      queue.cancelAll(),
      ...Array.from(flows.keys(), (id) => closeFlow(id)),
    ]);
  }

  /** @param {PhoneFlow} flow @returns {Promise<void>} */
  function disposeFlow(flow) {
    return flow.closed ??= Promise.resolve().then(() => flow.client?.destroy()).catch(() => {});
  }

  /**
   * @param {ExpressResponse} res
   * @param {string} id
   * @param {PhoneFlow} flow
   * @param {(ctx: QueueContext, call: (fn: (client: any) => Promise<any>) => Promise<any>) => Promise<any>} work
   * @returns {Promise<any>}
   */
  async function phoneStep(res, id, flow, work) {
    const signal = AbortSignal.any([requestSignal(res), flow.controller.signal]);
    return queue.run({ key: "phone:" + id, target: "phone:" + id, signal }, async (ctx) => {
      const abort = () => { void disposeFlow(flow); };
      ctx.signal.addEventListener("abort", abort, { once: true });
      try {
        ctx.signal.throwIfAborted();
        const client = flow.client ??= makeClient();
        return await work(ctx, (fn) => ctx.call((options) => fn(client.withParams(options))));
      } finally {
        ctx.signal.removeEventListener("abort", abort);
        if (ctx.signal.aborted || flow.controller.signal.aborted) await disposeFlow(flow);
      }
    });
  }

  /**
   * @param {string} id
   * @param {PhoneFlow} flow
   * @param {QueueContext} ctx
   * @returns {Promise<{ profiles: AccountProfile[] }>}
   */
  async function finishPhone(id, flow, ctx) {
    const { profile, version } = await saveEnteredProfile(flow.client, ctx, flow.write);
    await closeFlow(id, false);
    if (backups.sessionVersion(profile.id) !== version) throw staleSession();
    return { profiles: [profile] };
  }

  api.post("/phone/start", async (req, res) => {
    const phone = req.body?.phone;
    if (typeof phone !== "string" || !/^\+[1-9]\d{6,14}$/.test(phone)) {
      throw new RequestError(400, "PHONE_FORMAT");
    }
    if (flows.size >= 6 || [...flows.values()].some((flow) => flow.phone === phone)) {
      throw new RequestError(429, "PHONE_FLOW_EXISTS");
    }
    const id = randomUUID();
    /** @type {PhoneFlow} */
    const flow = {
      phone, write: backups.beginAccountWrite(), controller: new AbortController(), stage: "code", attempts: 0, busy: true,
    };
    flows.set(id, flow);
    let keep = false;
    try {
      const result = await phoneStep(res, id, flow, async (ctx, call) => {
        const code = await call((client) => client.sendCode({ phone }));
        if (!("phoneCodeHash" in code)) return finishPhone(id, flow, ctx);
        if (code.type === "email_required" || code.type === "firebase") {
          throw new RequestError(422, "LOGIN_SETUP_IN_APP");
        }
        flow.hash = code.phoneCodeHash;
        flow.delivery = code.type;
        const timer = setTimeout(() => { void closeFlow(id); }, lifetime);
        timer.unref();
        flow.timer = timer;
        keep = true;
        return { id, stage: flow.stage, delivery: code.type };
      });
      res.json(result);
    } finally {
      flow.busy = false;
      if (!keep) await closeFlow(id);
    }
  });
  api.post("/phone/verify", async (req, res) => {
    const { id, value } = req.body || {};
    const flow = flows.get(id);
    if (!flow) throw new RequestError(410, "CODE_EXPIRED");
    if (flow.busy) throw new RequestError(409, "PHONE_VERIFY_BUSY");
    if (typeof value !== "string" || !value.trim() || value.length > (flow.stage === "password" ? 256 : 80)) {
      throw new RequestError(400, flow.stage === "password" ? "PASSWORD_INPUT_REQUIRED" : "CODE_INPUT_REQUIRED");
    }
    flow.busy = true;
    const outcome = await phoneStep(res, id, flow, async (ctx, call) => {
      flow.attempts++;
      if (flow.stage === "password") {
        await call((client) => client.checkPassword(value));
      } else if (flow.delivery === "email") {
        const auth = await call((client) => client.call({
          _: "auth.signIn",
          phoneNumber: flow.phone,
          phoneCodeHash: flow.hash,
          emailVerification: { _: "emailVerificationCode", code: value.trim() },
        }));
        await /** @type {any} */ (flow.client).notifyLoggedIn(auth);
      } else {
        await call((client) => client.signIn({ phone: flow.phone, phoneCodeHash: flow.hash, phoneCode: value.trim() }));
      }
      try {
        return await finishPhone(id, flow, ctx);
      } catch (error) {
        await closeFlow(id, false);
        throw error;
      }
    }).catch(async (error) => {
      if (/SESSION_PASSWORD_NEEDED/.test(error?.text || error?.message || "") && flow.stage === "code") {
        flow.stage = "password";
        flow.attempts = 0;
        return { id, stage: flow.stage };
      }
      const failure = readableError(error);
      if (failure.status === 410 || failure.scope === "global" || flow.attempts >= 5 || flow.closed) {
        await closeFlow(id);
        if (flow.attempts >= 5 && failure.status === 400) {
          throw new RequestError(410, "TOO_MANY_ATTEMPTS");
        }
      }
      throw failure;
    }).finally(() => { flow.busy = false; });
    res.json(outcome);
  });
  api.post("/phone/cancel", async (req, res) => {
    await closeFlow(req.body?.id);
    res.sendStatus(204);
  });

  api.use(/** @type {import("express").ErrorRequestHandler} */ ((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    let failure = telegramError(error, proxyActive());
    if (error instanceof multer.MulterError) {
      failure = new RequestError(400, "IMPORT_FILES_INVALID");
    } else if (error.type?.startsWith("entity.")) {
      failure = new RequestError(400, "REQUEST_INVALID");
    }
    if (res.destroyed) return;
    const code = failure.code ?? "UNKNOWN_ERROR";
    res.status(failure.status).json({
      error: code,
      code,
      params: failure.params ?? {},
      ...(failure.retryAt !== undefined && {
        retryAt: failure.retryAt ?? null, scope: failure.scope ?? null, resumeAfter: failure.resumeAfter,
      }),
    });
  }));
  api.stop = async () => {
    closing = true;
    clearInterval(historyCleanup);
    loginSnapshots.clear();
    await Promise.all([batch.stop(), queue.stop(), ...Array.from(flows.keys(), (id) => closeFlow(id))]);
  };
  return /** @type {import("express").Router & { stop: () => Promise<void> }} */ (api);
}
