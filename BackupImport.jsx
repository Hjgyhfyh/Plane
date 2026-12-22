import React, { useEffect, useRef, useState } from "react";
import { Check, FolderOpen, LoaderCircle, UploadCloud } from "lucide-react";
import { batchForm, selectedBackups } from "./backup-files.js";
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
  const [files, setFiles] = useState(/** @type {BackupFile[]} */ ([]));
  const [passcode, setPasscode] = useState("");
  const [feedback, setFeedback] = useState(/** @type {Feedback | null} */ (null));
  const submitting = useRef(false);
  const batch = useRef(0);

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
        setFeedback({ added: result.profiles.length, error: result.issues?.join(" ") || "Часть файлов пропущена." });
      }
    } catch (failure) {
      setFeedback({ error: failure instanceof TypeError ? "Не удалось связаться с Plane." : /** @type {UiFailure} */ (failure).message });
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
      setFeedback({ error: "В выбранных файлах нет .session, ZIP или tdata." });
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
    append(selectedBackups(/** @type {FileList} */ (event.target.files)));
    event.target.value = "";
  }

  return (
    <form className="account-form" aria-busy={busy} onSubmit={(event) => {
      event.preventDefault();
      void submit(files, passcode);
    }}>
      <fieldset disabled={busy}>
        <div className="backup-drop-area" data-importing={busy}>
          <UploadCloud aria-hidden="true" />
          <p>Перетащите .session, ZIP или папки tdata</p>
        </div>
        <div className="backup-pickers">
          <label className="file-picker">
            <UploadCloud aria-hidden="true" />Выбрать файлы
            <input type="file" aria-label="Выбрать файлы" accept=".session,.zip" multiple onChange={pick} />
          </label>
          <label className="file-picker">
            <FolderOpen aria-hidden="true" />Выбрать папку
            <input type="file" aria-label="Выбрать папку" webkitdirectory="" onChange={pick} />
          </label>
        </div>
        {files.length > 0 && (
          <div className="backup-selection">
            <span>Файлов выбрано: {files.length}</span>
            <button type="button" onClick={() => { setFiles([]); setFeedback(null); }}>Очистить</button>
          </div>
        )}
        <label className="account-field">
          <span>Локальный пароль tdata, если задан</span>
          <input type="password" autoComplete="off" maxLength={256} value={passcode} onChange={(event) => setPasscode(event.target.value)} />
        </label>
      </fieldset>
      {feedback?.added && <p className="backup-success" role="status"><Check aria-hidden="true" />Добавлено: {feedback.added}</p>}
      {feedback?.error && <p className="form-error" role="alert">{feedback.error}</p>}
      <button className="primary" type="submit" disabled={busy || !files.length}>
        {busy && <LoaderCircle className="import-spinner" aria-hidden="true" />}
        {busy ? "Добавляем аккаунты…" : "Добавить аккаунты"}
      </button>
    </form>
  );
}
