import { connect as netConnect, isIP } from "node:net";
import tls from "node:tls";
import { parseProxyUrl } from "./proxy-profile.js";

export const telegramDestination = Object.freeze({ address: "149.154.167.51", port: 443 });

class ProxyTimeoutError extends Error {
  constructor() {
    super("proxy check timeout");
    this.name = "TimeoutError";
  }
}

class StageError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function createDeadline(signal, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new ProxyTimeoutError()), timeoutMs);
  timer.unref?.();
  const onAbort = () => controller.abort(signal?.reason ?? new Error("aborted"));
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    },
  };
}

const bareHost = (host) => host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
const isTimeout = (error) => error instanceof ProxyTimeoutError || error?.name === "TimeoutError";

function connectTcp(host, port, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const socket = netConnect({ host: bareHost(host), port });
    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
      socket.off("connect", onConnect);
      socket.off("error", onError);
    };
    const onAbort = () => {
      cleanup();
      socket.destroy();
      reject(signal.reason);
    };
    const onConnect = () => {
      cleanup();
      resolve(socket);
    };
    const onError = (error) => {
      cleanup();
      socket.destroy();
      reject(error);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    socket.once("connect", onConnect);
    socket.once("error", onError);
  });
}

function connectTls(socket, host, signal, tlsOptions) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const bare = bareHost(host);
    let tlsSocket;
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const onAbort = () => {
      cleanup();
      tlsSocket?.destroy();
      socket.destroy();
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      tlsSocket = tls.connect({
        ...tlsOptions,
        socket,
        ...(isIP(bare) === 0 ? { servername: bare } : {}),
      }, () => {
        cleanup();
        resolve(tlsSocket);
      });
    } catch (error) {
      cleanup();
      socket.destroy();
      reject(error);
      return;
    }
    tlsSocket.once("error", (error) => {
      cleanup();
      tlsSocket.destroy();
      socket.destroy();
      reject(error);
    });
  });
}

function writeAll(socket, data, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
      socket.off("error", onError);
    };
    const onAbort = () => {
      cleanup();
      reject(signal.reason);
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    socket.once("error", onError);
    socket.write(data, (error) => {
      if (error) {
        cleanup();
        reject(error);
      } else {
        cleanup();
        resolve(undefined);
      }
    });
  });
}

class SocketReader {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.ended = null;
    this.waiters = new Set();
    this.onData = (chunk) => {
      this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
      this.wake();
    };
    this.onEnd = () => {
      this.ended ??= new Error("connection closed");
      this.wake();
    };
    this.onClose = () => {
      this.ended ??= new Error("connection closed");
      this.wake();
    };
    this.onError = (error) => {
      this.ended ??= error;
      this.wake();
    };
    socket.on("data", this.onData);
    socket.on("end", this.onEnd);
    socket.on("close", this.onClose);
    socket.on("error", this.onError);
  }

  wake() {
    for (const wake of [...this.waiters]) wake();
  }

  wait(signal) {
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        cleanup();
        reject(signal.reason);
      };
      const wake = () => {
        cleanup();
        resolve(undefined);
      };
      const cleanup = () => {
        this.waiters.delete(wake);
        signal.removeEventListener("abort", onAbort);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.waiters.add(wake);
    });
  }

  async readExactly(length, signal) {
    while (this.buffer.length < length) {
      signal.throwIfAborted();
      if (this.ended) throw this.ended;
      await this.wait(signal);
    }
    const result = this.buffer.subarray(0, length);
    this.buffer = this.buffer.subarray(length);
    return result;
  }

  async readUntil(delimiter, maxLength, signal) {
    for (;;) {
      const index = this.buffer.indexOf(delimiter);
      if (index !== -1) {
        const end = index + delimiter.length;
        const result = this.buffer.subarray(0, end);
        this.buffer = this.buffer.subarray(end);
        return result;
      }
      if (this.buffer.length > maxLength) throw new StageError("PROXY_PROTOCOL_ERROR", "Порт прокси доступен, но ответ прокси слишком длинный.");
      signal.throwIfAborted();
      if (this.ended) throw this.ended;
      await this.wait(signal);
    }
  }

  close() {
    this.socket.off("data", this.onData);
    this.socket.off("end", this.onEnd);
    this.socket.off("close", this.onClose);
    this.socket.off("error", this.onError);
    for (const wake of [...this.waiters]) wake();
    this.waiters.clear();
  }
}

