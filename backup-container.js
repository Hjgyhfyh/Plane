import {
  createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, scrypt as scryptCallback,
} from "node:crypto";
import {
  closeSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

/**
 * @param {string | Buffer} password
 * @param {Buffer} salt
 * @param {number} keyLength
 * @param {any} options
 * @returns {Promise<Buffer>}
 */
const scrypt = (password, salt, keyLength, options) => new Promise((resolve, reject) => {
  scryptCallback(password, salt, keyLength, options, (error, derivedKey) => {
    if (error) reject(error);
    else resolve(derivedKey);
  });
});

export const backupContainer = {
  magic: Buffer.from("PLANEBAK", "ascii"),
  format: "plane-backup",
  version: 1,
  minPasswordLength: 8,
  maxPasswordLength: 256,
  maxContainerBytes: 64 * 1024 * 1024,
  maxSnapshotBytes: 48 * 1024 * 1024,
  maxExpandedBytes: 96 * 1024 * 1024,
  maxHeaderBytes: 4096,
  kdf: { name: "scrypt", N: 32768, r: 8, p: 1, keyLength: 32, maxmem: 128 * 1024 * 1024 },
  cipher: { name: "aes-256-gcm", ivLength: 12, tagLength: 16 },
};

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function backupError(code, message, params = {}) {
  return Object.assign(new Error(message), { code, params });
}

function formatError(message = "Файл не является резервной копией Plane или повреждён.", code = "BACKUP_FORMAT_INVALID") {
  return backupError(code, message);
}

export function validateBackupPassword(password, { forCreation = false } = {}) {
  if (typeof password !== "string" || password.length === 0 || Buffer.byteLength(password, "utf8") > backupContainer.maxPasswordLength) {
    throw backupError("BACKUP_PASSWORD_REQUIRED", "Введите пароль резервной копии.");
  }
  if (forCreation && [...password].length < backupContainer.minPasswordLength) {
    throw backupError("BACKUP_PASSWORD_SHORT",
      `Пароль резервной копии должен содержать не менее ${backupContainer.minPasswordLength} символов.`,
      { min: backupContainer.minPasswordLength });
  }
}

function isCount(value) {
  return Number.isInteger(value) && value >= 0 && value <= 1_000_000;
}

export function validateBackupManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) ||
      manifest.format !== backupContainer.format || manifest.version !== backupContainer.version ||
      !Number.isInteger(manifest.schemaVersion) || manifest.schemaVersion < 0 || manifest.schemaVersion > 10_000 ||
      typeof manifest.createdAt !== "string" || manifest.createdAt.length > 64 ||
      !manifest.options || typeof manifest.options !== "object" ||
      typeof manifest.options.sessions !== "boolean" || typeof manifest.options.credentials !== "boolean" ||
      typeof manifest.options.proxy !== "boolean" ||
      !manifest.counts || typeof manifest.counts !== "object" || !isCount(manifest.counts.accounts) ||
      !isCount(manifest.counts.sessions) || !isCount(manifest.counts.tags) ||
      !manifest.snapshot || typeof manifest.snapshot !== "object" ||
      !isCount(manifest.snapshot.size) || manifest.snapshot.size > backupContainer.maxSnapshotBytes ||
      typeof manifest.snapshot.sha256 !== "string" || !/^[a-f\d]{64}$/.test(manifest.snapshot.sha256)) {
    throw formatError("Формат резервной копии Plane не поддерживается или повреждён.", "BACKUP_FORMAT_UNSUPPORTED");
  }
  return manifest;
}

export function buildBackupManifest({ schemaVersion, options, counts, snapshot, createdAt = new Date().toISOString() }) {
  if (!Buffer.isBuffer(snapshot) || snapshot.length > backupContainer.maxSnapshotBytes) {
    throw backupError("PLANE_BACKUP_TOO_LARGE", "Резервная копия Plane слишком большая.");
  }
  const manifest = {
    format: backupContainer.format,
    version: backupContainer.version,
    createdAt,
    schemaVersion,
    options: {
      sessions: Boolean(options?.sessions),
      credentials: Boolean(options?.credentials),
      proxy: Boolean(options?.proxy),
    },
    counts: {
      accounts: counts?.accounts,
      sessions: counts?.sessions,
      tags: counts?.tags,
    },
    snapshot: { size: snapshot.length, sha256: sha256(snapshot) },
  };
  return validateBackupManifest(manifest);
}

function encodeHeader(header) {
  const json = Buffer.from(JSON.stringify(header), "utf8");
  if (json.length > backupContainer.maxHeaderBytes) throw formatError("Заголовок резервной копии слишком большой.", "BACKUP_HEADER_TOO_LARGE");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(json.length, 0);
  return Buffer.concat([backupContainer.magic, length, json]);
}

