import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Send } from "lucide-react";
import { failureMessage } from "./i18n.js";
import { PhoneFlag } from "./PhoneFlag.jsx";
import { BackupImport } from "./BackupImport.jsx";
import { post } from "./profiles.js";

/** @typedef {{ file: File, path: string }} BackupFile */
/** @typedef {{ id: string, stage: string, delivery?: string }} PhoneFlow */
/** @typedef {{ message?: string, status?: number, code?: string }} UiFailure */

const deliveryKeys = ["app", "email", "call", "sms", "sms_word", "sms_phrase", "fragment"];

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
  const { t } = useTranslation();
  const [method, setMethod] = useState(initialFiles ? "backups" : "phone");
  const [phone, setPhone] = useState("");
  const [flow, setFlow] = useState(/** @type {PhoneFlow | null} */ (null));
  const [value, setValue] = useState("");
  const [error, setError] = useState(/** @type {unknown} */ (null));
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
      setError(null);
    }
  }, [initialFiles, method]);

  /** @param {import("react").FormEvent<HTMLFormElement>} event */
  async function submit(event) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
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
      if (details.status === 410 || details.code === "CODE_EXPIRED") resetFlow();
      setError(failure);
    } finally {
      setBusy(false);
      submitting.current = false;
    }
  }

  const password = flow?.stage === "password";
  const action = flow ? t("add.confirm") : t("add.getCode");
  const delivery = deliveryKeys.includes(flow?.delivery) ? t(`add.delivery.${flow.delivery}`) : t("add.delivery.fallback");
  return (
    <>
      <h2 id="account-dialog-title">{t("accounts.add")}</h2>
      <div className="methods segmented" role="group" aria-label={t("add.methodGroup")}>
        {["phone", "backups"].map((id) => (
          <button key={id} type="button" aria-pressed={method === id} disabled={busy}
            onClick={() => {
              if (method === id) return;
              resetFlow();
              setMethod(id);
              setError(null);
            }}
          >
            {id === "phone" ? t("add.methodPhone") : t("add.methodBackups")}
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
              <span>{t("add.phoneLabel")}</span>
              <span className="phone-field">
                <PhoneFlag phone={phone} />
                <input type="tel" placeholder="+7 999 123-45-67" autoComplete="tel"
                  required maxLength={24} value={phone} onChange={(event) => setPhone(event.target.value)} />
              </span>
            </label>
          )}
          {flow && (
            <label className="account-field">
              <span>{password ? t("add.passwordLabel") : t("add.codeLabel")}</span>
              {!password && <span className="account-help">{delivery}</span>}
              <input key={flow.stage} ref={verification} type={password ? "password" : "text"}
                inputMode={password || ["sms_word", "sms_phrase"].includes(flow.delivery ?? "") ? "text" : "numeric"}
                autoComplete="off"
                required maxLength={password ? 256 : 80} value={value}
                onChange={(event) => setValue(event.target.value)} />
            </label>
          )}
        </fieldset>
        {error && <p className="form-error" role="alert">{failureMessage(error, t)}</p>}
        <button className="primary" type="submit" disabled={busy}>
          {!busy && <Send />}
          {busy ? t("add.wait") : action}
        </button>
        {flow && (
          <button className="change-phone" type="button" disabled={busy} onClick={() => {
            setError(null);
            resetFlow();
          }}>
            {t("add.changePhone")}
          </button>
        )}
      </form>
      )}
    </>
  );
}
