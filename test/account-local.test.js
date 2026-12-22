import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import yauzl from "yauzl";
import { writeStringSession } from "@mtcute/core/utils.js";
import { openBackups } from "../backups.js";
import { executeExportSession } from "../backup-service.js";
import { schemaVersion } from "../migrations.js";
import { startPlane } from "../plane-server.js";
import { fixtureCredentials, fixtureSession, temporaryDirectory } from "./fixtures.js";

function seedAccount(store, id = "101", number = 1) {
  store.save({
    id, name: "Synthetic " + id, twoFactor: false, sessionHealth: { state: "active", checkedAt: 123 },
  }, writeStringSession(fixtureSession(number)), { twoFactor: 123 });
}

function protectedTables(directory) {
  const db = new Database(join(directory, "accounts.sqlite"), { readonly: true });
  try {
    return Object.fromEntries(["accounts", "telegram_credentials", "account_sessions", "account_state", "network_pauses"]
      .map((table) => [table, db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all()]));
  } finally {
    db.close();
  }
}

async function zipContents(buffer) {
  const archive = await yauzl.fromBufferPromise(buffer, { validateEntrySizes: true });
  const files = [];
  try {
    for await (const entry of archive.eachEntry()) {
      const stream = await archive.openReadStreamPromise(entry);
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      files.push({ name: entry.fileName, buffer: Buffer.concat(chunks) });
    }
  } finally {
    archive.close();
  }
  return files;
}

test("schema 6 adds local folders and upgrades version 5 databases without losing notes", async (t) => {
  const directory = await temporaryDirectory(t);
  const seed = openBackups(directory);
  try {
    assert.equal(schemaVersion, 6);
    seed.save({ id: "101", name: "Before" }, "fixture-session");
    seed.setNotes("101", "Existing local memo");
  } finally {
    seed.close();
  }
  const downgrade = new Database(join(directory, "accounts.sqlite"));
  try {
    downgrade.exec("DROP TABLE account_folders; DROP TABLE folders; PRAGMA user_version = 5;");
  } finally {
    downgrade.close();
  }
  const store = openBackups(directory);
  try {
    assert.equal(store.profile("101").notes, "Existing local memo");
    assert.equal(store.profile("101").folderId, null);
    assert.deepEqual(store.listFolders(), []);
    const folder = store.createFolder("  Работа  ");
    assert.equal(folder.name, "Работа");
    assert.equal(typeof folder.id, "string");
    assert.equal(typeof folder.createdAt, "number");
    store.moveAccount("101", folder.id);
    store.setNotes("101", "  Строка 1\r\nСтрока 2  ");
    assert.equal(store.profile("101").notes, "Строка 1\nСтрока 2");
    assert.equal(store.profile("101").folderId, folder.id);
  } finally {
    store.close();
  }
  const reopened = openBackups(directory);
  try {
    assert.equal(reopened.profile("101").notes, "Строка 1\nСтрока 2");
    assert.deepEqual(reopened.listFolders().map(({ name }) => name), ["Работа"]);
    assert.equal(reopened.profile("101").folderId, reopened.listFolders()[0].id);
  } finally {
    reopened.close();
  }
  const check = new Database(join(directory, "accounts.sqlite"), { readonly: true });
  try {
    assert.equal(check.pragma("user_version", { simple: true }), schemaVersion);
    assert.deepEqual(check.pragma("table_info(folders)").map(({ name }) => name), ["id", "name", "created_at"]);
    assert.deepEqual(check.pragma("table_info(account_folders)").map(({ name }) => name), ["account_id", "folder_id"]);
    assert.deepEqual(check.pragma("index_info(account_folders_folder)").map(({ name }) => name), ["folder_id", "account_id"]);
    assert.deepEqual(check.pragma("foreign_key_list(account_folders)")
      .map(({ table, from, on_delete: onDelete }) => [table, from, onDelete]).sort(),
    [["accounts", "account_id", "CASCADE"], ["folders", "folder_id", "CASCADE"]].sort());
    assert.deepEqual(check.pragma("foreign_key_check"), []);
    const profile = JSON.parse(check.prepare("SELECT profile FROM accounts WHERE id = '101'").pluck().get());
    assert.equal("notes" in profile, false);
    assert.equal("folderId" in profile, false);
    assert.equal(profile.name, "Before");
  } finally {
    check.close();
  }
});

