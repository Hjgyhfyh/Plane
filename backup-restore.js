import { randomUUID } from "node:crypto";
import {
  closeSync, constants, copyFileSync, fsyncSync, mkdtempSync, openSync, renameSync, rmSync, statSync,
} from "node:fs";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { readEncryptedBackupFile } from "./backup-container.js";
import {
  hasPlainSnapshotHeader, validateRestoredSnapshot, validateSnapshotVersion, writeSnapshotFile,
} from "./backup-database.js";
import { migrateAccounts, schemaVersion } from "./migrations.js";

export function durableCopy(source, destination) {
  copyFileSync(source, destination, constants.COPYFILE_EXCL);
  const fd = openSync(destination, "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * @param {{currentPath: string, candidatePath: string, directory: string, publish?: any, copy?: any, beforePublish?: any}} options
 */
export function publishRestoredDatabase({
  currentPath, candidatePath, directory, publish = renameSync, copy = durableCopy, beforePublish,
}) {
  const preserved = join(directory, `accounts-before-restore-${randomUUID()}.sqlite`);
  copy(currentPath, preserved);
  beforePublish?.(preserved, candidatePath, currentPath);
  publish(candidatePath, currentPath);
  return { preserved };
}

export async function stageRestore({ directory, backupPath, password }) {
  const root = resolve(directory);
  const stage = mkdtempSync(join(root, ".plane-restore-"));
  let db;
  try {
    const { manifest, snapshot } = await readEncryptedBackupFile(backupPath, password);
    if (!hasPlainSnapshotHeader(snapshot)) {
      throw new Error("Содержимое резервной копии не является базой Plane.");
    }
    const snapshotPath = join(stage, "snapshot.sqlite");
    writeSnapshotFile(snapshotPath, snapshot);
    db = new Database(snapshotPath);
    try {
      db.pragma("trusted_schema = OFF");
      if (db.pragma("integrity_check", { simple: true }) !== "ok") {
        throw new Error("Проверка целостности снимка резервной копии не пройдена.");
      }
      if (db.pragma("foreign_key_check").length) {
        throw new Error("В снимке резервной копии нарушены связи между записями.");
      }
      const version = validateSnapshotVersion(db, manifest);
      db.pragma("foreign_keys = ON");
      if (version < schemaVersion) migrateAccounts(db);
      if (db.pragma("user_version", { simple: true }) !== schemaVersion) {
        throw new Error("Не удалось обновить схему резервной копии до текущей версии.");
      }
      validateRestoredSnapshot(db, manifest);
    } finally {
      db.close();
      db = undefined;
    }
    return {
      stagingDirectory: stage,
      snapshotPath,
      manifest,
      schemaVersion,
      bytes: statSync(snapshotPath).size,
    };
  } catch (error) {
    db?.close();
    rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
    throw error;
  }
}

export function discardStage(stagingDirectory) {
  if (typeof stagingDirectory === "string" && stagingDirectory) {
    rmSync(stagingDirectory, { recursive: true, force: true, maxRetries: 3 });
  }
}
