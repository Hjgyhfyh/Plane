import express from "express";
import { existsSync } from "node:fs";
import { telegramRoutes } from "./telegram.js";

const settingsFile = process.env.PLANE_ENV_FILE || ".env";
if (existsSync(settingsFile)) process.loadEnvFile(settingsFile);

const app = express();
const port = process.env.PLANE_PORT || 5173;
const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  const host = req.get("host");
  if (!hosts.has(host) || (req.method !== "GET" && req.get("origin") !== `http://${host}`)) {
    return res.status(403).json({ error: "Откройте Plane на локальном адресе." });
  }
  next();
}, telegramRoutes({
  apiId: Number(process.env.TELEGRAM_API_ID),
  apiHash: process.env.TELEGRAM_API_HASH || "",
}));

if (process.argv.includes("--prod")) {
  app.use(express.static("dist"));
} else {
  const { createServer } = await import("vite");
  const vite = await createServer({ server: { middlewareMode: true } });
  app.use(vite.middlewares);
}
const server = app.listen(Number(port), "127.0.0.1", () => {
  console.log(`http://127.0.0.1:${port}`);
});
if (process.connected) {
  process.once("disconnect", () => server.close());
}
