import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, CircleArrowUp, X } from "lucide-react";
import { parseReleaseNotes } from "./release-notes.js";
import { releaseText } from "./release-text.js";

/** @typedef {import("./types/contracts.js").ReleaseStatus} ReleaseStatus */

/** @param {Array<{ type: string, value?: string, children?: any[] }>} nodes */
function renderInline(nodes) {
  return nodes.map((node, index) => {
    if (node.type === "text") return <React.Fragment key={index}>{node.value}</React.Fragment>;
    if (node.type === "code") return <code key={index}>{node.value}</code>;
    if (node.type === "strong") return <strong key={index}>{renderInline(node.children ?? [])}</strong>;
    if (node.type === "em") return <em key={index}>{renderInline(node.children ?? [])}</em>;
    return null;
  });
}

/** @param {any[]} blocks */
function renderListItemBlocks(blocks) {
  return blocks.map((block, index) => {
    if (block.type === "paragraph") return <React.Fragment key={index}>{renderInline(block.children)}</React.Fragment>;
    return renderBlock(block, index);
  });
}

/**
 * @param {{ type: string, level?: number, children?: any[], text?: string, ordered?: boolean, start?: number, items?: Array<{ blocks: any[] }> }} block
 * @param {number} index
 */
function renderBlock(block, index) {
  if (block.type === "heading") {
    const Heading = /** @type {any} */ (`h${Math.min((block.level ?? 1) + 3, 6)}`);
    return <Heading key={index}>{renderInline(block.children ?? [])}</Heading>;
  }
  if (block.type === "paragraph") return <p key={index}>{renderInline(block.children ?? [])}</p>;
  if (block.type === "code") {
    return (
      <pre key={index} className="release-code" tabIndex={0}>
        <code>{block.text ?? ""}</code>
      </pre>
    );
  }
  if (block.type === "list") {
    const List = block.ordered ? "ol" : "ul";
    return (
      <List key={index} start={block.ordered && block.start !== 1 ? block.start : undefined}>
        {(block.items ?? []).map((item, itemIndex) => (
          <li key={itemIndex}>{renderListItemBlocks(item.blocks)}</li>
        ))}
      </List>
    );
  }
  return null;
}

/** @param {{ notes: unknown, emptyText: string }} props */
function ReleaseNotes({ notes, emptyText }) {
  const source = typeof notes === "string" ? notes : "";
  if (!source.trim()) {
    return (
      <div className="release-notes">
        <p className="release-notes-empty">{emptyText}</p>
      </div>
    );
  }
  let blocks;
  try {
    blocks = parseReleaseNotes(source);
  } catch {
    blocks = [];
  }
  if (!Array.isArray(blocks) || blocks.length === 0) {
    return (
      <div className="release-notes">
        <p className="release-notes-fallback">{source}</p>
      </div>
    );
  }
  return <div className="release-notes">{blocks.map(renderBlock)}</div>;
}

/** @param {{ locale: string, controls: Pick<PlaneDesktopApi, "releaseStatus" | "checkReleases" | "openReleases">, onOpen: () => void }} props */
export function ReleaseUpdates({ locale, controls, onOpen }) {
  const [result, setResult] = useState(/** @type {ReleaseStatus | null} */ (null));
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState(/** @type {string | null} */ (null));
  const dialog = useRef(null);
  const closeButton = useRef(null);
  const activeLocale = locale || "ru";
  const text = releaseText[activeLocale] ?? releaseText.ru;
  const date = new Intl.DateTimeFormat(activeLocale, { dateStyle: "medium", timeStyle: "short" });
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

  function openDialog() {
    onOpen();
    dialog.current?.showModal();
    closeButton.current?.focus();
  }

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
        title={buttonTitle} onClick={openDialog}>
        <CircleArrowUp aria-hidden="true" />
      </button>
      {createPortal(
        <dialog ref={dialog} className="release-dialog" lang={activeLocale} aria-labelledby="release-dialog-title">
          <button ref={closeButton} type="button" className="remove" aria-label={text.close}
            onClick={() => dialog.current?.close()}>
            <X aria-hidden="true" />
          </button>
          <h2 id="release-dialog-title">{text.title}</h2>
          <dl className="release-status" aria-live="polite">
            <dt>{text.current}</dt><dd>{result?.currentVersion ?? "—"}</dd>
            <dt>{text.newest}</dt><dd>{available ?? (result?.lastCheckedAt ? text.noUpdate : "—")}</dd>
            <dt>{text.lastCheck}</dt><dd>{result?.lastCheckedAt ? date.format(result.lastCheckedAt) : text.never}</dd>
          </dl>
          <div className="release-actions">
            <button type="button" className="primary" disabled={checking} aria-busy={checking} onClick={check}>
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
                  <ReleaseNotes notes={notes} emptyText={text.noNotes} />
                </details>
              ))}
            </div>
          )}
        </dialog>, document.body,
      )}
    </>
  );
}
