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

export async function deleteInactive(id) {
  const path = id ? `/${id}/inactive` : "/inactive";
  return (await accountRequest(path, { method: "DELETE" })).json();
}

export async function deleteProfile(id) {
  await accountRequest("/" + id, { method: "DELETE" });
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
