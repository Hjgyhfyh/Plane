import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import express from "express";
import { openBackups } from "./backups.js";
import { planeDataDirectory } from "./plane-paths.js";
import { telegramRoutes } from "./telegram.js";

/**
 * @typedef {import("./types/contracts.js").BackupStore} BackupStore
 * @typedef {import("./types/contracts.js").AppSettings} AppSettings
 * @typedef {import("./types/contracts.js").QueueOptions} QueueOptions
 * @typedef {import("node:http").Server & { shutdown: () => Promise<void> }} PlaneServer
 * @typedef {{
 *   directory?: string, settingsFile?: string, assets?: string, port?: number, desktopToken?: string,
 *   clientFactory?: (options: any) => any,
 *   queueOptions?: QueueOptions, protectedStore?: BackupStore,
 * }} StartPlaneOptions
 */

/** @param {string | undefined} file @returns {Promise<AppSettings>} */
export async function readSettings(file) {
  if (!file) return {};
  try {
    return parseEnv(await readFile(file, "utf8"));
  } catch (error) {
    if (/** @type {{ code?: string }} */ (error).code === "ENOENT") return {};
    throw error;
  }
}

/** @param {StartPlaneOptions} [options] @returns {Promise<PlaneServer>} */
export async function startPlane({
  directory = planeDataDirectory(false), settingsFile, assets, port, desktopToken, clientFactory, queueOptions, protectedStore,
} = {}) {
  const settings = await readSettings(settingsFile);
  const backups = protectedStore ?? openBackups(directory);
  /** @type {{ close: () => Promise<void>, middlewares: any } | undefined} */
  let vite;
  const telegram = telegramRoutes({
    backups,
    clientFactory,
    queueOptions,
    allowCodeReveal: Boolean(desktopToken),
    proxyUrl: backups.setting("telegram-proxy") ?? settings.PLANE_TELEGRAM_PROXY,
    environmentCredentials: {
      apiId: Number(settings.TELEGRAM_API_ID),
      apiHash: settings.TELEGRAM_API_HASH || "",
    },
  });
  let stopping;
  /** @returns {Promise<void>} */
  function closeResources() {
    return stopping ??= /** @type {{ stop: () => Promise<void> }} */ (telegram).stop().finally(async () => {
      backups.close();
      await vite?.close();
    });
  }

  const app = express();
  app.disable("x-powered-by");
  if (desktopToken) {
    app.use((req, res, next) => {
      if (req.get("X-Plane-Desktop") !== desktopToken) return res.sendStatus(403);
      res.set("Content-Security-Policy", [
        "default-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:",
        "object-src 'none'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'",
      ].join("; "));
      next();
    });
  }
  app.use("/api", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    const host = req.get("host");
    const localPort = req.socket.localPort;
    const origin = req.get("origin");
    const localOrigin = `http://${host}`;
    if ((host !== `127.0.0.1:${localPort}` && host !== `localhost:${localPort}`) ||
        (origin && origin !== localOrigin) ||
        (!["GET", "HEAD"].includes(req.method ?? "") && origin !== localOrigin)) {
      return res.status(403).json({ error: "Откройте Plane на локальном адресе." });
    }
    next();
  }, telegram);

  try {
    if (assets) {
      app.use(express.static(assets));
    } else {
      const { createServer } = await import("vite");
      vite = await createServer({ server: { middlewareMode: true } });
      app.use(vite.middlewares);
    }
    const server = await /** @type {Promise<PlaneServer>} */ (new Promise((resolve, reject) => {
      const listener = app.listen(port ?? Number(process.env.PLANE_PORT || settings.PLANE_PORT || 5173),
        "127.0.0.1", (error) => error ? reject(error) : resolve(/** @type {PlaneServer} */ (listener)));
    }));
    server.once("close", () => { void closeResources().catch(() => {}); });
    server.shutdown = async () => {
      const closing = closeResources();
      await new Promise((resolve) => server.close(resolve));
      await closing;
    };
    return server;
  } catch (error) {
    await closeResources();
    throw error;
  }
}
