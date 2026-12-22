import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { temporaryDirectory } from "./fixtures.js";

const project = fileURLToPath(new URL("..", import.meta.url));

test("production build keeps the theme bootstrap as a blocking classic script before CSS and modules", {
  timeout: 30_000,
}, async (t) => {
  const outDir = await temporaryDirectory(t);
  await build({ root: project, logLevel: "silent", build: { outDir, emptyOutDir: true } });
  const html = await readFile(join(outDir, "index.html"), "utf8");
  const classic = html.match(/<script src="\/theme-init\.js"><\/script>/);
  assert.ok(classic, html);
  assert.doesNotMatch(classic[0], /type="module"/);
  const classicIndex = html.indexOf(classic[0]);
  const cssIndex = html.indexOf('<link rel="stylesheet"');
  const moduleIndex = html.search(/<script type="module"/);
  assert.ok(cssIndex > classicIndex, "the blocking bootstrap must precede the stylesheet: " + html);
  assert.ok(moduleIndex > classicIndex, "the blocking bootstrap must precede the deferred module bundle: " + html);
  assert.ok(classicIndex < html.indexOf("</head>"), "the bootstrap must be in <head>: " + html);
  assert.equal(
    await readFile(join(outDir, "theme-init.js"), "utf8"),
    await readFile(join(project, "public/theme-init.js"), "utf8"),
  );
  const assets = await readdir(join(outDir, "assets"));
  const bundles = assets.filter((name) => name.endsWith(".js"));
  assert.ok(bundles.length > 0);
  for (const name of bundles) {
    const bundle = await readFile(join(outDir, "assets", name), "utf8");
    assert.doesNotMatch(bundle, /XMLHttpRequest|desktopTheme|valid\.indexOf/, `bootstrap must not be bundled into ${name}`);
  }
});
