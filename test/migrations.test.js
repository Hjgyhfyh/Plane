import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import { openBackups } from "../backups.js";
import { migrateAccounts, schemaVersion } from "../migrations.js";
import { createTelegramQueue } from "../telegram-queue.js";
import { temporaryDirectory } from "./fixtures.js";

function legacy(path) {
  const db = new Database(path);
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, profile TEXT NOT NULL, session TEXT NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE telegram_credentials (id INTEGER PRIMARY KEY, apiId INTEGER NOT NULL, apiHash TEXT NOT NULL);
    CREATE TABLE session_connections (key TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL);
    INSERT INTO telegram_credentials (id, apiId, apiHash) VALUES (1, 12345, 'fixture-hash');
  `);
  const insert = db.prepare("INSERT INTO accounts (id, profile, session, updated) VALUES (?, ?, ?, ?)");
  insert.run("11", JSON.stringify({
    id: "11", name: "First", twoFactor: true, favorite: true, tags: ["A", "B", "A"],
    notes: "fixture memo", premiumEndsOn: "2027-01-31", sessionHealth: { state: "active", checkedAt: 123 },
  }), "first-test-session", 123);
  insert.run("12", JSON.stringify({ id: "12", name: "Second" }), "second-test-session", 124);
  return db;
}

test("initialises a fresh database and reopens it without changing versions or account order", async (t) => {
  const directory = await temporaryDirectory(t);
  let backups = openBackups(directory);
  try {
    backups.save({ id: "11", name: "First" }, "synthetic");
    const initial = backups.sessionEntry("11");
    backups.close();
    backups = openBackups(directory);
    assert.deepEqual(backups.sessionEntry("11"), initial);
    const db = new Database(join(directory, "accounts.sqlite"), { readonly: true });
    try {
      assert.equal(db.pragma("user_version", { simple: true }), schemaVersion);
    } finally {
      db.close();
    }
  } finally {
    backups.close();
  }
});

test("migrates a legacy database and preserves local metadata, credentials, sessions and order", async (t) => {
  const directory = await temporaryDirectory(t);
  const path = join(directory, "accounts.sqlite");
  const old = legacy(path);
  old.exec("ALTER TABLE accounts ADD COLUMN extra_feature INTEGER NOT NULL DEFAULT 0");
  old.close();
  const backups = openBackups(directory);
  try {
    assert.deepEqual(backups.credentials(), { apiId: 12345, apiHash: "fixture-hash" });
    assert.equal(backups.session("11"), "first-test-session");
    const before = backups.sessionEntry("11");
    const initial = backups.profile("11");
    assert.equal(initial.sessionHealth.checkedAt, 123);
    assert.equal(initial.premiumEndsOnSource, "manual");
    backups.save({ id: "11", name: "Reimported", twoFactor: false }, before.session);
    assert.equal(backups.sessionEntry("11").version, before.version);
    const updated = backups.updateProfile("11", before.version, { name: "Refreshed" }, undefined, { profile: 200 });
    assert.equal(updated.name, "Refreshed");
    assert.equal(updated.twoFactor, false);
    assert.equal(updated.addedAt, 123);
    assert.equal(updated.favorite, true);
    assert.equal(updated.notes, "fixture memo");
    assert.equal(updated.premiumEndsOn, "2027-01-31");
    assert.deepEqual(updated.tags, ["A", "B"]);
    assert.deepEqual(backups.list().map(({ id }) => id), ["12", "11"]);
    assert.equal(backups.save({ id: "13", name: "Third" }, "fixture-3").id, "13");
    backups.save({ id: "11", name: "Replaced" }, "other-fixture");
    assert.equal(backups.updateProfile("11", before.version, { name: "Late" }), null);
    const { version } = backups.sessionEntry("11");
    backups.remove("11");
    assert.equal(backups.updateProfile("11", version, { name: "Deleted" }), null);
    const reopened = backups.save({ id: "11", name: "New entry" }, "other-fixture");
    assert.notEqual(backups.sessionEntry("11").version, version);
    assert.deepEqual(reopened.tags, []);
    assert.equal(reopened.premiumEndsOn, null);
  } finally {
    backups.close();
  }
});

test("rolls back a broken migration and succeeds after the interruption is repaired", async (t) => {
  const directory = await temporaryDirectory(t);
  const path = join(directory, "accounts.sqlite");
  let db = legacy(path);
  db.exec(`CREATE TRIGGER interrupt_fixture BEFORE UPDATE OF profile ON accounts WHEN old.id = '12'
    BEGIN SELECT RAISE(ABORT, 'fixture interrupted'); END`);
  db.close();
  assert.throws(() => openBackups(directory), /fixture interrupted/);
  db = new Database(path);
  try {
    assert.equal(db.pragma("user_version", { simple: true }), 0);
    assert.equal(db.prepare("SELECT count(*) FROM accounts").pluck().get(), 2);
    assert.equal(db.prepare("SELECT count(*) FROM sqlite_schema WHERE name = 'account_sessions'").pluck().get(), 0);
    db.exec("DROP TRIGGER interrupt_fixture");
    db.pragma("foreign_keys = ON");
    migrateAccounts(db);
    assert.equal(db.pragma("user_version", { simple: true }), schemaVersion);
  } finally {
    db.close();
  }
});

test("refuses unknown and future schemas without overwriting the files", async (t) => {
  for (const [sql, message] of [
    ["CREATE TABLE unrelated (marker TEXT)", /Неизвестная схема/],
    [`PRAGMA user_version = ${schemaVersion + 1}; CREATE TABLE unrelated (marker TEXT)`, /несовместима/],
  ]) {
    const directory = await temporaryDirectory(t);
    const path = join(directory, "accounts.sqlite");
    const db = new Database(path);
    db.exec(sql);
    db.close();
    const original = await readFile(path);
    assert.throws(() => openBackups(directory), message);
    assert.deepEqual(await readFile(path), original);
  }
});

test("stores the maximum Telegram pause independently of profile updates", async (t) => {
  const directory = await temporaryDirectory(t);
  let backups = openBackups(directory);
  try {
    backups.setPause("global", "FLOOD_WAIT", 20_000);
    backups.setPause("global", "FLOOD_PREMIUM_WAIT", 10_000);
    backups.close();
    backups = openBackups(directory);
    assert.deepEqual(backups.pause("global", 19_999), { scope: "global", code: "FLOOD_WAIT", retryAt: 20_000 });
    assert.equal(backups.pause("global", 20_000), null);
    backups.setUnknownPause(35_000);
    backups.setUnknownPause(30_000);
    backups.setPause("global", "FLOOD_WAIT", 40_000);
    assert.equal(backups.clearUnknownPause(39_999).changes, 0);
    assert.deepEqual(backups.pause("global", 39_999), { scope: "global", code: "FLOOD_WAIT", retryAt: 40_000 });
    assert.deepEqual(backups.pause("global", 40_000), {
      scope: "global", code: "FLOOD_WAIT_UNKNOWN", retryAt: null, resumeAfter: 35_000,
    });
    assert.equal(backups.clearUnknownPause(40_000).changes, 1);
    assert.equal(backups.pause("global", 40_000), null);
  } finally {
    backups.close();
  }
});

test("upgrades an existing unknown pause from schema 2 and starts its cooldown only once", async (t) => {
  const directory = await temporaryDirectory(t);
  openBackups(directory).close();
  const db = new Database(join(directory, "accounts.sqlite"));
  try {
    db.exec(`
      ALTER TABLE network_pauses DROP COLUMN resume_after;
      PRAGMA user_version = 2;
      INSERT INTO network_pauses (scope, code, retry_at) VALUES ('global', 'FLOOD_WAIT_UNKNOWN', NULL);
    `);
  } finally {
    db.close();
  }
  const now = 1_000_000;
  for (const startup of [now, now + 60_000]) {
    const backups = openBackups(directory);
    const queue = createTelegramQueue({ backups, now: () => startup });
    try {
      assert.deepEqual(queue.pause(), {
        scope: "global", code: "FLOOD_WAIT_UNKNOWN", retryAt: null, resumeAfter: now + 60 * 60_000,
      });
    } finally {
      await queue.stop();
      backups.close();
    }
  }
});

test("guarded account writes preserve replacements and allow a fresh add after deletion", async (t) => {
  const directory = await temporaryDirectory(t);
  const backups = openBackups(directory);
  backups.save({ id: "101", name: "Original" }, "fixture-old");
  const pending = backups.beginAccountWrite();
  try {
    backups.save({ id: "101", name: "Replacement" }, "fixture-current");
    assert.equal(pending.save({ id: "101", name: "Late" }, "fixture-old"), null);
    assert.equal(backups.session("101"), "fixture-current");

    backups.save({ id: "102", name: "Added meanwhile", sessionHealth: { state: "inactive" } }, "fixture-session");
    const version = backups.sessionEntry("102").version;
    assert.deepEqual(backups.removeInactive([{ id: "102", version }]), { removed: ["102"], skipped: [] });
    assert.equal(pending.save({ id: "102", name: "Late" }, "fixture-session"), null);
    const fresh = backups.beginAccountWrite();
    try {
      assert.equal(fresh.save({ id: "102", name: "Added again" }, "fixture-new").profile.name, "Added again");
      assert.equal(pending.save({ id: "102", name: "Late" }, "fixture-session"), null);
    } finally {
      fresh.release();
    }
  } finally {
    pending.release();
    backups.close();
  }
});
