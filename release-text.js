/**
 * @typedef {{
 *   title: string, available: string, close: string, check: string, checking: string, current: string,
 *   newest: string, noUpdate: string, lastCheck: string, never: string, open: string, history: string,
 *   noNotes: string, unavailable: string, limited: string, timeout: string, invalid: string, openError: string,
 * }} ReleaseText
 */

/** @type {Record<string, ReleaseText>} */
export const releaseText = {
  ru: {
    title: "Обновления Plane", available: "Доступно обновление", close: "Закрыть", check: "Проверить обновления",
    checking: "Проверяем обновления…", current: "Текущая версия", newest: "Доступная версия",
    noUpdate: "Новой версии нет", lastCheck: "Последняя успешная проверка", never: "Ещё не проверяли",
    open: "Открыть GitHub Releases", history: "История версий", noNotes: "Описание изменений отсутствует.",
    unavailable: "Не удалось связаться с GitHub. Попробуйте позже.", limited: "GitHub временно ограничил запросы. Попробуйте позже.",
    timeout: "GitHub не ответил вовремя. Попробуйте позже.", invalid: "Не удалось прочитать список версий GitHub.",
    openError: "Не удалось открыть GitHub Releases в браузере.",
  },
  en: {
    title: "Plane updates", available: "Update available", close: "Close", check: "Check for updates",
    checking: "Checking for updates…", current: "Current version", newest: "Available version",
    noUpdate: "No new version", lastCheck: "Last successful check", never: "Never checked",
    open: "Open GitHub Releases", history: "Version history", noNotes: "No release notes are available.",
    unavailable: "Could not reach GitHub. Try again later.", limited: "GitHub has limited requests. Try again later.",
    timeout: "GitHub did not respond in time. Try again later.", invalid: "Could not read the GitHub release list.",
    openError: "Could not open GitHub Releases in the browser.",
  },
  es: {
    title: "Actualizaciones de Plane", available: "Actualización disponible", close: "Cerrar", check: "Buscar actualizaciones",
    checking: "Buscando actualizaciones…", current: "Versión actual", newest: "Versión disponible",
    noUpdate: "No hay una versión nueva", lastCheck: "Última comprobación correcta", never: "Sin comprobar",
    open: "Abrir GitHub Releases", history: "Historial de versiones", noNotes: "No hay notas de la versión.",
    unavailable: "No se pudo contactar con GitHub. Inténtalo más tarde.",
    limited: "GitHub ha limitado las solicitudes. Inténtalo más tarde.",
    timeout: "GitHub no respondió a tiempo. Inténtalo más tarde.", invalid: "No se pudo leer la lista de versiones de GitHub.",
    openError: "No se pudo abrir GitHub Releases en el navegador.",
  },
  "zh-CN": {
    title: "Plane 更新", available: "有可用更新", close: "关闭", check: "检查更新", checking: "正在检查更新…",
    current: "当前版本", newest: "可用版本", noUpdate: "没有新版本", lastCheck: "上次成功检查", never: "尚未检查",
    open: "打开 GitHub Releases", history: "版本历史", noNotes: "没有发行说明。",
    unavailable: "无法连接 GitHub，请稍后重试。", limited: "GitHub 暂时限制了请求，请稍后重试。",
    timeout: "GitHub 响应超时，请稍后重试。", invalid: "无法读取 GitHub 版本列表。",
    openError: "无法在浏览器中打开 GitHub Releases。",
  },
};
