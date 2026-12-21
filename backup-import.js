import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import multer from "multer";
import yauzl from "yauzl";
import {
  backupFileType, isTdataKey, maxArchiveBytes, maxImportBytes, maxImportFiles, maxSessionBytes, maxTdataBytes,
} from "./import-formats.js";

const fileLimits = { archive: maxArchiveBytes, session: maxSessionBytes, tdata: maxTdataBytes };
const maxExpandedBytes = 128 * 1024 * 1024;
const maxArchiveEntries = 10_000;
const maxArchiveDepth = 3;
const uploadSizes = new WeakMap();

export class BackupInputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// Keep session files in memory and bound the whole upload, including chunked requests.
const storage = {
  _handleFile(req, file, done) {
    const chunks = [];
    pipeline(file.stream, new Writable({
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

async function* archiveFiles(buffer, budget, issues) {
  const archive = await yauzl.fromBufferPromise(buffer, { validateEntrySizes: true });
  try {
    budget.entries += archive.entryCount;
    if (budget.entries > maxArchiveEntries) {
      throw new BackupInputError("В выбранных ZIP слишком много файлов.");
    }
    for await (const entry of archive.eachEntry()) {
      const type = backupFileType(entry.fileName);
      if (!type) continue;
      if (entry.isEncrypted()) {
        issues.push("Распакуйте ZIP с паролем перед импортом.");
        continue;
      }
      if (entry.uncompressedSize > fileLimits[type] || budget.bytes + entry.uncompressedSize > maxExpandedBytes) {
        issues.push("Файл в архиве превышает допустимый размер.");
        continue;
      }
      budget.bytes += entry.uncompressedSize;
      try {
        const stream = await archive.openReadStreamPromise(entry);
        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        yield { originalname: entry.fileName, buffer: Buffer.concat(chunks, entry.uncompressedSize) };
      } catch {
        issues.push("Не удалось прочитать файл из ZIP.");
      }
    }
  } finally {
    archive.close();
  }
}

export async function collectBackupSources(files) {
  const issues = [];
  const sources = [];
  const budget = { bytes: 0, entries: 0 };
  function add(source) {
    if (sources.length >= maxImportFiles) {
      issues.push("За один раз можно обработать до 100 резервных копий.");
      return;
    }
    sources.push(source);
  }
  async function visit(entries, depth) {
    const folders = new Map();
    for await (const file of entries) {
      const path = file.originalname.replaceAll("\\", "/");
      const type = backupFileType(path);
      if (!type) continue;
      if (file.buffer.length > fileLimits[type]) {
        issues.push("Файл резервной копии слишком большой.");
        continue;
      }
      if (type === "session") {
        add({ type, file });
      } else if (type === "tdata") {
        const split = path.lastIndexOf("/");
        const parent = path.slice(0, Math.max(0, split));
        if (!folders.has(parent)) folders.set(parent, []);
        folders.get(parent).push({ originalname: path.slice(split + 1), buffer: file.buffer });
      } else if (depth < maxArchiveDepth) {
        const previous = sources.length + issues.length;
        try {
          await visit(archiveFiles(file.buffer, budget, issues), depth + 1);
          if (previous === sources.length + issues.length) issues.push("В ZIP нет резервных копий Plane или Telegram.");
        } catch (error) {
          issues.push(error instanceof BackupInputError ? error.message : "Не удалось открыть ZIP-архив.");
        }
      } else {
        issues.push("ZIP вложен слишком глубоко. Распакуйте внешний архив.");
      }
    }
    for (const files of folders.values()) {
      if (files.some((file) => isTdataKey(file.originalname))) add({ type: "tdata", files });
    }
  }
  await visit(files, 0);
  return { sources, issues };
}
