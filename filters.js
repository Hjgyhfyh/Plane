import { compareStars, starsTotal } from "./catalog-values.js";

export const CHECK_FRESH_MS = 24 * 60 * 60 * 1000;
export const TAG_LIMIT = 20;
export const TAG_MAX_LENGTH = 32;
export const SAVED_FILTER_LIMIT = 20;
export const FILTER_NAME_MAX_LENGTH = 40;
export const FILTER_QUERY_MAX_LENGTH = 200;

const triValues = ["any", "yes", "no", "unknown"];
const sessionValues = ["any", "active", "inactive", "unknown"];
const freshnessValues = ["any", "fresh", "stale", "unknown"];

export const defaultFilters = Object.freeze({
  favorite: "any",
  tag: "",
  twoFactor: "any",
  stars: "any",
  session: "any",
  freshness: "any",
  attention: "any",
});

/**
 * @param {unknown} source
 * @param {string[]} allowed
 * @param {string} fallback
 */
function pick(source, allowed, fallback) {
  return typeof source === "string" && allowed.includes(source) ? source : fallback;
}

/** @param {unknown} value */
export function normalizeFilters(value) {
  const source = /** @type {Record<string, unknown>} */ (
    value && typeof value === "object" && !Array.isArray(value) ? value : {}
  );
  const tag = typeof source.tag === "string" ? source.tag.trim().slice(0, TAG_MAX_LENGTH) : "";
  return {
    favorite: pick(source.favorite, triValues, "any"),
    tag,
    twoFactor: pick(source.twoFactor, triValues, "any"),
    stars: pick(source.stars, triValues, "any"),
    session: pick(source.session, sessionValues, "any"),
    freshness: pick(source.freshness, freshnessValues, "any"),
    attention: pick(source.attention, triValues, "any"),
  };
}

/**
 * @param {string} code
 * @param {Record<string, unknown>} [params]
 */
function validationError(code, params = {}) {
  return Object.assign(new TypeError(code), { code, params });
}

/**
 * @param {string[]} tags
 * @param {string} locale
 * @returns {string[]}
 */
export function sortTags(tags, locale) {
  const collator = new Intl.Collator(locale, { sensitivity: "base", numeric: true });
  return Array.from(new Set(tags)).sort((first, second) => collator.compare(first, second));
}

/** @param {unknown} value */
export function validateTags(value) {
  if (!Array.isArray(value)) throw validationError("TAGS_LIST_REQUIRED");
  if (value.length > TAG_LIMIT) throw validationError("TAGS_LIMIT", { limit: TAG_LIMIT });
  /** @type {string[]} */
  const tags = [];
  for (const item of value) {
    if (typeof item !== "string") throw validationError("TAG_INVALID");
    const tag = item.trim();
    if (!tag) continue;
    if (tag.length > TAG_MAX_LENGTH) throw validationError("TAG_TOO_LONG", { max: TAG_MAX_LENGTH });
    if (/[\u0000-\u001f\u007f]/.test(tag)) throw validationError("TAG_CHARACTERS_INVALID");
    if (!tags.includes(tag)) tags.push(tag);
  }
  return tags;
}

/** @param {unknown} value */
export function validateSavedFilters(value) {
  if (!Array.isArray(value)) throw validationError("FILTERS_LIST_INVALID");
  if (value.length > SAVED_FILTER_LIMIT) throw validationError("FILTERS_LIMIT", { limit: SAVED_FILTER_LIMIT });
  const ids = new Set();
  const names = new Set();
  return value.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw validationError("FILTER_INVALID");
    }
    const { id, name, query, premiumOnly, filters } = item;
    if (typeof id !== "string" || !/^[a-zA-Z0-9-]{8,64}$/.test(id) || ids.has(id)) {
      throw validationError("FILTER_ID_INVALID");
    }
    const trimmed = typeof name === "string" ? name.trim() : "";
    if (!trimmed || trimmed.length > FILTER_NAME_MAX_LENGTH) {
      throw validationError("FILTER_NAME_INVALID", { max: FILTER_NAME_MAX_LENGTH });
    }
    const key = trimmed.toLowerCase();
    if (names.has(key)) throw validationError("FILTER_NAME_DUPLICATE");
    if (query !== undefined && typeof query !== "string") throw validationError("FILTER_QUERY_INVALID");
    if (premiumOnly !== undefined && typeof premiumOnly !== "boolean") {
      throw validationError("FILTER_PREMIUM_INVALID");
    }
    if (filters !== undefined && (!filters || typeof filters !== "object" || Array.isArray(filters))) {
      throw validationError("FILTER_CONDITIONS_INVALID");
    }
    ids.add(id);
    names.add(key);
    return {
      id,
      name: trimmed,
      query: typeof query === "string" ? query.trim().slice(0, FILTER_QUERY_MAX_LENGTH) : "",
      premiumOnly: premiumOnly === true,
      filters: normalizeFilters(filters),
    };
  });
}

