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
    error.status = response.status;
    throw error;
  }
  return result;
}

async function accountRequest(path = "", options) {
  const response = await fetch("/api/accounts" + path, options);
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || "Не удалось связаться с локальным хранилищем Plane.");
  }
  return response;
}

export async function listProfiles() {
  return (await accountRequest()).json();
}

export async function listSessionHealth(signal) {
  return (await accountRequest("/health", { signal })).json();
}

export async function deleteInactive(id) {
  const path = id ? `/${id}/inactive` : "/inactive";
  return (await accountRequest(path, { method: "DELETE" })).json();
}

export async function accountPremium(id, signal) {
  return (await accountRequest(`/${id}/premium`, { signal })).json();
}

export async function deleteProfile(id) {
  await accountRequest("/" + id, { method: "DELETE" });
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
