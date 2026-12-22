import "reflect-metadata";
import { Controller, Get, Inject, Module, Post, Req, Res } from "@nestjs/common";
import { APP_GUARD, NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import cookie from "@fastify/cookie";
import type { FastifyReply, FastifyRequest } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaService } from "../src/prisma.service.js";
import { SessionService } from "../src/session.service.js";
import { SessionEvents, SessionEventsController } from "../src/session-events.service.js";
import { AdminService } from "../src/admin.service.js";
import { AccessGuard, AccessService, Permissions } from "../src/security.js";

type Stored = { id: string; userId: string; csrfToken: string; createdAt: Date; lastSeenAt: Date; expiresAt: Date };
const rows = new Map<string, Stored>();
let inactive = false;
const prisma = {
  $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(prisma),
  user: {
    findUnique: async () => ({ id: "employee", status: inactive ? "inactive" : "active", roles: [], branchScopes: [] }),
    update: async ({ data }: { data: { status: string } }) => {
      inactive = data.status === "inactive";
      return { id: "employee", status: data.status };
    },
    findMany: async () => inactive ? [{ id: "employee" }] : [],
  },
  auditLog: { create: async () => ({}) },
  $queryRaw: async (query: TemplateStringsArray, userId: string) => query.join("").includes("FOR UPDATE")
    ? (inactive ? [] : [{ updatedAt: new Date(start) }]) : [{
    id: userId, username: userId, email: null, roleCode: null, permissionCode: null, branchId: null,
  }],
  $executeRaw: async (query: TemplateStringsArray, lastSeenAt: Date, expiresAt: Date, id: string, cutoff: Date) => {
    if (!query.join("").includes("UPDATE server_sessions")) throw new Error("Unexpected write");
    const current = rows.get(id);
    if (!current || current.lastSeenAt >= cutoff) return 0;
    rows.set(id, { ...current, lastSeenAt, expiresAt });
    return 1;
  },
  serverSession: {
    findMany: async ({ where }: { where: { userId: string } }) => [...rows.values()].filter(row => row.userId === where.userId),
    deleteMany: async ({ where }: { where: { userId: string } | { id: string } }) => {
      const before = rows.size;
      for (const row of rows.values()) if ("id" in where ? row.id === where.id : row.userId === where.userId) rows.delete(row.id);
      return { count: before - rows.size };
    },
    create: async ({ data }: { data: Stored }) => { rows.set(data.id, data); return data; },
    findUnique: async ({ where }: { where: { id: string } }) => rows.get(where.id) ?? null,
    delete: async ({ where }: { where: { id: string } }) => rows.delete(where.id),
  },
};
@Controller("session-probe")
@Permissions()
class ProbeController {
  constructor(@Inject(SessionService) private readonly sessions: SessionService) {}
  @Get() get() { return { authenticated: true }; }
  @Post("logout") async logout(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    await this.sessions.destroy(this.sessions.requestSessionId(request));
    this.sessions.clearCookie(reply);
    return { success: true };
  }
}
@Module({
  controllers: [ProbeController, SessionEventsController],
  providers: [
    AdminService,
    SessionEvents,
    SessionService,
    AccessService,
    { provide: PrismaService, useValue: prisma },
    { provide: APP_GUARD, useClass: AccessGuard },
  ],
})
class ProbeModule {}

