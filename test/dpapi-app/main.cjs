const { app, safeStorage } = require("electron");
const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { userInfo } = require("node:os");

const [mode, root] = process.argv.slice(2);
const expected = "synthetic Windows profile fixture";
const profile = join(root, mode === "deny" ? "copied-profile" : "original-profile");
mkdirSync(profile, { recursive: true });
app.setPath("userData", profile);
app.whenReady().then(async () => {
  const file = join(root, "synthetic-protected-key");
  const identity = join(root, "original-identity");
  if (mode === "create") {
    if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error("Windows protector unavailable");
    writeFileSync(file, await safeStorage.encryptStringAsync(expected));
    writeFileSync(identity, userInfo().username);
  } else {
    const encrypted = readFileSync(file);
    if ((userInfo().username !== readFileSync(identity, "utf8")) !== (mode === "deny")) {
      throw new Error("Unexpected Windows test identity");
    }
    let result;
    try {
      result = await safeStorage.decryptStringAsync(encrypted).then((value) => value.result);
    } catch (error) {
      if (mode !== "deny") throw error;
    }
    if ((result === expected) !== (mode === "read")) {
      throw new Error("Unexpected Windows profile decryption result");
    }
  }
  writeFileSync(join(root, mode + ".passed"), "ok");
  app.quit();
}).catch((error) => {
  console.error(error.message);
  app.exit(1);
});
