import { startPlane } from "./plane-server.js";

const server = await startPlane({
  settingsFile: process.env.PLANE_ENV_FILE,
  assets: process.argv.includes("--prod") ? "dist" : undefined,
});
console.log(`http://127.0.0.1:${/** @type {import("node:net").AddressInfo} */ (server.address()).port}`);
if (process.connected) {
  process.once("disconnect", () => { void server.shutdown(); });
}
