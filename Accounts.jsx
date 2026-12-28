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
  Folder,
  FolderPlus,
  Pencil,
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
import LiquidGlass from "liquid-glass-react";
import "@fontsource-variable/manrope";
import "./style.css";
import { AddAccount } from "./AddAccount.jsx";
import { AccountRefresh, TelegramPause, useAccountRefresh } from "./AccountRefresh.jsx";
import { ApiSettings } from "./ApiSettings.jsx";
import { DiagnosticsPanel } from "./DiagnosticsPanel.jsx";
import { AppearanceSettings } from "./AppearanceSettings.jsx";
import { droppedBackups } from "./backup-files.js";
import { formatStars } from "./catalog-values.js";
import { GroupExport } from "./GroupExport.jsx";
import { DesktopSettings } from "./DesktopSettings.jsx";
import { applyLocale, failureMessage, hasTextKey } from "./i18n.js";
import { validLanguage } from "./language.js";
import { changeLanguage } from "./language-change.js";
import { LanguageMenu } from "./LanguageMenu.jsx";
import { LoginMessages } from "./LoginMessages.jsx";
import { PhoneFlag } from "./PhoneFlag.jsx";
import { PlaneBackup } from "./PlaneBackup.jsx";
import { PremiumDetails } from "./PremiumDetails.jsx";
import { TwoFactorSettings } from "./TwoFactorSettings.jsx";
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
  createFolder,
  deleteFolder,
  deleteInactiveAccount,
  deleteInactiveAccounts,
  deleteProfile,
  deleteProfiles,
  exportAccountSession,
  listFolders,
  listProfiles,
  listSavedFilters,
  moveAccount,
  post,
  renameFolder,
  saveNotes,
  saveSavedFilters,
  setFavorite as saveFavorite,
  setTags as saveTags,
  updateAccountLocal,
} from "./profiles.js";
import {
  inactiveSnapshot, localBatchSummary, mergeProfiles, runLocalBatch, sameConfirmation, selectionSnapshot,
} from "./local-accounts.js";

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

const sortedFolders = (rows, locale = "ru") => {
  const collator = new Intl.Collator(locale, { sensitivity: "base", numeric: true });
  return [...rows].sort((first, second) => collator.compare(first.name, second.name));
};
/** @param {{ dataTransfer?: DataTransfer | null }} event */
const hasFiles = (event) => Array.from(event.dataTransfer?.types || []).includes("Files");
/** @param {AccountProfile | null | undefined} profile */
const isInactive = (profile) => profile?.sessionHealth?.state === "inactive";
const triOptions = [["any", "accounts.filters.any"], ["yes", "accounts.filters.yes"], ["no", "accounts.filters.no"], ["unknown", "accounts.filters.unknown"]];
const sessionOptions = [["any", "accounts.filters.any"], ["active", "accounts.filters.sessionActive"], ["inactive", "accounts.filters.sessionInactive"], ["unknown", "accounts.filters.unknown"]];
const freshnessOptions = [["any", "accounts.filters.any"], ["fresh", "accounts.filters.fresh24"], ["stale", "accounts.filters.stale24"], ["unknown", "accounts.filters.unknown"]];

