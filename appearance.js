import { DEFAULT_THEME, validTheme } from "./theme-values.js";

export function currentTheme() {
  const value = document.documentElement.dataset.theme;
  return validTheme(value) ? value : DEFAULT_THEME;
}

export function applyTheme(theme) {
  const next = validTheme(theme) ? theme : DEFAULT_THEME;
  document.documentElement.dataset.theme = next;
  return next;
}

/** Persists the choice in the local app settings file through the desktop bridge or the dev server API. */
export async function persistTheme(theme) {
  if (!validTheme(theme)) throw new Error("Unsupported appearance theme.");
  if (window.planeDesktop?.setTheme) {
    const result = await window.planeDesktop.setTheme(theme);
    if (!result?.ok) throw new Error("Could not save the theme.");
    return result.theme;
  }
  const response = await fetch("/api/preferences/theme", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ theme }),
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error("Could not save the theme.");
  return theme;
}
