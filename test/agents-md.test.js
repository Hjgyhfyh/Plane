import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function readAgents() {
  return readFileSync(resolve(root, "AGENTS.md"), "utf8");
}

test("AGENTS.md exists and keeps the required structure", () => {
  const agents = readAgents();
  const headings = [
    "## О проекте",
    "## Карта репозитория",
    "## Команды и проверки",
    "## Правила работы",
    "## Известные подводные камни",
    "## Ведение AGENTS.md",
    "### Что дописывать",
    "### Когда обновлять",
    "### Кто обновляет",
    "### Как обновлять",
    "## Журнал обновлений",
    "## Быстрый старт нового треда",
  ];
  for (const heading of headings) {
    assert.match(agents, new RegExp(`^${heading}$`, "m"), `missing section: ${heading}`);
  }
  assert.ok(agents.length > 2000, "AGENTS.md is too short to be a self-contained instruction list");
});

test("relative markdown links in AGENTS.md resolve", () => {
  const agents = readAgents();
  const links = [...agents.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]);
  assert.ok(links.length > 0, "AGENTS.md has no documentation links");
  for (const link of links) {
    if (/^(?:https?:|mailto:|#)/.test(link)) continue;
    const target = link.split("#")[0];
    assert.ok(target.length > 0, `empty link target: ${link}`);
    assert.ok(existsSync(resolve(root, target)), `broken link in AGENTS.md: ${link}`);
  }
});

test("key files referenced by AGENTS.md exist", () => {
  readAgents();
  const paths = [
    "README.md",
    "package.json",
    "migrations.js",
    "desktop/stage-files.mjs",
    "desktop/build.mjs",
    "desktop/main.mjs",
    "desktop/service.mjs",
    "desktop/preload.cjs",
    "docs/sqlite.md",
    "docs/vault-modes.md",
    "docs/refactor-plan.md",
    ".github/workflows/windows.yml",
    "types/contracts.d.ts",
    "test/fixtures.js",
    "test/agents-md.test.js",
  ];
  for (const path of paths) {
    assert.ok(existsSync(resolve(root, path)), `missing key file referenced by AGENTS.md: ${path}`);
  }
});

test("npm scripts mentioned in AGENTS.md exist in package.json", () => {
  const agents = readAgents();
  const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  const scripts = pkg.scripts ?? {};
  const mentioned = new Set([...agents.matchAll(/npm run ([a-z0-9:-]+)/g)].map((match) => match[1]));
  assert.ok(mentioned.size > 0, "AGENTS.md does not mention any npm run scripts");
  for (const name of mentioned) {
    assert.ok(Object.hasOwn(scripts, name), `unknown npm script in AGENTS.md: ${name}`);
  }
});

test("AGENTS.md update journal has a dated entry", () => {
  const agents = readAgents();
  assert.match(agents, /^\| \d{4}-\d{2}-\d{2} \| .+ \| .+ \|$/m);
});
