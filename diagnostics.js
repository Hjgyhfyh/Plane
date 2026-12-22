import { randomUUID } from "node:crypto";
import {
  appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync,
} from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { ZipArchive } from "archiver";
import { planeDataDirectory } from "./plane-paths.js";

const versionPattern = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:[-+][0-9A-Za-z.-]{1,64})?$/;
const operationPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const maxDurationMs = 86_400_000;
const maxCount = 100_000;
const retentionDays = 7;
const retentionMs = retentionDays * 24 * 60 * 60_000;

export const diagnosticFields = Object.freeze([
  "timestamp", "version", "module", "event", "result", "operationId", "durationMs", "count",
]);
export const diagnosticModules = Object.freeze([
  "desktop", "service", "settings", "telegram", "proxy", "updates", "accounts",
  "import", "backup", "queue", "notifications", "diagnostics",
]);
export const diagnosticEvents = Object.freeze([
  "APP_START", "APP_STOP", "VAULT_UNLOCK", "VAULT_LOCK", "SERVICE_START", "SERVICE_STOP",
  "CONFIG_SAVE", "LANGUAGE_CHANGE", "UPDATE_CHECK", "PROFILE_REFRESH", "REFRESH_BATCH",
  "ACCOUNT_IMPORT", "ACCOUNT_REMOVE", "BACKUP_EXPORT", "LOGIN_EVENTS_CHECK",
  "PROXY_CHECK", "PROXY_SAVE", "PROXY_REMOVE", "PAUSE_CLEAR",
  "DIAGNOSTICS_VIEW", "DIAGNOSTICS_ARCHIVE", "NOTIFICATION_SHOWN",
]);
export const diagnosticResults = Object.freeze([
  "OK", "ERROR", "PARTIAL", "CANCELLED", "SKIPPED", "TIMEOUT", "DENIED",
  "UNAVAILABLE", "LIMITED", "INVALID", "SAVED", "NOT_FOUND",
]);
export const diagnosticsLimits = Object.freeze({
  maxFiles: 3,
  maxBytes: 1024 * 1024,
  retentionDays,
  maxReadEntries: 200,
});

const moduleSet = new Set(diagnosticModules);
const eventSet = new Set(diagnosticEvents);
const resultSet = new Set(diagnosticResults);
const storedFieldSet = new Set(diagnosticFields);
const inputFieldSet = new Set(["module", "event", "result", "operationId", "durationMs", "count"]);

function cleanVersion(value) {
  return typeof value === "string" && versionPattern.test(value) ? value : null;
}

function defaultVersion() {
  try {
    const value = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;
    return cleanVersion(value) ?? "unknown";
  } catch {
    return "unknown";
  }
}

function validTimestamp(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 8.64e15;
}

function validNumber(value, maximum) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= maximum;
}

function plainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function cleanOperationId(value, generate) {
  if (value === undefined) return generate();
  return typeof value === "string" && operationPattern.test(value) ? value.toLowerCase() : null;
}

function sanitizeStored(input) {
  if (!plainObject(input)) return null;
  if (Object.keys(input).some((key) => !storedFieldSet.has(key))) return null;
  if (!validTimestamp(input.timestamp)) return null;
  const version = input.version === "unknown" ? "unknown" : cleanVersion(input.version);
  if (!version || !moduleSet.has(input.module) || !eventSet.has(input.event) || !resultSet.has(input.result)) {
    return null;
  }
  const operationId = cleanOperationId(input.operationId, () => null);
  if (!operationId) return null;
  if (input.durationMs !== undefined && !validNumber(input.durationMs, maxDurationMs)) return null;
  if (input.count !== undefined && !validNumber(input.count, maxCount)) return null;
  return {
    timestamp: input.timestamp,
    version,
    module: input.module,
    event: input.event,
    result: input.result,
    operationId,
    ...(input.durationMs !== undefined && { durationMs: input.durationMs }),
    ...(input.count !== undefined && { count: input.count }),
  };
}

function buildEntry(input, { version, now, generate }) {
  if (!plainObject(input)) return null;
  if (Object.keys(input).some((key) => !inputFieldSet.has(key))) return null;
  if (!moduleSet.has(input.module) || !eventSet.has(input.event) || !resultSet.has(input.result)) return null;
  const timestamp = now();
  if (!validTimestamp(timestamp)) return null;
  const operationId = cleanOperationId(input.operationId, generate);
  if (!operationId) return null;
  if (input.durationMs !== undefined && !validNumber(input.durationMs, maxDurationMs)) return null;
  if (input.count !== undefined && !validNumber(input.count, maxCount)) return null;
  return {
    timestamp,
    version,
    module: input.module,
    event: input.event,
    result: input.result,
    operationId,
    ...(input.durationMs !== undefined && { durationMs: input.durationMs }),
    ...(input.count !== undefined && { count: input.count }),
  };
}

/**
 * Replaces credential-like substrings in arbitrary text. The journal itself never stores free-form
 * text; this helper is a second line of defence for notices and future string fields.
 */
