export async function post(path, body) {
  const isForm = body instanceof FormData;
  const response = await fetch("/api/" + path, {
    method: "POST",
    headers: isForm ? {} : { "Content-Type": "application/json" },
    body: isForm ? body : JSON.stringify(body),
  });
  if (response.status === 204) return;
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error || "Не удалось связаться с Plane.");
    Object.assign(error, { status: response.status, code: result.code, retryAt: result.retryAt, scope: result.scope });
    throw error;
  }
  return result;
}

async function accountRequest(path = "", options) {
  const response = await fetch("/api/accounts" + path, options);
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw Object.assign(new Error(body.error || "Не удалось связаться с локальным хранилищем Plane."),
      { status: response.status, code: body.code, retryAt: body.retryAt, scope: body.scope });
  }
  return response;
}

export async function listProfiles(signal) {
  return (await accountRequest("", { signal })).json();
}

export async function refreshStatus(id, signal) {
  return (await accountRequest(`/refresh/${id}`, { signal })).json();
}

export function startRefresh(options) {
  return post("accounts/refresh", options);
}

export async function cancelRefresh(id) {
  return (await accountRequest(`/refresh/${id}`, { method: "DELETE" })).json();
}

export function startPremiumCheck(options) {
  return post("accounts/premium/check", options);
}

export async function premiumCheckStatus(id, signal) {
  return (await accountRequest(`/premium/check/${id}`, { signal })).json();
}

export async function cancelPremiumCheck(id) {
  return (await accountRequest(`/premium/check/${id}`, { method: "DELETE" })).json();
}

export async function deleteInactiveAccount(id, version) {
  return (await accountRequest(`/${id}/inactive`, {
    method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version }),
  })).json();
}

export async function deleteInactiveAccounts(accounts) {
  return (await accountRequest("/inactive", {
    method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accounts }),
  })).json();
}

export async function deleteProfiles(accounts) {
  return (await accountRequest("", {
    method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accounts }),
  })).json();
}

export async function deleteProfile(id, version) {
  await accountRequest("/" + id, {
    method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version }),
  });
}

export async function updateAccountLocal(id, changes) {
  return (await accountRequest(`/${id}/local`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(changes),
  })).json();
}

export async function setFavorite(id, favorite) {
  return (await post(`accounts/${id}/favorite`, { favorite })).profile;
}

export async function setTags(id, tags) {
  return (await post(`accounts/${id}/tags`, { tags })).profile;
}

export async function listSavedFilters() {
  const response = await fetch("/api/preferences/filters");
  if (!response.ok) throw new Error("Не удалось загрузить сохранённые фильтры.");
  const body = await response.json();
  return Array.isArray(body?.filters) ? body.filters : [];
}

export async function saveSavedFilters(filters) {
  const response = await fetch("/api/preferences/filters", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filters }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || "Не удалось сохранить фильтры.");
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
    throw Object.assign(new Error(result.error || "Не удалось сохранить локальные данные Plane."),
      { status: response.status, code: result.code, retryAt: result.retryAt, scope: result.scope });
  }
  return response;
}

export async function listFolders(signal) {
  return (await localRequest("folders", { signal })).json();
}

export async function createFolder(name) {
  return (await localRequest("folders", { method: "POST", body: { name } })).json();
}

export async function renameFolder(id, name) {
  return (await localRequest("folders/" + encodeURIComponent(id), { method: "PATCH", body: { name } })).json();
}

export async function deleteFolder(id) {
  await localRequest("folders/" + encodeURIComponent(id), { method: "DELETE" });
}

export async function saveNotes(id, notes) {
  return (await localRequest(`accounts/${encodeURIComponent(id)}/notes`, { method: "POST", body: { notes } })).json();
}

export async function moveAccount(id, folderId) {
  return (await localRequest(`accounts/${encodeURIComponent(id)}/folder`, {
    method: "POST", body: { folderId },
  })).json();
}

export async function exportAccountSession(id, format) {
  if (!window.planeDesktop?.exportSession) {
    throw new Error("Экспорт сессий доступен в приложении Plane для Windows.");
  }
  const result = await window.planeDesktop.exportSession(id, format);
  if (result?.error) throw new Error(result.error);
  return result;
}
