async function parseResponse(response, fallback) {
  if (response.status === 204) return;
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error || fallback);
    Object.assign(error, {
      status: response.status, code: result.code, retryAt: result.retryAt, scope: result.scope,
    });
    throw error;
  }
  return result;
}

export async function post(path, body) {
  const isForm = body instanceof FormData;
  const response = await fetch("/api/" + path, {
    method: "POST",
    headers: isForm ? {} : { "Content-Type": "application/json" },
    body: isForm ? body : JSON.stringify(body),
  });
  return parseResponse(response, "Не удалось связаться с Plane.");
}

export async function get(path) {
  return parseResponse(await fetch("/api/" + path), "Не удалось связаться с Plane.");
}

export async function del(path) {
  return parseResponse(await fetch("/api/" + path, { method: "DELETE" }), "Не удалось связаться с Plane.");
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
