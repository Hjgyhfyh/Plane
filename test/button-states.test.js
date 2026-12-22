import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { resolve } from "node:path";
import { contrastRatio } from "./ui-contrast-helpers.js";

const styleCss = readFileSync(resolve(import.meta.dirname, "..", "style.css"), "utf8");
const css = styleCss;
const themeCss = readFileSync(resolve(import.meta.dirname, "..", "theme.css"), "utf8");
const rootBlock = /:root,\s*\n:root\[data-theme="mono"\]\s*\{([^}]*)\}/.exec(themeCss)[1];

function tokens(block) {
  return Object.fromEntries(Array.from(block.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g), ([, name, value]) => [name, value.trim()]));
}

const palette = tokens(rootBlock);

function hexColors(value) {
  return Array.from(value.matchAll(/#([\da-f]{3}|[\da-f]{6})\b/gi), ([, hex]) => {
    const full = hex.length === 3 ? Array.from(hex, (char) => char + char).join("") : hex;
    return {
      r: parseInt(full.slice(0, 2), 16),
      g: parseInt(full.slice(2, 4), 16),
      b: parseInt(full.slice(4, 6), 16),
    };
  });
}

test("#27 common button hover and active rules never style disabled buttons", () => {
  assert.match(css, /button:hover:where\(:not\(:disabled\)\)\s*\{/);
  assert.match(css, /button:active:where\(:not\(:disabled\)\)\s*\{/);
  assert.doesNotMatch(css, /(^|\n)button:hover\s*\{/);
  assert.doesNotMatch(css, /(^|\n)button:active\s*\{/);
  const disabled = /(?:^|\n)button:disabled\s*\{([^}]*)\}/.exec(css)[1];
  assert.match(disabled, /opacity:\s*1\s*;/);
  assert.doesNotMatch(disabled, /opacity:\s*0?\.6/);
  assert.match(disabled, /background:\s*var\(--button-disabled-bg\)/);
  assert.match(disabled, /color:\s*var\(--button-disabled-text\)/);
});

test("#27 primary button has one state system with readable disabled foreground and background", () => {
  assert.match(css, /\.primary\s*\{[^}]*background:\s*var\(--button-primary-bg\)/);
  assert.match(css, /\.primary:where\(:not\(:disabled\)\):hover\s*\{[^}]*background:\s*var\(--button-primary-bg-hover\)/);
  assert.match(css, /\.primary:where\(:not\(:disabled\)\):active\s*\{[^}]*background:\s*var\(--button-primary-bg-active\)/);
  assert.match(css, /\.primary:focus-visible\s*\{[^}]*outline-offset:\s*2px/);
  const disabled = /\.primary:disabled\s*\{([^}]*)\}/.exec(css)[1];
  assert.match(disabled, /background:\s*var\(--button-primary-bg-disabled\)/);
  assert.match(disabled, /color:\s*var\(--button-primary-text\)/);
  assert.match(disabled, /border-color:\s*var\(--button-primary-border-disabled\)/);
  assert.doesNotMatch(css, /\.primary:hover:not\(:disabled\)/);
});

test("#27 secondary, danger and segmented disabled rules are explicit", () => {
  assert.match(css, /\.dialog-actions button:disabled\s*\{/);
  assert.match(css, /\.dialog-actions \.danger-action\s*\{[^}]*background:\s*var\(--button-danger-bg\)/);
  assert.match(css, /\.dialog-actions \.danger-action:disabled\s*\{[^}]*background:\s*var\(--button-danger-bg-disabled\)/);
  assert.match(css, /\.segmented button:hover:where\(:not\(:disabled\)\)\s*\{/);
  assert.match(css, /\.segmented button:disabled,\s*\n\.segmented button:disabled\[aria-pressed="true"\]\s*\{/);
  assert.match(css, /\.add:hover:where\(:not\(:disabled\)\)\s*\{/);
  assert.match(css, /\.quick-remove:disabled\s*\{[^}]*opacity:\s*0\s*;/);
});

test("#27 button state tokens keep at least 4.5:1 contrast at every gradient stop", () => {
  const minContrast = (textToken, backgroundToken) => {
    const foreground = hexColors(palette[textToken])[0];
    assert.ok(foreground, `missing color in --${textToken}`);
    const stops = hexColors(palette[backgroundToken]);
    assert.ok(stops.length >= 2, `--${backgroundToken} must define at least two color stops`);
    return Math.min(...stops.map((background) => contrastRatio(foreground, background)));
  };
  for (const state of ["bg", "bg-hover", "bg-active", "bg-disabled"]) {
    const ratio = minContrast("button-primary-text", `button-primary-${state}`);
    assert.ok(ratio >= 4.5, `primary ${state}: ${ratio.toFixed(2)} < 4.5`);
  }
  const disabledRatio = contrastRatio(hexColors(palette["button-disabled-text"])[0], hexColors(palette["button-disabled-bg"])[0]);
  assert.ok(disabledRatio >= 4.5, `disabled secondary: ${disabledRatio.toFixed(2)} < 4.5`);
  for (const state of ["bg", "bg-disabled"]) {
    const textToken = state === "bg" ? "button-danger-text" : "button-danger-text-disabled";
    const ratio = minContrast(textToken, `button-danger-${state}`);
    assert.ok(ratio >= 4.5, `danger ${state}: ${ratio.toFixed(2)} < 4.5`);
  }
});
