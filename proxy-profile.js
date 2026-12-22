const maxProxyLength = 4096;
const allowedSchemes = new Set(["socks4:", "socks5:", "http:", "https:", "tg:"]);
const telegramHosts = new Set(["t.me", "telegram.me", "www.t.me"]);

export class ProxyProfileError extends Error {
  constructor(message, code = "PROXY_INVALID") {
    super(message);
    this.name = "ProxyProfileError";
    this.code = code;
  }
}

function fail(message, code = "PROXY_INVALID") {
  throw new ProxyProfileError(message, code);
}

function decodeCredential(value, label) {
  if (!value) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    fail(`Поле «${label}» в адресе прокси закодировано неверно.`);
  }
}

function defaultPort(protocol) {
  if (protocol === "socks4" || protocol === "socks5") return 1080;
  if (protocol === "http") return 80;
  if (protocol === "https") return 443;
  return null;
}

function parsePort(value, protocol) {
  if (value === undefined || value === null || value === "") return defaultPort(protocol);
  const text = String(value);
  if (!/^\d{1,5}$/.test(text)) fail("Укажите порт прокси от 1 до 65535.");
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail("Укажите порт прокси от 1 до 65535.");
  return port;
}

function formatHost(host) {
  if (host.includes(":") && !host.startsWith("[")) return `[${host}]`;
  return host;
}

function maskProfile(protocol, host, port, hasCredentials) {
  if (protocol === "mtproxy") return `mtproxy://${formatHost(host)}:${port}/***`;
  return `${protocol}://${hasCredentials ? "***@" : ""}${host}:${port}`;
}

function parseMtProxy(parsed, url) {
  const server = parsed.searchParams.get("server");
  const portText = parsed.searchParams.get("port");
  const secret = parsed.searchParams.get("secret");
  if (!server || !portText || !secret) {
    fail("Ссылка MTProxy должна содержать server, port и secret.");
  }
  if (/[\s\u0000-\u001f\u007f]/.test(server) || /[\s\u0000-\u001f\u007f]/.test(secret)) {
    fail("Ссылка MTProxy содержит недопустимые символы.");
  }
  if (!/^\d{1,5}$/.test(portText)) fail("Укажите порт прокси от 1 до 65535.");
  const port = parsePort(portText, "mtproxy");
  if (server.length > 255 || secret.length > 512) fail("Ссылка MTProxy слишком длинная.");
  return {
    url,
    protocol: "mtproxy",
    host: server,
    port,
    username: undefined,
    password: undefined,
    secret,
    hasCredentials: false,
    masked: maskProfile("mtproxy", server, port, false),
    warning: null,
  };
}

