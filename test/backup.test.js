import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { request } from "node:http";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import { writeStringSession } from "@mtcute/core/utils.js";
import { bindBackups, openBackups, telethonBackup } from "../backups.js";
import {
  backupFileName, backupIncludesText, ensureExtension, exportOptionsProblem, isSyncedPath, passwordProblem,
  sessionExportName,
} from "../desktop/backup-dialogs.mjs";
import {
  backupContainer, buildBackupManifest, decryptBackupPayload, encryptBackupPayload, readEncryptedBackupFile,
  writeAtomicVerified, writeEncryptedBackupFile,
} from "../backup-container.js";
import {
  stageRestore, publishRestoredDatabase, discardStage,
} from "../backup-restore.js";
import {
  createPermitGuard, executeExportBackup, executeExportSession,
} from "../backup-service.js";
import { replaceNetworkPauses } from "../backup-database.js";
import { migrateAccounts, schemaVersion } from "../migrations.js";
import { startPlane } from "../plane-server.js";
import { vaultPaths } from "../vault-paths.js";
import { fixtureCredentials, fixtureSession, temporaryDirectory } from "./fixtures.js";

const password = "Synthetic backup password";
const profileCanary = "Synthetic profile alpha";
const sessionCanary = writeStringSession(fixtureSession(1));
const apiHashCanary = "a".repeat(32);
const proxyCanary = "socks5://fixture:proxy-secret-canary@192.0.2.1:1080";

