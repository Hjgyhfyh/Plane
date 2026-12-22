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
