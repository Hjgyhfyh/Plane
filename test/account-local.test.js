import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import yauzl from "yauzl";
import { writeStringSession } from "@mtcute/core/utils.js";
import { openBackups } from "../backups.js";
import { executeExportSession } from "../backup-service.js";
import { failureMessage, i18next } from "../i18n.js";
import { schemaVersion } from "../migrations.js";
import { startPlane } from "../plane-server.js";
import {
  createFolder as createFolderRequest, deleteFolder as deleteFolderRequest, moveAccount as moveAccountRequest,
  renameFolder as renameFolderRequest, saveNotes as saveNotesRequest,
} from "../profiles.js";
import { fixtureCredentials, fixtureSession, temporaryDirectory } from "./fixtures.js";

/** @param {any} response @param {number} status @param {string} code @param {Record<string, unknown>} [params] */
function assertApiFailure(response, status, code, params = {}) {
  assert.equal(response.status, status);
  assert.equal(response.body?.code, code);
  assert.equal(response.body?.error, code);
  assert.deepEqual(response.body?.params, params);
  assert.doesNotMatch(String(response.body?.error ?? ""), /[А-Яа-яЁё]/);
  assert.doesNotMatch(String(response.body?.code ?? ""), /[А-Яа-яЁё]/);
}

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
    assert.throws(() => backups.createFolder("  работа "), {
      status: 409, code: "FOLDER_NAME_DUPLICATE", params: {},
    });
    assert.throws(() => backups.createFolder(""), { status: 400, code: "FOLDER_NAME_REQUIRED", params: {} });
    assert.throws(() => backups.createFolder("   "), { status: 400, code: "FOLDER_NAME_REQUIRED", params: {} });
    assert.throws(() => backups.createFolder("x".repeat(61)), {
      status: 400, code: "FOLDER_NAME_TOO_LONG", params: { max: 60 },
    });
    assert.throws(() => backups.createFolder("two\nlines"), { status: 400, code: "FOLDER_NAME_INVALID", params: {} });
    assert.throws(() => backups.createFolder(7), { status: 400, code: "FOLDER_NAME_REQUIRED", params: {} });

    backups.setNotes("101", "Заметка");
    assert.deepEqual(backups.moveAccount("101", first.id), { id: "101", folderId: first.id });
    assert.throws(() => backups.moveAccount("101", "missing"), {
      status: 404, code: "FOLDER_NOT_FOUND", params: {},
    });
    assert.throws(() => backups.moveAccount("999", first.id), {
      status: 404, code: "ACCOUNT_NOT_FOUND", params: {},
    });
    assert.throws(() => backups.moveAccount("101", 7), {
      status: 400, code: "ACCOUNT_FOLDER_INVALID", params: {},
    });
    assert.throws(() => backups.setNotes("999", "x"), { status: 404, code: "ACCOUNT_NOT_FOUND", params: {} });
    assert.throws(() => backups.setNotes("101", 7), { status: 400, code: "NOTES_INVALID", params: {} });
    assert.throws(() => backups.setNotes("101", "x".repeat(4001)), {
      status: 400, code: "NOTES_TOO_LONG", params: { max: 4000 },
    });
    assert.throws(() => backups.setNotes("101", "bad\u0000text"), {
      status: 400, code: "NOTES_INVALID_CHARACTERS", params: {},
    });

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

    assert.throws(() => backups.renameFolder(first.id, "семья"), {
      status: 409, code: "FOLDER_NAME_DUPLICATE", params: {},
    });
    assert.throws(() => backups.renameFolder(first.id, "x".repeat(61)), {
      status: 400, code: "FOLDER_NAME_TOO_LONG", params: { max: 60 },
    });
    assert.throws(() => backups.renameFolder("missing", "Имя"), {
      status: 404, code: "FOLDER_NOT_FOUND", params: {},
    });
    assert.equal(backups.renameFolder(second.id, "Дом").name, "Дом");
    const renamed = backups.renameFolder(first.id, "  Семья  ");
    assert.equal(renamed.name, "Семья");
    assert.throws(() => backups.renameFolder(second.id, "семья"), {
      status: 409, code: "FOLDER_NAME_DUPLICATE", params: {},
    });
    assert.equal(backups.profile("101").folderId, first.id);

    backups.deleteFolder(first.id);
    assert.throws(() => backups.deleteFolder(first.id), { status: 404, code: "FOLDER_NOT_FOUND", params: {} });
    assert.throws(() => backups.deleteFolder(7), { status: 404, code: "FOLDER_NOT_FOUND", params: {} });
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
  /** @type {Array<[unknown, string, Record<string, unknown>]>} */
  const badFolders = [
    [{}, "FOLDER_NAME_REQUIRED", {}],
    [{ name: "   " }, "FOLDER_NAME_REQUIRED", {}],
    [{ name: "x".repeat(61) }, "FOLDER_NAME_TOO_LONG", { max: 60 }],
    [{ name: "two\nlines" }, "FOLDER_NAME_INVALID", {}],
    [{ name: 5 }, "FOLDER_NAME_REQUIRED", {}],
  ];
  for (const [body, code, params] of badFolders) {
    assertApiFailure(await request("folders", { method: "POST", body }), 400, code, params);
  }
  const work = await request("folders", { method: "POST", body: { name: "  Работа  " } });
  assert.equal(work.status, 200);
  assert.equal(work.body.name, "Работа");
  assert.equal(typeof work.body.id, "string");
  assert.equal(typeof work.body.createdAt, "number");
  assertApiFailure(await request("folders", { method: "POST", body: { name: "работа" } }), 409, "FOLDER_NAME_DUPLICATE");
  const home = await request("folders", { method: "POST", body: { name: "Семья" } });
  assert.equal(home.status, 200);
  assert.deepEqual((await request("folders")).body.map(({ id }) => id), [work.body.id, home.body.id]);

  const patch = (id, body) => request("folders/" + id, { method: "PATCH", body });
  assertApiFailure(await patch(home.body.id, { name: "работа" }), 409, "FOLDER_NAME_DUPLICATE");
  assertApiFailure(await patch(home.body.id, { name: " " }), 400, "FOLDER_NAME_REQUIRED");
  assertApiFailure(await patch("missing", { name: "Дом" }), 404, "FOLDER_NOT_FOUND");
  const renamed = await patch(home.body.id, { name: "Дом" });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.name, "Дом");
  assert.equal(renamed.body.createdAt, home.body.createdAt);

  const notes = (id, body) => request(`accounts/${id}/notes`, { method: "POST", body });
  /** @type {Array<[unknown, string, Record<string, unknown>]>} */
  const badNotes = [
    [{}, "NOTES_INVALID", {}],
    [{ notes: 5 }, "NOTES_INVALID", {}],
    [{ notes: "bad\u0000text" }, "NOTES_INVALID_CHARACTERS", {}],
    [{ notes: "x".repeat(4001) }, "NOTES_TOO_LONG", { max: 4000 }],
  ];
  for (const [body, code, params] of badNotes) {
    assertApiFailure(await notes("101", body), 400, code, params);
  }
  assertApiFailure(await notes("999", { notes: "x" }), 404, "ACCOUNT_NOT_FOUND");
  assertApiFailure(await notes("abc", { notes: "x" }), 404, "ACCOUNT_NOT_FOUND");
  const saved = await notes("101", { notes: "  Заметка\r\nстрока  " });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body, { id: "101", notes: "Заметка\nстрока" });

  const move = (id, body) => request(`accounts/${id}/folder`, { method: "POST", body });
  assertApiFailure(await move("101", {}), 400, "ACCOUNT_FOLDER_INVALID");
  assertApiFailure(await move("101", { folderId: 12 }), 400, "ACCOUNT_FOLDER_INVALID");
  assertApiFailure(await move("101", { folderId: "missing" }), 404, "FOLDER_NOT_FOUND");
  assertApiFailure(await move("999", { folderId: work.body.id }), 404, "ACCOUNT_NOT_FOUND");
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
  assertApiFailure(await request("folders/" + work.body.id, { method: "DELETE" }), 404, "FOLDER_NOT_FOUND");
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

