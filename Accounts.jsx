import React, { useCallback, useEffect, useMemo, useState, useRef } from "react";
import { useTranslation } from "react-i18next";

import {
  Plus,
  Copy,
  Phone,
  Shield,
  Star,
  Trash2,
  Check,
  X,
  Send,
  Search,
  UserRound,
  FileKey,
  FolderArchive,
  ArrowDownWideNarrow,
  KeyRound,
  Settings,
  UploadCloud,
  Ghost,
  CircleAlert,
  SlidersHorizontal,
  Tag,
  ScrollText,
} from "lucide-react";
import "@fontsource-variable/manrope";
import "./style.css";
import { AddAccount } from "./AddAccount.jsx";
import { AccountRefresh, TelegramPause, useAccountRefresh } from "./AccountRefresh.jsx";
import { ApiSettings } from "./ApiSettings.jsx";
import { DiagnosticsPanel } from "./DiagnosticsPanel.jsx";
import { droppedBackups } from "./backup-files.js";
import { formatStars } from "./catalog-values.js";
import { DesktopSettings } from "./DesktopSettings.jsx";
import { applyLocale, failureMessage, hasTextKey } from "./i18n.js";
import { validLanguage } from "./language.js";
import { changeLanguage } from "./language-change.js";
import { LanguageMenu } from "./LanguageMenu.jsx";
import { LoginMessages } from "./LoginMessages.jsx";
import { PhoneFlag } from "./PhoneFlag.jsx";
import { PremiumDetails } from "./PremiumDetails.jsx";
import { WindowControls } from "./WindowControls.jsx";
import {
  applyLocalProfileChange,
  countActiveFilters,
  createRequestGuard,
  createSavedFiltersController,
  defaultFilters,
  filterAccounts,
  filterPanelMaxHeight,
  mergeImported,
  normalizeFilters,
  selectedProfile,
  sortTags,
  TAG_LIMIT,
  TAG_MAX_LENGTH,
  validateSavedFilters,
} from "./filters.js";
import {
  deleteInactive, deleteProfile, downloadBackup, listProfiles, listSavedFilters, post, saveSavedFilters,
  setFavorite as saveFavorite, setTags as saveTags,
} from "./profiles.js";

/**
 * @typedef {import("./types/contracts.js").AccountProfile} AccountProfile
 * @typedef {import("./types/contracts.js").Pause} Pause
 * @typedef {{ file: File, path: string }} BackupFile
 */

/** @param {{ user: AccountProfile }} props */
function Username({ user }) {
  const { t } = useTranslation();
  return (
    <span className="account-username">
      <span>{user.username ? "@" + user.username : user.id}</span>
      {user.premium && (
        <svg className="premium-star" viewBox="0 0 24 24" role="img" aria-label={t("accounts.premiumAria")}>
          <path d="M10.9 2.8a1.2 1.2 0 0 1 2.2 0l2.4 5.3 5.8.7a1.2 1.2 0 0 1 .7 2.1l-4.3 3.9 1.2 5.8a1.2 1.2 0 0 1-1.8 1.3L12 19l-5.1 2.9a1.2 1.2 0 0 1-1.8-1.3l1.2-5.8L2 10.9a1.2 1.2 0 0 1 .7-2.1l5.8-.7Z" />
        </svg>
      )}
    </span>
  );
}

/** @param {{ dataTransfer?: DataTransfer | null }} event */
const hasFiles = (event) => Array.from(event.dataTransfer?.types || []).includes("Files");
/** @param {AccountProfile | null | undefined} profile */
const isInactive = (profile) => profile?.sessionHealth?.state === "inactive";
const triOptions = [["any", "accounts.filters.any"], ["yes", "accounts.filters.yes"], ["no", "accounts.filters.no"], ["unknown", "accounts.filters.unknown"]];
const sessionOptions = [["any", "accounts.filters.any"], ["active", "accounts.filters.sessionActive"], ["inactive", "accounts.filters.sessionInactive"], ["unknown", "accounts.filters.unknown"]];
const freshnessOptions = [["any", "accounts.filters.any"], ["fresh", "accounts.filters.fresh24"], ["stale", "accounts.filters.stale24"], ["unknown", "accounts.filters.unknown"]];

function sessionIssue(health, t) {
  if (!health) return "";
  if (health.code && hasTextKey(t, `errors.${health.code}`)) return t(`errors.${health.code}`);
  if (health.reason && hasTextKey(t, `errors.${health.reason}`)) return t(`errors.${health.reason}`);
  return health.reason || health.code || "";
}

