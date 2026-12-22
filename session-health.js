const inactiveReasons = {
  SESSION_REVOKED: "Сессия отозвана в Telegram.",
  SESSION_EXPIRED: "Срок действия сессии истёк.",
  AUTH_KEY_UNREGISTERED: "Telegram больше не распознаёт ключ этой сессии.",
  AUTH_KEY_INVALID: "Telegram считает ключ сессии недействительным.",
  AUTH_KEY_DUPLICATED: "Telegram аннулировал ключ сессии из-за одновременного использования.",
  USER_DEACTIVATED: "Аккаунт удалён или деактивирован в Telegram.",
  USER_DEACTIVATED_BAN: "Аккаунт заблокирован Telegram.",
};

export function inactiveSession(error) {
  const text = error?.text || error?.message || "";
  const code = text.match(/\b(?:SESSION_REVOKED|SESSION_EXPIRED|AUTH_KEY_UNREGISTERED|AUTH_KEY_INVALID|AUTH_KEY_DUPLICATED|USER_DEACTIVATED(?:_BAN)?)\b/)?.[0];
  return code ? { state: "inactive", code, reason: inactiveReasons[code] } : null;
}

export function sessionNeedsCheck(health, now = Date.now()) {
  if (!health) return true;
  if (health.state === "inactive") return false;
  const interval = health.state === "active" ? 5 * 60_000 : 60_000;
  return now - health.checkedAt >= interval;
}
