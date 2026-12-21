import React, { useEffect, useState, useRef } from "react";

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
} from "lucide-react";
import "@fontsource-variable/manrope";
import "./style.css";
import { AddAccount } from "./AddAccount.jsx";
import { ApiSettings } from "./ApiSettings.jsx";
import { droppedBackups } from "./backup-files.js";
import { LoginMessages } from "./LoginMessages.jsx";
import { PhoneFlag } from "./PhoneFlag.jsx";
import { deleteProfile, downloadBackup, listProfiles } from "./profiles.js";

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
const hasFiles = (event) => Array.from(event.dataTransfer.types).includes("Files");

function starsValue(balance) {
  return BigInt(balance.amount) * 1_000_000_000n + BigInt(balance.nanos);
}

function compareStars(first, second) {
  if (!first.stars || !second.stars) return Number(Boolean(second.stars)) - Number(Boolean(first.stars));
  const delta = starsValue(second.stars) - starsValue(first.stars);
  return delta > 0n ? 1 : delta < 0n ? -1 : 0;
}

function formatStars(balance) {
  if (!balance) return "Недоступно";
  const total = starsValue(balance);
  const absolute = total < 0n ? -total : total;
  const whole = (absolute / 1_000_000_000n).toLocaleString("ru-RU");
  const fraction = String(absolute % 1_000_000_000n).padStart(9, "0").replace(/0+$/, "");
  return (total < 0n ? "−" : "") + whole + (fraction ? "," + fraction : "");
}

function Silk() {
  return (
    <svg
      className="silk"
      viewBox="0 0 1440 900"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {Array.from({ length: 210 }, (_, i) => {
        const t = i / 210;
        return (
          <path
            key={i}
            d={`M-50 ${190 + 570 * t} C280 ${140 + 740 * t} 410 ${1000 - 110 * t} 850 ${590 - 180 * t} S1220 ${100 + 540 * t} 1500 ${170 + 490 * t}`}
            fill="none"
            stroke="white"
            opacity={0.035 + 0.45 * Math.pow(1 - t, 6) + 0.13 * Math.pow(t, 6)}
            strokeWidth=".85"
          />
        );
      })}
    </svg>
  );
}
function Avatar({ user }) {
  const [failed, fail] = useState(null);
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
      ) : (
        <UserRound aria-hidden="true" />
      )}
    </span>
  );
}
export function Accounts({ configured: initialConfigured }) {
  const [configured, setConfigured] = useState(initialConfigured);
  const [list, set] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [backup, setBackup] = useState(null);
  const [query, search] = useState("");
  const [tab, setTab] = useState("profile");
  const [sort, setSort] = useState("recent");
  const [premiumOnly, setPremiumOnly] = useState(false);
  const [initialFiles, setInitialFiles] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [importedRows, setImportedRows] = useState(null);
  const dragDepth = useRef(0);
  const animationTimer = useRef();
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
    const buttons = Array.from(nav.current.querySelectorAll("button"));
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
  const [mode, show] = useState(""),
    dialog = useRef(),
    [note, say] = useState(""),
    timer = useRef();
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
      clearTimeout(timer.current);
      clearTimeout(animationTimer.current);
    };
  }, []);
  function modal(m, files = null) {
    say("");
    setInitialFiles(files);
    show(m);
    dialog.current.showModal();
  }
  function added({ profiles, skipped }, keepOpen = false) {
    const ids = new Set(profiles.map((profile) => profile.id));
    set((rows) => [...profiles, ...rows.filter((row) => !ids.has(row.id))]);
    select(profiles[0].id);
    setTab("profile");
    if (!profiles[0].premium) setPremiumOnly(false);
    search("");
    setImportedRows(ids);
    clearTimeout(animationTimer.current);
    animationTimer.current = setTimeout(() => setImportedRows(null), 1200);
    if (keepOpen) return;
    dialog.current.close();
    toast(skipped ? `Добавлено: ${profiles.length}. Пропущено: ${skipped}.` : `Добавлено: ${profiles.length}`);
  }
  async function dropOnWindow(event) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    if (!configured || busy || dialog.current.open) return;
    try {
      const files = await droppedBackups(event.dataTransfer);
      if (!files.length) throw new Error("Перетащите .session, ZIP или папку tdata.");
      if (!dialog.current.open) modal("add", files);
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
  async function remove() {
    setBusy(true);
    try {
      await deleteProfile(id);
      const rows = list.filter((row) => row.id !== id);
      set(rows);
      select(rows[Math.min(list.indexOf(user), rows.length - 1)]?.id || null);
      search("");
      dialog.current.close();
    } catch (error) {
      toast(error.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Silk />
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
        onDrop={dropOnWindow}>
        <header className="plane-header">
          <strong>
            <Send fill="white" aria-hidden="true" />
            Plane
          </strong>
          {configured && (
            <button type="button" className="api-settings-button" aria-label="Настройки Telegram API"
              onClick={() => modal("settings")}><Settings aria-hidden="true" /></button>
          )}
        </header>
        {!configured ? (
          <div className="welcome api-welcome">
            <div className="setup-icon"><KeyRound aria-hidden="true" /></div>
            <h1>Подключить Telegram</h1>
            <ApiSettings onSaved={() => setConfigured(true)} />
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
              <h1>
                Аккаунты <small>{list.length}</small>
              </h1>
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
              <nav ref={nav} aria-label="Аккаунты" onKeyDown={navigate}>
                {!visible.length && <p>Ничего не найдено</p>}
                {visible.map((u, index) => (
                  <button
                    key={u.id}
                    className={importedRows?.has(u.id) ? "account-just-added" : undefined}
                    style={importedRows?.has(u.id) ? { "--arrival-delay": `${Math.min(index, 7) * 45}ms` } : undefined}
                    aria-pressed={id === u.id}
                    onClick={() => select(u.id)}
                  >
                    <Avatar user={u} />
                    <span className="label">
                      {u.name || u.id}
                      <em><Username user={u} /></em>
                    </span>
                    {id === u.id && <Check />}
                  </button>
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
              <div className="account-tabs" role="group" aria-label="Раздел аккаунта">
                <button type="button" aria-pressed={tab === "profile"} onClick={() => setTab("profile")}>Профиль</button>
                <button type="button" aria-pressed={tab === "codes"} onClick={() => setTab("codes")}>Коды входа</button>
              </div>
              <div className="account-panels">
                <div className="account-panel" inert={tab !== "profile"}>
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
                  <LoginMessages accountId={id} enabled={tab === "codes"} />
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
      <dialog ref={dialog} aria-labelledby="account-dialog-title"
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
        onClose={() => {
          show("");
          setBusy(false);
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
        {mode === "remove" ? (
          <>
            <h2 id="account-dialog-title">Убрать профиль?</h2>
            <p>Профиль {user?.name || id} и его сессия будут удалены из Plane.</p>
            <button
              className="primary"
              disabled={busy}
              onClick={remove}
            >
              Убрать
            </button>
          </>
        ) : mode === "add" && (
          <AddAccount initialFiles={initialFiles} busy={busy} setBusy={setBusy} onAdded={added} />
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
