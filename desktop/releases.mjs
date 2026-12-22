import { readFile, rename, stat, writeFile } from "node:fs/promises";
import semver from "semver";
import { isCalendarDate } from "../premium.js";

const historyLimit = 20;
const replyLimit = 2 * 1024 * 1024;
const notesLimit = 12_000;
export const releasesPage = "https://github.com/Hjgyhfyh/Plane/releases";
const releasesApi = "https://api.github.com/repos/Hjgyhfyh/Plane/releases";

function timestamp(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 8.64e15;
}

const publishedAtPattern = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;

function parsePublishedAt(value) {
  if (typeof value !== "string") return NaN;
  const match = publishedAtPattern.exec(value);
  if (!match || !isCalendarDate(match[1])) return NaN;
  return Date.parse(value);
}

function stableVersion(tag) {
  if (typeof tag !== "string" || tag.length > 128 || tag !== tag.trim()) return null;
  const version = semver.valid(tag);
  return version && !semver.prerelease(version) ? version : null;
}

function normalizeHistory(records) {
  const releases = [];
  const seen = new Set();
  for (const record of records) {
    const version = stableVersion(record?.version);
    if (!version || seen.has(version) || !timestamp(record.publishedAt)) continue;
    seen.add(version);
    releases.push({
      version,
      publishedAt: record.publishedAt,
      notes: typeof record.notes === "string" ? record.notes.slice(0, notesLimit) : "",
    });
  }
  return releases.sort((a, b) => semver.rcompare(a.version, b.version)).slice(0, historyLimit);
}

function stableHistory(items) {
  const records = [];
  for (const item of items) {
    if (item.draft || item.prerelease) continue;
    const publishedAt = parsePublishedAt(item.published_at);
    if (!timestamp(publishedAt)) return null;
    const version = stableVersion(item.tag_name);
    if (!version) continue;
    records.push({ version, publishedAt, notes: item.body });
  }
  return normalizeHistory(records);
}

class ReleaseStreamError extends Error {}

async function readReleaseBody(response) {
  if (!response.body) throw new Error("Release reply has no body");
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch {
        throw new ReleaseStreamError("Could not read the release reply");
      }
      const { done, value } = chunk;
      if (done) break;
      bytes += value.byteLength;
      if (bytes > replyLimit) throw new Error("Release list exceeds size limit");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("Invalid release JSON");
  }
}

const isRelease = (item) => typeof item?.tag_name === "string" && typeof item.draft === "boolean" &&
  typeof item.prerelease === "boolean";

async function requestReleases(fetcher, url, signal, allowMissing = false) {
  let response;
  try {
    response = await fetcher(url, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "Plane" },
      credentials: "omit", redirect: "error", cache: "no-store", signal,
    });
  } catch {
    return { error: signal.aborted ? "timeout" : "unavailable" };
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    if (allowMissing && response.status === 404) return { missing: true };
    const limited = response.status === 429 || (response.status === 403 &&
      (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after")));
    return { error: limited ? "limited" : "unavailable" };
  }
  try {
    return { data: await readReleaseBody(response) };
  } catch (error) {
    if (signal.aborted) return { error: "timeout" };
    return { error: error instanceof ReleaseStreamError ? "unavailable" : "invalid" };
  }
}

export function createReleaseChecker({ currentVersion, cacheFile, fetcher = fetch, now = Date.now, diagnostics }) {
  let lastCheckedAt = null;
  let releases = [];
  let loading;
  let checking;

  async function load() {
    try {
      if ((await stat(cacheFile)).size > replyLimit) return;
      const saved = JSON.parse(await readFile(cacheFile, "utf8"));
      if (!timestamp(saved?.lastCheckedAt) || !Array.isArray(saved.releases)) return;
      releases = normalizeHistory(saved.releases);
      lastCheckedAt = saved.lastCheckedAt;
    } catch {
      // The public cache is optional and can be rebuilt with a manual check.
    }
  }

  async function status() {
    await (loading ??= load());
    const newest = releases[0]?.version;
    const availableVersion = newest && semver.valid(currentVersion) && semver.gt(newest, currentVersion) ? newest : null;
    return { currentVersion, lastCheckedAt, availableVersion, releases };
  }

  async function check() {
    const prior = await status();
    const started = Date.now();
    const emit = (result, count = 0) => {
      try {
        diagnostics?.record?.({
          module: "updates", event: "UPDATE_CHECK", result, count,
          durationMs: Math.min(86_400_000, Math.max(0, Date.now() - started)),
        });
      } catch {
        // Diagnostics must never affect manual update checks.
      }
    };
    const failed = (error) => {
      const results = { timeout: "TIMEOUT", limited: "LIMITED", unavailable: "UNAVAILABLE", invalid: "INVALID" };
      emit(results[error] ?? "ERROR", 0);
      return { ...prior, error };
    };
    const signal = AbortSignal.timeout(8_000);
    const recent = await requestReleases(fetcher, `${releasesApi}?per_page=${historyLimit}`, signal);
    if (recent.error) return failed(recent.error);
    if (!Array.isArray(recent.data) || !recent.data.every(isRelease)) return failed("invalid");
    if (!stableHistory(recent.data)) return failed("invalid");
    const records = recent.data.slice(0, historyLimit);
    if (records.length === historyLimit) {
      // A full page can hide the latest stable release behind pre-releases.
      const latest = await requestReleases(fetcher, `${releasesApi}/latest`, signal, true);
      if (latest.error) return failed(latest.error);
      if (!latest.missing) {
        if (!isRelease(latest.data) || latest.data.draft || latest.data.prerelease) return failed("invalid");
        records.unshift(latest.data);
      }
    }
    const history = stableHistory(records);
    if (!history) return failed("invalid");
    releases = history;
    lastCheckedAt = now();
    try {
      const pending = cacheFile + ".tmp";
      await writeFile(pending, JSON.stringify({ lastCheckedAt, releases }), { mode: 0o600 });
      await rename(pending, cacheFile);
    } catch {
      // A failure writing the cache does not invalidate this check.
    }
    const state = await status();
    emit("OK", history.length);
    return state;
  }

  return {
    status,
    check: () => checking ??= check().finally(() => { checking = undefined; }),
  };
}
