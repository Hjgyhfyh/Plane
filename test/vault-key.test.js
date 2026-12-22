import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import Database from "better-sqlite3";
import {
  canCreateHelloVault, createHelloVaultKey, unlockVaultKey, unlockVaultKeyHello, vaultKeyMode, vaultKeyStatus,
} from "../desktop/vault-key.mjs";
import { vaultPaths } from "../vault-paths.js";
import { temporaryDirectory } from "./fixtures.js";

const password = "Synthetic master password";

function fakeWindowsProfile() {
  const owned = new Map();
  return {
    async isAsyncEncryptionAvailable() { return true; },
    async encryptStringAsync(value) {
      const handle = randomBytes(32);
      owned.set(handle.toString("base64"), value);
      return handle;
    },
    async decryptStringAsync(handle) {
      const result = owned.get(handle.toString("base64"));
      if (!result) throw new Error("Different test profile");
      return { result, shouldReEncrypt: false };
    },
  };
}

test("the vault key requires both the Windows protector and the master password", async (t) => {
  const directory = await temporaryDirectory(t);
  const safeStorage = fakeWindowsProfile();
  const open = (password, protector = safeStorage) => unlockVaultKey({ directory, password, safeStorage: protector });
  const key = await open(password);
  try {
    assert.equal(key.length, 32);
    const stored = JSON.parse(await readFile(vaultPaths(directory).key, "utf8"));
    const { result } = await safeStorage.decryptStringAsync(Buffer.from(stored.encrypted, "base64"));
    assert.equal(result.includes(key.toString("hex")), false);
    assert.equal(result.includes(key.toString("base64")), false);
    assert.equal(JSON.parse(result).kdf.memory, 65_536);
    await assert.rejects(() => open("Wrong synthetic password"), /Неверный мастер-пароль/);
    await assert.rejects(() => open(password, fakeWindowsProfile()), /профиле Windows/);
    const reopened = await open(password);
    assert.deepEqual(reopened, key);
    reopened.fill(0);
  } finally {
    key.fill(0);
  }
});

test("never creates a replacement key for an existing protected file", async (t) => {
  const directory = await temporaryDirectory(t);
  const paths = vaultPaths(directory);
  const syntheticHeader = randomBytes(64);
  await writeFile(paths.database, syntheticHeader);
  await assert.rejects(
    () => unlockVaultKey({ directory, password, safeStorage: fakeWindowsProfile() }),
    /Ключ существующего хранилища/,
  );
  assert.deepEqual(await readFile(paths.database), syntheticHeader);
  await assert.rejects(() => readFile(paths.key), { code: "ENOENT" });
});

test("never creates a replacement key while a vault marker or recovery snapshot exists", async (t) => {
  for (const field of ["marker", "recovery"]) {
    const directory = await temporaryDirectory(t);
    const paths = vaultPaths(directory);
    await writeFile(paths[field], "synthetic existing vault state\n");
    await assert.rejects(
      () => unlockVaultKey({ directory, password, safeStorage: fakeWindowsProfile() }),
      /Ключ существующего хранилища/,
    );
    assert.equal(await readFile(paths[field], "utf8"), "synthetic existing vault state\n");
    await assert.rejects(() => readFile(paths.key), { code: "ENOENT" });
  }
});

test("rejects damaged or incompatible key envelopes with a clear error", async (t) => {
  /** @type {Array<[string, RegExp]>} */
  const envelopes = [
    ["{not json", /Повреждён заголовок ключа Plane/],
    ["null", /Повреждён заголовок ключа Plane/],
    ["[]", /Повреждён заголовок ключа Plane/],
    [JSON.stringify({ version: 1, kdf: { memory: 65_536, passes: 3, parallelism: 1, tagLength: 32 }, salt: 1 }), /Повреждён заголовок ключа Plane/],
    [JSON.stringify({ version: 2 }), /несовместима/],
    [JSON.stringify({ version: 1, kdf: { memory: 1024, passes: 3, parallelism: 1, tagLength: 32 } }), /несовместима/],
  ];
  for (const [result, expected] of envelopes) {
    const directory = await temporaryDirectory(t);
    await writeFile(vaultPaths(directory).key, JSON.stringify({ version: 1, encrypted: randomBytes(24).toString("base64") }));
    const safeStorage = {
      async isAsyncEncryptionAvailable() { return true; },
      async encryptStringAsync() { return Buffer.from("fixture-encrypted"); },
      async decryptStringAsync() { return { result, shouldReEncrypt: false }; },
    };
    await assert.rejects(() => unlockVaultKey({ directory, password, safeStorage }), expected);
  }
});

