import { importMemory, memoryStats, decideMemory, memoryDetail, memoryQueue, mapping } from "./invoice-memory.js";
import { postInvoice } from "./invoice-posting.js";
import { purchaseOptions } from "./invoice-evidence.js";
import { buyerSettings, configureBuyer, rejectBuyerAsSeller } from "./invoice-buyer.js";
import { liveAlias, requestMatches, learnedAlias, sellerCandidates, supplierSearch } from "./invoice-search.js";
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
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { Permissions, type AuthenticatedRequest as Request } from "./security.js";
import { invoiceSettings, uploads } from "./invoice-source.js";
import {
  draftSchema,
  emptyV3,
  processInvoice,
  rawSchema,
  ruleKey,
  safeAlias,
  supplierRuleKey,
} from "./invoice-engine.js";
import { historySelection } from "./invoice-history.js";
import { InvoiceService, validHistory } from "./invoice.service.js";

const id = z.string().uuid();
const search = z.string().max(150).default("");
const admin = (r: Request) => r.restaurantAccess.roles.includes("system_admin");
const mayPost = (r:Request) => (admin(r) || r.restaurantAccess.roles.includes("data_entry")) &&
  r.restaurantAccess.permissions.includes("invoice.approve");
function reviewer(r: Request) {
  if (!admin(r) && !r.restaurantAccess.roles.includes("warehouse_manager")) throw new ForbiddenException();
}