/** @param {any} t */
const removalSummary = (t, { removed, skipped }, note, targets = []) => {
  const labels = new Map(targets.map(({ id, name }) => [id, name || id]));
  return t("accounts.removalSummary", {
    removed: removed.length, skipped: skipped.length, note,
    ids: skipped.map(({ id }) => labels.get(id) || id).join(", "),
  });
};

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
function AccountNote({ account, onSaved, onError }) {
  const { t } = useTranslation();
  const saved = account.notes ?? "";
  const [draft, setDraft] = useState(saved);
  const [saving, setSaving] = useState(false);
  const pending = draft.trim() !== saved;
  async function save() {
    if (!pending || saving) return;
    setSaving(true);
    try {
      const result = await saveNotes(account.id, draft);
      setDraft(result.notes);
      onSaved(result.notes);
    } catch (error) {
      onError(failureMessage(error, t));
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="account-notes-wrap">
      <LiquidGlass className="account-notes-glass" cornerRadius={16} padding="0" blurAmount={0.06}
        displacementScale={10} saturation={115} aberrationIntensity={1} elasticity={0} mode="standard">
        <div className="account-notes">
          <label htmlFor={`account-note-${account.id}`}>{t("accounts.noteLabel")}</label>
          <textarea id={`account-note-${account.id}`} rows={3} maxLength={4000} value={draft}
            placeholder={t("accounts.notePlaceholder")} disabled={saving}
            onChange={(event) => setDraft(event.target.value)} />
          <div className="account-notes-footer">
            <small>{t("accounts.noteLocalHint")}</small>
            <button type="button" className="notes-save" disabled={!pending || saving} onClick={save}>
              {saving ? t("common.saving") : t("common.save")}
            </button>
          </div>
        </div>
      </LiquidGlass>
    </div>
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
  const [folders, setFolders] = useState(/** @type {Array<{id: string, name: string, createdAt: number}>} */ ([]));
  const [folderFilter, setFolderFilter] = useState("all");
  const [folderName, setFolderName] = useState("");
  const [folderError, setFolderError] = useState("");
  const [folderBusy, setFolderBusy] = useState(false);
  const [renaming, setRenaming] = useState(/** @type {{ id: string, name: string } | null} */ (null));
  const [movingFolder, setMovingFolder] = useState(false);
  const [initialFiles, setInitialFiles] = useState(/** @type {BackupFile[] | null} */ (null));
  const [dragging, setDragging] = useState(false);
  const [dialogDragging, setDialogDragging] = useState(false);
  const [importedRows, setImportedRows] = useState(/** @type {Set<string> | null} */ (null));
  const [removeTarget, setRemoveTarget] = useState(/** @type {{ id: string, name: string, version: string | undefined } | null} */ (null));
  const [inactiveTargets, setInactiveTargets] = useState(/** @type {any[] | null} */ (null));
  const [selectedTargets, setSelectedTargets] = useState(/** @type {any[] | null} */ (null));
  const [dialogResult, setDialogResult] = useState(/** @type {string | null} */ (null));
  const [dialogError, setDialogError] = useState("");
  const [localJob, setLocalJob] = useState(/** @type {{ label: string, done: number, total: number } | null} */ (null));
  const [localResult, setLocalResult] = useState("");
  const [bulkTagInput, setBulkTagInput] = useState("");
  const [groupSelection, setGroupSelection] = useState(/** @type {Array<{id: string, name: string}> | null} */ (null));
  const dragDepth = useRef(0);
  const animationTimer = useRef(null);
  const [guard] = useState(createRequestGuard);
  const localAbort = useRef(null);
  const orderedFolders = useMemo(() => sortedFolders(folders, locale), [folders, locale]);
  const activeFolderFilter = folderFilter === "all" || folderFilter === "none" ||
    folders.some((folder) => folder.id === folderFilter) ? folderFilter : "all";
  const folderList = activeFolderFilter === "all" ? list
    : list.filter((row) => activeFolderFilter === "none" ? !row.folderId : row.folderId === activeFolderFilter);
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
  const visible = filterAccounts(folderList, { query, premiumOnly, filters, sort, locale });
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
  const selectedProfiles = list.filter((row) => marked.has(row.id));
  const visibleIds = new Set(visible.map((row) => row.id));
  const hiddenSelectedCount = selectedProfiles.filter((row) => !visibleIds.has(row.id)).length;
  const allVisibleMarked = visible.length > 0 && visible.every((row) => marked.has(row.id));
  const reload = useCallback(async () => {
    const result = await guard.run(() => listProfiles());
    if (result.ok) set(result.value);
  }, [guard]);
  const refresh = useAccountRefresh(reload);
  const pauseNotice = <TelegramPause pause={pause} onAcknowledged={onPauseAcknowledged} />;
  const inactiveCount = list.filter(isInactive).length;
  const liveInactive = inactiveSnapshot(list);
  /**
   * @param {string} accountId
   * @param {string} field
   * @param {unknown} value
   */
  const changeProfile = useCallback((accountId, field, value) => {
    guard.invalidate();
    set((rows) => applyLocalProfileChange(rows, accountId, field, value));
  }, [guard]);
  function applyLocalProfiles(profiles) {
    if (!profiles.length) return;
    guard.invalidate();
    set((rows) => mergeProfiles(rows, profiles));
  }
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
  const inactiveStale = mode === "remove-inactive" && inactiveTargets !== null && !dialogResult &&
    !sameConfirmation(inactiveTargets, liveInactive);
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
      localAbort.current?.abort();
      clearTimeout(timer.current);
      clearTimeout(animationTimer.current);
    };
  }, [guard, t]);
  useEffect(() => {
    let active = true;
    listFolders().then((rows) => {
      if (active) setFolders(rows);
    }).catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  /** @param {string} m @param {BackupFile[] | null} [files] */
  function modal(m, files = null) {
    say("");
    setCodesFor(null);
    setInitialFiles(files);
    setDialogError("");
    setDialogResult(null);
    if (m === "remove") {
      setRemoveTarget(user ? { id: user.id, name: user.name || user.id, version: user.sessionVersion } : null);
    } else if (m === "remove-inactive") {
      setInactiveTargets(inactiveSnapshot(list));
    } else if (m === "remove-selected") {
      setSelectedTargets(selectionSnapshot(list, marked, visibleIds));
    }
    show(m);
    dialog.current.showModal();
  }
  function openGroupExport() {
    const chosen = new Set(checkedIds);
    setGroupSelection(list.filter((row) => chosen.has(row.id)).map(({ id: accountId, name }) => ({
      id: accountId, name: name || accountId,
    })));
    modal("export-selected");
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
      const result = await exportAccountSession(id, format);
      if (result && !result.canceled) toast(t("accounts.fileSaved"));
    } catch (error) {
      toast(failureMessage(error, t));
    } finally {
      setBackup(null);
    }
  }
  /** @param {string[]} removed */
  function removeRows(removed) {
    if (!removed.length) return;
    guard.invalidate();
    const ids = new Set(removed);
    set((rows) => rows.filter((row) => !ids.has(row.id)));
    select((current) => current !== null && ids.has(current) ? null : current);
    setCodesFor(null);
    setMarked((current) => new Set([...current].filter((value) => !ids.has(value))));
  }
  function selectVisible() {
    setMarked((current) => {
      const next = new Set(current);
      for (const row of visible) next.add(row.id);
      return next;
    });
  }
  function clearSelection() {
    setMarked(new Set());
  }
  function cancelLocal() {
    localAbort.current?.abort();
  }
  async function runLocal(label, changes) {
    if (localJob || busy) return;
    const targets = selectionSnapshot(list, marked, visibleIds);
    if (!targets.length) return;
    const rowsById = new Map(list.map((row) => [row.id, row]));
    const controller = new AbortController();
    localAbort.current = controller;
    setLocalResult("");
    setLocalJob({ label, done: 0, total: targets.length });
    try {
      const summary = await runLocalBatch(targets, async (target) => {
        const row = rowsById.get(target.id);
        const payload = {};
        if (changes.favorite !== undefined) payload.favorite = changes.favorite;
        if (changes.addTag !== undefined) {
          const current = Array.isArray(row?.tags) ? row.tags : [];
          if (!current.includes(changes.addTag) && current.length >= TAG_LIMIT) {
            throw new Error(t("accounts.tags.tooMany", { limit: TAG_LIMIT }));
          }
          payload.tags = [...current, changes.addTag];
        } else if (changes.removeTag !== undefined) {
          const current = Array.isArray(row?.tags) ? row.tags : [];
          payload.tags = current.filter((tag) => tag !== changes.removeTag);
        }
        const { profile } = await updateAccountLocal(target.id, payload);
        return profile;
      }, {
        signal: controller.signal,
        onProgress: (done, total) => setLocalJob((current) => current ? { ...current, done, total } : current),
      });
      applyLocalProfiles(summary.done.map(({ value }) => value));
      setLocalResult(localBatchSummary(summary, t));
      if (summary.skipped.length) await reload();
    } catch (error) {
      setLocalResult(failureMessage(error, t));
    } finally {
      localAbort.current = null;
      setLocalJob(null);
    }
  }
  function applySelectedTag(add) {
    const tag = bulkTagInput.trim();
    if (!tag) {
      setLocalResult(t("accounts.tags.enter"));
      return;
    }
    if (tag.length > TAG_MAX_LENGTH || /[\u0000-\u001f\u007f]/.test(tag)) {
      setLocalResult(t("accounts.tags.invalidLength", { max: TAG_MAX_LENGTH }));
      return;
    }
    setBulkTagInput("");
    void runLocal(add ? t("accounts.tags.addOperation") : t("accounts.tags.removeOperation"),
      add ? { addTag: tag } : { removeTag: tag });
  }
  /** @param {string} [quickId] */
  async function remove(quickId) {
    if (quickId) {
      const row = list.find((item) => item.id === quickId);
      if (!row) return;
      setBusy(true);
      try {
        const { removed } = await deleteInactiveAccount(row.id, row.sessionVersion);
        removeRows(removed);
        toast(t("accounts.removed", { count: removed.length }));
      } catch (error) {
        if (/** @type {any} */ (error)?.status === 409) await reload();
        toast(failureMessage(error, t));
      } finally {
        setBusy(false);
      }
      return;
    }
    if (mode === "remove-inactive") {
      if (!inactiveTargets?.length || inactiveStale) return;
      const targets = inactiveTargets;
      const confirmed = targets.map(({ id: accountId, version }) => ({ id: accountId, version }));
      setBusy(true);
      setDialogError("");
      try {
        const result = await deleteInactiveAccounts(confirmed);
        removeRows(result.removed);
        if (result.skipped.length) {
          setInactiveTargets(null);
          setDialogResult(removalSummary(t, result, t("accounts.removalNoteInactive"), targets));
          await reload();
        } else {
          dialog.current.close();
          toast(t("accounts.removed", { count: result.removed.length }));
        }
      } catch (error) {
        setDialogError(failureMessage(error, t));
        if (/** @type {any} */ (error)?.status === 409) await reload();
      } finally {
        setBusy(false);
      }
      return;
    }
    if (mode === "remove-selected") {
      if (!selectedTargets?.length) return;
      const targets = selectedTargets;
      const confirmed = targets.map(({ id: accountId, version }) => ({ id: accountId, version }));
      setBusy(true);
      setDialogError("");
      try {
        const result = await deleteProfiles(confirmed);
        removeRows(result.removed);
        if (result.skipped.length) {
          setSelectedTargets(null);
          setDialogResult(removalSummary(t, result, t("accounts.removalNoteSelected"), targets));
          await reload();
        } else {
          dialog.current.close();
          toast(t("accounts.removed", { count: result.removed.length }));
        }
      } catch (error) {
        setDialogError(failureMessage(error, t));
      } finally {
        setBusy(false);
      }
      return;
    }
    if (!removeTarget) return;
    const target = removeTarget;
    setBusy(true);
    setDialogError("");
    try {
      await deleteProfile(target.id, target.version);
      removeRows([target.id]);
      dialog.current.close();
    } catch (error) {
      if (/** @type {any} */ (error)?.status === 409) {
        setDialogResult(t("accounts.removeConflictResult", {
          name: target.name || target.id, error: failureMessage(error, t),
        }));
        await reload();
      } else {
        setDialogError(failureMessage(error, t));
      }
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
  function openFolders() {
    setFolderName("");
    setFolderError("");
    setRenaming(null);
    modal("folders");
  }
  async function addFolder(event) {
    event.preventDefault();
    const name = folderName.trim();
    if (!name) {
      setFolderError(t("accounts.folders.nameRequired"));
      return;
    }
    setFolderBusy(true);
    setFolderError("");
    try {
      const folder = await createFolder(name);
      setFolders((rows) => [...rows.filter((row) => row.id !== folder.id), folder]);
      setFolderName("");
    } catch (error) {
      setFolderError(failureMessage(error, t));
    } finally {
      setFolderBusy(false);
    }
  }
  async function saveFolderRename(event) {
    event.preventDefault();
    if (!renaming) return;
    const name = renaming.name.trim();
    if (!name) {
      setFolderError(t("accounts.folders.nameRequired"));
      return;
    }
    setFolderBusy(true);
    setFolderError("");
    try {
      const folder = await renameFolder(renaming.id, name);
      setFolders((rows) => rows.map((row) => row.id === folder.id ? folder : row));
      setRenaming(null);
    } catch (error) {
      setFolderError(failureMessage(error, t));
    } finally {
      setFolderBusy(false);
    }
  }
  async function removeFolder(folderId) {
    setFolderBusy(true);
    setFolderError("");
    try {
      await deleteFolder(folderId);
      setFolders((rows) => rows.filter((row) => row.id !== folderId));
      guard.invalidate();
      set((rows) => rows.map((row) => row.folderId === folderId ? { ...row, folderId: null } : row));
      setFolderFilter((current) => current === folderId ? "all" : current);
      setRenaming((current) => current?.id === folderId ? null : current);
      toast(t("accounts.folders.deleted"));
    } catch (error) {
      setFolderError(failureMessage(error, t));
    } finally {
      setFolderBusy(false);
    }
  }
  async function changeAccountFolder(folderId) {
    if (!id || movingFolder) return;
    setMovingFolder(true);
    try {
      const result = await moveAccount(id, folderId);
      changeProfile(id, "folderId", result.folderId);
    } catch (error) {
      toast(failureMessage(error, t));
    } finally {
      setMovingFolder(false);
    }
  }
  const settingsLabel = configured ? t("api.settingsTitle") : t("accounts.settings");
  const settings = (
    <div className="app-tools">
      <LanguageMenu locale={locale} saving={savingLanguage} error={languageError ? t("language.saveError") : ""}
        onSelect={selectLanguage} />
      <button type="button" className="diagnostics-button" aria-label={t("accounts.diagnosticsTitle")}
        title={t("accounts.diagnosticsTitle")} onClick={() => modal("diagnostics")}><ScrollText aria-hidden="true" /></button>
      {desktop && (
        <button type="button" className="backup-button"
          aria-label={t("accounts.backupDialogTitle")} title={t("accounts.backupDialogTitle")}
          onClick={() => modal("backup")}><Shield aria-hidden="true" /></button>
      )}
      <button type="button" className="api-settings-button" aria-label={settingsLabel}
        title={settingsLabel} aria-haspopup="dialog" onClick={() => modal("settings")}><Settings aria-hidden="true" /></button>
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
                  <stop stopColor="var(--illustration-light)" />
                  <stop offset="1" stopColor="var(--illustration-mid)" />
                </linearGradient>
              </defs>
              <path d="M9 61 151 9 52 79Z" fill="url(#wing)" />
              <path d="M52 79 151 9 67 119Z" fill="var(--illustration-dark)" />
              <path d="M67 119 73 86 109 88Z" fill="var(--illustration-deep)" />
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
              <div className="folder-bar">
                <label className="folder-filter">
                  <Folder aria-hidden="true" />
                  <select aria-label={t("accounts.folderLabel")} value={activeFolderFilter} onChange={(event) => {
                    setFolderFilter(event.target.value);
                    nav.current.scrollTop = 0;
                  }}>
                    <option value="all">{t("accounts.allAccounts")}</option>
                    <option value="none">{t("accounts.noFolder")}</option>
                    {orderedFolders.map((folder) => (
                      <option key={folder.id} value={folder.id}>{folder.name}</option>
                    ))}
                  </select>
                </label>
                <button type="button" className="folder-manage" aria-label={t("accounts.foldersTitle")}
                  title={t("accounts.foldersTitle")} onClick={openFolders}>
                  <FolderPlus aria-hidden="true" />
                </button>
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
              <div className="local-selection" role="group" aria-label={t("accounts.selectionGroup")}>
                <div className="selection-tools">
                  <button type="button" disabled={allVisibleMarked || !visible.length || busy} onClick={selectVisible}>
                    {t("accounts.selectAllVisible", { count: visible.length })}
                  </button>
                  {selectedProfiles.length > 0 && (
                    <button type="button" disabled={Boolean(localJob)} onClick={clearSelection}>{t("accounts.clearSelection")}</button>
                  )}
                </div>
                {selectedProfiles.length > 0 && (
                  <div className="bulk-actions">
                    <p className="selection-count" role="status">
                      {t("accounts.selectedCount", { count: selectedProfiles.length })}
                      {hiddenSelectedCount > 0 && ` · ${t("accounts.hiddenSelected", { count: hiddenSelectedCount })}`}
                    </p>
                    <div className="bulk-buttons">
                      <button type="button" disabled={Boolean(localJob) || busy}
                        onClick={() => void runLocal(t("accounts.favorite.add"), { favorite: true })}>
                        <Star aria-hidden="true" />{t("accounts.bulkFavoriteOn")}
                      </button>
                      <button type="button" disabled={Boolean(localJob) || busy}
                        onClick={() => void runLocal(t("accounts.favorite.remove"), { favorite: false })}>
                        {t("accounts.bulkFavoriteOff")}
                      </button>
                      <form className="bulk-tag-form" onSubmit={(event) => {
                        event.preventDefault();
                        applySelectedTag(true);
                      }}>
                        <input aria-label={t("accounts.tags.bulkInputAria")} placeholder={t("accounts.tags.placeholder")} maxLength={TAG_MAX_LENGTH}
                          value={bulkTagInput} disabled={Boolean(localJob) || busy}
                          onChange={(event) => setBulkTagInput(event.target.value)} />
                        <button type="submit" disabled={Boolean(localJob) || busy || !bulkTagInput.trim()}>{t("accounts.tags.add")}</button>
                        <button type="button" disabled={Boolean(localJob) || busy || !bulkTagInput.trim()}
                          onClick={() => applySelectedTag(false)}>{t("accounts.tags.remove")}</button>
                      </form>
                      <button type="button" className="danger-action" disabled={Boolean(localJob) || busy}
                        onClick={() => modal("remove-selected")}>
                        <Trash2 aria-hidden="true" />{t("accounts.removeSelectedButton", { count: selectedProfiles.length })}
                      </button>
                    </div>
                  </div>
                )}
                {localJob && (
                  <div className="local-progress" role="status" aria-live="polite">
                    <p>{t("accounts.localProgress", { label: localJob.label, done: localJob.done, total: localJob.total })}</p>
                    <progress max={localJob.total} value={localJob.done} aria-label={t("accounts.localProgressAria")} />
                    <button type="button" onClick={cancelLocal}>{t("common.cancel")}</button>
                  </div>
                )}
                {localResult && <p className="local-result" role="status">{localResult}</p>}
              </div>
              {pauseNotice}
              <AccountRefresh refresh={refresh} selected={checkedIds} list={list} blocked={Boolean(pause)}
                onGroupExport={desktop ? openGroupExport : null} />
              <nav ref={nav} aria-label={t("accounts.navLabel")} onKeyDown={navigate}>
                {!visible.length && (
                  <p>{activeFolderFilter === "none" ? t("accounts.noAccountsNoFolder")
                    : activeFolderFilter !== "all" ? t("accounts.noAccountsInFolder")
                      : t("accounts.noResults")}</p>
                )}
                {visible.map((u, index) => (
                  <div className="account-list-row" key={u.id} data-inactive={isInactive(u)}>
                    <input type="checkbox" className="refresh-account-select" checked={marked.has(u.id)}
                      aria-label={t("accounts.selectAccount", { name: u.name || u.id })} onChange={(event) => {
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
                    <div className="account-two-factor-row">
                      <dt><Shield aria-hidden="true" />2FA</dt>
                      <dd className="two-factor-status" data-enabled={user.twoFactor ?? undefined}>
                        {user.twoFactor == null ? t("common.unavailable")
                          : user.twoFactor ? t("accounts.twoFactorOn") : t("accounts.twoFactorOff")}
                      </dd>
                      <button
                        type="button"
                        className="two-factor-manage"
                        aria-label={user.twoFactor ? t("twoFactor.changeAria") : t("twoFactor.setupAria")}
                        disabled={busy}
                        onClick={() => modal("two-factor")}
                      >
                        <KeyRound aria-hidden="true" />
                        {user.twoFactor ? t("twoFactor.changeAction") : t("twoFactor.setupAction")}
                      </button>
                    </div>
                    <div>
                      <dt><Star className="balance-star" aria-hidden="true" />Telegram Stars</dt>
                      <dd>{formatStars(user.stars, locale) ?? t("common.unavailable")}</dd>
                    </div>
                    <div className="account-folder-row">
                      <dt><Folder aria-hidden="true" />{t("accounts.folderLabel")}</dt>
                      <dd>
                        <select className="account-folder-select" aria-label={t("accounts.accountFolderAria")}
                          value={folders.some((folder) => folder.id === user.folderId) ? user.folderId : ""}
                          disabled={movingFolder}
                          onChange={(event) => changeAccountFolder(event.target.value || null)}>
                          <option value="">{t("accounts.noFolder")}</option>
                          {orderedFolders.map((folder) => (
                            <option key={folder.id} value={folder.id}>{folder.name}</option>
                          ))}
                        </select>
                      </dd>
                    </div>
                    {!isInactive(user) && <PremiumDetails user={user} onProfileChange={changeProfile} />}
                  </dl>
                  <AccountNote key={id} account={user} onSaved={(notes) => {
                    changeProfile(id, "notes", notes);
                    toast(t("accounts.noteSaved"));
                  }} onError={toast} />
                  {desktop && (
                    <>
                      <div className="account-backups" role="group" aria-label={t("accounts.exportGroup")}>
                        <button disabled={Boolean(backup)} title={t("accounts.exportSessionTitle")}
                          onClick={() => exportAccount("session")}>
                          <FileKey aria-hidden="true" />{backup === "session" ? t("common.preparing") : t("accounts.exportSession")}
                        </button>
                        <button disabled={Boolean(backup)} title={t("accounts.exportTdataTitle")}
                          onClick={() => exportAccount("tdata")}>
                          <FolderArchive aria-hidden="true" />{backup === "tdata" ? t("common.preparing") : t("accounts.exportTdata")}
                        </button>
                      </div>
                      <p className="account-backup-help">{t("accounts.exportHelp")}</p>
                    </>
                  )}
                </div>
                <div className="account-panel account-panel-codes" inert={tab !== "codes"}>
                  {tab === "codes" && <LoginMessages key={id} accountId={id} locale={locale} pause={pause} inactive={isInactive(user)} />}
                </div>
              </div>
            </section> : <section><p>{activeFolderFilter === "none" ? t("accounts.noAccountsNoFolder")
              : activeFolderFilter !== "all" ? t("accounts.noAccountsInFolder")
                : premiumOnly ? t("accounts.noPremiumProfiles") : t("accounts.noProfiles")}</p></section>}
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
          setFolderName("");
          setFolderError("");
          setRenaming(null);
          setFolderBusy(false);
          setDialogError("");
          setDialogResult(null);
          setRemoveTarget(null);
          setInactiveTargets(null);
          setSelectedTargets(null);
          setGroupSelection(null);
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
        {mode === "remove" || mode === "remove-inactive" || mode === "remove-selected" ? (
          <div className="confirm-dialog">
            <h2 id="account-dialog-title">
              {mode === "remove-inactive" ? t("accounts.removeInactiveTitle")
                : mode === "remove-selected" ? t("accounts.removeSelectedTitle") : t("accounts.removeTitle")}
            </h2>
            {dialogResult ? (
              <>
                <p role="status">{dialogResult}</p>
                <div className="dialog-actions single-action">
                  <button type="button" onClick={() => dialog.current.close()}>{t("common.close")}</button>
                </div>
              </>
            ) : mode === "remove" ? (
              <>
                <p>{t("accounts.removeProfileBody", { name: removeTarget?.name || removeTarget?.id })}</p>
                {dialogError && <p className="form-error" role="alert">{dialogError}</p>}
                <div className="dialog-actions">
                  <button type="button" disabled={busy} onClick={() => dialog.current.close()} autoFocus>{t("common.cancel")}</button>
                  <button className="danger-action" type="button" disabled={busy || !removeTarget}
                    onClick={() => remove()}>{busy ? t("accounts.deleting") : t("common.delete")}</button>
                </div>
              </>
            ) : mode === "remove-inactive" ? (
              <>
                <p>{t("accounts.removeInactiveWarning", { count: inactiveTargets?.length ?? 0 })}</p>
                {inactiveTargets?.length > 0 && (
                  <ul className="confirm-list" aria-label={t("accounts.confirmListAria")}>
                    {inactiveTargets.map((target) => <li key={target.id}>{target.name}</li>)}
                  </ul>
                )}
                {inactiveStale && (
                  <div className="dialog-warning" role="alert">
                    <p>{t("accounts.inactiveStale")}</p>
                    <button type="button" disabled={busy} onClick={() => setInactiveTargets(inactiveSnapshot(list))}>
                      {t("accounts.refreshComposition")}
                    </button>
                  </div>
                )}
                {dialogError && <p className="form-error" role="alert">{dialogError}</p>}
                <div className="dialog-actions">
                  <button type="button" disabled={busy} onClick={() => dialog.current.close()} autoFocus>{t("common.cancel")}</button>
                  <button className="danger-action" type="button" disabled={busy || inactiveStale || !inactiveTargets?.length}
                    onClick={() => remove()}>{busy ? t("accounts.deleting") : t("common.delete")}</button>
                </div>
              </>
            ) : (
              <>
                <p>{t("accounts.removeSelectedBody", {
                  count: selectedTargets?.length ?? 0,
                  hidden: selectedTargets?.filter((target) => target.hidden).length ?? 0,
                })}</p>
                <ul className="confirm-list" aria-label={t("accounts.selectedListAria")}>
                  {selectedTargets?.map((target) => (
                    <li key={target.id}>{target.name}{target.hidden ? ` · ${t("accounts.hiddenByFilter")}` : ""}</li>
                  ))}
                </ul>
                {dialogError && <p className="form-error" role="alert">{dialogError}</p>}
                <div className="dialog-actions">
                  <button type="button" disabled={busy} onClick={() => dialog.current.close()} autoFocus>{t("common.cancel")}</button>
                  <button className="danger-action" type="button" disabled={busy || !selectedTargets?.length}
                    onClick={() => remove()}>{busy ? t("accounts.deleting") : t("accounts.removeSelectedAction")}</button>
                </div>
              </>
            )}
          </div>
        ) : mode === "two-factor" && user ? (
          <TwoFactorSettings
            key={user.id}
            account={user}
            onBusy={setBusy}
            onClose={() => dialog.current?.close()}
            onSaved={(outcome) => {
              changeProfile(user.id, "twoFactor", outcome !== "removed");
              dialog.current?.close();
              toast(t(outcome === "enabled" ? "twoFactor.savedEnabled"
                : outcome === "changed" ? "twoFactor.savedChanged" : "twoFactor.savedDisabled"));
            }}
          />
        ) : mode === "add" && (
          <AddAccount initialFiles={initialFiles} onDropHandled={() => setInitialFiles(null)} busy={busy} setBusy={setBusy} onAdded={added} />
        )}
        {mode === "folders" && (
          <div className="folders-dialog">
            <h2 id="account-dialog-title">{t("accounts.foldersTitle")}</h2>
            <p className="account-help">{t("accounts.foldersHelp")}</p>
            <form className="folder-create" onSubmit={addFolder}>
              <input aria-label={t("accounts.foldersNewAria")} placeholder={t("accounts.foldersNamePlaceholder")} maxLength={60}
                value={folderName} disabled={folderBusy}
                onChange={(event) => {
                  setFolderName(event.target.value);
                  setFolderError("");
                }} />
              <button type="submit" className="folder-submit" disabled={folderBusy || !folderName.trim()}>
                {t("common.create")}
              </button>
            </form>
            {folderError && <p className="form-error" role="alert">{folderError}</p>}
            {orderedFolders.length ? (
              <ul className="folder-list">
                {orderedFolders.map((folder) => (
                  <li key={folder.id}>
                    {renaming?.id === folder.id ? (
                      <form className="folder-rename" onSubmit={saveFolderRename}>
                        <input aria-label={t("accounts.foldersRenameInputAria", { name: folder.name })} maxLength={60} autoFocus
                          value={renaming.name} disabled={folderBusy}
                          onChange={(event) => {
                            setRenaming({ id: folder.id, name: event.target.value });
                            setFolderError("");
                          }}
                          onKeyDown={(event) => {
                            if (event.key !== "Escape") return;
                            event.preventDefault();
                            event.stopPropagation();
                            setRenaming(null);
                            setFolderError("");
                          }} />
                        <button type="submit" aria-label={t("accounts.foldersSaveRename")}
                          disabled={folderBusy || !renaming.name.trim()}>
                          <Check aria-hidden="true" />
                        </button>
                        <button type="button" aria-label={t("common.cancel")} disabled={folderBusy}
                          onClick={() => {
                            setRenaming(null);
                            setFolderError("");
                          }}>
                          <X aria-hidden="true" />
                        </button>
                      </form>
                    ) : (
                      <>
                        <span className="folder-name">
                          <Folder aria-hidden="true" />
                          {folder.name}
                        </span>
                        <button type="button" aria-label={t("accounts.foldersRenameAria", { name: folder.name })}
                          title={t("accounts.foldersRenameTitle")} disabled={folderBusy}
                          onClick={() => {
                            setRenaming({ id: folder.id, name: folder.name });
                            setFolderError("");
                          }}>
                          <Pencil aria-hidden="true" />
                        </button>
                        <button type="button" aria-label={t("accounts.foldersDeleteAria", { name: folder.name })}
                          title={t("common.delete")} disabled={folderBusy}
                          onClick={() => removeFolder(folder.id)}>
                          <Trash2 aria-hidden="true" />
                        </button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            ) : <p className="folders-empty">{t("accounts.foldersEmpty")}</p>}
          </div>
        )}
        {mode === "settings" && (
          <>
      <div className="api-settings-header">
        <h2 id="account-dialog-title">{settingsLabel}</h2>
      </div>
            {configured && (
              <div className="settings-api-section">
                <ApiSettings onBusy={setBusy} onSaved={() => {
                  dialog.current.close();
                  toast(t("api.saved"));
                }} />
              </div>
            )}
            <AppearanceSettings locale={locale} onBusy={setBusy} />
            {desktop && <DesktopSettings />}
          </>
        )}
        {mode === "diagnostics" && (
          <>
            <h2 id="account-dialog-title">{t("accounts.diagnosticsTitle")}</h2>
            <DiagnosticsPanel />
          </>
        )}
        {mode === "backup" && (
          <>
            <h2 id="account-dialog-title">{t("accounts.backupDialogTitle")}</h2>
            <PlaneBackup onBusy={setBusy} />
          </>
        )}
        {mode === "export-selected" && (
          <>
            <h2 id="account-dialog-title">{t("accounts.groupExportTitle")}</h2>
            <GroupExport profiles={groupSelection ?? []} onBusy={setBusy} />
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
