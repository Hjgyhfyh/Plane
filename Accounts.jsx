import React, { useCallback, useEffect, useState, useRef } from "react";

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
import { languages, validLanguage } from "./language.js";
import { loginEventText } from "./login-event-text.js";
import { LoginMessages } from "./LoginMessages.jsx";
import { PhoneFlag } from "./PhoneFlag.jsx";
import { PlaneBackup } from "./PlaneBackup.jsx";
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
  return (
    <span className="account-username">
      <span>{user.username ? "@" + user.username : user.id}</span>
      {user.premium && (
        <svg className="premium-star" viewBox="0 0 24 24" role="img" aria-label="Telegram Premium">
          <path d="M10.9 2.8a1.2 1.2 0 0 1 2.2 0l2.4 5.3 5.8.7a1.2 1.2 0 0 1 .7 2.1l-4.3 3.9 1.2 5.8a1.2 1.2 0 0 1-1.8 1.3L12 19l-5.1 2.9a1.2 1.2 0 0 1-1.8-1.3l1.2-5.8L2 10.9a1.2 1.2 0 0 1 .7-2.1l5.8-.7Z" />
        </svg>
      )}
    </span>
  );
}

const names = new Intl.Collator("ru", { sensitivity: "base", numeric: true });
const sortedFolders = (rows) => [...rows].sort((first, second) => names.compare(first.name, second.name));
/** @param {{ dataTransfer?: DataTransfer | null }} event */
const hasFiles = (event) => Array.from(event.dataTransfer?.types || []).includes("Files");
/** @param {AccountProfile | null | undefined} profile */
const isInactive = (profile) => profile?.sessionHealth?.state === "inactive";
const errorMessage = (error) => error instanceof TypeError
  ? "Не удалось связаться с Plane."
  : error?.message || "Не удалось выполнить действие.";
