export const maxImportFiles = 100;
export const maxImportBytes = 96 * 1024 * 1024;
export const maxArchiveBytes = 64 * 1024 * 1024;
export const maxSessionBytes = 16 * 1024 * 1024;
export const maxTdataBytes = 128 * 1024;
export const maxImportExpandedBytes = 128 * 1024 * 1024;
export const maxImportDurationMs = 30_000;
export const maxArchiveEntries = 10_000;
export const maxArchiveDepth = 3;
export const maxImportOpenFiles = 2;
export const maxTdataFiles = 64;
export const maxTdataFolderBytes = 1024 * 1024;
export const sqliteIsolationTimeoutMs = 5_000;

/** @param {string} name */
export function isTdataKey(name) {
  return /^key_data[s01]$/i.test(name);
}

export function isTdataFile(name) {
  return isTdataKey(name) || /^[a-f\d]{16}[s01]$/i.test(name);
}

/** @param {string} path */
export function backupFileType(path) {
  const name = path.split(/[\\/]/).at(-1) ?? "";
  if (/\.session$/i.test(name)) return "session";
  if (/\.zip$/i.test(name)) return "archive";
  if (isTdataFile(name)) return "tdata";
  return null;
}
