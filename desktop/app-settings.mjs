import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const autoStartArg = "--autostart";
export const defaultAppSettings = Object.freeze({
  trayEnabled: false,
  autoStart: false,
  loginNotifications: false,
  copyLoginCode: false,
});

export function normalizeAppSettings(input) {
  const settings = { ...defaultAppSettings };
  if (input && typeof input === "object" && !Array.isArray(input)) {
    for (const key of Object.keys(settings)) {
      if (typeof input[key] === "boolean") settings[key] = input[key];
    }
  }
  return settings;
}

export function loadAppSettings(file) {
  try {
    return normalizeAppSettings(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return { ...defaultAppSettings };
  }
}

export function saveAppSettings(file, settings) {
  const normalized = normalizeAppSettings(settings);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(normalized, null, 2) + "\n", { mode: 0o600 });
    renameSync(temporary, file);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // Keep the original error.
    }
    throw error;
  }
  return normalized;
}

export function isAutoStartLaunch(argv) {
  return Array.isArray(argv) && argv.includes(autoStartArg);
}

/**
 * @param {boolean} enabled
 * @param {{ platform?: string, executablePath?: string, setLoginItemSettings?: (options: any) => void }} [options]
 */
export function applyAutoStart(enabled, options = {}) {
  const { platform = process.platform, executablePath = process.execPath, setLoginItemSettings } = options;
  if (platform !== "win32" || typeof setLoginItemSettings !== "function") return false;
  try {
    setLoginItemSettings(enabled
      ? { openAtLogin: true, path: executablePath, args: [autoStartArg], enabled: true }
      : { openAtLogin: false, path: executablePath, args: [autoStartArg] });
    return true;
  } catch {
    return false;
  }
}
