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
  ArrowDownWideNarrow,
  KeyRound,
  Settings,
  UploadCloud,
  Ghost,
  CircleAlert,
} from "lucide-react";
import "@fontsource-variable/manrope";
import "./style.css";
import { AddAccount } from "./AddAccount.jsx";
import { AccountRefresh, TelegramPause, useAccountRefresh } from "./AccountRefresh.jsx";
import { ApiSettings } from "./ApiSettings.jsx";
import { droppedBackups } from "./backup-files.js";
import { compareStars, formatStars } from "./catalog-values.js";
import { languages, validLanguage } from "./language.js";
import { loginEventText } from "./login-event-text.js";
import { LoginMessages } from "./LoginMessages.jsx";
import { PhoneFlag } from "./PhoneFlag.jsx";
import { PremiumDetails } from "./PremiumDetails.jsx";
import { WindowControls } from "./WindowControls.jsx";
import {
  deleteInactiveAccount, deleteInactiveAccounts, deleteProfile, deleteProfiles, downloadBackup,
  listProfiles, post, updateAccountLocal,
} from "./profiles.js";
import {
  inactiveSnapshot, localBatchSummary, mergeProfiles, runLocalBatch, sameConfirmation, selectionSnapshot,
} from "./local-accounts.js";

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
const hasFiles = (event) => Array.from(event.dataTransfer?.types || []).includes("Files");
const isInactive = (profile) => profile?.sessionHealth?.state === "inactive";
const removalSummary = ({ removed, skipped }, note, targets = []) => {
  const names = new Map(targets.map(({ id, name }) => [id, name || id]));
  return `Удалено: ${removed.length}. Пропущено: ${skipped.length} (${note}): ${skipped
    .map(({ id }) => names.get(id) || id).join(", ")}.`;
};

