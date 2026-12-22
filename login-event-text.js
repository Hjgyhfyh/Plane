/** @typedef {import("./types/contracts.js").LoginText} LoginEventText */

// The templates are the single source for both the legacy helper functions and
// the i18next resources (see i18n.js). Keys use {{...}} interpolation.
/** @type {Record<string, Omit<LoginEventText, "received" | "pausedUntil"> & { received: string, pausedUntil: string }>} */
export const loginEventTemplates = {
  ru: {
    tab: "Коды входа", group: "Раздел аккаунта", profile: "Профиль", list: "События входа",
    start: "Начать проверку", stop: "Остановить проверку", waiting: "Ждём события входа…", empty: "Событий пока нет.",
    instructions: "Проверяйте события входа на своём аккаунте.", hidden: "Проверка остановлена при скрытии окна.",
    login_code: "Код входа", new_login: "Новый вход", settings_changed: "Настройки входа изменены",
    show: "Показать код", hide: "Скрыть код", showing: "Получаем код…", received: "Получено {{age}}",
    copyCode: "Копировать код", copied: "Код скопирован",
    desktopOnly: "Краткий показ кодов доступен в Plane для Windows.",
    protectionError: "Защита окна недоступна. Показывать коды нельзя.",
    paused: "Telegram приостановил запросы.", pausedUntil: "Telegram приостановил запросы до {{date}}.",
    inactive: "Сессия неактивна. Войдите заново.", missing: "Этот код больше недоступен в Plane.",
    failed: "Не удалось получить события входа. Проверка остановлена.",
    history: "Локальная история входов", historyOptIn: "Сохранять историю", historyEmpty: "История пуста.",
    historyInfo: "До 100 событий за 7 дней для этого аккаунта. Хранятся только время и тип. Отключение очищает историю аккаунта.",
    historyError: "Не удалось открыть или изменить локальную историю.",
  },
  en: {
    tab: "Sign-in events", group: "Account section", profile: "Profile", list: "Sign-in events",
    start: "Start checking", stop: "Stop checking", waiting: "Waiting for sign-in events…", empty: "No sign-in events yet.",
    instructions: "Check sign-in events for your own account.", hidden: "Checking stopped when the window was hidden.",
    login_code: "Sign-in code", new_login: "New sign-in", settings_changed: "Sign-in settings changed",
    show: "Show code", hide: "Hide code", showing: "Retrieving code…", received: "Received {{age}}",
    copyCode: "Copy code", copied: "Code copied",
    desktopOnly: "Codes can be shown briefly in Plane for Windows.",
    protectionError: "Window protection is unavailable. Codes cannot be shown.",
    paused: "Telegram has paused requests.", pausedUntil: "Telegram has paused requests until {{date}}.",
    inactive: "The session is inactive. Sign in again.", missing: "This code is no longer available in Plane.",
    failed: "Sign-in events could not be retrieved. Checking stopped.",
    history: "Local sign-in history", historyOptIn: "Keep history", historyEmpty: "The history is empty.",
    historyInfo: "Up to 100 events over 7 days for this account. Only time and type are stored. Turning history off clears this account's history.",
    historyError: "Could not open or change the local history.",
  },
  es: {
    tab: "Eventos de inicio de sesión", group: "Sección de la cuenta", profile: "Perfil", list: "Eventos de inicio de sesión",
    start: "Iniciar comprobación", stop: "Detener comprobación", waiting: "Esperando eventos de inicio de sesión…",
    empty: "Aún no hay eventos de inicio de sesión.", instructions: "Consulta los eventos de inicio de sesión de tu propia cuenta.",
    hidden: "La comprobación se detuvo al ocultar la ventana.", login_code: "Código de inicio de sesión",
    new_login: "Nuevo inicio de sesión", settings_changed: "Se cambió la configuración de inicio de sesión",
    show: "Mostrar código", hide: "Ocultar código", showing: "Obteniendo el código…", received: "Recibido {{age}}",
    copyCode: "Copiar código", copied: "Código copiado",
    desktopOnly: "Puedes mostrar los códigos brevemente en Plane para Windows.",
    protectionError: "La protección de la ventana no está disponible. No se pueden mostrar los códigos.",
    paused: "Telegram ha pausado las solicitudes.", pausedUntil: "Telegram ha pausado las solicitudes hasta el {{date}}.",
    inactive: "La sesión está inactiva. Vuelve a iniciar sesión.", missing: "Este código ya no está disponible en Plane.",
    failed: "No se pudieron consultar los eventos de inicio de sesión. Se detuvo la comprobación.",
    history: "Historial local de inicios de sesión", historyOptIn: "Guardar el historial", historyEmpty: "El historial está vacío.",
    historyInfo: "Hasta 100 eventos en 7 días para esta cuenta. Solo se guardan la hora y el tipo. Al desactivarlo, se borra el historial de esta cuenta.",
    historyError: "No se pudo abrir o modificar el historial local.",
  },
  "zh-CN": {
    tab: "登录事件", group: "账号选项", profile: "资料", list: "登录事件", start: "开始检查", stop: "停止检查",
    waiting: "正在等待登录事件…", empty: "暂无登录事件。", instructions: "请仅查看您自己账号的登录事件。",
    hidden: "窗口隐藏时已停止检查。", login_code: "登录验证码", new_login: "新的登录", settings_changed: "登录设置已更改",
    show: "显示验证码", hide: "隐藏验证码", showing: "正在获取验证码…", received: "{{age}}收到",
    copyCode: "复制验证码", copied: "验证码已复制",
    desktopOnly: "可在 Windows 版 Plane 中短暂显示验证码。", protectionError: "窗口保护不可用，无法显示验证码。",
    paused: "Telegram 已暂停请求。", pausedUntil: "Telegram 已暂停请求，直到 {{date}}。",
    inactive: "会话已失效，请重新登录。", missing: "此验证码在 Plane 中已不可用。", failed: "无法获取登录事件，已停止检查。",
    history: "本地登录历史", historyOptIn: "保留历史记录", historyEmpty: "没有历史记录。",
    historyInfo: "保留该账号最近 7 天内最多 100 条事件，仅保存时间和类型。关闭后将清除该账号的记录。",
    historyError: "无法打开或更改本地历史记录。",
  },
};

/** @param {string} text @param {Record<string, unknown>} params */
const template = (text, params) => text.replace(/\{\{(\w+)\}\}/g, (match, name) =>
  name in params ? String(params[name]) : match);

/** @type {Record<string, LoginEventText>} */
export const loginEventText = Object.fromEntries(
  Object.entries(loginEventTemplates).map(([locale, values]) => [locale, {
    ...values,
    received: (/** @type {string} */ age) => template(values.received, { age }),
    pausedUntil: (/** @type {string} */ date) => template(values.pausedUntil, { date }),
  }]),
);

/**
 * @param {number} now
 * @param {number} receivedAt
 * @param {Intl.RelativeTimeFormat} relative
 */
export function loginEventAge(now, receivedAt, relative) {
  const seconds = Math.max(0, Math.floor((now - receivedAt) / 1_000));
  if (seconds < 60) return relative.format(-seconds, "second");
  if (seconds < 3_600) return relative.format(-Math.floor(seconds / 60), "minute");
  if (seconds < 86_400) return relative.format(-Math.floor(seconds / 3_600), "hour");
  return relative.format(-Math.floor(seconds / 86_400), "day");
}