function ipv4Bytes(address) {
  const parts = address.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) throw new Error("invalid IPv4 address");
  const bytes = parts.map(Number);
  if (bytes.some((byte) => byte > 255)) throw new Error("invalid IPv4 address");
  return bytes;
}

function ipv6Bytes(address) {
  const text = address.split("%")[0];
  const parts = text.split("::");
  if (parts.length > 2) throw new Error("invalid IPv6 address");
  const parseGroups = (part) => {
    if (!part) return [];
    const groups = [];
    const pieces = part.split(":");
    for (let index = 0; index < pieces.length; index++) {
      const piece = pieces[index];
      if (piece.includes(".")) {
        if (index !== pieces.length - 1) throw new Error("invalid IPv6 address");
        const bytes = ipv4Bytes(piece);
        groups.push((bytes[0] << 8) | bytes[1], (bytes[2] << 8) | bytes[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(piece)) throw new Error("invalid IPv6 address");
        groups.push(parseInt(piece, 16));
      }
    }
    return groups;
  };
  const head = parseGroups(parts[0]);
  const tail = parts.length === 2 ? parseGroups(parts[1]) : [];
  let groups;
  if (parts.length === 2) {
    const missing = 8 - head.length - tail.length;
    if (missing < 1) throw new Error("invalid IPv6 address");
    groups = [...head, ...Array(missing).fill(0), ...tail];
  } else {
    groups = head;
  }
  if (groups.length !== 8) throw new Error("invalid IPv6 address");
  const bytes = Buffer.alloc(16);
  groups.forEach((group, index) => bytes.writeUInt16BE(group, index * 2));
  return bytes;
}

function portBytes(port) {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16BE(port);
  return bytes;
}

function socks5Target(address, port) {
  const version = isIP(address);
  if (version === 4) return Buffer.concat([Buffer.from([1]), Buffer.from(ipv4Bytes(address)), portBytes(port)]);
  if (version === 6) return Buffer.concat([Buffer.from([4]), ipv6Bytes(address), portBytes(port)]);
  const host = Buffer.from(address, "utf8");
  if (host.length > 255) throw new StageError("PROXY_PROTOCOL_ERROR", "Адрес Telegram для проверки слишком длинный.");
  return Buffer.concat([Buffer.from([3, host.length]), host, portBytes(port)]);
}

function targetHostHeader(target) {
  const host = target.address.includes(":") && !target.address.startsWith("[") ? `[${target.address}]` : target.address;
  return `${host}:${target.port}`;
}

async function socks5Handshake(socket, reader, profile, target, signal) {
  const hasAuth = profile.username !== undefined && profile.password !== undefined;
  await writeAll(socket, Buffer.from(hasAuth ? [5, 2, 0, 2] : [5, 1, 0]), signal);
  const greeting = await reader.readExactly(2, signal);
  if (greeting[0] !== 5) throw new StageError("PROXY_PROTOCOL_ERROR", "Порт прокси доступен, но прокси не поддерживает SOCKS5.");
  if (greeting[1] === 0xff) {
    throw new StageError(hasAuth ? "PROXY_AUTH_FAILED" : "PROXY_AUTH_FAILED",
      hasAuth ? "Прокси отклонил выбранный способ аутентификации." : "Прокси требует имя пользователя и пароль.");
  }
  if (greeting[1] === 0x02) {
    if (!hasAuth) throw new StageError("PROXY_AUTH_FAILED", "Прокси требует имя пользователя и пароль.");
    const user = Buffer.from(profile.username, "utf8");
    const password = Buffer.from(profile.password, "utf8");
    await writeAll(socket, Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([password.length]), password]), signal);
    const auth = await reader.readExactly(2, signal);
    if (auth[0] !== 1) throw new StageError("PROXY_PROTOCOL_ERROR", "Порт прокси доступен, но ответ проверки пароля не распознан.");
    if (auth[1] !== 0) throw new StageError("PROXY_AUTH_FAILED", "Прокси отклонил имя пользователя или пароль.");
  } else if (greeting[1] !== 0x00) {
    throw new StageError("PROXY_PROTOCOL_ERROR", "Порт прокси доступен, но прокси выбрал неподдерживаемый способ входа.");
  }
  await writeAll(socket, Buffer.concat([Buffer.from([5, 1, 0]), socks5Target(target.address, target.port)]), signal);
  const response = await reader.readExactly(4, signal);
  if (response[0] !== 5) throw new StageError("PROXY_PROTOCOL_ERROR", "Порт прокси доступен, но ответ SOCKS5 повреждён.");
  if (response[1] !== 0) {
    throw new StageError("PROXY_ROUTE_REFUSED", response[1] === 2
      ? "Прокси запретил подключение к Telegram."
      : "Прокси принял вход, но не открыл маршрут до Telegram.");
  }
  if (response[3] === 1) await reader.readExactly(6, signal);
  else if (response[3] === 4) await reader.readExactly(18, signal);
  else if (response[3] === 3) {
    const [length] = await reader.readExactly(1, signal);
    await reader.readExactly(length + 2, signal);
  } else throw new StageError("PROXY_PROTOCOL_ERROR", "Порт прокси доступен, но ответ SOCKS5 повреждён.");
}

