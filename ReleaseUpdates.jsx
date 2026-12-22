import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, CircleArrowUp, X } from "lucide-react";

/** @typedef {import("./types/contracts.js").ReleaseStatus} ReleaseStatus */

/** @param {{ locale: string, controls: PlaneDesktopApi, onOpen: () => void }} props */
export function ReleaseUpdates({ locale, controls, onOpen }) {
  const { t, i18n } = useTranslation();
  const [result, setResult] = useState(/** @type {ReleaseStatus | null} */ (null));
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState(/** @type {string | null} */ (null));
  const dialog = useRef(null);
  const activeLocale = locale || i18n.resolvedLanguage || i18n.language || "ru";
  const date = new Intl.DateTimeFormat(activeLocale, { dateStyle: "medium", timeStyle: "short" });
  const available = result?.availableVersion;
  const buttonTitle = available ? t("release.available") : t("release.title");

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
        <dialog ref={dialog} className="release-dialog" lang={activeLocale} aria-labelledby="release-dialog-title">
          <button type="button" className="remove" aria-label={t("release.close")} onClick={() => dialog.current.close()}>
            <X aria-hidden="true" />
          </button>
          <h2 id="release-dialog-title">{t("release.title")}</h2>
          <dl className="release-status" aria-live="polite">
            <dt>{t("release.current")}</dt><dd>{result?.currentVersion ?? "—"}</dd>
            <dt>{t("release.newest")}</dt><dd>{available ?? (result?.lastCheckedAt ? t("release.noUpdate") : "—")}</dd>
            <dt>{t("release.lastCheck")}</dt><dd>{result?.lastCheckedAt ? date.format(result.lastCheckedAt) : t("release.never")}</dd>
          </dl>
          <div className="release-actions">
            <button type="button" className="primary" disabled={checking} aria-busy={checking} onClick={check}>
              {checking ? t("release.checking") : t("release.check")}
            </button>
            <button type="button" onClick={openReleases}>{t("release.open")}<ArrowUpRight aria-hidden="true" /></button>
          </div>
          {error && <p className="form-error" role="alert">{t(`release.${error}`)}</p>}
          {result && result.releases.length > 0 && (
            <div className="release-history">
              <h3>{t("release.history")}</h3>
              {result.releases.map(({ version, publishedAt, notes }, index) => (
                <details key={version} open={index === 0 || undefined}>
                  <summary><strong>{version}</strong><time dateTime={new Date(publishedAt).toISOString()}>{date.format(publishedAt)}</time></summary>
                  <p>{notes.trim() ? notes : t("release.noNotes")}</p>
                </details>
              ))}
            </div>
          )}
        </dialog>, document.body,
      )}
    </>
  );
}
