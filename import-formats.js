export const maxImportFiles = 100;
export const maxImportBytes = 96 * 1024 * 1024;
export const maxArchiveBytes = 64 * 1024 * 1024;
export const maxSessionBytes = 16 * 1024 * 1024;
export const maxTdataBytes = 128 * 1024;

/** @param {string} name */
export function isTdataKey(name) {
  return /^key_data[s01]$/i.test(name);
}

/** @param {string} path */
export function backupFileType(path) {
  const name = path.split(/[\\/]/).at(-1) ?? "";
  if (/\.session$/i.test(name)) return "session";
  if (/\.zip$/i.test(name)) return "archive";
  if (isTdataKey(name) || /^[a-f\d]{16}[s01]$/i.test(name)) return "tdata";
  return null;
}
