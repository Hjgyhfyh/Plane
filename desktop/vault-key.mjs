import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { existsSync, linkSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { argon2id } from "hash-wasm";
import { databaseKind, vaultPaths } from "../vault-paths.js";

/**
 * @typedef {{
 *   isAsyncEncryptionAvailable(): Promise<boolean>,
 *   encryptStringAsync(value: string): Promise<Buffer>,
 *   decryptStringAsync(value: Buffer): Promise<{ result: string, shouldReEncrypt: boolean, isTemporarilyUnavailable?: boolean }>,
 * }} SafeStorageLike
 */

const kdf = { memory: 65_536, passes: 3, parallelism: 1, tagLength: 32 };
const aad = Buffer.from("Plane vault key v1");

/**
 * @param {string} code
 * @param {string} message
 * @param {Record<string, unknown>} [params]
 * @returns {Error & { code: string, params: Record<string, unknown> }}
 */
function vaultError(code, message, params = {}) {
  return Object.assign(new Error(message), { code, params });
}

/** @param {string} value @param {number} length @returns {Buffer} */
function bytes(value, length) {
  if (typeof value !== "string") throw vaultError("VAULT_HEADER_DAMAGED", "Повреждён заголовок ключа Plane.");
  const buffer = Buffer.from(value, "base64");
  if (buffer.length !== length || buffer.toString("base64") !== value) {
    throw vaultError("VAULT_HEADER_DAMAGED", "Повреждён заголовок ключа Plane.");
  }
  return buffer;
}

/** @param {string} password @param {Buffer} salt @returns {Promise<Buffer>} */
async function passwordKey(password, salt) {
  const message = Buffer.from(password, "utf8");
  try {
    return await argon2id({
      password: message, salt, parallelism: kdf.parallelism, iterations: kdf.passes,
      memorySize: kdf.memory, hashLength: kdf.tagLength, outputType: "binary",
    }).then((hash) => Buffer.from(hash));
  } finally {
    message.fill(0);
  }
}

/** @param {Buffer} secret @param {string} password @returns {Promise<string>} */
async function wrapKey(secret, password) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await passwordKey(password, salt);
  try {
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(aad);
    const encrypted = Buffer.concat([cipher.update(secret), cipher.final()]);
    return JSON.stringify({
      version: 1, kdf, salt: salt.toString("base64"), iv: iv.toString("base64"),
      encrypted: encrypted.toString("base64"), tag: cipher.getAuthTag().toString("base64"),
    });
  } finally {
    key.fill(0);
  }
}

/** @param {string} value @param {string} password @returns {Promise<Buffer>} */
async function unwrapKey(value, password) {
  let envelope;
  try {
    envelope = JSON.parse(value);
  } catch {
    throw vaultError("VAULT_HEADER_DAMAGED", "Повреждён заголовок ключа Plane.");
  }
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    throw vaultError("VAULT_HEADER_DAMAGED", "Повреждён заголовок ключа Plane.");
  }
  if (envelope.version !== 1 || !envelope.kdf || typeof envelope.kdf !== "object" ||
      Array.isArray(envelope.kdf) || Object.entries(kdf).some(([field, amount]) => envelope.kdf[field] !== amount)) {
    throw vaultError("VAULT_VERSION_INCOMPATIBLE", "Версия ключа Plane несовместима с приложением.");
  }
  const salt = bytes(envelope.salt, 16);
  const iv = bytes(envelope.iv, 12);
  const tag = bytes(envelope.tag, 16);
  const encrypted = bytes(envelope.encrypted, 32);
  const key = await passwordKey(password, salt);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    const secret = decipher.update(encrypted);
    try {
      decipher.final();
      return secret;
    } catch {
      secret.fill(0);
      throw vaultError("VAULT_WRONG_PASSWORD", "Неверный мастер-пароль или повреждён ключ Plane.");
    }
  } finally {
    key.fill(0);
  }
}

/** @param {string} path @param {string} value @param {SafeStorageLike} safeStorage @param {boolean} replace */
async function saveKey(path, value, safeStorage, replace) {
  const encrypted = await safeStorage.encryptStringAsync(value);
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temp, JSON.stringify({ version: 1, encrypted: encrypted.toString("base64") }), {
      flag: "wx", mode: 0o600, flush: true,
    });
    if (replace) renameSync(temp, path);
    else linkSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

/**
 * @param {{ directory: string, password: string, safeStorage: SafeStorageLike, allowCreate?: boolean }} options
 * @returns {Promise<Buffer>}
 */
export async function unlockVaultKey({ directory, password, safeStorage, allowCreate = true }) {
  const paths = vaultPaths(directory);
  if (typeof password !== "string" || !password.length || Buffer.byteLength(password) > 1024) {
    throw vaultError("VAULT_PASSWORD_LENGTH", "Введите мастер-пароль длиной до 1024 байт.");
  }
  if (!await safeStorage.isAsyncEncryptionAvailable()) {
    throw vaultError("VAULT_PROTECTOR_UNAVAILABLE", "Защита ключей Windows сейчас недоступна.");
  }
  if (existsSync(paths.key)) {
    let decoded;
    try {
      const { version, encrypted } = JSON.parse(readFileSync(paths.key, "utf8"));
      if (version !== 1 || typeof encrypted !== "string" || !encrypted.length || encrypted.length > 12_000) {
        throw new Error("Invalid key envelope");
      }
      decoded = await safeStorage.decryptStringAsync(Buffer.from(encrypted, "base64"));
      if (!decoded || typeof decoded !== "object" || decoded.isTemporarilyUnavailable ||
          typeof decoded.result !== "string" || !decoded.result) throw new Error("Key unavailable");
    } catch {
      throw vaultError("VAULT_KEY_UNAVAILABLE", "Ключ Plane недоступен в этом профиле Windows или повреждён.");
    }
    const secret = await unwrapKey(decoded.result, password);
    if (decoded.shouldReEncrypt) {
      try {
        await saveKey(paths.key, decoded.result, safeStorage, true);
      } catch (error) {
        secret.fill(0);
        throw error;
      }
    }
    return secret;
  }
  if (!allowCreate || existsSync(paths.marker) || existsSync(paths.recovery) || databaseKind(paths.database) === "protected") {
    throw vaultError("VAULT_KEY_MISSING",
      "Ключ существующего хранилища Plane отсутствует. Восстановите файл ключа в исходном профиле Windows.");
  }
  if ([...password].length < 12) {
    throw vaultError("VAULT_PASSWORD_SHORT", "Новый мастер-пароль должен содержать не менее 12 символов.");
  }
  const secret = randomBytes(32);
  try {
    await saveKey(paths.key, await wrapKey(secret, password), safeStorage, false);
    return secret;
  } catch (error) {
    secret.fill(0);
    throw error;
  }
}
