import { once } from "node:events";
import { existsSync } from "node:fs";
import express from "express";
import { telegramRoutes } from "./telegram.js";

export async function startPlane({ settingsFile = ".env", assets, port, desktopToken } = {}) {
  if (existsSync(settingsFile)) process.loadEnvFile(settingsFile);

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
    if ((host !== `127.0.0.1:${localPort}` && host !== `localhost:${localPort}`) ||
        (req.method !== "GET" && req.get("origin") !== `http://${host}`)) {
      return res.status(403).json({ error: "Откройте Plane на локальном адресе." });
    }
    next();
  }, telegramRoutes({
    apiId: Number(process.env.TELEGRAM_API_ID),
    apiHash: process.env.TELEGRAM_API_HASH || "",
  }));

  if (assets) {
    app.use(express.static(assets));
  } else {
    const { createServer } = await import("vite");
    const vite = await createServer({ server: { middlewareMode: true } });
    app.use(vite.middlewares);
  }
  const server = app.listen(port ?? Number(process.env.PLANE_PORT || 5173), "127.0.0.1");
  await once(server, "listening");
  return server;
}
