import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import Database from "better-sqlite3";
import { convertToTdata, DC_MAPPING_PROD } from "@mtcute/convert";
import { ZipArchive } from "archiver";

export async function temporaryDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), "plane-test-"));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return directory;
}

export const fixtureCredentials = { apiId: "12345", apiHash: "0".repeat(32) };

export function fixtureSession(number = 1) {
  return {
    version: 3,
    primaryDcs: DC_MAPPING_PROD[2],
    authKey: Buffer.alloc(256, number),
    self: { userId: 100 + number, isBot: false, isPremium: false, usernames: [] },
  };
}

export function sessionFile({ pyrogram = false, testMode = false, valid = true, number = 1 } = {}) {
  const db = new Database(":memory:");
  try {
    db.exec(pyrogram
      ? "CREATE TABLE sessions (dc_id INTEGER, api_id INTEGER, test_mode INTEGER, auth_key BLOB, date INTEGER, user_id INTEGER, is_bot INTEGER)"
      : "CREATE TABLE sessions (dc_id INTEGER, server_address TEXT, port INTEGER, auth_key BLOB, takeout_id INTEGER)");
    const key = Buffer.alloc(valid ? 256 : 16, number);
    if (pyrogram) {
      db.prepare(`INSERT INTO sessions (dc_id, api_id, test_mode, auth_key, date, user_id, is_bot)
        VALUES (2, 12345, ?, ?, 0, 101, 0)`).run(Number(testMode), key);
    } else {
      db.prepare(`INSERT INTO sessions (dc_id, server_address, port, auth_key)
        VALUES (2, '192.0.2.1', 443, ?)`).run(key);
    }
    return { originalname: "synthetic.session", buffer: db.serialize() };
  } finally {
    db.close();
  }
}

export async function tdataFiles(passcode, sessions = [fixtureSession(1), fixtureSession(2)]) {
  const files = [];
  await convertToTdata(sessions, {
    path: "/tdata",
    passcode,
    fs: /** @type {any} */ ({
      async mkdir() {},
      async writeFile(path, bytes) {
        files.push({ originalname: path.split("/").at(-1), buffer: Buffer.from(bytes) });
      },
    }),
  });
  return files;
}

export async function zipFiles(entries) {
  const zip = new ZipArchive();
  const stream = new PassThrough();
  zip.on("error", (error) => stream.destroy(error));
  zip.pipe(stream);
  const output = (async () => {
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks);
  })();
  for (const [name, buffer] of entries) zip.append(buffer, { name });
  const [buffer] = await Promise.all([output, zip.finalize()]);
  return buffer;
}