test("re-encrypts a rotated Windows protector without changing the vault key", async (t) => {
  const directory = await temporaryDirectory(t);
  const owned = new Map();
  let writes = 0;
  const safeStorage = {
    async isAsyncEncryptionAvailable() { return true; },
    async encryptStringAsync(value) {
      writes++;
      const handle = randomBytes(32);
      owned.set(handle.toString("base64"), value);
      return handle;
    },
    async decryptStringAsync(handle) {
      const result = owned.get(handle.toString("base64"));
      if (!result) throw new Error("Different test profile");
      return { result, shouldReEncrypt: writes === 1 };
    },
  };
  const key = await unlockVaultKey({ directory, password, safeStorage });
  const before = JSON.parse(await readFile(vaultPaths(directory).key, "utf8")).encrypted;
  const reopened = await unlockVaultKey({ directory, password, safeStorage });
  const after = JSON.parse(await readFile(vaultPaths(directory).key, "utf8")).encrypted;
  assert.notEqual(after, before);
  assert.equal(writes, 2);
  assert.deepEqual(reopened, key);
  const again = await unlockVaultKey({ directory, password, safeStorage });
  assert.deepEqual(again, key);
  for (const value of [key, reopened, again]) value.fill(0);
});

function inspectableWindowsProfile() {
  const owned = new Map();
  const state = { writes: 0, shouldReEncrypt: false, failEncrypt: false };
  return {
    state,
    owned,
    async isAsyncEncryptionAvailable() { return true; },
    async encryptStringAsync(value) {
      if (state.failEncrypt) throw new Error("synthetic disk full");
      state.writes++;
      const handle = randomBytes(32);
      owned.set(handle.toString("base64"), value);
      return handle;
    },
    async decryptStringAsync(handle) {
      const result = owned.get(handle.toString("base64"));
      if (!result) throw new Error("Different test profile");
      return { result, shouldReEncrypt: state.shouldReEncrypt };
    },
  };
}

/**
 * @param {{ available?: boolean, code?: string, confirmed?: boolean, onProtect?: () => void | Promise<void> }} [options]
 */
function fakeHelloProvider({ available = true, code, confirmed = true, onProtect } = {}) {
  /** @type {Map<string, { secret: Buffer, wrapped: string }>} */
  const keys = new Map();
  const calls = { availability: 0, protect: 0, recover: 0, delete: 0, prompts: 0 };
  const provider = {
    calls,
    keys,
    setAvailable(value, nextCode = "NOT_CONFIGURED") { available = value; code = nextCode; },
    setConfirmed(value) { confirmed = value; },
    async availability() {
      calls.availability++;
      return available ? { available: true } : { available: false, code };
    },
    async protectSecret(secret) {
      calls.protect++;
      const keyName = "Plane Vault " + randomUUID();
      const wrapped = randomBytes(256).toString("base64");
      keys.set(keyName, { secret: Buffer.from(secret), wrapped });
      if (onProtect) await onProtect();
      return { keyName, wrapped };
    },
    /** @param {{ keyName?: string, wrapped?: string }} [secret] */
    async recoverSecret({ keyName, wrapped } = {}) {
      calls.recover++;
      const entry = keys.get(keyName ?? "");
      if (!entry || entry.wrapped !== wrapped) {
        throw Object.assign(new Error("synthetic missing key"), { code: "KEY_NOT_FOUND" });
      }
      if (!confirmed) throw Object.assign(new Error("synthetic cancelled"), { code: "CANCELLED" });
      calls.prompts++;
      return Buffer.from(entry.secret);
    },
    async deleteKey(keyName) {
      calls.delete++;
      keys.delete(keyName);
    },
  };
  return provider;
}

