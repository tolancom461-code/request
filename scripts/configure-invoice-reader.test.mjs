import test from "node:test";
import assert from "node:assert/strict";
import { parseEnv } from "node:util";
import { settingsFor, verify } from "./configure-invoice-reader.mjs";

const example = "sk-" + "test-only".repeat(2);
test("adds or rotates just the local settings, preserving other values and line endings", () => {
  const before = "EXAMPLE='a#b'\r\nROM_INVOICE_MODEL=gpt-mock\r\nOTHER=ok";
  const next = settingsFor(before, example);
  assert.equal(parseEnv(next).EXAMPLE, "a#b");
  assert.equal(parseEnv(next).OTHER, "ok");
  assert.equal(parseEnv(next).DEEPSEEK_API_KEY, example);
  assert.equal(parseEnv(next).ROM_INVOICE_MODEL, "deepseek-flash");
  assert.equal(parseEnv(next).ROM_INVOICE_ATTEMPTS, "1");
  assert.equal(settingsFor(next, example), next);
  assert.equal(next.replaceAll("\r\n", "").includes("\n"), false);
});
test("rejects multiline input or repeated key assignments", () => {
  assert.throws(() => settingsFor("", example + "\nOTHER=unsafe"));
  assert.throws(() => settingsFor("DEEPSEEK_API_KEY=\nDEEPSEEK_API_KEY=\n", example));
});
test("only accepts the configured model on a successful response", async t => {
  const http = t.mock.method(globalThis, "fetch", async () => Response.json({ data: [{ id: "other" }] }));
  assert.equal(await verify(example), false);
  http.mock.mockImplementation(async () => Response.json({ data: [{ id: "deepseek-flash" }] }));
  assert.equal(await verify(example), true);
  http.mock.mockImplementation(async () => new Response("", { status: 401 }));
  assert.equal(await verify(example), false);
  assert.equal(http.mock.calls[0].arguments[0], "https://api.deepseek.com/models");
  assert.equal(http.mock.calls[0].arguments[1].body, undefined);
});