const start = Date.parse("2026-11-23T12:00:00Z");
const minute = 60_000;
let app: NestFastifyApplication;
let sessions: SessionService;
let clock: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  rows.clear();
  inactive = false;
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("SESSION_SECRET", "session-renewal-isolated-test-secret");
  vi.stubEnv("SESSION_COOKIE_NAME", "__Host-session");
  vi.stubEnv("SESSION_IDLE_MINUTES", "30");
  vi.stubEnv("SESSION_ABSOLUTE_HOURS", "1");
  vi.stubEnv("PUBLIC_APP_ORIGIN", "http://localhost:5173");
  vi.stubEnv("REDIS_URL", undefined);
  clock = vi.spyOn(Date, "now").mockReturnValue(start);
  app = await NestFactory.create<NestFastifyApplication>(ProbeModule, new FastifyAdapter(), { logger: false });
  await app.register(cookie as never);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  sessions = app.get(SessionService);
});
afterEach(async () => {
  await app?.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("Session renewal through protected HTTP requests", () => {
  it("rechecks the account before issuing a login and drops pre-upgrade sessions on reactivation", async () => {
    const original = await sessions.createForLogin("employee", new Date(start));
    inactive = true;
    await expect(sessions.createForLogin("employee", new Date(start))).rejects.toThrow("Invalid credentials.");
    await app.get(AdminService).updateUser("employee", { status: "active" }, "admin");
    expect(await sessions.get(original.id)).toBeNull();
    await expect(sessions.createForLogin("employee", new Date(start - 1))).rejects.toThrow("Invalid credentials.");
    expect(rows.size).toBe(0);
  });

  it("notifies both devices, leaves other accounts alone and rejects old cookies even after reactivation", async () => {
    const admin = app.get(AdminService);
    const events = app.get(SessionEvents);
    const phone = await sessions.create("employee");
    const desktop = await sessions.create("employee");
    const other = await sessions.create("admin");
    const streams = [phone, desktop, other].map(session => events.open(session));
    const probe = (id: string) => app.inject({ url: "/session-probe", headers: { cookie: "session=" + id } });
    await expect(admin.updateUser("employee", { status: "inactive" }, "employee")).rejects.toThrow(/own/);
    expect(rows.size).toBe(3);
    await admin.updateUser("employee", { status: "inactive" }, "admin");
    expect([...rows.keys()]).toEqual([other.id]);
    expect(streams.map(stream => stream.writableEnded)).toEqual([true, true, false]);
    for (const stream of streams.slice(0, 2)) expect(stream.read().toString()).toContain("event: account-disabled");
    const denied = await probe(phone.id);
    expect(denied.statusCode).toBe(401);
    expect(denied.json().code).toBe("ACCOUNT_DISABLED");
    expect((await probe(other.id)).statusCode).toBe(200);
    await admin.updateUser("employee", { status: "active" }, "admin");
    for (const old of [phone, desktop]) expect((await probe(old.id)).statusCode).toBe(401);
    expect((await probe((await sessions.create("employee")).id)).statusCode).toBe(200);
  });

  it("protects the event stream and delivers a targeted event through Fastify", async () => {
    expect((await app.inject({ url: "/auth/events" })).statusCode).toBe(401);
    const session = await sessions.create("employee");
    const events = app.get(SessionEvents);
    const opened = vi.spyOn(events, "open");
    const response = app.inject({ url: "/auth/events", headers: { cookie: "session=" + session.id } }).then(result => result);
    await vi.waitFor(() => expect(opened).toHaveBeenCalledOnce());
    await app.get(AdminService).updateUser("employee", { status: "inactive" }, "admin");
    const result = await response;
    expect(result.statusCode).toBe(200);
    expect(result.headers["content-type"]).toContain("text/event-stream");
    expect(result.body).toContain("event: account-disabled");
    expect(result.body).not.toContain(session.id);
  });

  it("invalidates all Redis sessions including legacy records without affecting a different user", async () => {
    const values = new Map<string, string>();
    Object.defineProperty(sessions, "redis", { value: {
      status: "ready",
      get: async (key: string) => values.get(key) ?? null,
      set: async (key: string, value: string) => { values.set(key, value); return "OK"; },
      del: async (key: string) => values.delete(key),
      quit: async () => undefined,
    } });
    const admin = app.get(AdminService);
    const first = await sessions.create("employee");
    const second = await sessions.create("employee");
    const other = await sessions.create("admin");
    await admin.updateUser("employee", { status: "inactive" }, "admin");
    expect(await sessions.get(first.id)).toBeNull();
    await admin.updateUser("employee", { status: "active" }, "admin");
    expect(await sessions.get(second.id)).toBeNull();
    expect((await sessions.get(other.id))?.id).toBe(other.id);
    const fresh = await sessions.create("employee");
    expect((await sessions.get(fresh.id))?.id).toBe(fresh.id);
    await admin.updateUser("employee", { status: "inactive" }, "admin");
    expect(await sessions.get(fresh.id)).toBeNull();
  });

  it("sets the initial server expiry to the configured idle timeout", async () => {
    const session = await sessions.create("admin");
    expect(rows.get(session.id)?.expiresAt.getTime()).toBe(start + 30 * minute);
  });

  it("renews the browser cookie while active, so it remains usable after the original expiry", async () => {
    const session = await sessions.create("admin");
    clock.mockReturnValue(start + 20 * minute);
    const first = await app.inject({ url: "/session-probe", headers: { cookie: `session=${session.id}` } });
    expect(first.statusCode).toBe(200);
    const renewed = first.cookies.find(value => value.name === "session");
    expect(renewed).toMatchObject({ value: session.id, maxAge: 1800, httpOnly: true, sameSite: "Lax", path: "/" });
    expect(rows.get(session.id)?.expiresAt.getTime()).toBe(start + 50 * minute);
    clock.mockReturnValue(start + 35 * minute);
    const next = await app.inject({ url: "/session-probe", headers: { cookie: `session=${renewed!.value}` } });
    expect(next.statusCode).toBe(200);
  });

  it("does not renew an expired or missing session", async () => {
    const session = await sessions.create("admin");
    clock.mockReturnValue(start + 31 * minute);
    const expired = await app.inject({ url: "/session-probe", headers: { cookie: `session=${session.id}` } });
    expect(expired.statusCode).toBe(401);
    expect(expired.headers["set-cookie"]).toBeUndefined();
    expect((await app.inject({ url: "/session-probe" })).statusCode).toBe(401);
  });

  it("caps renewed browser and server expiry at the absolute session limit", async () => {
    const session = await sessions.create("admin");
    for (const elapsed of [20, 40, 55]) {
      clock.mockReturnValue(start + elapsed * minute);
      const response = await app.inject({ url: "/session-probe", headers: { cookie: `session=${session.id}` } });
      expect(response.statusCode).toBe(200);
      if (elapsed === 55) {
        expect(response.cookies.find(value => value.name === "session")?.maxAge).toBe(300);
        expect(rows.get(session.id)?.expiresAt.getTime()).toBe(start + 60 * minute);
      }
    }
    clock.mockReturnValue(start + 60 * minute);
    expect((await app.inject({ url: "/session-probe", headers: { cookie: `session=${session.id}` } })).statusCode).toBe(401);
  });

  it("renews Redis TTL with the same idle and absolute limits", async () => {
    const values = new Map<string, string>();
    const redis = {
      status: "ready",
      get: async (key: string) => values.get(key) ?? null,
      set: vi.fn(async (key: string, value: string, _ex: string, _ttl: number) => { values.set(key, value); }),
      del: async (key: string) => values.delete(key),
      quit: async () => undefined,
    };
    Object.defineProperty(sessions, "redis", { value: redis });
    const session = await sessions.create("admin");
    expect(redis.set.mock.calls.at(-1)?.[3]).toBe(1800);
    for (const [elapsed, ttl] of [[20, 1800], [40, 1200], [55, 300]]) {
      clock.mockReturnValue(start + elapsed * minute);
      expect((await sessions.get(session.id))?.id).toBe(session.id);
      expect(redis.set.mock.calls.at(-1)?.[3]).toBe(ttl);
    }
    clock.mockReturnValue(start + 60 * minute);
    expect(await sessions.get(session.id)).toBeNull();
    expect(values.size).toBe(0);
    const idle = await sessions.create("admin");
    clock.mockReturnValue(start + 91 * minute);
    expect(await sessions.get(idle.id)).toBeNull();
  });

  it("does not acknowledge logout when session storage fails", async () => {
    const session = await sessions.create("admin");
    vi.spyOn(prisma.serverSession, "deleteMany").mockRejectedValueOnce(new Error("storage unavailable"));
    const response = await app.inject({ method: "POST", url: "/session-probe/logout", headers: { cookie: `session=${session.id}`, origin: "http://localhost:5173", "x-csrf-token": session.csrfToken } });
    expect(response.statusCode).toBe(500);
    expect(rows.has(session.id)).toBe(true);
  });

  it("clears the cookie on logout after the guard has renewed it", async () => {
    const other = await sessions.create("admin");
    const session = await sessions.create("admin");
    const response = await app.inject({ method: "POST", url: "/session-probe/logout", headers: { cookie: `session=${session.id}`, origin: "http://localhost:5173", "x-csrf-token": session.csrfToken } });
    expect(response.statusCode).toBe(201);
    expect(response.cookies.filter(value => value.name === "session").at(-1)?.value).toBe("");
    expect(await sessions.get(session.id)).toBeNull();
    expect(rows.has(other.id)).toBe(true);
  });
});
