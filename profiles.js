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

export async function updateAccountLocal(id, version, changes) {
  return (await accountRequest(`/${id}/local`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version, ...changes }),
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
