import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDiagnostics } from "../diagnostics.js";
import { planeDataDirectory } from "../plane-paths.js";
import { readSettings, startPlane } from "../plane-server.js";
import { openProtectedBackups } from "../vault-storage.js";
import { vaultPaths } from "../vault-paths.js";

/** @typedef {Awaited<ReturnType<typeof startPlane>>} PlaneServer */

const data = planeDataDirectory(true);
/** @type {PlaneServer | undefined} */
let server;

process.once("disconnect", () => {
  if (server) void server.shutdown().finally(() => process.exit(0));
  else process.exit(0);
});

process.once("message", async (message) => {
  const { token, keyBytes, recover } = /** @type {{ token?: unknown, keyBytes?: unknown, recover?: unknown }} */ (message);
  /** @type {Buffer | undefined} */
  let key;
  try {
    if (typeof token !== "string" || !Array.isArray(keyBytes) || keyBytes.length !== 32 ||
        keyBytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
      throw Object.assign(new Error("Служба Plane не получила ключ хранилища."), { code: "VAULT_KEY_NOT_RECEIVED" });
    }
    key = Buffer.from(keyBytes);
    keyBytes.fill(0);
    const settings = existsSync(vaultPaths(data).marker) ? {} : await readSettings(join(data, ".env"));
    let protectedStore;
    try {
      protectedStore = openProtectedBackups({
        directory: data, nativeBinding: join(dirname(process.execPath), "sqlcipher.node"), key, settings,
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
    process.send?.({ port: /** @type {import("node:net").AddressInfo} */ (server.address()).port });
  } catch (error) {
    try {
      createDiagnostics({ directory: data, version: process.env.PLANE_VERSION || undefined }).record({
        module: "service", event: "SERVICE_START", result: "ERROR", count: 1,
      });
    } catch {
      // A diagnostics failure must not hide the startup error.
    }
    const failure = /** @type {{ code?: string, message?: string }} */ (error);
    /** @type {Record<string, string>} */
    const errors = {
      SQLITE_NOTADB: "Не удалось открыть зашифрованную базу. Проверьте ключ или восстановите копию миграции.",
      SQLITE_CORRUPT: "База Plane повреждена. Восстановите копию миграции.",
      SQLITE_BUSY: "Хранилище Plane занято. Закройте другой экземпляр приложения.",
      SQLITE_FULL: "На диске недостаточно места для базы Plane.",
      ENOSPC: "На диске недостаточно места для базы Plane.",
      EBUSY: "Файл базы занят. Закройте другой экземпляр Plane.",
      EPERM: "Plane не удалось заменить файл базы. Проверьте, закрыт ли другой экземпляр приложения.",
    };
    const code = failure.code && Object.hasOwn(errors, failure.code) ? failure.code : "VAULT_SERVICE_START_FAILED";
    const message = errors[failure.code ?? ""] ||
      (failure.code ? "Не удалось открыть локальное хранилище Plane." : /** @type {string} */ (failure.message));
    if (process.connected) process.send?.({ error: message, code }, () => process.exit(1));
    else process.exit(1);
  } finally {
    key?.fill(0);
  }
});

process.send?.({ ready: true });