async function readHelloEnvelope(directory, safeStorage) {
  const outer = JSON.parse(await readFile(vaultPaths(directory).key, "utf8"));
  assert.equal(outer.version, 1);
  assert.equal(outer.mode, "windows-hello");
  const decoded = await safeStorage.decryptStringAsync(Buffer.from(outer.encrypted, "base64"));
  return { outer, inner: JSON.parse(decoded.result) };
}

test("creates a fresh Windows Hello vault and opens it only after real confirmation", async (t) => {
  const directory = await temporaryDirectory(t);
  const safeStorage = inspectableWindowsProfile();
  const helloProvider = fakeHelloProvider();
  assert.equal(canCreateHelloVault(directory), true);
  const key = await createHelloVaultKey({ directory, safeStorage, helloProvider });
  try {
    assert.equal(key.length, 32);
    assert.equal(helloProvider.calls.availability, 1);
    assert.equal(helloProvider.calls.protect, 1);
    assert.equal(vaultKeyMode(directory), "windows-hello");
    assert.deepEqual(vaultKeyStatus(directory), { configured: true, mode: "windows-hello", fresh: false });
    const { outer, inner } = await readHelloEnvelope(directory, safeStorage);
    assert.equal(inner.version, 1);
    assert.equal(inner.mode, "windows-hello");
    assert.equal(inner.algorithm, "RSA-OAEP-SHA256");
    assert.match(inner.keyName, /^Plane Vault [0-9a-f-]{36}$/);
    assert.equal(Buffer.from(inner.encryptedSecret, "base64").length, 256);
    const raw = JSON.stringify({ outer, inner });
    assert.equal(raw.includes(key.toString("hex")), false);
    assert.equal(raw.includes(key.toString("base64")), false);
    const before = await readFile(vaultPaths(directory).key, "utf8");
    helloProvider.setConfirmed(false);
    await assert.rejects(
      () => unlockVaultKeyHello({ directory, safeStorage, helloProvider }),
      /Подтверждение Windows Hello отменено или не выполнено/,
    );
    assert.equal(helloProvider.calls.prompts, 0);
    assert.equal(await readFile(vaultPaths(directory).key, "utf8"), before);
    helloProvider.setConfirmed(true);
    const reopened = await unlockVaultKeyHello({ directory, safeStorage, helloProvider });
    assert.deepEqual(reopened, key);
    assert.equal(helloProvider.calls.prompts, 1);
    await assert.rejects(
      () => unlockVaultKey({ directory, password, safeStorage }),
      /Windows Hello/,
    );
    assert.equal(await readFile(vaultPaths(directory).key, "utf8"), before);
    assert.equal(vaultKeyMode(directory), "windows-hello");
    reopened.fill(0);
  } finally {
    key.fill(0);
  }
});

