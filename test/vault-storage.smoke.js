import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, renameSync, statSync } from "node:fs";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import { writeStringSession } from "@mtcute/core/utils.js";
import { openBackups } from "../backups.js";
import { buildBackupManifest, writeEncryptedBackupFile } from "../backup-container.js";
import { schemaVersion } from "../migrations.js";
import { sqliteInfo } from "../sqlite-maintenance.js";
import { databaseKind, vaultPaths } from "../vault-paths.js";
import { openCipher, openProtectedBackups, restoreProtectedBackups, snapshotCipherDatabase } from "../vault-storage.js";
import { fixtureCredentials, fixtureSession, temporaryDirectory } from "./fixtures.js";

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

async function allFiles(directory) {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...await allFiles(path));
    else if (entry.isFile()) found.push(path);
  }
  return found;
}

test("migrates v0 and restores the encrypted snapshot while preserving current Telegram pauses", allow, async (t) => {
  const directory = await temporaryDirectory(t);
  const paths = fixtureLegacy(directory);
  const legacyEnvironment = join(directory, ".env");
  await writeFile(legacyEnvironment, "PLANE_PORT=5174\nTELEGRAM_API_HASH=fixture\n"
    + `PLANE_TELEGRAM_PROXY=${settings.PLANE_TELEGRAM_PROXY}\n`);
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
    const migratedEnvironment = await readFile(legacyEnvironment, "utf8");
    assert.equal(migratedEnvironment.includes("PLANE_TELEGRAM_PROXY"), false);
    assert.equal(migratedEnvironment.includes(secondCanary), false);
    assert.match(migratedEnvironment, /PLANE_PORT=5174/);
    assert.match(migratedEnvironment, /TELEGRAM_API_HASH=fixture/);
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
  const files = await allFiles(directory);
  assert.equal(files.some((file) => file.includes(".plane-migration-")), false);
  for (const file of files) {
    const bytes = await readFile(file);
    assert.equal(bytes.includes(synthetic), false, file);
    assert.equal(bytes.includes(secondCanary), false, file);
  }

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

test("creates a fresh encrypted vault and keeps data and pauses across clean reopens", allow, async (t) => {
  const directory = await temporaryDirectory(t);
  const paths = vaultPaths(directory);
  const key = randomBytes(32);
  t.after(() => key.fill(0));
  const options = { directory, nativeBinding, key };
  const store = openProtectedBackups(options);
  try {
    assert.deepEqual(store.list(), []);
    store.save({ id: "201", name: "Fresh" }, "synthetic-fresh-session");
    store.saveCredentials(Number(fixtureCredentials.apiId), fixtureCredentials.apiHash);
    store.setUnknownPause(111);
    store.setPause("global", "FLOOD_WAIT", 222);
    store.setPause("key:synthetic", "AUTH_KEY_DUPLICATED", null);
  } finally {
    store.close();
  }
  assert.equal(databaseKind(paths.database), "protected");
  assert.ok((await readdir(directory)).includes("vault-initialized"));
  const raw = await readFile(paths.database);
  assert.equal(raw.includes("synthetic-fresh-session"), false);
  assert.equal(raw.includes(fixtureCredentials.apiHash), false);
  const reopened = openProtectedBackups(options);
  try {
    assert.equal(reopened.session("201"), "synthetic-fresh-session");
    assert.deepEqual(reopened.profile("201").name, "Fresh");
    assert.deepEqual(reopened.credentials(), { apiId: 12345, apiHash: fixtureCredentials.apiHash });
    assert.deepEqual(reopened.pause("global", 100), { scope: "global", code: "FLOOD_WAIT", retryAt: 222 });
    assert.deepEqual(reopened.pause("global", 222), {
      scope: "global", code: "FLOOD_WAIT_UNKNOWN", retryAt: null, resumeAfter: 111,
    });
    assert.deepEqual(reopened.pause("key:synthetic", 100), {
      scope: "key:synthetic", code: "AUTH_KEY_DUPLICATED", retryAt: null,
    });
  } finally {
    reopened.close();
  }
});

test("refuses an unknown legacy schema without replacing the original or writing a recovery copy", allow, async (t) => {
  const directory = await temporaryDirectory(t);
  const paths = vaultPaths(directory);
  const legacy = new Database(paths.database);
  try {
    legacy.exec("CREATE TABLE unrelated (marker TEXT); INSERT INTO unrelated VALUES ('synthetic')");
  } finally {
    legacy.close();
  }
  const original = await readFile(paths.database);
  const key = randomBytes(32);
  t.after(() => key.fill(0));
  assert.throws(() => openProtectedBackups({ directory, nativeBinding, key }), /Неизвестная схема/);
  assert.deepEqual(await readFile(paths.database), original);
  assert.deepEqual((await readdir(directory)).sort(), ["accounts.sqlite", "vault-lock.sqlite"]);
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

test("exports a consistent SQLCipher snapshot of an active WAL database", allow, async (t) => {
  const directory = await temporaryDirectory(t);
  const paths = vaultPaths(directory);
  const key = randomBytes(32);
  t.after(() => key.fill(0));
  const store = openProtectedBackups({ directory, nativeBinding, key, wal: true });
  const snapshotPath = join(directory, "active-wal-snapshot.sqlite");
  const naivePath = join(directory, "naive-main-copy.sqlite");
  try {
    store.save({ id: "201", name: "WAL first", sessionHealth: { state: "active", checkedAt: 1 } }, synthetic);
    store.save({ id: "202", name: "WAL second", sessionHealth: { state: "active", checkedAt: 2 } }, secondCanary);
    assert.equal(store.profile("202")?.name, "WAL second");
    assert.equal(databaseKind(paths.database), "protected");
    assert.ok(statSync(paths.database + "-wal").size > 0, "active WAL journal expected");
    copyFileSync(paths.database, naivePath);
    snapshotCipherDatabase(paths.database, snapshotPath, nativeBinding, key);
  } finally {
    store.close();
  }

  const snapshot = openCipher(snapshotPath, nativeBinding, key);
  try {
    assert.deepEqual(snapshot.prepare("SELECT id FROM accounts ORDER BY id").pluck().all(), ["201", "202"]);
    assert.equal(snapshot.prepare("SELECT session FROM account_sessions WHERE account_id = '201'").pluck().get(), synthetic);
    assert.equal(snapshot.prepare("SELECT session FROM account_sessions WHERE account_id = '202'").pluck().get(), secondCanary);
    assert.equal(snapshot.pragma("user_version", { simple: true }), schemaVersion);
    assert.deepEqual(snapshot.pragma("cipher_integrity_check"), []);
    assert.equal(snapshot.pragma("integrity_check", { simple: true }), "ok");
    assert.equal(snapshot.pragma("cipher_version", { simple: true }), "4.22.0 community");
    const info = sqliteInfo(snapshot);
    assert.equal(info.walResetFixed, true);
    assert.equal(info.journalMode.toLowerCase(), "delete");
  } finally {
    snapshot.close();
  }
  const raw = await readFile(snapshotPath);
  assert.equal(raw.includes(synthetic), false);
  assert.equal(raw.includes(secondCanary), false);

  const naive = openCipher(naivePath, nativeBinding, key);
  try {
    assert.notDeepEqual(naive.prepare("SELECT id FROM accounts ORDER BY id").pluck().all(), ["201", "202"]);
  } finally {
    naive.close();
  }
});

test("VACUUM is an explicit protected operation with a verified snapshot and free space", allow, async (t) => {
  const directory = await temporaryDirectory(t);
  const paths = vaultPaths(directory);
  const key = randomBytes(32);
  t.after(() => key.fill(0));
  const options = { directory, nativeBinding, key };
  let store = openProtectedBackups(options);
  try {
    for (let index = 0; index < 120; index++) {
      store.save({ id: String(300 + index), name: "Vacuum fixture " + "x".repeat(2048) + index }, "fixture-session-" + index);
    }
    for (let index = 10; index < 120; index++) store.remove(String(300 + index));
    assert.equal(store.list().length, 10);
  } finally {
    store.close();
  }
  const before = statSync(paths.database).size;
  store = openProtectedBackups(options);
  let result;
  try {
    result = store.vacuum();
    assert.deepEqual(store.list().map(({ id }) => id).sort(), Array.from({ length: 10 }, (_, index) => String(300 + index)));
    assert.equal(store.session("309"), "fixture-session-9");
  } finally {
    store.close();
  }
  const after = statSync(paths.database).size;
  assert.ok(after < before, `expected VACUUM to shrink the database (${before} -> ${after})`);
  assert.match(result.snapshot, /accounts-before-vacuum-.*\.sqlite$/);
  const snapshot = openCipher(result.snapshot, nativeBinding, key);
  try {
    assert.equal(snapshot.prepare("SELECT count(*) FROM accounts").pluck().get(), 10);
    assert.deepEqual(snapshot.pragma("cipher_integrity_check"), []);
    assert.equal(snapshot.pragma("integrity_check", { simple: true }), "ok");
    assert.equal(snapshot.prepare("SELECT count(*) FROM account_sessions").pluck().get(), 10);
  } finally {
    snapshot.close();
  }
  const raw = await readFile(result.snapshot);
  assert.equal(raw.includes("fixture-session-9"), false);
  assert.throws(() => openBackups(directory), /защищено/);
});

test("uses checked WAL by default for protected storage and keeps wal:false in rollback mode", allow, async (t) => {
  const directory = await temporaryDirectory(t);
  const disabledDirectory = await temporaryDirectory(t);
  const key = randomBytes(32);
  t.after(() => key.fill(0));

  const store = openProtectedBackups({ directory, nativeBinding, key });
  try {
    store.save({ id: "601", name: "Default WAL" }, synthetic);
    assert.ok(existsSync(vaultPaths(directory).database + "-wal"));
    assert.ok(statSync(vaultPaths(directory).database + "-wal").size > 0);
  } finally {
    store.close();
  }
  const raw = openCipher(vaultPaths(directory).database, nativeBinding, key);
  try {
    assert.equal(String(raw.pragma("journal_mode", { simple: true })).toLowerCase(), "wal");
    assert.equal(raw.prepare("SELECT session FROM account_sessions WHERE account_id = '601'").pluck().get(), synthetic);
  } finally {
    raw.close();
  }

  const disabled = openProtectedBackups({ directory: disabledDirectory, nativeBinding, key, wal: false });
  try {
    disabled.save({ id: "602", name: "Rollback journal" }, secondCanary);
    assert.equal(existsSync(vaultPaths(disabledDirectory).database + "-wal"), false);
  } finally {
    disabled.close();
  }
  const rollback = openCipher(vaultPaths(disabledDirectory).database, nativeBinding, key);
  try {
    assert.equal(String(rollback.pragma("journal_mode", { simple: true })).toLowerCase(), "delete");
    assert.equal(rollback.prepare("SELECT session FROM account_sessions WHERE account_id = '602'").pluck().get(), secondCanary);
  } finally {
    rollback.close();
  }
});

test("VACUUM also works on an opt-in WAL database and checkpoints the journal", allow, async (t) => {
  const directory = await temporaryDirectory(t);
  const key = randomBytes(32);
  t.after(() => key.fill(0));
  const options = { directory, nativeBinding, key, wal: true };
  let store = openProtectedBackups(options);
  let result;
  try {
    store.save({ id: "401", name: "WAL vacuum" }, synthetic);
    result = store.vacuum();
    assert.equal(store.session("401"), synthetic);
    assert.equal(store.setting("language"), undefined);
  } finally {
    store.close();
  }
  const snapshot = openCipher(result.snapshot, nativeBinding, key);
  try {
    assert.equal(snapshot.prepare("SELECT session FROM account_sessions WHERE account_id = '401'").pluck().get(), synthetic);
  } finally {
    snapshot.close();
  }
  store = openProtectedBackups(options);
  try {
    assert.equal(store.session("401"), synthetic);
  } finally {
    store.close();
  }
});

test("restores an encrypted backup into protected storage and keeps the current database on wrong password or failure", async (t) => {
  const directory = await temporaryDirectory(t);
  const backupDirectory = await temporaryDirectory(t);
  const key = randomBytes(32);
  t.after(() => key.fill(0));
  const options = { directory, nativeBinding, key };
  const backupPassword = "Synthetic backup password";
  const session = writeStringSession(fixtureSession(1));
  let store = openProtectedBackups(options);
  let exported;
  try {
    store.saveCredentials(Number(fixtureCredentials.apiId), fixtureCredentials.apiHash);
    store.saveSetting("telegram-proxy", settings.PLANE_TELEGRAM_PROXY);
    store.save({ id: "101", name: "Synthetic profile" }, session);
    store.setPause("global", "FLOOD_WAIT", 90_000);
    exported = store.exportSnapshot({ includeSessions: true, includeCredentials: true, includeProxy: true });
  } finally {
    store.close();
  }
  const manifest = buildBackupManifest({
    schemaVersion: exported.schemaVersion, options: exported.options, counts: exported.counts, snapshot: exported.snapshot,
  });
  const backupPath = join(backupDirectory, "synthetic.planebackup");
  await writeEncryptedBackupFile({ path: backupPath, manifest, snapshot: exported.snapshot, password: backupPassword });
  const before = await readFile(vaultPaths(directory).database);
  await assert.rejects(() => restoreProtectedBackups({
    ...options, backupPath, password: "Wrong synthetic backup password",
  }), /Неверный пароль резервной копии/);
  assert.deepEqual(await readFile(vaultPaths(directory).database), before);
  await assert.rejects(() => restoreProtectedBackups({
    ...options, backupPath, password: backupPassword,
    publish() { throw Object.assign(new Error("synthetic disk full"), { code: "ENOSPC" }); },
  }), /synthetic disk full/);
  assert.deepEqual(await readFile(vaultPaths(directory).database), before);
  assert.equal((await readdir(directory)).some((name) => name.startsWith(".plane-restore-")), false);

  store = openProtectedBackups(options);
  try { store.save({ id: "102", name: "After backup" }, writeStringSession(fixtureSession(2))); } finally { store.close(); }
  const current = await readFile(vaultPaths(directory).database);
  await restoreProtectedBackups({ ...options, backupPath, password: backupPassword });
  store = openProtectedBackups(options);
  try {
    assert.deepEqual(store.list().map(({ id }) => id), ["101"]);
    assert.equal(store.profile("101").name, "Synthetic profile");
    assert.equal(store.session("101"), session);
    assert.deepEqual(store.credentials(), { apiId: Number(fixtureCredentials.apiId), apiHash: fixtureCredentials.apiHash });
    assert.equal(store.setting("telegram-proxy"), settings.PLANE_TELEGRAM_PROXY);
    assert.deepEqual(store.pause("global", 50_000), { scope: "global", code: "FLOOD_WAIT", retryAt: 90_000 });
  } finally {
    store.close();
  }
  const preserved = (await readdir(directory)).filter((name) => name.startsWith("accounts-before-restore-"));
  assert.ok(preserved.length >= 1);
  const preservedContents = await Promise.all(preserved.map((name) => readFile(join(directory, name))));
  assert.equal(preservedContents.some((bytes) => bytes.equals(current)), true);
});

test("restores a profile-only encrypted backup without sessions and keeps profiles and labels accessible", allow, async (t) => {
  const directory = await temporaryDirectory(t);
  const backupDirectory = await temporaryDirectory(t);
  const key = randomBytes(32);
  t.after(() => key.fill(0));
  const options = { directory, nativeBinding, key };
  const backupPassword = "Synthetic backup password";
  let store = openProtectedBackups(options);
  let exported;
  try {
    store.save({ id: "101", name: "Synthetic profile-only" }, writeStringSession(fixtureSession(1)));
    const folder = store.createFolder("Synthetic local folder");
    store.setNotes("101", "Synthetic private memo");
    store.setFavorite("101", true);
    store.setTags("101", ["synthetic-tag"]);
    store.moveAccount("101", folder.id);
    exported = store.exportSnapshot();
  } finally {
    store.close();
  }
  assert.deepEqual(exported.options, { sessions: false, credentials: false, proxy: false });
  const manifest = buildBackupManifest({
    schemaVersion: exported.schemaVersion, options: exported.options, counts: exported.counts, snapshot: exported.snapshot,
  });
  const backupPath = join(backupDirectory, "profiles-only.planebackup");
  await writeEncryptedBackupFile({ path: backupPath, manifest, snapshot: exported.snapshot, password: backupPassword });
  await restoreProtectedBackups({ ...options, backupPath, password: backupPassword });
  store = openProtectedBackups(options);
  try {
    const profile = store.profile("101");
    assert.ok(profile);
    assert.deepEqual(store.list().map(({ id }) => id), ["101"]);
    assert.equal(profile.name, "Synthetic profile-only");
    assert.equal(profile.notes, "Synthetic private memo");
    assert.equal(profile.favorite, true);
    assert.deepEqual(profile.tags, ["synthetic-tag"]);
    assert.equal(profile.folderId, store.listFolders()[0].id);
    assert.equal(profile.sessionVersion, null);
    assert.deepEqual(profile.sessionHealth,
      { state: "unknown", checkedAt: null, code: "SESSION_CHANGED_OR_MISSING" });
    assert.equal(store.session("101"), undefined);
    assert.equal(store.sessionVersion("101"), undefined);
  } finally {
    store.close();
  }
});

test("restoration keeps current Telegram pauses over the backup snapshot", async (t) => {
  const directory = await temporaryDirectory(t);
  const backupDirectory = await temporaryDirectory(t);
  const key = randomBytes(32);
  t.after(() => key.fill(0));
  const options = { directory, nativeBinding, key };
  const backupPassword = "Synthetic backup password";
  const session = writeStringSession(fixtureSession(1));
  let store = openProtectedBackups(options);
  let withoutPause;
  try {
    store.save({ id: "101", name: "Synthetic pause profile" }, session);
    withoutPause = store.exportSnapshot({ includeSessions: true, includeCredentials: false, includeProxy: false });
  } finally {
    store.close();
  }
  const manifest = buildBackupManifest({
    schemaVersion: withoutPause.schemaVersion, options: withoutPause.options, counts: withoutPause.counts,
    snapshot: withoutPause.snapshot,
  });
  const noPauseBackup = join(backupDirectory, "no-pause.planebackup");
  await writeEncryptedBackupFile({ path: noPauseBackup, manifest, snapshot: withoutPause.snapshot, password: backupPassword });
  store = openProtectedBackups(options);
  try { store.setPause("global", "FLOOD_WAIT", 999_000); } finally { store.close(); }
  await restoreProtectedBackups({ ...options, backupPath: noPauseBackup, password: backupPassword });
  store = openProtectedBackups(options);
  try {
    assert.deepEqual(store.pause("global", 50_000), { scope: "global", code: "FLOOD_WAIT", retryAt: 999_000 });
    assert.equal(store.profile("101").name, "Synthetic pause profile");
  } finally {
    store.close();
  }

  const withPauseDirectory = await temporaryDirectory(t);
  const pauseBackupDirectory = await temporaryDirectory(t);
  const pauseOptions = { directory: withPauseDirectory, nativeBinding, key };
  store = openProtectedBackups(pauseOptions);
  let withPause;
  try {
    store.save({ id: "201", name: "Synthetic snapshot pause" }, session);
    store.setPause("global", "FLOOD_WAIT_UNKNOWN", null);
    store.setUnknownPause(60_000);
    withPause = store.exportSnapshot({ includeSessions: true, includeCredentials: false, includeProxy: false });
  } finally {
    store.close();
  }
  const pauseManifest = buildBackupManifest({
    schemaVersion: withPause.schemaVersion, options: withPause.options, counts: withPause.counts, snapshot: withPause.snapshot,
  });
  const pauseBackup = join(pauseBackupDirectory, "with-pause.planebackup");
  await writeEncryptedBackupFile({ path: pauseBackup, manifest: pauseManifest, snapshot: withPause.snapshot, password: backupPassword });
  await writeFile(vaultPaths(withPauseDirectory).database, Buffer.from("synthetic damaged current database"));
  await restoreProtectedBackups({ ...pauseOptions, backupPath: pauseBackup, password: backupPassword });
  store = openProtectedBackups(pauseOptions);
  try {
    assert.deepEqual(store.pause("global", 50_000), {
      scope: "global", code: "FLOOD_WAIT_UNKNOWN", retryAt: null, resumeAfter: 60_000,
    });
    assert.equal(store.profile("201").name, "Synthetic snapshot pause");
  } finally {
    store.close();
  }
});

test("restoration rejects a snapshot without session_connections before replacing the database", async (t) => {
  const directory = await temporaryDirectory(t);
  const backupDirectory = await temporaryDirectory(t);
  const key = randomBytes(32);
  t.after(() => key.fill(0));
  const options = { directory, nativeBinding, key };
  const backupPassword = "Synthetic backup password";
  const session = writeStringSession(fixtureSession(1));
  let store = openProtectedBackups(options);
  let exported;
  try {
    store.save({ id: "101", name: "Synthetic schema profile" }, session);
    exported = store.exportSnapshot({ includeSessions: true, includeCredentials: false, includeProxy: false });
  } finally {
    store.close();
  }
  const snapshotFile = join(backupDirectory, "broken.sqlite");
  await writeFile(snapshotFile, exported.snapshot);
  const plain = new Database(snapshotFile);
  try { plain.exec("DROP TABLE session_connections"); } finally { plain.close(); }
  const brokenSnapshot = await readFile(snapshotFile);
  const manifest = buildBackupManifest({
    schemaVersion: exported.schemaVersion, options: exported.options, counts: exported.counts, snapshot: brokenSnapshot,
  });
  const brokenBackup = join(backupDirectory, "broken.planebackup");
  await writeEncryptedBackupFile({ path: brokenBackup, manifest, snapshot: brokenSnapshot, password: backupPassword });
  const before = await readFile(vaultPaths(directory).database);
  await assert.rejects(() => restoreProtectedBackups({
    ...options, backupPath: brokenBackup, password: backupPassword,
  }), /обязательные таблицы/);
  assert.deepEqual(await readFile(vaultPaths(directory).database), before);
  assert.equal((await readdir(directory)).some((name) => name.startsWith(".plane-restore-")), false);
  store = openProtectedBackups(options);
  try {
    assert.equal(store.profile("101").name, "Synthetic schema profile");
  } finally {
    store.close();
  }
});
