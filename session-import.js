import { fork } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { convertFromTdata, DC_MAPPING_PROD, Tdata } from "@mtcute/convert";
import {
  maxSessionBytes, maxTdataFiles, maxTdataFolderBytes, sqliteIsolationTimeoutMs,
} from "./import-formats.js";
import { RequestError } from "./request-error.js";

/** @typedef {{ originalname: string, buffer: Buffer }} ImportFile */

const workerPath = fileURLToPath(new URL("./session-worker.mjs", import.meta.url));
const supportedTdataVersion = 5008003;
const formatError = () => new RequestError(400, "Выберите SQLite-файл .session от Telethon или Pyrogram.");
const noActiveError = () => new RequestError(400, "В файле нет активной сессии для основного сервера Telegram.");

/** @param {Record<string, string | undefined>} [source] */
export function workerEnvironment(source = process.env) {
  /** @type {Record<string, string>} */
  const env = {};
  for (const name of ["SystemRoot", "SYSTEMROOT", "WINDIR"]) {
    if (typeof source[name] === "string" && source[name]) env[name] = source[name];
  }
  return env;
}

/**
 * @param {Buffer} buffer
 * @param {number} [timeoutMs]
 * @returns {Promise<any>}
 */
function isolatedSqliteRow(buffer, timeoutMs = sqliteIsolationTimeoutMs) {
  return new Promise((resolve, reject) => {
    let child;
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (child?.connected) child.disconnect();
      } catch { /* ignore channel cleanup */ }
      try {
        if (child && child.exitCode === null && child.signalCode === null) child.kill();
      } catch { /* ignore process cleanup */ }
      callback(value);
    };
    const timer = setTimeout(
      () => finish(reject, new RequestError(400, "Проверка файла .session заняла слишком много времени.")),
      timeoutMs,
    );
    try {
      child = fork(workerPath, [], {
        execPath: process.execPath,
        execArgv: ["--permission", `--allow-fs-read=${workerPath}`],
        cwd: tmpdir(),
        env: workerEnvironment(),
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        windowsHide: true,
      });
    } catch {
      finish(reject, new RequestError(400, "Не удалось запустить изолированную проверку .session."));
      return;
    }
    child.once("message", (message) => finish(resolve, message));
    child.once("error", () => finish(reject, new RequestError(400, "Не удалось проверить файл .session.")));
    child.once("exit", () => finish(reject, new RequestError(400, "Не удалось проверить файл .session.")));
    try {
      child.send({ bufferBase64: buffer.toString("base64") });
    } catch {
      finish(reject, new RequestError(400, "Не удалось передать файл .session на проверку."));
    }
  });
}

/**
 * @param {ImportFile | undefined} file
 * @param {{ timeoutMs?: number }} [options]
 */
export async function readSession(file, { timeoutMs = sqliteIsolationTimeoutMs } = {}) {
  if (typeof file?.originalname !== "string" || !file.originalname.toLowerCase().endsWith(".session") ||
      !Buffer.isBuffer(file.buffer) || file.buffer.length < 100 ||
      file.buffer.subarray(0, 16).toString("binary") !== "SQLite format 3\0") {
    throw formatError();
  }
  if (file.buffer.length > maxSessionBytes) {
    throw new RequestError(400, "Файл .session превышает допустимый размер.");
  }
  const result = await isolatedSqliteRow(file.buffer, timeoutMs);
  if (!result?.ok) {
    if (result?.phase === "no_active") throw noActiveError();
    throw formatError();
  }
  const primaryDcs = Number.isInteger(result.dcId) ? DC_MAPPING_PROD[result.dcId] : null;
  const authKey = Buffer.from(result.authKeyBase64 ?? "", "base64");
  if (!primaryDcs || result.testMode || authKey.length !== 256 || authKey.toString("base64") !== result.authKeyBase64) {
    throw noActiveError();
  }
  return { version: 3, primaryDcs, authKey };
}