test("folder and note API errors return stable codes and translate in every locale", async (t) => {
  let server;
  t.after(() => server?.shutdown());
  const directory = await temporaryDirectory(t);
  const store = openBackups(directory);
  let work;
  let home;
  try {
    seedAccount(store, "101", 1);
    work = store.createFolder("Work");
    home = store.createFolder("Home");
  } finally {
    store.close();
  }
  let telegramCalls = 0;
  server = await startPlane({
    directory, assets: directory, port: 0,
    clientFactory() {
      telegramCalls++;
      throw new Error("Local folder and note validation must not open Telegram");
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
    return { status: response.status, body: parsed };
  }

  /** @type {Array<[string, {method?: string, body?: unknown}, number, string, Record<string, unknown>]>} */
  const cases = [
    ["folders", { method: "POST", body: { name: "" } }, 400, "FOLDER_NAME_REQUIRED", {}],
    ["folders", { method: "POST", body: { name: "   " } }, 400, "FOLDER_NAME_REQUIRED", {}],
    ["folders", { method: "POST", body: { name: 7 } }, 400, "FOLDER_NAME_REQUIRED", {}],
    ["folders", { method: "POST", body: { name: "two\nlines" } }, 400, "FOLDER_NAME_INVALID", {}],
    ["folders", { method: "POST", body: { name: "bad\u0007name" } }, 400, "FOLDER_NAME_INVALID", {}],
    ["folders", { method: "POST", body: { name: "x".repeat(61) } }, 400, "FOLDER_NAME_TOO_LONG", { max: 60 }],
    ["folders", { method: "POST", body: { name: "😀".repeat(61) } }, 400, "FOLDER_NAME_TOO_LONG", { max: 60 }],
    ["folders", { method: "POST", body: { name: "work" } }, 409, "FOLDER_NAME_DUPLICATE", {}],
    [`folders/${home.id}`, { method: "PATCH", body: { name: "  " } }, 400, "FOLDER_NAME_REQUIRED", {}],
    [`folders/${home.id}`, { method: "PATCH", body: { name: "x".repeat(61) } }, 400, "FOLDER_NAME_TOO_LONG", { max: 60 }],
    [`folders/${home.id}`, { method: "PATCH", body: { name: "a\tb" } }, 400, "FOLDER_NAME_INVALID", {}],
    [`folders/${home.id}`, { method: "PATCH", body: { name: "WORK" } }, 409, "FOLDER_NAME_DUPLICATE", {}],
    ["folders/missing", { method: "PATCH", body: { name: "Новое" } }, 404, "FOLDER_NOT_FOUND", {}],
    ["folders/missing", { method: "PATCH", body: { name: "" } }, 400, "FOLDER_NAME_REQUIRED", {}],
    ["folders/missing", { method: "DELETE" }, 404, "FOLDER_NOT_FOUND", {}],
    ["accounts/101/notes", { method: "POST", body: { notes: 7 } }, 400, "NOTES_INVALID", {}],
    ["accounts/101/notes", { method: "POST", body: { notes: "bad\u0000note" } }, 400, "NOTES_INVALID_CHARACTERS", {}],
    ["accounts/101/notes", { method: "POST", body: { notes: "x".repeat(4001) } }, 400, "NOTES_TOO_LONG", { max: 4000 }],
    ["accounts/101/notes", { method: "POST", body: { notes: "😀".repeat(4001) } }, 400, "NOTES_TOO_LONG", { max: 4000 }],
    ["accounts/999/notes", { method: "POST", body: { notes: "x" } }, 404, "ACCOUNT_NOT_FOUND", {}],
    ["accounts/abc/notes", { method: "POST", body: { notes: "x" } }, 404, "ACCOUNT_NOT_FOUND", {}],
    ["accounts/101/folder", { method: "POST", body: {} }, 400, "ACCOUNT_FOLDER_INVALID", {}],
    ["accounts/101/folder", { method: "POST", body: { folderId: 12 } }, 400, "ACCOUNT_FOLDER_INVALID", {}],
    ["accounts/101/folder", { method: "POST", body: { folderId: "missing" } }, 404, "FOLDER_NOT_FOUND", {}],
    ["accounts/999/folder", { method: "POST", body: { folderId: work.id } }, 404, "ACCOUNT_NOT_FOUND", {}],
    ["accounts/999/folder", { method: "POST", body: { folderId: null } }, 404, "ACCOUNT_NOT_FOUND", {}],
  ];
  for (const locale of ["ru", "en", "es", "zh-CN"]) {
    assert.equal((await request("preferences/language", { method: "POST", body: { locale } })).status, 204, locale);
    const tLocale = i18next.getFixedT(locale);
    for (const [path, options, status, code, params] of cases) {
      const response = await request(path, options);
      const label = `${locale}:${path}:${code}`;
      assertApiFailure(response, status, code, params);
      const message = failureMessage(response.body, tLocale);
      assert.equal(message, tLocale(`errors.${code}`, params), label);
      assert.equal(message.includes("{{"), false, label);
      if (locale !== "ru") assert.doesNotMatch(message, /[А-Яа-яЁё]/, label);
    }
  }

  const longName = "😀".repeat(60);
  const boundaryFolder = await request("folders", { method: "POST", body: { name: longName } });
  assert.equal(boundaryFolder.status, 200);
  assert.equal(boundaryFolder.body.name, longName);
  const longNote = "😀".repeat(4000);
  const boundaryNote = await request("accounts/101/notes", { method: "POST", body: { notes: longNote } });
  assert.equal(boundaryNote.status, 200);
  assert.deepEqual(boundaryNote.body, { id: "101", notes: longNote });
  assert.equal(telegramCalls, 0);
});

test("local folder and note requests keep server code and params for failureMessage", async () => {
  const original = globalThis.fetch;
  /** @type {Array<{ run: () => Promise<unknown>, path: string, method: string, status: number, body: { error: string, code: string, params: Record<string, unknown> } }>} */
  const cases = [
    {
      run: () => createFolderRequest(""), path: "/api/folders", method: "POST", status: 400,
      body: { error: "FOLDER_NAME_REQUIRED", code: "FOLDER_NAME_REQUIRED", params: {} },
    },
    {
      run: () => renameFolderRequest("folder-1", "x"), path: "/api/folders/folder-1", method: "PATCH", status: 400,
      body: { error: "FOLDER_NAME_TOO_LONG", code: "FOLDER_NAME_TOO_LONG", params: { max: 60 } },
    },
    {
      run: () => deleteFolderRequest("folder-1"), path: "/api/folders/folder-1", method: "DELETE", status: 404,
      body: { error: "FOLDER_NOT_FOUND", code: "FOLDER_NOT_FOUND", params: {} },
    },
    {
      run: () => saveNotesRequest("101", "x"), path: "/api/accounts/101/notes", method: "POST", status: 400,
      body: { error: "NOTES_TOO_LONG", code: "NOTES_TOO_LONG", params: { max: 4000 } },
    },
    {
      run: () => moveAccountRequest("999", null), path: "/api/accounts/999/folder", method: "POST", status: 404,
      body: { error: "ACCOUNT_NOT_FOUND", code: "ACCOUNT_NOT_FOUND", params: {} },
    },
    {
      run: () => moveAccountRequest("101", "missing"), path: "/api/accounts/101/folder", method: "POST", status: 404,
      body: { error: "FOLDER_NOT_FOUND", code: "FOLDER_NOT_FOUND", params: {} },
    },
  ];
  try {
    for (const item of cases) {
      globalThis.fetch = async (input, init = {}) => {
        assert.equal(String(input), item.path);
        assert.equal(init.method ?? "GET", item.method);
        return new Response(JSON.stringify(item.body), {
          status: item.status, headers: { "Content-Type": "application/json" },
        });
      };
      await assert.rejects(item.run(), (/** @type {any} */ error) => {
        assert.equal(error.status, item.status);
        assert.equal(error.code, item.body.code);
        assert.deepEqual(error.params, item.body.params);
        for (const locale of ["ru", "en", "es", "zh-CN"]) {
          const tLocale = i18next.getFixedT(locale);
          const message = failureMessage(error, tLocale);
          assert.equal(message, tLocale(`errors.${item.body.code}`, item.body.params), `${locale}:${item.body.code}`);
          if (locale !== "ru") assert.doesNotMatch(message, /[А-Яа-яЁё]/, `${locale}:${item.body.code}`);
        }
        return true;
      });
    }
  } finally {
    globalThis.fetch = original;
  }
});
