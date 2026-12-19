import { Body, Controller, Get, Inject, Post, Query, Req } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { Permissions } from "./security.js";
import type { SessionRecord } from "./session.service.js";
import { OperationsService } from "./operations.service.js";
import { inspection, issue, change } from "./operations-domain.js";
type Request = FastifyRequest & { restaurantSession: SessionRecord };
@Controller("operations")
export class OperationsController {
  constructor(@Inject(OperationsService) private service: OperationsService) {}
  @Get("inbox")
  @Permissions("request.review")
  inbox(@Req() r: Request, @Query() query: unknown) {
    const q = z
      .object({
        history: z.enum(["0", "1"]).default("0"),
        page: z.coerce.number().int().min(1).default(1),
        q: z.string().max(160).default(""),
      })
      .parse(query);
    return this.service.inbox(r.restaurantSession.userId, q.history === "1", q.page, q.q);
  }
  @Get("inspection")
  @Permissions("warehouse.inspect")
  inspect(@Req() r: Request) {
    return this.service.list(r.restaurantSession.userId, true);
  }
  @Post("inspection")
  @Permissions("warehouse.inspect")
  submit(@Req() r: Request, @Body() body: unknown) {
    return this.service.write(r.restaurantSession.userId, inspection.parse(body));
  }
  @Get("warehouse")
  @Permissions("warehouse.process", "purchase.prepare")
  list(@Req() r: Request, @Query("view") view: unknown) {
    return this.service.list(
      r.restaurantSession.userId,
      false,
      z.enum(["open", "issued", "all"]).default("open").parse(view)
    );
  }
  @Get("adjustments")
  @Permissions("warehouse.process", "purchase.prepare")
  adjustments(@Req() r: Request, @Query("page") page: unknown) {
    return this.service.adjustments(
      r.restaurantSession.userId,
      z.coerce.number().int().min(1).max(100000).default(1).parse(page)
    );
  }
  @Get("prices")
  @Permissions("warehouse.process", "purchase.prepare")
  prices(@Req() r: Request, @Query("ids") ids: string) {
    return this.service.prices(
      r.restaurantSession.userId,
      z.array(z.string().uuid()).min(1).max(80).parse(z.string().parse(ids).split(","))
    );
  }
  @Post("warehouse")
  @Permissions("warehouse.process", "purchase.prepare")
  save(@Req() r: Request, @Body() body: unknown) {
    return this.service.write(r.restaurantSession.userId, change.parse(body));
  }
  @Post("issue")
  @Permissions("warehouse.process", "purchase.prepare", "purchase.issue")
  issue(@Req() r: Request, @Body() body: unknown) {
    return this.service.write(r.restaurantSession.userId, issue.parse(body));
  }
}