export function parseProxyUrl(input) {
  if (typeof input !== "string") fail("Укажите адрес прокси одной строкой.");
  const url = input.trim();
  if (!url) fail("Вставьте адрес прокси.");
  if (url.length > maxProxyLength) fail("Адрес прокси слишком длинный.");
  if (/[\s\u0000-\u001f\u007f]/.test(url)) fail("Адрес прокси содержит пробелы или недопустимые символы.");

  const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url);
  const scheme = schemeMatch ? schemeMatch[1].toLowerCase() + ":" : null;
  if (!scheme) {
    fail("Укажите протокол прокси: socks4://, socks5://, http://, https:// или ссылку MTProxy.");
  }
  if (!allowedSchemes.has(scheme)) {
    if (scheme === "vless:") {
      fail("VLESS не поддерживается встроенным транспортом Plane. Доступны SOCKS4/5, HTTP/HTTPS и MTProxy.", "PROXY_UNSUPPORTED");
    }
    fail("Этот протокол прокси не поддерживается встроенным транспортом Plane. Доступны SOCKS4/5, HTTP/HTTPS и MTProxy.", "PROXY_UNSUPPORTED");
  }

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    fail("Не удалось разобрать адрес прокси. Проверьте формат и порт.");
  }

  const hostLower = parsed.hostname.toLowerCase();
  const isMtProxy = (parsed.protocol === "tg:" && hostLower === "proxy") ||
    (["http:", "https:"].includes(parsed.protocol) && telegramHosts.has(hostLower) && parsed.pathname === "/proxy");
  if (isMtProxy) return parseMtProxy(parsed, url);
  if (parsed.protocol === "tg:" || (["http:", "https:"].includes(parsed.protocol) && telegramHosts.has(hostLower))) {
    fail("Ссылка MTProxy должна быть вида https://t.me/proxy?server=...&port=...&secret=...");
  }

  const protocol = parsed.protocol.slice(0, -1);
  if (!["socks4", "socks5", "http", "https"].includes(protocol)) {
    fail("Этот протокол прокси не поддерживается встроенным транспортом Plane.", "PROXY_UNSUPPORTED");
  }
  if (!parsed.hostname) fail("Укажите адрес сервера прокси.");
  if (parsed.pathname !== "/" && parsed.pathname !== "") {
    fail("Адрес прокси не должен содержать путь.");
  }
  if (parsed.search || parsed.hash) fail("Адрес прокси не должен содержать параметры или якорь.");

  const port = parsePort(parsed.port, protocol);
  if (!port) fail("Укажите порт прокси от 1 до 65535.");
  const username = decodeCredential(parsed.username, "Имя пользователя");
  const password = decodeCredential(parsed.password, "Пароль");
  if (protocol === "socks5" && (username !== undefined || password !== undefined) &&
      (username === undefined || password === undefined)) {
    fail("Для SOCKS5 укажите и имя пользователя, и пароль прокси.");
  }
  if (protocol === "socks5" && username !== undefined &&
      (Buffer.byteLength(username) > 255 || Buffer.byteLength(password) > 255)) {
    fail("Имя пользователя или пароль SOCKS5 длиннее 255 байт.");
  }
  if (protocol === "socks4" && username !== undefined && Buffer.byteLength(username) > 255) {
    fail("Имя пользователя SOCKS4 длиннее 255 байт.");
  }
  if ((username !== undefined && username.length > 1024) || (password !== undefined && password.length > 1024)) {
    fail("Имя пользователя или пароль прокси слишком длинные.");
  }

  const hasCredentials = username !== undefined || password !== undefined;
  const warning = protocol === "http"
    ? "HTTP-прокси без TLS не шифрует соединение с прокси, включая логин и пароль. Используйте HTTPS или SOCKS5."
    : null;
  return {
    url,
    protocol,
    host: parsed.hostname,
    port,
    username,
    password,
    secret: undefined,
    hasCredentials,
    masked: maskProfile(protocol, parsed.hostname, port, hasCredentials),
    warning,
  };
}

export function publicProxyView(profile) {
  if (!profile) {
    return {
      mode: "direct", protocol: "direct", configured: false, valid: true,
      masked: null, warning: null, host: null, port: null, secure: true,
    };
  }
  return {
    mode: "proxy",
    protocol: profile.protocol,
    configured: true,
    valid: true,
    masked: profile.masked,
    warning: profile.warning,
    host: profile.host,
    port: profile.port,
    secure: profile.protocol !== "http",
  };
}

export function invalidProxyView(code = "PROXY_INVALID", params = {}) {
  const stableCode = typeof code === "string" && code ? code : "PROXY_INVALID";
  return {
    mode: "proxy", protocol: null, configured: true, valid: false,
    masked: null, warning: null, host: null, port: null, secure: false,
    error: stableCode, code: stableCode, params: params && typeof params === "object" ? params : {},
  };
}

export function redactProxyText(text, profile) {
  let result = String(text ?? "");
  const secrets = [
    profile?.url, profile?.password, profile?.username, profile?.secret,
    profile?.password && encodeURIComponent(profile.password),
    profile?.username && encodeURIComponent(profile.username),
  ].filter((value) => typeof value === "string" && value.length >= 3);
  for (const secret of secrets.sort((a, b) => b.length - a.length)) result = result.split(secret).join("***");
  return result.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, "***");
}
