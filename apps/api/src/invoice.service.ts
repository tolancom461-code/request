import { buyerSettings } from "./invoice-buyer.js";
import { liveAlias, matchTargets, prepareInvoiceSearch } from "./invoice-search.js";
import { aliasKey } from "./invoice-keys.js";
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  ServiceUnavailableException,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { PrismaService } from "./prisma.service.js";
import { DocumentNumberingService } from "./document-numbering.service.js";
import { InvoiceSource, invoiceSettings, type Upload } from "./invoice-source.js";
import {
  digest,
  norm,
  ruleKey,
  supplierRuleKey,
  processInvoice,
  draftSchema,
  rawSchema,
  type Raw,
  type Draft,
} from "./invoice-engine.js";
import { AccessService } from "./security.js";
import { checkHistory, historySelection } from "./invoice-history.js";
import { evaluateSample } from "./invoice-evaluation.js";

const json = (x: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(x));
const collision = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
export const validHistory = {
  kind: "purchase",
  sourceSystem: "digetra",
  sourceStatus: { in: ["أمر شراء", "مقفل"] },
  number: { notIn: ["P04576", "P04577"] },
};
type Tx = Prisma.TransactionClient;
type Processed = Awaited<ReturnType<typeof processInvoice>>;

function lineSource(l: Processed["items"][number], history: string | null) {
  return {
    history, historyPositions: l.historyPositions, historyNote: l.historyNote, page: l.page,
    name: l.name, barcode: l.barcode || l.additionalBarcodes?.[0] || null,
    pack: l.pack, brand: l.brand, code: l.code, unit: l.unit,
  };
}

