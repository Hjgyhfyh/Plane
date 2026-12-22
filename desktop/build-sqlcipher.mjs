import { execFile } from "node:child_process";
import { copyFile, cp, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const tag = "v4.22.0";
const commit = "9c847bda1c2a24f1fdec634399529253163766fc";

/**
 * @param {{ work: string, stage: string, node: string, npm: string,
 *   run: (node: string, script: string, args: string[], cwd: string, overrides?: Record<string, string>) => Promise<void> }} options
 */
export async function buildSqlCipher({ work, stage, node, npm, run }) {
  const source = join(work, "sqlcipher");
  await exec("git", ["clone", "--quiet", "--depth", "1", "--branch", tag, "https://github.com/sqlcipher/sqlcipher.git", source], {
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, windowsHide: true, timeout: 180_000,
  });
  const { stdout: head } = await exec("git", ["rev-parse", "HEAD"], { cwd: source, windowsHide: true });
  if (head.trim() !== commit) throw new Error("Коммит SQLCipher отличается от зафиксированной версии.");

  const vswhere = join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft Visual Studio", "Installer", "vswhere.exe");
  const { stdout } = await exec(vswhere, [
    "-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
    "-property", "installationPath",
  ], { windowsHide: true });
  const visualStudio = stdout.trim();
  if (!visualStudio) throw new Error("Для сборки SQLCipher нужны Visual Studio Build Tools с C++ и Windows SDK.");
  const vcvars = join(visualStudio, "VC", "Auxiliary", "Build", "vcvars64.bat");
  await writeFile(join(source, "plane-amalgamation.cmd"), [
    "@echo off",
    'call "%PLANE_VCVARS%" >nul',
    "if errorlevel 1 exit /b 1",
    "nmake /nologo /f Makefile.msc sqlite3.c",
    "",
  ].join("\r\n"), "ascii");
  await run(/** @type {string} */ (process.env.ComSpec), "/d", ["/c", "plane-amalgamation.cmd"], source, { PLANE_VCVARS: vcvars });

  const addon = join(work, "sqlcipher-addon");
  const library = join(stage, "node_modules", "better-sqlite3");
  await cp(library, addon, { recursive: true });
  const gyp = resolve(dirname(npm), "../node_modules/node-gyp/bin/node-gyp.js");
  const defines = [
    "SQLITE_HAS_CODEC", "SQLCIPHER_CRYPTO_OPENSSL", "SQLITE_TEMP_STORE=2",
    "SQLITE_EXTRA_INIT=sqlcipher_extra_init", "SQLITE_EXTRA_INIT_MUTEXED=sqlcipher_extra_init",
    "SQLITE_EXTRA_SHUTDOWN=sqlcipher_extra_shutdown",
  ].map((flag) => "/D" + flag);
  // The packaged node.exe exports OpenSSL and supplies the Windows import library via node-gyp.
  await run(node, gyp, ["rebuild", "--arch=x64", `--sqlite3=${source}`], addon, { CL: defines.join(" "), _CL_: "" });

  const binding = join(stage, "runtime", "sqlcipher.node");
  await copyFile(join(addon, "build", "Release", "better_sqlite3.node"), binding);
  await copyFile(join(source, "LICENSE.md"), join(stage, "runtime", "SQLCipher-LICENSE.md"));
  await run(node, "-e", [`
    const Database = require(process.argv[1]);
    const db = new Database(":memory:", { nativeBinding: process.argv[2] });
    const version = db.pragma("cipher_version", { simple: true });
    db.close();
    if (version !== "4.22.0 community") throw new Error("Unexpected SQLCipher version: " + version);
    console.log("SQLCipher " + version);
  `, library, binding], stage);
}
