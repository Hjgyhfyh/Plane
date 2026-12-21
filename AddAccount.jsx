import React, { useEffect, useRef, useState } from "react";
import { FileKey, FolderOpen, Send } from "lucide-react";
import { PhoneFlag } from "./PhoneFlag.jsx";

const methods = [
  { id: "phone", label: "По коду" },
  { id: "session", label: ".session" },
  { id: "tdata", label: "tdata" },
];
const deliveryText = {
  app: "Введите код из сообщения от Telegram.",
  email: "Введите код из письма Telegram.",
  call: "Введите код, который Telegram сообщит по телефону.",
  sms: "Введите код из SMS.",
  sms_word: "Введите слово из SMS.",
  sms_phrase: "Введите фразу из SMS.",
  fragment: "Введите код, полученный в Fragment.",
};
const desktopFile = /^(key_data|[a-f0-9]{16})[s01]$/i;

async function post(path, body) {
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

export function AddAccount({ configured, busy, setBusy, onAdded }) {
  const [method, setMethod] = useState("phone");
  const [phone, setPhone] = useState("");
  const [flow, setFlow] = useState(null);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [folder, setFolder] = useState("");
  const [sessionFile, setSessionFile] = useState(null);
  const [passcode, setPasscode] = useState("");
  const [result, setResult] = useState(null);
  const flowId = useRef(null);
  const submitting = useRef(false);
  const verification = useRef();

  function resetFlow() {
    const id = flowId.current;
    flowId.current = null;
    if (id) void post("phone/cancel", { id }).catch(() => {});
    setFlow(null);
    setValue("");
  }
  useEffect(() => () => {
    if (flowId.current) void post("phone/cancel", { id: flowId.current }).catch(() => {});
  }, []);
  useEffect(() => {
    if (flow) verification.current?.focus();
  }, [flow?.stage]);

  async function submit(event) {
    event.preventDefault();
    if (!configured || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      let response = result;
      if (!response && method === "session") {
        if (!sessionFile) throw new Error("Выберите файл .session.");
        const body = new FormData();
        body.set("session", sessionFile);
        response = await post("import/session", body);
      } else if (!response && method === "tdata") {
        const files = Array.from(event.currentTarget.elements.folder.files).filter((file) => {
          return file.webkitRelativePath.split("/").length === 2 && desktopFile.test(file.name);
        });
        if (!files.some((file) => /^key_data[s01]$/i.test(file.name))) {
          throw new Error("Выберите папку tdata с файлом key_datas.");
        }
        const body = new FormData();
        body.set("passcode", passcode);
        files.forEach((file) => body.append("files", file));
        response = await post("import/tdata", body);
      } else if (!response) {
        response = flow
          ? await post("phone/verify", { id: flow.id, value })
          : await post("phone/start", { phone: phone.replace(/[\s()-]/g, "") });
      }

      if (response.stage) {
        flowId.current = response.id;
        setFlow(response);
        setValue("");
      } else {
        flowId.current = null;
        setResult(response);
        await onAdded(response);
      }
    } catch (failure) {
      if (failure.status === 410) resetFlow();
      setError(failure instanceof TypeError ? "Не удалось связаться с Plane." : failure.message);
    } finally {
      setBusy(false);
      submitting.current = false;
    }
  }

  const password = flow?.stage === "password";
  const action = result ? "Сохранить профиль" : method !== "phone" ? "Добавить" : flow ? "Подтвердить" : "Получить код";
  return (
    <>
      <h2 id="account-dialog-title">Добавить аккаунт</h2>
      <div className="methods" role="group" aria-label="Способ добавления">
        {methods.map(({ id, label }) => (
          <button key={id} type="button" aria-pressed={method === id} disabled={busy || Boolean(result)}
            onClick={() => {
              if (method === id) return;
              resetFlow();
              setMethod(id);
              setSessionFile(null);
              setFolder("");
              setPasscode("");
              setError("");
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {!configured && (
        <p className="account-help">
          Укажите TELEGRAM_API_ID и TELEGRAM_API_HASH в файле .env и перезапустите Plane.
        </p>
      )}
      <form className="account-form" onSubmit={submit} aria-busy={busy}>
        <fieldset disabled={busy || Boolean(result)}>
          {method === "session" && (
            <label className="account-field">
              <span>Файл Telethon или Pyrogram</span>
              <span className="file-picker">
                <FileKey size={18} />
                <span>{sessionFile?.name || "Выбрать файл .session"}</span>
                <input type="file" accept=".session" required
                  onChange={(event) => setSessionFile(event.target.files[0] || null)} />
              </span>
            </label>
          )}
          {method === "tdata" && (
            <>
              <label className="account-field">
                <span>Папка Telegram Desktop</span>
                <span className="file-picker">
                  <FolderOpen size={18} />
                  <span>{folder || "Выбрать папку tdata"}</span>
                  <input type="file" name="folder" webkitdirectory="" required
                    onChange={(event) => setFolder(event.target.files[0]?.webkitRelativePath.split("/")[0] || "")} />
                </span>
              </label>
              <label className="account-field">
                <span>Локальный код-пароль, если задан</span>
                <input type="password" autoComplete="off" maxLength={256} value={passcode}
                  onChange={(event) => setPasscode(event.target.value)} />
              </label>
            </>
          )}
          {method === "phone" && !flow && (
            <label className="account-field">
              <span>Номер телефона</span>
              <span className="phone-field">
                <PhoneFlag phone={phone} />
                <input type="tel" placeholder="+7 999 123-45-67" autoComplete="tel"
                  required maxLength={24} value={phone} onChange={(event) => setPhone(event.target.value)} />
              </span>
            </label>
          )}
          {method === "phone" && flow && (
            <label className="account-field">
              <span>{password ? "Пароль двухэтапной проверки" : "Код подтверждения"}</span>
              {!password && <span className="account-help">{deliveryText[flow.delivery] || "Введите код, полученный от Telegram."}</span>}
              <input key={flow.stage} ref={verification} type={password ? "password" : "text"}
                inputMode={password || ["sms_word", "sms_phrase"].includes(flow.delivery) ? "text" : "numeric"}
                autoComplete={password ? "current-password" : "one-time-code"}
                required maxLength={password ? 256 : 80} value={value}
                onChange={(event) => setValue(event.target.value)} />
            </label>
          )}
        </fieldset>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="primary" type="submit" disabled={!configured || busy}>
          {method === "phone" && !busy && <Send />}
          {busy ? "Подождите…" : action}
        </button>
        {flow && !result && (
          <button className="change-phone" type="button" disabled={busy} onClick={() => {
            setError("");
            resetFlow();
          }}>
            Изменить номер
          </button>
        )}
      </form>
    </>
  );
}
