import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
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

test("keeps Telegram profile, local metadata, sessions, tags, state and pauses in separate tables with indexes", async (t) => {
  const directory = await temporaryDirectory(t);
  openBackups(directory).close();
  const db = new Database(join(directory, "accounts.sqlite"), { readonly: true });
  try {
    const columns = (table) => db.pragma(`table_info(${table})`).map(({ name }) => name);
    assert.deepEqual(columns("accounts"), ["id", "profile", "updated"]);
    assert.deepEqual(columns("account_local"), [
      "account_id", "added_at", "favorite", "notes", "premium_ends_on", "premium_source",
    ]);
    assert.deepEqual(columns("account_sessions"), ["account_id", "session", "version"]);
    assert.deepEqual(columns("account_state"), ["account_id", "health", "freshness"]);
    assert.deepEqual(columns("tags"), ["name"]);
    assert.deepEqual(columns("account_tags"), ["account_id", "tag"]);
    assert.deepEqual(columns("network_pauses"), ["scope", "code", "retry_at", "resume_after"]);
    const indexes = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'index'").pluck().all();
    assert.ok(indexes.includes("account_local_order"));
    assert.ok(indexes.includes("account_tags_lookup"));
    assert.deepEqual(db.pragma("index_info(account_local_order)").map(({ name }) => name), ["added_at"]);
    assert.deepEqual(db.pragma("index_info(account_tags_lookup)").map(({ name }) => name), ["tag", "account_id"]);
    assert.deepEqual(db.pragma("foreign_key_list(account_local)").map(({ table, from, on_delete: onDelete }) =>
      [table, from, onDelete]), [["accounts", "account_id", "CASCADE"]]);
  } finally {
    db.close();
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
  for (const [sql, message] of /** @type {[string, RegExp][]} */ ([
    ["CREATE TABLE unrelated (marker TEXT)", /Неизвестная схема/],
    [`PRAGMA user_version = ${schemaVersion + 1}; CREATE TABLE unrelated (marker TEXT)`, /несовместима/],
  ])) {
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

test("validates manual Premium dates when migrating version 0 and keeps only real calendar dates", async (t) => {
  const directory = await temporaryDirectory(t);
  const path = join(directory, "accounts.sqlite");
  const old = new Database(path);
  old.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, profile TEXT NOT NULL, session TEXT NOT NULL, updated INTEGER NOT NULL);
  `);
  const insert = old.prepare("INSERT INTO accounts (id, profile, session, updated) VALUES (?, ?, ?, ?)");
  const rows = [
    ["31", { id: "31", name: "Valid", favorite: true, tags: ["A", "B"], notes: "memo", premiumEndsOn: "2027-01-31" }, "s31", 100],
    ["32", { id: "32", name: "Garbage", premiumEndsOn: "bad-date" }, "s32", 101],
    ["33", { id: "33", name: "Rollover", premiumEndsOn: "2026-02-31" }, "s33", 102],
    ["34", { id: "34", name: "Non leap", premiumEndsOn: "2026-02-29" }, "s34", 103],
    ["35", { id: "35", name: "Leap", premiumEndsOn: "2024-02-29", premiumEndsOnSource: "manual" }, "s35", 104],
    ["36", { id: "36", name: "Blank", premiumEndsOn: "   " }, "s36", 105],
  ];
  for (const [id, profile, session, updated] of rows) insert.run(id, JSON.stringify(profile), session, updated);
  old.close();

  const backups = openBackups(directory);
  try {
    const valid = backups.profile("31");
    assert.equal(valid.premiumEndsOn, "2027-01-31");
    assert.equal(valid.premiumEndsOnSource, "manual");
    assert.equal(valid.favorite, true);
    assert.equal(valid.notes, "memo");
    assert.deepEqual(valid.tags, ["A", "B"]);
    for (const id of ["32", "33", "34", "36"]) {
      const profile = backups.profile(id);
      assert.equal(profile.premiumEndsOn, null, id);
      assert.equal(profile.premiumEndsOnSource, null, id);
    }
    const leap = backups.profile("35");
    assert.equal(leap.premiumEndsOn, "2024-02-29");
    assert.equal(leap.premiumEndsOnSource, "manual");
    assert.deepEqual(backups.list().map(({ id }) => id), ["36", "35", "34", "33", "32", "31"]);

    const before = backups.sessionEntry("31");
    backups.save({ id: "31", name: "Reimported", premiumEndsOn: "bad-date" }, before.session);
    assert.equal(backups.profile("31").premiumEndsOn, "2027-01-31");
    assert.equal(backups.save({ id: "37", name: "New bad", premiumEndsOn: "2026-02-31" }, "s37").premiumEndsOn, null);
    assert.equal(backups.setPremiumEnd("31", "2026-02-31"), false);
    assert.equal(backups.profile("31").premiumEndsOn, "2027-01-31");
    assert.equal(backups.setPremiumEnd("31", "2026-12-31"), true);
    assert.equal(backups.profile("31").premiumEndsOnSource, "manual");
    assert.equal(backups.setPremiumEnd("31", null), true);
    assert.equal(backups.profile("31").premiumEndsOn, null);
    assert.equal(backups.profile("31").premiumEndsOnSource, null);
  } finally {
    backups.close();
  }
});

async function downgradedFixture(directory, version) {
  const path = join(directory, "accounts.sqlite");
  openBackups(directory).close();
  const db = new Database(path);
  try {
    if (version < 4) db.exec("DROP TABLE account_login_history_settings; DROP TABLE account_login_history;");
    if (version < 3) db.exec("ALTER TABLE network_pauses DROP COLUMN resume_after");
    if (version < 2) db.exec("DROP TABLE app_settings");
    if (version === 3) {
      db.prepare("INSERT INTO app_settings (name, value) VALUES ('login-event-history', ?)")
        .run(JSON.stringify([{ type: "login_code", receivedAt: 950_000 }]));
    }
    if (version === 2) {
      db.prepare("INSERT INTO network_pauses (scope, code, retry_at) VALUES ('global', 'FLOOD_WAIT_UNKNOWN', NULL)").run();
    }
    db.prepare("INSERT INTO tags (name) VALUES (?)").run("step");
    const addAccount = db.prepare("INSERT INTO accounts (id, profile, updated) VALUES (?, ?, 123)");
    const addLocal = db.prepare(`INSERT INTO account_local
      (account_id, added_at, favorite, notes, premium_ends_on, premium_source) VALUES (?, ?, ?, ?, ?, ?)`);
    const addSession = db.prepare("INSERT INTO account_sessions (account_id, session, version) VALUES (?, ?, ?)");
    const addState = db.prepare("INSERT INTO account_state (account_id, health) VALUES (?, ?)");
    addAccount.run("71", JSON.stringify({ id: "71", name: "Valid" }));
    addLocal.run("71", 100, 1, "keep memo", "2027-01-31", "manual");
    addSession.run("71", "fixture-session-71", "v71");
    addState.run("71", JSON.stringify({ state: "active" }));
    db.prepare("INSERT INTO account_tags (account_id, tag) VALUES ('71', 'step')").run();
    addAccount.run("72", JSON.stringify({ id: "72", name: "Damaged" }));
    addLocal.run("72", 200, 0, "second memo", "2026-02-31", "manual");
    addSession.run("72", "fixture-session-72", "v72");
    addState.run("72", null);
    db.exec(`PRAGMA user_version = ${version}`);
  } finally {
    db.close();
  }
  return path;
}

test("upgrades schemas 1 through 4 step by step and preserves accounts, tags, notes, history, pauses and Premium", async (t) => {
  for (const version of [1, 2, 3, 4]) {
    const directory = await temporaryDirectory(t);
    await downgradedFixture(directory, version);
    const backups = openBackups(directory);
    try {
      assert.equal(backups.profile("71").premiumEndsOn, "2027-01-31", "version " + version);
      assert.equal(backups.profile("71").premiumEndsOnSource, "manual", "version " + version);
      assert.equal(backups.profile("72").premiumEndsOn, null, "version " + version);
      assert.equal(backups.profile("72").premiumEndsOnSource, null, "version " + version);
      assert.equal(backups.profile("71").favorite, true, "version " + version);
      assert.equal(backups.profile("71").notes, "keep memo", "version " + version);
      assert.deepEqual(backups.profile("71").tags, ["step"], "version " + version);
      assert.equal(backups.profile("72").notes, "second memo", "version " + version);
      assert.equal(backups.profile("71").addedAt, 100, "version " + version);
      assert.deepEqual(backups.list().map(({ id }) => id), ["72", "71"], "version " + version);
      assert.equal(backups.session("71"), "fixture-session-71", "version " + version);
      if (version === 2) {
        assert.deepEqual(backups.pause("global", 1_000), {
          scope: "global", code: "FLOOD_WAIT_UNKNOWN", retryAt: null, resumeAfter: 0,
        });
      }
      if (version === 3) {
        assert.equal(backups.setting("login-event-history"), undefined);
        assert.deepEqual(backups.loginHistory("71", 1_000_000).events, []);
        assert.equal(backups.loginHistory("72", 1_000_000).enabled, true);
      }
      if (version === 4) {
        assert.equal(backups.loginHistory("71", 1_000_000).enabled, false);
        backups.setLoginHistory("71", true);
        assert.equal(backups.loginHistory("71", 1_000_000).enabled, true);
      }
    } finally {
      backups.close();
    }
    const db = new Database(join(directory, "accounts.sqlite"), { readonly: true });
    try {
      assert.equal(db.pragma("user_version", { simple: true }), schemaVersion, "version " + version);
      assert.deepEqual(db.pragma("foreign_key_check"), [], "version " + version);
      assert.equal(db.prepare("SELECT count(*) FROM sqlite_schema WHERE name = 'account_sessions'").pluck().get(), 1);
      assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'app_settings'").pluck().get());
      assert.ok(db.pragma("table_info(network_pauses)").some(({ name }) => name === "resume_after"));
      assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'account_login_history'").pluck().get());
    } finally {
      db.close();
    }
  }
});

test("cleans damaged Premium dates in a schema 4 database without touching valid data, history, pauses or the old snapshot", async (t) => {
  const directory = await temporaryDirectory(t);
  const path = join(directory, "accounts.sqlite");
  openBackups(directory).close();
  let db = new Database(path);
  try {
    db.exec("PRAGMA user_version = 4");
    const addAccount = db.prepare("INSERT INTO accounts (id, profile, updated) VALUES (?, ?, 123)");
    const addLocal = db.prepare(`INSERT INTO account_local
      (account_id, added_at, favorite, notes, premium_ends_on, premium_source) VALUES (?, ?, ?, ?, ?, ?)`);
    const addSession = db.prepare("INSERT INTO account_sessions (account_id, session, version) VALUES (?, ?, ?)");
    const addState = db.prepare("INSERT INTO account_state (account_id, health) VALUES (?, ?)");
    const addTag = db.prepare("INSERT INTO tags (name) VALUES (?)");
    const linkTag = db.prepare("INSERT INTO account_tags (account_id, tag) VALUES (?, ?)");
    const rows = [
      ["41", 500, 1, "keep notes", "2027-01-31", "manual"],
      ["42", 600, 0, "bad notes", "bad-date", "manual"],
      ["43", 700, 0, "rollover notes", "2026-02-31", "manual"],
      ["44", 800, 0, "non leap notes", "2026-02-29", "manual"],
      ["45", 900, 1, "leap notes", "2024-02-29", "manual"],
      ["46", 1000, 0, "no date", null, null],
    ];
    for (const [id, addedAt, favorite, notes, date, source] of rows) {
      addAccount.run(id, JSON.stringify({ id, name: "Account " + id }));
      addLocal.run(id, addedAt, favorite, notes, date, source);
      addSession.run(id, "session-" + id, "version-" + id);
      addState.run(id, JSON.stringify({ state: "active" }));
    }
    for (const tag of ["x", "y"]) addTag.run(tag);
    linkTag.run("41", "x");
    linkTag.run("41", "y");
    linkTag.run("42", "y");
    db.prepare("INSERT INTO account_login_history_settings (account_id) VALUES ('41')").run();
    const addHistory = db.prepare("INSERT INTO account_login_history (account_id, type, received_at) VALUES (?, ?, ?)");
    addHistory.run("41", "login_code", 950_000);
    addHistory.run("41", "new_login", 900_000);
    db.prepare("INSERT INTO network_pauses (scope, code, retry_at, resume_after) VALUES ('global', 'FLOOD_WAIT', 20000, NULL)").run();
    db.prepare("INSERT INTO network_pauses (scope, code, retry_at, resume_after) VALUES ('key:fixture', 'AUTH_KEY_DUPLICATED', NULL, NULL)").run();
    db.prepare("INSERT INTO app_settings (name, value) VALUES ('language', 'en')").run();
  } finally {
    db.close();
  }
  const snapshotDirectory = await temporaryDirectory(t);
  const snapshot = join(snapshotDirectory, "accounts.migration.sqlite");
  const oldBytes = await readFile(path);
  await writeFile(snapshot, oldBytes);

  const backups = openBackups(directory);
  try {
    assert.equal(backups.profile("41").premiumEndsOn, "2027-01-31");
    assert.equal(backups.profile("41").premiumEndsOnSource, "manual");
    assert.equal(backups.profile("41").notes, "keep notes");
    assert.equal(backups.profile("41").favorite, true);
    assert.deepEqual(backups.profile("41").tags, ["x", "y"]);
    for (const id of ["42", "43", "44"]) {
      assert.equal(backups.profile(id).premiumEndsOn, null, id);
      assert.equal(backups.profile(id).premiumEndsOnSource, null, id);
    }
    assert.equal(backups.profile("42").notes, "bad notes");
    assert.deepEqual(backups.profile("42").tags, ["y"]);
    assert.equal(backups.profile("45").premiumEndsOn, "2024-02-29");
    assert.equal(backups.profile("45").premiumEndsOnSource, "manual");
    assert.equal(backups.profile("46").premiumEndsOn, null);
    assert.equal(backups.profile("46").premiumEndsOnSource, null);
    assert.deepEqual(backups.list().map(({ id }) => id), ["46", "45", "44", "43", "42", "41"]);
    assert.deepEqual(backups.loginHistory("41", 1_000_000), {
      enabled: true,
      events: [{ type: "login_code", receivedAt: 950_000 }, { type: "new_login", receivedAt: 900_000 }],
    });
    assert.deepEqual(backups.pause("global", 19_999), { scope: "global", code: "FLOOD_WAIT", retryAt: 20_000 });
    assert.equal(backups.pause("key:fixture", 0).code, "AUTH_KEY_DUPLICATED");
    assert.equal(backups.setting("language"), "en");
  } finally {
    backups.close();
  }
  assert.deepEqual(await readFile(snapshot), oldBytes);
  const dbAfter = new Database(snapshot, { readonly: true });
  try {
    assert.equal(dbAfter.pragma("user_version", { simple: true }), 4);
    assert.equal(dbAfter.prepare("SELECT premium_ends_on FROM account_local WHERE account_id = '42'").pluck().get(), "bad-date");
  } finally {
    dbAfter.close();
  }
  const reopened = openBackups(directory);
  try {
    assert.equal(reopened.profile("41").premiumEndsOn, "2027-01-31");
    assert.equal(reopened.profile("42").premiumEndsOn, null);
    assert.deepEqual(reopened.list().map(({ id }) => id), ["46", "45", "44", "43", "42", "41"]);
    assert.deepEqual(reopened.loginHistory("41", 1_000_000).events, [
      { type: "login_code", receivedAt: 950_000 }, { type: "new_login", receivedAt: 900_000 },
    ]);
  } finally {
    reopened.close();
  }
});

test("rolls back a broken schema 5 cleanup and succeeds on retry without losing valid Premium dates", async (t) => {
  const directory = await temporaryDirectory(t);
  const path = join(directory, "accounts.sqlite");
  openBackups(directory).close();
  let db = new Database(path);
  try {
    db.exec(`
      PRAGMA user_version = 4;
      INSERT INTO accounts (id, profile, updated) VALUES ('81', '{"id":"81","name":"Valid"}', 123);
      INSERT INTO accounts (id, profile, updated) VALUES ('82', '{"id":"82","name":"Damaged"}', 123);
      INSERT INTO account_local (account_id, added_at, favorite, notes, premium_ends_on, premium_source)
        VALUES ('81', 100, 1, 'valid memo', '2027-01-31', 'manual');
      INSERT INTO account_local (account_id, added_at, favorite, notes, premium_ends_on, premium_source)
        VALUES ('82', 200, 0, 'damaged memo', '2026-02-31', 'manual');
      INSERT INTO account_sessions (account_id, session, version) VALUES ('81', 's81', 'v81');
      INSERT INTO account_sessions (account_id, session, version) VALUES ('82', 's82', 'v82');
      INSERT INTO account_state (account_id, health) VALUES ('81', NULL);
      INSERT INTO account_state (account_id, health) VALUES ('82', NULL);
      CREATE TRIGGER interrupt_cleanup BEFORE UPDATE OF premium_ends_on ON account_local
        WHEN old.account_id = '82' BEGIN SELECT RAISE(ABORT, 'fixture cleanup interrupted'); END;
    `);
  } finally {
    db.close();
  }
  assert.throws(() => openBackups(directory), /fixture cleanup interrupted/);
  db = new Database(path);
  try {
    assert.equal(db.pragma("user_version", { simple: true }), 4);
    assert.equal(db.prepare("SELECT premium_ends_on FROM account_local WHERE account_id = '82'").pluck().get(), "2026-02-31");
    assert.equal(db.prepare("SELECT premium_ends_on FROM account_local WHERE account_id = '81'").pluck().get(), "2027-01-31");
    db.exec("DROP TRIGGER interrupt_cleanup");
  } finally {
    db.close();
  }
  const backups = openBackups(directory);
  try {
    assert.equal(backups.profile("81").premiumEndsOn, "2027-01-31");
    assert.equal(backups.profile("81").premiumEndsOnSource, "manual");
    assert.equal(backups.profile("81").notes, "valid memo");
    assert.equal(backups.profile("82").premiumEndsOn, null);
    assert.equal(backups.profile("82").premiumEndsOnSource, null);
    assert.equal(backups.profile("82").notes, "damaged memo");
    assert.deepEqual(backups.list().map(({ id }) => id), ["82", "81"]);
  } finally {
    backups.close();
  }
  db = new Database(path, { readonly: true });
  try {
    assert.equal(db.pragma("user_version", { simple: true }), schemaVersion);
    assert.deepEqual(db.pragma("foreign_key_check"), []);
  } finally {
    db.close();
  }
});

test("rejects version 0 schemas with unknown tables and cascades account deletion when foreign keys are enabled", async (t) => {
  const directory = await temporaryDirectory(t);
  const path = join(directory, "accounts.sqlite");
  const unknown = new Database(path);
  try {
    unknown.exec(`
      CREATE TABLE accounts (id TEXT PRIMARY KEY, profile TEXT NOT NULL, session TEXT NOT NULL, updated INTEGER NOT NULL);
      CREATE TABLE unexpected (marker TEXT);
    `);
  } finally {
    unknown.close();
  }
  const original = await readFile(path);
  assert.throws(() => openBackups(directory), /Неизвестная схема/);
  assert.deepEqual(await readFile(path), original);

  const clean = await temporaryDirectory(t);
  let backups = openBackups(clean);
  backups.save({ id: "91", name: "Synthetic" }, "fixture-session");
  backups.setLoginHistory("91", true);
  backups.loginHistory("91", 1_000_000, [/** @type {any} */ ({ type: "new_login", receivedAt: 990_000 })]);
  backups.close();
  let db = new Database(join(clean, "accounts.sqlite"));
  try {
    db.prepare("INSERT INTO tags (name) VALUES ('tag')").run();
    db.prepare("INSERT INTO account_tags (account_id, tag) VALUES ('91', 'tag')").run();
  } finally {
    db.close();
  }
  backups = openBackups(clean);
  try {
    backups.remove("91");
  } finally {
    backups.close();
  }
  db = new Database(join(clean, "accounts.sqlite"), { readonly: true });
  try {
    for (const table of [
      "accounts", "account_local", "account_sessions", "account_state", "account_tags",
      "account_login_history", "account_login_history_settings",
    ]) {
      assert.equal(db.prepare(`SELECT count(*) FROM ${table}`).pluck().get(), 0, table);
    }
    assert.equal(db.prepare("SELECT count(*) FROM tags").pluck().get(), 1);
  } finally {
    db.close();
  }
});
