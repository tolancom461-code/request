import { afterEach, expect, it, vi } from "vitest";
import { serverTiming, startTiming, timed, timedQuery } from "../apps/api/src/operation-timing.js";

afterEach(() => { vi.restoreAllMocks(); });

it("counts overlapping Prisma calls once, including the failed call, without disclosing its error", async () => {
  let ms = 0;
  vi.spyOn(performance, "now").mockImplementation(() => ms);
  await startTiming(async () => {
    let finish!: () => void;
    const pending = timedQuery(() => new Promise<void>(resolve => { finish = resolve; }));
    ms = 2;
    await expect(timedQuery(async () => {
      ms = 7;
      throw new Error("private detail");
    })).rejects.toThrow("private detail");
    ms = 8;
    finish();
    await pending;
    ms = 16;
    await timedQuery(async () => { ms = 19; });
    expect(serverTiming(20)).toBe('rom;dur=20.0, db;dur=11.0;desc="3 calls", db_max;dur=8.0');
  });
});

it("isolates concurrent requests and preserves the return value outside measured routes", async () => {
  const run = (phase: "pricing" | "grants", count: number) => startTiming(async () => {
    await timed(phase, async () => {
      for (let i = 0; i < count; i++) await timedQuery(async () => i);
    });
    return serverTiming(10);
  });
  const [a, b] = await Promise.all([run("pricing", 3), run("grants", 1)]);
  expect(a).toContain('desc="3 calls"');
  expect(a).not.toContain("grants");
  expect(b).toContain('desc="1 calls"');
  expect(b).not.toContain("pricing");
  expect(await timedQuery(async () => 42)).toBe(42);
  expect(serverTiming(1)).toBe("rom;dur=1.0");
});
