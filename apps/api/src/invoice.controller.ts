import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  Param,
  Req,
  Res,
  Inject,
  Header,
  ForbiddenException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import type { FastifyReply } from "fastify";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { Permissions, type AuthenticatedRequest as Request } from "./security.js";
import { invoiceSettings, uploads } from "./invoice-source.js";
import { emptyV3 } from "./invoice-engine.js";
import { InvoiceService, validHistory } from "./invoice.service.js";

const id = z.string().uuid();
const search = z.string().max(150).default("");
const admin = (r: Request) => r.restaurantAccess.roles.includes("system_admin");
function reviewer(r: Request) {
  if (!admin(r) && !r.restaurantAccess.roles.includes("warehouse_manager")) throw new ForbiddenException();
}
@Controller("invoices")
@Permissions("invoice.workspace")
export class InvoiceController {
  constructor(@Inject(InvoiceService) private service: InvoiceService) {}
  @Get()
  @Header("Cache-Control", "private, no-store")
  async list(@Query() q: unknown, @Req() req: Request) {
    const { status, page, term } = z
      .object({
        term: search,
        status: z.string().max(24).optional(),
        page: z.coerce.number().int().positive().max(100000).default(1),
      })
      .parse(q);
    const db = this.service.db;
    const date = z.string().date().safeParse(term);
    const filter: Prisma.InvoiceWhereInput = term
      ? {
          OR: [
            { number: { contains: term } },
            { reference: { contains: term } },
            { supplierName: { contains: term } },
            { supplier: { supplierName: { contains: term } } },
            {
              lines: {
                some: {
                  OR: [
                    { sourceName: { contains: term } },
                    { item: { sku: { contains: term } } },
                    { item: { nameAr: { contains: term } } },
                  ],
                },
              },
            },
            { historical: { number: { contains: term } } },
            ...(date.success ? [{ issuedOn: new Date(date.data) }] : []),
          ],
        }
      : {};
    const [counts, rows] = await Promise.all([
      db.invoice.groupBy({ by: ["status"], where: filter, _count: true }),
      db.invoice.findMany({
        where: { ...filter, status: status || undefined },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * 15,
        take: 15,
        select: {
          id: true,
          number: true,
          supplierName: true,
          reference: true,
          issuedOn: true,
          status: true,
          files: { select: { name: true, pages: true }, orderBy: { position: "asc" } },
        },
      }),
    ]);
    const config = invoiceSettings();
    return {
      counts,
      rows,
      settings: admin(req) ? config : { enabled: config.enabled, provider: config.provider },
      admin: admin(req),
    };
  }
  @Post()
  async upload(@Req() req: Request) {
    return this.service.create(await uploads(req), req.restaurantSession.userId);
  }
  @Post("probe")
  @Permissions("admin.manage", "invoice.workspace")
  check(@Req() req: Request) {
    if (!admin(req)) throw new ForbiddenException();
    return this.service.source.probe();
  }
  @Get("lookup")
  @Header("Cache-Control", "private, no-store")
  async lookup(@Query("kind") kind: string, @Query("q") term: unknown) {
    const q = search.parse(term).trim(),
      db = this.service.db;
    if (!q) return [];
    if (kind === "supplier")
      return db.supplier.findMany({
        where: {
          deletedAt: null,
          status: "active",
          OR: [{ supplierCode: { contains: q } }, { supplierName: { contains: q } }, { taxNumber: q }],
        },
        select: { id: true, supplierName: true, supplierCode: true, taxNumber: true },
        take: 15,
      });
    if (kind === "history")
      return db.historicalDocument.findMany({
        where: { ...validHistory, AND: { number: { contains: q } } },
        select: {
          number: true,
          documentDate: true,
          supplier: { select: { name: true } },
          lines: {
            select: { sourceName: true, quantity: true, sourceUnit: true, unitCost: true, position: true },
            orderBy: { position: "asc" },
          },
        },
        take: 5,
      });
    return db.item.findMany({
      where: {
        deletedAt: null,
        status: "active",
        OR: [
          { sku: { contains: q } },
          { barcode: q },
          { nameAr: { contains: q } },
          { nameEn: { contains: q } },
          { nameUr: { contains: q } },
        ],
      },
      select: {
        id: true,
        nameAr: true,
        sku: true,
        barcode: true,
        itemUnits: {
          where: { status: "active", unit: { status: "active" } },
          select: { unit: { select: { nameAr: true } }, conversionFactorToBase: true, isBaseUnit: true },
        },
      },
      take: 15,
    });
  }
  @Get("rules")
  @Header("Cache-Control", "private, no-store")
  @Permissions("purchase.assign")
  rules(@Req() r: Request) {
    reviewer(r);
    return this.service.db.invoiceRule.findMany({
      where: { status: "pending" },
      include: {
        item: { select: { nameAr: true, sku: true } },
        supplier: { select: { supplierName: true } },
        baseUnit: { select: { nameAr: true } },
        invoice: { select: { number: true } },
      },
      take: 50,
      orderBy: { id: "asc" },
    });
  }
  @Post("rules/:id")
  @Permissions("purchase.assign")
  async decide(@Req() r: Request, @Param("id") key: string, @Body() input: unknown) {
    reviewer(r);
    const status = z.object({ status: z.enum(["approved", "rejected"]) }).parse(input).status;
    const result = await this.service.db.invoiceRule.updateMany({
      where: { id: id.parse(key), status: "pending" },
      data: { status, decidedAt: new Date(), decidedBy: r.restaurantSession.userId },
    });
    if (!result.count) throw new ConflictException();
    return result;
  }
  @Get("file/:id")
  async original(@Param("id") key: string, @Res() reply: FastifyReply) {
    const file = await this.service.db.invoiceFile.findUnique({ where: { id: id.parse(key) } });
    if (!file) throw new NotFoundException();
    const bytes = await this.service.source.read(file);
    return reply
      .header("Cache-Control", "private, no-store")
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Disposition", "attachment")
      .type(file.mime)
      .send(bytes);
  }
  @Get(":id")
  @Header("Cache-Control", "private, no-store")
  async detail(@Param("id") key: string) {
    // A worker may commit between the header and relation queries. Retry only the read, never the edit.
    const load = () =>
      this.service.db.invoice.findUnique({
        where: { id: id.parse(key) },
        include: {
          files: { select: { id: true, name: true, mime: true, pages: true }, orderBy: { position: "asc" } },
          versions: {
            orderBy: { version: "desc" },
            select: { version: true, kind: true, createdAt: true, actor: { select: { username: true } } },
          },
          jobs: {
            orderBy: { version: "desc" },
            take: 1,
            select: { error: true, attempt: true, state: true, readerModel: true, usage: true },
          },
        },
      });
    let doc = await load();
    if (doc && doc.versions[0]?.version !== doc.version) doc = await load();
    if (!doc) throw new NotFoundException();
    if (doc.versions[0]?.version !== doc.version) throw new ConflictException("Inconsistent invoice snapshot");
    const current = doc.versions.find(v =>
      ["raw_json", "draft", "reviewed_json", "processed_json"].includes(v.kind)
    );
    const revision =
      current && current.kind !== "raw_json"
        ? await this.service.db.invoiceRevision.findUnique({
            where: { invoiceId_version: { invoiceId: doc.id, version: current.version } },
          })
        : null;
    return {
      ...doc,
      draft: revision?.payload ?? null,
      template: emptyV3(doc.files.reduce((n, f) => n + f.pages, 0)),
    };
  }
  @Get(":id/version/:v")
  @Header("Cache-Control", "private, no-store")
  async snapshot(@Param("id") key: string, @Param("v") v: string) {
    const record = await this.service.db.invoiceRevision.findUnique({
      where: {
        invoiceId_version: { invoiceId: id.parse(key), version: z.coerce.number().int().positive().parse(v) },
      },
    });
    if (!record) throw new NotFoundException();
    return record.payload;
  }
  @Post(":id")
  change(@Req() req: Request, @Param("id") key: string, @Body() body: unknown) {
    const b = z
      .object({
        version: z.number().int().positive(),
        action: z.enum(["read", "process", "import", "draft", "review"]),
        data: z.unknown(),
      })
      .strict()
      .parse(body);
    return this.service.edit(id.parse(key), b.version, req.restaurantSession.userId, b.action, b.data);
  }
}
