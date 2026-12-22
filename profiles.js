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

/** @param {{ ids: string[] }} options @returns {Promise<RefreshJobView>} */
export function startPremiumCheck(options) {
  return post("accounts/premium/check", options);
}

/** @param {string} id @param {AbortSignal} [signal] @returns {Promise<RefreshJobView>} */
export async function premiumCheckStatus(id, signal) {
  return (await accountRequest(`/premium/check/${id}`, { signal })).json();
}

/** @param {string} id @returns {Promise<RefreshJobView>} */
export async function cancelPremiumCheck(id) {
  return (await accountRequest(`/premium/check/${id}`, { method: "DELETE" })).json();
}

/** @param {string} id @param {string} version @returns {Promise<{ removed: string[], skipped: any[] }>} */
export async function deleteInactiveAccount(id, version) {
  return (await accountRequest(`/${id}/inactive`, {
    method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version }),
  })).json();
}

/** @param {Array<{ id: string, version: string }>} accounts @returns {Promise<{ removed: string[], skipped: any[] }>} */
export async function deleteInactiveAccounts(accounts) {
  return (await accountRequest("/inactive", {
    method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accounts }),
  })).json();
}

/** @param {Array<{ id: string, version: string }>} accounts @returns {Promise<{ removed: string[], skipped: any[] }>} */
export async function deleteProfiles(accounts) {
  return (await accountRequest("", {
    method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accounts }),
  })).json();
}

/** @param {string} id @param {string} version @returns {Promise<void>} */
export async function deleteProfile(id, version) {
  await accountRequest("/" + id, {
    method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version }),
  });
}

/** @param {string} id @param {{ favorite?: boolean, tags?: string[] }} changes @returns {Promise<{ profile: AccountProfile }>} */
export async function updateAccountLocal(id, changes) {
  return (await accountRequest(`/${id}/local`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(changes),
  })).json();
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

/**
 * @param {string} path
 * @param {{method?: string, body?: unknown, signal?: AbortSignal}} [options]
 */
async function localRequest(path, { method = "GET", body, signal } = {}) {
  const response = await fetch("/api/" + path, {
    method,
    signal,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    const code = typeof result.code === "string" && result.code ? result.code : "LOCAL_SAVE_FAILED";
    throw Object.assign(new Error(result.error || code), {
      status: response.status, code, params: result.params, retryAt: result.retryAt, scope: result.scope,
    });
  }
  return response;
}

/** @param {AbortSignal} [signal] @returns {Promise<any[]>} */
export async function listFolders(signal) {
  return (await localRequest("folders", { signal })).json();
}

/** @param {string} name @returns {Promise<any>} */
export async function createFolder(name) {
  return (await localRequest("folders", { method: "POST", body: { name } })).json();
}

/** @param {string} id @param {string} name @returns {Promise<any>} */
export async function renameFolder(id, name) {
  return (await localRequest("folders/" + encodeURIComponent(id), { method: "PATCH", body: { name } })).json();
}

/** @param {string} id @returns {Promise<void>} */
export async function deleteFolder(id) {
  await localRequest("folders/" + encodeURIComponent(id), { method: "DELETE" });
}

/** @param {string} id @param {string} notes @returns {Promise<{ id: string, notes: string }>} */
export async function saveNotes(id, notes) {
  return (await localRequest(`accounts/${encodeURIComponent(id)}/notes`, { method: "POST", body: { notes } })).json();
}

/** @param {string} id @param {string | null} folderId @returns {Promise<{ id: string, folderId: string | null }>} */
export async function moveAccount(id, folderId) {
  return (await localRequest(`accounts/${encodeURIComponent(id)}/folder`, {
    method: "POST", body: { folderId },
  })).json();
}

/** @param {string} id @param {"session" | "tdata"} format @returns {Promise<any>} */
export async function exportAccountSession(id, format) {
  if (!window.planeDesktop?.exportSession) {
    throw Object.assign(new Error("BACKUP_EXPORT_DESKTOP_ONLY"), { code: "BACKUP_EXPORT_DESKTOP_ONLY" });
  }
  const result = await window.planeDesktop.exportSession(id, format);
  if (result?.error) {
    throw Object.assign(new Error(result.error), result.code ? { code: result.code } : {});
  }
  return result;
}
