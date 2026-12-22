import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const root = new URL("../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");

function rule(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(escaped + "\\s*\\{([^}]*)\\}", "s"));
  assert.ok(match, `Expected CSS rule ${selector}`);
  return match[1].replace(/\s+/g, " ").trim();
}

function includesAll(text, values) {
  for (const value of values) assert.ok(text.includes(value), `Expected "${value}" in:\n${text}`);
}

test("the locked desktop header reuses the main window controls within strict CSP", async () => {
  const html = await read("desktop/locked.html");
  const lockedCss = await read("desktop/locked.css");
  const sharedCss = await read("desktop/window-controls.css");
  const desktopCss = await read("desktop.css");
  const mainJsx = await read("main.jsx");
  const staging = await read("desktop/stage-files.mjs");
  const script = await read("desktop/locked.js");

  const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)?.[1];
  assert.equal(csp, "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'");
  assert.doesNotMatch(html, /\sstyle\s*=/i);
  assert.doesNotMatch(html, /<style\b/i);
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
  assert.doesNotMatch(html, /(?:src|href)="(?:https?:)?\/\//i);
  const links = [...html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(links, ["window-controls.css", "locked.css"]);
  const scripts = [...html.matchAll(/<script\b([^>]*)>/g)];
  assert.equal(scripts.length, 2);
  assert.match(scripts[0][1], /\bsrc="locked-theme\.js"/);
  assert.doesNotMatch(scripts[0][1], /\bdefer\b/);
  assert.ok(html.indexOf("locked-theme.js") < html.indexOf("locked.css"));
  assert.match(scripts[1][1], /\bsrc="locked\.js"/);
  assert.match(scripts[1][1], /\bdefer\b/);

  for (const asset of [...links, "locked-theme.js", "locked.js"]) {
    assert.ok(staging.includes(`"desktop/${asset}"`), `desktop/stage-files.mjs must package desktop/${asset}`);
  }
  assert.ok(mainJsx.includes('import "./desktop/window-controls.css";'), "the main window must load the shared control stylesheet");
  assert.doesNotMatch(desktopCss, /\.window-controls/);

  const header = html.match(/<header>([\s\S]*?)<\/header>/)?.[1];
  assert.ok(header, "locked.html must keep its header");
  assert.match(header, /<strong>Plane<\/strong>/);
  assert.match(header, /<div class="window-controls" role="group" aria-label="Управление окном" data-i18n-aria="controls">/);
  const buttons = [...header.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)];
  assert.equal(buttons.length, 2);
  const expected = [
    { id: "minimize", label: "Свернуть", title: "Свернуть", paths: ['d="M5 12h14"'] },
    {
      id: "close", label: "Закрыть Plane", title: "Закрыть Plane",
      paths: ['d="M18 6 6 18"', 'd="m6 6 12 12"'],
    },
  ];
  for (const [index, item] of expected.entries()) {
    const [, attrs, inner] = buttons[index];
    assert.match(attrs, /\btype="button"/);
    assert.match(attrs, new RegExp(`\\bid="${item.id}"`));
    assert.match(attrs, new RegExp(`\\baria-label="${item.label}"`));
    assert.match(attrs, new RegExp(`\\btitle="${item.title}"`));
    assert.equal(inner.replace(/<[^>]+>/g, "").trim(), "", "button text must come from its accessible name");
    assert.match(inner, /<svg\b[^>]*\baria-hidden="true"/);
    assert.match(inner, /viewBox="0 0 24 24"/);
    for (const path of item.paths) assert.ok(inner.includes(path), `Expected Lucide path ${path}`);
  }
  assert.doesNotMatch(header, /[−×]/);
  assert.doesNotMatch(header, /(?:Заблокир|Разверн|Восстанов|обновлен|update|maximize)/i);

  assert.doesNotMatch(lockedCss, /header button\s*\{/);
  assert.doesNotMatch(lockedCss, /min-width:\s*35px/);
  assert.doesNotMatch(lockedCss, /font-size:\s*19px/);
  includesAll(rule(lockedCss, "header"), ["position: relative", "min-height: 50px", "box-sizing: border-box", "-webkit-app-region: drag"]);

  includesAll(rule(sharedCss, ".window-controls"), [
    "position: absolute", "z-index: 4", "top: 15px", "right: 17px", "display: flex", "gap: 2px", "padding: 3px",
    "border: 1px solid var(--glass-edge, #f2ecff26)", "border-radius: 14px",
    "background: var(--glass-clear, linear-gradient(155deg, #f8f2ff16, #f5eeff06 55%, #c3baff0d))",
    "box-shadow: var(--glass-light, inset 0 1px 0 #f3edff23)", "color: var(--text-secondary, #cbc9da)",
    "-webkit-app-region: no-drag",
  ]);
  includesAll(rule(sharedCss, ".window-controls button"), [
    "display: grid", "place-items: center", "width: 30px", "height: 27px", "padding: 0",
    "border: 1px solid transparent", "border-radius: 10px", "background: none", "color: inherit",
    "font: inherit", "font-weight: 600", "cursor: pointer", "-webkit-app-region: no-drag",
    "transition: transform 0.18s, background-color 0.18s, border-color 0.18s",
  ]);
  includesAll(rule(sharedCss, ".window-controls button:hover"), ["background: var(--glass-clear, linear-gradient(155deg, #f8f2ff16, #f5eeff06 55%, #c3baff0d))"]);
  includesAll(rule(sharedCss, ".window-controls button:last-child:hover"), ["border-color: var(--danger-border, #ffc0ca43)", "background: var(--danger-bg, #ff6c8230)", "color: var(--danger, #ffe4e8)"]);
  includesAll(rule(sharedCss, ".window-controls button:focus-visible"), ["outline: 2px solid var(--focus-ring, #c9c1ff)", "outline-offset: -2px"]);
  includesAll(rule(sharedCss, ".window-controls button:active"), ["transform: scale(0.97)"]);
  includesAll(rule(sharedCss, ".window-controls svg"), ["width: 13px", "height: 13px", "flex: none", "stroke-width: 1.7"]);
  assert.match(sharedCss, /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\.window-controls button\s*\{\s*transition:\s*none;/);
  assert.match(sharedCss, /@media \(prefers-reduced-transparency: reduce\)\s*\{[\s\S]*?\.window-controls\s*\{[^}]*background:\s*var\(--glass-clear, #25263a\);/);

  assert.equal((script.match(/addEventListener\("click"/g) || []).length, 3);
  assert.ok(script.includes('document.getElementById("minimize").addEventListener("click", desktop.minimize);'));
  assert.ok(script.includes('document.getElementById("close").addEventListener("click", desktop.close);'));
  assert.ok(script.includes('helloSubmit.addEventListener("click"'));
});
