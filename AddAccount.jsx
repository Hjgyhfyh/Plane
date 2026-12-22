import React, { useEffect, useRef, useState } from "react";
import { Send } from "lucide-react";
import { PhoneFlag } from "./PhoneFlag.jsx";
import { BackupImport } from "./BackupImport.jsx";
import { post } from "./profiles.js";

/** @typedef {{ file: File, path: string }} BackupFile */
/** @typedef {{ id: string, stage: string, delivery?: keyof typeof deliveryText }} PhoneFlow */
/** @typedef {{ message?: string, status?: number }} UiFailure */

const methods = [
  { id: "phone", label: "По коду" },
  { id: "backups", label: "Файлы и папки" },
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
/**
 * @param {{
 *   initialFiles: BackupFile[] | null,
 *   onDropHandled: () => void,
 *   busy: boolean,
 *   setBusy: (busy: boolean) => void,
 *   onAdded: (result: any) => void,
 * }} props
 */
export function AddAccount({ initialFiles, onDropHandled, busy, setBusy, onAdded }) {
  const [method, setMethod] = useState(initialFiles ? "backups" : "phone");
  const [phone, setPhone] = useState("");
  const [flow, setFlow] = useState(/** @type {PhoneFlow | null} */ (null));
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const flowId = useRef(/** @type {string | null} */ (null));
  const submitting = useRef(false);
  const verification = useRef(null);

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
  useEffect(() => {
    if (initialFiles?.length && method === "phone") {
      resetFlow();
      setMethod("backups");
      setError("");
    }
  }, [initialFiles, method]);

  /** @param {import("react").FormEvent<HTMLFormElement>} event */
  async function submit(event) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      if (flow) setValue("");
      const response = flow
        ? await post("phone/verify", { id: flow.id, value })
        : await post("phone/start", { phone: phone.replace(/[\s()-]/g, "") });

      if (response.stage) {
        flowId.current = response.id;
        setFlow(response);
        setValue("");
      } else {
        flowId.current = null;
        onAdded(response);
      }
    } catch (failure) {
      const details = /** @type {UiFailure} */ (failure);
      if (details.status === 410) resetFlow();
      setError(failure instanceof TypeError ? "Не удалось связаться с Plane." : details.message ?? "");
    } finally {
      setBusy(false);
      submitting.current = false;
    }
  }

  const password = flow?.stage === "password";
  const action = flow ? "Подтвердить" : "Получить код";
  return (
    <>
      <h2 id="account-dialog-title">Добавить аккаунт</h2>
      <div className="methods segmented" role="group" aria-label="Способ добавления">
        {methods.map(({ id, label }) => (
          <button key={id} type="button" aria-pressed={method === id} disabled={busy}
            onClick={() => {
              if (method === id) return;
              resetFlow();
              setMethod(id);
              setError("");
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {method === "backups" ? (
        <BackupImport incomingFiles={initialFiles} onDropHandled={onDropHandled} busy={busy} setBusy={setBusy} onAdded={onAdded} />
      ) : (
      <form className="account-form" onSubmit={submit} aria-busy={busy}>
        <fieldset disabled={busy}>
          {!flow && (
            <label className="account-field">
              <span>Номер телефона</span>
              <span className="phone-field">
                <PhoneFlag phone={phone} />
                <input type="tel" placeholder="+7 999 123-45-67" autoComplete="tel"
                  required maxLength={24} value={phone} onChange={(event) => setPhone(event.target.value)} />
              </span>
            </label>
          )}
          {flow && (
            <label className="account-field">
              <span>{password ? "Пароль двухэтапной проверки" : "Код подтверждения"}</span>
              {!password && <span className="account-help">{(flow.delivery ? deliveryText[flow.delivery] : undefined) || "Введите код, полученный от Telegram."}</span>}
              <input key={flow.stage} ref={verification} type={password ? "password" : "text"}
                inputMode={password || ["sms_word", "sms_phrase"].includes(flow.delivery ?? "") ? "text" : "numeric"}
                autoComplete="off"
                required maxLength={password ? 256 : 80} value={value}
                onChange={(event) => setValue(event.target.value)} />
            </label>
          )}
        </fieldset>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="primary" type="submit" disabled={busy}>
          {!busy && <Send />}
          {busy ? "Подождите…" : action}
        </button>
        {flow && (
          <button className="change-phone" type="button" disabled={busy} onClick={() => {
            setError("");
            resetFlow();
          }}>
            Изменить номер
          </button>
        )}
      </form>
      )}
    </>
  );
}