/** @param {unknown} raw */
export function readSavedFilters(raw) {
  if (typeof raw !== "string" || !raw) return [];
  try {
    return validateSavedFilters(JSON.parse(raw));
  } catch {
    return [];
  }
}

/** @param {{query?: string, premiumOnly?: boolean, filters?: unknown}} state */
export function countActiveFilters({ query = "", premiumOnly = false, filters } = {}) {
  const normalized = normalizeFilters(filters);
  let count = Object.entries(normalized)
    .filter(([key, value]) => key === "tag" ? value !== "" : value !== "any").length;
  if (premiumOnly) count++;
  if (typeof query === "string" && query.trim()) count++;
  return count;
}

export const FILTER_PANEL_MIN_HEIGHT = 120;
export const FILTER_PANEL_MAX_HEIGHT = 340;
export const FILTER_PANEL_MARGIN = 8;

/**
 * @param {number} containerBottom
 * @param {number} summaryBottom
 */
export function filterPanelMaxHeight(containerBottom, summaryBottom) {
  const available = Math.floor(containerBottom - FILTER_PANEL_MARGIN - (summaryBottom + 4));
  return Math.max(FILTER_PANEL_MIN_HEIGHT, Math.min(FILTER_PANEL_MAX_HEIGHT, available));
}

