import { fork, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { constants, existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { vaultPaths } from "./vault-paths.js";

const source = dirname(fileURLToPath(import.meta.url));
const data = resolve(process.env.LOCALAPPDATA || join(process.env.USERPROFILE, "AppData", "Local"), "Plane");
const installation = join(data, "app");
const versions = join(installation, "versions");
const settings = join(data, ".env");
const npm = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
const system = join(process.env.SystemRoot || "C:\\Windows", "System32");
const pipeId = createHash("sha256").update(installation.toLowerCase()).digest("hex").slice(0, 24);
const pipePath = "\\\\.\\pipe\\Plane-" + pipeId;
const shellEnv = { ...process.env };
for (const name of ["TELEGRAM_API_ID", "TELEGRAM_API_HASH", "PLANE_TELEGRAM_PROXY", "PLANE_ENV_FILE"]) {
  delete shellEnv[name];
}

let server;
let address = "";
let port;

async function optionalText(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return "";
  }
}

async function prepareSettings() {
  try {
    await copyFile(join(source, ".env"), settings, constants.COPYFILE_EXCL);
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "EEXIST") throw error;
    if (error.code === "ENOENT") {
      try {
        await copyFile(join(source, ".env.example"), settings, constants.COPYFILE_EXCL);
      } catch (exampleError) {
        if (exampleError.code !== "ENOENT" && exampleError.code !== "EEXIST") throw exampleError;
      }
    }
  }
  const configured = Number(parseEnv(await optionalText(settings)).PLANE_PORT || 5174);
  if (!Number.isInteger(configured) || configured < 1 || configured > 65535) {
    throw new Error("Укажите допустимый PLANE_PORT в " + settings);
  }
  return configured;
}