test("never offers or creates a Windows Hello vault over password or damaged key state", async (t) => {
  const directory = await temporaryDirectory(t);
  const safeStorage = inspectableWindowsProfile();
  const helloProvider = fakeHelloProvider();
  const key = await unlockVaultKey({ directory, password, safeStorage });
  try {
    assert.equal(vaultKeyMode(directory), "password");
    assert.deepEqual(vaultKeyStatus(directory), { configured: true, mode: "password", fresh: false });
    await assert.rejects(() => createHelloVaultKey({ directory, safeStorage, helloProvider }), /уже создано/);
    await assert.rejects(
      () => unlockVaultKeyHello({ directory, safeStorage, helloProvider }),
      /мастер-паролем/,
    );
    assert.equal(helloProvider.calls.availability, 0);
    assert.equal(helloProvider.calls.protect, 0);
    const reopened = await unlockVaultKey({ directory, password, safeStorage });
    assert.deepEqual(reopened, key);
    reopened.fill(0);
  } finally {
    key.fill(0);
  }

  for (const damaged of ["{not json", JSON.stringify({ version: 1, mode: "future", encrypted: "synthetic" }), JSON.stringify({ version: 2, encrypted: "synthetic" })]) {
    const other = await temporaryDirectory(t);
    const paths = vaultPaths(other);
    await writeFile(paths.key, damaged);
    const status = vaultKeyStatus(other);
    assert.equal(status.configured, true);
    assert.equal(status.fresh, false);
    await assert.rejects(
      () => createHelloVaultKey({ directory: other, safeStorage, helloProvider }),
      /уже создано/,
    );
    await assert.rejects(
      () => unlockVaultKeyHello({ directory: other, safeStorage, helloProvider }),
      /Повреждён|несовместима/,
    );
    assert.equal(await readFile(paths.key, "utf8"), damaged);
    assert.equal(helloProvider.calls.protect, 0);
  }

  const missing = await temporaryDirectory(t);
  await assert.rejects(
    () => unlockVaultKeyHello({ directory: missing, safeStorage, helloProvider }),
    /ещё не создано/,
  );
  const marked = await temporaryDirectory(t);
  await writeFile(vaultPaths(marked).marker, "1\n");
  await assert.rejects(
    () => unlockVaultKeyHello({ directory: marked, safeStorage, helloProvider }),
    /Ключ существующего хранилища/,
  );
  assert.equal(helloProvider.calls.protect, 0);
});

test("keeps old databases, legacy settings, migration and recovery on the password path", async (t) => {
  const helloProvider = fakeHelloProvider();
  const safeStorage = inspectableWindowsProfile();
  const legacyDirectory = await temporaryDirectory(t);
  const legacyDb = new Database(vaultPaths(legacyDirectory).database);
  try {
    legacyDb.exec("CREATE TABLE accounts (id TEXT PRIMARY KEY, profile TEXT NOT NULL, session TEXT NOT NULL, updated INTEGER NOT NULL)");
  } finally {
    legacyDb.close();
  }
  const cases = [
    async (directory) => { await writeFile(vaultPaths(directory).marker, "1\n"); },
    async (directory) => { await writeFile(vaultPaths(directory).recovery, "synthetic recovery\n"); },
    async (directory) => { await writeFile(vaultPaths(directory).database, randomBytes(64)); },
    async (directory) => { await writeFile(vaultPaths(directory).database, ""); },
    async (directory) => { await writeFile(vaultPaths(directory).database, "SQLite format 3\0synthetic legacy header"); },
    async (directory) => { await writeFile(vaultPaths(directory).database, await readFile(vaultPaths(legacyDirectory).database)); },
    async (directory) => { await writeFile(vaultPaths(directory).database + "-wal", "synthetic leftover wal"); },
    async (directory) => { await writeFile(vaultPaths(directory).database + "-journal", "synthetic leftover journal"); },
    async (directory) => { await writeFile(directory + "/.env", "TELEGRAM_API_ID=1\n"); },
  ];
  for (const prepare of cases) {
    const directory = await temporaryDirectory(t);
    await prepare(directory);
    assert.equal(canCreateHelloVault(directory), false);
    assert.equal(vaultKeyStatus(directory).fresh, false);
    await assert.rejects(
      () => createHelloVaultKey({ directory, safeStorage, helloProvider }),
      /только для нового хранилища/,
    );
    await assert.rejects(() => readFile(vaultPaths(directory).key), { code: "ENOENT" });
  }
  assert.equal(helloProvider.calls.availability, 0);
  assert.equal(helloProvider.calls.protect, 0);

  const envDirectory = await temporaryDirectory(t);
  await writeFile(envDirectory + "/.env", "TELEGRAM_API_ID=1\n");
  const key = await unlockVaultKey({ directory: envDirectory, password, safeStorage });
  try {
    assert.equal(vaultKeyMode(envDirectory), "password");
  } finally {
    key.fill(0);
  }
});

