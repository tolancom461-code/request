import { Controller, Get, Inject, Injectable, OnModuleDestroy, Req, Res } from "@nestjs/common";
import type { FastifyReply } from "fastify";
import { PassThrough } from "node:stream";
import { PrismaService } from "./prisma.service.js";
import { Permissions, type AuthenticatedRequest } from "./security.js";
import { SessionService, type SessionRecord } from "./session.service.js";

const disabledEvent = "event: account-disabled\ndata: {}\n\n";

@Injectable()
export class SessionEvents implements OnModuleDestroy {
  private readonly clients = new Map<PassThrough, Pick<SessionRecord, "id" | "userId">>();
  private timer?: NodeJS.Timeout;
  private checking = false;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(SessionService) private readonly sessions: SessionService,
  ) {}

  open({ id, userId }: SessionRecord) {
    const stream = new PassThrough();
    stream.write("retry: 5000\n: connected\n\n");
    if (this.sessions.wasDisabled(id)) return stream.end(disabledEvent);
    this.clients.set(stream, { id, userId });
    stream.once("close", () => {
      this.clients.delete(stream);
      if (!this.clients.size) this.stopTimer();
    });
    this.timer ??= setInterval(() => void this.checkClients(), 5000).unref();
    return stream;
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
    const stream = this.events.open(request.restaurantSession);
    reply.raw.once("close", () => stream.destroy());
    return reply.type("text/event-stream").header("Cache-Control", "no-store, no-transform")
      .header("X-Accel-Buffering", "no").send(stream);
  }
}