async function readBundledSources() {
  const entries = await readdir(source, { withFileTypes: true });
  const names = entries.filter((entry) => entry.isFile() && (
    /^[\w-]+\.(?:jsx?|css|html)$/.test(entry.name) ||
    ["package.json", "package-lock.json"].includes(entry.name)
  )).map((entry) => entry.name).sort();
  if (!["server.js", "index.html", "package.json", "package-lock.json"].every((name) => names.includes(name))) {
    throw new Error("Для локального запуска распакуйте весь ZIP-архив Plane и запустите Start Plane.cmd из этой папки.");
  }
  let publicNames = [];
  try {
    publicNames = (await readdir(join(source, "public"), { withFileTypes: true }))
      .filter((entry) => entry.isFile() && /^[\w-]+\.(?:js|css|html)$/.test(entry.name))
      .map((entry) => entry.name).sort();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  let desktopNames = [];
  try {
    desktopNames = (await readdir(join(source, "desktop"), { withFileTypes: true }))
      .filter((entry) => entry.isFile() && /^[\w-]+\.(?:jsx?|css|html)$/.test(entry.name))
      .map((entry) => entry.name).sort();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const files = await Promise.all([
    ...names.map(async (name) => [name, await readFile(join(source, name))]),
    ...publicNames.map(async (name) => [`public/${name}`, await readFile(join(source, "public", name))]),
    ...desktopNames.map(async (name) => [`desktop/${name}`, await readFile(join(source, "desktop", name))]),
  ]);
  const hash = createHash("sha256");
  for (const [name, bytes] of files) hash.update(`${name}\0${bytes.length}\0`).update(bytes);
  return { version: "local-" + hash.digest("hex"), files };
}

/** @returns {Promise<void>} */
function run(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: shellEnv, stdio: "inherit", windowsHide: true });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Команда завершилась с кодом ${code}: ${args[0]}`));
    });
  });
}

async function removeInstallDirectory(path) {
  const target = resolve(path);
  if (dirname(target) !== versions) throw new Error("Неверная папка установки.");
  await rm(target, { recursive: true, force: true, maxRetries: 3 });
}

async function prepareVersion({ version, files }) {
  const target = join(versions, version);
  const abi = process.versions.modules;
  if (await optionalText(join(target, ".node-abi")) === abi) return;

  console.log("Plane · сборка из скачанной папки");
  const stage = await mkdtemp(join(versions, "staging-"));
  try {
    await Promise.all(files.map(async ([name, bytes]) => {
      const path = join(stage, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes);
    }));
    await run(process.execPath, [npm, "ci", "--include=dev", "--no-audit", "--no-fund"], stage);
    await run(process.execPath, [npm, "run", "build"], stage);
    await writeFile(join(stage, ".node-abi"), abi);
    await removeInstallDirectory(target);
    await rename(stage, target);
  } finally {
    await removeInstallDirectory(stage);
  }
}

async function findPort(preferred) {
  const probe = createServer();
  try {
    probe.listen(preferred, "127.0.0.1");
    await once(probe, "listening");
  } catch (error) {
    if (error.code !== "EADDRINUSE") throw error;
    probe.listen(0, "127.0.0.1");
    await once(probe, "listening");
  }
  const { port: available } = /** @type {import("node:net").AddressInfo} */ (probe.address());
  await new Promise((resolve) => probe.close(resolve));
  return available;
}

async function stopServer() {
  const child = server;
  server = undefined;
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  const timer = setTimeout(() => child.kill(), 4_000);
  try {
    if (child.connected) child.disconnect();
    await exited;
  } finally {
    clearTimeout(timer);
  }
}

async function startServer(version) {
  server = fork("server.js", ["--prod"], {
    cwd: join(versions, version),
    env: { ...shellEnv, PLANE_DATA_DIR: data, PLANE_ENV_FILE: settings, PLANE_PORT: String(port), PLANE_VERSION: version },
    windowsHide: true,
  });
  let spawnError;
  server.once("error", (error) => { spawnError = error; });
  try {
    for (let attempt = 0; attempt < 40; attempt++) {
      if (spawnError) throw spawnError;
      if (server.exitCode !== null) break;
      try {
        const response = await fetch(address + "/api/config", { signal: AbortSignal.timeout(500) });
        if (response.ok && (await response.json()).version === version) return;
      } catch {
        // Wait for the local server to start.
      }
      await delay(250);
    }
    throw new Error("Локальная служба Plane не запустилась.");
  } catch (error) {
    await stopServer();
    throw error;
  }
}

function openBrowser(url) {
  const browser = spawn(join(system, "rundll32.exe"), ["url.dll,FileProtocolHandler", url], {
    stdio: "ignore",
    windowsHide: true,
  });
  browser.on("error", () => console.log(url));
  browser.unref();
}

async function main() {
  const { key, marker, recovery } = vaultPaths(data);
  if ([key, marker, recovery].some((file) => existsSync(file))) {
    throw new Error("Это хранилище защищено. Запустите установленное приложение Plane для Windows.");
  }
  const lock = createServer((socket) => socket.end(address && server ? address : ""));
  lock.listen(pipePath);
  try {
    await once(lock, "listening");
  } catch (error) {
    if (error.code !== "EADDRINUSE") throw error;
    const connection = connect(pipePath).setEncoding("utf8");
    let url = "";
    for await (const chunk of connection) url += chunk;
    if (/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) openBrowser(url);
    else console.log("Plane уже запускается.");
    return;
  }

  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, async () => {
      await stopServer();
      process.exit(0);
    });
  }

  await mkdir(versions, { recursive: true });
  const preferred = await prepareSettings();
  port = await findPort(preferred);
  address = `http://127.0.0.1:${port}`;
  if (port !== preferred) console.log(`Порт ${preferred} занят. Plane откроется на ${port}.`);
  const bundle = await readBundledSources();
  await prepareVersion(bundle);
  await startServer(bundle.version);
  openBrowser(address);

  while (true) {
    if (server?.exitCode === null && server.signalCode === null) await once(server, "exit");
    await delay(5_000);
    try {
      await startServer(bundle.version);
    } catch (error) {
      console.log(`Plane · ${error.message}`);
    }
  }
}

main().catch(async (error) => {
  console.error(`Plane · ${error.message}`);
  await stopServer();
  process.exit(1);
});
