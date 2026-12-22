import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { planeDataDirectory } from "../plane-paths.js";
import { readSettings, startPlane } from "../plane-server.js";
import { createPermitGuard, executeExportBackup, executeExportSession } from "../backup-service.js";
import { openProtectedBackups, restoreProtectedBackups } from "../vault-storage.js";
import { vaultPaths } from "../vault-paths.js";

const data = planeDataDirectory(true);
let server;

process.once("disconnect", () => {
  if (server) void server.shutdown().finally(() => process.exit(0));
  else process.exit(0);
});

function serviceError(error) {
  const errors = {
    SQLITE_NOTADB: "Не удалось открыть зашифрованную базу. Проверьте ключ или восстановите копию миграции.",
    SQLITE_CORRUPT: "База Plane повреждена. Восстановите копию миграции.",
    SQLITE_BUSY: "Хранилище Plane занято. Закройте другой экземпляр приложения.",
    SQLITE_FULL: "На диске недостаточно места для базы Plane.",
    ENOSPC: "На диске недостаточно места для базы Plane.",
    EBUSY: "Файл базы занят. Закройте другой экземпляр Plane.",
    EPERM: "Plane не удалось заменить файл базы. Проверьте, закрыт ли другой экземпляр приложения.",
  };
  return errors[error.code] || (error.code ? "Не удалось открыть локальное хранилище Plane." : error.message);
}

process.once("message", async (message) => {
  let key;
  try {
    const { token, keyBytes, recover, restore } = /** @type {any} */ (message ?? {});
    if (typeof token !== "string" || !Array.isArray(keyBytes) || keyBytes.length !== 32 ||
        keyBytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
      throw new Error("Служба Plane не получила ключ хранилища.");
    }
    key = Buffer.from(keyBytes);
    keyBytes.fill(0);
    const settings = existsSync(vaultPaths(data).marker) ? {} : await readSettings(join(data, ".env"));
    let protectedStore;
    const nativeBinding = join(dirname(process.execPath), "sqlcipher.node");
    try {
      if (restore !== undefined) {
        if (!restore || typeof restore !== "object" || typeof restore.path !== "string" || !restore.path ||
            restore.path.length > 4096 || restore.path.includes("\0") ||
            typeof restore.password !== "string" || !restore.password || restore.password.length > 1024) {
          throw new Error("Не удалось прочитать параметры восстановления резервной копии.");
        }
        await restoreProtectedBackups({
          directory: data, nativeBinding, key, backupPath: restore.path, password: restore.password,
        });
      }
      protectedStore = openProtectedBackups({
        directory: data, nativeBinding, key, settings, recover,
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
    if (process.connected) process.send({ port: server.address().port });
    const permits = createPermitGuard();
    process.on("message", (raw) => {
      const command = /** @type {any} */ (raw);
      if (!command || typeof command !== "object" || typeof command.requestId !== "string") return;
      const reply = (payload) => {
        if (process.connected) process.send({ type: "response", requestId: command.requestId, ...payload });
      };
      void (async () => {
        try {
          if (command.type === "export-session") {
            if (!["session", "tdata"].includes(command.format) ||
                typeof command.accountId !== "string" || !/^\d{1,20}$/.test(command.accountId)) {
              throw new Error("Проверьте аккаунт и формат экспорта.");
            }
            const expected = command.format === "tdata" ? "export-tdata" : "export-session";
            const permit = permits.consume(command.permit, expected);
            if (permit.accountId !== command.accountId || permit.format !== command.format) {
              throw new Error("Разрешение выдано для другого аккаунта или формата.");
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
            reply({ ok: false, error: "Неизвестная команда службы Plane." });
          }
        } catch (error) {
          reply({ ok: false, error: error?.message || "Не удалось выполнить операцию экспорта." });
        }
      })();
    });
  } catch (error) {
    const errorMessage = serviceError(error);
    if (process.connected) process.send({ error: errorMessage }, () => process.exit(1));
    else process.exit(1);
  } finally {
    key?.fill(0);
  }
});

if (process.connected) process.send({ ready: true });
