import { GoneException, ForbiddenException, Body, Controller, Delete, Get, Inject, Param, Patch, Post, Query, Req } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { Permissions, type UserAccess } from "./security.js";
import { RequisitionService } from "./requisition.service.js";
import type { SessionRecord } from "./session.service.js";

type RequestWithSession = FastifyRequest & { restaurantSession?: SessionRecord };
const id = z.string().uuid();
const list = z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(48).default(24), search: z.string().trim().max(160).optional() });
const catalog = list.extend({ locale: z.enum(["ar", "en", "ur"]).default("ar") });
const cart = z.object({ branchItemId: id, itemUnitId: id, requestedQuantity: z.union([z.string().regex(/^\d+(\.\d{1,6})?$/), z.number().positive()]), expectedRowVersion: z.number().int().positive().optional() });

const commands = z.array(z.discriminatedUnion("kind", [
  cart.omit({ expectedRowVersion: true }).extend({ key: id, kind: z.enum(["add", "edit"]) }),
  z.object({ key: id, kind: z.literal("remove"), branchItemId: id }),
])).max(100);
const batchInput = z.object({
  expectedRowVersion: z.number().int().positive(),
  status: z.enum(["draft", "returned"]),
  commands: commands.min(2),
});

@Controller()
@Permissions("request.submit")
export class RequisitionController {
  constructor(@Inject(RequisitionService) private readonly requisitions: RequisitionService) {}
  private user(request: RequestWithSession) { return request.restaurantSession!.userId; }

  private operation(request: RequestWithSession) {
    const operationId = request.headers["x-cart-operation"];
    if (!operationId) return undefined;
    if (request.headers["x-cart-actor"] !== this.user(request)) {
      throw new ForbiddenException("Cart belongs to a different session user.");
    }
    // Older clients can reconnect before they have downloaded the new service worker.
    if (request.headers["x-cart-generation"] !== "3") {
      throw new GoneException("تم إلغاء السلال التجريبية. أغلق روم وأعد فتحه مع الاتصال بالإنترنت لتحديثه.");
    }
    return id.parse(operationId);
  }

  @Get("requisition/offline")
  @Permissions("branch.read", "request.submit")
  offline(@Req() request: RequestWithSession & { restaurantAccess: UserAccess }) {
    const { roles, branchIds, username } = request.restaurantAccess;
    const actor = this.user(request);
    if (roles.length !== 1 || roles[0] !== "branch_employee" || branchIds.length !== 1) {
      return { actor, catalog: null };
    }
    const cursor = request.headers?.["x-rom-catalog"];
    if (typeof cursor === "string" && /^[a-f0-9]{64}$/.test(cursor)) {
      return this.requisitions.offlineCatalog(actor, username, branchIds[0]!, cursor);
    }
    return this.requisitions.offlineCatalog(actor, username, branchIds[0]!);
  }

  @Get("requisition/branches")
  @Permissions("branch.read")
  branches(@Req() request: RequestWithSession) { return this.requisitions.branches(this.user(request)); }

  @Get("requisition/branches/:branchId/categories")
  @Permissions("branch.read")
  categories(@Req() request: RequestWithSession, @Param("branchId") branchId: string, @Query("view") view?: string) { return this.requisitions.categories(this.user(request), id.parse(branchId), view === "pos"); }

  @Get("requisition/branches/:branchId/cart-images")
  @Permissions("branch.read")
  cartImages(@Req() request: RequestWithSession, @Param("branchId") branchId: string, @Query("ids") ids: unknown) {
    const links = z.array(id).min(1).max(48).parse(z.string().parse(ids).split(","));
    return this.requisitions.cartImages(this.user(request), id.parse(branchId), links);
  }

  @Get("requisition/branches/:branchId/items")
  @Permissions("branch.read")
  allItems(@Req() request: RequestWithSession, @Param("branchId") branchId: string, @Query() query: unknown) { return this.requisitions.catalogItems(this.user(request), id.parse(branchId), undefined, catalog.extend({ popular: z.literal("1").optional() }).parse(query)); }

