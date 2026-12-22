import { randomUUID } from "node:crypto";
import {
  closeSync, existsSync, fsyncSync, mkdirSync, mkdtempSync, openSync, renameSync, rmSync, statfsSync, statSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import Database from "better-sqlite3";
import { discardStage, durableCopy, publishRestoredDatabase, stageRestore } from "./backup-restore.js";
import { bindBackups } from "./backups.js";
import { replaceNetworkPauses } from "./backup-database.js";
import { removeLegacyProxySetting } from "./legacy-settings.js";
import { schemaVersion } from "./migrations.js";
import { configureWal, enableWal, sqliteInfo } from "./sqlite-maintenance.js";
import { databaseKind, vaultPaths } from "./vault-paths.js";

/**
 * @typedef {import("./types/contracts.js").SqliteDatabase} SqliteDatabase
 * @typedef {import("./types/contracts.js").BackupStore} BackupStore
 * @typedef {import("./types/contracts.js").AppSettings} AppSettings
 * @typedef {{
 *   directory: string, paths: ReturnType<typeof vaultPaths>, nativeBinding: string | undefined,
 *   key: Buffer, settings: AppSettings, recover: boolean, publish: (from: string, to: string) => void,
 * }} PrepareOptions
 * @typedef {{
 *   directory: string, nativeBinding: string | undefined, key: Buffer, settings?: AppSettings,
 *   recover?: boolean, publish?: (from: string, to: string) => void, wal?: boolean,
 * }} OpenProtectedOptions
 */

const cipherVersion = "4.22.0 community";

/** @param {Buffer} key */
function rawKey(key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error("Ключ хранилища Plane отсутствует или повреждён.");
  return "x'" + key.toString("hex") + "'";
}

/**
 * @param {string} path
 * @param {string | undefined} nativeBinding
 * @param {Buffer} key
 * @param {boolean} [fileMustExist]
 * @returns {SqliteDatabase}
 */
export function openCipher(path, nativeBinding, key, fileMustExist = true) {
  if (!nativeBinding) throw new Error("Не найден модуль SQLCipher для Plane.");
  const db = new Database(path, { nativeBinding, fileMustExist });
  try {
    db.pragma(`key = "${rawKey(key)}"`);
    if (db.pragma("cipher_version", { simple: true }) !== cipherVersion) {
      throw new Error("Установлен несовместимый модуль SQLCipher.");
    }
    db.pragma("cipher_memory_security = ON");
    db.pragma("temp_store = MEMORY");
    db.pragma("synchronous = FULL");
    db.prepare("SELECT count(*) FROM sqlite_schema").get();
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** @param {SqliteDatabase} db */
function validate(db) {
  if (db.pragma("cipher_integrity_check").length || db.pragma("integrity_check", { simple: true }) !== "ok" ||
      db.pragma("foreign_key_check").length) {
    throw new Error("Проверка целостности зашифрованной базы Plane не пройдена.");
  }
}

/** @param {string} directory @param {string} database @param {bigint} [extra] */
function checkSpace(directory, database, extra = 0n) {
  const size = [database, database + "-wal", database + "-journal"].reduce((total, path) => {
    return total + (existsSync(path) ? statSync(path, { bigint: true }).size : 0n);
  }, 0n);
  const space = statfsSync(directory, { bigint: true });
  if (space.bavail * space.bsize < (size + extra) * 3n + 1024n * 1024n) {
    throw new Error("Освободите место для переноса базы и зашифрованной копии.");
  }
}

/**
 * @param {string} database
 * @param {string} destination
 * @param {string | undefined} nativeBinding
 * @param {Buffer} key
 */
function legacyExport(database, destination, nativeBinding, key) {
  const db = new Database(database, { nativeBinding, fileMustExist: true, timeout: 1_000 });
  try {
    db.pragma("temp_store = MEMORY");
    db.pragma("trusted_schema = OFF");
    db.pragma("locking_mode = EXCLUSIVE");
    // Closing a WAL database after a successful checkpoint leaves a self-contained source file.
    if (db.pragma("journal_mode", { simple: true }) === "wal" && db.pragma("wal_checkpoint(TRUNCATE)")[0].busy) {
      throw new Error("Закройте другой экземпляр Plane перед переносом базы.");
    }
    db.pragma("journal_mode = DELETE");
    if (db.pragma("integrity_check", { simple: true }) !== "ok") {
      throw new Error("Проверка целостности прежней базы Plane не пройдена.");
    }
    closeSync(openSync(destination, "wx", 0o600));
    db.prepare("ATTACH DATABASE ? AS secured KEY ?").run(destination, rawKey(key));
    db.transaction(() => {
      const version = db.pragma("user_version", { simple: true });
      db.prepare("SELECT sqlcipher_export('secured')").get();
      db.pragma(`secured.user_version = ${version}`);
      const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'accounts' AND type = 'table'").get();
      if (table) {
        const different = db.prepare(`SELECT EXISTS (SELECT id FROM main.accounts EXCEPT SELECT id FROM secured.accounts)
          OR EXISTS (SELECT id FROM secured.accounts EXCEPT SELECT id FROM main.accounts)`).pluck().get();
        if (different) throw new Error("Список аккаунтов в перенесённой базе отличается от исходного.");
      }
    }).exclusive();
    db.exec("DETACH DATABASE secured");
  } finally {
    db.close();
  }
}

/**
 * @param {string} source @param {string} destination
 * @param {string | undefined} nativeBinding @param {Buffer} key
 */
export function snapshotCipherDatabase(source, destination, nativeBinding, key) {
  const db = openCipher(source, nativeBinding, key);
  let created = false;
  try {
    closeSync(openSync(destination, "wx", 0o600));
    created = true;
    db.prepare("ATTACH DATABASE ? AS secured KEY ?").run(destination, rawKey(key));
    try {
      db.transaction(() => {
        const version = db.pragma("user_version", { simple: true });
        db.prepare("SELECT sqlcipher_export('secured')").get();
        db.pragma(`secured.user_version = ${version}`);
        const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'accounts' AND type = 'table'").get();
        if (table) {
          const different = db.prepare(`SELECT EXISTS (SELECT id FROM main.accounts EXCEPT SELECT id FROM secured.accounts)
            OR EXISTS (SELECT id FROM secured.accounts EXCEPT SELECT id FROM main.accounts)`).pluck().get();
          if (different) throw new Error("Список аккаунтов в снимке базы отличается от исходного.");
        }
      }).exclusive();
    } finally {
      db.exec("DETACH DATABASE secured");
    }
    const snapshot = openCipher(destination, nativeBinding, key);
    try {
      validate(snapshot);
      if (snapshot.pragma("user_version", { simple: true }) !== db.pragma("user_version", { simple: true })) {
        throw new Error("Версия схемы снимка базы не совпадает с исходной.");
      }
    } finally {
      snapshot.close();
    }
    const fd = openSync(destination, "r+");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (created) rmSync(destination, { force: true });
    throw error;
  } finally {
    db.close();
  }
}

function legacyState(database) {
  const stat = statSync(database, { bigint: true });
  if (existsSync(database + "-wal") || existsSync(database + "-journal")) {
    throw new Error("Прежняя база Plane открыта для записи. Закройте другой экземпляр приложения.");
  }
  return [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/");
}

/** @param {string} database @param {string | undefined} nativeBinding @param {Buffer} key */
function readCurrentPauses(database, nativeBinding, key) {
  /** @type {SqliteDatabase | undefined} */
  let db;
  try {
    db = openCipher(database, nativeBinding, key);
    const version = db.pragma("user_version", { simple: true });
    if (version < 0 || version > schemaVersion) {
      throw new Error(`Версия базы Plane ${version} несовместима с приложением.`);
    }
    const columns = db.pragma("table_info(network_pauses)");
    if (!columns.length) return null;
    const resumeAfter = columns.some(({ name }) => name === "resume_after") ? "resume_after" :
      "CASE WHEN scope = 'global' AND code = 'FLOOD_WAIT_UNKNOWN' AND retry_at IS NULL THEN 0 END AS resume_after";
    return db.prepare(`SELECT scope, code, retry_at, ${resumeAfter} FROM network_pauses`).all();
  } catch (error) {
    if (!["SQLITE_NOTADB", "SQLITE_CORRUPT"].includes(/** @type {{ code?: string }} */ (error).code ?? "")) throw error;
    return null;
  } finally {
    db?.close();
  }
}

/** @param {PrepareOptions} options */
function prepareDatabase({ directory, paths, nativeBinding, key, settings, recover, publish }) {
  const kind = databaseKind(paths.database);
  if (!recover && kind === "protected") return;
  if (!recover && existsSync(paths.marker)) throw new Error("Рабочая база Plane отсутствует или повреждена.");
  if (!recover && kind === "missing" && existsSync(paths.recovery)) {
    throw new Error("Рабочая база Plane отсутствует. Доступна копия миграции.");
  }
  checkSpace(directory, recover ? paths.recovery : paths.database);
  const work = mkdtempSync(join(directory, ".plane-migration-"));
  const candidate = join(work, "accounts.sqlite");
  /** @type {string | undefined} */
  let sourceState;
  /** @type {Array<Record<string, unknown>> | null} */
  let currentPauses = null;
  try {
    if (recover) {
      if (kind === "legacy" || !existsSync(paths.recovery)) throw new Error("Восстановление из копии недоступно.");
      if (kind === "protected") currentPauses = readCurrentPauses(paths.database, nativeBinding, key);
      durableCopy(paths.recovery, candidate);
    } else if (kind === "legacy") {
      legacyExport(paths.database, candidate, nativeBinding, key);
      sourceState = legacyState(paths.database);
    }

    const db = openCipher(candidate, nativeBinding, key, recover || kind === "legacy");
    const store = bindBackups(db);
    try {
      store.importSettings(settings);
      const pauses = currentPauses;
      if (pauses) {
        const insert = db.prepare(`INSERT INTO network_pauses (scope, code, retry_at, resume_after)
          VALUES (@scope, @code, @retry_at, @resume_after)`);
        db.transaction(() => {
          db.exec("DELETE FROM network_pauses");
          for (const row of pauses) insert.run(row);
        }).immediate();
      }
      validate(db);
    } finally {
      store.close();
    }
    const reopened = openCipher(candidate, nativeBinding, key);
    try {
      validate(reopened);
    } finally {
      reopened.close();
    }

    if (!recover && kind === "legacy") {
      const snapshot = join(work, "verified-snapshot.sqlite");
      durableCopy(candidate, snapshot);
      renameSync(snapshot, paths.recovery);
    }
    if (recover && kind === "protected") {
      const preserved = join(directory, `accounts-before-restore-${randomUUID()}.sqlite`);
      if (existsSync(paths.database + "-wal") || existsSync(paths.database + "-journal")) {
        snapshotCipherDatabase(paths.database, preserved, nativeBinding, key);
      } else {
        durableCopy(paths.database, preserved);
      }
    }
    if (sourceState && sourceState !== legacyState(paths.database)) {
      throw new Error("Прежняя база Plane изменилась во время переноса. Закройте другой экземпляр приложения.");
    }
    // The original path is replaced only after the new database and recovery copy were closed.
    publish(candidate, paths.database);
  } finally {
    if (dirname(work) === directory) rmSync(work, { recursive: true, force: true, maxRetries: 3 });
  }
}

/**
 * @param {SqliteDatabase} db @param {string} directory @param {boolean} [wal]
 */
function configureJournal(db, directory, wal) {
  if (wal === false) return configureWal(db);
  const auto = wal === undefined;
  if (auto && (/^(?:\\\\|\/\/)/.test(directory) || !sqliteInfo(db).walResetFixed)) return configureWal(db);
  try {
    enableWal(db);
  } catch (error) {
    if (!auto) throw error;
    if (String(db.pragma("journal_mode", { simple: true })).toLowerCase() === "wal") configureWal(db);
  }
}

export async function restoreProtectedBackups({
  directory: path, nativeBinding, key, backupPath, password, publish = renameSync,
}) {
  const directory = resolve(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const paths = vaultPaths(directory);
  if (databaseKind(paths.database) !== "protected" || !existsSync(paths.marker)) {
    throw Object.assign(new Error("Восстановление копии доступно только для защищённого хранилища Plane."), { code: "RESTORE_UNAVAILABLE" });
  }
  let backupBytes;
  try {
    const info = statSync(backupPath, { bigint: true });
    if (!info.isFile()) throw new Error("not a file");
    backupBytes = info.size;
  } catch {
    throw Object.assign(new Error("Не удалось открыть файл резервной копии."), { code: "BACKUP_OPEN_FAILED" });
  }
  const lock = new Database(join(directory, "vault-lock.sqlite"), { timeout: 1_000 });
  let staged;
  try {
    lock.exec("BEGIN EXCLUSIVE");
    const currentPauses = readCurrentPauses(paths.database, nativeBinding, key);
    checkSpace(directory, paths.database, backupBytes);
    staged = await stageRestore({ directory, backupPath, password });
    const candidate = join(staged.stagingDirectory, "restored.sqlite");
    legacyExport(staged.snapshotPath, candidate, nativeBinding, key);
    const check = openCipher(candidate, nativeBinding, key);
    let candidateStore;
    try {
      if (currentPauses) replaceNetworkPauses(check, currentPauses);
      validate(check);
      if (check.pragma("user_version", { simple: true }) !== schemaVersion) {
        throw Object.assign(new Error("Восстановленная база Plane имеет несовместимую версию схемы."), { code: "RESTORE_SCHEMA_INCOMPATIBLE" });
      }
      // Preparing every statement catches missing or incomplete tables before the current database is replaced.
      candidateStore = bindBackups(check);
    } finally {
      if (candidateStore) candidateStore.close();
      else if (/** @type {any} */ (check).open) check.close();
    }
    publishRestoredDatabase({
      currentPath: paths.database, candidatePath: candidate, directory, publish,
    });
    return { schemaVersion, bytes: staged.bytes };
  } finally {
    discardStage(staged?.stagingDirectory);
    try { lock.exec("ROLLBACK"); } catch { /* lock was not in a transaction */ }
    lock.close();
  }
}

/** @param {OpenProtectedOptions} options @returns {BackupStore & { vacuum(): { snapshot: string } }} */
export function openProtectedBackups({
  directory: path, nativeBinding, key, settings = {}, recover = false, publish = renameSync, wal,
}) {
  const directory = resolve(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const paths = vaultPaths(directory);
  const lock = new Database(join(directory, "vault-lock.sqlite"), { timeout: 1_000 });
  /** @type {BackupStore | null | undefined} */
  let store;
  try {
    lock.exec("BEGIN EXCLUSIVE");
    prepareDatabase({ directory, paths, nativeBinding, key, settings, recover, publish });
    const db = openCipher(paths.database, nativeBinding, key);
    const opened = bindBackups(db);
    store = opened;
    try {
      configureJournal(db, directory, wal);
    } catch (error) {
      opened.close();
      store = null;
      throw error;
    }
    if (!existsSync(paths.marker)) writeFileSync(paths.marker, "1\n", { flag: "wx", mode: 0o600, flush: true });
    try {
      removeLegacyProxySetting(join(directory, ".env"));
    } catch {
      // The proxy is already in the protected store; retry cleanup on the next unlock.
    }
    return {
      ...opened,
      vacuum() {
        checkSpace(directory, paths.database);
        const snapshot = join(directory, `accounts-before-vacuum-${randomUUID()}.sqlite`);
        snapshotCipherDatabase(paths.database, snapshot, nativeBinding, key);
        db.exec("VACUUM");
        if (db.pragma("journal_mode", { simple: true }) === "wal" && db.pragma("wal_checkpoint(TRUNCATE)")[0].busy) {
          throw new Error("Не удалось зафиксировать журнал WAL после VACUUM.");
        }
        validate(db);
        return { snapshot };
      },
      close() {
        try {
          opened.close();
        } finally {
          lock.close();
        }
      },
    };
  } catch (error) {
    store?.close();
    lock.close();
    throw error;
  }
}