async function socks4Handshake(socket, reader, profile, target, signal) {
  if (isIP(target.address) === 6) throw new StageError("PROXY_PROTOCOL_ERROR", "SOCKS4 не поддерживает проверку по адресу IPv6.");
  const user = Buffer.from(profile.username ?? "", "utf8");
  let address;
  let suffix = Buffer.alloc(0);
  if (isIP(target.address) === 4) {
    address = Buffer.from(ipv4Bytes(target.address));
  } else {
    address = Buffer.from([0, 0, 0, 42]);
    suffix = Buffer.from(target.address + "\0", "utf8");
  }
  const request = Buffer.concat([
    Buffer.from([4, 1]), portBytes(target.port), address, user, Buffer.from([0]), suffix,
  ]);
  await writeAll(socket, request, signal);
  const response = await reader.readExactly(8, signal);
  if (response[0] !== 0 && response[0] !== 4) throw new StageError("PROXY_PROTOCOL_ERROR", "Порт прокси доступен, но ответ SOCKS4 повреждён.");
  if (response[1] !== 90) {
    throw new StageError("PROXY_ROUTE_REFUSED", "Прокси принял вход, но не открыл маршрут до Telegram.");
  }
}

async function httpHandshake(socket, reader, profile, target, signal) {
  const lines = [
    `CONNECT ${targetHostHeader(target)} HTTP/1.1`,
    `Host: ${targetHostHeader(target)}`,
    "Proxy-Connection: Keep-Alive",
  ];
  if (profile.username !== undefined || profile.password !== undefined) {
    const token = Buffer.from(`${profile.username ?? ""}:${profile.password ?? ""}`, "utf8").toString("base64");
    lines.push(`Proxy-Authorization: Basic ${token}`);
  }
  await writeAll(socket, Buffer.from(lines.join("\r\n") + "\r\n\r\n", "utf8"), signal);
  const head = await reader.readUntil(Buffer.from("\r\n\r\n"), 16 * 1024, signal);
  const text = head.toString("latin1");
  const statusLine = text.slice(0, text.indexOf("\r\n"));
  const match = /^HTTP\/1\.[01] (\d{3})\b/i.exec(statusLine);
  if (!match) throw new StageError("PROXY_PROTOCOL_ERROR", "Порт прокси доступен, но прокси вернул некорректный HTTP-ответ.");
  const status = Number(match[1]);
  if (status === 200) return;
  if (status === 407) throw new StageError("PROXY_AUTH_FAILED", "Прокси отклонил имя пользователя или пароль.");
  if (status >= 400 && status < 600) {
    throw new StageError("PROXY_ROUTE_REFUSED", "Прокси принял подключение, но не открыл маршрут до Telegram.");
  }
  throw new StageError("PROXY_PROTOCOL_ERROR", "Порт прокси доступен, но прокси вернул неожиданный HTTP-ответ.");
}

function failed(protocol, code, message, fields = {}) {
  return {
    ok: false,
    status: "failed",
    protocol,
    portReachable: false,
    protocolNegotiated: false,
    telegramReachable: false,
    routeChecked: true,
    code,
    message,
    ...fields,
  };
}

