import assert from "node:assert/strict";
import { test } from "node:test";
import { collectBackupSources, createImportBudget, safeArchivePath } from "../backup-import.js";
import { maxTdataBytes } from "../import-formats.js";
import { desktopSessions, readSession, workerEnvironment } from "../session-import.js";
import { fixtureSession, sessionFile, tdataFiles, zipFiles } from "./fixtures.js";

test("reads Telethon and Pyrogram SQLite fixtures in an isolated worker without a Telegram client", async () => {
  for (const pyrogram of [false, true]) {
    assert.deepEqual((await readSession(sessionFile({ pyrogram }))).authKey, fixtureSession().authKey);
  }
  await assert.rejects(() => readSession(sessionFile({ pyrogram: true, testMode: true })), { code: "SESSION_PRIMARY_REQUIRED" });
  await assert.rejects(() => readSession(sessionFile({ valid: false })), { code: "SESSION_PRIMARY_REQUIRED" });
  await assert.rejects(() => readSession({ originalname: "broken.session", buffer: Buffer.from("invalid") }), { code: "SESSION_FORMAT" });
  const env = workerEnvironment({
    SystemRoot: "C:\\Windows", PLANE_DATA_DIR: "C:\\secret-vault", TELEGRAM_API_HASH: "secret",
    TELEGRAM_API_ID: "12345", PLANE_TELEGRAM_PROXY: "socks5://secret", PLANE_ENV_FILE: "secret.env",
  });
  assert.deepEqual(env, { SystemRoot: "C:\\Windows" });
});

test("reads each account in a synthetic protected tdata and rejects a wrong passcode", async () => {
  const files = await tdataFiles("fixture-passcode");
  const jobs = await desktopSessions(files, "fixture-passcode");
  assert.equal(jobs.length, 2);
  for (const [index, read] of jobs.entries()) {
    const session = await read();
    assert.deepEqual(Buffer.from(session.authKey), fixtureSession(index + 1).authKey);
    assert.equal(session.self.userId, 101 + index);
  }
  await assert.rejects(() => desktopSessions(files, "wrong-passcode"), { code: "TDATA_PASSWORD_INVALID" });
});

test("validates tdata structure, duplicate names and supported TDF versions without ignoreVersion", async () => {
  const files = await tdataFiles("fixture-passcode");
  const key = files.find((file) => file.originalname === "key_datas");
  assert.ok(key);
  const duplicate = [...files, { originalname: "Key_datas", buffer: Buffer.from(key.buffer) }];
  await assert.rejects(() => desktopSessions(duplicate, "fixture-passcode"), { code: "TDATA_DUPLICATE_NAMES" });
  const corruptMagic = files.map((file) => file === key
    ? { ...file, buffer: Buffer.concat([Buffer.from("NOPE", "ascii"), file.buffer.subarray(4)]) }
    : file);
  await assert.rejects(() => desktopSessions(corruptMagic, "fixture-passcode"), { code: "TDATA_DAMAGED" });
  const future = Buffer.from(key.buffer);
  future.writeInt32LE(5008004, 4);
  const futureFiles = files.map((file) => file === key ? { ...file, buffer: future } : file);
  await assert.rejects(() => desktopSessions(futureFiles, "fixture-passcode"), { code: "TDATA_VERSION_UNSUPPORTED" });
  await assert.rejects(() => desktopSessions([{ originalname: "readme.txt", buffer: Buffer.from("x") }], ""), { code: "TDATA_KEY_MISSING" });
});

test("finds sessions in nested ZIPs and bounds entry size and depth", async () => {
  const inner = await zipFiles([["folder/valid.session", sessionFile().buffer], ["key_datas", Buffer.alloc(maxTdataBytes + 1)]]);
  const archive = await zipFiles([["inner.zip", inner], ["ignored.txt", Buffer.from("fixture")]]);
  const { sources, issues } = await collectBackupSources([{ originalname: "outer.zip", buffer: archive }]);
  assert.deepEqual(sources.map((source) => source.type), ["session"]);
  assert.equal(issues[0], "ZIP_ENTRY_TOO_LARGE");
  const wrapped = await zipFiles([["outer.zip", archive]]);
  const tooDeep = await zipFiles([["wrapped.zip", wrapped]]);
  const result = await collectBackupSources([{ originalname: "top.zip", buffer: tooDeep }]);
  assert.equal(result.sources.length, 0);
  assert.ok(result.issues.includes("ZIP_TOO_DEEP"));
});

