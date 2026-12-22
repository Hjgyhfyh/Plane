import { randomUUID } from "node:crypto";
import { normalizeBackupAccounts } from "../backup-options.js";
import { desktopErrorFor, desktopTextFor, formatDesktopMessage } from "../desktop-text.js";

const syncedNames = [
  "onedrive", "dropbox", "google drive", "googledrive", "icloud drive", "iclouddrive",
  "yandex.disk", "yandexdisk", "nextcloud", "owncloud", "syncthing", "pcloud", "megasync", "mega sync",
];

export function timestamp(date = new Date()) {
  const part = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${part(date.getMonth() + 1)}${part(date.getDate())}-` +
    `${part(date.getHours())}${part(date.getMinutes())}${part(date.getSeconds())}`;
}

export function sessionExportName(format, date = new Date(), locale = "ru") {
  if (!["session", "tdata"].includes(format)) {
    throw Object.assign(new Error(desktopErrorFor("EXPORT_FORMAT_UNKNOWN", locale)), { code: "EXPORT_FORMAT_UNKNOWN" });
  }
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

export function passwordProblem(password, { forCreation = false, locale = "ru" } = {}) {
  if (typeof password !== "string" || !password.length || Buffer.byteLength(password, "utf8") > 256) {
    return desktopErrorFor("BACKUP_PASSWORD_REQUIRED", locale);
  }
  if (forCreation && [...password].length < 8) {
    return desktopErrorFor("BACKUP_PASSWORD_SHORT", locale, { min: 8 });
  }
  return null;
}

export function exportOptionsProblem(options, password, { locale = "ru" } = {}) {
  const passwordError = passwordProblem(password, { forCreation: true, locale });
  if (passwordError) return passwordError;
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    return desktopErrorFor("BACKUP_OPTIONS_INVALID", locale);
  }
  for (const name of ["sessions", "credentials", "proxy"]) {
    if (typeof options[name] !== "boolean") return desktopErrorFor("BACKUP_OPTIONS_INVALID", locale);
  }
  if (options.accounts !== undefined) {
    try {
      normalizeBackupAccounts(options.accounts);
    } catch (error) {
      const code = error && typeof error === "object" && typeof error.code === "string"
        ? error.code : "BACKUP_ACCOUNTS_INVALID";
      const params = error && typeof error === "object" && error.params && typeof error.params === "object"
        ? error.params : {};
      const localized = desktopErrorFor(code, locale, params);
      return localized || error.message;
    }
  }
  return null;
}

export function backupIncludesText(options, locale = "ru") {
  const backup = desktopTextFor(locale).backup;
  const parts = [backup.includesProfiles];
  if (options.credentials) parts.push(backup.includesCredentials);
  if (options.proxy) parts.push(backup.includesProxy);
  if (options.sessions) parts.push(backup.includesSessions);
  return parts.join(", ");
}

export function backupConfirmation(options, locale = "ru") {
  const backup = desktopTextFor(locale).backup;
  const grouped = Array.isArray(options.accounts);
  const count = grouped ? options.accounts.length : null;
  const includes = backupIncludesText(options, locale);
  return {
    title: backup.title,
    message: grouped
      ? formatDesktopMessage(backup.groupedMessage, { count })
      : backup.singleMessage,
    detail: grouped
      ? formatDesktopMessage(backup.detailGrouped, { includes, count })
      : formatDesktopMessage(backup.detailSingle, { includes }),
  };
}

export function sessionsConfirmation(options, locale = "ru") {
  const backup = desktopTextFor(locale).backup;
  const grouped = Array.isArray(options.accounts);
  const count = grouped ? options.accounts.length : null;
  return {
    title: backup.sessionsTitle,
    message: grouped
      ? formatDesktopMessage(backup.sessionsGroupedMessage, { count })
      : backup.sessionsMessage,
    detail: grouped
      ? formatDesktopMessage(backup.sessionsGroupedDetail, { count })
      : backup.sessionsDetail,
  };
}

/** @returns {import("electron").MessageBoxOptions} */
export function syncedPathDialog(locale = "ru") {
  const text = desktopTextFor(locale).syncedPath;
  return {
    type: "warning",
    title: text.title,
    message: text.message,
    detail: text.detail,
    buttons: [...text.buttons],
    cancelId: 0,
    defaultId: 0,
  };
}

/** @returns {import("electron").MessageBoxOptions} */
export function sessionExportConfirmation(format, locale = "ru") {
  const text = desktopTextFor(locale).sessionExport;
  return {
    type: "warning",
    title: text.title,
    message: format === "tdata" ? text.questionTdata : text.questionSession,
    detail: text.detail,
    buttons: [text.cancel, text.confirm],
    cancelId: 0,
    defaultId: 0,
  };
}

/** @returns {import("electron").SaveDialogOptions} */
export function sessionExportSaveDialog(format, locale = "ru") {
  const text = desktopTextFor(locale).sessionExport;
  return {
    title: text.title,
    filters: [{
      name: format === "tdata" ? text.filterTdata : text.filterSession,
      extensions: [format === "tdata" ? "zip" : "session"],
    }],
  };
}

/** @returns {import("electron").SaveDialogOptions} */
export function backupExportSaveDialog(locale = "ru") {
  const backup = desktopTextFor(locale).backup;
  return {
    title: backup.title,
    filters: [{ name: backup.filter, extensions: ["planebackup"] }],
  };
}

/** @returns {import("electron").OpenDialogOptions} */
export function restoreOpenDialog(locale = "ru") {
  const text = desktopTextFor(locale).restore;
  return {
    title: text.title,
    properties: ["openFile"],
    filters: [{ name: text.filter, extensions: ["planebackup"] }],
  };
}

/** @returns {import("electron").MessageBoxOptions} */
export function restoreConfirmation(locale = "ru") {
  const text = desktopTextFor(locale).restore;
  return {
    type: "warning",
    title: text.title,
    message: text.message,
    detail: text.detail,
    buttons: [text.cancel, text.confirm],
    cancelId: 0,
    defaultId: 0,
  };
}

/** @returns {import("electron").MessageBoxOptions} */
export function restoreFailureDialog(errorMessage, { restored = false, recoveryFailed = false, locale = "ru" } = {}) {
  const text = desktopTextFor(locale).restore;
  return {
    type: "error",
    title: text.title,
    message: errorMessage,
    detail: restored ? text.detailApplied : recoveryFailed ? text.detailFallbackFailed : text.detailUnchanged,
  };
}

/** @returns {import("electron").SaveDialogOptions} */
export function diagnosticsSaveDialog(locale = "ru") {
  const text = desktopTextFor(locale).diagnostics;
  return {
    title: text.saveTitle,
    filters: [{ name: text.filter, extensions: ["zip"] }],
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
