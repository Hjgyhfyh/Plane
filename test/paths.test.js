import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { planeDataDirectory } from "../plane-paths.js";

test("uses an isolated dev data directory and honors PLANE_DATA_DIR", () => {
  const original = {
    PLANE_DATA_DIR: process.env.PLANE_DATA_DIR,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    USERPROFILE: process.env.USERPROFILE,
    HOME: process.env.HOME,
  };
  try {
    process.env.LOCALAPPDATA = resolve("synthetic-local-app-data");
    delete process.env.PLANE_DATA_DIR;
    const desktop = planeDataDirectory(true);
    const dev = planeDataDirectory(false);
    assert.equal(desktop, resolve("synthetic-local-app-data", "Plane"));
    assert.equal(dev, resolve("synthetic-local-app-data", "Plane-dev"));
    assert.notEqual(desktop, dev);

    process.env.PLANE_DATA_DIR = resolve("synthetic-isolated-data");
    assert.equal(planeDataDirectory(false), resolve("synthetic-isolated-data"));
    assert.equal(planeDataDirectory(true), resolve("synthetic-isolated-data"));
  } finally {
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
