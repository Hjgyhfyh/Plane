import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { unlockVaultKey } from "../desktop/vault-key.mjs";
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