test("rejects Hello creation when legacy state appears while protectSecret is running", async (t) => {
  const safeStorage = inspectableWindowsProfile();
  const cases = [
    {
      name: "legacy database",
      create: async (directory) => { await writeFile(vaultPaths(directory).database, "SQLite format 3\0synthetic legacy header"); },
      password: async (directory) => {
        const key = await unlockVaultKey({ directory, password, safeStorage });
        key.fill(0);
        assert.equal(vaultKeyMode(directory), "password");
      },
    },
    {
      name: ".env settings",
      create: async (directory) => { await writeFile(directory + "/.env", "TELEGRAM_API_ID=1\n"); },
      password: async (directory) => {
        const key = await unlockVaultKey({ directory, password, safeStorage });
        key.fill(0);
        assert.equal(vaultKeyMode(directory), "password");
      },
    },
    {
      name: "vault marker",
      create: async (directory) => { await writeFile(vaultPaths(directory).marker, "1\n"); },
      password: async (directory) => {
        await assert.rejects(() => unlockVaultKey({ directory, password, safeStorage }), /Ключ существующего хранилища/);
        await assert.rejects(() => readFile(vaultPaths(directory).key), { code: "ENOENT" });
      },
    },
  ];
  for (const testCase of cases) {
    const directory = await temporaryDirectory(t);
    const helloProvider = fakeHelloProvider({ onProtect: () => testCase.create(directory) });
    await assert.rejects(
      () => createHelloVaultKey({ directory, safeStorage, helloProvider }),
      /только для нового хранилища/,
      testCase.name,
    );
    assert.equal(helloProvider.calls.availability, 1, testCase.name);
    assert.equal(helloProvider.calls.protect, 1, testCase.name);
    assert.equal(helloProvider.calls.delete, 1, testCase.name);
    assert.equal(helloProvider.keys.size, 0, testCase.name);
    await assert.rejects(() => readFile(vaultPaths(directory).key), { code: "ENOENT" });
    assert.equal(canCreateHelloVault(directory), false, testCase.name);
    const leftovers = (await readdir(directory)).filter((name) => name.startsWith("vault-key.json."));
    assert.deepEqual(leftovers, [], testCase.name);
    await testCase.password(directory);
  }
});

test("rejects Hello creation when legacy state appears before key publication", async (t) => {
  const directory = await temporaryDirectory(t);
  const base = inspectableWindowsProfile();
  let createdDuringSave = false;
  const safeStorage = {
    ...base,
    async encryptStringAsync(value) {
      if (!createdDuringSave) {
        createdDuringSave = true;
        await writeFile(vaultPaths(directory).database, "SQLite format 3\0synthetic legacy header");
      }
      return base.encryptStringAsync(value);
    },
  };
  const helloProvider = fakeHelloProvider();
  await assert.rejects(
    () => createHelloVaultKey({ directory, safeStorage, helloProvider }),
    /только для нового хранилища/,
  );
  assert.equal(createdDuringSave, true);
  assert.equal(helloProvider.calls.protect, 1);
  assert.equal(helloProvider.calls.delete, 1);
  assert.equal(helloProvider.keys.size, 0);
  await assert.rejects(() => readFile(vaultPaths(directory).key), { code: "ENOENT" });
  const leftovers = (await readdir(directory)).filter((name) => name.startsWith("vault-key.json."));
  assert.deepEqual(leftovers, []);
});

