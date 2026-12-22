import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { writeStringSession } from "@mtcute/core/utils.js";
import { readEncryptedBackupFile } from "../backup-container.js";
import { openProtectedBackups } from "../vault-storage.js";
import { fixtureCredentials, fixtureSession, temporaryDirectory } from "./fixtures.js";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const servicePath = join(projectRoot, "desktop", "service.mjs");

function serviceRuntime() {
  const candidates = [];
  if (process.env.PLANE_TEST_SQLCIPHER) candidates.push(resolve(process.env.PLANE_TEST_SQLCIPHER));
  candidates.push(join(dirname(process.execPath), "sqlcipher.node"));
  for (const binding of candidates) {
    if (!binding || !existsSync(binding)) continue;
    const node = join(dirname(binding), "node.exe");
    if (existsSync(node)) return { node };
    if (binding === join(dirname(process.execPath), "sqlcipher.node")) return { node: process.execPath };
  }
  return null;
}

const runtime = process.platform === "win32" ? serviceRuntime() : null;
const skip = runtime ? false : "SQLCipher desktop runtime is not available in this environment";

test("real desktop service answers export commands and stays alive", { skip, timeout: 60_000 }, async (t) => {
  const directory = await temporaryDirectory(t);
  const key = randomBytes(32);
  const password = "Synthetic service backup password";
  const store = openProtectedBackups({ directory, nativeBinding: join(dirname(runtime.node), "sqlcipher.node"), key });
  try {
    store.saveCredentials(Number(fixtureCredentials.apiId), fixtureCredentials.apiHash);
    store.save({ id: "101", name: "Synthetic service profile" }, writeStringSession(fixtureSession(1)));
  } finally {
    store.close();
  }
  let child;
  try {
    child = fork(servicePath, [], {
      execPath: runtime.node,
      execArgv: [],
      cwd: projectRoot,
      env: { ...process.env, PLANE_DATA_DIR: directory, PLANE_VERSION: "synthetic-service-test" },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      windowsHide: true,
    });
    const inbox = [];
    const waiters = [];
    let exited = null;
    const exitPromise = new Promise((resolveExit) => child.once("exit", (code, signal) => {
      exited = { code, signal };
      for (const waiter of waiters.splice(0)) waiter.reject(new Error(`service exited early: code=${code} signal=${signal}`));
      resolveExit({ code, signal });
    }));
    child.on("message", (message) => {
      const index = waiters.findIndex((waiter) => waiter.predicate(message));
      if (index >= 0) waiters.splice(index, 1)[0].resolve(message);
      else inbox.push(message);
    });
    function waitFor(predicate, timeoutMs = 20_000) {
      const existing = inbox.findIndex(predicate);
      if (existing >= 0) return Promise.resolve(inbox.splice(existing, 1)[0]);
      if (exited) return Promise.reject(new Error(`service exited early: code=${exited.code} signal=${exited.signal}`));
      return new Promise((resolveWait, rejectWait) => {
        const waiter = {
          predicate,
          resolve(message) { clearTimeout(timer); resolveWait(message); },
          reject(error) { clearTimeout(timer); rejectWait(error); },
        };
        const timer = setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) waiters.splice(index, 1);
          rejectWait(new Error("Timed out waiting for the desktop service"));
        }, timeoutMs);
        waiters.push(waiter);
      });
    }
    await waitFor((message) => message?.ready === true);
    const keyBytes = [...key];
    key.fill(0);
    child.send({ token: "synthetic-desktop-token", keyBytes, recover: false });
    keyBytes.fill(0);
    const portMessage = await waitFor((message) => Number.isInteger(message?.port));
    assert.ok(portMessage.port > 0);
    assert.equal(child.exitCode, null);

    const backupPath = join(directory, "synthetic-service.planebackup");
    const backupRequest = randomUUID();
    child.send({
      type: "export-backup",
      requestId: backupRequest,
      permit: { id: randomUUID(), action: "export-backup", path: backupPath, expiresAt: Date.now() + 60_000 },
      options: { sessions: false, credentials: false, proxy: false },
      password,
    });
    const backupResponse = await waitFor((message) => message?.type === "response" && message.requestId === backupRequest);
    assert.equal(backupResponse.ok, true, backupResponse.error);
    assert.equal(backupResponse.result.accounts, 1);
    assert.equal(backupResponse.result.sessions, 0);
    const backupBytes = await readFile(backupPath);
    assert.ok(backupBytes.length > 0);
    const decoded = await readEncryptedBackupFile(backupPath, password);
    assert.equal(decoded.manifest.counts.accounts, 1);
    assert.equal(child.exitCode, null);
    assert.equal(child.connected, true);

    const sessionPath = join(directory, "synthetic-service.session");
    const sessionRequest = randomUUID();
    const sessionPermit = {
      id: randomUUID(), action: "export-session", path: sessionPath, accountId: "101", format: "session",
      expiresAt: Date.now() + 60_000,
    };
    child.send({
      type: "export-session", requestId: sessionRequest, permit: sessionPermit, accountId: "101", format: "session",
    });
    const sessionResponse = await waitFor((message) => message?.type === "response" && message.requestId === sessionRequest);
    assert.equal(sessionResponse.ok, true, sessionResponse.error);
    assert.equal(sessionResponse.result.format, "session");
    assert.equal((await readFile(sessionPath)).subarray(0, 16).toString("binary"), "SQLite format 3\0");
    assert.equal(child.exitCode, null);
    assert.equal(child.connected, true);

    const replayRequest = randomUUID();
    child.send({
      type: "export-session", requestId: replayRequest, permit: sessionPermit, accountId: "101", format: "session",
    });
    const replayResponse = await waitFor((message) => message?.type === "response" && message.requestId === replayRequest);
    assert.equal(replayResponse.ok, false);
    assert.match(replayResponse.error, /уже использовано/);
    assert.equal(child.exitCode, null);
    assert.equal(child.connected, true);
  } finally {
    key.fill(0);
    if (child && child.exitCode === null) {
      const closed = new Promise((resolveClose) => child.once("exit", resolveClose));
      child.disconnect();
      const timer = setTimeout(() => child.kill(), 5_000);
      await closed;
      clearTimeout(timer);
    }
  }
});