/** @param {{ originalname: string, buffer: Buffer }} file */
function validateTdataHeader(file) {
  const name = file.originalname;
  if (!isTdataFileRelevant(name)) return;
  const bytes = file.buffer;
  if (!Buffer.isBuffer(bytes) || bytes.length < 24 || bytes.subarray(0, 4).toString("latin1") !== "TDF$") {
    throw new RequestError(400, "Файл tdata повреждён или не является поддерживаемым форматом Telegram Desktop.");
  }
  const version = bytes.readInt32LE(4);
  if (!Number.isInteger(version) || version <= 0 || version > supportedTdataVersion) {
    throw new RequestError(400, "Версия tdata не поддерживается этой версией Plane. Обновите Plane или экспортируйте данные заново.");
  }
}

/** @param {string} name */
function isTdataFileRelevant(name) {
  return /^(key_data[s01]|[a-f\d]{16}[s01])$/i.test(name.split("/").at(-1) ?? "");
}

/**
 * @param {ImportFile[]} files
 * @param {string} passcode
 */
async function openTdata(files, passcode) {
  if (!Array.isArray(files) || files.length > maxTdataFiles) {
    throw new RequestError(400, "В папке tdata слишком много файлов.");
  }
  let total = 0;
  /** @type {Map<string, Buffer>} */
  const entries = new Map();
  for (const file of files) {
    const base = typeof file?.originalname === "string" ? file.originalname.split(/[\\/]/).at(-1) ?? "" : "";
    if (!base || !Buffer.isBuffer(file?.buffer)) {
      throw new RequestError(400, "Не удалось прочитать папку tdata.");
    }
    total += file.buffer.length;
    if (total > maxTdataFolderBytes) {
      throw new RequestError(400, "Папка tdata превышает допустимый размер.");
    }
    const key = base.toLowerCase();
    if (/^(key_data[s01]|[a-f\d]{16}[s01])$/i.test(base)) {
      if (entries.has(key)) {
        throw new RequestError(400, "В папке tdata неоднозначные дубликаты имён файлов.");
      }
      entries.set(key, file.buffer);
      validateTdataHeader({ originalname: base, buffer: file.buffer });
    }
  }
  if (!["key_datas", "key_data0", "key_data1"].some((name) => entries.has(name))) {
    throw new RequestError(400, "Выберите папку tdata с файлом key_datas.");
  }
  /** @param {string} path @returns {Buffer | undefined} */
  const lookup = (path) => entries.get(path.split("/").at(-1)?.toLowerCase() ?? "");
  try {
    return await Tdata.open({
      path: "/tdata",
      passcode,
      fs: /** @type {any} */ ({
        /** @param {string} path */
        async stat(path) {
          const bytes = lookup(path);
          return bytes && { size: bytes.length, lastModified: 0 };
        },
        /** @param {string} path */
        async readFile(path) {
          return lookup(path);
        },
      }),
    });
  } catch (error) {
    const message = /** @type {{ message?: string }} */ (error)?.message ?? "";
    if (/invalid password/i.test(message)) {
      throw new RequestError(400, "Укажите верный локальный код-пароль Telegram Desktop.");
    }
    if (/Unsupported version|invalid magic|md5 mismatch/i.test(message)) {
      throw new RequestError(400, "Файл tdata повреждён или не поддерживается этой версией Plane.");
    }
    throw new RequestError(400, "Не удалось прочитать папку tdata. Проверьте её содержимое.");
  }
}

/**
 * @param {ImportFile[]} files
 * @param {string} passcode
 * @param {{ budget?: { checkTime?: () => void } }} [options]
 */
export async function desktopSessions(files, passcode, { budget } = {}) {
  budget?.checkTime?.();
  const tdata = await openTdata(files, passcode);
  const indices = [...new Set(tdata.keyData.order)];
  if (!indices.length || indices.length > 10 || indices.some((id) => !Number.isInteger(id) || id < 0 || id >= 10)) {
    throw new RequestError(400, "В папке tdata нет корректного списка аккаунтов.");
  }
  return indices.map((index) => async () => {
    budget?.checkTime?.();
    try {
      const session = await convertFromTdata(tdata, index);
      if (!session.primaryDcs) throw new Error();
      return session;
    } catch (error) {
      if (error instanceof RequestError) throw error;
      throw new RequestError(400, "Проверьте, что в папке tdata есть файлы всех сессий.");
    }
  });
}