function PlaneBrand() {
  return (
    <strong className="plane-brand">
      <span className="brand-icon"><Send fill="currentColor" aria-hidden="true" /></span>
      Plane
    </strong>
  );
}
/** @param {{ user: AccountProfile }} props */
function Avatar({ user }) {
  const [failed, fail] = useState(/** @type {string | null} */ (null));
  if (isInactive(user)) return <span className="avatar avatar-inactive"><Ghost aria-hidden="true" /></span>;
  const initials = user.name?.trim().split(/\s+/).slice(0, 2).map((part) => Array.from(part)[0]).join("").toUpperCase();
  return (
    <span className="avatar">
      {user.photo && failed !== user.photo ? (
        <img
          loading="lazy"
          src={user.photo}
          referrerPolicy="no-referrer"
          onError={() => fail(user.photo ?? null)}
          alt=""
        />
      ) : initials ? <span aria-hidden="true">{initials}</span> : <UserRound aria-hidden="true" />}
    </span>
  );
}
/**
 * @param {{
 *   configured: boolean, pause: Pause | null | undefined, initialLocale: string,
 *   onPauseAcknowledged: () => Promise<void> | void,
 * }} props
 */
export function Accounts({ configured: initialConfigured, pause, initialLocale, onPauseAcknowledged }) {
  const { t, i18n } = useTranslation();
  const desktop = Boolean(window.planeDesktop);
  const [locale, setLocale] = useState(validLanguage(initialLocale) ? initialLocale : "ru");
  const [savingLanguage, setSavingLanguage] = useState(false);
  const [languageError, setLanguageError] = useState(false);
  const languageBusy = useRef(false);
  const [configured, setConfigured] = useState(initialConfigured);
  const [list, set] = useState(/** @type {AccountProfile[]} */ ([]));
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [backup, setBackup] = useState(/** @type {"session" | "tdata" | null} */ (null));
  const [query, search] = useState("");
  const [codesFor, setCodesFor] = useState(/** @type {string | null} */ (null));
  const [marked, setMarked] = useState(/** @type {Set<string>} */ (new Set()));
  const [sort, setSort] = useState("recent");
  const [premiumOnly, setPremiumOnly] = useState(false);
  const [filters, setFilters] = useState(() => normalizeFilters(defaultFilters));
  const [savedFilters, setSavedFilters] = useState([]);
  const [filtersStore] = useState(() => createSavedFiltersController({
    load: listSavedFilters,
    save: saveSavedFilters,
    onChange: (rows) => setSavedFilters(rows),
  }));
  const [filterName, setFilterName] = useState("");
  const [savingFilter, setSavingFilter] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const [savingTags, setSavingTags] = useState(false);
  const [savingFavorite, setSavingFavorite] = useState(false);
  const [initialFiles, setInitialFiles] = useState(/** @type {BackupFile[] | null} */ (null));
  const [dragging, setDragging] = useState(false);
  const [dialogDragging, setDialogDragging] = useState(false);
  const [importedRows, setImportedRows] = useState(/** @type {Set<string> | null} */ (null));
  const dragDepth = useRef(0);
  const animationTimer = useRef(null);
  const [guard] = useState(createRequestGuard);
  const dateTime = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }),
    [locale],
  );
  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = t("accounts.title");
    window.planeDesktop?.setLocale?.(locale);
    void applyLocale(locale);
  }, [locale, i18n.resolvedLanguage]);
  const visible = filterAccounts(list, { query, premiumOnly, filters, sort });
  const activeFilterCount = countActiveFilters({ query, premiumOnly, filters });
  const tagOptions = sortTags([
    ...list.flatMap((row) => Array.isArray(row.tags) ? row.tags : []),
    ...(filters.tag ? [filters.tag] : []),
  ], locale);
  const nav = useRef(/** @type {HTMLElement | null} */ (null));
  const filtersPanel = useRef(/** @type {HTMLDetailsElement | null} */ (null));
  const fitFiltersPanel = useCallback(() => {
    const panel = filtersPanel.current;
    if (!panel?.open) return;
    const main = panel.closest(".plane-window");
    const body = /** @type {HTMLElement | null} */ (panel.querySelector(".account-filters-body"));
    if (!main || !body) return;
    const container = main.getBoundingClientRect();
    const summary = panel.getBoundingClientRect();
    body.style.maxHeight = `${filterPanelMaxHeight(container.bottom, summary.bottom)}px`;
  }, []);
  useEffect(() => {
    window.addEventListener("resize", fitFiltersPanel);
    return () => window.removeEventListener("resize", fitFiltersPanel);
  }, [fitFiltersPanel]);
  /** @param {import("react").KeyboardEvent} e */
  function navigate(e) {
    const buttons = Array.from(/** @type {HTMLElement} */ (nav.current).querySelectorAll(".account-item"));
    const i = buttons.indexOf(/** @type {HTMLElement} */ (e.target));
    /** @type {Record<string, number>} */
    const directions = {
      ArrowDown: i + 1,
      ArrowUp: i - 1,
      Home: 0,
      End: buttons.length - 1,
    };
    const next = directions[e.key];
    if (next === undefined) return;
    e.preventDefault();
    const button = /** @type {HTMLElement | undefined} */ (buttons[Math.max(0, Math.min(next, buttons.length - 1))]);
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: "nearest" });
    button?.click();
  }
  const [selected, select] = useState(/** @type {string | null} */ (null));
  const user = selectedProfile(visible, selected);
  const id = user?.id;
  const tab = codesFor === id ? "codes" : "profile";
  const lastSuccess = user?.sessionHealth?.lastSuccessAt ??
    (user?.sessionHealth?.state === "active" ? user.sessionHealth.checkedAt : null);
  useEffect(() => {
    if (codesFor !== null && codesFor !== id) setCodesFor(null);
  }, [codesFor, id]);
  const checkedIds = list.filter((row) => marked.has(row.id)).map((row) => row.id);
  const reload = useCallback(async () => {
    const result = await guard.run(() => listProfiles());
    if (result.ok) set(result.value);
  }, [guard]);
  const refresh = useAccountRefresh(reload);
  const pauseNotice = <TelegramPause pause={pause} onAcknowledged={onPauseAcknowledged} />;
  const inactiveCount = list.filter(isInactive).length;
  /**
   * @param {string} accountId
   * @param {string} field
   * @param {unknown} value
   */
  const changeProfile = useCallback((accountId, field, value) => {
    guard.invalidate();
    set((rows) => applyLocalProfileChange(rows, accountId, field, value));
  }, [guard]);
  useEffect(() => {
    void filtersStore.load();
  }, [filtersStore]);
  useEffect(() => {
    setTagInput("");
  }, [id]);
  const [mode, show] = useState(""),
    dialog = useRef(null),
    [note, say] = useState(""),
    timer = useRef(/** @type {ReturnType<typeof setTimeout> | null} */ (null));
  /** @param {string} msg */
  function toast(msg) {
    say(msg);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => say(""), 3500);
  }
  /** @param {string} value @param {string} confirmation */
  async function copyProfileValue(value, confirmation) {
    try {
      await navigator.clipboard.writeText(value);
      toast(confirmation);
    } catch {
      toast(t("accounts.copyUnavailable"));
    }
  }
  useEffect(() => {
    let active = true;
    guard.run(() => listProfiles()).then((result) => {
      if (!active) return;
      if (result.ok) set(result.value);
      else if (!result.stale) toast(failureMessage(result.error, t));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => {
      active = false;
      clearTimeout(timer.current);
      clearTimeout(animationTimer.current);
    };
  }, [guard, t]);
  /** @param {string} m @param {BackupFile[] | null} [files] */
  function modal(m, files = null) {
    say("");
    setCodesFor(null);
    setInitialFiles(files);
    show(m);
    dialog.current.showModal();
  }
  /** @param {{ profiles: AccountProfile[], skipped?: number }} result @param {boolean} [keepOpen] */
  function added({ profiles, skipped }, keepOpen = false) {
    guard.invalidate();
    const ids = new Set(profiles.map((profile) => profile.id));
    set((rows) => mergeImported(rows, profiles));
    select(profiles[0].id);
    setCodesFor(null);
    if (!profiles[0].premium) setPremiumOnly(false);
    search("");
    setImportedRows(ids);
    clearTimeout(animationTimer.current);
    animationTimer.current = setTimeout(() => setImportedRows(null), 1200);
    if (keepOpen) return;
    dialog.current.close();
    toast(skipped
      ? t("accounts.addedSkipped", { count: profiles.length, skipped })
      : t("accounts.added", { count: profiles.length }));
  }
  /** @param {PlaneEvent} event @param {boolean} [insideDialog] */
  async function dropFiles(event, insideDialog = false) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    setDialogDragging(false);
    if (!configured || busy || (insideDialog ? mode !== "add" : dialog.current.open)) return;
    try {
      const files = await droppedBackups(event.dataTransfer);
      if (!files.length) throw Object.assign(new Error("DROP_NO_FILES"), { code: "DROP_NO_FILES" });
      if (insideDialog && dialog.current.open) setInitialFiles(files);
      else if (!insideDialog && !dialog.current.open) modal("add", files);
    } catch (error) {
      toast(failureMessage(error, t));
    }
  }
  /** @param {"session" | "tdata"} format */
  async function exportAccount(format) {
    if (!id) return;
    setBackup(format);
    try {
      await downloadBackup(id, format);
    } catch (error) {
      toast(failureMessage(error, t));
    } finally {
      setBackup(null);
    }
  }
  /** @param {string[]} removed */
  function removeRows(removed) {
    guard.invalidate();
    const ids = new Set(removed);
    set((rows) => rows.filter((row) => !ids.has(row.id)));
    select((current) => current !== null && ids.has(current) ? null : current);
    setCodesFor(null);
    setMarked((current) => new Set([...current].filter((value) => !ids.has(value))));
  }
  /** @param {string} [quickId] */
  async function remove(quickId) {
    setBusy(true);
    try {
      if (quickId || mode === "remove-inactive") {
        const { removed } = await deleteInactive(quickId);
        removeRows(removed);
        toast(t("accounts.removed", { count: removed.length }));
      } else {
        if (!id) return;
        await deleteProfile(id);
        removeRows([id]);
      }
      if (!quickId) dialog.current.close();
    } catch (error) {
      toast(failureMessage(error, t));
    } finally {
      setBusy(false);
    }
  }
  function updateFilter(field, value) {
    setFilters((current) => normalizeFilters({ ...current, [field]: value }));
    if (nav.current) nav.current.scrollTop = 0;
  }
  function resetFilters() {
    setFilters(normalizeFilters(defaultFilters));
    setPremiumOnly(false);
    search("");
    if (nav.current) nav.current.scrollTop = 0;
  }
  async function persistFilterList(next) {
    setSavingFilter(true);
    try {
      const result = await filtersStore.persist(next);
      if (!result.ok) {
        toast(failureMessage(result.error, t));
        return false;
      }
      return true;
    } finally {
      setSavingFilter(false);
    }
  }
  async function saveCurrentFilter(event) {
    event.preventDefault();
    if (savingFilter) return;
    const name = filterName.trim();
    if (!name) return;
    const identifier = globalThis.crypto?.randomUUID?.()
      ?? `filter-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    let next;
    try {
      next = validateSavedFilters([
        { id: identifier, name, query, premiumOnly, filters: normalizeFilters(filters) },
        ...savedFilters,
      ]);
    } catch (error) {
      toast(failureMessage(error, t));
      return;
    }
    if (await persistFilterList(next)) {
      setFilterName("");
      toast(t("accounts.filters.saved"));
    }
  }
  async function removeSavedFilter(filterId) {
    if (savingFilter) return;
    if (await persistFilterList(savedFilters.filter((item) => item.id !== filterId))) toast(t("accounts.filters.removed"));
  }
  function applySavedFilter(saved) {
    search(typeof saved.query === "string" ? saved.query : "");
    setPremiumOnly(Boolean(saved.premiumOnly));
    setFilters(normalizeFilters(saved.filters));
    if (nav.current) nav.current.scrollTop = 0;
    if (filtersPanel.current) filtersPanel.current.open = false;
  }
  async function toggleFavorite() {
    if (!user || savingFavorite) return;
    const accountId = user.id;
    const next = !user.favorite;
    setSavingFavorite(true);
    try {
      const profile = await saveFavorite(accountId, next);
      changeProfile(accountId, "favorite", Boolean(profile?.favorite));
    } catch (error) {
      toast(failureMessage(error, t));
    } finally {
      setSavingFavorite(false);
    }
  }
  async function updateTags(nextTags) {
    if (!id || savingTags) return false;
    const accountId = id;
    setSavingTags(true);
    try {
      const profile = await saveTags(accountId, nextTags);
      changeProfile(accountId, "tags", Array.isArray(profile?.tags) ? profile.tags : nextTags);
      return true;
    } catch (error) {
      toast(failureMessage(error, t));
      return false;
    } finally {
      setSavingTags(false);
    }
  }
  async function addTag(event) {
    event.preventDefault();
    const tag = tagInput.trim();
    if (!tag || !user) return;
    const current = Array.isArray(user.tags) ? user.tags : [];
    if (current.includes(tag)) {
      setTagInput("");
      return;
    }
    if (tag.length > TAG_MAX_LENGTH) {
      toast(t("accounts.tags.tooLong", { max: TAG_MAX_LENGTH }));
      return;
    }
    if (current.length >= TAG_LIMIT) {
      toast(t("accounts.tags.tooMany", { limit: TAG_LIMIT }));
      return;
    }
    if (await updateTags([...current, tag])) setTagInput("");
  }
  async function removeTag(tag) {
    if (!user) return;
    const current = Array.isArray(user.tags) ? user.tags : [];
    await updateTags(current.filter((item) => item !== tag));
  }
  async function selectLanguage(next) {
    if (languageBusy.current) return;
    languageBusy.current = true;
    setSavingLanguage(true);
    setLanguageError(false);
    try {
      const status = await changeLanguage(next, {
        current: locale,
        saving: savingLanguage,
        save: (value) => post("preferences/language", { locale: value }),
        change: setLocale,
        apply: applyLocale,
      });
      if (status === "failed") setLanguageError(true);
    } finally {
      languageBusy.current = false;
      setSavingLanguage(false);
    }
  }
  const settings = (
    <div className="app-tools">
      <LanguageMenu locale={locale} saving={savingLanguage} error={languageError ? t("language.saveError") : ""}
        onSelect={selectLanguage} />
      <button type="button" className="diagnostics-button" aria-label={t("accounts.diagnosticsTitle")}
        title={t("accounts.diagnosticsTitle")} onClick={() => modal("diagnostics")}><ScrollText aria-hidden="true" /></button>
      {desktop && (
        <button type="button" className="api-settings-button desktop-settings-button"
          aria-label={t("accounts.desktopSettings")} title={t("accounts.desktopSettings")}
          onClick={() => modal("desktop-settings")}><SlidersHorizontal aria-hidden="true" /></button>
      )}
      {configured && (
        <button type="button" className="api-settings-button" aria-label={t("api.settingsTitle")}
          title={t("api.settingsTitle")} onClick={() => modal("settings")}><Settings aria-hidden="true" /></button>
      )}
    </div>
  );
  const issue = sessionIssue(user?.sessionHealth, t);
  return (
    <>
      <main className="plane-window" aria-busy={loading}
        onDragEnter={(event) => {
          if (!hasFiles(event)) return;
          event.preventDefault();
          if (configured && !busy) {
            dragDepth.current++;
            setDragging(true);
          }
        }}
        onDragOver={(event) => {
          if (!hasFiles(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = configured && !busy ? "copy" : "none";
        }}
        onDragLeave={() => {
          if (dragDepth.current > 0 && --dragDepth.current === 0) setDragging(false);
        }}
        onDrop={(event) => dropFiles(event)}>
        {desktop ? <WindowControls locale={locale} onReleaseOpen={() => setCodesFor(null)} />
          : <header className="plane-header"><PlaneBrand />{settings}</header>}
        {desktop && (!configured || loading || !list.length) && (
          <div className="desktop-empty-brand"><PlaneBrand />{settings}</div>
        )}
        {!configured ? (
          <div className="welcome api-welcome">
            <div className="setup-icon"><KeyRound aria-hidden="true" /></div>
            <h1>{t("accounts.connectTelegram")}</h1>
            <ApiSettings onSaved={() => setConfigured(true)} />
            {pauseNotice}
          </div>
        ) : loading ? (
          <div className="welcome">
            <p>{t("accounts.loading")}</p>
          </div>
        ) : !list.length ? (
          <div className="welcome">
            <svg viewBox="0 0 160 136" width="146" aria-hidden="true">
              <defs>
                <linearGradient id="wing" x2="0.85" y2="1">
                  <stop stopColor="white" />
                  <stop offset="1" stopColor="#989898" />
                </linearGradient>
              </defs>
              <path d="M9 61 151 9 52 79Z" fill="url(#wing)" />
              <path d="M52 79 151 9 67 119Z" fill="#777" />
              <path d="M67 119 73 86 109 88Z" fill="#444" />
              <path d="M73 86 151 9 120 127Z" fill="url(#wing)" />
            </svg>
            <h1>{t("accounts.title")}</h1>
            {pauseNotice}
            <button className="primary" onClick={() => modal("add")}>
              <Plus />
              {t("accounts.add")}
            </button>
            <button className="welcome-import" type="button" onClick={() => modal("add", [])}>
              <UploadCloud aria-hidden="true" />{t("accounts.importFiles")}
            </button>
          </div>
        ) : (
          <div className="workspace">
            <aside>
              {desktop && <div className="sidebar-brand"><PlaneBrand />{settings}</div>}
              <div className="accounts-heading">
                <h1>{t("accounts.heading")} <small>{list.length}</small></h1>
                <button type="button" className="purge-inactive" disabled={!inactiveCount || busy}
                  aria-label={t("accounts.purgeInactive")} title={t("accounts.purgeInactive")}
                  onClick={() => modal("remove-inactive")}><Trash2 aria-hidden="true" /></button>
              </div>
              <div className="search">
                <Search size={17} />
                <input
                  aria-label={t("accounts.searchLabel")}
                  placeholder={t("accounts.searchPlaceholder")}
                  value={query}
                  onChange={(e) => {
                    search(e.target.value);
                    if (nav.current) nav.current.scrollTop = 0;
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") search("");
                    if (e.key === "ArrowDown" || e.key === "Enter")
                      navigate({
                        ...e,
                        key: "ArrowDown",
                        target: e.target,
                        preventDefault: () => e.preventDefault(),
                      });
                  }}
                />
                {query && (
                  <button aria-label={t("accounts.clearSearch")} onClick={() => search("")}>
                    <X />
                  </button>
                )}
              </div>
              <div className="account-list-controls">
                <label className="account-sort">
                  <ArrowDownWideNarrow aria-hidden="true" />
                  <select aria-label={t("accounts.sortLabel")} value={sort} onChange={(event) => {
                    setSort(event.target.value);
                    if (nav.current) nav.current.scrollTop = 0;
                  }}>
                    <option value="recent">{t("accounts.sortRecent")}</option>
                    <option value="oldest">{t("accounts.sortOldest")}</option>
                    <option value="az">{t("accounts.sortAz")}</option>
                    <option value="za">{t("accounts.sortZa")}</option>
                    <option value="stars">{t("accounts.sortStars")}</option>
                  </select>
                </label>
                <button className="premium-filter" type="button" aria-pressed={premiumOnly}
                  aria-label={t("accounts.premiumOnlyAria")} onClick={() => {
                    setPremiumOnly(!premiumOnly);
                    if (nav.current) nav.current.scrollTop = 0;
                  }}><Star aria-hidden="true" />{t("accounts.premiumOnly")}</button>
              </div>
              <details className="account-filters" ref={filtersPanel} onToggle={(event) => {
                if (!event.currentTarget.open) return;
                fitFiltersPanel();
                requestAnimationFrame(fitFiltersPanel);
              }}>
                <summary>
                  <SlidersHorizontal aria-hidden="true" />{t("accounts.filters.title")}{activeFilterCount ? ` · ${activeFilterCount}` : ""}
                </summary>
                <div className="account-filters-body">
                  <div className="account-filter-grid">
                    <label>{t("accounts.filters.favorite")}
                      <select aria-label={t("accounts.filters.favoriteAria")} value={filters.favorite}
                        onChange={(event) => updateFilter("favorite", event.target.value)}>
                        {triOptions.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
                      </select>
                    </label>
                    <label>{t("accounts.filters.twoFactor")}
                      <select aria-label={t("accounts.filters.twoFactorAria")} value={filters.twoFactor}
                        onChange={(event) => updateFilter("twoFactor", event.target.value)}>
                        {triOptions.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
                      </select>
                    </label>
                    <label>{t("accounts.filters.stars")}
                      <select aria-label={t("accounts.filters.starsAria")} value={filters.stars}
                        onChange={(event) => updateFilter("stars", event.target.value)}>
                        {triOptions.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
                      </select>
                    </label>
                    <label>{t("accounts.filters.session")}
                      <select aria-label={t("accounts.filters.sessionAria")} value={filters.session}
                        onChange={(event) => updateFilter("session", event.target.value)}>
                        {sessionOptions.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
                      </select>
                    </label>
                    <label>{t("accounts.filters.freshness")}
                      <select aria-label={t("accounts.filters.freshnessAria")} value={filters.freshness}
                        onChange={(event) => updateFilter("freshness", event.target.value)}>
                        {freshnessOptions.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
                      </select>
                    </label>
                    <label>{t("accounts.filters.attention")}
                      <select aria-label={t("accounts.filters.attentionAria")} value={filters.attention}
                        onChange={(event) => updateFilter("attention", event.target.value)}>
                        {triOptions.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
                      </select>
                    </label>
                    <label>{t("accounts.filters.tag")}
                      <select aria-label={t("accounts.filters.tagAria")} value={filters.tag}
                        onChange={(event) => updateFilter("tag", event.target.value)}>
                        <option value="">{t("accounts.filters.all")}</option>
                        {tagOptions.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
                      </select>
                    </label>
                  </div>
                  <div className="filters-actions">
                    <button type="button" className="filters-reset" disabled={!activeFilterCount} onClick={resetFilters}>
                      {t("accounts.filters.reset")}
                    </button>
                    <button type="button" className="filters-done" onClick={() => { if (filtersPanel.current) filtersPanel.current.open = false; }}>
                      {t("accounts.filters.done")}
                    </button>
                  </div>
                  <div className="saved-filters">
                    <h3>{t("accounts.filters.savedTitle")}</h3>
                    {savedFilters.length ? (
                      <div className="saved-filter-list">
                        {savedFilters.map((saved) => (
                          <div className="saved-filter" key={saved.id}>
                            <button type="button" className="saved-filter-apply"
                              title={t("accounts.filters.applySaved", { name: saved.name })}
                              onClick={() => applySavedFilter(saved)}>{saved.name}</button>
                            <button type="button" className="saved-filter-remove" disabled={savingFilter}
                              aria-label={t("accounts.filters.removeSavedAria", { name: saved.name })}
                              title={t("accounts.filters.removeSaved")}
                              onClick={() => removeSavedFilter(saved.id)}><X aria-hidden="true" /></button>
                          </div>
                        ))}
                      </div>
                    ) : <p className="saved-filters-empty">{t("accounts.filters.empty")}</p>}
                    <form className="saved-filter-form" onSubmit={saveCurrentFilter}>
                      <input aria-label={t("accounts.filters.nameLabel")} placeholder={t("accounts.filters.namePlaceholder")} maxLength={40}
                        value={filterName} onChange={(event) => setFilterName(event.target.value)} />
                      <button type="submit" disabled={savingFilter || !filterName.trim()}>{t("accounts.filters.save")}</button>
                    </form>
                  </div>
                </div>
              </details>
              {pauseNotice}
              <AccountRefresh refresh={refresh} selected={checkedIds} list={list} blocked={Boolean(pause)} />
              <nav ref={nav} aria-label={t("accounts.navLabel")} onKeyDown={navigate}>
                {!visible.length && <p>{t("accounts.noResults")}</p>}
                {visible.map((u, index) => (
                  <div className="account-list-row" key={u.id} data-inactive={isInactive(u)}>
                    <input type="checkbox" className="refresh-account-select" checked={marked.has(u.id)}
                      aria-label={t("accounts.selectForCheck", { name: u.name || u.id })} onChange={(event) => {
                        const checked = event.target.checked;
                        setMarked((current) => checked ? new Set([...current, u.id])
                          : new Set([...current].filter((item) => item !== u.id)));
                      }} />
                    <button
                      className={`account-item${importedRows?.has(u.id) ? " account-just-added" : ""}`}
                      style={importedRows?.has(u.id)
                        ? /** @type {any} */ ({ "--arrival-delay": `${Math.min(index, 7) * 45}ms` })
                        : undefined}
                      aria-pressed={id === u.id}
                      onClick={() => { if (id !== u.id) setCodesFor(null); select(u.id); }}
                    >
                      <Avatar user={u} />
                      <span className="label">
                        <span className="account-name">
                          <span className="account-name-text">{u.name || u.id}</span>
                          {u.favorite && <Star className="favorite-mark" aria-hidden="true" />}
                        </span>
                        {isInactive(u) ? <em className="inactive-label">{t("accounts.inactive")}</em> : <em><Username user={u} /></em>}
                      </span>
                      {id === u.id && !isInactive(u) && <Check aria-hidden="true" />}
                    </button>
                    {isInactive(u) && (
                      <button type="button" className="quick-remove" disabled={busy}
                        aria-label={t("accounts.removeNamed", { name: u.name || u.id })}
                        title={sessionIssue(u.sessionHealth, t)}
                        onClick={() => remove(u.id)}><X aria-hidden="true" /></button>
                    )}
                  </div>
                ))}
              </nav>
              <button className="add" onClick={() => modal("add")}>
                <Plus />
                {t("accounts.add")}
              </button>
            </aside>
            {user ? <section key={id}>
              <button
                className="remove"
                aria-label={t("accounts.removeFromList")}
                onClick={() => modal("remove")}
              >
                <Trash2 />
              </button>
              <Avatar user={user} />
              <div className="account-name-row">
                <h2>{user.name || user.id}</h2>
                <button
                  type="button"
                  className="favorite-toggle"
                  aria-pressed={Boolean(user.favorite)}
                  aria-label={user.favorite ? t("accounts.favorite.remove") : t("accounts.favorite.add")}
                  title={user.favorite ? t("accounts.favorite.remove") : t("accounts.favorite.add")}
                  disabled={savingFavorite}
                  onClick={toggleFavorite}
                >
                  <Star aria-hidden="true" />
                </button>
              </div>
              {(user.username || user.premium) && <Username user={user} />}
              <div className="account-meta">
                <button
                  className="id"
                  title={t("accounts.copyIdTitle")}
                  onClick={() => copyProfileValue(id, t("accounts.idCopied"))}
                >
                  ID <b>{id}</b>
                  <Copy />
                </button>
                <div className="account-tags" role="group" aria-label={t("accounts.tags.group")}>
                  {(Array.isArray(user.tags) ? user.tags : []).map((tag) => (
                    <span className="account-tag" key={tag}>
                      <Tag aria-hidden="true" />{tag}
                      <button type="button" disabled={savingTags} aria-label={t("accounts.tags.removeAria", { tag })}
                        title={t("accounts.tags.remove")}
                        onClick={() => removeTag(tag)}><X aria-hidden="true" /></button>
                    </span>
                  ))}
                  <form className="tag-form" onSubmit={addTag}>
                    <input aria-label={t("accounts.tags.inputAria")} placeholder={t("accounts.tags.placeholder")} maxLength={TAG_MAX_LENGTH} value={tagInput}
                      onChange={(event) => setTagInput(event.target.value)} />
                    <button type="submit" disabled={savingTags || !tagInput.trim()}
                      aria-label={t("accounts.tags.add")} title={t("accounts.tags.add")}><Plus aria-hidden="true" /></button>
                  </form>
                </div>
              </div>
              <div className="account-tabs segmented" role="group" lang={locale} aria-label={t("login.group")}>
                <button type="button" aria-pressed={tab === "profile"} onClick={() => setCodesFor(null)}>{t("login.profile")}</button>
                <button type="button" aria-pressed={tab === "codes"} onClick={() => setCodesFor(id)}>{t("login.tab")}</button>
              </div>
              <div className="account-panels">
                <div className="account-panel" inert={tab !== "profile"}>
                  <div className="account-refresh-profile">
                    <button type="button" disabled={refresh.busy || Boolean(pause)}
                      onClick={() => refresh.start({ ids: [id] })}>{t("accounts.refreshNow")}</button>
                    {lastSuccess != null && <small>
                      {t("accounts.checkedAt", { date: dateTime.format(lastSuccess) })}
                    </small>}
                  </div>
                  {issue && (
                    <div className="account-health" data-inactive={isInactive(user)}>
                      <CircleAlert aria-hidden="true" />
                      <span>{issue}{user.sessionHealth.code && <small>{user.sessionHealth.code}</small>}</span>
                    </div>
                  )}
                  <dl className="account-details">
                    <div className="account-phone-row">
                      <dt><Phone aria-hidden="true" />{t("accounts.phone")}</dt>
                      <dd>
                        {user.phone ? (
                          <button className="account-phone" type="button" title={t("accounts.copyPhoneTitle")}
                            aria-label={t("accounts.copyPhoneAria", { phone: user.phone })}
                            onClick={() => copyProfileValue(/** @type {string} */ (user.phone), t("accounts.phoneCopied"))}>
                            <PhoneFlag phone={user.phone} />
                            {user.phone}
                            <Copy aria-hidden="true" />
                          </button>
                        ) : t("accounts.unavailablePhone")}
                      </dd>
                    </div>
                    <div>
                      <dt><Shield aria-hidden="true" />2FA</dt>
                      <dd className="two-factor-status" data-enabled={user.twoFactor ?? undefined}>
                        {user.twoFactor == null ? t("common.unavailable")
                          : user.twoFactor ? t("accounts.twoFactorOn") : t("accounts.twoFactorOff")}
                      </dd>
                    </div>
                    <div>
                      <dt><Star className="balance-star" aria-hidden="true" />Telegram Stars</dt>
                      <dd>{formatStars(user.stars, locale) ?? t("common.unavailable")}</dd>
                    </div>
                    {!isInactive(user) && <PremiumDetails user={user} onProfileChange={changeProfile} />}
                  </dl>
                  <div className="account-backups" role="group" aria-label={t("accounts.backups")}>
                    <button disabled={Boolean(backup)} onClick={() => exportAccount("session")}>
                      <FileKey aria-hidden="true" />{backup === "session" ? t("common.preparing") : t("accounts.downloadSession")}
                    </button>
                    <button disabled={Boolean(backup)} onClick={() => exportAccount("tdata")}>
                      <FolderArchive aria-hidden="true" />{backup === "tdata" ? t("common.preparing") : t("accounts.downloadTdata")}
                    </button>
                  </div>
                </div>
                <div className="account-panel account-panel-codes" inert={tab !== "codes"}>
                  {tab === "codes" && <LoginMessages key={id} accountId={id} locale={locale} pause={pause} inactive={isInactive(user)} />}
                </div>
              </div>
            </section> : <section><p>{premiumOnly ? t("accounts.noPremiumProfiles") : t("accounts.noProfiles")}</p></section>}
          </div>
        )}
        {dragging && (
          <div className="window-drop-overlay" aria-hidden="true">
            <UploadCloud />
            <span>{t("accounts.dropToAdd")}</span>
          </div>
        )}
      </main>
      <dialog ref={dialog} aria-labelledby="account-dialog-title"
        className={mode === "add" ? "add-dialog" : mode === "settings" ? "api-settings-dialog"
          : mode === "diagnostics" ? "diagnostics-dialog" : undefined}
        data-dragging={dialogDragging}
        onDragOver={(event) => {
          if (!hasFiles(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = mode === "add" && !busy ? "copy" : "none";
          setDialogDragging(mode === "add" && !busy);
        }}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
            setDialogDragging(false);
          }
        }}
        onDrop={(event) => dropFiles(event, true)}
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
        onClose={() => {
          show("");
          setBusy(false);
          setDialogDragging(false);
          setInitialFiles(null);
        }}
      >
        <button
          className="remove"
          aria-label={t("common.close")}
          disabled={busy}
          onClick={() => dialog.current.close()}
        >
          <X />
        </button>
        {mode === "remove" || mode === "remove-inactive" ? (
          <div className="confirm-dialog">
            <h2 id="account-dialog-title">{mode === "remove-inactive" ? t("accounts.removeInactiveTitle") : t("accounts.removeTitle")}</h2>
            <p>{mode === "remove-inactive"
              ? t("accounts.removeInactiveBody", { count: inactiveCount })
              : t("accounts.removeBody", { name: user?.name || id })}</p>
            <div className="dialog-actions">
              <button type="button" disabled={busy} onClick={() => dialog.current.close()} autoFocus>{t("common.cancel")}</button>
              <button className="danger-action" type="button" disabled={busy} onClick={() => remove()}>{t("common.delete")}</button>
            </div>
          </div>
        ) : mode === "add" && (
          <AddAccount initialFiles={initialFiles} onDropHandled={() => setInitialFiles(null)} busy={busy} setBusy={setBusy} onAdded={added} />
        )}
        {mode === "settings" && (
          <>
            <div className="api-settings-header">
              <h2 id="account-dialog-title">{t("api.settingsTitle")}</h2>
            </div>
            <ApiSettings onBusy={setBusy} onSaved={() => {
              dialog.current.close();
              toast(t("api.saved"));
            }} />
          </>
        )}
        {mode === "diagnostics" && (
          <>
            <h2 id="account-dialog-title">{t("accounts.diagnosticsTitle")}</h2>
            <DiagnosticsPanel />
          </>
        )}
        {mode === "desktop-settings" && (
          <>
            <h2 id="account-dialog-title">{t("accounts.desktopSettings")}</h2>
            <DesktopSettings />
          </>
        )}
        <div role="status">{note}</div>
      </dialog>
      {note && (!mode || !dialog.current?.open) && <output>{note}</output>}
    </>
  );
}
