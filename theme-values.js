export const THEMES = Object.freeze(["mono", "violet"]);
export const DEFAULT_THEME = "mono";

export function validTheme(value) {
  return typeof value === "string" && THEMES.includes(value);
}