async function fixtureStore(t) {
  const directory = await mkdtemp(join(tmpdir(), "plane-backup-test-"));
  let backups = openBackups(directory);
  try {
    backups.saveCredentials(Number(fixtureCredentials.apiId), apiHashCanary);
    backups.saveSetting("telegram-proxy", proxyCanary);
    backups.saveSetting("language", "en");
    backups.save({
      id: "101", name: profileCanary, premium: false, sessionHealth: { state: "active", checkedAt: 123 },
    }, sessionCanary);
    const folder = backups.createFolder("Synthetic folder");
    backups.moveAccount("101", folder.id);
    backups.setPause("global", "FLOOD_WAIT", 90_000);
  } finally {
    backups.close();
  }
  const db = new Database(vaultPaths(directory).database);
  try {
    db.pragma("foreign_keys = ON");
    db.prepare(`UPDATE account_local SET favorite = 1, notes = ?, premium_ends_on = ?, premium_source = 'manual'
      WHERE account_id = ?`).run("Synthetic memo", "2027-01-31", "101");
    db.prepare("INSERT INTO tags (name) VALUES (?)").run("synthetic-tag");
    db.prepare("INSERT INTO account_tags (account_id, tag) VALUES (?, ?)").run("101", "synthetic-tag");
    db.prepare("INSERT INTO account_login_history (account_id, type, received_at) VALUES (?, ?, ?)")
      .run("101", "login_code", 1_700_000_000_000);
  } finally {
    db.close();
  }
  backups = openBackups(directory);
  t.after(async () => {
    try { backups.close(); } catch { /* already closed by a test */ }
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return { directory, backups };
}

function snapshotDb(snapshot) {
  return new Database(snapshot, { readonly: true });
}

async function writeContainer(path, snapshot, manifestFields, containerPassword = password) {
  const manifest = buildBackupManifest({
    schemaVersion: manifestFields.schemaVersion ?? schemaVersion,
    options: manifestFields.options ?? { sessions: false, credentials: false, proxy: false },
    counts: manifestFields.counts ?? { accounts: 1, sessions: 0, tags: 1 },
    snapshot,
  });
  await writeEncryptedBackupFile({ path, manifest, snapshot, password: containerPassword });
  return manifest;
}

function tableCount(db, table) {
  return db.prepare(`SELECT count(*) FROM ${table}`).pluck().get();
}

test("Plane backup snapshot separates local labels, sessions, credentials and proxy by explicit choice", async (t) => {
  const { backups } = await fixtureStore(t);
  const minimal = backups.exportSnapshot();
  assert.equal(minimal.schemaVersion, schemaVersion);
  assert.deepEqual(minimal.options, { sessions: false, credentials: false, proxy: false });
  let db = snapshotDb(minimal.snapshot);
  try {
    assert.equal(tableCount(db, "accounts"), 1);
    assert.equal(tableCount(db, "account_sessions"), 0);
    assert.equal(tableCount(db, "telegram_credentials"), 0);
    assert.deepEqual(db.prepare("SELECT name FROM app_settings").pluck().all(), ["language"]);
    const local = db.prepare("SELECT favorite, notes, premium_ends_on, premium_source FROM account_local WHERE account_id = '101'").get();
    assert.deepEqual(local, { favorite: 1, notes: "Synthetic memo", premium_ends_on: "2027-01-31", premium_source: "manual" });
    assert.deepEqual(db.prepare("SELECT tag FROM account_tags WHERE account_id = '101'").pluck().all(), ["synthetic-tag"]);
    assert.deepEqual(db.prepare("SELECT scope, code, retry_at FROM network_pauses").all(),
      [{ scope: "global", code: "FLOOD_WAIT", retry_at: 90_000 }]);
    assert.equal(db.prepare("SELECT count(*) FROM account_login_history").pluck().get(), 1);
    assert.deepEqual(db.prepare("SELECT name FROM folders").pluck().all(), ["Synthetic folder"]);
    assert.deepEqual(db.prepare("SELECT account_id FROM account_folders").pluck().all(), ["101"]);
  } finally {
    db.close();
  }
  const full = backups.exportSnapshot({ includeSessions: true, includeCredentials: true, includeProxy: true });
  assert.deepEqual(full.options, { sessions: true, credentials: true, proxy: true });
  assert.equal(full.counts.sessions, 1);
  db = snapshotDb(full.snapshot);
  try {
    assert.equal(tableCount(db, "account_sessions"), 1);
    assert.equal(db.prepare("SELECT session FROM account_sessions WHERE account_id = '101'").pluck().get(), sessionCanary);
    assert.deepEqual(db.prepare("SELECT apiId, apiHash FROM telegram_credentials").get(),
      { apiId: Number(fixtureCredentials.apiId), apiHash: apiHashCanary });
    assert.equal(db.prepare("SELECT value FROM app_settings WHERE name = 'telegram-proxy'").pluck().get(), proxyCanary);
  } finally {
    db.close();
  }
});

test("restoring the default profile-only backup keeps profiles and local labels visible without sessions", async (t) => {
  const { directory, backups } = await fixtureStore(t);
  const exported = backups.exportSnapshot();
  assert.deepEqual(exported.options, { sessions: false, credentials: false, proxy: false });
  const backupPath = join(directory, "profiles-only.planebackup");
  await writeContainer(backupPath, exported.snapshot, { options: exported.options, counts: exported.counts });
  const dataDirectory = await temporaryDirectory(t);
  const staged = await stageRestore({ directory: dataDirectory, backupPath, password });
  try {
    const db = new Database(staged.snapshotPath);
    const restored = bindBackups(db);
    try {
      assert.equal(tableCount(db, "accounts"), 1);
      assert.equal(tableCount(db, "account_sessions"), 0);
      const profile = restored.profile("101");
      assert.ok(profile);
      assert.equal(profile.name, profileCanary);
      assert.equal(profile.notes, "Synthetic memo");
      assert.equal(profile.favorite, true);
      assert.deepEqual(profile.tags, ["synthetic-tag"]);
      assert.equal(profile.folderId, restored.listFolders()[0].id);
      assert.equal(profile.sessionVersion, null);
      assert.deepEqual(profile.sessionHealth,
        { state: "unknown", checkedAt: null, code: "SESSION_CHANGED_OR_MISSING" });
      assert.deepEqual(restored.list().map(({ id }) => id), ["101"]);
      assert.equal(restored.sessionEntry("101"), undefined);
      assert.equal(restored.sessionVersion("101"), undefined);
      assert.equal(restored.setNotes("101", "Restored memo").notes, "Restored memo");
      assert.equal(restored.setFavorite("101", false).favorite, false);
      assert.deepEqual(restored.setTags("101", ["restored-tag"]).tags, ["restored-tag"]);
      assert.equal(restored.remove("101", "stale-version").changes, 0);
      assert.equal(restored.remove("101", null).changes, 1);
      assert.equal(restored.profile("101"), null);
    } finally {
      restored.close();
    }
  } finally {
    discardStage(staged.stagingDirectory);
  }
});

test("group archives exported without sessions restore selected profiles and labels", async (t) => {
  const { directory, backups } = await fixtureStore(t);
  const guard = createPermitGuard();
  const target = join(directory, "group-profiles.planebackup");
  const permit = guard.issue({ action: "export-backup", path: target });
  const result = await executeExportBackup({
    backups, permit, password,
    options: { sessions: false, credentials: false, proxy: false, accounts: ["101"] },
  });
  assert.equal(result.group, true);
  assert.equal(result.accounts, 1);
  assert.equal(result.sessions, 0);
  const dataDirectory = await temporaryDirectory(t);
  const staged = await stageRestore({ directory: dataDirectory, backupPath: target, password });
  try {
    const db = new Database(staged.snapshotPath);
    const restored = bindBackups(db);
    try {
      assert.equal(tableCount(db, "account_sessions"), 0);
      const profile = restored.profile("101");
      assert.ok(profile);
      assert.equal(profile.name, profileCanary);
      assert.equal(profile.notes, "Synthetic memo");
      assert.equal(profile.favorite, true);
      assert.deepEqual(profile.tags, ["synthetic-tag"]);
      assert.equal(profile.folderId, restored.listFolders()[0].id);
      assert.deepEqual(restored.list().map(({ id }) => id), ["101"]);
    } finally {
      restored.close();
    }
  } finally {
    discardStage(staged.stagingDirectory);
  }
});

test("backup validation accepts valid folder names counted by Unicode code points", async (t) => {
  const { directory, backups } = await fixtureStore(t);
  const folderName = "😀".repeat(40);
  assert.equal(folderName.length, 80);
  const folder = backups.createFolder(folderName);
  backups.moveAccount("101", folder.id);
  const exported = backups.exportSnapshot({ includeSessions: true });
  const backupPath = join(directory, "unicode-folders.planebackup");
  await writeContainer(backupPath, exported.snapshot, { options: exported.options, counts: exported.counts });
  const dataDirectory = await temporaryDirectory(t);
  const staged = await stageRestore({ directory: dataDirectory, backupPath, password });
  try {
    const db = new Database(staged.snapshotPath);
    const restored = bindBackups(db);
    try {
      assert.equal(restored.listFolders().find(({ id }) => id === folder.id)?.name, folderName);
      assert.equal(restored.profile("101").folderId, folder.id);
    } finally {
      restored.close();
    }
  } finally {
    discardStage(staged.stagingDirectory);
  }
});

test("encrypted backup container hides payload, verifies full read and replaces files atomically", async (t) => {
  const { directory, backups } = await fixtureStore(t);
  const exported = backups.exportSnapshot({ includeSessions: true, includeCredentials: true, includeProxy: true });
  const manifest = buildBackupManifest({
    schemaVersion: exported.schemaVersion, options: exported.options, counts: exported.counts, snapshot: exported.snapshot,
  });
  const target = join(directory, "operator.planebackup");
  const written = await writeEncryptedBackupFile({ path: target, manifest, snapshot: exported.snapshot, password });
  assert.equal(written.bytes, (await readFile(target)).length);
  const raw = await readFile(target);
  for (const canary of [profileCanary, "Synthetic memo", "synthetic-tag", sessionCanary.slice(0, 48), apiHashCanary, "proxy-secret-canary"]) {
    assert.equal(raw.includes(Buffer.from(canary, "utf8")), false, `backup leaked ${canary}`);
  }
  const decoded = await readEncryptedBackupFile(target, password);
  assert.deepEqual(decoded.manifest, manifest);
  assert.deepEqual(decoded.snapshot, exported.snapshot);
  await assert.rejects(() => readEncryptedBackupFile(target, "Wrong synthetic password"), /Неверный пароль/);
  const tampered = Buffer.from(raw);
  tampered[tampered.length - 20] ^= 0xff;
  await assert.rejects(() => decryptBackupPayload(tampered, password), /Неверный пароль резервной копии или файл повреждён/);
  await assert.rejects(() => decryptBackupPayload(raw.subarray(0, raw.length - 10), password), /резервной копией|повреждён/);

  const before = await readFile(target);
  await assert.rejects(() => writeEncryptedBackupFile({
    path: target, manifest, snapshot: exported.snapshot, password,
    hooks: { beforeRename() { throw new Error("synthetic interruption"); } },
  }), /synthetic interruption/);
  assert.deepEqual(await readFile(target), before);
  assert.equal((await readdir(directory)).some((name) => name.endsWith(".tmp")), false);

  await assert.rejects(() => writeEncryptedBackupFile({
    path: target, manifest, snapshot: exported.snapshot, password,
    hooks: { afterWrite(temp) { return writeFile(temp, Buffer.from("corrupted temp")); } },
  }), /Проверка полного чтения/);
  assert.deepEqual(await readFile(target), before);
  assert.equal((await readdir(directory)).some((name) => name.endsWith(".tmp")), false);

  const plainTarget = join(directory, "plain.bin");
  await assert.rejects(() => writeAtomicVerified(plainTarget, Buffer.from("verified payload"), {
    hooks: { afterWrite(temp) { return writeFile(temp, Buffer.from("different bytes")); } },
  }), /Проверка полного чтения/);
  await assert.rejects(() => readFile(plainTarget), { code: "ENOENT" });
  const plainResult = await writeAtomicVerified(plainTarget, Buffer.from("verified payload"));
  assert.equal(plainResult.sha256, createHash("sha256").update("verified payload").digest("hex"));
});

test("export names, synced folder warnings and password checks avoid phone and account IDs", () => {
  const date = new Date(2026, 11, 22, 13, 14, 15);
  const sessionName = sessionExportName("session", date);
  const tdataName = sessionExportName("tdata", date);
  const planeName = backupFileName(date);
  assert.equal(sessionName, "plane-session-20261222-131415.session");
  assert.equal(tdataName, "plane-tdata-20261222-131415.zip");
  assert.equal(planeName, "plane-backup-20261222-131415.planebackup");
  for (const name of [sessionName, tdataName, planeName]) {
    assert.equal(/\d{7,}/.test(name.replace(/\d{8}-\d{6}/, "")), false);
  }
  assert.equal(ensureExtension("C:\\Users\\demo\\session", ".session"), "C:\\Users\\demo\\session.session");
  assert.equal(ensureExtension("C:\\Users\\demo\\session.session", ".session"), "C:\\Users\\demo\\session.session");
  for (const synced of [
    "C:\\Users\\demo\\OneDrive\\Plane\\copy.planebackup",
    "C:\\Users\\demo\\OneDrive - Company\\copy.planebackup",
    "C:\\Users\\demo\\Dropbox\\copy.planebackup",
    "C:\\Users\\demo\\Google Drive\\copy.planebackup",
    "C:\\Users\\demo\\YandexDisk\\copy.planebackup",
  ]) assert.equal(isSyncedPath(synced), true, synced);
  assert.equal(isSyncedPath("C:\\Users\\demo\\Documents\\Plane\\copy.planebackup"), false);
  assert.match(passwordProblem("short", { forCreation: true }), /не менее 8/);
  assert.equal(passwordProblem(""), "Введите пароль резервной копии.");
  assert.equal(passwordProblem("Long-enough"), null);
  assert.match(exportOptionsProblem({ sessions: "yes", credentials: false, proxy: false }, password), /состав/);
  assert.equal(exportOptionsProblem({ sessions: false, credentials: false, proxy: false }, password), null);
  assert.equal(backupIncludesText({ sessions: true, credentials: true, proxy: true }),
    "профили и локальные метки Plane, API ID и API Hash, настройки прокси, действующие сессии Telegram");
});

test("service export commands require one-time permits and write verified files without returning bytes", async (t) => {
  const { directory, backups } = await fixtureStore(t);
  const guard = createPermitGuard();
  const sessionPath = join(directory, "export.session");
  const permit = guard.issue({ action: "export-session", path: sessionPath, accountId: "101", format: "session" });
  assert.throws(() => guard.issue({ action: "unknown", path: sessionPath }), /действие/);
  const consumed = guard.consume(permit, "export-session");
  assert.equal(consumed, permit);
  assert.throws(() => guard.consume(permit, "export-session"), /уже использовано/);
  const result = await executeExportSession({ backups, permit, accountId: "101", format: "session" });
  assert.deepEqual(Object.keys(result).sort(), ["bytes", "format", "path", "sha256"]);
  assert.equal(result.path, sessionPath);
  assert.equal(result.format, "session");
  const sessionBytes = await readFile(sessionPath);
  assert.deepEqual(sessionBytes, telethonBackup(backups.session("101")));

  const tdataPermit = guard.issue({ action: "export-tdata", path: join(directory, "export.zip"), accountId: "101", format: "tdata" });
  guard.consume(tdataPermit, "export-tdata");
  const tdataResult = await executeExportSession({ backups, permit: tdataPermit, accountId: "101", format: "tdata" });
  assert.equal(tdataResult.format, "tdata");
  assert.equal((await readFile(tdataPermit.path)).subarray(0, 2).toString(), "PK");

  const backupPermit = guard.issue({ action: "export-backup", path: join(directory, "backup.planebackup") });
  guard.consume(backupPermit, "export-backup");
  const backupResult = await executeExportBackup({
    backups, permit: backupPermit, password,
    options: { sessions: false, credentials: false, proxy: false },
  });
  assert.equal(backupResult.accounts, 1);
  assert.equal(backupResult.sessions, 0);
  assert.deepEqual(backupResult.includes, { sessions: false, credentials: false, proxy: false });
  assert.equal(Object.hasOwn(backupResult, "password"), false);
  assert.equal(Object.hasOwn(backupResult, "snapshot"), false);
  const decoded = await readEncryptedBackupFile(backupPermit.path, password);
  assert.equal(decoded.manifest.options.sessions, false);
  assert.equal(decoded.manifest.counts.sessions, 0);

  const expired = guard.issue({ action: "export-backup", path: join(directory, "expired.planebackup"), expiresAt: Date.now() - 10_000 });
  assert.throws(() => guard.consume(expired, "export-backup"), /истёк/);
  const relative = guard.issue({ action: "export-backup", path: "relative.planebackup" });
  assert.throws(() => guard.consume(relative, "export-backup"), /путь/);
  assert.throws(() => guard.consume({ ...backupPermit, id: "../bad" }, "export-backup"), /разрешения/);
});

test("the old HTTP backup endpoint is closed and never returns session bytes", async (t) => {
  const { directory } = await fixtureStore(t);
  let server;
  const desktopToken = "synthetic-desktop-token";
  server = await startPlane({
    directory, assets: directory, port: 0, desktopToken,
    clientFactory: () => assert.fail("HTTP backup test must not open Telegram"),
  });
  try {
    const port = server.address().port;
  const call = (path, method = "POST", headers = {}) => new Promise((resolve, reject) => {
    const req = request({
      hostname: "127.0.0.1", port, path, method,
      headers: { "X-Plane-Desktop": desktopToken, Origin: `http://127.0.0.1:${port}`, ...headers },
      agent: false,
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.setTimeout(3000, () => req.destroy(new Error("timeout")));
    req.once("error", reject);
    req.end();
  });
  for (const format of ["session", "tdata"]) {
    const response = await call(`/api/accounts/101/backup/${format}`);
    assert.equal(response.status, 410);
    assert.equal(response.headers["content-disposition"], undefined);
    assert.equal(response.body.includes(Buffer.from("SQLite format 3")), false);
    assert.equal(response.body.includes(Buffer.from("PK\u0003\u0004")), false);
    const failure = JSON.parse(response.body.toString("utf8"));
    assert.equal(failure.code, "BACKUP_EXPORT_DESKTOP_ONLY");
    assert.equal(failure.error, "BACKUP_EXPORT_DESKTOP_ONLY");
  }
  assert.equal((await call("/api/accounts/101/backup/session", "POST", { "X-Plane-Desktop": "" })).status, 403);
  assert.equal((await call("/api/accounts", "GET")).status, 200);
  } finally {
    await server.shutdown();
  }
});

test("restore stages into separate storage, verifies integrity and keeps current files on failures", async (t) => {
  const { directory, backups } = await fixtureStore(t);
  const exported = backups.exportSnapshot({ includeSessions: true, includeCredentials: true, includeProxy: true });
  const backupPath = join(directory, "full.planebackup");
  const manifest = await writeContainer(backupPath, exported.snapshot, {
    options: exported.options, counts: exported.counts,
  });
  const dataDirectory = await temporaryDirectory(t);
  const currentPath = join(dataDirectory, "accounts.sqlite");
  const currentBytes = Buffer.from("synthetic current encrypted database bytes");
  await writeFile(currentPath, currentBytes);

  const staged = await stageRestore({ directory: dataDirectory, backupPath, password });
  try {
    assert.equal(staged.stagingDirectory.startsWith(join(dataDirectory, ".plane-restore-")), true);
    assert.equal(staged.snapshotPath.startsWith(staged.stagingDirectory), true);
    assert.equal(staged.manifest.schemaVersion, schemaVersion);
    const restored = new Database(staged.snapshotPath, { readonly: true });
    try {
      assert.equal(restored.pragma("user_version", { simple: true }), schemaVersion);
      assert.equal(restored.prepare("SELECT notes FROM account_local WHERE account_id = '101'").pluck().get(), "Synthetic memo");
      assert.equal(restored.prepare("SELECT session FROM account_sessions WHERE account_id = '101'").pluck().get(), sessionCanary);
      assert.equal(restored.prepare("SELECT apiHash FROM telegram_credentials").pluck().get(), apiHashCanary);
      assert.equal(restored.prepare("SELECT value FROM app_settings WHERE name = 'telegram-proxy'").pluck().get(), proxyCanary);
    } finally {
      restored.close();
    }
  } finally {
    discardStage(staged.stagingDirectory);
  }
  assert.equal((await readdir(dataDirectory)).some((name) => name.startsWith(".plane-restore-")), false);

  await assert.rejects(() => stageRestore({ directory: dataDirectory, backupPath, password: "Wrong password" }), /Неверный пароль/);
  assert.deepEqual(await readFile(currentPath), currentBytes);
  assert.equal((await readdir(dataDirectory)).some((name) => name.startsWith(".plane-restore-")), false);

  const tamperedPath = join(dataDirectory, "tampered.planebackup");
  const raw = Buffer.from(await readFile(backupPath));
  raw[raw.length - 5] ^= 0x55;
  await writeFile(tamperedPath, raw);
  await assert.rejects(() => stageRestore({ directory: dataDirectory, backupPath: tamperedPath, password }), /Неверный пароль|повреждён/);
  assert.deepEqual(await readFile(currentPath), currentBytes);
  assert.equal((await readdir(dataDirectory)).some((name) => name.startsWith(".plane-restore-")), false);

  const futureSnapshot = Buffer.from(exported.snapshot);
  const futurePath = join(dataDirectory, "future.sqlite");
  await writeFile(futurePath, futureSnapshot);
  let db = new Database(futurePath);
  try { db.pragma(`user_version = ${schemaVersion + 1}`); } finally { db.close(); }
  const futureBackup = join(dataDirectory, "future.planebackup");
  await writeContainer(futureBackup, await readFile(futurePath), {
    schemaVersion: schemaVersion + 1, options: { sessions: true, credentials: true, proxy: true },
    counts: exported.counts,
  });
  await assert.rejects(() => stageRestore({ directory: dataDirectory, backupPath: futureBackup, password }), /более новой версией/);
  assert.deepEqual(await readFile(currentPath), currentBytes);

  const forgedManifest = buildBackupManifest({
    schemaVersion, options: exported.options, counts: { ...exported.counts, accounts: 99 }, snapshot: exported.snapshot,
  });
  await writeEncryptedBackupFile({ path: join(dataDirectory, "forged.planebackup"), manifest: forgedManifest, snapshot: exported.snapshot, password });
  await assert.rejects(() => stageRestore({ directory: dataDirectory, backupPath: join(dataDirectory, "forged.planebackup"), password }),
    /Число аккаунтов/);
  assert.deepEqual(await readFile(currentPath), currentBytes);

  const hiddenSessions = buildBackupManifest({
    schemaVersion, options: { sessions: false, credentials: true, proxy: true }, counts: exported.counts, snapshot: exported.snapshot,
  });
  await writeEncryptedBackupFile({ path: join(dataDirectory, "hidden.planebackup"), manifest: hiddenSessions, snapshot: exported.snapshot, password });
  await assert.rejects(() => stageRestore({ directory: dataDirectory, backupPath: join(dataDirectory, "hidden.planebackup"), password }),
    /есть сессии/);
  assert.deepEqual(await readFile(currentPath), currentBytes);
  assert.equal(manifest.counts.accounts, 1);
});

test("restore migrates older schema backups without losing profiles, labels, sessions or settings", async (t) => {
  const { directory, backups } = await fixtureStore(t);
  const exported = backups.exportSnapshot({ includeSessions: true, includeCredentials: true, includeProxy: true });
  const dataDirectory = await temporaryDirectory(t);

  const oldPath = join(dataDirectory, "v4.sqlite");
  await writeFile(oldPath, exported.snapshot);
  let db = new Database(oldPath);
  try {
    db.pragma("user_version = 4");
  } finally {
    db.close();
  }
  const v4Snapshot = await readFile(oldPath);
  const v4Backup = join(dataDirectory, "v4.planebackup");
  await writeContainer(v4Backup, v4Snapshot, {
    schemaVersion: 4, options: exported.options, counts: exported.counts,
  });
  const stagedV4 = await stageRestore({ directory: dataDirectory, backupPath: v4Backup, password });
  try {
    const restored = new Database(stagedV4.snapshotPath, { readonly: true });
    try {
      assert.equal(restored.pragma("user_version", { simple: true }), schemaVersion);
      assert.equal(restored.prepare("SELECT favorite FROM account_local WHERE account_id = '101'").pluck().get(), 1);
      assert.equal(restored.prepare("SELECT notes FROM account_local WHERE account_id = '101'").pluck().get(), "Synthetic memo");
      assert.equal(restored.prepare("SELECT tag FROM account_tags WHERE account_id = '101'").pluck().get(), "synthetic-tag");
      assert.equal(restored.prepare("SELECT session FROM account_sessions WHERE account_id = '101'").pluck().get(), sessionCanary);
      assert.equal(restored.prepare("SELECT apiHash FROM telegram_credentials").pluck().get(), apiHashCanary);
      assert.equal(restored.prepare("SELECT value FROM app_settings WHERE name = 'telegram-proxy'").pluck().get(), proxyCanary);
      assert.equal(restored.prepare("SELECT retry_at FROM network_pauses WHERE scope = 'global'").pluck().get(), 90_000);
      assert.deepEqual(restored.prepare("SELECT name FROM folders").pluck().all(), ["Synthetic folder"]);
      assert.deepEqual(restored.prepare("SELECT account_id FROM account_folders").pluck().all(), ["101"]);
    } finally {
      restored.close();
    }
  } finally {
    discardStage(stagedV4.stagingDirectory);
  }

  const legacyPath = join(dataDirectory, "legacy.sqlite");
  db = new Database(legacyPath);
  try {
    db.exec(`CREATE TABLE accounts (id TEXT PRIMARY KEY, profile TEXT NOT NULL, session TEXT NOT NULL, updated INTEGER NOT NULL);
      CREATE TABLE telegram_credentials (id INTEGER PRIMARY KEY, apiId INTEGER NOT NULL, apiHash TEXT NOT NULL)`);
    db.prepare("INSERT INTO accounts (id, profile, session, updated) VALUES (?, ?, ?, ?)").run("202",
      JSON.stringify({
        name: "Legacy synthetic", notes: "Legacy memo", favorite: true, tags: ["legacy-tag"], addedAt: 777,
        premiumEndsOn: "2028-02-29", sessionHealth: { state: "active", checkedAt: 55 },
      }), "legacy-session-canary", 500);
    db.prepare("INSERT INTO telegram_credentials (id, apiId, apiHash) VALUES (1, 12345, ?)").run("b".repeat(32));
  } finally {
    db.close();
  }
  const legacySnapshot = await readFile(legacyPath);
  const legacyBackup = join(dataDirectory, "legacy.planebackup");
  await writeContainer(legacyBackup, legacySnapshot, {
    schemaVersion: 0, options: { sessions: true, credentials: true, proxy: false },
    counts: { accounts: 1, sessions: 1, tags: 1 },
  });
  const stagedLegacy = await stageRestore({ directory: dataDirectory, backupPath: legacyBackup, password });
  try {
    const restored = new Database(stagedLegacy.snapshotPath, { readonly: true });
    try {
      assert.equal(restored.pragma("user_version", { simple: true }), schemaVersion);
      assert.equal(JSON.parse(restored.prepare("SELECT profile FROM accounts WHERE id = '202'").pluck().get()).name,
        "Legacy synthetic");
      assert.deepEqual(restored.prepare(
        "SELECT added_at, favorite, notes, premium_ends_on, premium_source FROM account_local WHERE account_id = '202'").get(),
      { added_at: 777, favorite: 1, notes: "Legacy memo", premium_ends_on: "2028-02-29", premium_source: "manual" });
      assert.equal(restored.prepare("SELECT tag FROM account_tags WHERE account_id = '202'").pluck().get(), "legacy-tag");
      assert.equal(restored.prepare("SELECT session FROM account_sessions WHERE account_id = '202'").pluck().get(),
        "legacy-session-canary");
      assert.equal(restored.prepare("SELECT apiHash FROM telegram_credentials").pluck().get(), "b".repeat(32));
      assert.equal(restored.prepare("SELECT count(*) FROM folders").pluck().get(), 0);
    } finally {
      restored.close();
    }
  } finally {
    discardStage(stagedLegacy.stagingDirectory);
  }
  void directory;
});

test("atomic database publish preserves the current file across disk-full and interruption failures", async (t) => {
  const directory = await temporaryDirectory(t);
  const currentPath = join(directory, "accounts.sqlite");
  const candidatePath = join(directory, "staged.sqlite");
  await writeFile(currentPath, "current-database-bytes");
  await writeFile(candidatePath, "restored-database-bytes");

  assert.throws(() => publishRestoredDatabase({
    currentPath, candidatePath, directory,
    copy() { throw Object.assign(new Error("synthetic disk full"), { code: "ENOSPC" }); },
  }), { code: "ENOSPC" });
  assert.equal(await readFile(currentPath, "utf8"), "current-database-bytes");

  assert.throws(() => publishRestoredDatabase({
    currentPath, candidatePath, directory,
    publish() { throw Object.assign(new Error("synthetic interrupted before rename"), { code: "ENOSPC" }); },
  }), /interrupted/);
  assert.equal(await readFile(currentPath, "utf8"), "current-database-bytes");
  assert.equal(await readFile(candidatePath, "utf8"), "restored-database-bytes");
  const preserved = (await readdir(directory)).filter((name) => name.startsWith("accounts-before-restore-"));
  assert.equal(preserved.length, 1);
  assert.equal(await readFile(join(directory, preserved[0]), "utf8"), "current-database-bytes");

  const published = publishRestoredDatabase({ currentPath, candidatePath, directory });
  assert.equal(await readFile(currentPath, "utf8"), "restored-database-bytes");
  assert.equal(await readFile(published.preserved, "utf8"), "current-database-bytes");
  assert.equal(backupContainer.version, 1);
});

test("restore rejects a snapshot missing required tables before replacing the current database", async (t) => {
  const { directory, backups } = await fixtureStore(t);
  const exported = backups.exportSnapshot();
  const brokenPath = join(directory, "missing-table.sqlite");
  await writeFile(brokenPath, exported.snapshot);
  const db = new Database(brokenPath);
  try {
    db.exec("DROP TABLE session_connections");
  } finally {
    db.close();
  }
  const brokenSnapshot = await readFile(brokenPath);
  const backupPath = join(directory, "missing-table.planebackup");
  await writeContainer(backupPath, brokenSnapshot, {
    options: exported.options, counts: exported.counts,
  });
  const dataDirectory = await temporaryDirectory(t);
  const currentPath = join(dataDirectory, "accounts.sqlite");
  const currentBytes = Buffer.from("synthetic current encrypted database bytes");
  await writeFile(currentPath, currentBytes);
  await assert.rejects(() => stageRestore({ directory: dataDirectory, backupPath, password }), /обязательные таблицы/);
  assert.deepEqual(await readFile(currentPath), currentBytes);
  assert.equal((await readdir(dataDirectory)).some((name) => name.startsWith(".plane-restore-")), false);
});

test("restore pause replacement keeps current pauses when provided and snapshot pauses otherwise", () => {
  const db = new Database(":memory:");
  try {
    migrateAccounts(db);
    db.prepare("INSERT INTO network_pauses (scope, code, retry_at, resume_after) VALUES (?, ?, ?, ?)")
      .run("global", "FLOOD_WAIT", 90_000, null);
    assert.equal(replaceNetworkPauses(db, [{
      scope: "global", code: "FLOOD_WAIT", retry_at: 999_000, resume_after: null,
    }]), true);
    assert.deepEqual(db.prepare("SELECT scope, code, retry_at, resume_after FROM network_pauses").all(),
      [{ scope: "global", code: "FLOOD_WAIT", retry_at: 999_000, resume_after: null }]);
    assert.equal(replaceNetworkPauses(db, null), false);
    assert.equal(db.prepare("SELECT retry_at FROM network_pauses WHERE scope = 'global'").pluck().get(), 999_000);
    assert.equal(replaceNetworkPauses(db, []), true);
    assert.equal(db.prepare("SELECT count(*) FROM network_pauses").pluck().get(), 0);
  } finally {
    db.close();
  }
});
