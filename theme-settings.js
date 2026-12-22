import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_THEME, THEMES, validTheme } from "./theme-values.js";

export { DEFAULT_THEME, THEMES, validTheme };
export const THEME_SETTINGS_FILE = "app-settings.json";
const WINDOW_COLORS = Object.freeze({ mono: "#121212", violet: "#11121e" });

export function themeSettingsFile(directory) {
  return join(directory, THEME_SETTINGS_FILE);
}

export function windowBackgroundColor(theme) {
  return WINDOW_COLORS[validTheme(theme) ? theme : DEFAULT_THEME];
}

/** Reads only the whitelisted theme identifier; a missing or damaged file means the monochrome default. */
export function readTheme(directory) {
  try {
    const parsed = JSON.parse(readFileSync(themeSettingsFile(directory), "utf8"));
    return validTheme(parsed?.theme) ? parsed.theme : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

/** Writes the single whitelisted choice atomically; throws when the local file cannot be stored. */
export function writeTheme(directory, theme) {
  if (!validTheme(theme)) throw new Error("Unsupported appearance theme.");
  mkdirSync(directory, { recursive: true });
  const file = themeSettingsFile(directory);
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify({ theme }), { encoding: "utf8", mode: 0o600 });
    renameSync(temporary, file);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // Ignore cleanup failure; the original write error is reported.
    }
    throw error;
  }
}
