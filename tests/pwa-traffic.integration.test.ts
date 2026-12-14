import { afterAll, beforeAll, expect, it } from "vitest";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { createApplication } from "../apps/api/src/main.js";

let app: NestFastifyApplication;

beforeAll(async () => {
  app = await createApplication();
  await app.init();
});
afterAll(async () => { await app?.close(); });

it("keeps the PWA asset precache out of the API request budget", async () => {
  // Use the static handler even when CI has no web build staged.
  const asset = await app.inject({ method: "HEAD", url: "/sw.js" });
  expect(asset.headers["x-ratelimit-remaining"]).toBeDefined();
  const api = await app.inject({ method: "GET", url: "/api/v1/health/live" });
  expect(api.statusCode).toBe(200);
  expect(Number(api.headers["x-ratelimit-remaining"])).toBe(99);
});

it("preserves the API limit and returns 429 and a retry delay instead of an internal error", async () => {
  const get = () => app.inject({ method: "GET", url: "/api/v1/health/live", remoteAddress: "127.0.0.2" });
  for (let index = 0; index < 100; index++) expect((await get()).statusCode).toBe(200);
  const throttled = await get();
  expect(throttled.statusCode).toBe(429);
  expect(Number(throttled.headers["retry-after"])).toBeGreaterThan(0);
});
