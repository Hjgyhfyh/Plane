const minimumWalReset = [3, 51, 3];
export const walJournalSizeLimit = 4 * 1024 * 1024;
export const walBusyTimeout = 250;

export function parseSqliteVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version ?? ""));
  if (!match) throw new Error("Не удалось определить версию SQLite.");
  return match.slice(1, 4).map(Number);
}

export function walResetFixed(version) {
  const parts = parseSqliteVersion(version);
  for (let index = 0; index < minimumWalReset.length; index++) {
    if (parts[index] !== minimumWalReset[index]) return parts[index] > minimumWalReset[index];
  }
  return true;
}

export function sqliteInfo(db) {
  const version = db.prepare("SELECT sqlite_version() AS version").pluck().get();
  const sourceId = db.prepare("SELECT sqlite_source_id() AS source").pluck().get();
  let cipherVersion = null;
  try {
    cipherVersion = db.pragma("cipher_version", { simple: true }) || null;
  } catch {
    cipherVersion = null;
  }
  return {
    version,
    sourceId,
    cipherVersion,
    walResetFixed: walResetFixed(version),
    journalMode: db.pragma("journal_mode", { simple: true }),
    synchronous: db.pragma("synchronous", { simple: true }),
    busyTimeout: db.pragma("busy_timeout", { simple: true }),
  };
}

function configureWalPragmas(db) {
  db.pragma("synchronous = FULL");
  db.pragma(`busy_timeout = ${walBusyTimeout}`);
  db.pragma(`journal_size_limit = ${walJournalSizeLimit}`);
  db.pragma("wal_autocheckpoint = 1000");
}

// Explicit opt-in only. The default storage stays in rollback-journal mode.
export function enableWal(db) {
  const before = sqliteInfo(db);
  if (!before.walResetFixed) {
    throw new Error(`WAL недоступен: SQLite ${before.version} не содержит исправление WAL-reset из 3.51.3.`);
  }
  const mode = db.pragma("journal_mode = WAL", { simple: true });
  if (String(mode).toLowerCase() !== "wal") {
    throw new Error("Не удалось включить режим WAL для базы Plane.");
  }
  configureWalPragmas(db);
  return sqliteInfo(db);
}

// Reapplies safe settings when a database was already switched to WAL earlier.
export function configureWal(db) {
  const info = sqliteInfo(db);
  if (String(info.journalMode).toLowerCase() !== "wal") return info;
  if (!info.walResetFixed) {
    throw new Error(`WAL недоступен: SQLite ${info.version} не содержит исправление WAL-reset из 3.51.3.`);
  }
  configureWalPragmas(db);
  return sqliteInfo(db);
}
