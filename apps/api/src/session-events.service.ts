import { Controller, Get, Inject, Injectable, OnModuleDestroy, Req, Res } from "@nestjs/common";
import type { FastifyReply } from "fastify";
import { PassThrough } from "node:stream";
import { PrismaService } from "./prisma.service.js";
import { Permissions, type AuthenticatedRequest } from "./security.js";
import { SessionService, type SessionRecord } from "./session.service.js";

const disabledEvent = "event: account-disabled\ndata: {}\n\n";

@Injectable()
export class SessionEvents implements OnModuleDestroy {
  private readonly clients = new Map<PassThrough, Pick<SessionRecord, "id" | "userId"> & {grants: string[]}>();
  private readonly reminders = new Map<string, NodeJS.Timeout>();
  private timer?: NodeJS.Timeout;
  private checking = false;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(SessionService) private readonly sessions: SessionService,
  ) {}

  open({ id, userId }: SessionRecord, grants: string[] = []) {
    const stream = new PassThrough();
    stream.write("retry: 5000\n: connected\n\n");
    if (this.sessions.wasDisabled(id)) return stream.end(disabledEvent);
    this.clients.set(stream, { id, userId, grants });
    stream.once("close", () => {
      this.clients.delete(stream);
      if (!this.clients.size) this.stopTimer();
    });
    this.timer ??= setInterval(() => void this.checkClients(), 5000).unref();
    return stream;
  }

  // Coalesce bursts. Clients re-read with current permissions, never receive
  // actual documents, actor IDs or branch IDs over this stream.
  notifyChange(route: string) {
    if (!this.clients.size) return;
    const catalog = route.startsWith("/api/v1/item-photos/") || /^\/api\/v1\/admin\/(items|item-setup|categories|branches|units|suppliers)(\/|$)/.test(route);
    const workflow = route.startsWith("/api/v1/operations/") || /^\/api\/v1\/(manager|warehouse)\/requests\//.test(route)
      || /^\/api\/v1\/requisitions\/[^/]+\/(submit|resubmit|cart-submit)$/.test(route);
    if (!catalog && !workflow) return;
    const kind = catalog ? "catalog-changed" : "workflow-changed";
    if (this.reminders.has(kind)) return;
    const grants = catalog ? ["request.submit","admin.manage","item.photos.manage"] : ["request.review","warehouse.process","warehouse.inspect","reports.view"];
    this.reminders.set(kind,setTimeout(() => {
      this.reminders.delete(kind);
      for (const [stream,client] of this.clients) {
        if (stream.destroyed || stream.writableEnded || !grants.some(grant => client.grants.includes(grant))) continue;
        if (!stream.write(`event: ${kind}\ndata: {}\n\n`)) stream.destroy();
      }
    }, workflow ? 100 : 1000).unref());
  }

  disabled(userId: string, revokedIds: string[]) {
    const ids = new Set(revokedIds);
    for (const [stream, session] of this.clients) {
      if (session.userId !== userId) continue;
      ids.add(session.id);
      stream.end(disabledEvent);
      this.clients.delete(stream);
    }
    this.sessions.rememberDisabled([...ids]);
    if (!this.clients.size) this.stopTimer();
  }

  // One batch per server covers changes made on a different application instance.
  // Heartbeats never renew a session or perform a request per tab.
  private async checkClients() {
    if (this.checking || !this.clients.size) return;
    this.checking = true;
    try {
      const snapshot = [...this.clients];
      const ids = [...new Set(snapshot.map(([, session]) => session.userId))];
      const inactive = await this.prisma.user.findMany({
        where: { id: { in: ids }, status: "inactive" }, select: { id: true },
      });
      const disabled = new Set(inactive.map(row => row.id));
      for (const [stream, session] of snapshot) {
        if (!this.clients.has(stream)) continue;
        if (disabled.has(session.userId)) {
          this.sessions.rememberDisabled([session.id]);
          stream.end(disabledEvent);
          this.clients.delete(stream);
        } else if (!stream.write(": heartbeat\n\n")) stream.destroy();
      }
    } catch {
      // A database outage is not evidence of deactivation. Retry on the next tick.
    } finally {
      this.checking = false;
    }
  }

  private stopTimer() {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  onModuleDestroy() {
    this.stopTimer();
    for (const timer of this.reminders.values()) clearTimeout(timer);
    this.reminders.clear();
    for (const stream of this.clients.keys()) stream.destroy();
    this.clients.clear();
  }
}

@Controller("auth")
@Permissions()
export class SessionEventsController {
  constructor(@Inject(SessionEvents) private readonly events: SessionEvents) {}

  @Get("events")
  listen(@Req() request: AuthenticatedRequest, @Res() reply: FastifyReply) {
    const stream = this.events.open(request.restaurantSession, request.restaurantAccess.permissions);
    reply.raw.once("close", () => stream.destroy());
    return reply.type("text/event-stream").header("Cache-Control", "no-store, no-transform")
      .header("X-Accel-Buffering", "no").send(stream);
  }
}