function readHeader(buffer) {
  const prefix = backupContainer.magic.length + 4;
  if (!Buffer.isBuffer(buffer) || buffer.length < prefix + backupContainer.cipher.tagLength ||
      buffer.length > backupContainer.maxContainerBytes) {
    throw formatError(buffer?.length > backupContainer.maxContainerBytes
      ? "Файл резервной копии превышает допустимый размер."
      : "Файл не является резервной копией Plane или повреждён.",
    buffer?.length > backupContainer.maxContainerBytes ? "BACKUP_FILE_TOO_LARGE" : "BACKUP_FORMAT_INVALID");
  }
  if (!buffer.subarray(0, backupContainer.magic.length).equals(backupContainer.magic)) {
    throw formatError();
  }
  const length = buffer.readUInt32BE(backupContainer.magic.length);
  if (length < 2 || length > backupContainer.maxHeaderBytes || prefix + length >= buffer.length - backupContainer.cipher.tagLength + 1) {
    throw formatError();
  }
  const raw = buffer.subarray(prefix, prefix + length);
  let header;
  try {
    header = JSON.parse(raw.toString("utf8"));
  } catch {
    throw formatError();
  }
  const { kdf, cipher } = backupContainer;
  const valid = header && typeof header === "object" && !Array.isArray(header) &&
    header.format === backupContainer.format && header.version === backupContainer.version &&
    header.kdf && header.kdf.name === kdf.name && header.kdf.N === kdf.N && header.kdf.r === kdf.r &&
    header.kdf.p === kdf.p && header.kdf.keyLength === kdf.keyLength &&
    header.cipher && header.cipher.name === cipher.name && header.cipher.tagLength === cipher.tagLength &&
    typeof header.salt === "string" && /^[a-f\d]{32}$/.test(header.salt) &&
    typeof header.cipher.iv === "string" && /^[a-f\d]{24}$/.test(header.cipher.iv);
  if (!valid) throw formatError("Формат резервной копии Plane не поддерживается.", "BACKUP_FORMAT_UNSUPPORTED");
  return { header, aad: buffer.subarray(0, prefix + length), offset: prefix + length };
}

async function deriveKey(password, salt) {
  validateBackupPassword(password);
  const { N, r, p, keyLength, maxmem } = backupContainer.kdf;
  const message = Buffer.from(password, "utf8");
  try {
    return await scrypt(message, salt, keyLength, { N, r, p, maxmem });
  } finally {
    message.fill(0);
  }
}

export async function encryptBackupPayload({ manifest, snapshot, password }) {
  validateBackupPassword(password, { forCreation: true });
  validateBackupManifest(manifest);
  if (!Buffer.isBuffer(snapshot) || snapshot.length !== manifest.snapshot.size ||
      sha256(snapshot) !== manifest.snapshot.sha256) {
    throw backupError("BACKUP_DATA_MISMATCH", "Данные резервной копии не совпадают с описанием.");
  }
  const salt = randomBytes(16);
  const iv = randomBytes(backupContainer.cipher.ivLength);
  const header = {
    format: backupContainer.format,
    version: backupContainer.version,
    kdf: { name: backupContainer.kdf.name, N: backupContainer.kdf.N, r: backupContainer.kdf.r, p: backupContainer.kdf.p, keyLength: backupContainer.kdf.keyLength },
    cipher: { name: backupContainer.cipher.name, iv: iv.toString("hex"), tagLength: backupContainer.cipher.tagLength },
    salt: salt.toString("hex"),
  };
  const aad = encodeHeader(header);
  const manifestBytes = Buffer.from(JSON.stringify(manifest), "utf8");
  const manifestLength = Buffer.alloc(4);
  manifestLength.writeUInt32BE(manifestBytes.length, 0);
  if (manifestBytes.length > backupContainer.maxHeaderBytes * 4) throw formatError("Описание резервной копии слишком большое.", "BACKUP_DESCRIPTION_TOO_LARGE");
  const plain = gzipSync(Buffer.concat([manifestLength, manifestBytes, snapshot]), { level: 6 });
  if (plain.length > backupContainer.maxExpandedBytes) {
    throw backupError("PLANE_BACKUP_TOO_LARGE", "Резервная копия Plane превышает допустимый размер.");
  }
  const key = await deriveKey(password, salt);
  try {
    const cipher = /** @type {any} */ (createCipheriv(backupContainer.cipher.name, key, iv));
    cipher.setAAD(aad);
    const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([aad, encrypted, cipher.getAuthTag()]);
  } finally {
    key.fill(0);
    plain.fill(0);
  }
}

