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
} from "lucide-react";
import "@fontsource-variable/manrope";
import "./style.css";
import { AddAccount } from "./AddAccount.jsx";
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

function formatStars(balance) {
  if (!balance) return "Недоступно";
  const total = BigInt(balance.amount) * 1_000_000_000n + BigInt(balance.nanos);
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
export function Accounts({ configured }) {
  const [list, set] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [backup, setBackup] = useState(null);
  const [query, search] = useState("");
  const [tab, setTab] = useState("profile");
  const term = query.trim().toLowerCase();
  const visible = list.filter((u) =>
    [u.name, u.username && "@" + u.username, u.id].some((x) => x.toLowerCase().includes(term)),
  );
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
  const user = list.find((u) => u.id === selected) || list[0];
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
    };
  }, []);
  function modal(m) {
    say("");
    show(m);
    dialog.current.showModal();
  }
  async function added({ profiles, skipped }) {
    const ids = new Set(profiles.map((profile) => profile.id));
    set((rows) => [...profiles, ...rows.filter((row) => !ids.has(row.id))]);
    select(profiles[0].id);
    search("");
    dialog.current.close();
    if (skipped) toast("Не удалось добавить часть аккаунтов (" + skipped + ").");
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
      <main className="plane-window" aria-busy={loading}>
        <header className="plane-header">
          <strong>
            <Send fill="white" aria-hidden="true" />
            Plane
          </strong>
        </header>
        {loading ? (
          <div className="welcome">
            <p>Загрузка аккаунтов…</p>
          </div>
        ) : !user ? (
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
              <nav ref={nav} aria-label="Аккаунты" onKeyDown={navigate}>
                {!visible.length && <p>Ничего не найдено</p>}
                {visible.map((u) => (
                  <button
                    key={u.id}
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
            <section key={id}>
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
            </section>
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
          <AddAccount configured={configured} busy={busy} setBusy={setBusy} onAdded={added} />
        )}
        <div role="status">{note}</div>
      </dialog>
      {note && (!mode || !dialog.current?.open) && <output>{note}</output>}
    </>
  );
}
