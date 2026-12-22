import { randomUUID } from "node:crypto";
import { normalizeBackupAccounts } from "../backup-options.js";

const syncedNames = [
  "onedrive", "dropbox", "google drive", "googledrive", "icloud drive", "iclouddrive",
  "yandex.disk", "yandexdisk", "nextcloud", "owncloud", "syncthing", "pcloud", "megasync", "mega sync",
];

export function timestamp(date = new Date()) {
  const part = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${part(date.getMonth() + 1)}${part(date.getDate())}-` +
    `${part(date.getHours())}${part(date.getMinutes())}${part(date.getSeconds())}`;
}

export function sessionExportName(format, date = new Date()) {
  if (!["session", "tdata"].includes(format)) throw new Error("Неизвестный формат экспорта.");
  return format === "session" ? `plane-session-${timestamp(date)}.session` : `plane-tdata-${timestamp(date)}.zip`;
}

export function backupFileName(date = new Date()) {
  return `plane-backup-${timestamp(date)}.planebackup`;
}

export function ensureExtension(filePath, extension) {
  if (typeof filePath !== "string" || !filePath) return filePath;
  if (filePath.toLowerCase().endsWith(extension.toLowerCase())) return filePath;
  return filePath + extension;
}

export function isSyncedPath(filePath) {
  if (typeof filePath !== "string" || !filePath) return false;
  const segments = filePath.split(/[\\/]+/).filter(Boolean).map((segment) => segment.trim().toLowerCase());
  return segments.some((segment) => syncedNames.some((name) =>
    segment === name || segment.startsWith(name + " ") || segment.startsWith(name + "-") ||
    segment.startsWith(name + ".") || segment === name.replaceAll(" ", "")));
}

export function passwordProblem(password, { forCreation = false } = {}) {
  if (typeof password !== "string" || !password.length || Buffer.byteLength(password, "utf8") > 256) {
    return "Введите пароль резервной копии.";
  }
  if (forCreation && [...password].length < 8) {
    return "Пароль резервной копии должен содержать не менее 8 символов.";
  }
  return null;
}

export function exportOptionsProblem(options, password) {
  const passwordError = passwordProblem(password, { forCreation: true });
  if (passwordError) return passwordError;
  if (!options || typeof options !== "object" || Array.isArray(options)) return "Проверьте состав резервной копии.";
  for (const name of ["sessions", "credentials", "proxy"]) {
    if (typeof options[name] !== "boolean") return "Проверьте состав резервной копии.";
  }
  if (options.accounts !== undefined) {
    try {
      normalizeBackupAccounts(options.accounts);
    } catch (error) {
      return error.message;
    }
  }
  return null;
}

export function backupIncludesText(options) {
  const parts = ["профили и локальные метки Plane"];
  if (options.credentials) parts.push("API ID и API Hash");
  if (options.proxy) parts.push("настройки прокси");
  if (options.sessions) parts.push("действующие сессии Telegram");
  return parts.join(", ");
}

export function backupConfirmation(options) {
  const grouped = Array.isArray(options.accounts);
  const count = grouped ? options.accounts.length : null;
  return {
    title: "Резервная копия Plane",
    message: grouped
      ? `Создать зашифрованную резервную копию выбранных профилей (${count})?`
      : "Создать зашифрованную резервную копию Plane?",
    detail: grouped
      ? `Будут сохранены ${backupIncludesText(options)} только для выбранных профилей (${count}). `
        + "Это копия выбранных профилей, а не всей базы Plane. Копия шифруется паролем: без пароля восстановить её невозможно."
      : `Будут сохранены ${backupIncludesText(options)}. Копия шифруется паролем: без пароля восстановить её невозможно.`,
  };
}

export function sessionsConfirmation(options) {
  const grouped = Array.isArray(options.accounts);
  const count = grouped ? options.accounts.length : null;
  return {
    title: "Сессии в резервной копии",
    message: grouped
      ? `Включить действующие сессии выбранных аккаунтов (${count}) в резервную копию?`
      : "Включить действующие сессии Telegram в резервную копию?",
    detail: grouped
      ? `Любой, у кого будет файл копии и пароль, сможет войти в выбранные аккаунты (${count}). `
        + "Включайте сессии только при необходимости и храните копию отдельно."
      : "Любой, у кого будет файл копии и пароль, сможет войти в выбранные аккаунты. "
        + "Включайте сессии только при необходимости и храните копию отдельно.",
  };
}

/**
 * @param {{action: string, path: string, accountId?: string, format?: string, accounts?: string[], now?: number, ttlMs?: number}} options
 */
export function createExportPermit({
  action, path, accountId, format, accounts, now = Date.now(), ttlMs = 120_000,
}) {
  return {
    id: randomUUID(),
    action,
    path,
    ...(accountId !== undefined ? { accountId } : {}),
    ...(format !== undefined ? { format } : {}),
    ...(accounts !== undefined ? { accounts } : {}),
    expiresAt: now + ttlMs,
  };
}
