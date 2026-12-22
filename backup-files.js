import { backupFileType, maxImportBytes, maxImportFiles } from "./import-formats.js";

/**
 * @typedef {{ file: File, path: string }} BackupFile
 * @typedef {{ isFile?: boolean, isDirectory?: boolean, name: string, fullPath?: string,
 *   file?: (success: (file: File) => void, error: (error: unknown) => void) => void,
 *   createReader?: () => { readEntries: (success: (entries: EntryLike[]) => void, error: (error: unknown) => void) => void } }} EntryLike
 */

export function codedError(code, params = {}) {
  return Object.assign(new Error(code), { code, params });
}

/** @param {ArrayLike<File>} files @returns {BackupFile[]} */
export function selectedBackups(files) {
  return Array.from(files, (file) => ({ file, path: file.webkitRelativePath || file.name }))
    .filter(({ path }) => backupFileType(path));
}

/** @param {DataTransfer} transfer @returns {Promise<BackupFile[]>} */
export async function droppedBackups(transfer) {
  const items = Array.from(transfer.items || []).filter((item) => item.kind === "file")
    .map((item) => ({ entry: item.webkitGetAsEntry?.(), file: item.getAsFile() }));
  if (!items.length) return selectedBackups(transfer.files);
  /** @type {BackupFile[]} */
  const files = [];
  let inspected = 0;
  /** @param {EntryLike} entry */
  async function walk(entry) {
    if (++inspected > 10_000 || files.length > maxImportFiles) {
      throw codedError("IMPORT_FILES_LIMIT");
    }
    if (entry.isFile) {
      if (backupFileType(entry.name)) {
        /** @type {File | undefined} */
        const file = await new Promise((resolve, reject) => entry.file?.(resolve, reject));
        if (file) files.push({ file, path: (entry.fullPath || entry.name).replace(/^\//, "") });
      }
      return;
    }
    if (entry.isDirectory) {
      const reader = entry.createReader?.();
      if (!reader) return;
      while (true) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        for (const child of batch) await walk(child);
      }
    }
  }
  for (const { entry, file } of items) {
    if (entry) await walk(entry);
    else if (file) files.push(...selectedBackups([file]));
  }
  return files;
}

/** @param {BackupFile[]} files @param {string} passcode @returns {FormData} */
export function batchForm(files, passcode) {
  if (!files.length) throw codedError("IMPORT_EMPTY");
  if (files.length > maxImportFiles || files.reduce((total, { file }) => total + file.size, 0) > maxImportBytes) {
    throw codedError("IMPORT_BATCH_INVALID");
  }
  const body = new FormData();
  body.set("passcode", passcode);
  for (const { file, path } of files) body.append("files", file, path);
  return body;
}
