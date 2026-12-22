import React, { useRef, useState } from "react";
import LiquidGlassImport from "liquid-glass-react";
import { Check, CircleAlert } from "lucide-react";
import { applyTheme, currentTheme, persistTheme } from "./appearance.js";
import { appearanceFor, themeOptions } from "./theme-text.js";
import { validTheme } from "./theme-values.js";

/** @type {import("react").ComponentType<any>} */
const LiquidGlass = /** @type {any} */ (LiquidGlassImport);

export function AppearanceSettings({ locale, onBusy }) {
  const text = appearanceFor(locale);
  const [theme, setTheme] = useState(currentTheme);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const lastSaved = useRef(currentTheme());
  const selected = useRef(currentTheme());
  const pending = useRef(null);
  const savingRef = useRef(false);

  async function persistLatest() {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    onBusy?.(true);
    let failure = false;
    try {
      while (pending.current !== null) {
        const target = pending.current;
        pending.current = null;
        try {
          await persistTheme(target);
          lastSaved.current = target;
        } catch {
          pending.current = null;
          failure = true;
          break;
        }
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
      onBusy?.(false);
    }
    if (failure) {
      selected.current = lastSaved.current;
      applyTheme(lastSaved.current);
      setTheme(lastSaved.current);
      setFailed(true);
    }
  }

  function choose(event) {
    const next = event.target.value;
    if (!validTheme(next) || next === selected.current) return;
    selected.current = next;
    applyTheme(next);
    setTheme(next);
    setFailed(false);
    pending.current = next;
    void persistLatest();
  }

  return (
    <div className="appearance-section" role="group" aria-labelledby="appearance-title" aria-busy={saving}>
      <h3 id="appearance-title">{text.title}</h3>
      <div className="appearance-glass">
        <LiquidGlass
          className="appearance-glass__surface"
          cornerRadius={16}
          padding="10px 12px"
          blurAmount={0.08}
          saturation={115}
          displacementScale={20}
          aberrationIntensity={0.4}
          elasticity={0.04}
          mode="standard"
          style={{ position: "absolute", top: "50%", left: "50%" }}
        >
          <div className="theme-options" role="radiogroup" aria-labelledby="appearance-title">
            {themeOptions.map((option) => {
              const selected = theme === option.id;
              return (
                <label className="theme-option" key={option.id} data-selected={selected}>
                  <input
                    className="theme-radio"
                    type="radio"
                    name="appearance-theme"
                    value={option.id}
                    checked={selected}
                    onChange={choose}
                  />
                  <span className={`theme-swatch theme-swatch-${option.swatch}`} aria-hidden="true">
                    {selected && (
                      <span className="theme-swatch-check"><Check aria-hidden="true" /></span>
                    )}
                  </span>
                  <span className="theme-name">{text[option.id]}</span>
                </label>
              );
            })}
          </div>
        </LiquidGlass>
      </div>
      {failed && (
        <p className="form-error appearance-error" role="alert">
          <CircleAlert aria-hidden="true" />
          {text.saveError}
        </p>
      )}
    </div>
  );
}
