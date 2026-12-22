import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { temporaryDirectory } from "./fixtures.js";

test("the source launcher starts the manually supplied bundle without checking GitHub", {
  skip: process.platform !== "win32", timeout: 15_000,
}, async (t) => {
  const directory = await temporaryDirectory(t);
  const source = join(directory, "source");
  const localAppData = join(directory, "localappdata");
  const outbound = join(directory, "outbound.txt");
  const files = {
    "index.html": "<!doctype html>",
    "package-lock.json": "{}",
    "package.json": '{"type":"module"}',
    "server.js": `import { createServer } from "node:http";
      process.once("disconnect", () => process.exit());
      createServer((_, res) => res.end(JSON.stringify({version: process.env.PLANE_VERSION})))
        .listen(Number(process.env.PLANE_PORT), "127.0.0.1");`,
    "vault-paths.js": await readFile(new URL("../vault-paths.js", import.meta.url)),
  };
  const hash = createHash("sha256");
  for (const [name, content] of Object.entries(files).sort()) {
    const bytes = Buffer.from(content);
    hash.update(`${name}\0${bytes.length}\0`).update(bytes);
  }
  const cached = join(localAppData, "Plane", "app", "versions", "local-" + hash.digest("hex"));
  await Promise.all([mkdir(source), mkdir(cached, { recursive: true })]);
  const guard = join(source, "guard.mjs");
  await Promise.all([
    ...Object.entries(files).flatMap(([name, content]) => [writeFile(join(source, name), content), writeFile(join(cached, name), content)]),
    copyFile(new URL("../launcher.mjs", import.meta.url), join(source, "launcher.mjs")),
    writeFile(join(cached, ".node-abi"), process.versions.modules),
    writeFile(outbound, ""),
    writeFile(guard, `import childProcess from "node:child_process";
      import { EventEmitter } from "node:events";
      import { appendFileSync } from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      const spawn = childProcess.spawn;
      childProcess.spawn = (executable, ...args) => {
        if (!executable.toLowerCase().endsWith("rundll32.exe")) return spawn(executable, ...args);
        const browser = new EventEmitter();
        browser.unref = () => {};
        queueMicrotask(() => browser.emit("error", new Error("Synthetic browser")));
        return browser;
      };
      syncBuiltinESMExports();
      const local = globalThis.fetch;
      globalThis.fetch = (url, options) => {
        if (new URL(url).hostname === "127.0.0.1") return local(url, options);
        appendFileSync(process.env.PLANE_LAUNCHER_TEST_OUTBOUND, url + "\\n");
        return Promise.resolve(new Response(null, {status: 503}));
      };`),
  ]);
  const child = spawn(process.execPath, ["--import", pathToFileURL(guard).href, join(source, "launcher.mjs")], {
    cwd: directory, windowsHide: true,
    env: { ...process.env, LOCALAPPDATA: localAppData, PLANE_LAUNCHER_TEST_OUTBOUND: outbound },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (chunk) => { log += chunk; });
  child.stderr.on("data", (chunk) => { log += chunk; });
  try {
    for (let attempt = 0; attempt < 120 && !/^http:\/\/127\.0\.0\.1:\d+/m.test(log) && child.exitCode === null; attempt++) {
      await wait(50);
    }
    assert.match(log, /^http:\/\/127\.0\.0\.1:\d+/m);
    assert.equal(await readFile(outbound, "utf8"), "");
  } finally {
    if (child.exitCode === null) {
      const closed = once(child, "exit");
      child.kill();
      await closed;
    }
  }
});