const triOptions = [["any", "Все"], ["yes", "Да"], ["no", "Нет"], ["unknown", "Нет данных"]];
const sessionOptions = [["any", "Все"], ["active", "Активна"], ["inactive", "Неактивна"], ["unknown", "Нет данных"]];
const freshnessOptions = [["any", "Все"], ["fresh", "За 24 ч"], ["stale", "Более 24 ч"], ["unknown", "Нет данных"]];
const removalSummary = ({ removed, skipped }, note, targets = []) => {
  const labels = new Map(targets.map(({ id, name }) => [id, name || id]));
  return `Удалено: ${removed.length}. Пропущено: ${skipped.length} (${note}): ${skipped
    .map(({ id }) => labels.get(id) || id).join(", ")}.`;
};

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
      onError(error.message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="account-notes-wrap">
      <LiquidGlass className="account-notes-glass" cornerRadius={16} padding="0" blurAmount={0.06}
        displacementScale={10} saturation={115} aberrationIntensity={1} elasticity={0} mode="standard">
        <div className="account-notes">
          <label htmlFor={`account-note-${account.id}`}>Заметка</label>
          <textarea id={`account-note-${account.id}`} rows={3} maxLength={4000} value={draft}
            placeholder="Только на этом компьютере" disabled={saving}
            onChange={(event) => setDraft(event.target.value)} />
          <div className="account-notes-footer">
            <small>Локально, не отправляется в Telegram</small>
            <button type="button" className="notes-save" disabled={!pending || saving} onClick={save}>
              {saving ? "Сохранение…" : "Сохранить"}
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
  const desktop = Boolean(window.planeDesktop);
  const [locale, setLocale] = useState(validLanguage(initialLocale) ? initialLocale : "ru");
  const [savingLanguage, setSavingLanguage] = useState(false);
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
  const activeFolderFilter = folderFilter === "all" || folderFilter === "none" ||
    folders.some((folder) => folder.id === folderFilter) ? folderFilter : "all";
  const folderList = activeFolderFilter === "all" ? list
    : list.filter((row) => activeFolderFilter === "none" ? !row.folderId : row.folderId === activeFolderFilter);
  const visible = filterAccounts(folderList, { query, premiumOnly, filters, sort });
  const activeFilterCount = countActiveFilters({ query, premiumOnly, filters });
  const tagOptions = Array.from(new Set([
    ...list.flatMap((row) => Array.isArray(row.tags) ? row.tags : []),
    ...(filters.tag ? [filters.tag] : []),
  ])).sort((first, second) => first.localeCompare(second, "ru"));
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
  const loginText = loginEventText[locale];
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
      toast("Копирование недоступно");
    }
  }
  useEffect(() => {
    let active = true;
    guard.run(() => listProfiles()).then((result) => {
      if (!active) return;
      if (result.ok) set(result.value);
      else if (!result.stale) toast(result.error?.message);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => {
      active = false;
      localAbort.current?.abort();
      clearTimeout(timer.current);
      clearTimeout(animationTimer.current);
    };
  }, [guard]);
  useEffect(() => {
    let active = true;
    listFolders().then((rows) => {
      if (active) setFolders(sortedFolders(rows));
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
    toast(skipped ? `Добавлено: ${profiles.length}. Пропущено: ${skipped}.` : `Добавлено: ${profiles.length}`);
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
      if (!files.length) throw new Error("Перетащите .session, ZIP или папку tdata.");
      if (insideDialog && dialog.current.open) setInitialFiles(files);
      else if (!insideDialog && !dialog.current.open) modal("add", files);
    } catch (error) {
      toast(/** @type {{ message: string }} */ (error).message);
    }
  }
  /** @param {"session" | "tdata"} format */
  async function exportAccount(format) {
    if (!id) return;
    setBackup(format);
    try {
      const result = await exportAccountSession(id, format);
      if (result && !result.canceled) toast("Файл сохранён");
    } catch (error) {
      toast(/** @type {{ message: string }} */ (error).message);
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
            throw new Error(`Можно указать не более ${TAG_LIMIT} тегов.`);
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
      setLocalResult(localBatchSummary(summary));
      if (summary.skipped.length) await reload();
    } catch (error) {
      setLocalResult(error?.message || "Не удалось выполнить локальную операцию.");
    } finally {
      localAbort.current = null;
      setLocalJob(null);
    }
  }
  function applySelectedTag(add) {
    const tag = bulkTagInput.trim();
    if (!tag) {
      setLocalResult("Введите тег.");
      return;
    }
    if (tag.length > TAG_MAX_LENGTH || /[\u0000-\u001f\u007f]/.test(tag)) {
      setLocalResult(`Тег должен быть одной строкой не длиннее ${TAG_MAX_LENGTH} символов.`);
      return;
    }
    setBulkTagInput("");
    void runLocal(add ? "Добавление тега" : "Удаление тега", add ? { addTag: tag } : { removeTag: tag });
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
        toast(`Удалено: ${removed.length}`);
      } catch (error) {
        if (error.status === 409) await reload();
        toast(error.message);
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
          setDialogResult(removalSummary(result, "часть аккаунтов изменилась или снова активна", targets));
          await reload();
        } else {
          dialog.current.close();
          toast(`Удалено: ${result.removed.length}`);
        }
      } catch (error) {
        setDialogError(error.message);
        if (error.status === 409) await reload();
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
          setDialogResult(removalSummary(result, "часть аккаунтов уже изменилась или удалена", targets));
          await reload();
        } else {
          dialog.current.close();
          toast(`Удалено: ${result.removed.length}`);
        }
      } catch (error) {
        setDialogError(error.message);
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
      if (error.status === 409) {
        setDialogResult(`Профиль ${target.name || target.id}: ${error.message} Удаление отменено, список обновлён.`);
        await reload();
      } else {
        setDialogError(error.message);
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
        toast(errorMessage(result.error));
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
      toast(error.message);
      return;
    }
    if (await persistFilterList(next)) {
      setFilterName("");
      toast("Фильтр сохранён");
    }
  }
  async function removeSavedFilter(filterId) {
    if (savingFilter) return;
    if (await persistFilterList(savedFilters.filter((item) => item.id !== filterId))) toast("Фильтр удалён");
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
      toast(errorMessage(error));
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
      toast(errorMessage(error));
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
      toast(`Тег длиннее ${TAG_MAX_LENGTH} символов.`);
      return;
    }
    if (current.length >= TAG_LIMIT) {
      toast(`Можно указать не более ${TAG_LIMIT} тегов.`);
      return;
    }
    if (await updateTags([...current, tag])) setTagInput("");
  }
  async function removeTag(tag) {
    if (!user) return;
    const current = Array.isArray(user.tags) ? user.tags : [];
    await updateTags(current.filter((item) => item !== tag));
  }
  const language = languages.find((entry) => entry.locale === locale) ?? languages[0];
  /** @param {import("react").ChangeEvent<HTMLSelectElement>} event */
  async function changeLanguage(event) {
    const next = event.target.value;
    setSavingLanguage(true);
    try {
      await post("preferences/language", { locale: next });
      setLocale(next);
    } catch {
      toast(language.saveError);
    } finally {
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
      setFolderError("Введите название папки.");
      return;
    }
    setFolderBusy(true);
    setFolderError("");
    try {
      const folder = await createFolder(name);
      setFolders((rows) => sortedFolders([...rows.filter((row) => row.id !== folder.id), folder]));
      setFolderName("");
    } catch (error) {
      setFolderError(error.message);
    } finally {
      setFolderBusy(false);
    }
  }
  async function saveFolderRename(event) {
    event.preventDefault();
    if (!renaming) return;
    const name = renaming.name.trim();
    if (!name) {
      setFolderError("Введите название папки.");
      return;
    }
    setFolderBusy(true);
    setFolderError("");
    try {
      const folder = await renameFolder(renaming.id, name);
      setFolders((rows) => sortedFolders(rows.map((row) => row.id === folder.id ? folder : row)));
      setRenaming(null);
    } catch (error) {
      setFolderError(error.message);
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
      toast("Папка удалена");
    } catch (error) {
      setFolderError(error.message);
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
      toast(error.message);
    } finally {
      setMovingFolder(false);
    }
  }
  const settingsLabel = configured ? "Настройки Telegram API" : "Настройки";
  const settings = (
    <div className="app-tools">
      <select className="app-language" lang={locale} aria-label={language.label} title={language.label} value={locale}
        onChange={changeLanguage} disabled={savingLanguage}>
        {languages.map((language) => <option key={language.locale} lang={language.locale} value={language.locale}>{language.name}</option>)}
      </select>
      <button type="button" className="api-settings-button" aria-label="Журнал диагностики"
        title="Журнал диагностики" onClick={() => modal("diagnostics")}><ScrollText aria-hidden="true" /></button>
      {desktop && (
        <button type="button" className="api-settings-button" aria-label="Резервные копии Plane"
          title="Резервные копии Plane" onClick={() => modal("backup")}><Shield aria-hidden="true" /></button>
      )}
      <button type="button" className="api-settings-button" aria-label={settingsLabel}
        title={settingsLabel} aria-haspopup="dialog" onClick={() => modal("settings")}><Settings aria-hidden="true" /></button>
    </div>
  );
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
            <h1>Подключить Telegram</h1>
            <ApiSettings onSaved={() => setConfigured(true)} />
            {pauseNotice}
          </div>
        ) : loading ? (
          <div className="welcome">
            <p>Загрузка аккаунтов…</p>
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
            <h1>Аккаунты Telegram</h1>
            {pauseNotice}
            <button className="primary" onClick={() => modal("add")}>
              <Plus />
              Добавить аккаунт
            </button>
            <button className="welcome-import" type="button" onClick={() => modal("add", [])}>
              <UploadCloud aria-hidden="true" />Импортировать файлы
            </button>
          </div>
        ) : (
          <div className="workspace">
            <aside>
              {desktop && <div className="sidebar-brand"><PlaneBrand />{settings}</div>}
              <div className="accounts-heading">
                <h1>Аккаунты <small>{list.length}</small></h1>
                <button type="button" className="purge-inactive" disabled={!inactiveCount || busy}
                  aria-label="Удалить все неактивные сессии" title="Удалить все неактивные сессии"
                  onClick={() => modal("remove-inactive")}><Trash2 aria-hidden="true" /></button>
              </div>
              <div className="search">
                <Search size={17} />
                <input
                  aria-label="Поиск аккаунтов"
                  placeholder="Имя, @ник или ID"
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
                  <button aria-label="Очистить" onClick={() => search("")}>
                    <X />
                  </button>
                )}
              </div>
              <div className="folder-bar">
                <label className="folder-filter">
                  <Folder aria-hidden="true" />
                  <select aria-label="Папка" value={activeFolderFilter} onChange={(event) => {
                    setFolderFilter(event.target.value);
                    nav.current.scrollTop = 0;
                  }}>
                    <option value="all">Все аккаунты</option>
                    <option value="none">Без папки</option>
                    {folders.map((folder) => (
                      <option key={folder.id} value={folder.id}>{folder.name}</option>
                    ))}
                  </select>
                </label>
                <button type="button" className="folder-manage" aria-label="Папки" title="Папки" onClick={openFolders}>
                  <FolderPlus aria-hidden="true" />
                </button>
              </div>
              <div className="account-list-controls">
                <label className="account-sort">
                  <ArrowDownWideNarrow aria-hidden="true" />
                  <select aria-label="Сортировка аккаунтов" value={sort} onChange={(event) => {
                    setSort(event.target.value);
                    if (nav.current) nav.current.scrollTop = 0;
                  }}>
                    <option value="recent">Сначала новые</option>
                    <option value="oldest">Сначала старые</option>
                    <option value="az">По имени А–Я</option>
                    <option value="za">По имени Я–А</option>
                    <option value="stars">По балансу Stars</option>
                  </select>
                </label>
                <button className="premium-filter" type="button" aria-pressed={premiumOnly}
                  aria-label="Только Premium" onClick={() => {
                    setPremiumOnly(!premiumOnly);
                    if (nav.current) nav.current.scrollTop = 0;
                  }}><Star aria-hidden="true" />Premium</button>
              </div>
              <details className="account-filters" ref={filtersPanel} onToggle={(event) => {
                if (!event.currentTarget.open) return;
                fitFiltersPanel();
                requestAnimationFrame(fitFiltersPanel);
              }}>
                <summary>
                  <SlidersHorizontal aria-hidden="true" />Фильтры{activeFilterCount ? ` · ${activeFilterCount}` : ""}
                </summary>
                <div className="account-filters-body">
                  <div className="account-filter-grid">
                    <label>Избранное
                      <select aria-label="Фильтр по избранному" value={filters.favorite}
                        onChange={(event) => updateFilter("favorite", event.target.value)}>
                        {triOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </select>
                    </label>
                    <label>2FA
                      <select aria-label="Фильтр по 2FA" value={filters.twoFactor}
                        onChange={(event) => updateFilter("twoFactor", event.target.value)}>
                        {triOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </select>
                    </label>
                    <label>Stars
                      <select aria-label="Фильтр по Stars" value={filters.stars}
                        onChange={(event) => updateFilter("stars", event.target.value)}>
                        {triOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </select>
                    </label>
                    <label>Сессия
                      <select aria-label="Фильтр по состоянию сессии" value={filters.session}
                        onChange={(event) => updateFilter("session", event.target.value)}>
                        {sessionOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </select>
                    </label>
                    <label>Проверка
                      <select aria-label="Фильтр по давности проверки" value={filters.freshness}
                        onChange={(event) => updateFilter("freshness", event.target.value)}>
                        {freshnessOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </select>
                    </label>
                    <label>Нужно внимание
                      <select aria-label="Фильтр «Нужно внимание»" value={filters.attention}
                        onChange={(event) => updateFilter("attention", event.target.value)}>
                        {triOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </select>
                    </label>
                    <label>Тег
                      <select aria-label="Фильтр по тегу" value={filters.tag}
                        onChange={(event) => updateFilter("tag", event.target.value)}>
                        <option value="">Все</option>
                        {tagOptions.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
                      </select>
                    </label>
                  </div>
                  <div className="filters-actions">
                    <button type="button" className="filters-reset" disabled={!activeFilterCount} onClick={resetFilters}>
                      Сбросить
                    </button>
                    <button type="button" className="filters-done" onClick={() => { if (filtersPanel.current) filtersPanel.current.open = false; }}>
                      Готово
                    </button>
                  </div>
                  <div className="saved-filters">
                    <h3>Сохранённые фильтры</h3>
                    {savedFilters.length ? (
                      <div className="saved-filter-list">
                        {savedFilters.map((saved) => (
                          <div className="saved-filter" key={saved.id}>
                            <button type="button" className="saved-filter-apply" title={`Применить фильтр ${saved.name}`}
                              onClick={() => applySavedFilter(saved)}>{saved.name}</button>
                            <button type="button" className="saved-filter-remove" disabled={savingFilter}
                              aria-label={`Удалить фильтр ${saved.name}`} title="Удалить фильтр"
                              onClick={() => removeSavedFilter(saved.id)}><X aria-hidden="true" /></button>
                          </div>
                        ))}
                      </div>
                    ) : <p className="saved-filters-empty">Сохранённых фильтров нет</p>}
                    <form className="saved-filter-form" onSubmit={saveCurrentFilter}>
                      <input aria-label="Название фильтра" placeholder="Название фильтра" maxLength={40}
                        value={filterName} onChange={(event) => setFilterName(event.target.value)} />
                      <button type="submit" disabled={savingFilter || !filterName.trim()}>Сохранить</button>
                    </form>
                  </div>
                </div>
              </details>
              <div className="local-selection" role="group" aria-label="Выбор аккаунтов для локальных операций">
                <div className="selection-tools">
                  <button type="button" disabled={allVisibleMarked || !visible.length || busy} onClick={selectVisible}>
                    Выбрать все видимые ({visible.length})
                  </button>
                  {selectedProfiles.length > 0 && (
                    <button type="button" disabled={Boolean(localJob)} onClick={clearSelection}>Снять выбор</button>
                  )}
                </div>
                {selectedProfiles.length > 0 && (
                  <div className="bulk-actions">
                    <p className="selection-count" role="status">
                      Выбрано: {selectedProfiles.length}
                      {hiddenSelectedCount > 0 && ` · скрыто фильтром: ${hiddenSelectedCount}`}
                    </p>
                    <div className="bulk-buttons">
                      <button type="button" disabled={Boolean(localJob) || busy}
                        onClick={() => void runLocal("Избранное", { favorite: true })}>
                        <Star aria-hidden="true" />В избранное
                      </button>
                      <button type="button" disabled={Boolean(localJob) || busy}
                        onClick={() => void runLocal("Без избранного", { favorite: false })}>
                        Убрать из избранного
                      </button>
                      <form className="bulk-tag-form" onSubmit={(event) => {
                        event.preventDefault();
                        applySelectedTag(true);
                      }}>
                        <input aria-label="Тег для выбранных аккаунтов" placeholder="Тег" maxLength={TAG_MAX_LENGTH}
                          value={bulkTagInput} disabled={Boolean(localJob) || busy}
                          onChange={(event) => setBulkTagInput(event.target.value)} />
                        <button type="submit" disabled={Boolean(localJob) || busy || !bulkTagInput.trim()}>Добавить тег</button>
                        <button type="button" disabled={Boolean(localJob) || busy || !bulkTagInput.trim()}
                          onClick={() => applySelectedTag(false)}>Убрать тег</button>
                      </form>
                      <button type="button" className="danger-action" disabled={Boolean(localJob) || busy}
                        onClick={() => modal("remove-selected")}>
                        <Trash2 aria-hidden="true" />Удалить выбранные ({selectedProfiles.length})
                      </button>
                    </div>
                  </div>
                )}
                {localJob && (
                  <div className="local-progress" role="status" aria-live="polite">
                    <p>{localJob.label}: {localJob.done} из {localJob.total}</p>
                    <progress max={localJob.total} value={localJob.done} aria-label="Прогресс локальной операции" />
                    <button type="button" onClick={cancelLocal}>Отменить</button>
                  </div>
                )}
                {localResult && <p className="local-result" role="status">{localResult}</p>}
              </div>
              {pauseNotice}
              <AccountRefresh refresh={refresh} selected={checkedIds} list={list} blocked={Boolean(pause)}
                onGroupExport={desktop ? openGroupExport : null} />
              <nav ref={nav} aria-label="Аккаунты" onKeyDown={navigate}>
                {!visible.length && (
                  <p>{activeFolderFilter === "none" ? "Нет аккаунтов без папки"
                    : activeFolderFilter !== "all" ? "В папке пока нет аккаунтов"
                      : "Ничего не найдено"}</p>
                )}
                {visible.map((u, index) => (
                  <div className="account-list-row" key={u.id} data-inactive={isInactive(u)}>
                    <input type="checkbox" className="refresh-account-select" checked={marked.has(u.id)}
                      aria-label={`Выбрать ${u.name || u.id}`} onChange={(event) => {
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
                        {isInactive(u) ? <em className="inactive-label">Сессия неактивна</em> : <em><Username user={u} /></em>}
                      </span>
                      {id === u.id && !isInactive(u) && <Check aria-hidden="true" />}
                    </button>
                    {isInactive(u) && (
                      <button type="button" className="quick-remove" disabled={busy}
                        aria-label={`Удалить ${u.name || u.id}`} title={u.sessionHealth?.reason}
                        onClick={() => remove(u.id)}><X aria-hidden="true" /></button>
                    )}
                  </div>
                ))}
              </nav>
              <button className="add" onClick={() => modal("add")}>
                <Plus />
                Добавить аккаунт
              </button>
            </aside>
            {user ? <section key={id}>
              <button
                className="remove"
                aria-label="Убрать из списка"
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
                  aria-label={user.favorite ? "Убрать из избранного" : "Добавить в избранное"}
                  title={user.favorite ? "Убрать из избранного" : "Добавить в избранное"}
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
                  title="Скопировать ID"
                  onClick={() => copyProfileValue(id, "ID скопирован")}
                >
                  ID <b>{id}</b>
                  <Copy />
                </button>
                <div className="account-tags" role="group" aria-label="Теги аккаунта">
                  {(Array.isArray(user.tags) ? user.tags : []).map((tag) => (
                    <span className="account-tag" key={tag}>
                      <Tag aria-hidden="true" />{tag}
                      <button type="button" disabled={savingTags} aria-label={`Убрать тег ${tag}`} title="Убрать тег"
                        onClick={() => removeTag(tag)}><X aria-hidden="true" /></button>
                    </span>
                  ))}
                  <form className="tag-form" onSubmit={addTag}>
                    <input aria-label="Новый тег" placeholder="Тег" maxLength={TAG_MAX_LENGTH} value={tagInput}
                      onChange={(event) => setTagInput(event.target.value)} />
                    <button type="submit" disabled={savingTags || !tagInput.trim()}
                      aria-label="Добавить тег" title="Добавить тег"><Plus aria-hidden="true" /></button>
                  </form>
                </div>
              </div>
              <div className="account-tabs segmented" role="group" lang={locale} aria-label={loginText.group}>
                <button type="button" aria-pressed={tab === "profile"} onClick={() => setCodesFor(null)}>{loginText.profile}</button>
                <button type="button" aria-pressed={tab === "codes"} onClick={() => setCodesFor(id)}>{loginText.tab}</button>
              </div>
              <div className="account-panels">
                <div className="account-panel" inert={tab !== "profile"}>
                  <div className="account-refresh-profile">
                    <button type="button" disabled={refresh.busy || Boolean(pause)}
                      onClick={() => refresh.start({ ids: [id] })}>Обновить сейчас</button>
                    {lastSuccess != null && <small>
                      Проверен {new Date(lastSuccess).toLocaleString("ru-RU")}
                    </small>}
                  </div>
                  {user.sessionHealth?.reason && (
                    <div className="account-health" data-inactive={isInactive(user)}>
                      <CircleAlert aria-hidden="true" />
                      <span>{user.sessionHealth.reason}{user.sessionHealth.code && <small>{user.sessionHealth.code}</small>}</span>
                    </div>
                  )}
                  <dl className="account-details">
                    <div className="account-phone-row">
                      <dt><Phone aria-hidden="true" />Номер</dt>
                      <dd>
                        {user.phone ? (
                          <button className="account-phone" type="button" title="Скопировать номер"
                            aria-label={`Скопировать номер ${user.phone}`}
                            onClick={() => copyProfileValue(/** @type {string} */ (user.phone), "Номер скопирован")}>
                            <PhoneFlag phone={user.phone} />
                            {user.phone}
                            <Copy aria-hidden="true" />
                          </button>
                        ) : "Недоступен"}
                      </dd>
                    </div>
                    <div>
                      <dt><Shield aria-hidden="true" />2FA</dt>
                      <dd className="two-factor-status" data-enabled={user.twoFactor ?? undefined}>
                        {user.twoFactor == null ? "Недоступно" : user.twoFactor ? "Включена" : "Выключена"}
                      </dd>
                    </div>
                    <div>
                      <dt><Star className="balance-star" aria-hidden="true" />Telegram Stars</dt>
                      <dd>{formatStars(user.stars)}</dd>
                    </div>
                    <div className="account-folder-row">
                      <dt><Folder aria-hidden="true" />Папка</dt>
                      <dd>
                        <select className="account-folder-select" aria-label="Папка аккаунта"
                          value={folders.some((folder) => folder.id === user.folderId) ? user.folderId : ""}
                          disabled={movingFolder}
                          onChange={(event) => changeAccountFolder(event.target.value || null)}>
                          <option value="">Без папки</option>
                          {folders.map((folder) => (
                            <option key={folder.id} value={folder.id}>{folder.name}</option>
                          ))}
                        </select>
                      </dd>
                    </div>
                    {!isInactive(user) && <PremiumDetails user={user} onProfileChange={changeProfile} />}
                  </dl>
                  <AccountNote key={id} account={user} onSaved={(notes) => {
                    changeProfile(id, "notes", notes);
                    toast("Заметка сохранена");
                  }} onError={toast} />
                  {desktop && (
                    <>
                      <div className="account-backups" role="group" aria-label="Экспорт для другого клиента">
                        <button disabled={Boolean(backup)} title="Файл .session для Telethon или Pyrogram даёт доступ к аккаунту"
                          onClick={() => exportAccount("session")}>
                          <FileKey aria-hidden="true" />{backup === "session" ? "Подготовка…" : "Экспорт .session"}
                        </button>
                        <button disabled={Boolean(backup)} title="Архив tdata для Telegram Desktop даёт доступ к аккаунту"
                          onClick={() => exportAccount("tdata")}>
                          <FolderArchive aria-hidden="true" />{backup === "tdata" ? "Подготовка…" : "Экспорт tdata"}
                        </button>
                      </div>
                      <p className="account-backup-help">Экспорт действующей авторизации для другого клиента. Подключайтесь из одного клиента за раз.</p>
                    </>
                  )}
                </div>
                <div className="account-panel account-panel-codes" inert={tab !== "codes"}>
                  {tab === "codes" && <LoginMessages key={id} accountId={id} locale={locale} pause={pause} inactive={isInactive(user)} />}
                </div>
              </div>
            </section> : <section><p>{activeFolderFilter === "none" ? "Нет аккаунтов без папки."
              : activeFolderFilter !== "all" ? "В этой папке пока нет аккаунтов."
                : premiumOnly ? "Нет подходящих аккаунтов с Premium." : "Аккаунты не найдены."}</p></section>}
          </div>
        )}
        {dragging && (
          <div className="window-drop-overlay" aria-hidden="true">
            <UploadCloud />
            <span>Отпустите, чтобы добавить аккаунты</span>
          </div>
        )}
      </main>
      <dialog ref={dialog} aria-labelledby="account-dialog-title"
        className={mode === "add" ? "add-dialog" : mode === "diagnostics" ? "diagnostics-dialog" : undefined}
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
          aria-label="Закрыть"
          disabled={busy}
          onClick={() => dialog.current.close()}
        >
          <X />
        </button>
        {mode === "remove" || mode === "remove-inactive" || mode === "remove-selected" ? (
          <div className="confirm-dialog">
            <h2 id="account-dialog-title">
              {mode === "remove-inactive" ? "Удалить неактивные сессии?"
                : mode === "remove-selected" ? "Удалить выбранные аккаунты?" : "Удалить профиль?"}
            </h2>
            {dialogResult ? (
              <>
                <p role="status">{dialogResult}</p>
                <div className="dialog-actions single-action">
                  <button type="button" onClick={() => dialog.current.close()}>Закрыть</button>
                </div>
              </>
            ) : mode === "remove" ? (
              <>
                <p>Профиль {removeTarget?.name || removeTarget?.id} и его сессия будут удалены из Plane.
                  Восстановить удалённые данные будет нельзя.</p>
                {dialogError && <p className="form-error" role="alert">{dialogError}</p>}
                <div className="dialog-actions">
                  <button type="button" disabled={busy} onClick={() => dialog.current.close()} autoFocus>Отмена</button>
                  <button className="danger-action" type="button" disabled={busy || !removeTarget}
                    onClick={() => remove()}>{busy ? "Удаление…" : "Удалить"}</button>
                </div>
              </>
            ) : mode === "remove-inactive" ? (
              <>
                <p>Из Plane будут удалены неактивные сессии и их профили ({inactiveTargets?.length ?? 0}).
                  Восстановить их будет нельзя.</p>
                {inactiveTargets?.length > 0 && (
                  <ul className="confirm-list" aria-label="Подтверждаемый состав">
                    {inactiveTargets.map((target) => <li key={target.id}>{target.name}</li>)}
                  </ul>
                )}
                {inactiveStale && (
                  <div className="dialog-warning" role="alert">
                    <p>Состав неактивных аккаунтов изменился. Проверьте новый список и подтвердите удаление снова.</p>
                    <button type="button" disabled={busy} onClick={() => setInactiveTargets(inactiveSnapshot(list))}>
                      Обновить состав
                    </button>
                  </div>
                )}
                {dialogError && <p className="form-error" role="alert">{dialogError}</p>}
                <div className="dialog-actions">
                  <button type="button" disabled={busy} onClick={() => dialog.current.close()} autoFocus>Отмена</button>
                  <button className="danger-action" type="button" disabled={busy || inactiveStale || !inactiveTargets?.length}
                    onClick={() => remove()}>{busy ? "Удаление…" : "Удалить"}</button>
                </div>
              </>
            ) : (
              <>
                <p>Будут удалены выбранные профили и их сессии ({selectedTargets?.length ?? 0}).
                  Скрыто фильтром: {selectedTargets?.filter((target) => target.hidden).length ?? 0}.
                  Сессии и профили будут удалены из Plane без возможности восстановления.</p>
                <ul className="confirm-list" aria-label="Состав выбранных аккаунтов">
                  {selectedTargets?.map((target) => (
                    <li key={target.id}>{target.name}{target.hidden ? " · скрыт фильтром" : ""}</li>
                  ))}
                </ul>
                {dialogError && <p className="form-error" role="alert">{dialogError}</p>}
                <div className="dialog-actions">
                  <button type="button" disabled={busy} onClick={() => dialog.current.close()} autoFocus>Отмена</button>
                  <button className="danger-action" type="button" disabled={busy || !selectedTargets?.length}
                    onClick={() => remove()}>{busy ? "Удаление…" : "Удалить выбранные"}</button>
                </div>
              </>
            )}
          </div>
        ) : mode === "add" && (
          <AddAccount initialFiles={initialFiles} onDropHandled={() => setInitialFiles(null)} busy={busy} setBusy={setBusy} onAdded={added} />
        )}
        {mode === "folders" && (
          <div className="folders-dialog">
            <h2 id="account-dialog-title">Папки</h2>
            <p className="account-help">Папки и заметки хранятся в Plane локально и не отправляются в Telegram.</p>
            <form className="folder-create" onSubmit={addFolder}>
              <input aria-label="Название новой папки" placeholder="Название папки" maxLength={60}
                value={folderName} disabled={folderBusy}
                onChange={(event) => {
                  setFolderName(event.target.value);
                  setFolderError("");
                }} />
              <button type="submit" className="folder-submit" disabled={folderBusy || !folderName.trim()}>
                Создать
              </button>
            </form>
            {folderError && <p className="form-error" role="alert">{folderError}</p>}
            {folders.length ? (
              <ul className="folder-list">
                {folders.map((folder) => (
                  <li key={folder.id}>
                    {renaming?.id === folder.id ? (
                      <form className="folder-rename" onSubmit={saveFolderRename}>
                        <input aria-label={`Новое название папки ${folder.name}`} maxLength={60} autoFocus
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
                        <button type="submit" aria-label="Сохранить название"
                          disabled={folderBusy || !renaming.name.trim()}>
                          <Check aria-hidden="true" />
                        </button>
                        <button type="button" aria-label="Отмена" disabled={folderBusy}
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
                        <button type="button" aria-label={`Переименовать папку ${folder.name}`}
                          title="Переименовать" disabled={folderBusy}
                          onClick={() => {
                            setRenaming({ id: folder.id, name: folder.name });
                            setFolderError("");
                          }}>
                          <Pencil aria-hidden="true" />
                        </button>
                        <button type="button" aria-label={`Удалить папку ${folder.name}`}
                          title="Удалить" disabled={folderBusy}
                          onClick={() => removeFolder(folder.id)}>
                          <Trash2 aria-hidden="true" />
                        </button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            ) : <p className="folders-empty">Папок пока нет</p>}
          </div>
        )}
        {mode === "settings" && (
          <>
            <h2 id="account-dialog-title">{settingsLabel}</h2>
            {configured && (
              <div className="settings-api-section">
                <ApiSettings onBusy={setBusy} onSaved={() => {
                  dialog.current.close();
                  toast("Настройки сохранены");
                }} />
              </div>
            )}
            <AppearanceSettings locale={locale} onBusy={setBusy} />
          </>
        )}
        {mode === "diagnostics" && (
          <>
            <h2 id="account-dialog-title">Журнал диагностики</h2>
            <DiagnosticsPanel />
          </>
        )}
        {mode === "backup" && (
          <>
            <h2 id="account-dialog-title">Резервные копии Plane</h2>
            <PlaneBackup onBusy={setBusy} />
          </>
        )}
        {mode === "export-selected" && (
          <>
            <h2 id="account-dialog-title">Архив выбранных профилей</h2>
            <GroupExport profiles={groupSelection ?? []} onBusy={setBusy} />
          </>
        )}
        <div role="status">{note}</div>
      </dialog>
      {note && (!mode || !dialog.current?.open) && <output>{note}</output>}
    </>
  );
}
