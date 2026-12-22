import { randomUUID } from "node:crypto";
import { isCalendarDate } from "./premium.js";

/** @typedef {import("./types/contracts.js").SqliteDatabase} SqliteDatabase */

/** @type {Record<string, string[]>} */
const legacyTables = {
  accounts: ["id", "profile", "session", "updated"],
  telegram_credentials: ["id", "apiId", "apiHash"],
  session_connections: ["key", "owner", "expires"],
};

/** @param {SqliteDatabase} db */
function createLegacyTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, profile TEXT NOT NULL, session TEXT NOT NULL, updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS telegram_credentials (
      id INTEGER PRIMARY KEY CHECK (id = 1), apiId INTEGER NOT NULL, apiHash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS session_connections (
      key TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL
    );
  `);
}

/** @param {SqliteDatabase} db */
function splitAccountData(db) {
  const tables = db.pragma("table_list").filter(({ schema, name }) => schema === "main" && !name.startsWith("sqlite_"));
  if (tables.length && (!tables.some(({ name, type }) => name === "accounts" && type === "table") ||
      tables.some(({ name }) => !Object.hasOwn(legacyTables, name)))) {
    throw new Error("Неизвестная схема базы Plane версии 0.");
  }
  for (const [table, required] of Object.entries(legacyTables)) {
    const meta = tables.find(({ name }) => name === table);
    if (!meta) continue;
    const columns = db.pragma(`table_info(${table})`).map(({ name }) => name.toLowerCase());
    if (meta.type !== "table" || required.some((name) => !columns.includes(name.toLowerCase()))) {
      throw new Error("Неизвестная схема базы Plane версии 0.");
    }
  }
  createLegacyTables(db);
  db.exec(`
    CREATE TABLE account_sessions (
      account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      session TEXT NOT NULL, version TEXT NOT NULL
    );
    CREATE TABLE account_local (
      account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      added_at INTEGER NOT NULL,
      favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0, 1)),
      notes TEXT NOT NULL DEFAULT '',
      premium_ends_on TEXT,
      premium_source TEXT CHECK (premium_source = 'manual' OR premium_source IS NULL)
    );
    CREATE INDEX account_local_order ON account_local(added_at DESC);
    CREATE TABLE tags (name TEXT NOT NULL PRIMARY KEY);
    CREATE TABLE account_tags (
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      tag TEXT NOT NULL REFERENCES tags(name) ON DELETE CASCADE,
      PRIMARY KEY (account_id, tag)
    );
    CREATE INDEX account_tags_lookup ON account_tags(tag, account_id);
    CREATE TABLE account_state (
      account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      health TEXT, freshness TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE network_pauses (
      scope TEXT NOT NULL PRIMARY KEY, code TEXT NOT NULL, retry_at INTEGER
    );
  `);
  const insertLocal = db.prepare(`INSERT INTO account_local
    (account_id, added_at, favorite, notes, premium_ends_on, premium_source) VALUES (?, ?, ?, ?, ?, ?)`);
  const insertSession = db.prepare("INSERT INTO account_sessions (account_id, session, version) VALUES (?, ?, ?)");
  const insertState = db.prepare("INSERT INTO account_state (account_id, health) VALUES (?, ?)");
  const insertTag = db.prepare("INSERT INTO tags (name) VALUES (?) ON CONFLICT(name) DO NOTHING");
  const linkTag = db.prepare("INSERT INTO account_tags (account_id, tag) VALUES (?, ?) ON CONFLICT DO NOTHING");
  const writeProfile = db.prepare("UPDATE accounts SET profile = ? WHERE id = ?");
  for (const row of db.prepare("SELECT * FROM accounts").all()) {
    const {
      premiumEndsOn, premiumEndsOnSource: _source, favorite, notes, note, tags, addedAt, sessionHealth,
      ...profile
    } = JSON.parse(row.profile);
    const date = isCalendarDate(premiumEndsOn) ? premiumEndsOn : null;
    const added = Number.isSafeInteger(row.added_at) ? row.added_at : Number.isSafeInteger(addedAt) ? addedAt : row.updated;
    const memo = [row.notes, row.note, notes, note].find((item) => typeof item === "string") ?? "";
    insertLocal.run(row.id, added, Number(Boolean(favorite ?? row.favorite)), memo, date, date ? "manual" : null);
    insertSession.run(row.id, row.session, randomUUID());
    insertState.run(row.id, sessionHealth ? JSON.stringify(sessionHealth) : null);
    for (const tag of Array.isArray(tags) ? tags : []) {
      if (typeof tag !== "string" || !tag.trim()) continue;
      insertTag.run(tag);
      linkTag.run(row.id, tag);
    }
    writeProfile.run(JSON.stringify(profile), row.id);
  }
  db.exec("ALTER TABLE accounts DROP COLUMN session");
}

/** @type {((db: SqliteDatabase) => void)[]} */
const migrations = [splitAccountData, (db) => {
  db.exec("CREATE TABLE app_settings (name TEXT NOT NULL PRIMARY KEY, value TEXT NOT NULL)");
}, (db) => {
  db.exec(`
    ALTER TABLE network_pauses ADD COLUMN resume_after INTEGER;
    UPDATE network_pauses SET resume_after = 0
      WHERE scope = 'global' AND code = 'FLOOD_WAIT_UNKNOWN' AND retry_at IS NULL;
  `);
}, (db) => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_login_history_settings (
      account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS account_login_history (
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      received_at INTEGER NOT NULL,
      PRIMARY KEY (account_id, type, received_at)
    );
  `);
  const legacyEnabled = db.prepare("SELECT 1 FROM app_settings WHERE name = 'login-event-history'").pluck().get();
  if (legacyEnabled !== undefined) {
    db.exec("INSERT INTO account_login_history_settings (account_id) SELECT id FROM accounts");
  }
  db.exec("DELETE FROM app_settings WHERE name = 'login-event-history'");
}, (db) => {
  const invalid = db.prepare("SELECT account_id, premium_ends_on FROM account_local WHERE premium_ends_on IS NOT NULL")
    .all().filter(({ premium_ends_on: date }) => !isCalendarDate(date));
  const clear = db.prepare("UPDATE account_local SET premium_ends_on = NULL, premium_source = NULL WHERE account_id = ?");
  for (const { account_id: id } of invalid) clear.run(id);
}, (db) => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS folders (
      id TEXT NOT NULL PRIMARY KEY,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS account_folders (
      account_id TEXT NOT NULL PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS account_folders_folder ON account_folders(folder_id, account_id);
  `);
}];
export const schemaVersion = migrations.length;

/** @param {SqliteDatabase} db */
export function migrateAccounts(db) {
  let version = db.pragma("user_version", { simple: true });
  if (version < 0 || version > schemaVersion) {
    throw new Error(`Версия базы Plane ${version} несовместима с приложением.`);
  }
  while (version < schemaVersion) {
    const nextVersion = db.transaction(() => {
      const currentVersion = db.pragma("user_version", { simple: true });
      if (currentVersion < 0 || currentVersion > schemaVersion) {
        throw new Error(`Версия базы Plane ${currentVersion} несовместима с приложением.`);
      }
      if (currentVersion !== version) return currentVersion;
      migrations[version](db);
      db.pragma(`user_version = ${version + 1}`);
      return version + 1;
    }).immediate();
    version = nextVersion;
  }
}
