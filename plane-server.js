import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import express from "express";
import { openBackups } from "./backups.js";
import { createDiagnostics } from "./diagnostics.js";
import { planeDataDirectory } from "./plane-paths.js";
import { telegramRoutes } from "./telegram.js";
import { readTheme, validTheme, writeTheme } from "./theme-settings.js";

/**
 * @typedef {import("./types/contracts.js").BackupStore} BackupStore
 * @typedef {import("./types/contracts.js").AppSettings} AppSettings
 * @typedef {import("./types/contracts.js").QueueOptions} QueueOptions
 * @typedef {import("node:http").Server & { shutdown: () => Promise<void> }} PlaneServer
 * @typedef {{
 *   directory?: string, settingsFile?: string, assets?: string, port?: number, desktopToken?: string,
 *   clientFactory?: (options: any) => any,
 *   queueOptions?: QueueOptions, protectedStore?: BackupStore,
 *   proxyCheck?: (profile: any, options?: any) => Promise<any>, proxyCheckOptions?: any, version?: string,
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
  proxyCheck, proxyCheckOptions, version,
} = {}) {
  const settings = await readSettings(settingsFile);
  const backups = protectedStore ?? openBackups(directory);
  const diagnostics = createDiagnostics({
    directory, version: version ?? (process.env.PLANE_VERSION || undefined),
  });
  /** @type {{ close: () => Promise<void>, middlewares: any } | undefined} */
  let vite;
  const telegram = telegramRoutes({
    backups,
    diagnostics,
    clientFactory,
    queueOptions,
    proxyCheck,
    proxyCheckOptions,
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
  function localApi(req, res, next) {
    res.set("Cache-Control", "no-store");
    const host = req.get("host");
    const localPort = req.socket.localPort;
    const origin = req.get("origin");
    const localOrigin = `http://${host}`;
    if ((host !== `127.0.0.1:${localPort}` && host !== `localhost:${localPort}`) ||
        (origin && origin !== localOrigin) ||
        (!["GET", "HEAD"].includes(req.method ?? "") && origin !== localOrigin)) {
      return res.status(403).json({ error: "LOCAL_ORIGIN_REQUIRED", code: "LOCAL_ORIGIN_REQUIRED", params: {} });
    }
    next();
  }
  const diagnosticsApi = express.Router();
  diagnosticsApi.get("/", (_, res) => res.json(diagnostics.read({ limit: 200 })));
  diagnosticsApi.get("/archive", async (_, res) => {
    try {
      const archive = await diagnostics.archive();
      res.set({
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="plane-diagnostics-${archive.operationId.slice(0, 8)}.zip"`,
        "Content-Length": String(archive.buffer.length),
      });
      diagnostics.record({
        module: "diagnostics", event: "DIAGNOSTICS_ARCHIVE", result: "OK",
        operationId: archive.operationId, count: archive.entryCount,
      });
      res.send(archive.buffer);
    } catch {
      diagnostics.record({
        module: "diagnostics", event: "DIAGNOSTICS_ARCHIVE", result: "ERROR", count: 0,
      });
      res.status(500).json({ error: "Не удалось подготовить архив диагностики." });
    }
  });

  const preferences = express.Router();
  preferences.get("/theme", (_req, res) => res.json({ theme: readTheme(directory) }));
  preferences.post("/theme", express.json({ limit: "1kb" }), (req, res) => {
    const theme = req.body?.theme;
    if (!validTheme(theme)) return res.status(400).json({ error: "Тема оформления не поддерживается." });
    try {
      writeTheme(directory, theme);
    } catch {
      return res.status(500).json({ error: "Не удалось сохранить тему оформления." });
    }
    res.sendStatus(204);
  });
  preferences.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error?.type === "entity.too.large" ? 413 : 400;
    res.status(status).json({ error: "Проверьте данные для запроса." });
  });
  app.use("/api", localApi);
  app.use("/api/diagnostics", diagnosticsApi);
  app.use("/api/preferences", preferences);
  app.use("/api", telegram);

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
      diagnostics.record({ module: "service", event: "SERVICE_STOP", result: "OK", count: 1 });
    };
    diagnostics.record({ module: "service", event: "SERVICE_START", result: "OK", count: 1 });
    return server;
  } catch (error) {
    diagnostics.record({ module: "service", event: "SERVICE_START", result: "ERROR", count: 1 });
    await closeResources();
    throw error;
  }
}
