import { validLanguage } from "./language.js";

/**
 * Persist the chosen locale before changing the interface language.
 * A rejected save never reports a new locale and never applies the new language.
 * @param {unknown} next
 * @param {{
 *   current: string,
 *   saving: boolean,
 *   save: (locale: string) => Promise<unknown>,
 *   change: (locale: string) => void,
 *   apply: (locale: string) => Promise<unknown>,
 * }} options
 * @returns {Promise<"changed" | "failed" | "ignored">}
 */
export async function changeLanguage(next, { current, saving, save, change, apply }) {
  if (saving || typeof next !== "string" || !validLanguage(next) || next === current) return "ignored";
  try {
    await save(next);
  } catch {
    return "failed";
  }
  change(next);
  try {
    await apply(next);
  } catch {
    // The preference is already stored and the next render applies the new locale.
  }
  return "changed";
}
