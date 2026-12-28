/**
 * Validation and safe status helpers for Telegram two-step verification (2FA).
 * Passwords are never stored or logged: the module only validates input and
 * converts the account.getPassword response into the shape used by the UI.
 */

export const twoFactorLimits = Object.freeze({
  minPasswordLength: 8,
  maxPasswordBytes: 256,
  maxCurrentPasswordBytes: 1024,
  maxHintLength: 64,
});

/**
 * @typedef {{ action: "enable", password: string, hint: string }
 *   | { action: "change", password: string, currentPassword: string, hint: string }
 *   | { action: "remove", currentPassword: string }} TwoFactorRequest
 * @typedef {{ enabled: boolean, hint: string, hasRecovery: boolean }} TwoFactorStatus
 * @typedef {{ ok: boolean, code?: string, params?: Record<string, number>, value?: TwoFactorRequest }} TwoFactorParseResult
 */

const encoder = new TextEncoder();
/** @param {string} value */
const byteLength = (value) => encoder.encode(value).length;

/**
 * @param {any} password
 * @returns {TwoFactorStatus}
 */
export function twoFactorStatusFrom(password) {
  return {
    enabled: Boolean(password?.hasPassword),
    hint: typeof password?.hint === "string" ? password.hint : "",
    hasRecovery: Boolean(password?.hasRecovery),
  };
}

/**
 * @param {unknown} body
 * @returns {TwoFactorParseResult}
 */
export function parseTwoFactorRequest(body) {
  const value = body && typeof body === "object" && !Array.isArray(body)
    ? /** @type {Record<string, unknown>} */ (body) : {};
  const action = value.action;
  if (action !== "enable" && action !== "change" && action !== "remove") {
    return { ok: false, code: "TWO_FACTOR_ACTION_INVALID" };
  }
  const currentPassword = value.currentPassword;
  if (action !== "enable") {
    if (typeof currentPassword !== "string" || currentPassword.length === 0) {
      return { ok: false, code: "PASSWORD_INPUT_REQUIRED" };
    }
    if (byteLength(currentPassword) > twoFactorLimits.maxCurrentPasswordBytes) {
      return { ok: false, code: "PASSWORD_TOO_LONG", params: { max: twoFactorLimits.maxCurrentPasswordBytes } };
    }
  }
  if (action === "remove") return { ok: true, value: { action: "remove", currentPassword: /** @type {string} */ (currentPassword) } };
  const password = value.password;
  if (typeof password !== "string" || password.length === 0) return { ok: false, code: "TWO_FACTOR_PASSWORD_REQUIRED" };
  if ([...password].length < twoFactorLimits.minPasswordLength) {
    return { ok: false, code: "TWO_FACTOR_PASSWORD_SHORT", params: { min: twoFactorLimits.minPasswordLength } };
  }
  if (byteLength(password) > twoFactorLimits.maxPasswordBytes) {
    return { ok: false, code: "TWO_FACTOR_PASSWORD_LONG", params: { max: twoFactorLimits.maxPasswordBytes } };
  }
  const rawHint = value.hint;
  if (rawHint !== undefined && rawHint !== null && typeof rawHint !== "string") {
    return { ok: false, code: "TWO_FACTOR_HINT_INVALID" };
  }
  const hint = typeof rawHint === "string" ? rawHint.trim() : "";
  if ([...hint].length > twoFactorLimits.maxHintLength) {
    return { ok: false, code: "TWO_FACTOR_HINT_LONG", params: { max: twoFactorLimits.maxHintLength } };
  }
  if (action === "enable") return { ok: true, value: { action: "enable", password, hint } };
  return { ok: true, value: { action: "change", password, currentPassword: /** @type {string} */ (currentPassword), hint } };
}