  @Get("requisition/branches/:branchId/categories/:categoryId/items")
  @Permissions("branch.read")
  items(@Req() request: RequestWithSession, @Param("branchId") branchId: string, @Param("categoryId") categoryId: string, @Query() query: unknown) { return this.requisitions.catalogItems(this.user(request), id.parse(branchId), id.parse(categoryId), catalog.parse(query)); }

  @Get("requisition/branch-items/:branchItemId/units")
  @Permissions("branch.read")
  units(@Req() request: RequestWithSession, @Param("branchItemId") branchItemId: string) { return this.requisitions.units(this.user(request), id.parse(branchItemId)); }

  @Get("requisitions") myRequests(@Req() request: RequestWithSession, @Query() query: unknown) { return this.requisitions.myRequests(this.user(request), list.parse(query)); }
  @Post("requisitions") create(@Req() request: RequestWithSession, @Body() body: unknown) {
    const input = z.object({ branchId: id, firstLine: cart.omit({ expectedRowVersion: true }).optional() }).parse(body);
    return this.requisitions.createDraft(this.user(request), input.branchId, input.firstLine, this.operation(request));
  }
  @Post("requisitions/:requestId/cart-batch")
  batch(@Req() request: RequestWithSession, @Param("requestId") requestId: string, @Body() body: unknown) {
    const input = batchInput.parse(body);
    if (this.operation(request) !== input.commands[0]!.key) throw new ForbiddenException("Missing cart identity.");
    return this.requisitions.batch(this.user(request), id.parse(requestId), input);
  }
  @Post("requisitions/:requestId/cart-submit")
  submitBatch(@Req() request: RequestWithSession, @Param("requestId") requestId: string, @Body() body: unknown) {
    const input = batchInput.extend({ commands: commands.min(1) }).parse(body);
    const key = this.operation(request);
    if (!key || input.commands.some(op => op.key === key)) throw new ForbiddenException("Invalid submission identity.");
    return this.requisitions.submitBatch(this.user(request), id.parse(requestId), input, key);
  }
  @Get("requisitions/:requestId") detail(@Req() request: RequestWithSession, @Param("requestId") requestId: string) { return this.requisitions.requestDetail(this.user(request), id.parse(requestId)); }
  @Post("requisitions/:requestId/items") add(@Req() request: RequestWithSession, @Param("requestId") requestId: string, @Body() body: unknown) { return this.requisitions.addOrUpdateLine(this.user(request), id.parse(requestId), cart.parse(body), this.operation(request)); }
  @Patch("requisitions/:requestId/items/:requestItemId") edit(@Req() request: RequestWithSession, @Param("requestId") requestId: string, @Param("requestItemId") requestItemId: string, @Body() body: unknown) { return this.requisitions.editLine(this.user(request), id.parse(requestId), id.parse(requestItemId), cart.parse(body), this.operation(request)); }
  @Delete("requisitions/:requestId/items/:requestItemId") remove(@Req() request: RequestWithSession, @Param("requestId") requestId: string, @Param("requestItemId") requestItemId: string, @Query() query: unknown) { return this.requisitions.removeLine(this.user(request), id.parse(requestId), id.parse(requestItemId), z.object({ expectedRowVersion: z.coerce.number().int().positive().optional() }).parse(query).expectedRowVersion, this.operation(request)); }
  @Post("requisitions/:requestId/returned-items") addReturned(@Req() request: RequestWithSession, @Param("requestId") requestId: string, @Body() body: unknown) { return this.requisitions.addReturnedLine(this.user(request), id.parse(requestId), cart.parse(body), this.operation(request)); }
  @Post("requisitions/:requestId/submit") submit(@Req() request: RequestWithSession, @Param("requestId") requestId: string, @Body() body: unknown) { return this.requisitions.submit(this.user(request), id.parse(requestId), z.object({ expectedRowVersion: z.number().int().positive().optional() }).parse(body).expectedRowVersion, this.operation(request)); }
  @Post("requisitions/:requestId/resubmit") resubmit(@Req() request: RequestWithSession, @Param("requestId") requestId: string, @Body() body: unknown) { return this.requisitions.resubmit(this.user(request), id.parse(requestId), z.object({ expectedRowVersion: z.number().int().positive().optional() }).parse(body).expectedRowVersion, this.operation(request)); }
}
