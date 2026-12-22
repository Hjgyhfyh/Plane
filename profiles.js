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

export async function deleteInactive(id) {
  const path = id ? `/${id}/inactive` : "/inactive";
  return (await accountRequest(path, { method: "DELETE" })).json();
}

export async function deleteProfile(id) {
  await accountRequest("/" + id, { method: "DELETE" });
}

export async function exportAccountSession(id, format) {
  if (!window.planeDesktop?.exportSession) {
    throw new Error("Экспорт сессий доступен в приложении Plane для Windows.");
  }
  const result = await window.planeDesktop.exportSession(id, format);
  if (result?.error) throw new Error(result.error);
  return result;
}
