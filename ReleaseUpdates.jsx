import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, CircleArrowUp, X } from "lucide-react";
import { releaseText } from "./release-text.js";

/** @typedef {import("./types/contracts.js").ReleaseStatus} ReleaseStatus */

/** @param {{ locale: string, controls: PlaneDesktopApi, onOpen: () => void }} props */
export function ReleaseUpdates({ locale, controls, onOpen }) {
  const [result, setResult] = useState(/** @type {ReleaseStatus | null} */ (null));
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState(/** @type {string | null} */ (null));
  const dialog = useRef(null);
  const text = releaseText[locale];
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const available = result?.availableVersion;
  const buttonTitle = available ? text.available : text.title;

  useEffect(() => {
    let active = true;
    controls.releaseStatus().then((status) => {
      if (active && status) setResult((current) => current ?? status);
    }).catch(() => {
      if (active) setError("unavailable");
    });
    return () => { active = false; };
  }, [controls]);

  async function check() {
    setChecking(true);
    setError(null);
    try {
      const status = await controls.checkReleases();
      if (!status) throw new Error();
      setResult(status);
      setError(status.error ?? null);
    } catch {
      setError("unavailable");
    } finally {
      setChecking(false);
    }
  }

  async function openReleases() {
    if (!await controls.openReleases().catch(() => false)) setError("openError");
  }

  return (
    <>
      <button type="button" className="release-trigger" data-available={Boolean(available)} aria-label={buttonTitle}
        title={buttonTitle} onClick={() => { onOpen(); dialog.current.showModal(); }}>
        <CircleArrowUp aria-hidden="true" />
      </button>
      {createPortal(
        <dialog ref={dialog} className="release-dialog" lang={locale} aria-labelledby="release-dialog-title">
          <button type="button" className="remove" aria-label={text.close} onClick={() => dialog.current.close()}>
            <X aria-hidden="true" />
          </button>
          <h2 id="release-dialog-title">{text.title}</h2>
          <dl className="release-status" aria-live="polite">
            <dt>{text.current}</dt><dd>{result?.currentVersion ?? "—"}</dd>
            <dt>{text.newest}</dt><dd>{available ?? (result?.lastCheckedAt ? text.noUpdate : "—")}</dd>
            <dt>{text.lastCheck}</dt><dd>{result?.lastCheckedAt ? date.format(result.lastCheckedAt) : text.never}</dd>
          </dl>
          <div className="release-actions">
            <button type="button" className="primary" disabled={checking} onClick={check}>
              {checking ? text.checking : text.check}
            </button>
            <button type="button" onClick={openReleases}>{text.open}<ArrowUpRight aria-hidden="true" /></button>
          </div>
          {error && <p className="form-error" role="alert">{/** @type {Record<string, string>} */ (text)[error]}</p>}
          {result && result.releases.length > 0 && (
            <div className="release-history">
              <h3>{text.history}</h3>
              {result.releases.map(({ version, publishedAt, notes }, index) => (
                <details key={version} open={index === 0 || undefined}>
                  <summary><strong>{version}</strong><time dateTime={new Date(publishedAt).toISOString()}>{date.format(publishedAt)}</time></summary>
                  <p>{notes.trim() ? notes : text.noNotes}</p>
                </details>
              ))}
            </div>
          )}
        </dialog>, document.body,
      )}
    </>
  );
}