export async function decryptBackupPayload(buffer, password) {
  validateBackupPassword(password);
  const { header, aad, offset } = readHeader(buffer);
  const tagStart = buffer.length - backupContainer.cipher.tagLength;
  const ciphertext = buffer.subarray(offset, tagStart);
  const tag = buffer.subarray(tagStart);
  const salt = Buffer.from(header.salt, "hex");
  const iv = Buffer.from(header.cipher.iv, "hex");
  const key = await deriveKey(password, salt);
  let plain;
  try {
    const decipher = /** @type {any} */ (createDecipheriv(backupContainer.cipher.name, key, iv));
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    try {
      plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw backupError("BACKUP_DECRYPT_FAILED", "Неверный пароль резервной копии или файл повреждён.");
    }
  } finally {
    key.fill(0);
  }
  try {
    let decoded;
    try {
      decoded = gunzipSync(plain, { maxOutputLength: backupContainer.maxExpandedBytes + 1 });
    } catch {
      throw formatError("Не удалось распаковать резервную копию Plane.", "BACKUP_UNPACK_FAILED");
    }
    if (decoded.length > backupContainer.maxExpandedBytes) throw formatError("Распакованная резервная копия слишком большая.", "BACKUP_UNPACKED_TOO_LARGE");
    if (decoded.length < 4) throw formatError();
    const manifestLength = decoded.readUInt32BE(0);
    if (manifestLength < 2 || manifestLength > backupContainer.maxHeaderBytes * 4 || 4 + manifestLength > decoded.length) {
      throw formatError();
    }
    let manifest;
    try {
      manifest = JSON.parse(decoded.subarray(4, 4 + manifestLength).toString("utf8"));
    } catch {
      throw formatError();
    }
    validateBackupManifest(manifest);
    const snapshot = Buffer.from(decoded.subarray(4 + manifestLength));
    if (snapshot.length !== manifest.snapshot.size || snapshot.length > backupContainer.maxSnapshotBytes ||
        sha256(snapshot) !== manifest.snapshot.sha256) {
      throw formatError("Содержимое резервной копии не прошло проверку целостности.", "BACKUP_INTEGRITY_FAILED");
    }
    return { manifest, snapshot };
  } finally {
    plain.fill(0);
  }
}

/**
 * @param {string} target
 * @param {Buffer | Uint8Array | string} bytes
 * @param {{mode?: number, hooks?: {afterWrite?: (temp: string) => any, verify?: (temp: string, readBack: Buffer) => any, beforeRename?: (temp: string, target: string) => any}}} [options]
 */
export async function writeAtomicVerified(target, bytes, { mode = 0o600, hooks = {} } = {}) {
  if (typeof target !== "string" || !target || target.includes("\0") || Buffer.byteLength(target) > 4096) {
    throw backupError("BACKUP_WRITE_PATH_INVALID", "Недопустимый путь для сохранения файла.");
  }
  const data = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const temp = join(dirname(target), `.${basename(target)}.${randomUUID()}.tmp`);
  const expected = { size: data.length, sha256: sha256(data) };
  let fd;
  try {
    fd = openSync(temp, "wx", mode);
    writeFileSync(fd, data);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    await hooks.afterWrite?.(temp);
    const readBack = readFileSync(temp);
    if (readBack.length !== expected.size || sha256(readBack) !== expected.sha256) {
      throw backupError("BACKUP_WRITE_VERIFY_FAILED", "Проверка полного чтения записанного файла не пройдена.");
    }
    await hooks.verify?.(temp, readBack);
    await hooks.beforeRename?.(temp, target);
    renameSync(temp, target);
    return { path: target, bytes: expected.size, sha256: expected.sha256 };
  } catch (error) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore cleanup failure */ }
    }
    try { rmSync(temp, { force: true }); } catch { /* ignore cleanup failure */ }
    throw error;
  }
}

/**
 * @param {{path?: string, manifest?: any, snapshot?: Buffer, password?: string, hooks?: any}} [options]
 */
export async function writeEncryptedBackupFile({ path, manifest, snapshot, password, hooks } = {}) {
  validateBackupPassword(password, { forCreation: true });
  validateBackupManifest(manifest);
  const encrypted = await encryptBackupPayload({ manifest, snapshot, password });
  const result = await writeAtomicVerified(path, encrypted, {
    hooks: {
      ...hooks,
      async verify(temp, readBack) {
        const decoded = await decryptBackupPayload(readBack, password);
        if (decoded.manifest.snapshot.sha256 !== manifest.snapshot.sha256 ||
            decoded.snapshot.length !== snapshot.length || !decoded.snapshot.equals(snapshot)) {
          throw backupError("BACKUP_READBACK_FAILED", "Проверка полного чтения резервной копии не пройдена.");
        }
        await hooks?.verify?.(temp, readBack);
      },
    },
  });
  return { ...result, manifest };
}

export async function readEncryptedBackupFile(path, password) {
  let stat;
  try {
    stat = statSync(path);
  } catch {
    throw formatError("Не удалось открыть файл резервной копии.", "BACKUP_OPEN_FAILED");
  }
  if (!stat.isFile() || stat.size <= 0) throw formatError();
  if (stat.size > backupContainer.maxContainerBytes) throw formatError("Файл резервной копии превышает допустимый размер.", "BACKUP_FILE_TOO_LARGE");
  let bytes;
  try {
    bytes = readFileSync(path);
  } catch {
    throw formatError("Не удалось прочитать файл резервной копии.", "BACKUP_READ_FAILED");
  }
  return decryptBackupPayload(bytes, password);
}
