export const loginServiceId = 777000;
export const loginHistoryWindow = 7 * 24 * 60 * 60_000;
const codeDisplayWindow = 10 * 60_000;

const codeHeadings = [
  /^(?:your\s+)?(?:telegram\s+)?(?:login|sign[ -]?in)\s+code\s*[:：]/iu,
  /^(?:ваш\s+)?код\s+(?:для\s+)?входа(?:\s+в\s+(?:telegram|телеграм|аккаунт(?:\s+telegram)?))?\s*[:：]/iu,
  /^(?:(?:tu|su)\s+)?código\s+de\s+(?:inicio\s+de\s+sesión|acceso)(?:\s+(?:en|a|de)\s+telegram)?\s*[:：]/iu,
  /^(?:您的|你的)?\s*(?:telegram\s*)?登录(?:验证码|代码|码)\s*[:：]/iu,
];

const noticeHeadings = {
  new_login: /^(?:new login(?:\s+(?:from|to|on)\s+[^.!:。！：\r\n]*)?|новый вход(?:\s+в\s+[^.!:。！：\r\n]*)?|вход(?:\s+в\s+аккаунт)?\s+с\s+нового\s+устройства|nuevo inicio de sesión(?:\s+(?:en|desde|de)\s+[^.!:。！：\r\n]*)?|新(?:的)?(?:设备)?登录(?:提醒)?)(?=$|[.!:。！：\r\n])/iu,
  settings_changed: /^(?:two-step verification (?:settings )?(?:(?:was|were|has been|have been)\s+)?(?:changed|updated)|(?:настройк(?:и|а)\s+)?двухэтапн(?:ой|ая)\s+проверк(?:и|а)(?:\s+были)?\s+изменен[аы]|se\s+(?:(?:cambió|actualizó)|(?:ha|han)\s+(?:cambiado|actualizado))\s+(?:la\s+)?(?:configuración\s+de\s+)?(?:la\s+)?verificación\s+en\s+dos\s+pasos|(?:la\s+)?verificación\s+en\s+dos\s+pasos\s+(?:(?:fue|se)\s+)?(?:actualizada|cambiada)|两步验证(?:设置|配置)?已(?:更改|更新|变更|修改))(?=$|[.!:。！：\r\n])/iu,
};

const codeToken = /^[\t\p{Zs}]*([0-9](?:-?[0-9]){4,6})(?=$|[\t\p{Zs}]*(?:[\r\n]|[.!。！](?=$|\s|\p{L})))/u;
const historyLimit = 100;

/** @typedef {import("./types/contracts.js").LoginEvent} LoginEvent */

/** @param {unknown} value */
export function messageId(value) {
  return Number.isInteger(value) && /** @type {number} */ (value) > 0 && /** @type {number} */ (value) <= 0x7fffffff;
}

/** @param {any} peer */
function fromLoginService(peer) {
  return peer?._ === "peerUser" && peer.userId === loginServiceId;
}

/** @param {any} raw @param {number} now @returns {LoginEvent | null} */
export function recognizeLoginEvent(raw, now) {
  if (raw?._ !== "message" || raw.out || raw.fwdFrom || (raw.media && raw.media._ !== "messageMediaEmpty") ||
      !fromLoginService(raw.peerId) || (raw.fromId && !fromLoginService(raw.fromId)) ||
      !messageId(raw.id) || !Number.isInteger(raw.date) || typeof raw.message !== "string") return null;

  // Use the protocol timestamp. Dates, locations, and other numbers in the message are untrusted text.
  const receivedAt = raw.date * 1_000;
  if (receivedAt <= 0 || receivedAt < now - loginHistoryWindow || receivedAt > now + 60_000) return null;
  const text = raw.message.trim().normalize("NFC").replace(/[０-９]/g, (/** @type {string} */ digit) =>
    String(digit.charCodeAt(0) - 0xff10));
  for (const prefix of codeHeadings) {
    const heading = prefix.exec(text);
    if (!heading) continue;
    const rest = text.slice(heading[0].length);
    const match = codeToken.exec(rest);
    if (!match) return null;
    /** @type {string[]} */
    const numbers = rest.slice(match[0].length).match(/[0-9][0-9-]*/g) ?? [];
    if (numbers.some((number) => /^[0-9]{5,7}$/.test(number.replaceAll("-", "")))) return null;
    return { id: raw.id, type: "login_code", receivedAt, code: match[1].replace(/-/g, "") };
  }
  /** @type {[LoginEvent["type"], RegExp][]} */
  const notices = /** @type {any} */ (Object.entries(noticeHeadings));
  for (const [type, pattern] of notices) {
    if (pattern.test(text)) return { id: raw.id, type, receivedAt };
  }
  return null;
}

/** @param {{ type: string, receivedAt: number }} event @param {number} now */
export function canRevealLoginCode(event, now) {
  return event.type === "login_code" && event.receivedAt + codeDisplayWindow > now;
}

/** @param {Iterable<unknown>} rows @param {number} now @returns {LoginEvent[]} */
export function trimLoginHistory(rows, now) {
  const events = new Map();
  for (const row of rows) {
    const { type, receivedAt } = /** @type {{ type?: unknown, receivedAt?: unknown } | null | undefined} */ (row) ?? {};
    if (typeof type !== "string" || (type !== "login_code" && !Object.hasOwn(noticeHeadings, type)) ||
      !Number.isInteger(receivedAt) || /** @type {number} */ (receivedAt) <= now - loginHistoryWindow ||
      /** @type {number} */ (receivedAt) <= 0 || /** @type {number} */ (receivedAt) > now + 60_000) continue;
    events.set(`${receivedAt}/${type}`, { type, receivedAt });
  }
  return /** @type {LoginEvent[]} */ ([...events.values()]).sort((a, b) => b.receivedAt - a.receivedAt).slice(0, historyLimit);
}
