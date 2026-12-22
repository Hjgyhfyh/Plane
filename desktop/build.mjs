import { execFile, spawn } from "node:child_process";
import { copyFile, cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const tools = dirname(fileURLToPath(import.meta.url));
const project = resolve(tools, "..");
const temp = resolve(tmpdir());
const builder = join(tools, "node_modules/electron-builder/out/cli/cli.js");
const { devDependencies } = JSON.parse(await readFile(join(tools, "package.json"), "utf8"));
if (process.platform !== "win32" || process.arch !== "x64") {
  throw new Error("Сборка Plane рассчитана на Windows x64.");
}
const electron = createRequire(import.meta.url)("electron");
const { stdout } = await promisify(execFile)(process.env.ComSpec, ["/d", "/c", "Start Plane.cmd", "--runtime-path"], {
  cwd: project,
  windowsHide: true,
  timeout: 180_000,
});
const runtime = stdout.trim().split(/\r?\n/).at(-1).replace(/^"|"$/g, "");
if (dirname(resolve(runtime)).toLowerCase() !== resolve(process.env.LOCALAPPDATA, "Plane", "runtime").toLowerCase()) {
  throw new Error("Не удалось найти среду Node.js для Plane.");
}
const runtimeNode = join(runtime, "node.exe");
const npm = join(runtime, "node_modules/npm/bin/npm-cli.js");
const env = { ...process.env };
const pathName = Object.keys(env).find((key) => key.toLowerCase() === "path") || "Path";
env[pathName] = runtime + ";" + (env[pathName] || "");
const stage = await mkdtemp(join(temp, "plane-desktop-"));

function run(node, script, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(node, [script, ...args], { cwd, env, stdio: "inherit", windowsHide: true });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Не удалось собрать Plane. Код завершения ${code}.`));
    });
  });
}

try {
  await run(runtimeNode, npm, ["run", "build"], project);
  await mkdir(join(stage, "desktop"));
  await mkdir(join(stage, "runtime"));
  await Promise.all([
    copyFile(runtimeNode, join(stage, "runtime", "node.exe")),
    copyFile(join(runtime, "LICENSE"), join(stage, "runtime", "LICENSE")),
  ]);
  const files = [
    "package.json", "package-lock.json", "plane-server.js", "telegram.js", "backups.js",
    "backup-import.js", "import-formats.js", "premium.js", "session-health.js", "desktop/main.mjs", "desktop/preload.cjs",
    "desktop/icon.ico", "desktop/electron-builder.yml", "desktop/service.mjs",
  ];
  await Promise.all(files.map((file) => copyFile(join(project, file), join(stage, file))));
  await cp(join(project, "dist"), join(stage, "dist"), { recursive: true });
  await run(runtimeNode, npm, ["ci", "--omit=dev", "--no-audit", "--no-fund"], stage);
  await run(process.execPath, builder, [
    "--win", "--x64", "--publish", "never", "--config", "desktop/electron-builder.yml",
    `--config.electronVersion=${devDependencies.electron}`,
    `--config.electronDist=${dirname(electron)}`,
    `--config.directories.output=${join(project, "release")}`,
  ], stage);
} finally {
  if (dirname(stage) === temp) await rm(stage, { recursive: true, force: true, maxRetries: 3 });
}
