import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import { planeDataDirectory } from "../plane-paths.js";
import { temporaryDirectory } from "./fixtures.js";

test("resolves isolated data directories without touching the working profile", async (t) => {
  const previous = {
    PLANE_DATA_DIR: process.env.PLANE_DATA_DIR,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
  };
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const directory = await temporaryDirectory(t);
  const localAppData = join(directory, "localappdata");
  delete process.env.PLANE_DATA_DIR;
  process.env.LOCALAPPDATA = localAppData;
  assert.equal(planeDataDirectory(true), join(localAppData, "Plane"));
  assert.equal(planeDataDirectory(false), join(localAppData, "Plane-dev"));

  const override = join(directory, "isolated", ".", "profile");
  process.env.PLANE_DATA_DIR = override;
  assert.equal(planeDataDirectory(true), resolve(override));
  assert.equal(planeDataDirectory(false), resolve(override));

  const tempRoot = resolve(tmpdir());
  assert.equal(relative(tempRoot, directory).startsWith(".."), false);
  assert.equal(relative(localAppData, directory).startsWith(".."), true);
});
