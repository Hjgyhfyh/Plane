import assert from "node:assert/strict";
import { test } from "node:test";
import { windowsHelloProvider } from "../desktop/windows-hello.mjs";

test("Windows Hello provider validates inputs before touching the system", async () => {
  await assert.rejects(() => windowsHelloProvider.protectSecret(Buffer.alloc(16)), /Некорректный ключ/);
  await assert.rejects(
    () => windowsHelloProvider.recoverSecret({ keyName: "Plane Vault bad", wrapped: "AAAA" }),
    /Повреждён заголовок ключа Plane/,
  );
  await assert.rejects(
    () => windowsHelloProvider.recoverSecret({ keyName: "Plane Vault 00000000-0000-0000-0000-000000000000", wrapped: "AAAA" }),
    /Повреждён заголовок ключа Plane/,
  );
  await assert.doesNotReject(() => windowsHelloProvider.deleteKey("invalid-name"));
});

test("Windows Hello availability probe never prompts and returns a structured result", async () => {
  const result = await windowsHelloProvider.availability();
  assert.equal(typeof result, "object");
  assert.equal(typeof result.available, "boolean");
  if (!result.available) assert.equal(typeof result.code, "string");
});