// A proposal can outlive the draft that produced it. Never approve a stale
// mapping after the clerk has corrected its identity, unit or supplier.
async function checkProposal(
  tx: Prisma.TransactionClient,
  rule: { invoiceId: string; version: number; supplierId: string; effective: Date; matchKey: string },
  item?: { position: number; itemId: string; baseUnitId: string; factor: Prisma.Decimal }
) {
  const doc = await tx.invoice.findUniqueOrThrow({
    where: { id: rule.invoiceId },
    select: { version: true, status: true, supplier: { select: { status: true, deletedAt: true } } },
  });
  if (
    !["draft", "attention", "reviewed", "approved"].includes(doc.status) ||
    doc.supplier?.status !== "active" ||
    doc.supplier.deletedAt
  )
    throw new ConflictException();
  const load = async (version: number) => {
    const revision = await tx.invoiceRevision.findUniqueOrThrow({
      where: { invoiceId_version: { invoiceId: rule.invoiceId, version } },
      select: { payload: true },
    });
    return draftSchema.parse(revision.payload);
  };
  const current = await load(doc.version);
  await rejectBuyerAsSeller(tx, current.taxNumber);
  if (current.supplierId !== rule.supplierId || current.date !== rule.effective.toISOString().slice(0, 10))
    throw new ConflictException();
  if (!item) {
    if (supplierRuleKey(current) !== rule.matchKey) throw new ConflictException();
    return;
  }
  const line = current.items[item.position - 1];
  const alias = await tx.invoiceSupplierRule.findUnique({
    where: { activeKey: supplierRuleKey(current) },
    select: { supplierId: true, effective: true },
  });
  if (alias && alias.effective <= rule.effective && alias.supplierId !== rule.supplierId)
    throw new ConflictException();
  if (
    !line?.confirmed ||
    line.itemId !== item.itemId ||
    ruleKey(line) !== rule.matchKey ||
    !line.factor ||
    !item.factor.eq(line.factor) ||
    (doc.version !== rule.version && supplierRuleKey(await load(rule.version)) !== supplierRuleKey(current))
  )
    throw new ConflictException();
  const base = await tx.itemUnit.findFirst({
    where: {
      itemId: item.itemId,
      unitId: item.baseUnitId,
      isBaseUnit: true,
      status: "active",
      unit: { status: "active" },
      item: { status: "active", deletedAt: null },
    },
    select: { unitId: true },
  });
  if (!base) throw new ConflictException();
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
    const amount = term
      .trim()
      .replace(/[٠-٩]/g, s => String(s.charCodeAt(0) - 1632))
      .replace("٫", ".");
    const filter: Prisma.InvoiceWhereInput = term
      ? {
          OR: [
            { number: { contains: term } },
            { reference: { contains: term } },
            { supplierName: { contains: term } },
            { supplier: supplierSearch(term) },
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
            ...(/^-?\d{1,12}(\.\d{1,6})?$/.test(amount) ? [{ grandTotal: new Prisma.Decimal(amount) }] : []),
            ...(date.success ? [{ issuedOn: new Date(date.data) }] : []),
          ],
        }
      : {};
    const purchaseFilter = { ...filter, status:"reviewed", versions:{none:{kind:"sample"}}, purchaseDraft: { isNot: null } };
    const [counts, rows, purchases, buyer] = await Promise.all([
      db.invoice.groupBy({ by: ["status"], where: filter, _count: true }),
      db.invoice.findMany({
        where: status === "purchases" ? purchaseFilter : { ...filter, status: status || undefined },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * 15,
        take: 15,
        select: {
          id: true,
          number: true,
          supplierName: true,
          reference: true,
          issuedOn: true,
          grandTotal: true,
          purchaseDraft: { select: { version: true } },
          versions:{where:{kind:"sample"},take:1,select:{version:true}},
          status: true,
          files: { select: { name: true, pages: true }, orderBy: { position: "asc" } },
        },
      }),
      db.invoice.count({ where: purchaseFilter }),
      admin(req) ? buyerSettings(db) : null,
    ]);
    const config = invoiceSettings();
    return {
      counts,
      purchases,
      rows,
      settings: admin(req) ? { ...config, buyer } : { enabled: config.enabled, provider: config.provider },
      admin: admin(req),
      mayPost: mayPost(req),
    };
  }
  @Post()
  async upload(@Req() req: Request, @Query("sample") sample?: string) {
    const holdout = z.literal("1").optional().parse(sample) === "1";
    return this.service.create(await uploads(req), req.restaurantSession.userId, holdout);
  }
  @Get("evaluation")
  @Header("Cache-Control", "private, no-store")
  async evaluation(@Query("page") input: string) {
    const page = z.coerce.number().int().min(1).max(100000).default(1).parse(input);
    const where = { versions: { some: { kind: "sample", version: 1 } } };
    const db = this.service.db;
    const [total, rows] = await Promise.all([
      db.invoice.count({ where }),
      db.invoice.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 15,
        skip: (page - 1) * 15,
        select: {
          id: true,
          number: true,
          status: true,
          versions: { where: { kind: "reviewed_json" }, select: { payload: true } },
        },
      }),
    ]);
    return {
      total,
      rows: rows.map(({ versions, ...row }) => ({
        ...row,
        evaluation: (versions[0]?.payload as Prisma.JsonObject)?.evaluation ?? null,
      })),
    };
  }
  @Post("buyer")
  @Permissions("admin.manage", "invoice.workspace")
  updateBuyer(@Req() req: Request, @Body() body: unknown) {
    if (!admin(req)) throw new ForbiddenException();
    return this.service.db.$transaction(tx => configureBuyer(tx, body, req.restaurantSession.userId));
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
          ...supplierSearch(q),
        },
        select: { id: true, supplierName: true, supplierCode: true, taxNumber: true },
        take: 15,
      });
    if (kind === "history") {
      const date = z.string().date().safeParse(q);
      return db.historicalDocument.findMany({
        where: {
          ...validHistory,
          OR: [
            { number: { contains: q } },
            { supplier: { name: { contains: q } } },
            { lines: { some: { reference: { contains: q } } } },
            ...(date.success ? [{ documentDate: new Date(date.data) }] : []),
          ],
        },
        select: historySelection,
        orderBy: [{ documentDate: "desc" }, { number: "desc" }],
        take: 5,
      });
    }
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
  @Get("memory/stats")
  @Header("Cache-Control", "private, no-store")
  @Permissions("purchase.assign")
  memoryStats(@Req() req: Request) {
    reviewer(req);
    return memoryStats(this.service.db);
  }
  @Post("memory/import")
  @Permissions("purchase.assign","admin.manage")
  importMemory(@Req() req: Request,@Body() input:unknown) {
    if(!admin(req))throw new ForbiddenException();
    return importMemory(this.service.db,req.restaurantSession.userId,input);
  }
  @Get("memory/queue")
  @Header("Cache-Control", "private, no-store")
  @Permissions("purchase.assign")
  queue(@Req() req: Request, @Query() query: unknown) {
    reviewer(req);
    return memoryQueue(this.service.db, query);
  }
  @Get("memory/detail")
  @Header("Cache-Control", "private, no-store")
  @Permissions("purchase.assign")
  memoryDetail(@Req() req: Request, @Query() query: unknown) {
    reviewer(req);
    return memoryDetail(this.service.db, query);
  }
  @Post("memory/decide")
  @Permissions("purchase.assign")
  memoryDecide(@Req() req: Request, @Body() input: unknown) {
    reviewer(req);
    return decideMemory(this.service, req.restaurantSession.userId, input);
  }
  @Get("memory/file/:id")
  @Permissions("purchase.assign")
  async memoryFile(@Req() req: Request, @Param("id") key: string, @Res() reply: FastifyReply,
    @Query("view") view?: string) {
    reviewer(req);
    const file = await this.service.db.invoiceFile.findFirst({
      where: { id: id.parse(key), invoice: {
        versions: { none: { kind: "sample" } },
        OR: [
          {status:{in:["attention","draft"]},lines:{some:{OR:[
            {itemId:null},{detail:{path:"$.confirmed",equals:false}},
            {detail:{path:"$.factor",equals:Prisma.AnyNull}},{detail:{path:"$.unit",equals:Prisma.AnyNull}},
            {detail:{path:"$.unit",equals:""}},
          ]}}},
          {rules:{some:{status:{in:["pending","deferred"]}}}},
          {supplierRules:{some:{status:{in:["pending","deferred"]}}}},
        ],
      } },select:{id:true}
    });
    if (!file) throw new NotFoundException();
    return this.original(file.id, reply, view);
  }

  @Get("rules")
  @Header("Cache-Control", "private, no-store")
  @Permissions("purchase.assign")
  rules(@Req() r: Request, @Query() query: unknown) {
    reviewer(r);
    const { kind, status, page } = z
      .object({
        kind: z.enum(["item", "supplier"]).default("item"),
        status: z.enum(["pending", "deferred", "approved", "withdrawn", "rejected"]).default("pending"),
        page: z.coerce.number().int().positive().max(100000).default(1),
      })
      .parse(query);
    const paging = { where: { status }, skip: (page - 1) * 15, take: 16, orderBy: { id: "asc" as const } };
    if (kind === "supplier")
      return this.service.db.invoiceSupplierRule.findMany({
        ...paging,
        include: {
          supplier: { select: { supplierName: true, supplierCode: true, taxNumber: true } },
          invoice: { select: { number: true, ...(["pending","deferred"].includes(status) ? {
            files: {orderBy:{position:"asc" as const},select:{id:true,name:true,mime:true,pages:true}}
          } : {}) } },
        },
      });
    return this.service.db.invoiceRule.findMany({
      ...paging,
      include: {
        item: { select: { nameAr: true, sku: true } },
        supplier: { select: { supplierName: true } },
        baseUnit: { select: { nameAr: true } },
        invoice: { select: { number: true } },
      },
    });
  }
  @Post("rules/:id")
  @Permissions("purchase.assign")
  async decide(@Req() r: Request, @Param("id") key: string, @Body() input: unknown) {
    reviewer(r);
    const { kind, status, correction } = z
      .object({
        kind: z.enum(["item", "supplier"]).default("item"),
        status: z.enum(["approved", "rejected", "withdrawn", "deferred"]),
        correction: mapping.optional(),
      })
      .parse(input);
    if (correction && (kind !== "item" || status !== "approved")) throw new ConflictException();
    const where = { id: id.parse(key), status: status === "withdrawn" ? "approved" :
      status === "deferred" ? "pending" : { in: ["pending","deferred"] } };
    const actor = r.restaurantSession.userId;
    const data =
      status === "withdrawn"
        ? { status, withdrawnAt: new Date(), withdrawnBy: actor }
        : { status, decidedAt: new Date(), decidedBy: actor };
    try {
      return await this.service.db.$transaction(async tx => {
        let result;
        let changes: Prisma.InvoiceRuleUncheckedUpdateManyInput = {};
        if (kind === "supplier") {
          let activeKey: string | null = null;
          if (status === "approved") {
            const rule = await tx.invoiceSupplierRule.findFirst({ where });
            if (!rule) throw new ConflictException();
            await checkProposal(tx, rule);
            const field = z.string().nullable();
            const source = z
              .object({ supplier: field, supplierCode: field, taxNumber: field })
              .parse(rule.source);
            await rejectBuyerAsSeller(tx, source.taxNumber);
            const suppliers = await sellerCandidates(tx, source, [rule.supplierId]);
            if (!safeAlias(source, suppliers, rule.supplierId)) throw new ConflictException();
            activeKey = rule.matchKey;
            const alias = learnedAlias(rule);
            const occupied = await tx.supplierAlias.findFirst({
              where: { ...liveAlias, nameKey: alias.nameKey, supplierId: { not: rule.supplierId } },
              select: { id: true },
            });
            if (occupied) throw new ConflictException("Supplier alias already in use");
            await tx.supplierAlias.create({ data: alias });
            await requestMatches(tx, alias.nameKey, actor);
          }
          result = await tx.invoiceSupplierRule.updateMany({ where, data: { ...data, activeKey } });
        } else {
          if (status === "approved") {
            const rule = await tx.invoiceRule.findFirst({ where });
            if (!rule) throw new ConflictException();
            await tx.$queryRaw`SELECT id FROM suppliers WHERE id = ${rule.supplierId} FOR UPDATE`;
            await checkProposal(tx, rule, rule);
            if (correction) {
              const {payload} = await tx.invoiceRevision.findUniqueOrThrow({
                where:{invoiceId_version:{invoiceId:rule.invoiceId,version:rule.version}},
              });
              const draft = draftSchema.parse(payload);
              const line = draft.items[rule.position-1];
              Object.assign(line,correction,{confirmed:true,propose:false});
              const processed = await processInvoice(tx,draft,true,draft.pages?.length || 1);
              const match = processed.items[rule.position-1];
              if (!match.canLearnItem || !match.baseId || !match.itemId || !match.confirmed ||
                match.calc.problems.some(p=>["unit","factor","conflict","item"].includes(p)))
                throw new ConflictException();
              changes = {itemId:match.itemId,baseUnitId:match.baseId,factor:correction.factor,matchKey:ruleKey(line),
                source: {...(rule.source as Prisma.JsonObject), unit:line.unit,
                  proposed:{itemId:rule.itemId,unit:(rule.source as Prisma.JsonObject).unit??null,factor:rule.factor.toFixed()}}};
            }
            const duplicate = await tx.invoiceRule.findFirst({
              where: {
                supplierId: rule.supplierId,
                status: "approved",
                matchKey: typeof changes.matchKey === "string" ? changes.matchKey : rule.matchKey,
                effective: rule.effective,
              },
              select: { id: true },
            });
            if (duplicate) throw new ConflictException();
          }
          result = await tx.invoiceRule.updateMany({ where, data: {...data,...changes} });
        }
        if (!result.count) throw new ConflictException();
        return result;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
        throw new ConflictException();
      throw error;
    }
  }
  @Get("file/:id")
  async original(@Param("id") key: string, @Res() reply: FastifyReply, @Query("view") view?: string) {
    const file = await this.service.db.invoiceFile.findUnique({ where: { id: id.parse(key) } });
    if (!file) throw new NotFoundException();
    const preview = view === "preview" && file.mime.startsWith("image/") && file.mime !== "image/webp"
      ? await this.service.source.preview(file).catch(() => null) : null;
    const bytes = preview ?? await this.service.source.read(file);
    return reply
      .header("Cache-Control", "private, no-store")
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Disposition", "attachment")
      .type(preview ? "image/webp" : file.mime)
      .send(bytes);
  }
  @Get(":id/purchase-options")
  @Permissions("invoice.workspace","invoice.approve")
  purchaseOptions(@Param("id") key:string,@Req() req:Request,@Query() query:unknown){
    if(!mayPost(req))throw new ForbiddenException();
    const q=z.object({term:z.string().trim().max(80).default(""),page:z.coerce.number().int().min(1).max(100000).default(1)}).parse(query);
    return purchaseOptions(this.service.db,id.parse(key),q.term,q.page);
  }
  @Post(":id/posting")
  @Permissions("invoice.workspace","invoice.approve")
  posting(@Param("id") key:string, @Req() req:Request, @Body() body:unknown){
    if(!mayPost(req))throw new ForbiddenException();
    return postInvoice(this.service.db,id.parse(key),req.restaurantSession.userId,body);
  }
  @Get(":id")
  @Header("Cache-Control", "private, no-store")
  async detail(@Param("id") key: string,@Req() req:Request) {
    // A worker may commit between the header and relation queries. Retry only the read, never the edit.
    const load = () =>
      this.service.db.invoice.findUnique({
        where: { id: id.parse(key) },
        include: {
          purchaseDraft: { select: { version: true, snapshot: true, createdAt: true } },
          invoiceCosts:{where:{reversedVersion:null},take:1,select:{version:true}},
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
    if (doc.versions[0]?.version !== doc.version)
      throw new ConflictException("Inconsistent invoice snapshot");
    const current = doc.versions.find(v =>
      ["raw_json", "draft", "reviewed_json", "processed_json","posted","cancelled"].includes(v.kind)
    );
    const revision =
      current && current.kind !== "raw_json"
        ? await this.service.db.invoiceRevision.findUnique({
            where: { invoiceId_version: { invoiceId: doc.id, version: current.version } },
          })
        : null;
    const confirmed = doc.supplierId && await this.service.db.auditLog.findFirst({
      where: { entityType: "invoice", entityId: doc.id, action: "supplier_confirmed" },
      orderBy: { occurredAt: "desc" }, select: { afterData: true },
    });
    const proof = confirmed ? confirmed.afterData as Prisma.JsonObject : null;
    return {
      ...doc,
      mayPost:mayPost(req),
      activePosting:doc.invoiceCosts[0]?.version??null,
      supplierConfirmed: !!proof && proof.version === doc.version && proof.supplierId === doc.supplierId,
      draft: revision?.payload ?? null,
      template: emptyV3(doc.files.reduce((n, f) => n + f.pages, 0)),
    };
  }
  @Get(":id/preview")
  @Header("Cache-Control", "private, no-store")
  async preview(@Param("id") key: string, @Query("version") value: string) {
    const invoiceId = id.parse(key);
    const version = z.coerce.number().int().positive().parse(value);
    return this.service.db.$transaction(
      async tx => {
        const doc = await tx.invoice.findUnique({
          where: { id: invoiceId },
          select: {
            version: true,
            status: true,
            files: { select: { pages: true } },
            versions: {
              where: { kind: "raw_json" },
              orderBy: { version: "desc" },
              take: 1,
              select: { version: true, payload: true },
            },
          },
        });
        if (!doc?.versions.length) throw new NotFoundException();
        if (doc.version !== version || doc.status === "queued") throw new ConflictException();
        const raw = doc.versions[0];
        const result = await processInvoice(
          tx,
          rawSchema.parse(raw.payload),
          false,
          doc.files.reduce((n, f) => n + f.pages, 0)
        );
        return {
          version,
          rawVersion: raw.version,
          supplier: result.romSupplier,
          buyerTaxNumber: result.buyerTaxNumber,
          alias: !!result.supplierAliasId,
          items: result.items.map(l => ({
            name: l.name,
            unit: l.unit,
            match: l.romName,
            sku: l.sku,
            base: l.base,
            factor: l.factor,
            evidence: l.evidence,
            conversion:
              !!l.itemId && !!l.factor && !l.calc.problems.some(p => p === "unit" || p === "factor"),
          })),
        };
      },
      { timeout: 30000 }
    );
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
        action: z.enum(["read", "process", "import", "draft", "review", "propose"]),
        data: z.unknown(),
      })
      .strict()
      .parse(body);
    return this.service.edit(id.parse(key), b.version, req.restaurantSession.userId, b.action, b.data);
  }
}