test("keeps a published Hello key consistent when temporary-file cleanup fails after linking", async (t) => {
  const directory = await temporaryDirectory(t);
  const safeStorage = inspectableWindowsProfile();
  const helloProvider = fakeHelloProvider();
  const originalRmSync = fs.rmSync;
  let cleanupFailures = 0;
  fs.rmSync = function patchedRmSync(path, options) {
    if (typeof path === "string" && /vault-key\.json\..*\.tmp$/.test(path)) {
      cleanupFailures++;
      throw Object.assign(new Error("synthetic locked temporary file"), { code: "EBUSY" });
    }
    return originalRmSync.call(fs, path, options);
  };
  syncBuiltinESMExports();
  let key;
  try {
    key = await createHelloVaultKey({ directory, safeStorage, helloProvider });
  } finally {
    fs.rmSync = originalRmSync;
    syncBuiltinESMExports();
  }
  try {
    assert.ok(key);
    assert.equal(key.length, 32);
    assert.ok(cleanupFailures >= 1);
    assert.equal(helloProvider.calls.delete, 0);
    assert.equal(helloProvider.keys.size, 1);
    assert.equal(vaultKeyMode(directory), "windows-hello");
    const reopened = await unlockVaultKeyHello({ directory, safeStorage, helloProvider });
    assert.deepEqual(reopened, key);
    reopened.fill(0);
  } finally {
    key?.fill(0);
  }
});

test("keeps password creation working when Windows Hello is unavailable, cancelled or fails to save", async (t) => {
  const directory = await temporaryDirectory(t);
  const safeStorage = inspectableWindowsProfile();
  const helloProvider = fakeHelloProvider({ available: false, code: "NOT_CONFIGURED" });
  await assert.rejects(
    () => createHelloVaultKey({ directory, safeStorage, helloProvider }),
    /не настроен в этом профиле Windows/,
  );
  assert.equal(helloProvider.calls.availability, 1);
  assert.equal(helloProvider.calls.protect, 0);
  assert.equal(canCreateHelloVault(directory), true);

  helloProvider.setAvailable(true);
  const originalProtect = helloProvider.protectSecret;
  helloProvider.protectSecret = async () => {
    throw Object.assign(new Error("synthetic cancelled"), { code: "CANCELLED" });
  };
  await assert.rejects(
    () => createHelloVaultKey({ directory, safeStorage, helloProvider }),
    /Подтверждение Windows Hello отменено или не выполнено/,
  );
  helloProvider.protectSecret = originalProtect;
  const key = await unlockVaultKey({ directory, password, safeStorage });
  try {
    assert.equal(vaultKeyMode(directory), "password");
    const reopened = await unlockVaultKey({ directory, password, safeStorage });
    assert.deepEqual(reopened, key);
    reopened.fill(0);
  } finally {
    key.fill(0);
  }

  const retry = await temporaryDirectory(t);
  const retryStorage = inspectableWindowsProfile();
  const retryHello = fakeHelloProvider();
  retryStorage.state.failEncrypt = true;
  await assert.rejects(
    () => createHelloVaultKey({ directory: retry, safeStorage: retryStorage, helloProvider: retryHello }),
    /synthetic disk full/,
  );
  assert.equal(retryHello.calls.protect, 1);
  assert.equal(retryHello.calls.delete, 1);
  assert.equal(retryHello.keys.size, 0);
  await assert.rejects(() => readFile(vaultPaths(retry).key), { code: "ENOENT" });
  assert.equal(canCreateHelloVault(retry), true);
  retryStorage.state.failEncrypt = false;
  const retryKey = await unlockVaultKey({ directory: retry, password, safeStorage: retryStorage });
  retryKey.fill(0);
  assert.equal(vaultKeyMode(retry), "password");
});

