import { closeSync, openSync, readFileSync, writeSync } from "node:fs";
import Database from "better-sqlite3";
import { backupContainer } from "./backup-container.js";
import { normalizeBackupAccounts } from "./backup-options.js";
import { migrateAccounts, schemaVersion } from "./migrations.js";

const proxySetting = (name) => /proxy/i.test(name);

function normalizeOptions(options = {}) {
  return {
    sessions: options.includeSessions ?? options.sessions ?? false,
    credentials: options.includeCredentials ?? options.credentials ?? false,
    proxy: options.includeProxy ?? options.proxy ?? false,
  };
}

function accountScope(selected, column) {
  if (!selected) return { where: "", params: [] };
  return {
    where: `WHERE ${column} IN (${selected.map(() => "?").join(", ")})`,
    params: selected,
  };
}

function assertSourceSchema(db) {
  const version = db.pragma("user_version", { simple: true });
  if (version !== schemaVersion) {
    throw new Error("Текущая база Plane имеет неожиданную версию схемы.");
  }
  return version;
}

function copyRows(source, target, table, columns, where = "", params = []) {
  const select = source.prepare(`SELECT ${columns.join(", ")} FROM ${table}${where ? " " + where : ""}`);
  const insert = target.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`);
  const rows = select.raw().all(...params);
  for (const row of rows) insert.run(...row);
  return rows.length;
}

export function hasPlainSnapshotHeader(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= 100 &&
    buffer.subarray(0, 16).equals(Buffer.from("SQLite format 3\0", "binary"));
}

export function exportPlainSnapshot(db, rawOptions = {}) {
  const options = normalizeOptions(rawOptions);
  const selected = rawOptions.accounts !== undefined ? normalizeBackupAccounts(rawOptions.accounts) : null;
  const accountScopeWhere = accountScope(selected, "account_id");
  const idScope = accountScope(selected, "id");
  const version = assertSourceSchema(db);
  const plain = new Database(":memory:");
  try {
    plain.pragma("foreign_keys = ON");
    plain.pragma("trusted_schema = OFF");
    migrateAccounts(plain);
    const counts = {};
    plain.transaction(() => {
      copyRows(db, plain, "accounts", ["id", "profile", "updated"], idScope.where, idScope.params);
      copyRows(db, plain, "account_local", ["account_id", "added_at", "favorite", "notes", "premium_ends_on", "premium_source"],
        accountScopeWhere.where, accountScopeWhere.params);
      counts.sessions = options.sessions
        ? copyRows(db, plain, "account_sessions", ["account_id", "session", "version"],
          accountScopeWhere.where, accountScopeWhere.params)
        : 0;
      counts.tags = selected
        ? copyRows(db, plain, "tags", ["name"],
          `WHERE name IN (SELECT tag FROM account_tags WHERE account_id IN (${selected.map(() => "?").join(", ")}))`,
          selected)
        : copyRows(db, plain, "tags", ["name"]);
      copyRows(db, plain, "account_tags", ["account_id", "tag"], accountScopeWhere.where, accountScopeWhere.params);
      copyRows(db, plain, "account_state", ["account_id", "health", "freshness"],
        accountScopeWhere.where, accountScopeWhere.params);
      const settings = db.prepare("SELECT name, value FROM app_settings").all();
      const insertSetting = plain.prepare("INSERT INTO app_settings (name, value) VALUES (?, ?)");
      for (const { name, value } of settings) {
        if (!options.proxy && proxySetting(name)) continue;
        insertSetting.run(name, value);
      }
      if (options.credentials) {
        const credentials = db.prepare("SELECT id, apiId, apiHash FROM telegram_credentials").get();
        if (credentials) {
          plain.prepare("INSERT INTO telegram_credentials (id, apiId, apiHash) VALUES (?, ?, ?)")
            .run(credentials.id, credentials.apiId, credentials.apiHash);
        }
      }
      copyRows(db, plain, "account_login_history_settings", ["account_id"],
        accountScopeWhere.where, accountScopeWhere.params);
      copyRows(db, plain, "account_login_history", ["account_id", "type", "received_at"],
        accountScopeWhere.where, accountScopeWhere.params);
      copyRows(db, plain, "network_pauses", ["scope", "code", "retry_at", "resume_after"]);
      if (selected) {
        copyRows(db, plain, "folders", ["id", "name", "created_at"],
          `WHERE id IN (SELECT folder_id FROM account_folders WHERE account_id IN (${selected.map(() => "?").join(", ")}))`,
          selected);
        copyRows(db, plain, "account_folders", ["account_id", "folder_id"],
          accountScopeWhere.where, accountScopeWhere.params);
      } else {
        copyRows(db, plain, "folders", ["id", "name", "created_at"]);
        copyRows(db, plain, "account_folders", ["account_id", "folder_id"]);
      }
    })();
    counts.accounts = plain.prepare("SELECT count(*) FROM accounts").pluck().get();
    if (plain.pragma("integrity_check", { simple: true }) !== "ok" || plain.pragma("foreign_key_check").length) {
      throw new Error("Не удалось подготовить согласованный снимок базы Plane.");
    }
    const snapshot = plain.serialize();
    if (snapshot.length > backupContainer.maxSnapshotBytes) {
      throw new Error("Резервная копия Plane слишком большая.");
    }
    return { snapshot, schemaVersion: version, counts, options };
  } finally {
    plain.close();
  }
}

function checkTables(db) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").pluck().all());
  for (const required of ["accounts", "account_local", "account_sessions", "tags", "account_tags", "account_state",
    "telegram_credentials", "app_settings", "network_pauses", "account_login_history_settings", "account_login_history",
    "session_connections", "folders", "account_folders"]) {
    if (!tables.has(required)) {
      throw new Error("В резервной копии отсутствуют обязательные таблицы Plane.");
    }
  }
}

export function replaceNetworkPauses(db, pauses) {
  if (!Array.isArray(pauses)) return false;
  const insert = db.prepare(`INSERT INTO network_pauses (scope, code, retry_at, resume_after)
    VALUES (@scope, @code, @retry_at, @resume_after)`);
  db.transaction(() => {
    db.exec("DELETE FROM network_pauses");
    for (const row of pauses) insert.run(row);
  }).immediate();
  return true;
}

export function validateRestoredSnapshot(db, manifest) {
  checkTables(db);
  if (db.pragma("integrity_check", { simple: true }) !== "ok") {
    throw new Error("Проверка целостности восстановленной базы Plane не пройдена.");
  }
  if (db.pragma("foreign_key_check").length) {
    throw new Error("В восстановленной базе Plane нарушены связи между записями.");
  }
  const accounts = db.prepare("SELECT id, profile FROM accounts").all();
  if (accounts.length !== manifest.counts.accounts) {
    throw new Error("Число аккаунтов в резервной копии не совпадает с описанием.");
  }
  const seen = new Set();
  for (const { id, profile } of accounts) {
    if (typeof id !== "string" || !id || id.length > 64 || seen.has(id)) {
      throw new Error("В резервной копии найдены неоднозначные или повторяющиеся идентификаторы аккаунтов.");
    }
    seen.add(id);
    let parsed;
    try {
      parsed = JSON.parse(profile);
    } catch {
      throw new Error("Профиль аккаунта в резервной копии повреждён.");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
        (parsed.id !== undefined && parsed.id !== id)) {
      throw new Error("Профиль аккаунта в резервной копии не соответствует его идентификатору.");
    }
  }
  const localIds = db.prepare("SELECT account_id FROM account_local").pluck().all();
  if (new Set(localIds).size !== localIds.length || localIds.some((id) => !seen.has(id))) {
    throw new Error("Локальные метки в резервной копии конфликтуют со списком аккаунтов.");
  }
  const tags = db.prepare("SELECT name FROM tags").pluck().all();
  if (tags.length !== manifest.counts.tags || tags.some((tag) => typeof tag !== "string" || !tag.trim())) {
    throw new Error("Список меток в резервной копии повреждён.");
  }
  const sessions = db.prepare("SELECT account_id, session, version FROM account_sessions").all();
  if (!manifest.options.sessions && sessions.length) {
    throw new Error("В резервной копии есть сессии, хотя они не были выбраны при создании.");
  }
  if (manifest.options.sessions && sessions.length !== manifest.counts.sessions) {
    throw new Error("Число сессий в резервной копии не совпадает с описанием.");
  }
  for (const { account_id: id, session, version } of sessions) {
    if (!seen.has(id) || typeof session !== "string" || !session || typeof version !== "string" || !version) {
      throw new Error("Сессии в резервной копии повреждены.");
    }
  }
  const credentials = db.prepare("SELECT apiId, apiHash FROM telegram_credentials").all();
  if (!manifest.options.credentials && credentials.length) {
    throw new Error("В резервной копии есть ключи API, хотя они не были выбраны при создании.");
  }
  for (const { apiId, apiHash } of credentials) {
    if (!Number.isInteger(apiId) || apiId <= 0 || apiId > 0x7fffffff || typeof apiHash !== "string" || !/^[a-f\d]{32}$/i.test(apiHash)) {
      throw new Error("Ключи API в резервной копии повреждены.");
    }
  }
  const settings = db.prepare("SELECT name, value FROM app_settings").all();
  if (settings.some(({ name, value }) => typeof name !== "string" || !name || typeof value !== "string")) {
    throw new Error("Настройки в резервной копии повреждены.");
  }
  if (!manifest.options.proxy && settings.some(({ name }) => proxySetting(name))) {
    throw new Error("В резервной копии есть настройки прокси, хотя они не были выбраны при создании.");
  }
  const history = db.prepare("SELECT account_id, type, received_at FROM account_login_history").all();
  if (history.some(({ account_id: id, type, received_at: at }) =>
    !seen.has(id) || typeof type !== "string" || !type || !Number.isSafeInteger(at))) {
    throw new Error("История входов в резервной копии повреждена.");
  }
  for (const { scope, code, retry_at: retryAt, resume_after: resumeAfter } of db.prepare(
    "SELECT scope, code, retry_at, resume_after FROM network_pauses").all()) {
    if (typeof scope !== "string" || !scope || typeof code !== "string" || !code ||
        (retryAt !== null && !Number.isSafeInteger(retryAt)) || (resumeAfter !== null && !Number.isSafeInteger(resumeAfter))) {
      throw new Error("Паузы Telegram в резервной копии повреждены.");
    }
  }
  const folders = db.prepare("SELECT id, name, created_at FROM folders").all();
  const folderIds = new Set();
  for (const { id, name, created_at: createdAt } of folders) {
    const cleanName = typeof name === "string" ? name.trim().normalize("NFC") : "";
    if (typeof id !== "string" || !id || id.length > 64 || folderIds.has(id) ||
        cleanName !== name || /[\u0000-\u001f\u007f]/.test(cleanName) ||
        Array.from(cleanName).length > 60 || !Number.isSafeInteger(createdAt)) {
      throw new Error("Папки в резервной копии повреждены.");
    }
    folderIds.add(id);
  }
  const memberships = db.prepare("SELECT account_id, folder_id FROM account_folders").all();
  const memberIds = new Set();
  for (const { account_id: id, folder_id: folderId } of memberships) {
    if (!seen.has(id) || memberIds.has(id) || !folderIds.has(folderId)) {
      throw new Error("Привязка аккаунтов к папкам в резервной копии повреждена.");
    }
    memberIds.add(id);
  }
}

export function validateSnapshotVersion(snapshotDb, manifest) {
  const version = snapshotDb.pragma("user_version", { simple: true });
  if (version < 0 || !Number.isInteger(version)) {
    throw new Error("Версия схемы резервной копии повреждена.");
  }
  if (version !== manifest.schemaVersion) {
    throw new Error("Версия схемы резервной копии не совпадает с описанием.");
  }
  if (version > schemaVersion) {
    throw new Error(`Резервная копия создана более новой версией Plane (схема ${version}). Обновите Plane перед восстановлением.`);
  }
  return version;
}

export function writeSnapshotFile(path, snapshot) {
  const fd = openSync(path, "wx", 0o600);
  try {
    let offset = 0;
    while (offset < snapshot.length) {
      offset += writeSync(fd, snapshot, offset, snapshot.length - offset);
    }
  } finally {
    closeSync(fd);
  }
}

export function readSnapshotFile(path) {
  const bytes = readFileSync(path);
  if (bytes.length > backupContainer.maxSnapshotBytes) {
    throw new Error("Снимок резервной копии слишком большой.");
  }
  if (!hasPlainSnapshotHeader(bytes)) {
    throw new Error("Снимок резервной копии не является базой SQLite.");
  }
  return bytes;
}

export { proxySetting };
