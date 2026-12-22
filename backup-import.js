import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import multer from "multer";
import yauzl from "yauzl";
import {
  backupFileType, isTdataKey, maxArchiveBytes, maxArchiveDepth, maxArchiveEntries, maxImportBytes, maxImportDurationMs,
  maxImportExpandedBytes, maxImportFiles, maxImportOpenFiles, maxSessionBytes, maxTdataBytes, maxTdataFiles,
  maxTdataFolderBytes,
} from "./import-formats.js";

/**
 * @typedef {{ originalname: string, buffer: Buffer }} UploadedFile
 * @typedef {{ type: "session", file: UploadedFile } | { type: "tdata", files: UploadedFile[] }} BackupSource
 * @typedef {{ seenPaths: Set<string>, ambiguousParents?: Set<string> }} ArchiveState
 */

const fileLimits = { archive: maxArchiveBytes, session: maxSessionBytes, tdata: maxTdataBytes };
/** @type {WeakMap<object, number>} */
const uploadSizes = new WeakMap();

export class BackupInputError extends Error {
  /** @param {string} message @param {number} [status] */
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/**
 * @param {{now?: () => number, deadline?: number, durationMs?: number, maxBytes?: number, maxEntries?: number, maxOpenFiles?: number}} [options]
 */
export function createImportBudget({
  now = () => Date.now(), deadline, durationMs = maxImportDurationMs, maxBytes = maxImportExpandedBytes,
  maxEntries = maxArchiveEntries, maxOpenFiles = maxImportOpenFiles,
} = {}) {
  const limitTime = Number.isFinite(deadline) ? deadline : now() + durationMs;
  let bytes = 0;
  let entries = 0;
  let openFiles = 0;
  function checkTime() {
    if (now() > limitTime) {
      throw new BackupInputError("Импорт занял слишком много времени. Разделите файлы на несколько партий.", 408);
    }
  }
  return {
    checkTime,
    remainingMs() {
      return Math.max(0, limitTime - now());
    },
    chargeBytes(amount) {
      if (!Number.isFinite(amount) || amount < 0) throw new BackupInputError("Некорректный размер файла.");
      bytes += amount;
      if (bytes > maxBytes) {
        throw new BackupInputError("Файлы для импорта превышают общий бюджет памяти.", 413);
      }
      return bytes;
    },
    chargeEntries(amount) {
      if (!Number.isInteger(amount) || amount < 0) throw new BackupInputError("Некорректное число файлов в архиве.");
      entries += amount;
      if (entries > maxEntries) {
        throw new BackupInputError("В выбранных ZIP слишком много файлов.");
      }
      return entries;
    },
    async openFile(work) {
      checkTime();
      if (openFiles >= maxOpenFiles) {
        throw new BackupInputError("Слишком много одновременно открытых файлов. Дождитесь завершения импорта.");
      }
      openFiles++;
      try {
        checkTime();
        return await work();
      } finally {
        openFiles--;
      }
    },
    get used() {
      return { bytes, entries, openFiles, remainingMs: Math.max(0, limitTime - now()) };
    },
  };
}

// Keep session files in memory and bound the whole upload, including chunked requests.
const storage = {
  /**
   * @param {{ importStartedAt?: number }} req
   * @param {{ stream: import("node:stream").Readable }} file
   * @param {(error: Error | null, info?: { buffer: Buffer }) => void} done
   */
  _handleFile(req, file, done) {
    req.importStartedAt ??= Date.now();
    /** @type {Buffer[]} */
    const chunks = [];
    pipeline(file.stream, new Writable({
      /** @param {Buffer} chunk @param {unknown} _ @param {(error?: Error | null) => void} callback */
      write(chunk, _, callback) {
        const total = (uploadSizes.get(req) || 0) + chunk.length;
        if (total > maxImportBytes) {
          callback(new BackupInputError("За один раз можно загрузить до 96 МБ.", 413));
          return;
        }
        uploadSizes.set(req, total);
        chunks.push(chunk);
        callback();
      },
    })).then(() => done(null, { buffer: Buffer.concat(chunks) }), done);
  },
  /** @param {unknown} _ @param {{ buffer?: Buffer }} file @param {(error: Error | null) => void} done */
  _removeFile(_, file, done) {
    delete file.buffer;
    done(null);
  },
};

export const uploadBackups = multer({
  preservePath: true,
  limits: { files: maxImportFiles, fileSize: maxArchiveBytes, fields: 1, fieldSize: 1024, fieldNameSize: 32 },
  storage,
}).array("files", maxImportFiles);

/** @param {unknown} name @returns {string | null} */
export function safeArchivePath(name) {
  if (typeof name !== "string" || !name || name.length > 1024 || name.includes("\0")) return null;
  if (name.endsWith("/")) return null;
  const path = name.replaceAll("\\", "/");
  if (path.startsWith("/") || /^[a-zA-Z]:/.test(path)) return null;
  const parts = path.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return null;
  return parts.join("/");
}

/**
 * @param {Buffer} buffer
 * @param {ReturnType<typeof createImportBudget>} budget
 * @param {string[]} issues
 * @param {ArchiveState} state
 * @returns {AsyncGenerator<{ originalname: string, buffer: Buffer }>}
 */
async function* archiveFiles(buffer, budget, issues, state) {
  const archive = await yauzl.fromBufferPromise(buffer, { validateEntrySizes: true });
  try {
    budget.chargeEntries(archive.entryCount);
    for await (const entry of archive.eachEntry()) {
      budget.checkTime();
      if (entry.fileName.endsWith("/")) continue;
      const type = backupFileType(entry.fileName);
      if (!type) continue;
      const path = safeArchivePath(entry.fileName);
      if (!path) {
        issues.push("В ZIP найден недопустимый или неоднозначный путь файла.");
        continue;
      }
      const key = path.toLowerCase();
      if (state.seenPaths.has(key)) {
        issues.push("В ZIP найдены дубликаты имён файлов. Пересоберите архив.");
        if (type === "tdata") {
          const split = path.lastIndexOf("/");
          (state.ambiguousParents ??= new Set()).add((split < 0 ? "" : path.slice(0, split)).toLowerCase());
        }
        continue;
      }
      state.seenPaths.add(key);
      if (entry.isEncrypted()) {
        issues.push("Распакуйте ZIP с паролем перед импортом.");
        continue;
      }
      if (entry.uncompressedSize > fileLimits[type]) {
        issues.push("Файл в архиве превышает допустимый размер.");
        continue;
      }
      try {
        budget.chargeBytes(entry.uncompressedSize);
        const bytes = await budget.openFile(async () => {
          const stream = await archive.openReadStreamPromise(entry);
          const chunks = [];
          let total = 0;
          for await (const chunk of stream) {
            budget.checkTime();
            total += chunk.length;
            if (total > entry.uncompressedSize) throw new BackupInputError("Файл в архиве повреждён.");
            chunks.push(chunk);
          }
          if (total !== entry.uncompressedSize) throw new BackupInputError("Файл в архиве прочитан не полностью.");
          return Buffer.concat(chunks, total);
        });
        yield { originalname: path, buffer: bytes };
      } catch (error) {
        if (error instanceof BackupInputError) {
          if (error.status === 408 || error.status === 413 || /одновременно/.test(error.message)) throw error;
          issues.push(error.message);
        } else {
          issues.push("Не удалось прочитать файл из ZIP.");
        }
      }
    }
  } finally {
    archive.close();
  }
}

/**
 * @param {UploadedFile[]} files
 * @param {{budget?: ReturnType<typeof createImportBudget>, now?: () => number, durationMs?: number}} [options]
 */
export async function collectBackupSources(files, { budget, now, durationMs } = {}) {
  /** @type {string[]} */
  const issues = [];
  /** @type {BackupSource[]} */
  const sources = [];
  const active = budget ?? createImportBudget({ now, durationMs });
  /** @param {BackupSource} source @param {number} [charge] */
  function add(source, charge = 0) {
    if (sources.length >= maxImportFiles) {
      issues.push("За один раз можно обработать до 100 резервных копий.");
      return false;
    }
    if (charge > 0) active.chargeBytes(charge);
    sources.push(source);
    return true;
  }
  /**
   * @param {AsyncIterable<{ originalname: string, buffer: Buffer }> | Iterable<{ originalname: string, buffer: Buffer }>} entries
   * @param {number} depth
   * @param {ArchiveState} state
   */
  async function visit(entries, depth, state) {
    /** @type {Map<string, { files: UploadedFile[], names: Map<string, boolean>, ambiguous: boolean }>} */
    const folders = new Map();
    for await (const file of entries) {
      active.checkTime();
      const rawPath = typeof file.originalname === "string" ? file.originalname : "";
      const path = safeArchivePath(rawPath);
      if (!path) {
        if (backupFileType(rawPath)) issues.push("Найден файл с недопустимым путём.");
        continue;
      }
      const type = backupFileType(path);
      if (!type) continue;
      if (depth === 0) {
        const duplicateKey = path.toLowerCase();
        if (state.seenPaths.has(duplicateKey)) {
          issues.push("Найдены дубликаты имён файлов. Выберите каждый файл один раз.");
          if (type === "tdata") {
            const split = path.lastIndexOf("/");
            (state.ambiguousParents ??= new Set()).add((split < 0 ? "" : path.slice(0, split)).toLowerCase());
          }
          continue;
        }
        state.seenPaths.add(duplicateKey);
      }
      if (file.buffer.length > fileLimits[type]) {
        issues.push("Файл резервной копии слишком большой.");
        continue;
      }
      if (type === "session") {
        if (!add({ type, file }, depth === 0 ? file.buffer.length : 0)) continue;
      } else if (type === "tdata") {
        const split = path.lastIndexOf("/");
        const parent = split < 0 ? "" : path.slice(0, split);
        const folderKey = parent.toLowerCase();
        if (!folders.has(folderKey)) folders.set(folderKey, { files: [], names: new Map(), ambiguous: false });
        const folder = /** @type {{ files: UploadedFile[], names: Map<string, boolean>, ambiguous: boolean }} */ (folders.get(folderKey));
        const shortName = path.slice(split + 1);
        const key = shortName.toLowerCase();
        if (folder.names.has(key)) {
          folder.ambiguous = true;
          continue;
        }
        folder.names.set(key, true);
        folder.files.push({ originalname: shortName, buffer: file.buffer });
      } else if (depth < maxArchiveDepth) {
        const previous = sources.length + issues.length;
        const nestedState = { seenPaths: new Set() };
        try {
          await visit(archiveFiles(file.buffer, active, issues, nestedState), depth + 1, nestedState);
          if (previous === sources.length + issues.length) issues.push("В ZIP нет резервных копий Plane или Telegram.");
        } catch (error) {
          issues.push(error instanceof BackupInputError ? error.message : "Не удалось открыть ZIP-архив.");
          if (error instanceof BackupInputError && (error.status === 408 || error.status === 413)) throw error;
        }
      } else {
        issues.push("ZIP вложен слишком глубоко. Распакуйте внешний архив.");
      }
    }
    for (const [parent, folder] of folders) {
      if (folder.ambiguous || state.ambiguousParents?.has(parent)) {
        issues.push("В папке tdata неоднозначные дубликаты имён файлов.");
        continue;
      }
      if (!folder.files.some((file) => isTdataKey(file.originalname))) continue;
      if (folder.files.length > maxTdataFiles) {
        issues.push("В папке tdata слишком много файлов.");
        continue;
      }
      const total = folder.files.reduce((sum, file) => sum + file.buffer.length, 0);
      if (total > maxTdataFolderBytes) {
        issues.push("Папка tdata превышает допустимый размер.");
        continue;
      }
      add({ type: "tdata", files: folder.files }, depth === 0 ? total : 0);
    }
  }
  try {
    active.checkTime();
    await visit(files, 0, { seenPaths: new Set() });
  } catch (error) {
    if (error instanceof BackupInputError) issues.push(error.message);
    else throw error;
  }
  return { sources, issues: [...new Set(issues)] };
}
