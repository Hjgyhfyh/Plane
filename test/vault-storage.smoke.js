import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { renameSync } from "node:fs";
import { readFile, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import { openBackups } from "../backups.js";
import { schemaVersion } from "../migrations.js";
import { databaseKind, vaultPaths } from "../vault-paths.js";
import { openCipher, openProtectedBackups } from "../vault-storage.js";
import { fixtureCredentials, temporaryDirectory } from "./fixtures.js";

const nativeBinding = resolve(process.env.PLANE_TEST_SQLCIPHER ?? "release/win-unpacked/resources/runtime/sqlcipher.node");
const synthetic = "test-only-auth-key-canary";
const secondCanary = "test-only-proxy-password";
const allow = { skip: process.platform !== "win32" };

function fixtureLegacy(directory) {
  const paths = vaultPaths(directory);
  const db = new Database(paths.database);
  try {
    db.exec(`CREATE TABLE accounts (id TEXT PRIMARY KEY, profile TEXT NOT NULL, session TEXT NOT NULL, updated INTEGER NOT NULL);
      CREATE TABLE telegram_credentials (id INTEGER PRIMARY KEY, apiId INTEGER NOT NULL, apiHash TEXT NOT NULL)`);
    db.prepare("INSERT INTO accounts (id, profile, session, updated) VALUES (?, ?, ?, ?)").run("101",
      JSON.stringify({ id: "101", name: "Synthetic profile", premiumEndsOn: "2027-01-31", notes: "Existing memo" }),
      synthetic, 123);
  } finally {
    db.close();
  }
  return paths;
}

const settings = {
  TELEGRAM_API_ID: fixtureCredentials.apiId, TELEGRAM_API_HASH: fixtureCredentials.apiHash,
  PLANE_TELEGRAM_PROXY: "socks5://fixture:" + secondCanary + "@192.0.2.1:8080",
};

test("migrates v0 and restores the encrypted snapshot while preserving current Telegram pauses", allow, async (t) => {
  const directory = await temporaryDirectory(t);
  const paths = fixtureLegacy(directory);
  const key = randomBytes(32);
  t.after(() => key.fill(0));
  const options = { directory, nativeBinding, key, settings };
  const store = openProtectedBackups(options);
  try {
    assert.equal(store.session("101"), synthetic);
    assert.equal(store.profile("101").premiumEndsOnSource, "manual");
    assert.equal(store.profile("101").notes, "Existing memo");
    assert.deepEqual(store.credentials(), { apiId: 12345, apiHash: fixtureCredentials.apiHash });
    assert.equal(store.setting("telegram-proxy"), settings.PLANE_TELEGRAM_PROXY);
    assert.throws(() => openProtectedBackups(options), { code: "SQLITE_BUSY" });
    store.save({ id: "102", name: "After migration" }, "synthetic-second-session");
    store.setUnknownPause(60_000);
    store.setPause("global", "FLOOD_WAIT", 90_000);
    store.setPause("key:synthetic", "AUTH_KEY_DUPLICATED", null);
    const folder = store.createFolder("Synthetic local group");
    store.setNotes("101", "Synthetic private memo");
    store.moveAccount("101", folder.id);
  } finally {
    store.close();
  }
  for (const path of [paths.database, paths.recovery]) {
    const raw = await readFile(path);
    assert.equal(raw.includes(synthetic), false);
    assert.equal(raw.includes(secondCanary), false);
    assert.equal(raw.includes(Buffer.from("Synthetic private memo")), false);
    assert.equal(raw.includes(Buffer.from("Synthetic local group")), false);
    assert.equal(databaseKind(path), "protected");
    const plain = new Database(path, { readonly: true });
    try {
      assert.throws(() => plain.prepare("SELECT count(*) FROM accounts").get(), { code: "SQLITE_NOTADB" });
    } finally {
      plain.close();
    }
    const db = openCipher(path, nativeBinding, key);
    try {
      assert.equal(db.pragma("cipher_version", { simple: true }), "4.22.0 community");
      assert.equal(db.pragma("user_version", { simple: true }), schemaVersion);
      assert.deepEqual(db.pragma("cipher_integrity_check"), []);
      assert.deepEqual(db.pragma("foreign_key_check"), []);
      assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
    } finally {
      db.close();
    }
  }
  const original = await readFile(paths.database);
  const wrongKey = randomBytes(32);
  assert.throws(() => openProtectedBackups({ ...options, key: wrongKey }), { code: "SQLITE_NOTADB" });
  wrongKey.fill(0);
  assert.deepEqual(await readFile(paths.database), original);
  assert.throws(() => openBackups(directory), /защищено/);

  const reopenedLocal = openProtectedBackups(options);
  try {
    const folderId = reopenedLocal.listFolders()[0]?.id;
    assert.ok(folderId);
    assert.equal(reopenedLocal.profile("101").notes, "Synthetic private memo");
    assert.equal(reopenedLocal.profile("101").folderId, folderId);
    const version = reopenedLocal.sessionEntry("101").version;
    const refreshed = reopenedLocal.updateProfile("101", version, {
      name: "Refreshed", notes: "must not overwrite", folderId: null,
    }, undefined, {});
    assert.equal(refreshed.name, "Refreshed");
    assert.equal(refreshed.notes, "Synthetic private memo");
    assert.equal(refreshed.folderId, folderId);
  } finally {
    reopenedLocal.close();
  }
  const beforeRestore = await readFile(paths.database);

  const restored = openProtectedBackups({ ...options, recover: true });
  try {
    assert.deepEqual(restored.list().map(({ id }) => id), ["101"]);
    assert.equal(restored.session("101"), synthetic);
    assert.deepEqual(restored.pause("global", 50_000), { scope: "global", code: "FLOOD_WAIT", retryAt: 90_000 });
    assert.deepEqual(restored.pause("global", 90_000), {
      scope: "global", code: "FLOOD_WAIT_UNKNOWN", retryAt: null, resumeAfter: 60_000,
    });
    assert.equal(restored.pause("key:synthetic", 90_000).code, "AUTH_KEY_DUPLICATED");
  } finally {
    restored.close();
  }
  const preserved = (await readdir(directory)).find((name) => name.startsWith("accounts-before-restore-"));
  assert.ok(preserved);
  assert.deepEqual(await readFile(join(directory, preserved)), beforeRestore);
});

test("keeps the original intact across disk exhaustion and resumes after the switch was interrupted", allow, async (t) => {
  const directory = await temporaryDirectory(t);
  const paths = fixtureLegacy(directory);
  const key = randomBytes(32);
  t.after(() => key.fill(0));
  const original = await readFile(paths.database);
  const options = { directory, nativeBinding, key };
  assert.throws(() => openProtectedBackups({
    ...options,
    publish() { throw Object.assign(new Error("synthetic disk full"), { code: "ENOSPC" }); },
  }), { code: "ENOSPC" });
  assert.deepEqual(await readFile(paths.database), original);
  await assert.rejects(() => readFile(paths.marker), { code: "ENOENT" });

  assert.throws(() => openProtectedBackups({
    ...options,
    publish(source, destination) {
      renameSync(source, destination);
      throw new Error("synthetic interruption after switch");
    },
  }), /after switch/);
  assert.equal(databaseKind(paths.database), "protected");
  const reopened = openProtectedBackups(options);
  try {
    assert.equal(reopened.session("101"), synthetic);
  } finally {
    reopened.close();
  }
  await rm(paths.database);
  assert.throws(() => openProtectedBackups(options), /отсутствует или повреждена/);
  assert.equal(databaseKind(paths.database), "missing");
  const recovered = openProtectedBackups({ ...options, recover: true });
  try {
    assert.equal(recovered.session("101"), synthetic);
  } finally {
    recovered.close();
  }
});
