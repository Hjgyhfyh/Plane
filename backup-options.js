export const maxGroupExportAccounts = 200;

const accountIdPattern = /^\d{1,20}$/;

/** @param {string} code @param {string} message @param {Record<string, unknown>} [params] */
function backupOptionsError(code, message, params = {}) {
  return Object.assign(new Error(message), { code, params });
}

/** @param {unknown} value */
export function normalizeBackupAccounts(value) {
  if (!Array.isArray(value)) {
    throw backupOptionsError("BACKUP_ACCOUNTS_INVALID", "Проверьте список аккаунтов для резервной копии.");
  }
  const ids = [];
  const seen = new Set();
  for (const id of value) {
    if (typeof id !== "string" || !accountIdPattern.test(id)) {
      throw backupOptionsError("BACKUP_ACCOUNTS_INVALID", "Проверьте список аккаунтов для резервной копии.");
    }
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  if (!ids.length) throw backupOptionsError("BACKUP_ACCOUNTS_REQUIRED", "Выберите аккаунты для резервной копии.");
  if (ids.length > maxGroupExportAccounts) {
    throw backupOptionsError("BACKUP_ACCOUNTS_LIMIT",
      `В одной резервной копии можно сохранить не более ${maxGroupExportAccounts} аккаунтов.`,
      { max: maxGroupExportAccounts });
  }
  return ids.sort();
}

/** @param {any} [options] */
export function normalizeBackupOptions(options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw backupOptionsError("BACKUP_OPTIONS_INVALID", "Проверьте состав резервной копии.");
  }
  /** @type {{sessions: boolean, credentials: boolean, proxy: boolean, accounts?: string[]}} */
  const normalized = {
    sessions: options.sessions === true,
    credentials: options.credentials === true,
    proxy: options.proxy === true,
  };
  for (const name of ["sessions", "credentials", "proxy"]) {
    if (options[name] !== undefined && typeof options[name] !== "boolean") {
      throw backupOptionsError("BACKUP_OPTIONS_INVALID", "Проверьте состав резервной копии.");
    }
  }
  if (options.accounts !== undefined) normalized.accounts = normalizeBackupAccounts(options.accounts);
  return normalized;
}
