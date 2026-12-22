import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import Database from "better-sqlite3";
import { convertToTdata } from "@mtcute/convert";
import { readStringSession } from "@mtcute/core/utils.js";
import { ZipArchive } from "archiver";

export function openBackups() {
  const directory = join(process.env.LOCALAPPDATA || join(homedir(), ".local", "share"), "Plane");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new Database(join(directory, "accounts.sqlite"));
  db.pragma("secure_delete = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, profile TEXT NOT NULL, session TEXT NOT NULL, updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS telegram_credentials (
      id INTEGER PRIMARY KEY CHECK (id = 1), apiId INTEGER NOT NULL, apiHash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS session_connections (
      key TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL
    );
  `);
  const upsert = db.prepare(`INSERT INTO accounts VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET profile = excluded.profile,
    session = excluded.session, updated = excluded.updated`);
  const getProfile = db.prepare("SELECT profile FROM accounts WHERE id = ?");
  const connection = db.prepare(`INSERT INTO session_connections VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET owner = excluded.owner, expires = excluded.expires
    WHERE session_connections.expires < ?`);
  return {
    credentials() {
      return db.prepare("SELECT apiId, apiHash FROM telegram_credentials WHERE id = 1").get();
    },
    saveCredentials(apiId, apiHash) {
      db.prepare(`INSERT INTO telegram_credentials VALUES (1, ?, ?)
        ON CONFLICT(id) DO UPDATE SET apiId = excluded.apiId, apiHash = excluded.apiHash`).run(apiId, apiHash);
    },
    save(profile, session) {
      const previous = getProfile.get(profile.id);
      const premiumEndsOn = previous ? JSON.parse(previous.profile).premiumEndsOn : profile.premiumEndsOn;
      const saved = { ...profile, ...(premiumEndsOn && { premiumEndsOn }) };
      upsert.run(profile.id, JSON.stringify(saved), session, Date.now());
      return saved;
    },
    setPremiumEnd(id, date) {
      return db.prepare("UPDATE accounts SET profile = json_set(profile, '$.premiumEndsOn', ?) WHERE id = ?")
        .run(date, id).changes > 0;
    },
    setPremiumActive(id, active) {
      db.prepare("UPDATE accounts SET profile = json_set(profile, '$.premium', json(?)) WHERE id = ?")
        .run(JSON.stringify(active), id);
    },
    health() {
      return db.prepare("SELECT id, json_extract(profile, '$.sessionHealth') AS health FROM accounts")
        .all().map(({ id, health }) => ({ id, health: health ? JSON.parse(health) : null }));
    },
    setHealth(id, session, health) {
      db.prepare(`UPDATE accounts SET profile = json_set(profile, '$.sessionHealth', json(?))
        WHERE id = ? AND session = ?`).run(JSON.stringify(health), id, session);
    },
    acquireConnection(key, owner, now) {
      return connection.run(key, owner, now + 120_000, now).changes > 0;
    },
    releaseConnection(key, owner) {
      db.prepare("DELETE FROM session_connections WHERE key = ? AND owner = ?").run(key, owner);
    },
    removeInactive(id) {
      const state = "json_extract(profile, '$.sessionHealth.state') = 'inactive'";
      const removed = id
        ? db.prepare(`DELETE FROM accounts WHERE id = ? AND ${state} RETURNING id`).all(id)
        : db.prepare(`DELETE FROM accounts WHERE ${state} RETURNING id`).all();
      return removed.map((row) => row.id);
    },
    list() {
      return db.prepare("SELECT profile FROM accounts ORDER BY updated DESC, rowid DESC")
        .all().map(({ profile }) => JSON.parse(profile));
    },
    session(id) {
      return db.prepare("SELECT session FROM accounts WHERE id = ?").get(id)?.session;
    },
    remove(id) {
      db.prepare("DELETE FROM accounts WHERE id = ?").run(id);
    },
  };
}

export function telethonBackup(session) {
  const { primaryDcs: { main }, authKey } = readStringSession(session);
  const db = new Database(":memory:");
  try {
    db.exec(`
      CREATE TABLE version (version INTEGER PRIMARY KEY);
      INSERT INTO version VALUES (7);
      CREATE TABLE sessions (dc_id INTEGER PRIMARY KEY, server_address TEXT, port INTEGER, auth_key BLOB, takeout_id INTEGER);
      CREATE TABLE entities (id INTEGER PRIMARY KEY, hash INTEGER NOT NULL, username TEXT, phone INTEGER, name TEXT, date INTEGER);
      CREATE TABLE sent_files (md5_digest BLOB, file_size INTEGER, type INTEGER, id INTEGER, hash INTEGER, PRIMARY KEY(md5_digest, file_size, type));
      CREATE TABLE update_state (id INTEGER PRIMARY KEY, pts INTEGER, qts INTEGER, date INTEGER, seq INTEGER);
    `);
    db.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?, NULL)")
      .run(main.id, main.ipAddress, main.port, authKey);
    return db.serialize();
  } finally {
    db.close();
  }
}

export async function desktopBackup(session) {
  const files = new Map();
  await convertToTdata(session, {
    path: "/tdata",
    fs: {
      async mkdir() {},
      async writeFile(path, bytes) {
        files.set(path.slice(1), Buffer.from(bytes));
      },
    },
  });
  const zip = new ZipArchive();
  const output = new PassThrough();
  zip.on("error", (error) => output.destroy(error));
  zip.pipe(output);
  const bytes = (async () => {
    const chunks = [];
    for await (const chunk of output) chunks.push(chunk);
    return Buffer.concat(chunks);
  })();
  for (const [name, file] of files) zip.append(file, { name });
  const [backup] = await Promise.all([bytes, zip.finalize()]);
  return backup;
}
