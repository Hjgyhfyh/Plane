import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import {
  backupContainer, buildBackupManifest, validateBackupPassword, writeAtomicVerified, writeEncryptedBackupFile,
} from "./backup-container.js";
import { normalizeBackupAccounts, normalizeBackupOptions } from "./backup-options.js";
import { desktopBackup, telethonBackup } from "./backups.js";
import { RequestError } from "./request-error.js";

const permitIdPattern = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const maxSessionExportBytes = 8 * 1024 * 1024;

/**
 * @param {{ttlMs?: number, now?: () => number}} [options]
 */
export function createPermitGuard({ ttlMs = 120_000, now = () => Date.now() } = {}) {
  const used = new Map();
  function prune(current) {
    if (used.size < 256) return;
    for (const [id, expiresAt] of used) {
      if (expiresAt <= current) used.delete(id);
    }
  }
  return {
    /**
     * @param {{action: string, path: string, accountId?: string, format?: string, accounts?: string[], expiresAt?: number}} permit
     */
    issue({ action, path, accountId, format, accounts, expiresAt }) {
      if (!["export-session", "export-tdata", "export-backup"].includes(action)) {
        throw Object.assign(new Error("Неизвестное действие экспорта."), { code: "EXPORT_ACTION_UNKNOWN" });
      }
      return {
        id: randomUUID(), action, path, accountId, format,
        ...(accounts !== undefined ? { accounts: normalizeBackupAccounts(accounts) } : {}),
        expiresAt: Math.min(expiresAt ?? now() + ttlMs, now() + ttlMs),
      };
    },
    consume(permit, expectedAction, current = now()) {
      if (!permit || typeof permit !== "object" || Array.isArray(permit) ||
          typeof permit.id !== "string" || !permitIdPattern.test(permit.id)) {
        throw new RequestError(403, "EXPORT_PERMIT_MISSING", {}, "Нет одноразового разрешения на запись файла.");
      }
      if (used.has(permit.id)) {
        throw new RequestError(403, "EXPORT_PERMIT_USED", {}, "Разрешение на запись уже использовано.");
      }
      if (permit.action !== expectedAction) {
        throw new RequestError(403, "EXPORT_PERMIT_ACTION", {}, "Разрешение выдано для другой операции.");
      }
      if (!Number.isFinite(permit.expiresAt) || permit.expiresAt < current) {
        throw new RequestError(403, "EXPORT_PERMIT_EXPIRED", {}, "Срок действия разрешения на запись истёк.");
      }
      if (typeof permit.path !== "string" || !permit.path || permit.path.length > 4096 ||
          permit.path.includes("\0") || !isAbsolute(permit.path)) {
        throw new RequestError(403, "EXPORT_PATH_INVALID", {}, "Недопустимый путь для сохранения файла.");
      }
      used.set(permit.id, permit.expiresAt);
      prune(current);
      return permit;
    },
    get size() { return used.size; },
  };
}

/**
 * @param {{backups?: any, permit?: any, accountId?: string, format?: string, writer?: any, builder?: any}} [options]
 */
export async function executeExportSession({
  backups, permit, accountId, format, writer = writeAtomicVerified, builder = {},
} = {}) {
  const expectedAction = format === "tdata" ? "export-tdata" : "export-session";
  if (!["session", "tdata"].includes(format) || !/^\d{1,20}$/.test(accountId || "")) {
    throw new RequestError(400, "EXPORT_ACCOUNT_INVALID", {}, "Проверьте аккаунт и формат экспорта.");
  }
  if (permit.action !== expectedAction) throw new RequestError(403, "EXPORT_PERMIT_ACTION", {}, "Разрешение выдано для другой операции.");
  const entry = backups.sessionEntry(accountId);
  if (!entry) throw new RequestError(404, "LOCAL_SESSION_NOT_FOUND", {}, "Локальная сессия не найдена.");
  let bytes;
  try {
    bytes = format === "tdata"
      ? await (builder.desktopBackup ?? desktopBackup)(entry.session)
      : (builder.telethonBackup ?? telethonBackup)(entry.session);
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(400, "EXPORT_SESSION_PREPARE_FAILED", {},
      "Не удалось подготовить файл сессии. Проверьте сохранность сессии в Plane.");
  }
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > maxSessionExportBytes) {
    throw new RequestError(400, "EXPORT_SESSION_SIZE_INVALID", {}, "Не удалось подготовить файл сессии допустимого размера.");
  }
  if (backups.sessionVersion(accountId) !== entry.version) {
    throw new RequestError(409, "EXPORT_SESSION_CHANGED", {}, "Сессия аккаунта изменилась. Повторите экспорт.");
  }
  const written = await writer(permit.path, bytes);
  return {
    path: permit.path,
    bytes: written.bytes,
    sha256: written.sha256,
    format,
  };
}

/**
 * @param {{backups?: any, permit?: any, options?: any, password?: string, writer?: any}} [options]
 */
export async function executeExportBackup({
  backups, permit, options = {}, password, writer = writeEncryptedBackupFile,
} = {}) {
  if (permit.action !== "export-backup") throw new RequestError(403, "EXPORT_PERMIT_ACTION", {}, "Разрешение выдано для другой операции.");
  validateBackupPassword(password, { forCreation: true });
  let normalized;
  try {
    normalized = normalizeBackupOptions(options);
  } catch (error) {
    const details = /** @type {{ code?: string, params?: Record<string, unknown>, message?: string }} */ (error);
    throw new RequestError(400, details?.code || "BACKUP_OPTIONS_INVALID", details?.params || {}, details?.message || "Проверьте состав резервной копии.");
  }
  if (permit.accounts !== undefined) {
    let permitted;
    try {
      permitted = normalizeBackupAccounts(permit.accounts);
    } catch {
      throw new RequestError(403, "EXPORT_PERMIT_ACCOUNTS_MISMATCH", {}, "Разрешение выдано для другого состава резервной копии.");
    }
    if (!normalized.accounts || permitted.join(",") !== normalized.accounts.join(",")) {
      throw new RequestError(403, "EXPORT_PERMIT_ACCOUNTS_MISMATCH", {}, "Разрешение выдано для другого состава резервной копии.");
    }
  }
  if (normalized.accounts) {
    const missing = normalized.accounts.filter((id) => !backups.profile(id));
    if (missing.length) {
      throw new RequestError(409, "EXPORT_ACCOUNTS_REMOVED", {},
        "Некоторые выбранные аккаунты уже удалены. Обновите выбор и повторите экспорт.");
    }
  }
  const exported = backups.exportSnapshot(normalized);
  if (!Buffer.isBuffer(exported?.snapshot) || exported.snapshot.length > backupContainer.maxSnapshotBytes) {
    throw new RequestError(400, "EXPORT_SNAPSHOT_FAILED", {}, "Не удалось подготовить снимок базы Plane.");
  }
  const manifest = buildBackupManifest({
    schemaVersion: exported.schemaVersion,
    options: exported.options,
    counts: exported.counts,
    snapshot: exported.snapshot,
  });
  const written = await writer({
    path: permit.path, manifest, snapshot: exported.snapshot, password,
  });
  return {
    path: permit.path,
    bytes: written.bytes,
    sha256: written.sha256,
    accounts: manifest.counts.accounts,
    sessions: manifest.options.sessions ? manifest.counts.sessions : 0,
    includes: { ...manifest.options },
    group: Boolean(normalized.accounts),
  };
}
