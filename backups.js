import { existsSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { PassThrough } from "node:stream";
import Database from "better-sqlite3";
import { convertToTdata } from "@mtcute/convert";
import { readStringSession } from "@mtcute/core/utils.js";
import { ZipArchive } from "archiver";
import { trimLoginHistory } from "./login-events.js";
import { migrateAccounts } from "./migrations.js";
import { exportPlainSnapshot } from "./backup-database.js";
import { validateTags } from "./filters.js";
import { isCalendarDate } from "./premium.js";
import { RequestError } from "./request-error.js";
import { vaultPaths } from "./vault-paths.js";

/**
 * @typedef {import("./types/contracts.js").SqliteDatabase} SqliteDatabase
 * @typedef {import("./types/contracts.js").BackupStore} BackupStore
 * @typedef {import("./types/contracts.js").AccountProfile} AccountProfile
 * @typedef {import("./types/contracts.js").SessionHealth} SessionHealth
 * @typedef {import("./types/contracts.js").Freshness} Freshness
 * @typedef {import("./types/contracts.js").AccountWrite} AccountWrite
 * @typedef {import("./types/contracts.js").WriteLease} WriteLease
 * @typedef {import("./types/contracts.js").LoginEvent} LoginEvent
 * @typedef {import("./types/contracts.js").AppSettings} AppSettings
 * @typedef {import("./types/contracts.js").Pause} Pause
 */

/** @param {string} directory @returns {BackupStore} */
export function openBackups(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const paths = vaultPaths(directory);
  if (existsSync(paths.key) || existsSync(paths.marker) || existsSync(paths.recovery)) {
    throw new Error("Это хранилище защищено. Откройте его в приложении Plane для Windows.");
  }
  return bindBackups(new Database(paths.database));
}

/** @param {SqliteDatabase} db @returns {BackupStore} */
export function bindBackups(db) {
  try {
    db.pragma("foreign_keys = ON");
    db.pragma("secure_delete = ON");
    db.pragma("trusted_schema = OFF");
    migrateAccounts(db);
    return accountStore(db);
  } catch (error) {
    db.close();
    throw error;
  }
}

/** @param {SqliteDatabase} db @returns {BackupStore} */
function accountStore(db) {
  const accountColumns = `a.id, a.profile, l.added_at, l.favorite, l.notes, l.premium_ends_on, l.premium_source,
    f.folder_id, st.health, st.freshness, s.version AS session_version`;
  const accountTables = `FROM accounts a JOIN account_local l ON l.account_id = a.id
    JOIN account_state st ON st.account_id = a.id
    LEFT JOIN account_folders f ON f.account_id = a.id
    LEFT JOIN account_sessions s ON s.account_id = a.id`;
  const getAccount = db.prepare(`SELECT ${accountColumns} ${accountTables} WHERE a.id = ?`);
  const allAccounts = db.prepare(`SELECT ${accountColumns} ${accountTables} ORDER BY l.added_at DESC, a.rowid DESC`);
  const getTags = db.prepare("SELECT tag FROM account_tags WHERE account_id = ? ORDER BY tag").pluck();
  const folderColumns = "id, name, created_at AS createdAt";
  const allFolders = db.prepare(`SELECT ${folderColumns} FROM folders ORDER BY created_at, rowid`);
  const getFolder = db.prepare(`SELECT ${folderColumns} FROM folders WHERE id = ?`);
  const folderNames = db.prepare("SELECT id, name FROM folders");
  const insertFolder = db.prepare("INSERT INTO folders (id, name, created_at) VALUES (?, ?, ?)");
  const renameFolderRow = db.prepare("UPDATE folders SET name = ? WHERE id = ?");
  const removeFolderRow = db.prepare("DELETE FROM folders WHERE id = ?");
  const assignFolder = db.prepare(`INSERT INTO account_folders (account_id, folder_id) VALUES (?, ?)
    ON CONFLICT(account_id) DO UPDATE SET folder_id = excluded.folder_id`);
  const unassignFolder = db.prepare("DELETE FROM account_folders WHERE account_id = ?");
  const updateNotes = db.prepare("UPDATE account_local SET notes = ? WHERE account_id = ?");
  const readSession = db.prepare("SELECT session, version FROM account_sessions WHERE account_id = ?");
  const sessionVersion = db.prepare("SELECT version FROM account_sessions WHERE account_id = ?").pluck();
  const allSessionVersions = db.prepare("SELECT account_id, version FROM account_sessions");
  const credentials = db.prepare("SELECT apiId, apiHash FROM telegram_credentials WHERE id = 1");
  const saveCredentials = db.prepare(`INSERT INTO telegram_credentials (id, apiId, apiHash) VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET apiId = excluded.apiId, apiHash = excluded.apiHash`);
  const readSetting = db.prepare("SELECT value FROM app_settings WHERE name = ?").pluck();
  const insertSetting = db.prepare(`INSERT INTO app_settings (name, value) VALUES (?, ?)
    ON CONFLICT(name) DO NOTHING`);
  const writeSetting = db.prepare(`INSERT INTO app_settings (name, value) VALUES (?, ?)
    ON CONFLICT(name) DO UPDATE SET value = excluded.value`);
  const deleteSetting = db.prepare("DELETE FROM app_settings WHERE name = ?");
  const enabledHistoryAccounts = db.prepare("SELECT account_id FROM account_login_history_settings").pluck();
  const historyEnabled = db.prepare("SELECT 1 FROM account_login_history_settings WHERE account_id = ?").pluck();
  const enableHistory = db.prepare(`INSERT INTO account_login_history_settings (account_id) VALUES (?)
    ON CONFLICT(account_id) DO NOTHING`);
  const disableHistory = db.prepare("DELETE FROM account_login_history_settings WHERE account_id = ?");
  const readHistory = db.prepare(`SELECT type, received_at AS receivedAt FROM account_login_history
    WHERE account_id = ?`);
  const clearHistory = db.prepare("DELETE FROM account_login_history WHERE account_id = ?");
  const insertHistory = db.prepare(`INSERT INTO account_login_history (account_id, type, received_at)
    VALUES (?, ?, ?)`);
  const loginHistory = db.transaction(
    /** @param {string} id @param {number} now @param {LoginEvent[]} [extra] */
    (id, now, extra = []) => {
    if (!historyEnabled.get(id)) return { enabled: false, events: /** @type {LoginEvent[]} */ ([]) };
    const stored = /** @type {Array<Pick<LoginEvent, "type" | "receivedAt">>} */ (readHistory.all(id));
    const events = trimLoginHistory([...stored, ...extra], now);
    const storedKeys = new Set(stored.map(({ type, receivedAt }) => `${receivedAt}/${type}`));
    const unchanged = stored.length === events.length &&
      events.every(({ type, receivedAt }) => storedKeys.has(`${receivedAt}/${type}`));
    if (!unchanged) {
      clearHistory.run(id);
      for (const { type, receivedAt } of events) insertHistory.run(id, type, receivedAt);
    }
    return { enabled: true, events };
  }).immediate;
  const setLoginHistory = db.transaction(
    /** @param {string} id @param {boolean} enabled */
    (id, enabled) => {
    if (enabled) {
      enableHistory.run(id);
      return;
    }
    disableHistory.run(id);
    clearHistory.run(id);
  }).immediate;
  /** @param {number} now */
  const cleanupLoginHistories = (now) => {
    for (const id of /** @type {string[]} */ (enabledHistoryAccounts.all())) loginHistory(id, now);
  };
  const pruneConnections = db.prepare("DELETE FROM session_connections WHERE expires < ?");
  const pruneExpiredPauses = db.prepare(`DELETE FROM network_pauses
    WHERE retry_at IS NOT NULL AND retry_at <= ? AND NOT (scope = 'global' AND resume_after IS NOT NULL)`);
  const maintenance = db.transaction((now) => {
    const connections = pruneConnections.run(now).changes;
    const pauses = pruneExpiredPauses.run(now).changes;
    cleanupLoginHistories(now);
    return { connections, pauses };
  }).immediate;
  const importSettings = db.transaction(
    /** @param {AppSettings} settings */
    (settings) => {
    if (readSetting.get("legacy-settings-imported")) return;
    const apiId = Number(settings.TELEGRAM_API_ID);
    const apiHash = settings.TELEGRAM_API_HASH;
    if (!credentials.get() && Number.isInteger(apiId) && apiId > 0 && apiId <= 0x7fffffff && typeof apiHash === "string" && /^[a-f\d]{32}$/i.test(apiHash)) {
      saveCredentials.run(apiId, apiHash);
    }
    if (settings.PLANE_TELEGRAM_PROXY) insertSetting.run("telegram-proxy", settings.PLANE_TELEGRAM_PROXY);
    insertSetting.run("legacy-settings-imported", "1");
  }).immediate;

  const writeAccount = db.prepare(`INSERT INTO accounts (id, profile, updated) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET profile = excluded.profile, updated = excluded.updated`);
  const writeSession = db.prepare(`INSERT INTO account_sessions (account_id, session, version) VALUES (?, ?, ?)
    ON CONFLICT(account_id) DO UPDATE SET session = excluded.session, version = excluded.version
    WHERE account_sessions.session IS NOT excluded.session`);
  const ensureLocal = db.prepare(`INSERT INTO account_local (account_id, added_at, premium_ends_on, premium_source)
    VALUES (?, ?, ?, ?) ON CONFLICT(account_id) DO NOTHING`);
  const setState = db.prepare(`INSERT INTO account_state (account_id, health, freshness) VALUES (?, ?, ?)
    ON CONFLICT(account_id) DO UPDATE SET health = excluded.health, freshness = excluded.freshness`);
  const setPremiumEnd = db.prepare("UPDATE account_local SET premium_ends_on = ?, premium_source = ? WHERE account_id = ?");
  const updateFavorite = db.prepare("UPDATE account_local SET favorite = ? WHERE account_id = ?");
  const clearAccountTags = db.prepare("DELETE FROM account_tags WHERE account_id = ?");
  const insertTagName = db.prepare("INSERT INTO tags (name) VALUES (?) ON CONFLICT(name) DO NOTHING");
  const linkAccountTag = db.prepare("INSERT OR IGNORE INTO account_tags (account_id, tag) VALUES (?, ?)");
  const pruneUnusedTags = db.prepare("DELETE FROM tags WHERE name NOT IN (SELECT DISTINCT tag FROM account_tags)");
  const readHealth = db.prepare("SELECT account_id AS id, health FROM account_state");
  const updateStoredProfile = db.prepare("UPDATE accounts SET profile = ?, updated = ? WHERE id = ?");

  const acquireConnection = db.prepare(`INSERT INTO session_connections (key, owner, expires) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET owner = excluded.owner, expires = excluded.expires
    WHERE session_connections.expires < ?`);
  const renewConnection = db.prepare("UPDATE session_connections SET expires = ? WHERE key = ? AND owner = ? AND expires >= ?");
  const releaseConnection = db.prepare("DELETE FROM session_connections WHERE key = ? AND owner = ?");
  const readPause = db.prepare("SELECT code, retry_at AS retryAt, scope, resume_after AS resumeAfter FROM network_pauses WHERE scope = ?");
  const writePause = db.prepare(`INSERT INTO network_pauses (scope, code, retry_at) VALUES (?, ?, ?)
    ON CONFLICT(scope) DO UPDATE SET code = excluded.code, retry_at = excluded.retry_at
    WHERE (network_pauses.retry_at IS NOT NULL AND
      (excluded.retry_at IS NULL OR network_pauses.retry_at <= excluded.retry_at))
      OR (network_pauses.scope = 'global' AND network_pauses.retry_at IS NULL)`);
  const writeUnknownPause = db.prepare(`INSERT INTO network_pauses (scope, code, resume_after)
    VALUES ('global', 'FLOOD_WAIT_UNKNOWN', ?)
    ON CONFLICT(scope) DO UPDATE SET resume_after = max(coalesce(network_pauses.resume_after, 0), excluded.resume_after)`);
  const initializeUnknownPause = db.prepare("UPDATE network_pauses SET resume_after = ? WHERE scope = 'global' AND resume_after = 0");
  const clearUnknownPause = db.prepare(`UPDATE network_pauses SET resume_after = NULL
    WHERE scope = 'global' AND resume_after <= ? AND (retry_at IS NULL OR retry_at <= ?)`);
  const readRemovalTarget = db.prepare(`SELECT s.version AS version, json_extract(st.health, '$.state') AS state
    FROM accounts a LEFT JOIN account_sessions s ON s.account_id = a.id
    LEFT JOIN account_state st ON st.account_id = a.id WHERE a.id = ?`);
  const readVersion = db.prepare("SELECT version FROM account_sessions WHERE account_id = ?").pluck();
  const remove = db.prepare("DELETE FROM accounts WHERE id = ?");
  const removeWithoutSession = db.prepare(`DELETE FROM accounts WHERE id = ? AND NOT EXISTS
    (SELECT 1 FROM account_sessions WHERE account_id = accounts.id)`);
  const removeVersioned = db.prepare(`DELETE FROM accounts WHERE id = ? AND
    (SELECT version FROM account_sessions WHERE account_id = accounts.id) = ?`);

  let accountRevision = 0;
  let pendingWrites = 0;
  const removedAt = new Map();
  /** @param {string[]} ids */
  function rememberRemoval(ids) {
    if (!ids.length) return;
    accountRevision++;
    // Keep deleted IDs only while an earlier import or sign-in might still return.
    if (pendingWrites) for (const id of ids) removedAt.set(id, accountRevision);
  }
  /** @param {WriteLease} write @param {string} id @param {string | undefined} version */
  function canSave(write, id, version) {
    return write.versions.get(id) === version && (removedAt.get(id) ?? 0) <= write.revision;
  }

  /** @param {any} row @returns {AccountProfile} */
  const decode = (row) => ({
    ...JSON.parse(row.profile),
    id: row.id,
    addedAt: row.added_at,
    favorite: Boolean(row.favorite),
    notes: row.notes,
    folderId: row.folder_id ?? null,
    tags: getTags.all(row.id),
    premiumEndsOn: row.premium_ends_on,
    premiumEndsOnSource: row.premium_source,
    sessionHealth: row.session_version == null
      ? { state: "unknown", checkedAt: null, code: "SESSION_CHANGED_OR_MISSING" }
      : row.health ? JSON.parse(row.health) : null,
    freshness: JSON.parse(row.freshness),
    sessionVersion: row.session_version ?? null,
  });
  const localProfileFields = new Set([
    "notes", "folderId", "favorite", "tags", "addedAt", "premiumEndsOn", "premiumEndsOnSource", "sessionHealth", "freshness",
    "sessionVersion",
  ]);
  /**
   * @param {Partial<AccountProfile> & { id: string }} data
   * @param {string} session
   * @param {Freshness} freshness
   * @param {WriteLease} [write]
   */
  function saveAccountTx(data, session, freshness, write) {
    const {
      sessionHealth, premiumEndsOn, premiumEndsOnSource: _source, sessionVersion: _version,
      notes: _notes, folderId: _folderId, tags: _tags, favorite: _favorite, addedAt: _addedAt, freshness: _freshness, ...profile
    } = data;
    const oldSession = readSession.get(profile.id);
    if (write && !canSave(write, profile.id, oldSession?.version)) return null;
    const previous = getAccount.get(profile.id);
    const sameSession = oldSession?.session === session;
    const version = sameSession ? oldSession.version : randomUUID();
    const date = isCalendarDate(premiumEndsOn) ? premiumEndsOn : null;
    const now = Date.now();
    writeAccount.run(profile.id, JSON.stringify({
      ...(previous && JSON.parse(previous.profile)), ...profile,
    }), now);
    writeSession.run(profile.id, session, version);
    ensureLocal.run(profile.id, now, date, date ? "manual" : null);
    const health = sessionHealth ? JSON.stringify(sessionHealth) : sameSession ? previous.health : null;
    setState.run(profile.id, health, JSON.stringify({ ...(sameSession && JSON.parse(previous.freshness)), ...freshness }));
    return { profile: decode(getAccount.get(profile.id)), version, sameSession };
  }
  const saveAccount = db.transaction(saveAccountTx).immediate;
  /**
   * @param {Partial<AccountProfile> & { id: string }} data
   * @param {string} session
   * @param {Freshness} [freshness]
   * @param {WriteLease} [write]
   */
  function save(data, session, freshness = {}, write) {
    const saved = saveAccount(data, session, freshness, write);
    if (!saved) return null;
    if (!saved.sameSession) accountRevision++;
    write?.versions.set(data.id, saved.version);
    return { profile: saved.profile, version: saved.version };
  }
  /** @returns {AccountWrite} */
  function beginAccountWrite() {
    const versions = new Map(
      /** @type {Array<{ account_id: string, version: string }>} */ (allSessionVersions.all())
        .map(({ account_id, version }) => [account_id, version]),
    );
    const write = { revision: accountRevision, versions };
    pendingWrites++;
    return {
      revision: write.revision,
      isCurrent: (id) => canSave(write, id, sessionVersion.get(id)),
      save: (data, session, freshness) => save(data, session, freshness, write),
      release() {
        if (--pendingWrites === 0) removedAt.clear();
      },
    };
  }
  /**
   * @param {string} id
   * @param {string} version
   * @param {Partial<AccountProfile>} fields
   * @param {SessionHealth | null} [health]
   * @param {Freshness} [freshness]
   * @returns {AccountProfile | null}
   */
  function updateProfileTx(id, version, fields, health, freshness) {
    const stored = readSession.get(id);
    if (!stored || stored.version !== version) return null;
    const current = getAccount.get(id);
    const telegramFields = Object.fromEntries(
      Object.entries(fields ?? {}).filter(([name]) => !localProfileFields.has(name)),
    );
    updateStoredProfile.run(JSON.stringify({ ...JSON.parse(current.profile), ...telegramFields }), Date.now(), id);
    setState.run(id, health === undefined ? current.health : JSON.stringify(health),
      JSON.stringify({ ...JSON.parse(current.freshness), ...freshness }));
    return decode(getAccount.get(id));
  }
  const updateProfile = db.transaction(updateProfileTx).immediate;
  /**
   * @param {string} id
   * @param {{ favorite?: boolean, tags?: string[] }} changes
   * @returns {AccountProfile | null}
   */
  const writeLocal = db.transaction((id, changes) => {
    if (!getAccount.get(id)) return null;
    if (changes.favorite !== undefined) updateFavorite.run(changes.favorite ? 1 : 0, id);
    if (changes.tags !== undefined) {
      const normalized = validateTags(changes.tags);
      clearAccountTags.run(id);
      for (const tag of normalized) {
        insertTagName.run(tag);
        linkAccountTag.run(id, tag);
      }
      pruneUnusedTags.run();
    }
    const row = getAccount.get(id);
    return row ? decode(row) : null;
  }).immediate;

  const FOLDER_NAME_MAX_LENGTH = 60;
  const NOTES_MAX_LENGTH = 4000;
  function cleanFolderName(value) {
    if (typeof value !== "string") throw new RequestError(400, "FOLDER_NAME_REQUIRED");
    const name = value.trim().normalize("NFC");
    if (!name) throw new RequestError(400, "FOLDER_NAME_REQUIRED");
    if (/[\u0000-\u001f\u007f]/.test(name)) throw new RequestError(400, "FOLDER_NAME_INVALID");
    if (Array.from(name).length > FOLDER_NAME_MAX_LENGTH) {
      throw new RequestError(400, "FOLDER_NAME_TOO_LONG", { max: FOLDER_NAME_MAX_LENGTH });
    }
    return name;
  }
  function assertUniqueFolder(name, exceptId = null) {
    const key = name.toLowerCase();
    for (const folder of folderNames.all()) {
      if (folder.id !== exceptId && folder.name.trim().normalize("NFC").toLowerCase() === key) {
        throw new RequestError(409, "FOLDER_NAME_DUPLICATE");
      }
    }
  }
  function listFolders() {
    return allFolders.all().map((folder) => ({ ...folder }));
  }
  const createFolderTx = db.transaction((name) => {
    assertUniqueFolder(name);
    const folder = { id: randomUUID(), name, createdAt: Date.now() };
    insertFolder.run(folder.id, folder.name, folder.createdAt);
    return folder;
  }).immediate;
  function createFolder(value) {
    return createFolderTx(cleanFolderName(value));
  }
  const renameFolderTx = db.transaction((id, name) => {
    if (typeof id !== "string" || !getFolder.get(id)) throw new RequestError(404, "FOLDER_NOT_FOUND");
    assertUniqueFolder(name, id);
    renameFolderRow.run(name, id);
    return { ...getFolder.get(id) };
  }).immediate;
  function renameFolder(id, value) {
    const name = cleanFolderName(value);
    return renameFolderTx(id, name);
  }
  function deleteFolder(id) {
    if (typeof id !== "string" || removeFolderRow.run(id).changes === 0) {
      throw new RequestError(404, "FOLDER_NOT_FOUND");
    }
  }
  function setNotes(id, value) {
    if (typeof value !== "string") throw new RequestError(400, "NOTES_INVALID");
    const note = value.replace(/\r\n?/g, "\n").trim();
    if (note.includes("\u0000")) throw new RequestError(400, "NOTES_INVALID_CHARACTERS");
    if (Array.from(note).length > NOTES_MAX_LENGTH) {
      throw new RequestError(400, "NOTES_TOO_LONG", { max: NOTES_MAX_LENGTH });
    }
    if (updateNotes.run(note, id).changes === 0) throw new RequestError(404, "ACCOUNT_NOT_FOUND");
    return { id, notes: note };
  }
  const moveAccountTx = db.transaction((id, folderId) => {
    if (!getAccount.get(id)) throw new RequestError(404, "ACCOUNT_NOT_FOUND");
    if (folderId === null) {
      unassignFolder.run(id);
      return { id, folderId: null };
    }
    if (typeof folderId !== "string" || !getFolder.get(folderId)) throw new RequestError(404, "FOLDER_NOT_FOUND");
    assignFolder.run(id, folderId);
    return { id, folderId };
  }).immediate;
  function moveAccount(id, folderId) {
    if (folderId !== null && typeof folderId !== "string") {
      throw new RequestError(400, "ACCOUNT_FOLDER_INVALID");
    }
    return moveAccountTx(id, folderId);
  }

  const applyConfirmedRemoval = db.transaction((entries, requireInactive) => {
    const removed = [];
    const skipped = [];
    for (const { id, version } of entries) {
      const expected = version ?? null;
      if (requireInactive) {
        const current = readRemovalTarget.get(id);
        if (!current || (current.version ?? null) !== expected) {
          skipped.push({ id, reason: "changed" });
          continue;
        }
        if (current.state !== "inactive") {
          skipped.push({ id, reason: "active" });
          continue;
        }
      } else if ((readVersion.get(id) ?? null) !== expected) {
        skipped.push({ id, reason: "changed" });
        continue;
      }
      remove.run(id);
      removed.push(id);
    }
    rememberRemoval(removed);
    return { removed, skipped };
  }).immediate;

  return {
    close: () => db.close(),
    exportSnapshot: (options) => exportPlainSnapshot(db, options),
    credentials: () => credentials.get(),
    saveCredentials: (apiId, apiHash) => saveCredentials.run(apiId, apiHash),
    setting: (name) => readSetting.get(name),
    saveSetting: (name, value) => writeSetting.run(name, value),
    deleteSetting: (name) => deleteSetting.run(name),
    loginHistory,
    setLoginHistory,
    cleanupLoginHistories,
    maintenance,
    optimize: () => db.pragma("optimize"),
    importSettings,
    save: (data, session, freshness) => /** @type {{ profile: AccountProfile }} */ (save(data, session, freshness)).profile,
    beginAccountWrite,
    updateProfile,
    setPremiumEnd(id, date) {
      if (date !== null && !isCalendarDate(date)) return false;
      return setPremiumEnd.run(date, date ? "manual" : null, id).changes > 0;
    },
    setFavorite: (id, favorite) => writeLocal(id, { favorite }),
    setTags: (id, tags) => writeLocal(id, { tags }),
    setLocal: (id, changes) => writeLocal(id, changes),
    health: () => /** @type {Array<{ id: string, health: string | null }>} */ (readHealth.all()).map(({ id, health }) => ({ id, health: health ? JSON.parse(health) : null })),
    acquireConnection: (key, owner, now) => acquireConnection.run(key, owner, now + 120_000, now).changes > 0,
    renewConnection: (key, owner, now) => renewConnection.run(now + 120_000, key, owner, now).changes > 0,
    releaseConnection: (key, owner) => releaseConnection.run(key, owner),
    pause(scope, now = Date.now()) {
      const row = readPause.get(scope);
      if (!row) return null;
      const { resumeAfter, ...limit } = row;
      if (limit.retryAt !== null ? limit.retryAt > now : scope !== "global") return limit;
      if (resumeAfter !== null) {
        return { code: "FLOOD_WAIT_UNKNOWN", retryAt: null, scope, resumeAfter };
      }
      return null;
    },
    setPause: (scope, code, retryAt) => writePause.run(scope, code, retryAt),
    setUnknownPause: (resumeAfter) => writeUnknownPause.run(resumeAfter),
    initializeUnknownPause: (resumeAfter) => initializeUnknownPause.run(resumeAfter),
    clearUnknownPause: (now) => clearUnknownPause.run(now, now),
    removeInactive(entries) {
      if (!Array.isArray(entries)) throw new TypeError("Укажите подтверждённые аккаунты.");
      return applyConfirmedRemoval(entries, true);
    },
    removeConfirmed(entries) {
      if (!Array.isArray(entries)) throw new TypeError("Укажите подтверждённые аккаунты.");
      return applyConfirmedRemoval(entries, false);
    },
    list: () => allAccounts.all().map(decode),
    listFolders,
    createFolder,
    renameFolder,
    deleteFolder,
    setNotes,
    moveAccount,
    profile(id) {
      const row = getAccount.get(id);
      return row ? decode(row) : null;
    },
    sessionEntry: (id) => readSession.get(id),
    sessionVersion: (id) => sessionVersion.get(id),
    session: (id) => readSession.get(id)?.session,
    remove(id, version) {
      const result = version === undefined ? remove.run(id)
        : version === null ? removeWithoutSession.run(id) : removeVersioned.run(id, version);
      if (result.changes) rememberRemoval([id]);
      return result;
    },
  };
}

/** @param {string} session @returns {Buffer} */
export function telethonBackup(session) {
  const { primaryDcs: { main }, authKey } = readStringSession(session);
  const db = new Database(":memory:");
  try {
    db.exec(`
      CREATE TABLE version (version INTEGER PRIMARY KEY);
      INSERT INTO version (version) VALUES (7);
      CREATE TABLE sessions (dc_id INTEGER PRIMARY KEY, server_address TEXT, port INTEGER, auth_key BLOB, takeout_id INTEGER);
      CREATE TABLE entities (id INTEGER PRIMARY KEY, hash INTEGER NOT NULL, username TEXT, phone INTEGER, name TEXT, date INTEGER);
      CREATE TABLE sent_files (md5_digest BLOB, file_size INTEGER, type INTEGER, id INTEGER, hash INTEGER, PRIMARY KEY(md5_digest, file_size, type));
      CREATE TABLE update_state (id INTEGER PRIMARY KEY, pts INTEGER, qts INTEGER, date INTEGER, seq INTEGER);
    `);
    db.prepare("INSERT INTO sessions (dc_id, server_address, port, auth_key, takeout_id) VALUES (?, ?, ?, ?, NULL)")
      .run(main.id, main.ipAddress, main.port, authKey);
    return db.serialize();
  } finally {
    db.close();
  }
}

/** @param {string} session @returns {Promise<Buffer>} */
export async function desktopBackup(session) {
  /** @type {Map<string, Buffer>} */
  const files = new Map();
  await convertToTdata(session, {
    path: "/tdata",
    fs: /** @type {any} */ ({
      async mkdir() {},
      async writeFile(/** @type {string} */ path, /** @type {Uint8Array} */ bytes) {
        files.set(path.slice(1), Buffer.from(bytes));
      },
    }),
  });
  const zip = new ZipArchive();
  const output = new PassThrough();
  zip.on("error", (error) => output.destroy(error));
  zip.pipe(output);
  const bytes = (async () => {
    /** @type {Buffer[]} */
    const chunks = [];
    for await (const chunk of output) chunks.push(chunk);
    return Buffer.concat(chunks);
  })();
  for (const [name, file] of files) zip.append(file, { name });
  const [backup] = await Promise.all([bytes, zip.finalize()]);
  return backup;
}
