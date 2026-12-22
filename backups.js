import { existsSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { PassThrough } from "node:stream";
import Database from "better-sqlite3";
import { convertToTdata } from "@mtcute/convert";
import { readStringSession } from "@mtcute/core/utils.js";
import { ZipArchive } from "archiver";
import { trimLoginHistory } from "./login-events.js";
import { migrateAccounts } from "./migrations.js";
import { vaultPaths } from "./vault-paths.js";

export function openBackups(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const paths = vaultPaths(directory);
  if (existsSync(paths.key) || existsSync(paths.marker) || existsSync(paths.recovery)) {
    throw new Error("Это хранилище защищено. Откройте его в приложении Plane для Windows.");
  }
  return bindBackups(new Database(paths.database));
}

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

function accountStore(db) {
  const accountColumns = `a.id, a.profile, l.added_at, l.favorite, l.notes, l.premium_ends_on, l.premium_source,
    st.health, st.freshness, s.version AS session_version`;
  const accountTables = `FROM accounts a JOIN account_local l ON l.account_id = a.id
    JOIN account_state st ON st.account_id = a.id
    JOIN account_sessions s ON s.account_id = a.id`;
  const getAccount = db.prepare(`SELECT ${accountColumns} ${accountTables} WHERE a.id = ?`);
  const allAccounts = db.prepare(`SELECT ${accountColumns} ${accountTables} ORDER BY l.added_at DESC, a.rowid DESC`);
  const getTags = db.prepare("SELECT tag FROM account_tags WHERE account_id = ? ORDER BY tag").pluck();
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
  const loginHistory = db.transaction((id, now, extra = []) => {
    if (!historyEnabled.get(id)) return { enabled: false, events: [] };
    const stored = readHistory.all(id);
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
  const setLoginHistory = db.transaction((id, enabled) => {
    if (enabled) {
      enableHistory.run(id);
      return;
    }
    disableHistory.run(id);
    clearHistory.run(id);
  }).immediate;
  const cleanupLoginHistories = (now) => {
    for (const id of enabledHistoryAccounts.all()) loginHistory(id, now);
  };
  const importSettings = db.transaction((settings) => {
    if (readSetting.get("legacy-settings-imported")) return;
    const apiId = Number(settings.TELEGRAM_API_ID);
    const apiHash = settings.TELEGRAM_API_HASH;
    if (!credentials.get() && Number.isInteger(apiId) && apiId > 0 && apiId <= 0x7fffffff && /^[a-f\d]{32}$/i.test(apiHash)) {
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
    FROM accounts a JOIN account_sessions s ON s.account_id = a.id
    LEFT JOIN account_state st ON st.account_id = a.id WHERE a.id = ?`);
  const readVersion = db.prepare("SELECT version FROM account_sessions WHERE account_id = ?").pluck();
  const updateFavorite = db.prepare("UPDATE account_local SET favorite = ? WHERE account_id = ?");
  const insertTag = db.prepare("INSERT INTO tags (name) VALUES (?) ON CONFLICT(name) DO NOTHING");
  const linkTag = db.prepare("INSERT INTO account_tags (account_id, tag) VALUES (?, ?) ON CONFLICT DO NOTHING");
  const unlinkTag = db.prepare("DELETE FROM account_tags WHERE account_id = ? AND tag = ?");
  const removeOrphanTag = db.prepare(`DELETE FROM tags WHERE name = ?
    AND NOT EXISTS (SELECT 1 FROM account_tags WHERE tag = ?)`);
  const remove = db.prepare("DELETE FROM accounts WHERE id = ?");
  const removeVersioned = db.prepare(`DELETE FROM accounts WHERE id = ? AND
    (SELECT version FROM account_sessions WHERE account_id = accounts.id) = ?`);

  let accountRevision = 0;
  let pendingWrites = 0;
  const removedAt = new Map();
  function rememberRemoval(ids) {
    if (!ids.length) return;
    accountRevision++;
    // Keep deleted IDs only while an earlier import or sign-in might still return.
    if (pendingWrites) for (const id of ids) removedAt.set(id, accountRevision);
  }
  function canSave(write, id, version) {
    return write.versions.get(id) === version && (removedAt.get(id) ?? 0) <= write.revision;
  }

  const decode = (row) => ({
    ...JSON.parse(row.profile),
    id: row.id,
    addedAt: row.added_at,
    favorite: Boolean(row.favorite),
    notes: row.notes,
    tags: getTags.all(row.id),
    premiumEndsOn: row.premium_ends_on,
    premiumEndsOnSource: row.premium_source,
    sessionHealth: row.health ? JSON.parse(row.health) : null,
    freshness: JSON.parse(row.freshness),
    sessionVersion: row.session_version,
  });
  const saveAccount = db.transaction((data, session, freshness, write) => {
    const {
      sessionHealth, premiumEndsOn, premiumEndsOnSource: _source, sessionVersion: _version,
      notes: _notes, tags: _tags, favorite: _favorite, addedAt: _addedAt, freshness: _freshness, ...profile
    } = data;
    const oldSession = readSession.get(profile.id);
    if (write && !canSave(write, profile.id, oldSession?.version)) return null;
    const previous = getAccount.get(profile.id);
    const sameSession = oldSession?.session === session;
    const version = sameSession ? oldSession.version : randomUUID();
    const date = premiumEndsOn || null;
    const now = Date.now();
    writeAccount.run(profile.id, JSON.stringify({
      ...(previous && JSON.parse(previous.profile)), ...profile,
    }), now);
    writeSession.run(profile.id, session, version);
    ensureLocal.run(profile.id, now, date, date ? "manual" : null);
    const health = sessionHealth ? JSON.stringify(sessionHealth) : sameSession ? previous.health : null;
    setState.run(profile.id, health, JSON.stringify({ ...(sameSession && JSON.parse(previous.freshness)), ...freshness }));
    return { profile: decode(getAccount.get(profile.id)), version, sameSession };
  }).immediate;
  function save(data, session, freshness = {}, write) {
    const saved = saveAccount(data, session, freshness, write);
    if (!saved) return null;
    if (!saved.sameSession) accountRevision++;
    write?.versions.set(data.id, saved.version);
    return { profile: saved.profile, version: saved.version };
  }
  function beginAccountWrite() {
    const versions = new Map(allSessionVersions.all().map(({ account_id, version }) => [account_id, version]));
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
  const updateProfile = db.transaction((id, version, fields, health, freshness) => {
    const stored = readSession.get(id);
    if (!stored || stored.version !== version) return null;
    const current = getAccount.get(id);
    updateStoredProfile.run(JSON.stringify({ ...JSON.parse(current.profile), ...fields }), Date.now(), id);
    setState.run(id, health === undefined ? current.health : JSON.stringify(health),
      JSON.stringify({ ...JSON.parse(current.freshness), ...freshness }));
    return decode(getAccount.get(id));
  }).immediate;

  const updateLocal = db.transaction((id, version, changes) => {
    const stored = readSession.get(id);
    if (!stored || stored.version !== version) return null;
    if (changes.favorite !== undefined) updateFavorite.run(changes.favorite ? 1 : 0, id);
    for (const tag of changes.removeTags ?? []) {
      unlinkTag.run(id, tag);
      removeOrphanTag.run(tag, tag);
    }
    for (const tag of changes.addTags ?? []) {
      insertTag.run(tag);
      linkTag.run(id, tag);
    }
    const current = getAccount.get(id);
    return current ? decode(current) : null;
  }).immediate;

  const applyConfirmedRemoval = db.transaction((entries, requireInactive) => {
    const removed = [];
    const skipped = [];
    for (const { id, version } of entries) {
      if (requireInactive) {
        const current = readRemovalTarget.get(id);
        if (!current || current.version !== version) {
          skipped.push({ id, reason: "changed" });
          continue;
        }
        if (current.state !== "inactive") {
          skipped.push({ id, reason: "active" });
          continue;
        }
      } else if (readVersion.get(id) !== version) {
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
    credentials: () => credentials.get(),
    saveCredentials: (apiId, apiHash) => saveCredentials.run(apiId, apiHash),
    setting: (name) => readSetting.get(name),
    saveSetting: (name, value) => writeSetting.run(name, value),
    loginHistory,
    setLoginHistory,
    cleanupLoginHistories,
    importSettings,
    save: (data, session, freshness) => save(data, session, freshness).profile,
    beginAccountWrite,
    updateProfile,
    updateLocal,
    setPremiumEnd: (id, date) => setPremiumEnd.run(date, date ? "manual" : null, id).changes > 0,
    health: () => readHealth.all().map(({ id, health }) => ({ id, health: health ? JSON.parse(health) : null })),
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
    profile(id) {
      const row = getAccount.get(id);
      return row ? decode(row) : null;
    },
    sessionEntry: (id) => readSession.get(id),
    sessionVersion: (id) => sessionVersion.get(id),
    session: (id) => readSession.get(id)?.session,
    remove(id, version) {
      const result = version === undefined ? remove.run(id) : removeVersioned.run(id, version);
      if (result.changes) rememberRemoval([id]);
      return result;
    },
  };
}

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

export async function desktopBackup(session) {
  const files = new Map();
  await convertToTdata(session, {
    path: "/tdata",
    fs: {
      async mkdir() {},
      async writeFile(path, bytes) {
        files.set(path.slice(1), Buffer.from(bytes));
      },
    },
  });
  const zip = new ZipArchive();
  const output = new PassThrough();
  zip.on("error", (error) => output.destroy(error));
  zip.pipe(output);
  const bytes = (async () => {
    const chunks = [];
    for await (const chunk of output) chunks.push(chunk);
    return Buffer.concat(chunks);
  })();
  for (const [name, file] of files) zip.append(file, { name });
  const [backup] = await Promise.all([bytes, zip.finalize()]);
  return backup;
}
