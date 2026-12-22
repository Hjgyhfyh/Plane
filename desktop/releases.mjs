import { readFile, rename, stat, writeFile } from "node:fs/promises";
import semver from "semver";

const historyLimit = 20;
const replyLimit = 2 * 1024 * 1024;
const notesLimit = 12_000;
export const releasesPage = "https://github.com/Hjgyhfyh/Plane/releases";
const releasesApi = `https://api.github.com/repos/Hjgyhfyh/Plane/releases?per_page=${historyLimit}`;

function timestamp(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 8.64e15;
}

function normalizeHistory(records) {
  const releases = [];
  const seen = new Set();
  for (const record of records.slice(0, historyLimit)) {
    const tag = record?.version;
    const version = typeof tag === "string" && tag.length <= 128 && semver.valid(tag);
    if (!version || semver.prerelease(version) || seen.has(version) || !timestamp(record.publishedAt)) continue;
    seen.add(version);
    releases.push({
      version,
      publishedAt: record.publishedAt,
      notes: typeof record.notes === "string" ? record.notes.slice(0, notesLimit) : "",
    });
  }
  return releases.sort((a, b) => semver.rcompare(a.version, b.version));
}

async function readReleaseList(response) {
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > replyLimit) throw new Error("Release list exceeds size limit");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const records = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!Array.isArray(records) || records.some((item) => typeof item?.tag_name !== "string" ||
    typeof item.draft !== "boolean" || typeof item.prerelease !== "boolean")) {
    throw new Error("Invalid release list");
  }
  return normalizeHistory(records.filter((item) => !item.draft && !item.prerelease).map((item) => ({
    version: item.tag_name,
    publishedAt: typeof item.published_at === "string" ? Date.parse(item.published_at) : NaN,
    notes: item.body,
  })));
}

export function createReleaseChecker({ currentVersion, cacheFile, fetcher = fetch, now = Date.now }) {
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
    const signal = AbortSignal.timeout(8_000);
    let response;
    try {
      response = await fetcher(releasesApi, {
        headers: { Accept: "application/vnd.github+json", "User-Agent": "Plane" },
        credentials: "omit", redirect: "error", cache: "no-store", signal,
      });
    } catch {
      return { ...prior, error: signal.aborted ? "timeout" : "unavailable" };
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      const limited = response.status === 429 || (response.status === 403 &&
        (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after")));
      return { ...prior, error: limited ? "limited" : "unavailable" };
    }
    try {
      releases = await readReleaseList(response);
    } catch {
      return { ...prior, error: signal.aborted ? "timeout" : "invalid" };
    }
    lastCheckedAt = now();
    try {
      const pending = cacheFile + ".tmp";
      await writeFile(pending, JSON.stringify({ lastCheckedAt, releases }), { mode: 0o600 });
      await rename(pending, cacheFile);
    } catch {
      // A failure writing the cache does not invalidate this check.
    }
    return status();
  }

  return {
    status,
    check: () => checking ??= check().finally(() => { checking = undefined; }),
  };
}
