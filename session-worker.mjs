import { DatabaseSync } from "node:sqlite";

function send(message) {
  if (!process.connected) return;
  process.send(message, () => process.exit(0));
}

process.once("message", (/** @type {any} */ payload) => {
  let db;
  try {
    if (typeof payload?.bufferBase64 !== "string" || payload.bufferBase64.length > 24 * 1024 * 1024) {
      send({ ok: false, phase: "format" });
      return;
    }
    const raw = Buffer.from(payload.bufferBase64, "base64");
    if (raw.length < 100 || raw.subarray(0, 16).toString("binary") !== "SQLite format 3\0") {
      send({ ok: false, phase: "format" });
      return;
    }
    db = new DatabaseSync(":memory:");
    if (typeof db.enableDefensive === "function") db.enableDefensive(true);
    db.deserialize(raw);
    db.exec("PRAGMA trusted_schema = OFF");
    const table = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'sessions' AND type = 'table'").get();
    if (!table || typeof table.sql !== "string" || !/^CREATE TABLE\b/i.test(table.sql)) {
      send({ ok: false, phase: "format" });
      return;
    }
    const columns = db.prepare("PRAGMA table_info(sessions)").all().map((column) => column.name);
    const testMode = columns.includes("test_mode") ? "test_mode" : "0";
    const row = db.prepare(
      "SELECT dc_id, auth_key, " + testMode + " AS test_mode FROM sessions WHERE length(auth_key) = 256 LIMIT 1",
    ).get();
    if (!row || !Number.isInteger(row.dc_id) || !(row.auth_key instanceof Uint8Array) || row.auth_key.byteLength !== 256) {
      send({ ok: false, phase: "no_active" });
      return;
    }
    send({
      ok: true,
      dcId: row.dc_id,
      testMode: Boolean(row.test_mode),
      authKeyBase64: Buffer.from(row.auth_key).toString("base64"),
    });
  } catch {
    send({ ok: false, phase: "format" });
  } finally {
    try { db?.close(); } catch { /* ignore worker cleanup */ }
  }
});
