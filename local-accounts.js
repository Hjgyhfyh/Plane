import { i18next } from "./i18n.js";

export function inactiveSnapshot(list) {
  return list.filter((row) => row.sessionHealth?.state === "inactive")
    .map(({ id, name, sessionVersion }) => ({ id, name: name || id, version: sessionVersion }));
}

export function selectionSnapshot(list, marked, visibleIds) {
  return list.filter((row) => marked.has(row.id))
    .map(({ id, name, sessionVersion }) => ({
      id, name: name || id, version: sessionVersion,
      hidden: !visibleIds.has(id),
    }));
}

export function sameConfirmation(confirmed, current) {
  if (!Array.isArray(confirmed) || !Array.isArray(current) || confirmed.length !== current.length) return false;
  const versions = new Map(confirmed.map(({ id, version }) => [id, version]));
  return current.every(({ id, version }) => versions.has(id) && versions.get(id) === version);
}

export function removeFromCatalogue({ rows, selected, marked }, removed) {
  const ids = new Set(removed);
  return {
    rows: rows.filter((row) => !ids.has(row.id)),
    selected: ids.has(selected) ? null : selected,
    marked: new Set([...marked].filter((id) => !ids.has(id))),
  };
}

export function mergeProfiles(rows, profiles) {
  const updated = new Map(profiles.map((profile) => [profile.id, profile]));
  return rows.map((row) => updated.has(row.id) ? { ...row, ...updated.get(row.id) } : row);
}

/**
 * @param {{id: string, name?: string}[]} targets
 * @param {(target: any) => Promise<any>} apply
 * @param {{signal?: AbortSignal, onProgress?: (done: number, total: number, last: any) => void}} [options]
 */
export async function runLocalBatch(targets, apply, { signal, onProgress } = {}) {
  const results = [];
  let cancelled = false;
  for (let index = 0; index < targets.length; index++) {
    const target = targets[index];
    if (signal?.aborted) {
      cancelled = true;
      for (const rest of targets.slice(index)) {
        results.push({ id: rest.id, name: rest.name, state: "cancelled" });
      }
      break;
    }
    try {
      const value = await apply(target);
      results.push({ id: target.id, name: target.name, state: "done", value });
    } catch (error) {
      results.push({
        id: target.id, name: target.name,
        state: error?.status === 409 ? "skipped" : "failed",
        error: error?.message || "",
      });
    }
    onProgress?.(results.length, targets.length, results.at(-1));
  }
  return {
    results, cancelled,
    done: results.filter(({ state }) => state === "done"),
    skipped: results.filter(({ state }) => state === "skipped"),
    failed: results.filter(({ state }) => state === "failed"),
  };
}

/**
 * @param {{ results: any[], done: any[], skipped: any[], failed: any[], cancelled: boolean }} summary
 * @param {any} [t]
 */
export function localBatchSummary({ results, done, skipped, failed, cancelled }, t) {
  const translate = t || ((key, options) => i18next.t(key, options));
  const parts = [translate("accounts.localBatch.done", { done: done.length, total: results.length })];
  if (skipped.length) parts.push(translate("accounts.localBatch.skipped", { count: skipped.length }));
  if (failed.length) parts.push(translate("accounts.localBatch.failed", { count: failed.length }));
  if (cancelled) parts.push(translate("accounts.localBatch.cancelled"));
  return parts.join(" ");
}