/** @param {number} value */
function timestamp(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** @param {any} user */
function lastCheckedAt(user) {
  const profile = timestamp(user?.freshness?.profile);
  if (profile !== null) return profile;
  const lastSuccess = timestamp(user?.sessionHealth?.lastSuccessAt);
  if (lastSuccess !== null) return lastSuccess;
  return user?.sessionHealth?.state === "active" ? timestamp(user?.sessionHealth?.checkedAt) : null;
}

/** @param {any} user */
export function favoriteState(user) {
  return user?.favorite === true ? "yes" : "no";
}

/** @param {any} user */
export function twoFactorState(user) {
  if (user?.twoFactor === true) return "yes";
  if (user?.twoFactor === false) return "no";
  return "unknown";
}

/** @param {any} user */
export function starsState(user) {
  const total = starsTotal(user?.stars);
  if (total === null) return "unknown";
  return total > 0n ? "yes" : "no";
}

/** @param {any} user */
export function sessionState(user) {
  const state = user?.sessionHealth?.state;
  return state === "active" || state === "inactive" ? state : "unknown";
}

/** @param {any} user @param {number} now */
export function freshnessState(user, now = Date.now()) {
  const checked = lastCheckedAt(user);
  if (checked === null) return "unknown";
  return now - checked <= CHECK_FRESH_MS ? "fresh" : "stale";
}

/** @param {any} user @param {number} now */
export function attentionState(user, now = Date.now()) {
  const session = sessionState(user);
  if (session === "inactive" || user?.sessionHealth?.reason || user?.sessionHealth?.code) return "yes";
  const checked = lastCheckedAt(user);
  if (checked === null) return "unknown";
  if (session === "unknown") return "unknown";
  return now - checked > CHECK_FRESH_MS ? "yes" : "no";
}

/** @param {string} selected @param {string} actual */
const matches = (selected, actual) => selected === "any" || selected === actual;

/**
 * @param {any[]} list
 * @param {{query?: string, premiumOnly?: boolean, filters?: unknown, sort?: string, now?: number, locale?: string}} [options]
 */
export function filterAccounts(list, {
  query = "", premiumOnly = false, filters, sort = "recent", now = Date.now(), locale = "ru",
} = {}) {
  const state = normalizeFilters(filters);
  const term = String(query).trim().toLowerCase();
  const visible = (Array.isArray(list) ? list : []).filter((user) => {
    if (premiumOnly && !user?.premium) return false;
    if (state.tag && !(Array.isArray(user?.tags) && user.tags.includes(state.tag))) return false;
    if (!matches(state.favorite, favoriteState(user))) return false;
    if (!matches(state.twoFactor, twoFactorState(user))) return false;
    if (!matches(state.stars, starsState(user))) return false;
    if (!matches(state.session, sessionState(user))) return false;
    if (!matches(state.freshness, freshnessState(user, now))) return false;
    if (!matches(state.attention, attentionState(user, now))) return false;
    if (!term) return true;
    return [user?.name, user?.username && "@" + user.username, user?.id]
      .some((value) => (value || "").toLowerCase().includes(term));
  });
  if (sort === "oldest") visible.reverse();
  if (sort === "az" || sort === "za") {
    const direction = sort === "az" ? 1 : -1;
    const collator = new Intl.Collator(locale, { sensitivity: "base", numeric: true });
    visible.sort((a, b) => direction * collator.compare(a?.name || a?.username || a?.id || "", b?.name || b?.username || b?.id || ""));
  }
  if (sort === "stars") visible.sort(compareStars);
  return visible;
}

/**
 * Merges an import response into the current list in the backend order:
 * added_at DESC, then rowid DESC for equal timestamps.
 * @param {any[]} rows
 * @param {any[]} imported
 */
export function mergeImported(rows, imported) {
  const prior = new Map(rows.map((row, index) => [row.id, index]));
  const incoming = new Map();
  imported.forEach((row, index) => {
    if (!incoming.has(row.id)) incoming.set(row.id, index);
  });
  /** @type {{row: any, priorIndex: number, incomingIndex: number}[]} */
  const entries = [];
  rows.forEach((row, index) => {
    if (!incoming.has(row.id)) entries.push({ row, priorIndex: index, incomingIndex: -1 });
  });
  imported.forEach((row) => {
    if (incoming.get(row.id) === undefined) return;
    const index = incoming.get(row.id);
    incoming.delete(row.id);
    const oldIndex = prior.get(row.id);
    entries.push({ row, priorIndex: oldIndex === undefined ? -1 : oldIndex, incomingIndex: index });
  });
  entries.sort((a, b) => {
    const delta = (Number(b.row?.addedAt) || 0) - (Number(a.row?.addedAt) || 0);
    if (delta) return delta;
    const aOld = a.priorIndex >= 0;
    const bOld = b.priorIndex >= 0;
    if (aOld && bOld) return a.priorIndex - b.priorIndex;
    if (aOld !== bOld) return aOld ? 1 : -1;
    return b.incomingIndex - a.incomingIndex;
  });
  return entries.map(({ row }) => row);
}

/**
 * @param {any[]} rows
 * @param {string} accountId
 * @param {string} field
 * @param {unknown} value
 */
export function applyLocalProfileChange(rows, accountId, field, value) {
  return rows.map((row) => row.id === accountId && row[field] !== value ? { ...row, [field]: value } : row);
}

/**
 * @param {any[]} visible
 * @param {unknown} selected
 */
export function selectedProfile(visible, selected) {
  return visible.find((profile) => profile.id === selected) || visible[0] || null;
}

export function createRequestGuard() {
  let version = 0;
  return {
    invalidate() {
      version++;
    },
    /** @param {() => Promise<any>} task */
    async run(task) {
      const ticket = ++version;
      try {
        const value = await task();
        return ticket === version ? { ok: true, value } : { ok: false, stale: true };
      } catch (error) {
        return ticket === version ? { ok: false, stale: false, error } : { ok: false, stale: true };
      }
    },
  };
}

/**
 * Keeps the saved-filter list consistent when an initial load resolves after a newer save or delete.
 * @param {{load: () => Promise<any[]>, save: (filters: any[]) => Promise<any[]>, onChange?: (filters: any[]) => void}} options
 */
export function createSavedFiltersController({ load, save, onChange }) {
  const guard = createRequestGuard();
  /** @type {any[]} */
  let current = [];
  /** @param {any[]} value */
  function commit(value) {
    current = value;
    onChange?.(value);
  }
  return {
    values: () => current,
    async load() {
      const result = await guard.run(load);
      if (result.ok) commit(result.value);
      return result;
    },
    /** @param {any[]} next */
    async persist(next) {
      guard.invalidate();
      try {
        const value = await save(next);
        commit(value);
        return { ok: true, value };
      } catch (error) {
        return { ok: false, error };
      }
    },
  };
}
