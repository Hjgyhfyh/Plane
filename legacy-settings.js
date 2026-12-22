import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

const legacyProxySetting = /^[ \t]*(?:export[ \t]+)?PLANE_TELEGRAM_PROXY[ \t]*=[^\r\n]*(?:\r?\n|$)/gm;

export function removeLegacyProxySetting(file) {
  if (!existsSync(file)) return false;
  const text = readFileSync(file, "utf8");
  const updated = text.replace(legacyProxySetting, "");
  if (updated === text) return false;
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, updated, { flag: "wx", mode: 0o600, flush: true });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
  return true;
}
