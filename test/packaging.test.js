import assert from "node:assert/strict";
import { access, readFile, stat } from "node:fs/promises";
import { dirname, extname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { stageFiles } from "../desktop/stage-files.mjs";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const runtimeEntries = ["desktop/main.mjs", "desktop/service.mjs", "desktop/preload.cjs"];

/** @param {string} path */
async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Разрешает локальную ссылку из файла в относительный путь проекта.
 * @param {string} from
 * @param {string} specifier
 * @returns {Promise<string | null>}
 */
async function resolveLocal(from, specifier) {
  const base = resolve(project, dirname(from), specifier);
  const candidates = [base];
  if (!extname(base)) {
    candidates.push(base + ".js", base + ".mjs", base + ".cjs", join(base, "index.js"));
  }
  for (const candidate of candidates) {
    if (await exists(candidate) && (await stat(candidate)).isFile()) {
      return relative(project, candidate).replaceAll("\\", "/");
    }
  }
  return null;
}

/**
 * Находит локальные импорты, require, URL-ресурсы и ссылки из HTML.
 * @param {string} file
 * @returns {Promise<string[]>}
 */
async function references(file) {
  const text = await readFile(join(project, file), "utf8");
  const specifiers = [];
  if (file.endsWith(".html")) {
    for (const match of text.matchAll(/(?:src|href)\s*=\s*"([^"]+)"/g)) specifiers.push(match[1]);
  } else {
    const patterns = [
      /(?:import\s+(?:[^'"]*?\s+from\s+)?|export\s+[^'"]*?\s+from\s+|require\s*\(\s*|new URL\s*\(\s*)["'](\.{1,2}\/[^"']+)["']/g,
    ];
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) specifiers.push(match[1]);
    }
  }
  const resolved = [];
  for (const specifier of specifiers) {
    const target = await resolveLocal(file, specifier);
    if (target && target !== "dist" && !target.startsWith("dist/")) resolved.push(target);
  }
  return resolved;
}

test("stage-files includes every runtime module reachable from installed entrypoints", async () => {
  const declared = new Set(stageFiles);
  assert.equal(declared.size, stageFiles.length, "stageFiles contains duplicate paths");
  for (const file of stageFiles) {
    assert.equal(await exists(join(project, file)), true, `stage file is missing in repository: ${file}`);
  }
  /** @type {Set<string>} */
  const reachable = new Set();
  /** @param {string} file */
  async function visit(file) {
    if (reachable.has(file)) return;
    reachable.add(file);
    for (const target of await references(file)) await visit(target);
  }
  for (const entry of runtimeEntries) await visit(entry);

  const missing = [...reachable].filter((file) => !declared.has(file)).sort();
  assert.deepEqual(missing, [], "runtime modules missing from desktop/stage-files.mjs");
  for (const file of ["desktop/service.mjs", "desktop/preload.cjs", "desktop/locked.html", "desktop/locked.js", "desktop/locked.css"]) {
    assert.equal(reachable.has(file), true, `expected reachable installed asset: ${file}`);
  }
});

test("electron-builder packages the whole stage including the forked service", async () => {
  const yaml = (await readFile(join(project, "desktop/electron-builder.yml"), "utf8")).replaceAll("\r\n", "\n");
  const filesBlock = yaml.slice(yaml.indexOf("\nfiles:\n"), yaml.indexOf("\nextraResources:\n"));
  const patterns = [...filesBlock.matchAll(/^\s*-\s+"([^"]+)"\s*$/gm)].map((match) => match[1]);
  assert.equal(patterns.includes("**/*"), true, "builder must include all staged files");
  const exclusions = patterns.filter((pattern) => pattern.startsWith("!"));
  assert.deepEqual(exclusions.sort(), ["!desktop/electron-builder.yml", "!runtime/**"]);
  assert.match(yaml, /extraResources:\s*\n\s*-\s*from:\s*runtime\s*\n\s*to:\s*runtime/);
  const main = await readFile(join(project, "desktop/main.mjs"), "utf8");
  assert.match(main, /fork\(fileURLToPath\(new URL\("\.\/service\.mjs", import\.meta\.url\)\)/);
  assert.equal(stageFiles.includes("desktop/service.mjs"), true);
  assert.equal(stageFiles.includes("desktop/electron-builder.yml"), true);
  const build = await readFile(join(project, "desktop/build.mjs"), "utf8");
  assert.match(build, /import \{ stageFiles \} from "\.\/stage-files\.mjs"/);
  assert.match(build, /stageFiles\.map\(\(file\) => copyFile\(join\(project, file\), join\(stage, file\)\)\)/);
  assert.doesNotMatch(build, /\bconst files = \[/);
});
