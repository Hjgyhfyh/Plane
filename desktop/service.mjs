import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDiagnostics } from "../diagnostics.js";
import { planeDataDirectory } from "../plane-paths.js";
import { readSettings, startPlane } from "../plane-server.js";
import { createPermitGuard, executeExportBackup, executeExportSession } from "../backup-service.js";
import { openProtectedBackups, restoreProtectedBackups } from "../vault-storage.js";
import { uiText } from "../ui-text.js";
import { vaultPaths } from "../vault-paths.js";

/** @typedef {Awaited<ReturnType<typeof startPlane>>} PlaneServer */

const data = planeDataDirectory(true);
/** @type {PlaneServer | undefined} */
let server;

/** @param {string} code @returns {string} */
function ruError(code) {
  return uiText.ru.errors[code] || code;
}

/** @param {string} code @param {string} [message] @param {Record<string, unknown>} [params] @returns {Error & { code: string, params: Record<string, unknown> }} */
function codedError(code, message = ruError(code), params = {}) {
  return Object.assign(new Error(message), { code, params });
}

/** @param {unknown} code @returns {boolean} */
function knownErrorCode(code) {
  return typeof code === "string" && Object.hasOwn(uiText.ru.errors, code);
}

process.once("disconnect", () => {
  if (server) void server.shutdown().finally(() => process.exit(0));
  else process.exit(0);
});

/** @param {{ code?: string, message?: string }} error @returns {{ error: string, code: string }} */
function serviceError(error) {
  const code = knownErrorCode(error.code) ? /** @type {string} */ (error.code) : "VAULT_SERVICE_START_FAILED";
  const message = knownErrorCode(code) ? ruError(code) : (error.message || "Plane");
  return { error: message, code };
}

process.once("message", async (message) => {
  const { token, keyBytes, recover, restore } =
    /** @type {{ token?: unknown, keyBytes?: unknown, recover?: unknown, restore?: unknown }} */ (message ?? {});
  /** @type {Buffer | undefined} */
  let key;
  try {
    if (typeof token !== "string" || !Array.isArray(keyBytes) || keyBytes.length !== 32 ||
        keyBytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
      throw codedError("VAULT_KEY_NOT_RECEIVED");
    }
    key = Buffer.from(keyBytes);
    keyBytes.fill(0);
    const settings = existsSync(vaultPaths(data).marker) ? {} : await readSettings(join(data, ".env"));
    let protectedStore;
    const nativeBinding = join(dirname(process.execPath), "sqlcipher.node");
    try {
      if (restore !== undefined) {
        if (!restore || typeof restore !== "object" || typeof /** @type {any} */ (restore).path !== "string" ||
            !/** @type {any} */ (restore).path || /** @type {any} */ (restore).path.length > 4096 ||
            /** @type {any} */ (restore).path.includes("\0") ||
            typeof /** @type {any} */ (restore).password !== "string" || !/** @type {any} */ (restore).password ||
            /** @type {any} */ (restore).password.length > 1024) {
          throw codedError("VAULT_RESTORE_PARAMS_INVALID");
        }
        const { path, password } = /** @type {{ path: string, password: string }} */ (restore);
        await restoreProtectedBackups({
          directory: data, nativeBinding, key, backupPath: path, password,
        });
      }
      protectedStore = openProtectedBackups({
        directory: data, nativeBinding, key, settings,
        recover: Boolean(recover),
      });
    } finally {
      key.fill(0);
    }
    server = await startPlane({
      directory: data,
      protectedStore,
      assets: fileURLToPath(new URL("../dist", import.meta.url)),
      port: 0,
      desktopToken: token,
    });
    if (process.connected) {
      process.send?.({ port: /** @type {import("node:net").AddressInfo} */ (server.address()).port });
    }
    const permits = createPermitGuard();
    process.on("message", (raw) => {
      const command = /** @type {any} */ (raw);
      if (!command || typeof command !== "object" || typeof command.requestId !== "string") return;
      const reply = (/** @type {Record<string, unknown>} */ payload) => {
        if (process.connected) process.send?.({ type: "response", requestId: command.requestId, ...payload });
      };
      void (async () => {
        try {
          if (command.type === "export-session") {
            if (!["session", "tdata"].includes(command.format) ||
                typeof command.accountId !== "string" || !/^\d{1,20}$/.test(command.accountId)) {
              throw codedError("EXPORT_ACCOUNT_INVALID");
            }
            const expected = command.format === "tdata" ? "export-tdata" : "export-session";
            const permit = permits.consume(command.permit, expected);
            if (permit.accountId !== command.accountId || permit.format !== command.format) {
              throw codedError("EXPORT_PERMIT_MISMATCH");
            }
            const result = await executeExportSession({
              backups: protectedStore, permit, accountId: command.accountId, format: command.format,
            });
            reply({ ok: true, result });
          } else if (command.type === "export-backup") {
            const permit = permits.consume(command.permit, "export-backup");
            const result = await executeExportBackup({
              backups: protectedStore, permit, options: command.options, password: command.password,
            });
            reply({ ok: true, result });
          } else {
            reply({ ok: false, code: "SERVICE_COMMAND_UNKNOWN", error: ruError("SERVICE_COMMAND_UNKNOWN") });
          }
        } catch (error) {
          const failure = /** @type {{ code?: string, message?: string, params?: Record<string, unknown> }} */ (error);
          const code = knownErrorCode(failure?.code) ? /** @type {string} */ (failure.code) : "EXPORT_OPERATION_FAILED";
          reply({
            ok: false, code,
            error: failure?.message || ruError(code),
            params: failure?.params || {},
          });
        }
      })();
    });
  } catch (error) {
    try {
      createDiagnostics({ directory: data, version: process.env.PLANE_VERSION || undefined }).record({
        module: "service", event: "SERVICE_START", result: "ERROR", count: 1,
      });
    } catch {
      // A diagnostics failure must not hide the startup error.
    }
    const failure = /** @type {{ code?: string, message?: string }} */ (error);
    const failureInfo = serviceError(failure);
    if (process.connected) process.send?.({ error: failureInfo.error, code: failureInfo.code }, () => process.exit(1));
    else process.exit(1);
  } finally {
    key?.fill(0);
  }
});

if (process.connected) process.send?.({ ready: true });