// Review suggests mappings. Only a warehouse reviewer can activate them.
async function proposeReview(tx: Tx, invoiceId: string, version: number, d: Processed, submitted: Draft) {
  const learned = { supplier: false, positions: [] as number[] };
  const { supplierId, supplier, date } = d;
  if (!supplierId || !supplier || !date || !d.canLearnSupplier) return learned;
  const common = { invoiceId, version, supplierId, effective: new Date(date), status: "pending" };
  const matchKey = supplierRuleKey(d);
  const prior = await tx.invoiceSupplierRule.findMany({
    where: { matchKey }, select: { supplierId: true },
  });
  if (prior.some(rule => rule.supplierId !== supplierId)) return learned;
  const occupied = await tx.supplierAlias.findFirst({
    where: { ...liveAlias, nameKey: aliasKey(supplier), supplierId: { not: supplierId } }, select: { id: true },
  });
  if (occupied) return learned;
  if (!prior.length && !d.proposeSupplier && !d.supplierAliasId) {
    await tx.invoiceSupplierRule.create({
      data: {
        ...common, matchKey,
        source: json({ proposedOnReview: true, supplier, supplierCode: d.supplierCode, taxNumber: d.taxNumber }),
      },
    });
    learned.supplier = true;
  }

  const rows = new Map<string, Prisma.InvoiceRuleCreateManyInput>();
  const blocked = new Set<string>();
  for (const [i, l] of d.items.entries()) {
    const key = ruleKey(l);
    const old = submitted.items[i];
    const previous = rows.get(key);
    if (!l.canLearnItem || l.evidence === "memory" || !l.confirmed || !l.itemId || !l.baseId || !l.factor ||
        !norm(l.name) || !norm(l.unit) || l.propose || !old.confirmed || old.itemId !== l.itemId ||
        !old.factor || !new Prisma.Decimal(l.factor).eq(old.factor) ||
        (previous && (previous.itemId !== l.itemId || previous.baseUnitId !== l.baseId ||
          !new Prisma.Decimal(l.factor).eq(String(previous.factor))))) {
      blocked.add(key);
      continue;
    }
    if (!previous) rows.set(key, {
      ...common, position: i + 1, matchKey: key, itemId: l.itemId, baseUnitId: l.baseId, factor: l.factor,
      source: json({ ...lineSource(l, d.history ?? null), proposedOnReview: true }),
    });
  }
  if (!rows.size) return learned;
  const existing = await tx.invoiceRule.findMany({
    where: { supplierId, matchKey: { in: [...rows.keys()] } }, select: { matchKey: true },
  });
  for (const r of existing) blocked.add(r.matchKey);
  const data = [...rows.values()].filter(r => !blocked.has(r.matchKey));
  if (data.length) await tx.invoiceRule.createMany({ data });
  learned.positions = data.map(r => r.position);
  return learned;
}
async function lock(tx: Tx, id: string, version: number, status: string) {
  const changed = await tx.invoice.updateMany({
    where: { id, version, status: { notIn: ["reviewed", "queued","approved","cancelled"] },
      ...(["queued","attention"].includes(status)?{invoiceCosts:{none:{reversedVersion:null}}}:{}) },
    data: { version: { increment: 1 }, status },
  });
  if (!changed.count) throw new ConflictException("Stale or closed invoice");
}
@Injectable()
export class InvoiceService {
  constructor(
    @Inject(PrismaService) readonly db: PrismaService,
    @Inject(DocumentNumberingService) private numbers: DocumentNumberingService,
    @Inject(InvoiceSource) readonly source: InvoiceSource,
    @Inject(AccessService) private access: AccessService
  ) {}
  async create(files: Upload[], creatorId: string, sample = false) {
    const fingerprint = digest(files.map(f => f.digest).join("."));
    const existing = () =>
      this.db.invoice.findUnique({ where: { fingerprint }, select: { id: true, number: true } });
    const found = await existing();
    if (found) return { ...found, duplicate: true };
    const saved: Awaited<ReturnType<InvoiceSource["store"]>>[] = [];
    try {
      for (const f of files) saved.push(await this.source.store(f));
      return await this.numbers.transaction(async tx => {
        const number = await this.numbers.next(tx, "invoice");
        const created = await tx.invoice.create({
          data: {
            number,
            creatorId,
            fingerprint,
            status: "received",
            files: { create: saved },
            versions: {
              create: {
                version: 1,
                actorId: creatorId,
                kind: sample ? "sample" : "received",
                payload: { fingerprint },
              },
            },
          },
          select: { number: true, id: true },
        });
        const jobs = files.filter(f => f.mime.startsWith("image/") && f.mime !== "image/webp")
          .map(f => ({ kind:"invoice",ownerId:f.id,source:f.digest }));
        if (process.env.S3_BUCKET && !process.env.ROM_INVOICE_BUCKET)
          for (const f of files) jobs.push({kind:"invoice_archive",ownerId:f.id,source:f.digest});
        if (jobs.length) await tx.imageJob.createMany({data:jobs});
        return created;
      });
    } catch (e) {
      const other = await existing();
      if (other && !collision(e)) return { ...other, duplicate: true };
      for (const f of saved) if ("objectKey" in f) await this.source.undo(f.objectKey);
      if (other) return { ...other, duplicate: true };
      throw e;
    }
  }
  async save(
    id: string,
    v: number,
    actorId: string,
    input: Raw | Draft,
    action: "import" | "process" | "draft" | "review" | "propose" | "rematch",
    job?: { id: string; attempt: number; usage: Prisma.InputJsonObject; buyer: string | null },
    manager?: { tx: Tx; positions: number[]; state: "approved" }
  ) {
    // Commit the source before matching. A catalog failure must never require a second paid read.
    if (action === "import") {
      await this.db.$transaction(async tx => {
        if (job) {
          const done = await tx.invoiceJob.updateMany({
            where: { id: job.id, state: "running", attempt: job.attempt },
            data: { state: "done", usage: job.usage, error: null },
          });
          if (!done.count) throw new ConflictException();
          if (
            !(
              await tx.invoice.updateMany({
                where: { id, version: v, status: "queued" },
                data: { version: v + 1, status: "attention" },
              })
            ).count
          )
            throw new ConflictException();
        } else await lock(tx, id, v, "attention");
        const files = await tx.invoiceFile.findMany({ where: { invoiceId: id }, select: { pages: true } });
        const max = files.reduce((s, f) => s + f.pages, 0);
        if (input.items.some(l => l.page && l.page > max)) throw new BadRequestException();
        if ("schemaVersion" in input && input.schemaVersion === 3) {
          if (input.pages?.length !== max || input.pages.some((p, i) => p.page !== i + 1))
            throw new BadRequestException("Invalid page sequence");
        } else {
          const previous = await tx.invoiceRevision.findFirst({
            where: { invoiceId: id, kind: "raw_json" },
            orderBy: { version: "desc" },
            select: { payload: true },
          });
          if ((previous?.payload as Prisma.JsonObject)?.schemaVersion === 3)
            throw new BadRequestException("Invoice version mismatch");
        }
        await tx.invoiceRevision.create({
          data: { invoiceId: id, version: v + 1, actorId, kind: "raw_json", payload: json(input) },
        });
      });
      v++;
    }
    const proposing = action === "propose";
    const manual = action === "rematch" || action === "draft" || action === "review" || proposing;
    const review = action === "review";
    const persist = async (tx: Tx) => {
          const version = v + 1;
          await lock(tx, id, v, "draft");
          // Serialize reviews for this supplier before the first consistent read.
          if ((review || proposing) && "supplierId" in input && input.supplierId)
            await tx.$queryRaw`SELECT id FROM suppliers WHERE id = ${input.supplierId} FOR UPDATE`;
          const rev = async (kind: string, payload: unknown) =>
            tx.invoiceRevision.create({
              data: { invoiceId: id, version, kind, actorId, payload: json(payload) },
            });
          let previousSupplier: string | null = null;
          let previousDate: Prisma.JsonValue | undefined;
          let priorLines: Prisma.JsonArray = [];
          if (manual) {
            const last = await tx.invoiceRevision.findFirst({
              where: { invoiceId: id, kind: { in: ["raw_json", "processed_json", "draft"] } },
              orderBy: { version: "desc" },
              select: { kind: true, payload: true },
            });
            if (!last || last.kind === "raw_json") throw new ConflictException("Process JSON first");
            const previous = last.payload as Prisma.JsonObject;
            previousDate = previous.date;
            if (Array.isArray(previous.items)) priorLines = previous.items;
            previousSupplier = typeof previous.supplierId === "string" ? previous.supplierId : null;
            if ((last.payload as Prisma.JsonObject)?.schemaVersion !== (input as Draft).schemaVersion)
              throw new BadRequestException("Invoice version mismatch");
          }
          const files = await tx.invoiceFile.findMany({ where: { invoiceId: id }, select: { pages: true } });
          const count = files.reduce((s, f) => s + f.pages, 0);
          if (input.items.some(l => l.page && l.page > count)) throw new BadRequestException();
          let candidate = input;
          if (previousSupplier && "supplierId" in input && previousSupplier !== input.supplierId) {
            candidate = {
              ...input,
              items: input.items.map(l => ({
                ...l,
                itemId: null,
                factor: null,
                confirmed: false,
                propose: false,
              })),
            };
          }
          const d = await processInvoice(tx, candidate, manual, count, job?.buyer);
          if (manager) {
            if (d.supplierId !== previousSupplier || d.items.length !== priorLines.length)
              throw new ConflictException("Draft changed");
            // The decision applies only to the selected positions, even if
            // another rule has become active since the draft was last saved.
            d.items = d.items.map((item, i) => manager.positions.includes(i + 1)
              ? item : priorLines[i] as unknown as Processed["items"][number]);
            d.valid = !d.errors.length && d.items.every(l => !l.calc?.problems?.length);
          }
          if (action === "rematch" && (previousSupplier || !d.supplierId || !d.supplierAliasId))
            throw new ConflictException("No safe new alias");
          if (review && d.supplierId !== previousSupplier)
            throw new BadRequestException("Save supplier and rematch first");
          const historical = d.history
            ? await tx.historicalDocument.findFirst({
                where: { ...validHistory, AND: { number: d.history } },
                select: historySelection,
              })
            : null;
          if (
            d.history &&
            (!historical ||
              (await tx.invoice.count({ where: { historicalId: historical.id, id: { not: id } } })))
          ) {
            d.errors.push("history");
            d.valid = false;
          }
          const historyIssues = checkHistory(d.items, historical);
          for (const issue of new Set(historyIssues)) {
            if (issue) {
              d.errors.push(issue);
              d.valid = false;
            }
          }
          const key =
            d.supplierId && d.reference?.trim()
              ? digest(JSON.stringify([d.supplierId, norm(d.reference)]))
              : null;
          const current = await tx.invoice.findUniqueOrThrow({ where: { id },
            select: {createdAt:true,reviewKey:true,invoiceCosts:{where:{reversedVersion:null},select:{version:true},take:1}} });
          const correcting=current.invoiceCosts.length>0;
          if(correcting && (current.reviewKey!==key || d.history || !manual))
            throw new ConflictException("Keep supplier and reference during correction");
          const duplicate = key
            ? await tx.invoice.findFirst({
                where: {
                  id: { not: id },
                  OR: [
                    { reviewKey: key },
                    {
                      supplierId: d.supplierId,
                      reference: d.reference,
                      OR: [
                        { createdAt: { lt: current.createdAt } },
                        { createdAt: current.createdAt, id: { lt: id } },
                      ],
                    },
                  ],
                },
                select: { number: true, reviewKey: true },
              })
            : null;
          if (duplicate) {
            d.errors.push("duplicate");
            d.valid = false;
          }
          if (review && !d.valid) throw new BadRequestException("Review required");
          // Proposals are scoped to an immutable saved draft. Never train on a
          // new automatic choice that appeared between saving and submitting.
          const proposed = d.items.flatMap((l, i) => (l.propose ? [i + 1] : []));
          const sample =
            (review || proposing || proposed.length || d.proposeSupplier) &&
            (await tx.invoiceRevision.findFirst({
              where: { invoiceId: id, version: 1, kind: "sample" },
              select: { version: true },
            }));
          if (sample && (proposing || proposed.length || d.proposeSupplier))
            throw new BadRequestException("Evaluation samples cannot train the matcher");
          const evaluation = review && sample ? await evaluateSample(tx, id, d) : undefined;
          if (proposing) {
            const saved = input as Draft;
            if (
              (!d.proposeSupplier && !proposed.length) ||
              duplicate ||
              !d.date ||
              !d.supplierId ||
              d.supplierId !== saved.supplierId ||
              !d.supplier?.trim() ||
              d.errors.some(e => ["supplierConflict", "aliasConflict", "history"].includes(e)) ||
              proposed.some(n => {
                const l = d.items[n - 1],
                  old = saved.items[n - 1];
                return (
                  !old.confirmed ||
                  !l.confirmed ||
                  !l.itemId ||
                  !l.baseId ||
                  l.itemId !== old.itemId ||
                  !l.factor ||
                  l.factor !== old.factor ||
                  !!historyIssues[n - 1] ||
                  l.calc.problems.some(e => ["item", "unit", "factor", "conflict", "confirm"].includes(e))
                );
              })
            )
              throw new BadRequestException("Check saved proposal identity, date and units");
          }
          const learn = review || proposing;
          const sellerProposal = d.proposeSupplier;
          if (proposing) {
            d.proposeSupplier = false;
            for (const l of d.items) l.propose = false;
          }
          // Decisions come only from the stored revision or the restricted manager endpoint.
          if (manager && (duplicate || d.errors.some(e => ["supplierConflict", "history"].includes(e))))
            throw new ConflictException("Check supplier or document");
          d.items.forEach((line, index) => {
            const old = priorLines[index] as Prisma.JsonObject | undefined;
            if (manager?.positions.includes(index + 1)) {
              if ((!d.supplierId || !d.date || !line.confirmed ||
                !line.canLearnItem || !line.itemId || !line.baseId || !line.unit?.trim() || !line.factor ||
                !!historyIssues[index] || line.calc.problems.some(p => ["item","unit","factor","conflict","confirm"].includes(p))))
                throw new ConflictException("Invalid item or factor");
              Object.assign(line, { memoryDecision: { state: manager.state, actorId, version } });
            } else if ((old?.memoryDecision || old?.memorySuggestion) && previousSupplier === d.supplierId &&
                ruleKey(old as unknown as Draft["items"][number]) === ruleKey(line) &&
                old.itemId === line.itemId && old.factor === line.factor) {
              if (old.memoryDecision) Object.assign(line, { memoryDecision: old.memoryDecision });
              if (old.memorySuggestion && !line.confirmed && !line.propose && previousDate === d.date &&
                  old.quantity === line.quantity && old.price === line.price && old.unit === line.unit &&
                  JSON.stringify(old.additionalBarcodes ?? []) === JSON.stringify(line.additionalBarcodes ?? []))
                Object.assign(line, { memorySuggestion: old.memorySuggestion });
            }
          });
          const status = review ? "reviewed" : duplicate ? "duplicate" : d.valid ? "draft" : "attention";
          await tx.invoice.update({
            where: { id },
            data: {
              status,
              version,
              reference: d.reference,
              supplierId: d.supplierId,
              supplierName: d.supplier,
              grandTotal: d.total,
              issuedOn: d.date ? new Date(d.date) : null,
              reviewKey: review || correcting ? key : null,
              historicalId: review ? historical?.id : null,
            },
          });
          const proposedOnReview = review && !sample ? await proposeReview(tx, id, version, d, input as Draft) : undefined;
          await rev(review ? "reviewed_json" : manual ? "draft" : "processed_json", {
            ...d,
            ...(proposedOnReview ? { proposedOnReview } : {}),
            ...(evaluation ? { evaluation } : {}),
            ...(proposing ? { submittedRules: { supplier: sellerProposal, positions: proposed } } : {}),
            historyEvidence: historical,
            historyIssues,
            duplicate: duplicate?.number ?? null,
          });
          // The immutable reviewed revision owns one non-posting purchase document.
          // A linked historical purchase already exists and must never be re-entered.
          if (review && !historical) {
            await tx.invoicePurchaseDraft.create({
              data: {
                invoiceId: id,
                version,
                snapshot: json({
                  supplierId: d.supplierId,
                  supplier: d.romSupplier,
                  reason: d.reason,
                  supplierCode: d.romSupplierCode,
                  reference: d.reference,
                  date: d.date,
                  currency: d.currency,
                  payment: d.payment,
                  deliveryDate: d.deliveryDate,
                  deliveryNet: d.deliveryNet,
                  deliveryTax: d.deliveryTax,
                  rounding: d.rounding,
                  totals: d.totals,
                  lines: d.items.map((l, i) => ({
                    position: i + 1,
                    page: l.page,
                    itemId: l.itemId,
                    sku: l.sku,
                    name: l.romName,
                    sourceName: l.name,
                    unit: l.unit,
                    quantity: l.quantity,
                    freeQuantity: l.freeQuantity,
                    price: l.price,
                    included: l.included,
                    discount: l.discount,
                    discountPercent: l.discountPercent,
                    invoiceShare: l.calc.invoiceShare,
                    factor: l.factor,
                    baseId: l.baseId,
                    base: l.base,
                    baseQuantity: l.calc.quantity,
                    unitCost: l.calc.price,
                    taxRate: l.taxRate,
                    net: l.calc.net,
                    tax: l.calc.tax,
                    total: l.calc.total,
                  })),
                }),
              },
            });
          }
          await tx.invoiceMatchTarget.deleteMany({ where: { invoiceId: id } });
          if (!review && !duplicate && !d.supplierId && d.supplier) {
            await tx.invoiceMatchTarget.createMany({ data: matchTargets(id, version, d.supplier) });
          }
          await tx.invoiceLine.deleteMany({ where: { invoiceId: id } });
          await tx.invoiceLine.createMany({
            data: d.items.map((l, i) => ({
              invoiceId: id,
              position: i + 1,
              itemId: l.itemId,
              sourceName: l.name ?? "",
              detail: json(l),
            })),
          });
          if (learn && sellerProposal) {
            const matchKey = supplierRuleKey(d);
            const prior = await tx.invoiceSupplierRule.findFirst({
              where: { matchKey, status: { in: ["pending", "deferred", "approved"] } },
            });
            if (prior && prior.supplierId !== d.supplierId)
              throw new ConflictException("Supplier rule conflict");
            if (!prior)
              await tx.invoiceSupplierRule.create({
                data: {
                  invoiceId: id,
                  version,
                  supplierId: d.supplierId!,
                  effective: new Date(d.date!),
                  matchKey,
                  source: json({
                    supplier: d.supplier,
                    supplierCode: d.supplierCode,
                    taxNumber: d.taxNumber,
                  }),
                },
              });
          }
          if (learn && proposed.length) {
            const existing = await tx.invoiceRule.findMany({
              where: {
                supplierId: d.supplierId!,
                status: { in: ["pending", "deferred", "approved"] },
                matchKey: { in: proposed.map(n => ruleKey(d.items[n - 1])) },
                effective: { lte: new Date(d.date!) },
              },
              orderBy: { effective: "desc" },
            });
            for (const position of proposed) {
              const l = d.items[position - 1];
              const matchKey = ruleKey(l);
              const prior = existing.find(r => r.matchKey === matchKey);
              if (prior) {
                if (prior.itemId === l.itemId && prior.baseUnitId === l.baseId && prior.factor.eq(l.factor!))
                  continue;
                if (prior.status !== "approved" || +prior.effective === +new Date(d.date!))
                  throw new ConflictException("Item rule conflict");
              }
              const previous = prior && await tx.invoiceRule.findUniqueOrThrow({
                where: { id: prior.id },
                select: { invoice: { select: { number: true } }, item: { select: { nameAr: true } },
                  baseUnit: { select: { nameAr: true } } },
              });
              const created = await tx.invoiceRule.create({
                data: {
                  invoiceId: id,
                  version,
                  position,
                  supplierId: d.supplierId!,
                  itemId: l.itemId!,
                  baseUnitId: l.baseId!,
                  factor: l.factor!,
                  matchKey,
                  source: json({
                    ...lineSource(l, historical?.number ?? null),
                    ...(prior && previous ? { previousRule: {
                      invoice: previous.invoice.number, name: previous.item.nameAr, base: previous.baseUnit.nameAr,
                      id: prior.id, version: prior.version, invoiceId: prior.invoiceId,
                      effective: prior.effective.toISOString().slice(0, 10), factor: prior.factor.toFixed(),
                      itemId: prior.itemId, baseUnitId: prior.baseUnitId,
                    } } : {}),
                  }),
                  effective: new Date(d.date!),
                },
              });
              existing.unshift(created);
            }
          }
          return { id, version, status };
    };
    if (manager) return persist(manager.tx);
    return this.db.$transaction(persist, { timeout: 30000 })
      .catch(e => {
        if (collision(e)) throw new ConflictException("Duplicate review");
        throw e;
      });
  }
  async edit(
    id: string,
    v: number,
    user: string,
    action: "import" | "process" | "draft" | "review" | "read" | "propose",
    body: unknown
  ) {
    if (action === "propose") {
      const saved = await this.db.invoiceRevision.findUnique({
        where: { invoiceId_version: { invoiceId: id, version: v } },
        select: { kind: true, payload: true },
      });
      if (saved?.kind !== "draft") throw new ConflictException("Save draft first");
      return this.save(id, v, user, draftSchema.parse(saved.payload), action);
    }
    if (action === "read") {
      const config = invoiceSettings();
      if (!config.enabled) throw new ServiceUnavailableException("Reader disabled");
      if (!body || typeof body !== "object" || !("provider" in body) || body.provider !== config.provider)
        throw new ConflictException("Confirm current invoice provider");
      await this.db.$transaction(async tx => {
        await lock(tx, id, v, "queued");
        await tx.invoiceJob.create({
          data: { actorId: user, invoiceId: id, state: "queued", version: v + 1, readerModel: config.model! },
        });
        await tx.invoiceRevision.create({
          data: {
            invoiceId: id,
            version: v + 1,
            actorId: user,
            kind: "queued",
            payload: { model: config.model },
          },
        });
      });
      void this.tick();
      return { id };
    }
    if (action === "process") {
      const r = await this.db.invoiceRevision.findFirst({
        where: { invoiceId: id, kind: "raw_json" },
        orderBy: { version: "desc" },
      });
      if (!r) throw new NotFoundException();
      return this.save(id, v, user, rawSchema.parse(r.payload), action);
    }
    return this.save(
      id,
      v,
      user,
      action === "import" ? rawSchema.parse(body) : draftSchema.parse(body),
      action
    );
  }
  private rematching = false;
  private refreshTimer?: NodeJS.Timeout;
  // A decision only schedules unresolved, open drafts. Re-read the latest saved values,
  // never replace them with the provider text, and use the normal optimistic lock.
  async refreshMatches() {
    if (this.rematching) return;
    this.rematching = true;
    try {
      const tasks = await this.db.invoiceMatchTarget.findMany({
        where: { requestedAt: { not: null } }, orderBy: { requestedAt: "asc" }, take: 10,
      });
      for (const { invoiceId, version, requestedBy, requestedAt, nameKey } of tasks) {
        if (!requestedBy || !requestedAt) continue;
        try {
          const current = await this.db.invoiceRevision.findFirst({
            where: { invoiceId, version, kind: { in: ["processed_json", "draft"] },
              invoice: { version, supplierId: null, status: { in: ["draft", "attention"] },
                versions: { none: { kind: "sample" } } } },
            select: { payload: true },
          });
          const parsed = draftSchema.safeParse(current?.payload);
          if (parsed.success && !parsed.data.supplierId && !parsed.data.proposeSupplier &&
              !parsed.data.items.some(i => i.itemId || i.propose || i.confirmed)) {
            await this.save(invoiceId, version, requestedBy, parsed.data, "rematch");
            continue;
          }
        } catch (error) {
          if (!(error instanceof ConflictException)) throw error;
        }
        await this.db.invoiceMatchTarget.updateMany({
          where: { invoiceId, version, nameKey, requestedAt }, data: { requestedAt: null, requestedBy: null },
        });
      }
    } finally { this.rematching = false; }
  }
  private timer?: NodeJS.Timeout;
  private busy = false;
  async onModuleInit() {
    await prepareInvoiceSearch(this.db);
    if (process.env.NODE_ENV !== "test")
      this.refreshTimer = setInterval(() => void this.refreshMatches().catch(() =>
        console.warn("Invoice rematch temporarily unavailable")), 30000).unref();
    if (process.env.NODE_ENV !== "test" && invoiceSettings().enabled)
      this.timer = setInterval(() => void this.tick(), 12000).unref();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
    clearInterval(this.refreshTimer);
  }
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const now = new Date();
      const job = await this.db.invoiceJob.findFirst({
        where: { state: { in: ["queued", "running"] }, due: { lte: now } },
        orderBy: { due: "asc" },
      });
      if (!job) return;
      const attempt = job.attempt + 1;
      const claim = await this.db.invoiceJob.updateMany({
        where: { id: job.id, attempt: job.attempt, state: job.state, due: { lte: now } },
        data: { state: "running", attempt, due: new Date(Date.now() + 240000) },
      });
      if (!claim.count) return;
      const { actorId, invoiceId, version } = job;
      try {
        if (job.state === "running") throw Error("unknown");
        if (!(await this.access.forUser(actorId)).permissions.includes("invoice.workspace"))
          throw Error("access");
        const files = await this.db.invoiceFile.findMany({
          where: { invoiceId },
          orderBy: { position: "asc" },
        });
        const { taxNumber: buyer } = await buyerSettings(this.db);
        const { raw, usage } = await this.source.extract(files, job.readerModel, async providerResponse => {
          const archived = await this.db.invoiceJob.updateMany({
            where: { id: job.id, attempt, state: "running", providerResponse: null },
            data: { providerResponse },
          });
          if (archived.count !== 1) throw new ConflictException();
        }, buyer);
        await this.save(invoiceId, version, actorId, raw, "import", { id: job.id, attempt, usage, buyer });
      } catch (e) {
        const error =
          e instanceof Error &&
          [
            "unknown",
            "access",
            "temporary",
            "config",
            "provider",
            "invalid",
            "invalid_length",
            "invalid_schema",
            "invalid_page",
            "invalid_identity",
            "invalid_json",
          ].includes(e.message)
            ? e.message
            : "failed";
        const retry = error === "temporary" && attempt < invoiceSettings().attempts;
        await this.db.$transaction(async tx => {
          const result = await tx.invoiceJob.updateMany({
            where: { id: job.id, attempt, state: "running" },
            data: { state: retry ? "queued" : "failed", due: new Date(Date.now() + 30000 * attempt), error },
          });
          if (result.count && !retry) {
            await tx.invoice.update({
              where: { id: invoiceId, version },
              data: { version: version + 1, status: "failed" },
            });
            await tx.invoiceRevision.create({
              data: { invoiceId, actorId, version: version + 1, kind: "failed", payload: { error } },
            });
          }
        });
      }
    } catch {
      console.warn("Invoice worker unavailable");
    } finally {
      this.busy = false;
    }
  }
}
