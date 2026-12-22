import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { planeDataDirectory } from "../plane-paths.js";
import { startPlane } from "../plane-server.js";

const data = planeDataDirectory(true);
let server;

process.once("disconnect", () => {
  if (server) void server.shutdown().finally(() => process.exit(0));
  else process.exit(0);
});

process.once("message", async ({ token }) => {
  try {
    server = await startPlane({
      directory: data,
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