export function scrubSensitiveText(value) {
  if (typeof value !== "string") return "";
  return value
    .replace(/data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi, "[redacted]")
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, "[redacted]")
    .replace(/\b[A-Za-z]:\\Users\\[^\s"'<>]+/gi, "[redacted]")
    .replace(/\bBearer\s+[^\s"']+/gi, "[redacted]")
    .replace(/(?<!\w)\+?\d[\d\s().-]{6,}\d(?!\w)/g, "[redacted]")
    .replace(/\b[a-f0-9]{32,}\b/gi, "[redacted]");
}

/** Neutral notification text that never echoes raw input or free-form strings. */
export function diagnosticNotification(entry) {
  const safe = sanitizeStored(entry);
  if (!safe) return { title: "Plane", body: "Событие диагностики записано" };
  return { title: "Plane", body: `Событие диагностики: ${safe.module} · ${safe.event} · ${safe.result}` };
}

async function zipArchive(entries) {
  const zip = new ZipArchive();
  const output = new PassThrough();
  zip.on("error", (error) => output.destroy(error));
  zip.pipe(output);
  const bytes = (async () => {
    const chunks = [];
    for await (const chunk of output) chunks.push(chunk);
    return Buffer.concat(chunks);
  })();
  for (const [name, content] of entries) zip.append(content, { name });
  const [buffer] = await Promise.all([bytes, zip.finalize()]);
  return buffer;
}

/**
 * @param {{
 *   directory?: string, version?: string, now?: () => number,
 *   maxFiles?: number, maxBytes?: number,
 * }} [options]
 */
export function createDiagnostics({
  directory = planeDataDirectory(false), version, now = Date.now, maxFiles = diagnosticsLimits.maxFiles,
  maxBytes = diagnosticsLimits.maxBytes,
} = {}) {
  const logDirectory = join(directory, "diagnostics");
  const fileLimit = Number.isInteger(maxFiles) ? Math.min(diagnosticsLimits.maxFiles, Math.max(1, maxFiles))
    : diagnosticsLimits.maxFiles;
  const byteLimit = Number.isInteger(maxBytes) ? Math.min(diagnosticsLimits.maxBytes, Math.max(64, maxBytes))
    : diagnosticsLimits.maxBytes;
  const fixedVersion = cleanVersion(version) ?? defaultVersion();

  function pathFor(index) {
    return join(logDirectory, index === 0 ? "plane.jsonl" : `plane.${index}.jsonl`);
  }

  function prune() {
    const time = now();
    if (!validTimestamp(time)) return;
    for (let index = 0; index < fileLimit; index++) {
      const file = pathFor(index);
      try {
        if (existsSync(file) && time - statSync(file).mtimeMs > retentionMs) rmSync(file, { force: true });
      } catch {
        // A file that cannot be inspected is skipped without affecting the application.
      }
    }
  }

  function rotate() {
    const oldest = pathFor(fileLimit - 1);
    rmSync(oldest, { force: true });
    for (let index = fileLimit - 2; index >= 1; index--) {
      const source = pathFor(index);
      if (existsSync(source)) renameSync(source, pathFor(index + 1));
    }
    if (fileLimit > 1 && existsSync(pathFor(0))) renameSync(pathFor(0), pathFor(1));
  }

  function collect() {
    prune();
    if (!existsSync(logDirectory)) return [];
    const time = now();
    const entries = [];
    for (let index = fileLimit - 1; index >= 0; index--) {
      const file = pathFor(index);
      if (!existsSync(file)) continue;
      let text;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      for (const line of text.split(/\r?\n/)) {
        if (!line) continue;
        let parsed;
        try {
          parsed = JSON.parse(line);
        } catch {
          continue;
        }
        const entry = sanitizeStored(parsed);
        if (!entry) continue;
        if (validTimestamp(time) && time - entry.timestamp > retentionMs) continue;
        entries.push(entry);
      }
    }
    return entries;
  }

  function record(input) {
    try {
      const entry = buildEntry(input, { version: fixedVersion, now, generate: randomUUID });
      if (!entry) return null;
      const line = JSON.stringify(entry) + "\n";
      const bytes = Buffer.byteLength(line);
      if (bytes > byteLimit) return null;
      mkdirSync(logDirectory, { recursive: true, mode: 0o700 });
      prune();
      const current = pathFor(0);
      if (existsSync(current) && statSync(current).size + bytes > byteLimit) rotate();
      appendFileSync(current, line, { mode: 0o600 });
      try {
        chmodSync(current, 0o600);
      } catch {
        // Permissions are advisory on some filesystems; the data itself is already sanitized.
      }
      const time = now();
      if (validTimestamp(time)) {
        try {
          utimesSync(current, time / 1000, time / 1000);
        } catch {
          // File timestamps are only used for retention; the entry timestamp is authoritative.
        }
      }
      return entry;
    } catch {
      return null;
    }
  }

  function read({ limit = diagnosticsLimits.maxReadEntries } = {}) {
    const entries = collect();
    const bounded = Number.isInteger(limit) ? Math.min(1000, Math.max(0, limit)) : diagnosticsLimits.maxReadEntries;
    return {
      entries: bounded ? entries.slice(-bounded) : [],
      total: entries.length,
      limits: { maxFiles: fileLimit, maxBytes: byteLimit, retentionDays },
    };
  }

  async function archive() {
    const entries = collect();
    const operationId = randomUUID();
    const manifest = {
      product: "Plane",
      format: 1,
      version: fixedVersion,
      generatedAt: now(),
      operationId,
      entries: entries.length,
      fields: [...diagnosticFields],
      limits: { maxFiles: fileLimit, maxBytes: byteLimit, retentionDays },
      localOnly: true,
      automaticUpload: false,
    };
    const jsonl = entries.map((entry) => JSON.stringify(entry)).join("\n") + (entries.length ? "\n" : "");
    const buffer = await zipArchive([
      ["manifest.json", JSON.stringify(manifest, null, 2)],
      ["diagnostics.jsonl", jsonl],
    ]);
    return { buffer, manifest, entryCount: entries.length, operationId };
  }

  return { record, read, archive, limits: Object.freeze({ maxFiles: fileLimit, maxBytes: byteLimit, retentionDays }) };
}
