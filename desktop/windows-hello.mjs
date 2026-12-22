import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./windows-hello.ps1", import.meta.url));
const systemRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows";
const systemPowerShell = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const keyNamePattern = /^Plane Vault [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ciphertextLength = 256;

/**
 * @param {string} code
 * @param {string} message
 * @returns {Error & { code: string }}
 */
function helloError(code, message) {
  const error = /** @type {Error & { code: string }} */ (new Error(message));
  error.code = code;
  return error;
}

/** @param {unknown} value @param {number} length @returns {Buffer | null} */
/** @param {unknown} value @param {number} length @returns {Buffer | null} */
function decodeBase64(value, length) {
  if (typeof value !== "string") return null;
  const buffer = Buffer.from(value, "base64");
  if (buffer.length !== length || buffer.toString("base64") !== value) return null;
  return buffer;
}

/**
 * @param {string[]} args
 * @param {{ input?: string, timeout?: number }} [options]
 * @returns {Promise<any>}
 */
function runScript(args, { input, timeout = 15_000 } = {}) {
  return new Promise((resolve, reject) => {
    if (process.platform !== "win32") {
      reject(helloError("UNSUPPORTED_PLATFORM", "Windows Hello доступен только в Windows."));
      return;
    }
    const executable = existsSync(systemPowerShell) ? systemPowerShell : "powershell.exe";
    const child = spawn(executable, [
      "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, ...args,
    ], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(helloError("TIMEOUT", "Windows Hello не ответил вовремя."));
    }, timeout);
    child.once("error", () => finish(helloError("UNAVAILABLE", "Не удалось запустить проверку Windows Hello.")));
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { if (stdout.length < 100_000) stdout += chunk; });
    child.stderr.resume();
    child.stdin.on("error", () => {});
    child.once("close", (code) => {
      if (settled) return;
      let result;
      try {
        result = JSON.parse(stdout.trim());
      } catch {
        finish(helloError("UNAVAILABLE", "Windows Hello недоступен."));
        return;
      }
      if (!result || typeof result !== "object" || Array.isArray(result)) {
        finish(helloError("UNAVAILABLE", "Windows Hello недоступен."));
        return;
      }
      if (result.ok === false) {
        finish(helloError(typeof result.code === "string" ? result.code : "UNAVAILABLE", "Windows Hello недоступен."));
        return;
      }
      if (code !== 0) {
        finish(helloError("UNAVAILABLE", "Windows Hello недоступен."));
        return;
      }
      finish(null, result);
    });
    if (input === undefined) child.stdin.end();
    else child.stdin.end(input);
  });
}

async function availability() {
  if (process.platform !== "win32") return { available: false, code: "UNSUPPORTED_PLATFORM" };
  try {
    const result = await runScript(["availability"], { timeout: 15_000 });
    if (result.available === true) return { available: true };
    return { available: false, code: typeof result.code === "string" ? result.code : "UNAVAILABLE" };
  } catch (error) {
    const code = error && typeof error === "object" && typeof error.code === "string" ? error.code : "UNAVAILABLE";
    return { available: false, code };
  }
}

/**
 * @param {Buffer} secret
 * @returns {Promise<{ keyName: string, wrapped: string }>}
 */
/**
 * @param {unknown} secret
 * @returns {Promise<{ keyName: string, wrapped: string }>}
 */
async function protectSecret(secret) {
  if (!Buffer.isBuffer(secret) || secret.length !== 32) {
    throw helloError("BAD_INPUT", "Некорректный ключ хранилища.");
  }
  const result = await runScript(["create"], { input: secret.toString("base64") + "\n", timeout: 120_000 });
  if (typeof result.keyName !== "string" || !keyNamePattern.test(result.keyName) ||
      !decodeBase64(result.ciphertext, ciphertextLength)) {
    throw helloError("CREATE_FAILED", "Не удалось создать защищённый ключ Windows Hello.");
  }
  return { keyName: result.keyName, wrapped: result.ciphertext };
}

/**
 * @param {{ keyName?: unknown, wrapped?: unknown }} [secret]
 * @returns {Promise<Buffer>}
 */
/**
 * @param {{ keyName?: unknown, wrapped?: unknown }} [secret]
 * @returns {Promise<Buffer>}
 */
async function recoverSecret({ keyName, wrapped } = {}) {
  if (typeof keyName !== "string" || !keyNamePattern.test(keyName) ||
      !decodeBase64(wrapped, ciphertextLength)) {
    throw helloError("BAD_INPUT", "Повреждён заголовок ключа Plane.");
  }
  const result = await runScript(["decrypt", keyName, /** @type {string} */ (wrapped)], { timeout: 180_000 });
  const secret = decodeBase64(result.secret, 32);
  if (!secret) throw helloError("CONFIRMATION_FAILED", "Не удалось подтвердить вход через Windows Hello.");
  return secret;
}

/** @param {unknown} keyName */
async function deleteKey(keyName) {
  if (typeof keyName !== "string" || !keyNamePattern.test(keyName)) return;
  try {
    await runScript(["delete", keyName], { timeout: 15_000 });
  } catch {
    // A missing cleanup key must not mask the original error or leave another key copy.
  }
}

export const windowsHelloProvider = { availability, protectSecret, recoverSecret, deleteKey };