test("rotates the Windows protector of a Hello vault without creating another key", async (t) => {
  const directory = await temporaryDirectory(t);
  const safeStorage = inspectableWindowsProfile();
  const helloProvider = fakeHelloProvider();
  const key = await createHelloVaultKey({ directory, safeStorage, helloProvider });
  try {
    const beforeOuter = JSON.parse(await readFile(vaultPaths(directory).key, "utf8"));
    const before = await readHelloEnvelope(directory, safeStorage);
    safeStorage.state.shouldReEncrypt = true;
    const reopened = await unlockVaultKeyHello({ directory, safeStorage, helloProvider });
    assert.deepEqual(reopened, key);
    assert.equal(helloProvider.calls.protect, 1);
    assert.equal(helloProvider.calls.prompts, 1);
    const afterOuter = JSON.parse(await readFile(vaultPaths(directory).key, "utf8"));
    assert.notEqual(afterOuter.encrypted, beforeOuter.encrypted);
    assert.equal(afterOuter.mode, "windows-hello");
    const after = await readHelloEnvelope(directory, safeStorage);
    assert.equal(after.inner.keyName, before.inner.keyName);
    assert.equal(after.inner.encryptedSecret, before.inner.encryptedSecret);
    safeStorage.state.shouldReEncrypt = false;
    const again = await unlockVaultKeyHello({ directory, safeStorage, helloProvider });
    assert.deepEqual(again, key);
    assert.equal(helloProvider.calls.protect, 1);
    reopened.fill(0);
    again.fill(0);
  } finally {
    key.fill(0);
  }
});

test("rejects a Hello vault in another Windows profile or with a damaged envelope", async (t) => {
  const directory = await temporaryDirectory(t);
  const owner = inspectableWindowsProfile();
  const helloProvider = fakeHelloProvider();
  const key = await createHelloVaultKey({ directory, safeStorage: owner, helloProvider });
  try {
    const before = await readFile(vaultPaths(directory).key, "utf8");
    const stranger = inspectableWindowsProfile();
    await assert.rejects(
      () => unlockVaultKeyHello({ directory, safeStorage: stranger, helloProvider }),
      /профиле Windows/,
    );
    assert.equal(helloProvider.calls.recover, 0);
    await assert.rejects(
      () => createHelloVaultKey({ directory, safeStorage: stranger, helloProvider }),
      /уже создано/,
    );
    helloProvider.setConfirmed(true);
    const reopened = await unlockVaultKeyHello({ directory, safeStorage: owner, helloProvider });
    assert.deepEqual(reopened, key);
    reopened.fill(0);
    assert.equal(await readFile(vaultPaths(directory).key, "utf8"), before);

    const outer = JSON.parse(before);
    const { inner } = await readHelloEnvelope(directory, owner);
    const badInners = [
      "{not json",
      JSON.stringify({ ...inner, version: 2 }),
      JSON.stringify({ ...inner, mode: "password" }),
      JSON.stringify({ ...inner, algorithm: "RSA-OAEP-SHA1" }),
      JSON.stringify({ ...inner, keyName: "bad" }),
      JSON.stringify({ ...inner, encryptedSecret: "bad" }),
    ];
    for (const bad of badInners) {
      owner.owned.set(outer.encrypted, bad);
      await assert.rejects(
        () => unlockVaultKeyHello({ directory, safeStorage: owner, helloProvider }),
        /Повреждён|несовместима/,
      );
    }
    owner.owned.set(outer.encrypted, JSON.stringify({ ...inner, keyName: "Plane Vault " + randomUUID() }));
    await assert.rejects(
      () => unlockVaultKeyHello({ directory, safeStorage: owner, helloProvider }),
      /не найден/,
    );
    owner.owned.set(outer.encrypted, JSON.stringify(inner));
    const wrongSecret = fakeHelloProvider();
    const originalRecover = wrongSecret.recoverSecret;
    wrongSecret.recoverSecret = async () => Buffer.alloc(16);
    await assert.rejects(
      () => unlockVaultKeyHello({ directory, safeStorage: owner, helloProvider: wrongSecret }),
      /Повреждён/,
    );
    wrongSecret.recoverSecret = originalRecover;
    await assert.rejects(
      () => unlockVaultKeyHello({
        directory, safeStorage: owner,
        helloProvider: { recoverSecret: async () => { throw Object.assign(new Error("synthetic failure"), { code: "CONFIRMATION_FAILED" }); } },
      }),
      /не удалось подтвердить вход/,
    );
    assert.equal(JSON.parse(await readFile(vaultPaths(directory).key, "utf8")).mode, "windows-hello");
  } finally {
    key.fill(0);
  }
});
