import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, FolderOpen, LoaderCircle, UploadCloud } from "lucide-react";
import { batchForm, selectedBackups } from "./backup-files.js";
import { codeMessage, failureMessage } from "./i18n.js";
import { post } from "./profiles.js";

/**
 * @typedef {{ file: File, path: string }} BackupFile
 * @typedef {{ added?: number, error?: string }} Feedback
 * @typedef {{ message?: string }} UiFailure
 */

/**
 * @param {{
 *   incomingFiles: BackupFile[] | null,
 *   onDropHandled: () => void,
 *   busy: boolean,
 *   setBusy: (busy: boolean) => void,
 *   onAdded: (result: any, keepOpen?: boolean) => void,
 * }} props
 */
export function BackupImport({ incomingFiles, onDropHandled, busy, setBusy, onAdded }) {
  const { t } = useTranslation();
  const [files, setFiles] = useState(/** @type {BackupFile[]} */ ([]));
  const [passcode, setPasscode] = useState("");
  const [feedback, setFeedback] = useState(/** @type {Feedback | null} */ (null));
  const submitting = useRef(false);
  const batch = useRef(0);
  const filePicker = useRef(null);

  /** @param {BackupFile[]} inputs @param {string} password */
  async function submit(inputs, password) {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setFeedback(null);
    setPasscode("");
    try {
      const result = await post("import/backups", batchForm(inputs, password));
      onAdded(result, Boolean(result.skipped));
      if (result.skipped) {
        const issues = result.issues?.map((issue) => codeMessage(issue, t)).filter(Boolean).join(" ");
        setFeedback({ added: result.profiles.length, error: issues || t("import.someSkipped") });
      }
    } catch (failure) {
      setFeedback({ error: failureMessage(failure, t) });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    if (incomingFiles?.length && !submitting.current) {
      const next = append(incomingFiles);
      onDropHandled();
      void submit(next, passcode);
    }
  }, [incomingFiles]);

  /** @param {BackupFile[]} incoming */
  function append(incoming) {
    if (!incoming.length) {
      setFeedback({ error: t("import.noFiles") });
      return files;
    }
    const group = ++batch.current;
    const next = [...files, ...incoming.map(({ file, path }) => ({ file, path: `${group}/${path}` }))];
    setFiles(next);
    setFeedback(null);
    return next;
  }

  /** @param {import("react").ChangeEvent<HTMLInputElement>} event */
  function pick(event) {
    if (!busy) append(selectedBackups(/** @type {FileList} */ (event.target.files)));
    event.target.value = "";
  }

  function openFilePicker() {
    if (busy || submitting.current) return;
    filePicker.current?.click();
  }

  return (
    <form className="account-form" aria-busy={busy} onSubmit={(event) => {
      event.preventDefault();
      void submit(files, passcode);
    }}>
      <fieldset disabled={busy}>
        <button
          type="button"
          className="backup-drop-area"
          data-importing={busy}
          disabled={busy}
          aria-label={t("import.dropTitle")}
          aria-describedby="backup-drop-hint"
          onClick={openFilePicker}
        >
          <UploadCloud aria-hidden="true" />
          <span className="backup-drop-title">{t("import.dropTitle")}</span>
          <span id="backup-drop-hint" className="backup-drop-hint">
            {busy ? t("import.importing") : t("import.dropHint")}
          </span>
        </button>
        <div className="backup-pickers">
          <label className="file-picker">
            <UploadCloud aria-hidden="true" />{t("import.chooseFiles")}
            <input ref={filePicker} type="file" aria-label={t("import.chooseFiles")} accept=".session,.zip" multiple onChange={pick} />
          </label>
          <label className="file-picker">
            <FolderOpen aria-hidden="true" />{t("import.chooseFolder")}
            <input type="file" aria-label={t("import.chooseFolder")} webkitdirectory="" onChange={pick} />
          </label>
        </div>
        {files.length > 0 && (
          <div className="backup-selection">
            <span>{t("import.filesSelected", { count: files.length })}</span>
            <button type="button" onClick={() => { setFiles([]); setFeedback(null); }}>{t("import.clear")}</button>
          </div>
        )}
        <label className="account-field">
          <span>{t("import.passcodeLabel")}</span>
          <input type="password" autoComplete="off" maxLength={256} value={passcode} onChange={(event) => setPasscode(event.target.value)} />
        </label>
      </fieldset>
      {feedback?.added && <p className="backup-success" role="status"><Check aria-hidden="true" />{t("import.added", { count: feedback.added })}</p>}
      {feedback?.error && <p className="form-error" role="alert">{feedback.error}</p>}
      <button className="primary" type="submit" disabled={busy || !files.length}>
        {busy && <LoaderCircle className="import-spinner" aria-hidden="true" />}
        {busy ? t("import.adding") : t("import.addButton")}
      </button>
    </form>
  );
}
