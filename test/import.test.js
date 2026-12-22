import assert from "node:assert/strict";
import { test } from "node:test";
import { collectBackupSources } from "../backup-import.js";
import { maxTdataBytes } from "../import-formats.js";
import { desktopSessions, readSession } from "../session-import.js";
import { fixtureSession, sessionFile, tdataFiles, zipFiles } from "./fixtures.js";

test("reads Telethon and Pyrogram SQLite fixtures without a Telegram client", () => {
  for (const pyrogram of [false, true]) {
    assert.deepEqual(readSession(sessionFile({ pyrogram })).authKey, fixtureSession().authKey);
  }
  assert.throws(() => readSession(sessionFile({ pyrogram: true, testMode: true })), { code: "SESSION_PRIMARY_REQUIRED" });
  assert.throws(() => readSession(sessionFile({ valid: false })), { code: "SESSION_PRIMARY_REQUIRED" });
  assert.throws(() => readSession({ originalname: "broken.session", buffer: Buffer.from("invalid") }), { code: "SESSION_FORMAT" });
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
