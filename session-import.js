import Database from "better-sqlite3";
import { convertFromTdata, DC_MAPPING_PROD, Tdata } from "@mtcute/convert";
import { RequestError } from "./request-error.js";

/** @typedef {{ originalname: string, buffer: Buffer }} ImportFile */

/** @param {ImportFile | undefined} file */
export function readSession(file) {
  const formatError = new RequestError(400, "Выберите SQLite-файл .session от Telethon или Pyrogram.");
  if (!file?.originalname.toLowerCase().endsWith(".session") ||
      file.buffer.subarray(0, 16).toString() !== "SQLite format 3\0") {
    throw formatError;
  }
  let db;
  try {
    db = new Database(file.buffer, { readonly: true });
    db.pragma("trusted_schema = OFF");
    const table = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'sessions' AND type = 'table'").get();
    if (!table || !/^CREATE TABLE\b/i.test(table.sql)) throw formatError;
    const columns = db.pragma("table_info(sessions)").map((column) => column.name);
    const testMode = columns.includes("test_mode") ? "test_mode" : "0";
    const row = db.prepare(
      "SELECT dc_id, auth_key, " + testMode + " AS test_mode FROM sessions WHERE length(auth_key) = 256 LIMIT 1",
    ).get();
    const primaryDcs = Number.isInteger(row?.dc_id) && DC_MAPPING_PROD[row.dc_id];
    if (!primaryDcs || !Buffer.isBuffer(row.auth_key) || row.test_mode) {
      throw new RequestError(400, "В файле нет активной сессии для основного сервера Telegram.");
    }
    return { version: 3, primaryDcs, authKey: row.auth_key };
  } catch (error) {
    throw error instanceof RequestError ? error : formatError;
  } finally {
    db?.close();
  }
}

/** @param {ImportFile[]} files @param {string} passcode */
async function openTdata(files, passcode) {
  const entries = new Map(files.map((file) => [file.originalname.toLowerCase(), file.buffer]));
  if (!["key_datas", "key_data0", "key_data1"].some((name) => entries.has(name))) {
    throw new RequestError(400, "Выберите папку tdata с файлом key_datas.");
  }
  /** @param {string} path @returns {Buffer | undefined} */
  const lookup = (path) => entries.get(path.split("/").at(-1)?.toLowerCase() ?? "");
  try {
    return await Tdata.open({
      path: "/tdata",
      passcode,
      ignoreVersion: true,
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
    if (/invalid password/.test(/** @type {{ message?: string }} */ (error)?.message ?? "")) {
      throw new RequestError(400, "Укажите верный локальный код-пароль Telegram Desktop.");
    }
    throw new RequestError(400, "Не удалось прочитать папку tdata. Проверьте её содержимое.");
  }
}

/** @param {ImportFile[]} files @param {string} passcode */
export async function desktopSessions(files, passcode) {
  const tdata = await openTdata(files, passcode);
  const indices = [...new Set(tdata.keyData.order)];
  if (!indices.length || indices.length > 10 || indices.some((id) => !Number.isInteger(id) || id < 0 || id >= 10)) {
    throw new RequestError(400, "В папке tdata нет корректного списка аккаунтов.");
  }
  return indices.map((index) => async () => {
    try {
      const session = await convertFromTdata(tdata, index);
      if (!session.primaryDcs) throw new Error();
      return session;
    } catch {
      throw new RequestError(400, "Проверьте, что в папке tdata есть файлы всех сессий.");
    }
  });
}
