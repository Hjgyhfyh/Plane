import { closeSync, existsSync, openSync, readSync } from "node:fs";
import { join } from "node:path";

/** @param {string} directory */
export function vaultPaths(directory) {
  return {
    database: join(directory, "accounts.sqlite"),
    key: join(directory, "vault-key.json"),
    marker: join(directory, "vault-initialized"),
    recovery: join(directory, "accounts.migration.sqlite"),
  };
}

/** @param {string} path */
export function databaseKind(path) {
  if (!existsSync(path)) return "missing";
  const file = openSync(path, "r");
  try {
    const header = Buffer.alloc(16);
    const count = readSync(file, header, 0, header.length, 0);
    if (count === 0) return "empty";
    return header.equals(Buffer.from("SQLite format 3\0")) ? "legacy" : "protected";
  } finally {
    closeSync(file);
  }
}
