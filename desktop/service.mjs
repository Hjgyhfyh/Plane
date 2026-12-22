import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startPlane } from "../plane-server.js";

const data = join(process.env.LOCALAPPDATA || join(homedir(), ".local", "share"), "Plane");
let server;

process.once("disconnect", () => {
  if (server) server.close(() => process.exit(0));
  else process.exit(0);
});

process.once("message", async ({ token }) => {
  try {
    server = await startPlane({
      settingsFile: join(data, ".env"),
      assets: fileURLToPath(new URL("../dist", import.meta.url)),
      port: 0,
      desktopToken: token,
    });
    process.send({ port: server.address().port });
  } catch (error) {
    process.send({ error: error.message }, () => process.exit(1));
  }
});