test("folders and notes stay local across profile refresh, reimport and deletions", async (t) => {
  const directory = await temporaryDirectory(t);
  const backups = openBackups(directory);
  try {
    const created = backups.save({
      id: "101", name: "Original", notes: "must not enter profile", folderId: "ignored",
    }, "fixture-session");
    assert.equal(created.notes, "");
    assert.equal(created.folderId, null);
    const first = backups.createFolder("Работа");
    const second = backups.createFolder("Семья");
    assert.throws(() => backups.createFolder("  работа "), { status: 409 });
    assert.throws(() => backups.createFolder(""), { status: 400 });
    assert.throws(() => backups.createFolder("x".repeat(61)), { status: 400 });
    assert.throws(() => backups.createFolder("two\nlines"), { status: 400 });
    assert.throws(() => backups.createFolder(7), { status: 400 });

    backups.setNotes("101", "Заметка");
    assert.deepEqual(backups.moveAccount("101", first.id), { id: "101", folderId: first.id });
    assert.throws(() => backups.moveAccount("101", "missing"), { status: 404 });
    assert.throws(() => backups.moveAccount("999", first.id), { status: 404 });
    assert.throws(() => backups.moveAccount("101", 7), { status: 400 });
    assert.throws(() => backups.setNotes("999", "x"), { status: 404 });
    assert.throws(() => backups.setNotes("101", 7), { status: 400 });
    assert.throws(() => backups.setNotes("101", "x".repeat(4001)), { status: 400 });
    assert.throws(() => backups.setNotes("101", "bad\u0000text"), { status: 400 });

    const version = backups.sessionEntry("101").version;
    const refreshed = backups.updateProfile("101", version, {
      name: "Refreshed", notes: "overwrite", folderId: second.id, favorite: true, tags: ["spoof"],
    }, { state: "active", checkedAt: 456 }, { profile: 456 });
    assert.equal(refreshed.name, "Refreshed");
    assert.equal(refreshed.notes, "Заметка");
    assert.equal(refreshed.folderId, first.id);
    assert.equal(refreshed.favorite, false);
    assert.deepEqual(refreshed.tags, []);

    const reimported = backups.save({ id: "101", name: "Reimported", notes: "nope", folderId: null }, "fixture-session");
    assert.equal(reimported.name, "Reimported");
    assert.equal(reimported.notes, "Заметка");
    assert.equal(reimported.folderId, first.id);

    assert.throws(() => backups.renameFolder(first.id, "семья"), { status: 409 });
    assert.throws(() => backups.renameFolder(first.id, "x".repeat(61)), { status: 400 });
    assert.throws(() => backups.renameFolder("missing", "Имя"), { status: 404 });
    assert.equal(backups.renameFolder(second.id, "Дом").name, "Дом");
    const renamed = backups.renameFolder(first.id, "  Семья  ");
    assert.equal(renamed.name, "Семья");
    assert.throws(() => backups.renameFolder(second.id, "семья"), { status: 409 });
    assert.equal(backups.profile("101").folderId, first.id);

    backups.deleteFolder(first.id);
    assert.throws(() => backups.deleteFolder(first.id), { status: 404 });
    assert.deepEqual(backups.listFolders().map(({ name }) => name), ["Дом"]);
    assert.equal(backups.profile("101").folderId, null);
    assert.equal(backups.profile("101").notes, "Заметка");

    backups.moveAccount("101", second.id);
    backups.remove("101");
    assert.equal(backups.profile("101"), null);
    const fresh = backups.save({ id: "101", name: "Fresh" }, "other-session");
    assert.equal(fresh.notes, "");
    assert.equal(fresh.folderId, null);
    assert.deepEqual(backups.listFolders().map(({ name }) => name), ["Дом"]);
  } finally {
    backups.close();
  }
  const db = new Database(join(directory, "accounts.sqlite"), { readonly: true });
  try {
    assert.equal(db.prepare("SELECT count(*) FROM account_folders").pluck().get(), 0);
    assert.equal(db.prepare("SELECT count(*) FROM folders").pluck().get(), 1);
    assert.deepEqual(db.pragma("foreign_key_check"), []);
  } finally {
    db.close();
  }
});

