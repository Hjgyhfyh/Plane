const notificationText = {
  ru: { title: "Новое событие входа", body: "Plane" },
  en: { title: "New sign-in event", body: "Plane" },
  es: { title: "Nuevo evento de inicio de sesión", body: "Plane" },
  "zh-CN": { title: "新的登录事件", body: "Plane" },
};

export const loginNotificationLocales = Object.freeze(Object.keys(notificationText));
const accountPattern = /^\d{1,20}$/;
const seenLimit = 1_000;

export function loginNotification(locale) {
  const selected = typeof locale === "string" && Object.hasOwn(notificationText, locale) ? locale : "ru";
  return { ...notificationText[selected] };
}

/**
 * @param {{ isEnabled?: () => boolean, show?: (payload: { title: string, body: string }) => boolean }} [options]
 */
export function createLoginWatcher(options = {}) {
  const { isEnabled = () => true, show = () => true } = options;
  let active = null;
  let nextToken = 1;
  const seen = new Set();

  return {
    start(accountId, locale) {
      const account = String(accountId ?? "");
      if (!accountPattern.test(account)) {
        active = null;
        return null;
      }
      const selected = typeof locale === "string" && Object.hasOwn(notificationText, locale) ? locale : "ru";
      active = { accountId: account, locale: selected, token: nextToken++ };
      return active.token;
    },
    stop(token) {
      if (!active) return;
      if (token === undefined || token === active.token) active = null;
    },
    notify(accountId, id) {
      if (!active || typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return false;
      if (String(accountId ?? "") !== active.accountId) return false;
      const key = `${active.accountId}:${id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      if (seen.size > seenLimit) seen.delete(seen.values().next().value);
      if (!isEnabled()) return false;
      return show(loginNotification(active.locale)) === true;
    },
  };
}
