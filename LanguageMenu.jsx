import React, { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, CircleAlert } from "lucide-react";
import LiquidGlassImport from "liquid-glass-react";
import { languages } from "./language.js";
import { languageIndex, menuIndexForKey, opensLanguageMenu } from "./language-menu.js";

const LiquidGlass = /** @type {any} */ (LiquidGlassImport);
const idlePointer = { x: 0, y: 0 };
const focusableSelector = [
  'a[href]', 'button:not([disabled])', 'input:not([disabled])', 'select:not([disabled])',
  'textarea:not([disabled])', '[tabindex]:not([tabindex="-1"])',
].join(", ");

function nextTabTarget(trigger, backward) {
  if (backward) return trigger;
  const candidates = Array.from(document.querySelectorAll(focusableSelector));
  const start = candidates.indexOf(trigger);
  for (let i = start + 1; i < candidates.length; i++) {
    const node = candidates[i];
    if (node === trigger || node.closest(".language-menu-layer") || node.closest("[inert]")) continue;
    if (!(node instanceof HTMLElement) || node.hidden || node.getAttribute("aria-hidden") === "true") continue;
    const rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    const style = window.getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") continue;
    return node;
  }
  return null;
}

/**
 * Single language selector for the whole application.
 * Uses an accessible menu button with roving focus and a Liquid Glass panel.
 */
export function LanguageMenu({ locale, saving, error, onSelect }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(() => languageIndex(locale, languages));
  const root = useRef(null);
  const trigger = useRef(null);
  const items = useRef([]);
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const menuId = `language-menu-${rawId}`;
  const errorId = `language-error-${rawId}`;
  const selected = languageIndex(locale, languages);
  const current = languages[selected];
  const label = t("common.languageSwitcher");

  function openMenu(index = selected) {
    setActiveIndex(Math.max(0, Math.min(index, languages.length - 1)));
    setOpen(true);
  }

  function closeMenu(returnFocus) {
    setOpen(false);
    if (returnFocus) trigger.current?.focus();
  }

  useEffect(() => {
    if (!open) return;
    items.current[activeIndex]?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function outside(event) {
      if (!root.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);

  function choose(nextLocale) {
    if (saving) return;
    closeMenu(true);
    if (nextLocale !== locale) onSelect(nextLocale);
  }

  function onTriggerKeyDown(event) {
    if (opensLanguageMenu(event.key)) {
      event.preventDefault();
      if (!open) openMenu(selected);
      return;
    }
    if (event.key === "Escape" && open) {
      event.preventDefault();
      closeMenu(true);
    }
  }

  function onMenuKeyDown(event) {
    if (event.key === "Tab") {
      event.preventDefault();
      const target = nextTabTarget(trigger.current, event.shiftKey);
      closeMenu(false);
      if (target) target.focus();
      else trigger.current?.blur();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    const next = menuIndexForKey(event.key, activeIndex, languages.length);
    if (next === null) return;
    event.preventDefault();
    setActiveIndex(next);
    items.current[next]?.focus();
  }

  return (
    <div className="language-switcher" ref={root}>
      <button
        ref={trigger}
        type="button"
        className="app-language"
        lang={locale}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`${label}: ${current.name}`}
        aria-busy={saving || undefined}
        aria-describedby={error && !open ? errorId : undefined}
        title={label}
        onClick={() => (open ? closeMenu(true) : openMenu(selected))}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="app-language-name">{current.name}</span>
        <ChevronDown className="language-chevron" data-open={open} aria-hidden="true" />
      </button>
      {open && (
        <div className="language-menu-layer">
          <LiquidGlass
            className="language-glass"
            style={{ width: "100%" }}
            cornerRadius={16}
            padding="4px"
            blurAmount={0.16}
            saturation={135}
            displacementScale={14}
            aberrationIntensity={1}
            elasticity={0}
            globalMousePos={idlePointer}
            mouseOffset={idlePointer}
            mode="standard"
          >
            <div
              id={menuId}
              className="language-menu"
              role="menu"
              aria-label={label}
              aria-busy={saving || undefined}
              onKeyDown={onMenuKeyDown}
            >
              {languages.map((item, index) => {
                const checked = item.locale === locale;
                return (
                  <button
                    key={item.locale}
                    ref={(node) => { items.current[index] = node; }}
                    type="button"
                    role="menuitemradio"
                    className="language-menu-item"
                    aria-checked={checked}
                    aria-disabled={saving || undefined}
                    tabIndex={index === activeIndex ? 0 : -1}
                    lang={item.locale}
                    onClick={() => choose(item.locale)}
                    onFocus={() => setActiveIndex(index)}
                  >
                    <span className="language-menu-label">{item.name}</span>
                    <span className="language-check" aria-hidden="true">{checked && <Check />}</span>
                  </button>
                );
              })}
            </div>
          </LiquidGlass>
        </div>
      )}
      {error && !open && (
        <p id={errorId} className="language-error" role="alert">
          <CircleAlert aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
    </div>
  );
}
