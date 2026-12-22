/**
 * Move the active item of the language menu for roving focus.
 * @param {string} key
 * @param {number} current
 * @param {number} count
 * @returns {number | null}
 */
export function menuIndexForKey(key, current, count) {
  if (!Number.isInteger(count) || count <= 0) return null;
  const index = Number.isInteger(current) && current >= 0 && current < count ? current : 0;
  if (key === "ArrowDown") return (index + 1) % count;
  if (key === "ArrowUp") return (index - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/**
 * Find the selected language in the menu; unknown values keep the first item.
 * @param {string} locale
 * @param {ReadonlyArray<{ locale: string }>} options
 * @returns {number}
 */
export function languageIndex(locale, options) {
  const index = options.findIndex((option) => option.locale === locale);
  return index < 0 ? 0 : index;
}

/**
 * Keys that open the menu from its trigger.
 * @param {string} key
 */
export function opensLanguageMenu(key) {
  return key === "ArrowDown" || key === "ArrowUp";
}
