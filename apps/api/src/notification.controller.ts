import { ForbiddenException, Body, Controller, Get, Inject, Param, Post, Query, Req } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { NotificationService } from "./notification.service.js";
import type { SessionRecord } from "./session.service.js";
import { Permissions } from "./security.js";

type RequestWithSession = FastifyRequest & { restaurantSession?: SessionRecord; restaurantAccess?: {roles: string[]; branchIds:string[]; permissions:string[]} };
const id = z.string().uuid();
const list = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(48).default(24),
  state: z.enum(["all", "read", "unread"]).default("all"),
  direction: z.enum(["asc", "desc"]).default("desc"),
});

@Controller("notifications")
@Permissions()
export class NotificationController {
  constructor(@Inject(NotificationService) private readonly notifications: NotificationService) {}
  private user(request: RequestWithSession) {
    if (request.restaurantAccess?.roles.includes("restaurant_assistant")) throw new ForbiddenException();
    const access = request.restaurantAccess!;
    const id = request.restaurantSession!.userId;
    return (access.roles.includes("branch_manager") || access.roles.includes("senior_management")) && !access.roles.includes("system_admin")
      ? {id, branchIds:access.branchIds, hideMeals:access.permissions.includes("chef.catalog") && !access.permissions.includes("chef.manage")} : id;
  }

  @Get()
  list(@Req() request: RequestWithSession, @Query() query: unknown) { return this.notifications.list(this.user(request), list.parse(query)); }

  @Get("unread-count")
  unreadCount(@Req() request: RequestWithSession) { return this.notifications.unreadCount(this.user(request)); }

  @Post(":notificationId/read")
  markRead(@Req() request: RequestWithSession, @Param("notificationId") notificationId: string, @Body() _body: unknown) { return this.notifications.markRead(this.user(request), id.parse(notificationId)); }

  @Post("read-all")
  markAllRead(@Req() request: RequestWithSession, @Body() _body: unknown) { return this.notifications.markAllRead(this.user(request)); }
}
