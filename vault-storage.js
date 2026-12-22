import { randomUUID } from "node:crypto";
import {
  closeSync, constants, copyFileSync, existsSync, fsyncSync, mkdirSync, mkdtempSync, openSync, renameSync, rmSync,
  statfsSync, statSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import Database from "better-sqlite3";
import { bindBackups } from "./backups.js";
import { removeLegacyProxySetting } from "./legacy-settings.js";
import { schemaVersion } from "./migrations.js";
import { configureWal, enableWal, sqliteInfo } from "./sqlite-maintenance.js";
import { databaseKind, vaultPaths } from "./vault-paths.js";

const cipherVersion = "4.22.0 community";

function rawKey(key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error("Ключ хранилища Plane отсутствует или повреждён.");
  return "x'" + key.toString("hex") + "'";
}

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

function validate(db) {
  if (db.pragma("cipher_integrity_check").length || db.pragma("integrity_check", { simple: true }) !== "ok" ||
      db.pragma("foreign_key_check").length) {
    throw new Error("Проверка целостности зашифрованной базы Plane не пройдена.");
  }
}

function checkSpace(directory, database) {
  const size = [database, database + "-wal", database + "-journal"].reduce((total, path) => {
    return total + (existsSync(path) ? statSync(path, { bigint: true }).size : 0n);
  }, 0n);
  const space = statfsSync(directory, { bigint: true });
  if (space.bavail * space.bsize < size * 3n + 1024n * 1024n) {
    throw new Error("Освободите место для переноса базы и зашифрованной копии.");
  }
}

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

function durableCopy(source, destination) {
  copyFileSync(source, destination, constants.COPYFILE_EXCL);
  const fd = openSync(destination, "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function legacyState(database) {
  const stat = statSync(database, { bigint: true });
  if (existsSync(database + "-wal") || existsSync(database + "-journal")) {
    throw new Error("Прежняя база Plane открыта для записи. Закройте другой экземпляр приложения.");
  }
  return [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/");
}

function readCurrentPauses(database, nativeBinding, key) {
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
    if (!["SQLITE_NOTADB", "SQLITE_CORRUPT"].includes(error.code)) throw error;
    return null;
  } finally {
    db?.close();
  }
}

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
  let sourceState;
  let currentPauses;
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
      if (currentPauses) {
        const insert = db.prepare(`INSERT INTO network_pauses (scope, code, retry_at, resume_after)
          VALUES (@scope, @code, @retry_at, @resume_after)`);
        db.transaction(() => {
          db.exec("DELETE FROM network_pauses");
          for (const row of currentPauses) insert.run(row);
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

export function openProtectedBackups({
  directory: path, nativeBinding, key, settings = {}, recover = false, publish = renameSync, wal,
}) {
  const directory = resolve(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const paths = vaultPaths(directory);
  const lock = new Database(join(directory, "vault-lock.sqlite"), { timeout: 1_000 });
  let store;
  try {
    lock.exec("BEGIN EXCLUSIVE");
    prepareDatabase({ directory, paths, nativeBinding, key, settings, recover, publish });
    const db = openCipher(paths.database, nativeBinding, key);
    store = bindBackups(db);
    try {
      configureJournal(db, directory, wal);
    } catch (error) {
      store.close();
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
      ...store,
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
          store.close();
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