function PlaneBrand() {
  return (
    <strong className="plane-brand">
      <span className="brand-icon"><Send fill="currentColor" aria-hidden="true" /></span>
      Plane
    </strong>
  );
}
function Avatar({ user }) {
  const [failed, fail] = useState(null);
  if (isInactive(user)) return <span className="avatar avatar-inactive"><Ghost aria-hidden="true" /></span>;
  const initials = user.name?.trim().split(/\s+/).slice(0, 2).map((part) => Array.from(part)[0]).join("").toUpperCase();
  return (
    <span className="avatar">
      {user.photo && failed !== user.photo ? (
        <img
          loading="lazy"
          src={user.photo}
          referrerPolicy="no-referrer"
          onError={() => fail(user.photo)}
          alt=""
        />
      ) : initials ? <span aria-hidden="true">{initials}</span> : <UserRound aria-hidden="true" />}
    </span>
  );
}
export function Accounts({ configured: initialConfigured, pause, initialLocale, onPauseAcknowledged }) {
  const desktop = Boolean(window.planeDesktop);
  const [locale, setLocale] = useState(validLanguage(initialLocale) ? initialLocale : "ru");
  const [savingLanguage, setSavingLanguage] = useState(false);
  const [configured, setConfigured] = useState(initialConfigured);
  const [list, set] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [backup, setBackup] = useState(null);
  const [query, search] = useState("");
  const [codesFor, setCodesFor] = useState(null);
  const [marked, setMarked] = useState(new Set());
  const [sort, setSort] = useState("recent");
  const [premiumOnly, setPremiumOnly] = useState(false);
  const [initialFiles, setInitialFiles] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [dialogDragging, setDialogDragging] = useState(false);
  const [importedRows, setImportedRows] = useState(null);
  const [removeTarget, setRemoveTarget] = useState(null);
  const [inactiveTargets, setInactiveTargets] = useState(null);
  const [selectedTargets, setSelectedTargets] = useState(null);
  const [dialogResult, setDialogResult] = useState(null);
  const [dialogError, setDialogError] = useState("");
  const [localJob, setLocalJob] = useState(null);
  const [localResult, setLocalResult] = useState("");
  const [tagInput, setTagInput] = useState("");
  const dragDepth = useRef(0);
  const animationTimer = useRef();
  const catalogueVersion = useRef(0);
  const localAbort = useRef(null);
  const term = query.trim().toLowerCase();
  const visible = list.filter((u) => (!premiumOnly || u.premium) &&
    [u.name, u.username && "@" + u.username, u.id].some((x) => (x || "").toLowerCase().includes(term)),
  );
  if (sort === "oldest") visible.reverse();
  if (sort === "az" || sort === "za") {
    const direction = sort === "az" ? 1 : -1;
    visible.sort((a, b) => direction * names.compare(a.name || a.username || a.id, b.name || b.username || b.id));
  }
  if (sort === "stars") visible.sort(compareStars);
  const nav = useRef();
  function navigate(e) {
    const buttons = Array.from(nav.current.querySelectorAll(".account-item"));
    const i = buttons.indexOf(e.target);
    const next = {
      ArrowDown: i + 1,
      ArrowUp: i - 1,
      Home: 0,
      End: buttons.length - 1,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    const button = buttons[Math.max(0, Math.min(next, buttons.length - 1))];
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: "nearest" });
    button?.click();
  }
  const [selected, select] = useState(null);
  const user = visible.find((u) => u.id === selected) || visible[0];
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
    const version = ++catalogueVersion.current;
    try {
      const rows = await listProfiles();
      if (version === catalogueVersion.current) set(rows);
    } catch {
      // Keep locally displayed profiles available when the service connection drops.
    }
  }, []);
  const refresh = useAccountRefresh(reload);
  const pauseNotice = <TelegramPause pause={pause} onAcknowledged={onPauseAcknowledged} />;
  const inactiveCount = list.filter(isInactive).length;
  const liveInactive = inactiveSnapshot(list);
  const changeProfile = useCallback((accountId, field, value) => {
    catalogueVersion.current++;
    set((rows) => rows.map((row) => row.id === accountId && row[field] !== value ? { ...row, [field]: value } : row));
  }, []);
  function applyLocalProfiles(profiles) {
    if (!profiles.length) return;
    catalogueVersion.current++;
    set((rows) => mergeProfiles(rows, profiles));
  }
  const [mode, show] = useState(""),
    dialog = useRef(),
    [note, say] = useState(""),
    timer = useRef();
  const inactiveStale = mode === "remove-inactive" && inactiveTargets !== null && !dialogResult &&
    !sameConfirmation(inactiveTargets, liveInactive);
  function toast(msg) {
    say(msg);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => say(""), 3500);
  }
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
    listProfiles().then((rows) => {
      if (active) set(rows);
    }).catch((error) => {
      if (active) toast(error.message);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => {
      active = false;
      localAbort.current?.abort();
      clearTimeout(timer.current);
      clearTimeout(animationTimer.current);
    };
  }, []);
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
  function added({ profiles, skipped }, keepOpen = false) {
    catalogueVersion.current++;
    const ids = new Set(profiles.map((profile) => profile.id));
    set((rows) => [...profiles, ...rows.filter((row) => !ids.has(row.id))]);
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
      toast(error.message);
    }
  }
  async function exportAccount(format) {
    setBackup(format);
    try {
      await downloadBackup(id, format);
    } catch (error) {
      toast(error.message);
    } finally {
      setBackup(null);
    }
  }
  function removeRows(removed) {
    if (!removed.length) return;
    catalogueVersion.current++;
    const ids = new Set(removed);
    set((rows) => rows.filter((row) => !ids.has(row.id)));
    select((current) => ids.has(current) ? null : current);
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
    const controller = new AbortController();
    localAbort.current = controller;
    setLocalResult("");
    setLocalJob({ label, done: 0, total: targets.length });
    try {
      const summary = await runLocalBatch(targets, async (target) => {
        const { profile } = await updateAccountLocal(target.id, target.version, changes);
        return profile;
      }, {
        signal: controller.signal,
        onProgress: (done, total) => setLocalJob((current) => current ? { ...current, done, total } : current),
      });
      applyLocalProfiles(summary.done.map(({ value }) => value));
      setLocalResult(localBatchSummary(summary));
    } catch (error) {
      setLocalResult(error?.message || "Не удалось выполнить локальную операцию.");
    } finally {
      localAbort.current = null;
      setLocalJob(null);
    }
  }
  function applySelectedTag(add) {
    const tag = tagInput.trim();
    if (!tag) {
      setLocalResult("Введите тег.");
      return;
    }
    if (tag.length > 40 || /[\u0000-\u001f\u007f]/.test(tag)) {
      setLocalResult("Тег должен быть одной строкой не длиннее 40 символов.");
      return;
    }
    setTagInput("");
    void runLocal(add ? "Добавление тега" : "Удаление тега", add ? { addTags: [tag] } : { removeTags: [tag] });
  }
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
  const language = languages.find((entry) => entry.locale === locale);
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
  const settings = (
    <div className="app-tools">
      <select className="app-language" lang={locale} aria-label={language.label} title={language.label} value={locale}
        onChange={changeLanguage} disabled={savingLanguage}>
        {languages.map((language) => <option key={language.locale} lang={language.locale} value={language.locale}>{language.name}</option>)}
      </select>
      {configured && (
        <button type="button" className="api-settings-button" aria-label="Настройки Telegram API"
          title="Настройки Telegram API" onClick={() => modal("settings")}><Settings aria-hidden="true" /></button>
      )}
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
                  <stop stopColor="white" />
                  <stop offset="1" stopColor="#989898" />
                </linearGradient>
              </defs>
              <path d="M9 61 151 9 52 79Z" fill="url(#wing)" />
              <path d="M52 79 151 9 67 119Z" fill="#777" />
              <path d="M67 119 73 86 109 88Z" fill="#444" />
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
                    nav.current.scrollTop = 0;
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
              <div className="account-list-controls">
                <label className="account-sort">
                  <ArrowDownWideNarrow aria-hidden="true" />
                  <select aria-label="Сортировка аккаунтов" value={sort} onChange={(event) => {
                    setSort(event.target.value);
                    nav.current.scrollTop = 0;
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
                    nav.current.scrollTop = 0;
                  }}><Star aria-hidden="true" />Premium</button>
              </div>
              <div className="local-selection" role="group" aria-label="Выбор аккаунтов для локальных операций">
                <div className="selection-tools">
                  <button type="button" disabled={allVisibleMarked || busy} onClick={selectVisible}>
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
                        <input aria-label="Тег для выбранных аккаунтов" placeholder="Тег" maxLength={40}
                          value={tagInput} disabled={Boolean(localJob) || busy}
                          onChange={(event) => setTagInput(event.target.value)} />
                        <button type="submit" disabled={Boolean(localJob) || busy || !tagInput.trim()}>Добавить тег</button>
                        <button type="button" disabled={Boolean(localJob) || busy || !tagInput.trim()}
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
              <AccountRefresh refresh={refresh} selected={checkedIds} list={list} blocked={Boolean(pause)} />
              <nav ref={nav} aria-label="Аккаунты" onKeyDown={navigate}>
                {!visible.length && <p>Ничего не найдено</p>}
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
                      style={importedRows?.has(u.id) ? { "--arrival-delay": `${Math.min(index, 7) * 45}ms` } : undefined}
                      aria-pressed={id === u.id}
                      onClick={() => { if (id !== u.id) setCodesFor(null); select(u.id); }}
                    >
                      <Avatar user={u} />
                      <span className="label">
                        {u.name || u.id}
                        {isInactive(u) ? <em className="inactive-label">Сессия неактивна</em> : <em><Username user={u} /></em>}
                      </span>
                      {id === u.id && !isInactive(u) && <Check aria-hidden="true" />}
                    </button>
                    {isInactive(u) && (
                      <button type="button" className="quick-remove" disabled={busy}
                        aria-label={`Удалить ${u.name || u.id}`} title={u.sessionHealth.reason}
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
              <h2>{user.name || user.id}</h2>
              {(user.username || user.premium) && <Username user={user} />}
              <button
                className="id"
                title="Скопировать ID"
                onClick={() => copyProfileValue(id, "ID скопирован")}
              >
                ID <b>{id}</b>
                <Copy />
              </button>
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
                            onClick={() => copyProfileValue(user.phone, "Номер скопирован")}>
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
                    {!isInactive(user) && <PremiumDetails user={user} onProfileChange={changeProfile} />}
                  </dl>
                  <div className="account-backups" role="group" aria-label="Резервные копии">
                    <button disabled={Boolean(backup)} onClick={() => exportAccount("session")}>
                      <FileKey aria-hidden="true" />{backup === "session" ? "Подготовка…" : "Скачать .session"}
                    </button>
                    <button disabled={Boolean(backup)} onClick={() => exportAccount("tdata")}>
                      <FolderArchive aria-hidden="true" />{backup === "tdata" ? "Подготовка…" : "Скачать tdata"}
                    </button>
                  </div>
                </div>
                <div className="account-panel account-panel-codes" inert={tab !== "codes"}>
                  {tab === "codes" && <LoginMessages key={id} accountId={id} locale={locale} pause={pause} inactive={isInactive(user)} />}
                </div>
              </div>
            </section> : <section><p>{premiumOnly ? "Нет подходящих аккаунтов с Premium." : "Аккаунты не найдены."}</p></section>}
          </div>
        )}
        {dragging && (
          <div className="window-drop-overlay" aria-hidden="true">
            <UploadCloud />
            <span>Отпустите, чтобы добавить аккаунты</span>
          </div>
        )}
      </main>
      <dialog ref={dialog} aria-labelledby="account-dialog-title" className={mode === "add" ? "add-dialog" : undefined}
        data-dragging={dialogDragging}
        onDragOver={(event) => {
          if (!hasFiles(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = mode === "add" && !busy ? "copy" : "none";
          setDialogDragging(mode === "add" && !busy);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setDialogDragging(false);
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
          setDialogError("");
          setDialogResult(null);
          setRemoveTarget(null);
          setInactiveTargets(null);
          setSelectedTargets(null);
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
        {mode === "settings" && (
          <>
            <h2 id="account-dialog-title">Настройки Telegram API</h2>
            <ApiSettings onBusy={setBusy} onSaved={() => {
              dialog.current.close();
              toast("Настройки сохранены");
            }} />
          </>
        )}
        <div role="status">{note}</div>
      </dialog>
      {note && (!mode || !dialog.current?.open) && <output>{note}</output>}
    </>
  );
}
