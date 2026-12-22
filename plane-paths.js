import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** @param {boolean} desktop */
export function planeDataDirectory(desktop) {
  const override = process.env.PLANE_DATA_DIR;
  const local = process.env.LOCALAPPDATA || join(homedir(), ".local", "share");
  return override ? resolve(override) : join(local, desktop ? "Plane" : "Plane-dev");
}
