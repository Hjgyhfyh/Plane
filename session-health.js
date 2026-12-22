export function inactiveSession(error) {
  const text = [error?.code, error?.text, error?.message].filter(Boolean).join(" ");
  const code = text.match(/\b(?:SESSION_REVOKED|SESSION_EXPIRED|AUTH_KEY_UNREGISTERED|AUTH_KEY_INVALID|AUTH_KEY_DUPLICATED|USER_DEACTIVATED(?:_BAN)?)\b/)?.[0];
  return code ? { state: "inactive", code, reason: code } : null;
}