test("import budget bounds memory, time, entries and simultaneously open files", async () => {
  const expired = await collectBackupSources([{ originalname: "valid.session", buffer: sessionFile().buffer }], {
    budget: createImportBudget({ deadline: Date.now() - 1 }),
  });
  assert.equal(expired.sources.length, 0);
  assert.ok(expired.issues.includes("IMPORT_TIMEOUT"));

  const memory = await collectBackupSources([{ originalname: "valid.session", buffer: sessionFile().buffer }], {
    budget: createImportBudget({ maxBytes: 50 }),
  });
  assert.equal(memory.sources.length, 0);
  assert.ok(memory.issues.includes("IMPORT_MEMORY_LIMIT"));

  const budget = createImportBudget({ maxOpenFiles: 1 });
  await budget.openFile(async () => {
    await assert.rejects(() => budget.openFile(async () => {}), { code: "IMPORT_OPEN_FILES_BUSY" });
  });
  await budget.openFile(async () => {
    assert.equal(budget.used.openFiles, 1);
  });
  assert.equal(budget.used.openFiles, 0);
  assert.throws(() => budget.chargeEntries(10_001), { code: "ZIP_TOO_MANY_FILES" });
  await assert.rejects(() => readSession(sessionFile(), { timeoutMs: 0 }), { code: "SESSION_CHECK_TIMEOUT" });
});

test("rejects ambiguous duplicate archive entries and duplicate tdata folder names", async () => {
  const duplicate = await collectBackupSources([{
    originalname: "dup.zip",
    buffer: await zipFiles([
      ["dup/valid.session", sessionFile().buffer],
      ["dup/valid.session", sessionFile().buffer],
    ]),
  }]);
  assert.equal(duplicate.sources.length, 1);
  assert.ok(duplicate.issues.includes("ZIP_DUPLICATE_ENTRY"));

  const tdata = await tdataFiles("fixture-passcode");
  const duplicateFolder = await collectBackupSources(tdata.map((file) => ({
    originalname: `tdata/${file.originalname}`,
    buffer: file.buffer,
  })).concat([{
    originalname: "tdata/KEY_DATAS",
    buffer: tdata.find((file) => file.originalname === "key_datas").buffer,
  }]));
  assert.equal(duplicateFolder.sources.length, 0);
  assert.ok(duplicateFolder.issues.includes("TDATA_DUPLICATE_NAMES"));
  assert.ok(duplicateFolder.issues.includes("IMPORT_DUPLICATE_FILE"));

  const mixedCaseFolder = await collectBackupSources(tdata.map((file) => ({
    originalname: `TData/${file.originalname}`,
    buffer: file.buffer,
  })).concat([{
    originalname: "tdata/KEY_DATAS",
    buffer: tdata.find((file) => file.originalname === "key_datas").buffer,
  }]));
  assert.equal(mixedCaseFolder.sources.length, 0);
  assert.ok(mixedCaseFolder.issues.includes("TDATA_DUPLICATE_NAMES"));
  assert.ok(mixedCaseFolder.issues.includes("IMPORT_DUPLICATE_FILE"));
});

test("rejects unsafe archive paths before reading entries", () => {
  assert.equal(safeArchivePath("tdata/key_datas"), "tdata/key_datas");
  assert.equal(safeArchivePath("folder\\valid.session"), "folder/valid.session");
  for (const unsafe of ["../evil.session", "folder/../../evil.session", "/absolute/key_datas", "C:\\evil.session", "", "dir/", "bad\0.session"]) {
    assert.equal(safeArchivePath(unsafe), null, unsafe);
  }
});
