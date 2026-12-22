import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { existsSync, linkSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { argon2id } from "hash-wasm";
import { databaseKind, vaultPaths } from "../vault-paths.js";

/**
 * @typedef {{
 *   isAsyncEncryptionAvailable(): Promise<boolean>,
 *   encryptStringAsync(value: string): Promise<Buffer>,
 *   decryptStringAsync(value: Buffer): Promise<{ result: string, shouldReEncrypt: boolean, isTemporarilyUnavailable?: boolean }>,
 * }} SafeStorageLike
 */

/**
 * @typedef {{
 *   availability?: () => Promise<{ available?: boolean, code?: string } | null | undefined>,
 *   protectSecret?: (secret: Buffer) => Promise<{ keyName?: unknown, wrapped?: unknown } | null | undefined>,
 *   recoverSecret?: (input: { keyName: string, wrapped: string }) => Promise<unknown>,
 *   deleteKey?: (keyName: string) => Promise<unknown> | unknown,
 * }} HelloProvider
 */

// Key file format:
// - Password vault: { version: 1, encrypted: base64(safeStorage(passwordEnvelope)) } (unchanged).
// - Windows Hello vault: { version: 1, mode: "windows-hello", encrypted: base64(safeStorage(helloEnvelope)) }.
//   helloEnvelope is { version: 1, mode: "windows-hello", algorithm: "RSA-OAEP-SHA256", keyName, encryptedSecret },
//   where encryptedSecret can only be decrypted by the non-exportable Hello-protected Windows CNG key.
// Absence of "mode" means password for compatibility. Unknown or damaged modes fail closed and never fall back
// to creating another key or to a weaker protector.

const kdf = { memory: 65_536, passes: 3, parallelism: 1, tagLength: 32 };
const aad = Buffer.from("Plane vault key v1");
const helloCipherBytes = 256;
const helloKeyName = /^Plane Vault [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * @param {string} code
 * @param {string} message
 * @param {Record<string, unknown>} [params]
 * @returns {Error & { code: string, params: Record<string, unknown> }}
 */
function vaultError(code, message, params = {}) {
  return Object.assign(new Error(message), { code, params });
}

/** @param {unknown} value @param {number} length @returns {Buffer} */
function bytes(value, length) {
  if (typeof value !== "string") throw vaultError("VAULT_HEADER_DAMAGED", "Повреждён заголовок ключа Plane.");
  const buffer = Buffer.from(value, "base64");
  if (buffer.length !== length || buffer.toString("base64") !== value) {
    throw vaultError("VAULT_HEADER_DAMAGED", "Повреждён заголовок ключа Plane.");
  }
  return buffer;
}

/** @param {unknown} value @param {number} length @returns {Buffer | null} */
function canonicalBase64(value, length) {
  if (typeof value !== "string") return null;
  const buffer = Buffer.from(value, "base64");
  if (buffer.length !== length || buffer.toString("base64") !== value) return null;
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

/** @param {string | undefined} code @returns {Error} */
function helloUnavailable(code) {
  /** @type {Record<string, string>} */
  const messages = {
    NOT_CONFIGURED: "Windows Hello не настроен в этом профиле Windows. Создайте мастер-пароль.",
    NOT_SUPPORTED: "Windows Hello не поддерживается на этом компьютере. Создайте мастер-пароль.",
    DISABLED_BY_POLICY: "Windows Hello отключён политикой Windows. Создайте мастер-пароль.",
    DEVICE_BUSY: "Устройство Windows Hello сейчас занято. Создайте мастер-пароль.",
    UNSUPPORTED_PLATFORM: "Windows Hello доступен только в Windows. Создайте мастер-пароль.",
  };
  return new Error((code && messages[code]) || "Windows Hello сейчас недоступен. Создайте мастер-пароль.");
}

/** @param {unknown} error @param {string} [action] @returns {Error} */
function helloFailure(error, action = "unlock") {
  /** @type {Record<string, string>} */
  const messages = {
    CANCELLED: "Подтверждение Windows Hello отменено или не выполнено.",
    KEY_NOT_FOUND: "Ключ Windows Hello для этого хранилища не найден в этом профиле Windows или был удалён.",
    UNSUPPORTED_PLATFORM: "Windows Hello доступен только в Windows.",
  };
  const code = error && typeof error === "object" ? /** @type {{ code?: string }} */ (error).code : undefined;
  const fallback = action === "create"
    ? "Не удалось создать защищённый ключ Windows Hello. Создайте мастер-пароль."
    : "Windows Hello сейчас недоступен или не удалось подтвердить вход в этом профиле Windows.";
  return new Error((code && messages[code]) || fallback);
}

/** @returns {Error} */
function helloOnlyFreshError() {
  return new Error("Хранилище без мастер-пароля доступно только для нового хранилища. Старые базы, перенос и восстановление открываются по мастер-паролю.");
}

/**
 * @param {string} path
 * @param {string} value
 * @param {SafeStorageLike} safeStorage
 * @param {{ replace?: boolean, mode?: string, beforePublish?: () => void }} [options]
 */
async function saveKey(path, value, safeStorage, { replace = false, mode = "password", beforePublish } = {}) {
  const encrypted = await safeStorage.encryptStringAsync(value);
  const temp = path + "." + randomUUID() + ".tmp";
  const stored = mode === "windows-hello"
    ? { version: 1, mode: "windows-hello", encrypted: encrypted.toString("base64") }
    : { version: 1, encrypted: encrypted.toString("base64") };
  try {
    writeFileSync(temp, JSON.stringify(stored), {
      flag: "wx", mode: 0o600, flush: true,
    });
    if (beforePublish) beforePublish();
    if (replace) renameSync(temp, path);
    else linkSync(temp, path);
  } finally {
    try {
      rmSync(temp, { force: true });
    } catch {
      // A locked temporary name after successful publication must not undo the published key.
    }
  }
}

/** @param {string} directory @returns {"windows-hello" | "password" | null} */
export function vaultKeyMode(directory) {
  const paths = vaultPaths(directory);
  if (!existsSync(paths.key)) return null;
  try {
    const stored = JSON.parse(readFileSync(paths.key, "utf8"));
    if (stored && typeof stored === "object" && !Array.isArray(stored) &&
        stored.version === 1 && stored.mode === "windows-hello") return "windows-hello";
  } catch {
    // Damaged key headers stay on the password path and fail there without creating a new key.
  }
  return "password";
}

/** @param {string} directory @returns {boolean} */
export function canCreateHelloVault(directory) {
  const paths = vaultPaths(directory);
  return !existsSync(paths.key) && !existsSync(paths.marker) && !existsSync(paths.recovery) &&
    !existsSync(paths.database + "-wal") && !existsSync(paths.database + "-journal") &&
    !existsSync(join(directory, ".env")) && databaseKind(paths.database) === "missing";
}

/** @param {string} directory @returns {{ configured: boolean, mode: "windows-hello" | "password" | null, fresh: boolean }} */
export function vaultKeyStatus(directory) {
  const paths = vaultPaths(directory);
  const configured = existsSync(paths.key);
  return {
    configured,
    mode: configured ? vaultKeyMode(directory) : null,
    fresh: canCreateHelloVault(directory),
  };
}

/**
 * @param {{ directory: string, safeStorage: SafeStorageLike, helloProvider?: HelloProvider, allowCreate?: boolean }} options
 * @returns {Promise<Buffer>}
 */
export async function createHelloVaultKey({ directory, safeStorage, helloProvider, allowCreate = true }) {
  const paths = vaultPaths(directory);
  if (existsSync(paths.key)) {
    throw new Error("Хранилище Plane уже создано. Пропустить мастер-пароль для существующего хранилища нельзя.");
  }
  if (!allowCreate) {
    throw new Error("Ключ существующего хранилища Plane отсутствует. Восстановите файл ключа в исходном профиле Windows.");
  }
  if (!canCreateHelloVault(directory)) throw helloOnlyFreshError();
  if (!await safeStorage.isAsyncEncryptionAvailable()) {
    throw new Error("Защита ключей Windows сейчас недоступна.");
  }
  let availability;
  try {
    availability = await helloProvider?.availability?.();
  } catch {
    availability = null;
  }
  if (availability?.available !== true) throw helloUnavailable(availability?.code);
  const secret = randomBytes(32);
  let created;
  try {
    try {
      if (!helloProvider || typeof helloProvider.protectSecret !== "function") {
        throw new Error("Windows Hello library is unavailable");
      }
      created = await helloProvider.protectSecret(secret);
    } catch (error) {
      throw helloFailure(error, "create");
    }
    // protectSecret can wait for Windows Hello confirmation. Recheck right after it returns so a legacy database,
    // migration snapshot, marker or .env that appeared meanwhile never gets wrapped with the new Hello key.
    if (!canCreateHelloVault(directory)) throw helloOnlyFreshError();
    if (!created || typeof created !== "object" || typeof created.keyName !== "string" ||
        !helloKeyName.test(created.keyName) || !canonicalBase64(created.wrapped, helloCipherBytes)) {
      throw new Error("Не удалось создать защищённый ключ Windows Hello.");
    }
    const inner = JSON.stringify({
      version: 1, mode: "windows-hello", algorithm: "RSA-OAEP-SHA256",
      keyName: created.keyName, encryptedSecret: created.wrapped,
    });
    await saveKey(paths.key, inner, safeStorage, {
      replace: false,
      mode: "windows-hello",
      beforePublish() {
        if (!canCreateHelloVault(directory)) throw helloOnlyFreshError();
      },
    });
    return secret;
  } catch (error) {
    if (created && typeof created.keyName === "string" && helloKeyName.test(created.keyName)) {
      try {
        await helloProvider?.deleteKey?.(created.keyName);
      } catch {
        // Best-effort cleanup of a key that has no saved envelope.
      }
    }
    secret.fill(0);
    throw error;
  }
}

/**
 * @param {{ directory: string, safeStorage: SafeStorageLike, helloProvider?: HelloProvider }} options
 * @returns {Promise<Buffer>}
 */
export async function unlockVaultKeyHello({ directory, safeStorage, helloProvider }) {
  const paths = vaultPaths(directory);
  if (!existsSync(paths.key)) {
    if (existsSync(paths.marker) || existsSync(paths.recovery) || databaseKind(paths.database) === "protected") {
      throw new Error("Ключ существующего хранилища Plane отсутствует. Восстановите файл ключа в исходном профиле Windows.");
    }
    throw new Error("Хранилище Plane ещё не создано. Создайте мастер-пароль или новое хранилище с Windows Hello.");
  }
  let outer;
  try {
    outer = JSON.parse(readFileSync(paths.key, "utf8"));
  } catch {
    throw new Error("Повреждён заголовок ключа Plane.");
  }
  if (!outer || typeof outer !== "object" || Array.isArray(outer)) {
    throw new Error("Повреждён заголовок ключа Plane.");
  }
  if (outer.version !== 1) {
    throw new Error("Версия ключа Plane несовместима с приложением.");
  }
  if (outer.mode === undefined || outer.mode === "password") {
    throw new Error("Хранилище Plane защищено мастер-паролем. Введите мастер-пароль.");
  }
  if (outer.mode !== "windows-hello" || typeof outer.encrypted !== "string" || !outer.encrypted.length ||
      outer.encrypted.length > 12_000) {
    throw new Error("Повреждён заголовок ключа Plane.");
  }
  if (!await safeStorage.isAsyncEncryptionAvailable()) {
    throw new Error("Защита ключей Windows сейчас недоступна.");
  }
  let decoded;
  try {
    decoded = await safeStorage.decryptStringAsync(Buffer.from(outer.encrypted, "base64"));
    if (!decoded || typeof decoded !== "object" || decoded.isTemporarilyUnavailable ||
        typeof decoded.result !== "string" || !decoded.result) throw new Error("Key unavailable");
  } catch {
    throw new Error("Ключ Plane недоступен в этом профиле Windows или повреждён.");
  }
  let inner;
  try {
    inner = JSON.parse(decoded.result);
  } catch {
    throw new Error("Повреждён заголовок ключа Plane.");
  }
  if (!inner || typeof inner !== "object" || Array.isArray(inner)) {
    throw new Error("Повреждён заголовок ключа Plane.");
  }
  if (inner.version !== 1) {
    throw new Error("Версия ключа Plane несовместима с приложением.");
  }
  if (inner.mode !== "windows-hello") {
    throw new Error("Повреждён заголовок ключа Plane.");
  }
  if (inner.algorithm !== "RSA-OAEP-SHA256") {
    throw new Error("Версия ключа Plane несовместима с приложением.");
  }
  if (typeof inner.keyName !== "string" || !helloKeyName.test(inner.keyName) ||
      !canonicalBase64(inner.encryptedSecret, helloCipherBytes)) {
    throw new Error("Повреждён заголовок ключа Plane.");
  }
  let secret;
  try {
    if (!helloProvider || typeof helloProvider.recoverSecret !== "function") {
      throw new Error("Windows Hello library is unavailable");
    }
    secret = await helloProvider.recoverSecret({ keyName: inner.keyName, wrapped: /** @type {string} */ (inner.encryptedSecret) });
  } catch (error) {
    throw helloFailure(error);
  }
  if (!Buffer.isBuffer(secret) || secret.length !== 32) {
    if (Buffer.isBuffer(secret)) secret.fill(0);
    throw new Error("Повреждён заголовок ключа Plane.");
  }
  if (decoded.shouldReEncrypt) {
    try {
      await saveKey(paths.key, decoded.result, safeStorage, { replace: true, mode: "windows-hello" });
    } catch (error) {
      secret.fill(0);
      throw error;
    }
  }
  return secret;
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
    /** @type {{ version?: unknown, mode?: unknown, encrypted?: unknown }} */
    let stored;
    try {
      const parsed = JSON.parse(readFileSync(paths.key, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
          parsed.version !== 1 || typeof parsed.encrypted !== "string" || !parsed.encrypted.length || parsed.encrypted.length > 12_000) {
        throw new Error("Invalid key envelope");
      }
      stored = parsed;
    } catch {
      throw new Error("Ключ Plane недоступен в этом профиле Windows или повреждён.");
    }
    if (stored.mode !== undefined && stored.mode !== "password") {
      if (stored.mode === "windows-hello") {
        throw new Error("Хранилище Plane защищено через Windows Hello. Подтвердите вход через Windows Hello.");
      }
      throw new Error("Версия ключа Plane несовместима с приложением.");
    }
    const encrypted = /** @type {string} */ (stored.encrypted);
    let decoded;
    try {
      decoded = await safeStorage.decryptStringAsync(Buffer.from(encrypted, "base64"));
      if (!decoded || typeof decoded !== "object" || decoded.isTemporarilyUnavailable ||
          typeof decoded.result !== "string" || !decoded.result) throw new Error("Key unavailable");
    } catch {
      throw vaultError("VAULT_KEY_UNAVAILABLE", "Ключ Plane недоступен в этом профиле Windows или повреждён.");
    }
    const secret = await unwrapKey(decoded.result, password);
    if (decoded.shouldReEncrypt) {
      try {
        await saveKey(paths.key, decoded.result, safeStorage, { replace: true });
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
    await saveKey(paths.key, await wrapKey(secret, password), safeStorage, { replace: false });
    return secret;
  } catch (error) {
    secret.fill(0);
    throw error;
  }
}