function portFailure(profile, error) {
  if (isTimeout(error)) {
    return failed(profile.protocol, "PROXY_TIMEOUT", "Превышено время проверки прокси.");
  }
  const code = error?.code || "";
  if (code === "ECONNREFUSED") {
    return failed(profile.protocol, "PROXY_PORT_UNREACHABLE", "Порт прокси недоступен: соединение отклонено.");
  }
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
    return failed(profile.protocol, "PROXY_PORT_UNREACHABLE", "Не удалось найти сервер прокси.");
  }
  return failed(profile.protocol, "PROXY_PORT_UNREACHABLE", "Не удалось подключиться к порту прокси.");
}

function handshakeFailure(profile, phase, error) {
  if (error instanceof StageError) {
    return failed(profile.protocol, error.code, error.message, {
      portReachable: true,
      protocolNegotiated: error.code === "PROXY_ROUTE_REFUSED",
    });
  }
  if (isTimeout(error)) {
    return failed(profile.protocol, "PROXY_TIMEOUT", phase === "tls"
      ? "Порт прокси доступен, но HTTPS-прокси не ответил вовремя."
      : "Порт прокси доступен, но прокси не ответил вовремя.", {
      portReachable: true,
      protocolNegotiated: false,
    });
  }
  return failed(profile.protocol, "PROXY_PROTOCOL_ERROR", phase === "tls"
    ? "Порт прокси доступен, но защищённое соединение с HTTPS-прокси не установлено."
    : "Порт прокси доступен, но согласование протокола не удалось.", {
    portReachable: true,
    protocolNegotiated: false,
  });
}

async function checkDirect(target, signal) {
  let socket;
  try {
    socket = await connectTcp(target.address, target.port, signal);
  } catch (error) {
    const code = isTimeout(error) ? "PROXY_TIMEOUT" : "TELEGRAM_UNREACHABLE";
    const message = isTimeout(error)
      ? "Превышено время проверки подключения к Telegram."
      : "Не удалось подключиться к Telegram напрямую.";
    return failed("direct", code, message, { routeChecked: true });
  }
  socket.destroy();
  return {
    ok: true, status: "ok", protocol: "direct",
    portReachable: true, protocolNegotiated: true, telegramReachable: true,
    routeChecked: true, code: "OK", message: "Прямое подключение к Telegram доступно.",
  };
}

export async function checkProxyConnection(profileInput, options = {}) {
  const profile = typeof profileInput === "string" ? parseProxyUrl(profileInput) : profileInput;
  const target = options.target ?? telegramDestination;
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 8_000;
  const deadline = createDeadline(options.signal, timeoutMs);
  try {
    if (!profile) return await checkDirect(target, deadline.signal);
    const signal = deadline.signal;
    let socket;
    try {
      socket = await connectTcp(profile.host, profile.port, signal);
    } catch (error) {
      return portFailure(profile, error);
    }
    if (profile.protocol === "mtproxy") {
      socket.destroy();
      return {
        ok: true, status: "port-only", protocol: "mtproxy",
        portReachable: true, protocolNegotiated: null, telegramReachable: null,
        routeChecked: false, code: "PROXY_PORT_ONLY",
        message: "Порт MTProxy доступен. Маршрут до Telegram нельзя подтвердить без запроса к Telegram.",
      };
    }
    let current = socket;
    let reader;
    try {
      if (profile.protocol === "https") {
        try {
          current = await connectTls(socket, profile.host, signal, options.tlsOptions ?? {});
        } catch (error) {
          return handshakeFailure(profile, "tls", error);
        }
      }
      reader = new SocketReader(current);
      if (profile.protocol === "socks4") await socks4Handshake(current, reader, profile, target, signal);
      else if (profile.protocol === "socks5") await socks5Handshake(current, reader, profile, target, signal);
      else await httpHandshake(current, reader, profile, target, signal);
      return {
        ok: true, status: "ok", protocol: profile.protocol,
        portReachable: true, protocolNegotiated: true, telegramReachable: true,
        routeChecked: true, code: "OK",
        message: "Прокси доступен, маршрут до Telegram работает.",
      };
    } catch (error) {
      return handshakeFailure(profile, "handshake", error);
    } finally {
      reader?.close();
      current.destroy();
      socket.destroy();
    }
  } finally {
    deadline.dispose();
  }
}
