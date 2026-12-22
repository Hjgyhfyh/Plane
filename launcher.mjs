import { execFile, fork, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { constants, createWriteStream, existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseEnv, promisify } from "node:util";
import { vaultPaths } from "./vault-paths.js";

const repository = "Hjgyhfyh/Plane";
const branch = "main";
const versionPattern = /^[a-f0-9]{40}$/;
const installedVersionPattern = /^(?:[a-f0-9]{40}|local-[a-f0-9]{64})$/;
const updateInterval = 120_000;
const source = dirname(fileURLToPath(import.meta.url));
const data = resolve(process.env.LOCALAPPDATA || join(process.env.USERPROFILE, "AppData", "Local"), "Plane");
const installation = join(data, "app");
const versions = join(installation, "versions");
const currentFile = join(installation, "current");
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
let current;

class GitHubError extends Error {}

const exec = promisify(execFile);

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

async function requestGitHub(url, { file, timeout }) {
  const accept = file ? "application/zip" : "application/vnd.github+json";
  try {
    const response = await fetch(url, {
      headers: { Accept: accept },
      signal: AbortSignal.timeout(timeout * 1000),
    });
    if (!response.ok) throw new GitHubError(`${new URL(url).hostname} вернул HTTP ${response.status}.`);
    if (file) await pipeline(response.body, createWriteStream(file));
    else return await response.text();
  } catch (error) {
    if (error instanceof GitHubError) throw error;
    try {
      const { stdout } = await exec(join(system, "curl.exe"), [
        "--disable", "--fail", "--silent", "--show-error", "--location",
        "--proto", "=https", "--proto-redir", "=https",
        "--connect-timeout", "8", "--max-time", String(timeout),
        "--header", "Accept: " + accept,
        ...(file ? ["--output", file] : []),
        url,
      ], { env: shellEnv, windowsHide: true });
      return stdout;
    } catch (fallback) {
      const detail = error.cause?.code ?? fallback.code ?? error.name;
      throw new GitHubError(`Не удалось подключиться к ${new URL(url).hostname} (${detail}).`);
    }
  }
}

async function getGithubVersion() {
  const metadata = await requestGitHub(`https://api.github.com/repos/${repository}/commits/${branch}`, { timeout: 15 });
  let sha;
  try {
    sha = JSON.parse(metadata).sha;
  } catch {
    throw new GitHubError("Не удалось прочитать ответ GitHub.");
  }
  if (!versionPattern.test(sha)) throw new GitHubError("GitHub вернул неизвестную версию.");
  return sha;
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
  const files = await Promise.all(names.map(async (name) => [name, await readFile(join(source, name))]));
  const hash = createHash("sha256");
  for (const [name, bytes] of files) hash.update(`${name}\0${bytes.length}\0`).update(bytes);
  return { version: "local-" + hash.digest("hex"), files };
}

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

async function prepareVersion(version, bundle) {
  const target = join(versions, version);
  const abi = process.versions.modules;
  if (await optionalText(join(target, ".node-abi")) === abi) return;

  const isBundled = version.startsWith("local-");
  console.log(isBundled ? "Plane · сборка из скачанной папки" : `Plane · подготовка версии ${version.slice(0, 7)}`);
  const stage = await mkdtemp(join(versions, "staging-"));
  try {
    if (isBundled) {
      const snapshot = bundle ?? await readBundledSources();
      if (snapshot.version !== version) throw new Error("Исходники локальной версии изменились.");
      await Promise.all(snapshot.files.map(([name, bytes]) => writeFile(join(stage, name), bytes)));
    } else {
      const archive = join(stage, "source.zip");
      await requestGitHub(`https://codeload.github.com/${repository}/zip/${version}`, { file: archive, timeout: 45 });
      await run(join(system, "tar.exe"), ["-xf", archive, "--strip-components", "1"], stage);
      await rm(archive);
    }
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
  const { port: available } = probe.address();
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
    throw new Error("Новая версия Plane не запустилась.");
  } catch (error) {
    await stopServer();
    throw error;
  }
}

async function installUpdate(version, bundle) {
  if (version === current && server?.exitCode === null) return;
  const previous = current;
  await prepareVersion(version, bundle);
  await stopServer();
  try {
    await startServer(version);
    const next = join(installation, "next");
    await writeFile(next, version);
    await rename(next, currentFile);
    current = version;
  } catch (error) {
    await stopServer();
    if (previous && previous !== version) {
      console.log("Plane · возвращаю предыдущую версию");
      await startServer(previous);
    }
    throw error;
  }

  for (const entry of await readdir(versions, { withFileTypes: true })) {
    if (entry.isDirectory() && installedVersionPattern.test(entry.name) && entry.name !== version && entry.name !== previous) {
      await removeInstallDirectory(join(versions, entry.name)).catch(() => {});
    }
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
  const saved = await optionalText(currentFile);
  if (installedVersionPattern.test(saved)) {
    try {
      await prepareVersion(saved);
      await startServer(saved);
      current = saved;
    } catch (error) {
      console.log(`Не удалось запустить установленную версию. ${error.message}`);
    }
  }
  if (!current) {
    try {
      await installUpdate(await getGithubVersion());
    } catch (error) {
      if (!(error instanceof GitHubError)) throw error;
      console.log(`Plane · ${error.message} Запускаю скачанную копию.`);
      const bundle = await readBundledSources();
      await installUpdate(bundle.version, bundle);
    }
  }
  openBrowser(address);

  while (true) {
    try {
      if (!server?.pid || server.exitCode !== null || server.signalCode !== null) await startServer(current);
      await installUpdate(await getGithubVersion());
    } catch (error) {
      console.log(`Plane · проверка обновлений. ${error.message}`);
    }
    await delay(updateInterval);
  }
}

main().catch(async (error) => {
  console.error(`Plane · ${error.message}`);
  await stopServer();
  process.exit(1);
});