test("local folders and notes API never opens Telegram and stays out of session exports", async (t) => {
  let server;
  t.after(() => server?.shutdown());
  const directory = await temporaryDirectory(t);
  const store = openBackups(directory);
  try {
    store.saveCredentials(Number(fixtureCredentials.apiId), fixtureCredentials.apiHash);
    seedAccount(store, "101", 1);
    seedAccount(store, "102", 2);
  } finally {
    store.close();
  }
  let telegramCalls = 0;
  server = await startPlane({
    directory, assets: directory, port: 0,
    clientFactory() {
      telegramCalls++;
      throw new Error("Local folder and note changes must not open Telegram");
    },
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  /**
   * @param {string} path
   * @param {{method?: string, body?: unknown}} [options]
   */
  async function request(path, { method = "GET", body } = {}) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (method !== "GET") headers.Origin = origin;
    const response = await fetch(`${origin}/api/${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const buffer = Buffer.from(await response.arrayBuffer());
    let parsed;
    try {
      parsed = buffer.length ? JSON.parse(buffer.toString("utf8")) : undefined;
    } catch {
      parsed = undefined;
    }
    return { status: response.status, body: parsed, buffer, headers: response.headers };
  }

  const untouched = protectedTables(directory);
  assert.equal((await request("folders")).body.length, 0);
  for (const body of [{}, { name: "   " }, { name: "x".repeat(61) }, { name: "two\nlines" }, { name: 5 }]) {
    assert.equal((await request("folders", { method: "POST", body })).status, 400, JSON.stringify(body));
  }
  const work = await request("folders", { method: "POST", body: { name: "  Работа  " } });
  assert.equal(work.status, 200);
  assert.equal(work.body.name, "Работа");
  assert.equal(typeof work.body.id, "string");
  assert.equal(typeof work.body.createdAt, "number");
  assert.equal((await request("folders", { method: "POST", body: { name: "работа" } })).status, 409);
  const home = await request("folders", { method: "POST", body: { name: "Семья" } });
  assert.equal(home.status, 200);
  assert.deepEqual((await request("folders")).body.map(({ id }) => id), [work.body.id, home.body.id]);

  const patch = (id, body) => request("folders/" + id, { method: "PATCH", body });
  assert.equal((await patch(home.body.id, { name: "работа" })).status, 409);
  assert.equal((await patch(home.body.id, { name: " " })).status, 400);
  assert.equal((await patch("missing", { name: "Дом" })).status, 404);
  const renamed = await patch(home.body.id, { name: "Дом" });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.name, "Дом");
  assert.equal(renamed.body.createdAt, home.body.createdAt);

  const notes = (id, body) => request(`accounts/${id}/notes`, { method: "POST", body });
  for (const body of [{}, { notes: 5 }, { notes: "x".repeat(4001) }]) {
    assert.equal((await notes("101", body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await notes("999", { notes: "x" })).status, 404);
  assert.equal((await notes("abc", { notes: "x" })).status, 404);
  const saved = await notes("101", { notes: "  Заметка\r\nстрока  " });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body, { id: "101", notes: "Заметка\nстрока" });

  const move = (id, body) => request(`accounts/${id}/folder`, { method: "POST", body });
  assert.equal((await move("101", {})).status, 400);
  assert.equal((await move("101", { folderId: 12 })).status, 400);
  assert.equal((await move("101", { folderId: "missing" })).status, 404);
  assert.equal((await move("999", { folderId: work.body.id })).status, 404);
  assert.deepEqual((await move("101", { folderId: work.body.id })).body, { id: "101", folderId: work.body.id });
  assert.deepEqual((await request("accounts")).body.find(({ id }) => id === "101").folderId, work.body.id);
  assert.deepEqual((await move("101", { folderId: null })).body, { id: "101", folderId: null });
  assert.deepEqual((await move("101", { folderId: work.body.id })).body, { id: "101", folderId: work.body.id });

  const listed = (await request("accounts")).body;
  assert.equal(listed.find(({ id }) => id === "101").notes, "Заметка\nстрока");
  assert.equal(listed.find(({ id }) => id === "101").name, "Synthetic 101");
  assert.equal(listed.find(({ id }) => id === "101").folderId, work.body.id);
  assert.equal(listed.find(({ id }) => id === "102").folderId, null);
  assert.deepEqual(protectedTables(directory), untouched);
  assert.equal(telegramCalls, 0);

  assert.equal((await request("folders/" + work.body.id, { method: "DELETE" })).status, 204);
  assert.equal((await request("folders/" + work.body.id, { method: "DELETE" })).status, 404);
  assert.deepEqual((await request("folders")).body.map(({ name }) => name), ["Дом"]);
  const afterDelete = (await request("accounts")).body.find(({ id }) => id === "101");
  assert.equal(afterDelete.folderId, null);
  assert.equal(afterDelete.notes, "Заметка\nстрока");

  const folderCanary = "Секретная-папка-МЕТКА";
  const noteCanary = "Личная-заметка-МЕТКА";
  const privateFolder = await request("folders", { method: "POST", body: { name: folderCanary } });
  assert.equal(privateFolder.status, 200);
  assert.equal((await notes("101", { notes: noteCanary })).status, 200);
  assert.equal((await move("101", { folderId: privateFolder.body.id })).status, 200);

  const closedSessionExport = await request("accounts/101/backup/session", { method: "POST" });
  assert.equal(closedSessionExport.status, 410);
  assert.match(closedSessionExport.headers.get("content-type") || "", /application\/json/);
  assert.equal(closedSessionExport.buffer.includes(Buffer.from(noteCanary)), false);
  assert.equal(closedSessionExport.buffer.includes(Buffer.from(folderCanary)), false);
  const closedTdataExport = await request("accounts/101/backup/tdata", { method: "POST" });
  assert.equal(closedTdataExport.status, 410);
  assert.equal(closedTdataExport.buffer.includes(Buffer.from(noteCanary)), false);
  assert.equal(closedTdataExport.buffer.includes(Buffer.from(folderCanary)), false);

  const exportStore = openBackups(directory);
  try {
    let sessionBytes;
    await executeExportSession({
      backups: exportStore,
      permit: { action: "export-session", path: "C:\\synthetic\\out.session", accountId: "101", format: "session" },
      accountId: "101", format: "session",
      writer: async (path, bytes) => {
        sessionBytes = bytes;
        return { path, bytes: bytes.length, sha256: "synthetic" };
      },
    });
    assert.equal(sessionBytes.subarray(0, 15).toString("utf8"), "SQLite format 3");
    assert.equal(sessionBytes.includes(Buffer.from(noteCanary)), false);
    assert.equal(sessionBytes.includes(Buffer.from(folderCanary)), false);

    let tdataBytes;
    await executeExportSession({
      backups: exportStore,
      permit: { action: "export-tdata", path: "C:\\synthetic\\out.zip", accountId: "101", format: "tdata" },
      accountId: "101", format: "tdata",
      writer: async (path, bytes) => {
        tdataBytes = bytes;
        return { path, bytes: bytes.length, sha256: "synthetic" };
      },
    });
    const files = await zipContents(tdataBytes);
    assert.ok(files.length > 0);
    for (const file of files) {
      assert.equal(file.name.includes(noteCanary), false);
      assert.equal(file.name.includes(folderCanary), false);
      assert.equal(file.buffer.includes(Buffer.from(noteCanary)), false);
      assert.equal(file.buffer.includes(Buffer.from(folderCanary)), false);
    }
  } finally {
    exportStore.close();
  }

  const preserved = (await request("accounts")).body.find(({ id }) => id === "101");
  assert.equal(preserved.notes, noteCanary);
  assert.equal(preserved.folderId, privateFolder.body.id);
  assert.equal(telegramCalls, 0);
});
