import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { temporaryDirectory } from "./fixtures.js";
import { stageFiles as files } from "../desktop/stage-files.mjs";

const project = fileURLToPath(new URL("..", import.meta.url));

test("desktop build whitelist packages runtime modules and copies into stage dirs", async (t) => {
  const build = await readFile(join(project, "desktop/build.mjs"), "utf8");
  assert.match(build, /import \{ stageFiles \} from "\.\/stage-files\.mjs"/);
  assert.match(build, /stageFiles\.map\(\(file\) => copyFile\(join\(project, file\), join\(stage, file\)\)\)/);
  for (const file of [
    "filters.js", "catalog-values.js", "theme-settings.js", "theme-values.js",
    "desktop/locked.html", "desktop/locked.css", "desktop/window-controls.css", "desktop/locked.js",
    "desktop/locked-theme.js", "desktop/windows-hello.mjs", "desktop/windows-hello.ps1",
  ]) assert.ok(files.includes(file), "desktop build must package " + file);
  assert.equal(files.includes("public/theme-init.js"), false);
  for (const file of files) assert.ok(existsSync(join(project, file)), file);

  const stage = join(await temporaryDirectory(t), "app");
  await mkdir(join(stage, "desktop"), { recursive: true });
  await mkdir(join(stage, "runtime"));
  await Promise.all(files.map((file) => copyFile(join(project, file), join(stage, file))));
  for (const file of files) assert.ok(existsSync(join(stage, file)), file);
});

test("source launcher stages desktop frontend assets for the Vite build", async () => {
  const launcher = await readFile(join(project, "launcher.mjs"), "utf8");
  assert.match(launcher, /readdir\(join\(source, "desktop"\)/);
  assert.match(launcher, /\[\`desktop\/\$\{name\}\`/);
  assert.ok(existsSync(join(project, "desktop/window-controls.css")));
});

test("locked theme tokens cover every token used by the lock screen and match theme.css", async () => {
  const theme = await readFile(join(project, "theme.css"), "utf8");
  const locked = await readFile(join(project, "desktop/locked.css"), "utf8");
  const controls = await readFile(join(project, "desktop/window-controls.css"), "utf8");
  const defs = (source) => new Set([...source.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((entry) => entry[1]));
  const used = (source) => new Set([...source.matchAll(/var\((--[a-z0-9-]+)/g)].map((entry) => entry[1]));
  const themeRoot = theme.slice(0, theme.indexOf("@media"));
  const lockedRoot = locked.slice(0, locked.indexOf("[hidden]"));
  const themeDefs = defs(themeRoot);
  const lockedDefs = defs(lockedRoot);
  for (const token of [...used(controls), ...used(locked)]) {
    assert.ok(lockedDefs.has(token), "locked.css must define " + token);
    if (token !== "--border") assert.ok(themeDefs.has(token), "theme.css must define " + token);
  }
  const monoTheme = themeRoot.slice(0, themeRoot.indexOf(':root[data-theme="violet"]'));
  const violetTheme = themeRoot.slice(themeRoot.indexOf(':root[data-theme="violet"]'));
  const monoLocked = lockedRoot.slice(0, lockedRoot.indexOf(':root[data-theme="violet"]'));
  const violetLocked = lockedRoot.slice(lockedRoot.indexOf(':root[data-theme="violet"]'));
  for (const [label, source, reference] of [
    ["mono", monoLocked, monoTheme], ["violet", violetLocked, violetTheme],
  ]) {
    const expected = new Set([...reference.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((entry) => entry[1] + ":" + entry[2].replace(/\s+/g, " ").trim()));
    const actual = new Set([...source.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((entry) => entry[1] + ":" + entry[2].replace(/\s+/g, " ").trim()));
    for (const token of expected) {
      if (token.startsWith("--border:")) continue;
      assert.ok(actual.has(token), label + " locked.css must match theme.css token " + token);
    }
  }
});
