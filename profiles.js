/**
 * @typedef {import("./types/contracts.js").AccountProfile} AccountProfile
 * @typedef {import("./types/contracts.js").RefreshJobView} RefreshJobView
 */

/**
 * @param {any} result
 * @param {number} status
 * @param {string} [fallback]
 */
function requestError(result, status, fallback = "UNKNOWN_ERROR") {
  const raw = result?.code ?? result?.error;
  const code = typeof raw === "string" && raw ? raw : fallback;
  const error = new Error(code);
  return Object.assign(error, {
    status, code, params: result?.params, retryAt: result?.retryAt, scope: result?.scope,
  });
}

/**
 * @param {Response} response
 * @param {string} [fallback]
 * @returns {Promise<any>}
 */
async function parseResponse(response, fallback = "UNKNOWN_ERROR") {
  if (response.status === 204) return;
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw requestError(result, response.status, fallback);
  return result;
}

/**
 * @param {string} path
 * @param {unknown} body
 */
export async function post(path, body) {
  const isForm = body instanceof FormData;
  const response = await fetch("/api/" + path, {
    method: "POST",
    headers: isForm ? {} : { "Content-Type": "application/json" },
    body: isForm ? body : JSON.stringify(body),
  });
  return parseResponse(response);
}

export async function get(path) {
  return parseResponse(await fetch("/api/" + path));
}

export async function del(path) {
  return parseResponse(await fetch("/api/" + path, { method: "DELETE" }));
}

/** @param {string} [path] @param {RequestInit} [options] */
async function accountRequest(path = "", options) {
  const response = await fetch("/api/accounts" + path, options);
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw requestError(body, response.status);
  }
  return response;
}

/** @param {AbortSignal} [signal] @returns {Promise<AccountProfile[]>} */
export async function listProfiles(signal) {
  return (await accountRequest("", { signal })).json();
}

/** @param {string} id @param {AbortSignal} [signal] @returns {Promise<RefreshJobView>} */
export async function refreshStatus(id, signal) {
  return (await accountRequest(`/refresh/${id}`, { signal })).json();
}

/** @param {Record<string, unknown>} options @returns {Promise<RefreshJobView>} */
export function startRefresh(options) {
  return post("accounts/refresh", options);
}

/** @param {string} id @returns {Promise<RefreshJobView>} */
export async function cancelRefresh(id) {
  return (await accountRequest(`/refresh/${id}`, { method: "DELETE" })).json();
}

/** @param {string} [id] @returns {Promise<{ removed: string[] }>} */
export async function deleteInactive(id) {
  const path = id ? `/${id}/inactive` : "/inactive";
  return (await accountRequest(path, { method: "DELETE" })).json();
}

/** @param {string} id @returns {Promise<void>} */
export async function deleteProfile(id) {
  await accountRequest("/" + id, { method: "DELETE" });
}

/** @param {string} id @param {boolean} favorite */
export async function setFavorite(id, favorite) {
  return (await post(`accounts/${id}/favorite`, { favorite })).profile;
}

/** @param {string} id @param {string[]} tags */
export async function setTags(id, tags) {
  return (await post(`accounts/${id}/tags`, { tags })).profile;
}

/** @returns {Promise<any[]>} */
export async function listSavedFilters() {
  const response = await fetch("/api/preferences/filters");
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw requestError(body, response.status, "FILTERS_LOAD_FAILED");
  }
  const body = await response.json();
  return Array.isArray(body?.filters) ? body.filters : [];
}

/** @param {any[]} filters @returns {Promise<any[]>} */
export async function saveSavedFilters(filters) {
  const response = await fetch("/api/preferences/filters", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filters }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw requestError(body, response.status, "FILTERS_SAVE_FAILED");
  return Array.isArray(body.filters) ? body.filters : [];
}

/** @param {string} id @param {"session" | "tdata"} format @returns {Promise<void>} */
export async function downloadBackup(id, format) {
  const response = await accountRequest(`/${id}/backup/${format}`, { method: "POST" });
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = `plane-${id}.${format === "session" ? "session" : "tdata.zip"}`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
