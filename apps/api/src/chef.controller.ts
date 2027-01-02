import { activeAgent } from "./assignments.js";
import {
  operation,
  requireLane,
  routing,
  advance,
  validateActor,
  activateCards,
  prepareCards,
  type Copy,
  type Part,
} from "./meal-workflow.js";
import { recordCatalog } from "./catalog-changes.js";
import { queuePhoto } from "./image-queue.js";
import { readyKey, sourceKey, uploadKey } from "./item-images.js";
import {
  BadRequestException,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Body,
} from "@nestjs/common";
import { Prisma, type ChefRecipe } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { Permissions, type AuthenticatedRequest, type UserAccess } from "./security.js";
import { PrismaService } from "./prisma.service.js";
import { StorageService } from "./storage.service.js";
import { ItemsService } from "./items.service.js";
import { readImageUpload } from "./item-photos.controller.js";
import { NotificationService } from "./notification.service.js";
import { posKey } from "./item-images.js";
import { chefItems, requestableItem } from "./branch-pos.js";
import { indexProducts } from "./invoice-search.js";

type Tx = Prisma.TransactionClient;
const uuid = z.string().uuid(),
  label = z.string().trim().min(1).max(200);
const amount = z
  .number()
  .positive()
  .max(999999)
  .refine(x => Number(x.toFixed(6)) === x);
const version = z.number().int().positive();
const trial = z.object({ name: label, unitId: uuid, photoId: uuid });
const ingredient = z.object({
  id: uuid,
  name: label,
  qty: amount,
  unit: label.max(100),
  fresh: trial.optional(),
});
const source = z.object({ id: uuid, revision: version });
const recipe = z.object({
  id: uuid,
  previous: source.optional(),
  name: label.max(120),
  servings: version.max(9999),
  notes: z.string().max(1000),
  lines: z.array(ingredient).min(1).max(150),
});
const cooking = z.object({
  revision: version,
  state: z.enum(["testing", "review"]),
  photos: z.array(uuid).max(30),
  tasting: z.string().max(1000),
});
const purchase = z.object({
  revision: version,
  notes: z.string().max(500),
  lines: z
    .array(ingredient.pick({ id: true, qty: true, unit: true }))
    .min(1)
    .max(150),
});
const product = z
  .object({
    trial: source.optional(),
    itemId: uuid.optional(),
    create: trial.extend({ categoryId: uuid }).optional(),
  })
  .refine(v => !!v.itemId !== !!v.create);
const options = { timeout: 30000, maxWait: 8000 };
const named = { id: true, nameAr: true, nameEn: true } as const;
type Snapshot = {
  id: string;
  name: string;
  market: string;
  qty: number;
  unit: string;
  key: string | null;
  experimental: boolean;
};
function conflict(): never {
  throw new ConflictException("Refresh this record before continuing.");
}
function check(valid: unknown): asserts valid {
  if (!valid) throw new BadRequestException("Invalid ingredient, image, or unit.");
}
function distinct(ids: string[]) {
  check(ids.length === new Set(ids).size);
}
function audit(tx: Tx, actorUserId: string, entityId: string, action: string, detail: Prisma.InputJsonObject) {
  return tx.auditLog.create({
    data: { actorType: "user", actorUserId, entityType: "chef", entityId, action, afterData: detail },
  });
}
function branchWhere(user: UserAccess): Prisma.BranchWhereInput {
  return {
    status: "active",
    ...(user.roles.includes("system_admin")
      ? {}
      : { id: { in: user.branchIds }, scopes: { some: { userId: user.id } } }),
  };
}
async function allowed(tx: Tx, req: AuthenticatedRequest, id: string) {
  const branch = await tx.branch.findFirst({
    where: { AND: [branchWhere(req.restaurantAccess), { id: uuid.parse(id) }] },
    select: { ...named, code: true, nameUr: true },
  });
  if (!branch) throw new ForbiddenException("Branch not assigned.");
  return branch;
}
async function current(tx: Tx, branchId: string, s: z.infer<typeof source>) {
  const v = await tx.chefRecipe.findFirst({ where: { branchId, ...s } });
  if (!v || (await tx.chefRecipe.count({ where: { family: v.family, version: { gt: v.version } } })))
    conflict();
  return v;
}
async function bump(tx: Tx, v: ChefRecipe, data: Prisma.ChefRecipeUpdateManyMutationInput = {}) {
  if (
    !(
      await tx.chefRecipe.updateMany({
        where: { id: v.id, revision: v.revision },
        data: { ...data, revision: { increment: 1 } },
      })
    ).count
  )
    conflict();
}
async function validTrial(tx: Tx, branchId: string, data: z.infer<typeof trial>) {
  check(await tx.unit.count({ where: { id: data.unitId, status: "active" } }));
  check(await tx.chefPhoto.count({ where: { id: data.photoId, branchId } }));
  if (await tx.item.count({ where: { deletedAt: null, nameAr: data.name } })) conflict();
}
async function snapshots(tx: Tx, user: UserAccess, branchId: string, lines: z.infer<typeof ingredient>[]) {
  const ids = lines.map(l => l.id);
  distinct(ids);
  const fresh = lines.flatMap(l => (l.fresh ? [{ id: l.id, branchId, ...l.fresh }] : []));
  if (fresh.length) {
    const units = [...new Set(fresh.map(f => f.unitId))],
      photos = [...new Set(fresh.map(f => f.photoId))];
    check((await tx.unit.count({ where: { id: { in: units }, status: "active" } })) === units.length);
    check((await tx.chefPhoto.count({ where: { branchId, id: { in: photos } } })) === photos.length);
    if (await tx.item.count({ where: { deletedAt: null, nameAr: { in: fresh.map(f => f.name) } } })) conflict();
    await tx.chefTrial.createMany({ data: fresh });
  }
  const trials = await tx.chefTrial.findMany({
    where: { branchId, id: { in: ids } },
    include: { photo: true },
  });
  const items = await tx.item.findMany({
    where: {
      ...requestableItem,
      AND: chefItems(user),
      id: { in: ids.concat(trials.flatMap(t => (t.itemId ? [t.itemId] : []))) },
    },
    select: { id: true, nameAr: true, imageObjectKey: true },
  });
  const result = lines.map(({ id, qty, unit, name }) => {
    const t = trials.find(t => t.id === id);
    const x = items.find(x => x.id === (t?.itemId || id));
    check(x || (t && !t.itemId));
    return {
      id: x?.id ?? id,
      qty,
      unit,
      name,
      market: x ? x.nameAr : t!.name,
      key: x ? x.imageObjectKey : t!.photo.objectKey,
      experimental: !x,
    };
  });
  distinct(result.map(l => l.id));
  return result;
}
@Controller("chef")
export class ChefController {
  constructor(
    @Inject(PrismaService) private db: PrismaService,
    @Inject(StorageService) private storage: StorageService,
    @Inject(ItemsService) private items: ItemsService,
    @Inject(NotificationService) private notify: NotificationService
  ) {}
  private image(key: string | null) {
    return key ? this.storage.signedItemImageUrl(posKey(key)) : null;
  }
  // Signed previews are scoped to a single authorized response.
  // Immutable snapshots may have been written before conversion. Resolve them in one batch.
  private async previewLinks(groups: Prisma.JsonValue[]) {
    const keys = new Set(
      groups.flatMap(group =>
        (group as Snapshot[]).flatMap(line => (line.key && uploadKey(line.key) ? [line.key] : []))
      )
    );
    const jobs = keys.size
      ? await this.db.imageJob.findMany({
          where: { kind: { in: ["item", "chef"] }, ownerId: { in: [...keys].map(key => key.split("/")[1]!) } },
          select: { source: true },
        })
      : [];
    for (const job of jobs) keys.delete(job.source);
    const urls = new Map<string, Promise<string>>();
    return (key: string | null) => {
      if (!key) return null;
      const existing = urls.get(key);
      if (existing) return existing;
      const url = this.storage.signedItemImageUrl(posKey(keys.has(key) ? readyKey(key) : key));
      urls.set(key, url);
      return url;
    };
  }
  private lines(value: Prisma.JsonValue, preview: Awaited<ReturnType<ChefController["previewLinks"]>>) {
    return Promise.all(
      (value as Snapshot[]).map(async ({ key, ...row }) => ({ ...row, image: await preview(key) }))
    );
  }

  @Get("branches")
  @Permissions("chef.catalog")
  branches(@Req() req: AuthenticatedRequest) {
    return this.db.branch.findMany({
      where: branchWhere(req.restaurantAccess),
      select: { ...named, nameUr: true },
      orderBy: { nameAr: "asc" },
    });
  }

  @Get(":branch/catalog")
  @Permissions("chef.catalog")
  async catalog(@Req() req: AuthenticatedRequest, @Param("branch") branchId: string, @Query() input: unknown) {
    await allowed(this.db, req, branchId);
    const { page, q, mode } = z
      .object({
        page: z.coerce.number().int().min(1).max(100000),
        q: z.string().max(200).default(""),
        mode: z.enum(["active", "inactive", "all"]),
      })
      .parse(input);
    const where: Prisma.ItemWhereInput = {
      ...requestableItem,
      AND: chefItems(req.restaurantAccess),
      ...(mode === "all"
        ? {}
        : {
            branchItems: {
              some: { branchId, status: mode, ...(mode === "active" ? { deletedAt: null } : {}) },
            },
          }),
      OR: [
        { nameAr: { contains: q } },
        { nameEn: { contains: q } },
        { sku: { contains: q } },
        { barcode: { contains: q } },
        { nameUr: { contains: q } },
      ],
    };
    const [total, rows] = await Promise.all([
      this.db.item.count({ where }),
      this.db.item.findMany({
        where,
        take: 15,
        skip: 15 * (page - 1),
        orderBy: [{ nameAr: "asc" }, { id: "asc" }],
        select: {
          ...named,
          sku: true,
          nameUr: true,
          imageObjectKey: true,
          branchItems: { where: { branchId, status: "active", deletedAt: null }, select: { id: true } },
          itemUnits: { where: { isBaseUnit: true, status: "active" }, select: { unit: { select: named } } },
        },
      }),
    ]);
    return {
      total,
      rows: await Promise.all(
        rows.map(async ({ branchItems, itemUnits, imageObjectKey, ...row }) => ({
          ...row,
          active: !!branchItems.length,
          unit: itemUnits[0]?.unit.nameAr,
          image: await this.image(imageObjectKey),
          imageObjectKey,
        }))
      ),
    };
  }

  @Get(":branch/work")
  @Permissions("chef.catalog")
  async work(
    @Req() req: AuthenticatedRequest,
    @Param("branch") branchId: string,
    @Query("view") view?: string
  ) {
    const catalog = view === "catalog";
    if (!catalog && !req.restaurantAccess.permissions.includes("chef.manage")) throw new ForbiddenException();
    await allowed(this.db, req, branchId);
    const [units, categories, recipes, trials] = await Promise.all([
      this.db.unit.findMany({ where: { status: "active" }, select: named, orderBy: { nameAr: "asc" } }),
      this.db.category.findMany({
        where: { status: "active", deletedAt: null },
        select: named,
        orderBy: { nameAr: "asc" },
      }),
      catalog
        ? []
        : this.db.chefRecipe.findMany({
            where: { branchId },
            orderBy: [{ createdAt: "desc" }, { version: "desc" }],
            include: { purchase: true },
          }),
      catalog
        ? []
        : this.db.chefTrial.findMany({
            where: { branchId },
            include: { photo: true },
            orderBy: { name: "asc" },
          }),
    ]);
    const preview = await this.previewLinks(
      recipes.flatMap(v => (v.purchase ? [v.lines, v.purchase.lines] : [v.lines]))
    );
    const ids = recipes.flatMap(v => v.photos as string[]);
    const photos = !ids.length
      ? []
      : await this.db.chefPhoto.findMany({ where: { branchId, id: { in: ids } } });
    return {
      units,
      categories,
      trials: await Promise.all(
        trials.map(async ({ photo, ...t }) => ({ ...t, image: await preview(photo.objectKey) }))
      ),
      recipes: await Promise.all(
        recipes.map(async v => ({
          ...v,
          canReceive:
            req.restaurantAccess.roles.includes("system_admin") ||
            v.purchase?.chefId === req.restaurantAccess.id,
          lines: await this.lines(v.lines, preview),
          purchase: v.purchase ? { ...v.purchase, lines: await this.lines(v.purchase.lines, preview) } : null,
        }))
      ),
      photos: await Promise.all(
        photos.map(async p => ({ id: p.id, url: await this.storage.signedItemImageUrl(posKey(p.objectKey)) }))
      ),
    };
  }
  @Post(":branch/photo")
  @Permissions("chef.catalog")
  async photo(@Req() req: AuthenticatedRequest, @Param("branch") branchId: string) {
    await allowed(this.db, req, branchId);
    const { bytes, mime } = await readImageUpload(req),
      id = randomUUID();
    const objectKey = await this.storage.putItemImage(id, bytes, mime, bytes.length);
    await this.db.$transaction(async tx => {
      await allowed(tx, req, branchId);
      await tx.chefPhoto.create({ data: { id, objectKey, branchId } });
      await queuePhoto(tx, "chef", id, objectKey);
    });
    return { id, url: await this.storage.signedItemImageUrl(objectKey) };
  }
  @Post(":branch/items/:id/photo")
  @Permissions("chef.catalog")
  async replace(@Req() req: AuthenticatedRequest, @Param("branch") b: string, @Param("id") raw: string) {
    await allowed(this.db, req, b);
    const { bytes, mime, operation } = await readImageUpload(req);
    check(operation);
    return this.items.replaceImage(
      uuid.parse(raw),
      bytes,
      mime,
      bytes.length,
      req.restaurantAccess.id,
      operation,
      b,
      req.restaurantAccess.roles.includes("system_admin")
    );
  }
  @Post(":branch/items/:id/link")
  @Permissions("chef.catalog")
  async link(
    @Req() req: AuthenticatedRequest,
    @Param("branch") branchId: string,
    @Param("id") raw: string,
    @Body() input: unknown
  ) {
    await allowed(this.db, req, branchId);
    return this.items.assignBranch(
      uuid.parse(raw),
      { branchId, status: z.object({ active: z.boolean() }).parse(input).active ? "active" : "inactive" },
      req.restaurantAccess.id,
      chefItems(req.restaurantAccess)
    );
  }

  @Post(":branch/recipes")
  @Permissions("chef.manage")
  save(@Req() req: AuthenticatedRequest, @Param("branch") branchId: string, @Body() input: unknown) {
    const { previous, id, lines, ...value } = recipe.parse(input);
    return this.db.$transaction(async tx => {
      const branch = await allowed(tx, req, branchId);
      const last = previous ? await current(tx, branchId, previous) : null;
      if (last) {
        const prior = await tx.chefPurchase.findUnique({ where: { recipeId: last.id } });
        if (prior?.chefId && !["revise", "rejected", "approved"].includes(last.state)) conflict();
        await bump(tx, last);
      }
      const snapshot = await snapshots(tx, req.restaurantAccess, branchId, lines);
      const v = await tx.chefRecipe.create({
        data: {
          id,
          ...value,
          branchId,
          state: "checking",
          lines: snapshot,
          photos: [],
          family: last?.family ?? id,
          version: (last?.version ?? 0) + 1,
        },
      });
      const number = "TST-" + id.slice(0, 13).toUpperCase();
      await tx.chefPurchase.create({
        data: {
          number,
          recipeId: id,
          chefId: req.restaurantAccess.id,
          state: "checking",
          lines: snapshot,
          workflow: {},
          notes: "",
        },
      });
      await this.notify.meal(tx, branch, number, "checking", req.restaurantAccess.id);
      await audit(tx, req.restaurantAccess.id, id, "chef.recipe", { branchId, version: v.version });
      return { id };
    }, options);
  }

  @Post(":branch/recipes/:id/taste")
  @Permissions("chef.manage")
  taste(
    @Req() req: AuthenticatedRequest,
    @Param("branch") branchId: string,
    @Param("id") raw: string,
    @Body() input: unknown
  ) {
    const { revision, ...data } = cooking.parse(input),
      id = uuid.parse(raw);
    return this.db.$transaction(async tx => {
      await allowed(tx, req, branchId);
      const v = await current(tx, branchId, { id, revision });
      const order = await tx.chefPurchase.findUnique({ where: { recipeId: id } });
      if (!order?.chefId || order.state !== "testing" || v.state !== "testing") conflict();
      if (order.chefId !== req.restaurantAccess.id && !req.restaurantAccess.roles.includes("system_admin"))
        throw new ForbiddenException();
      if (data.state === "review") check(data.tasting.trim() && data.photos.length);
      distinct(data.photos);
      if (data.photos.length)
        check(
          (await tx.chefPhoto.count({ where: { branchId, id: { in: data.photos } } })) === data.photos.length
        );
      await bump(tx, v, data);
      if (data.state === "review") {
        await tx.chefPurchase.update({ where: { id: order.id }, data: { state: "review" } });
        await this.notify.meal(tx, await allowed(tx, req, branchId), order.number, "review", order.chefId);
      }
      await audit(tx, req.restaurantAccess.id, id, "chef." + data.state, { branchId, revision });
      return { id, revision: revision + 1 };
    }, options);
  }

  @Post(":branch/recipes/:id/purchase")
  @Permissions("chef.manage")
  order(
    @Req() req: AuthenticatedRequest,
    @Param("branch") branchId: string,
    @Param("id") raw: string,
    @Body() input: unknown
  ) {
    const { revision, notes, lines } = purchase.parse(input),
      id = uuid.parse(raw);
    return this.db.$transaction(async tx => {
      const branch = await allowed(tx, req, branchId);
      const v = await current(tx, branchId, { id, revision });
      if (v.state !== "ready" || (await tx.chefPurchase.count({ where: { recipeId: id } }))) conflict();
      distinct(lines.map(l => l.id));
      const selected = lines.map(l => {
        const line = (v.lines as Snapshot[]).find(x => x.id === l.id);
        check(line);
        return { ...line, qty: l.qty, unit: l.unit };
      });
      await bump(tx, v);
      const order = await tx.chefPurchase.create({
        data: { number: "TEST-" + id.slice(0, 13).toUpperCase(), recipeId: id, lines: selected, notes },
      });
      await this.notify.chefOrder(tx, branch, order.number, "sent");
      await audit(tx, req.restaurantAccess.id, order.id, "chef.purchase", { branchId, recipeId: id });
      return { id: order.id };
    }, options);
  }

  @Post(":branch/trials/:id")
  @Permissions("chef.manage")
  editTrial(
    @Req() req: AuthenticatedRequest,
    @Param("branch") branchId: string,
    @Param("id") raw: string,
    @Body() input: unknown
  ) {
    const { revision, ...data } = trial.extend({ revision: version }).parse(input),
      id = uuid.parse(raw);
    return this.db.$transaction(async tx => {
      await allowed(tx, req, branchId);
      if (
        await tx.chefRecipe.count({
          where: {
            branchId,
            state: {
              in: [
                "checking",
                "planning",
                "shopping",
                "transfer",
                "correction",
                "receipt",
                "testing",
                "review",
              ],
            },
            lines: { array_contains: [{ id }] },
          },
        })
      )
        conflict();
      await validTrial(tx, branchId, data);
      if (
        !(
          await tx.chefTrial.updateMany({
            where: { id, revision, branchId, itemId: null },
            data: { ...data, revision: { increment: 1 } },
          })
        ).count
      )
        conflict();
      await audit(tx, req.restaurantAccess.id, id, "chef.trial", { branchId, revision });
      return { id };
    }, options);
  }

  @Post(":branch/products")
  @Permissions("chef.catalog")
  async promote(@Req() req: AuthenticatedRequest, @Param("branch") branchId: string, @Body() input: unknown) {
    const { trial: from, create, itemId } = product.parse(input),
      id = itemId ?? randomUUID();
    if (!create && !from) throw new BadRequestException();
    if (from && !req.restaurantAccess.permissions.includes("chef.manage")) throw new ForbiddenException();
    await allowed(this.db, req, branchId);
    // The real catalog owns a separate image so replacements cannot remove the trial original.
    let imageObjectKey: string | undefined;
    if (create) {
      const p = await this.db.chefPhoto.findFirst({ where: { branchId, id: create.photoId } });
      check(p);
      const original = sourceKey(p.objectKey)!;
      const bytes = await this.storage.readItemImage(original);
      const mime = uploadKey(original) ? "image/" + original.split(".").pop() : "image/webp";
      imageObjectKey = await this.storage.putItemImage(id, bytes, mime, bytes.length);
    }
    try {
      return await this.db.$transaction(async tx => {
        await allowed(tx, req, branchId);
        if (from) {
          const t = await tx.chefTrial.findFirst({ where: { branchId, ...from, itemId: null } });
          check(t);
          const records = await tx.chefRecipe.findMany({
            where: { branchId },
            orderBy: { version: "desc" },
            select: { family: true, lines: true, state: true },
          });
          const seen = new Set<string>();
          check(
            records.some(v => {
              if (seen.has(v.family)) return false;
              seen.add(v.family);
              return (
                v.state === "approved" && (v.lines as Snapshot[]).some(l => l.experimental && l.id === t.id)
              );
            })
          );
        }
        if (create) {
          await validTrial(tx, branchId, create);
          check(
            !(await tx.chefTrial.count({
              where: { branchId, name: create.name, itemId: null, ...(from ? { NOT: { id: from.id } } : {}) },
            }))
          );
          check(
            await tx.category.count({ where: { id: create.categoryId, deletedAt: null, status: "active" } })
          );
          const suppliers = await tx.supplier.findMany({
            where: { supplierName: "مورد داخلي", status: "active", deletedAt: null },
            take: 2,
          });
          check(suppliers.length === 1);
          const supplierId = suppliers[0].id;
          const item = await tx.item.create({
            data: {
              id,
              sku: "CHEF-" + id.slice(0, 13).toUpperCase(),
              nameAr: create.name,
              categoryId: create.categoryId,
              imageObjectKey,
              status: "inactive",
              defaultSupplierId: supplierId,
            },
          });
          await tx.itemUnit.create({
            data: {
              itemId: id,
              unitId: create.unitId,
              activeBaseItemId: id,
              conversionFactorToBase: 1,
              isBaseUnit: true,
            },
          });
          await tx.itemSupplier.create({ data: { itemId: id, supplierId } });
          await tx.item.update({ where: { id }, data: { status: "active" } });
          await queuePhoto(tx, "item", id, imageObjectKey);
          await indexProducts(tx, [item], false);
        } else
          check(
            await tx.item.count({
              where: {
                id,
                ...requestableItem,
                AND: chefItems(req.restaurantAccess),
                itemUnits: { some: { isBaseUnit: true, status: "active", unit: { status: "active" } } },
              },
            })
          );
        if (
          from &&
          !(
            await tx.chefTrial.updateMany({
              where: { ...from, branchId, itemId: null },
              data: { itemId: id, revision: { increment: 1 } },
            })
          ).count
        )
          conflict();
        await tx.branchItem.upsert({
          where: { branchId_itemId: { branchId, itemId: id } },
          create: { branchId, itemId: id },
          update: { status: "active", deletedAt: null },
        });
        await recordCatalog(tx, [id], branchId);
        await audit(tx, req.restaurantAccess.id, id, from ? "chef.convert" : "chef.product", {
          branchId,
          trial: from?.id ?? null,
          created: !!create,
        });
        return { id };
      }, options);
    } catch (error) {
      if (imageObjectKey && !(await this.db.item.count({ where: { id } })))
        await this.storage.removeItemImage(imageObjectKey).catch(() => undefined);
      throw error;
    }
  }

  @Post(":branch/trials")
  @Permissions("chef.manage")
  addTrial(@Req() req: AuthenticatedRequest, @Param("branch") branchId: string, @Body() input: unknown) {
    const data = trial.extend({ id: uuid }).parse(input);
    return this.db.$transaction(async tx => {
      await allowed(tx, req, branchId);
      await validTrial(tx, branchId, data);
      if (await tx.chefTrial.count({ where: { branchId, name: data.name } })) conflict();
      await tx.chefTrial.create({ data: { ...data, branchId } });
      await audit(tx, req.restaurantAccess.id, data.id, "chef.newTrial", { branchId });
      return { id: data.id };
    }, options);
  }

  @Get("meals/:lane")
  @Permissions()
  async meals(@Req() req: AuthenticatedRequest, @Param("lane") raw: string) {
    const lane = z.enum(["worker", "warehouse", "agent", "management", "chef"]).parse(raw);
    const user = req.restaurantAccess;
    requireLane(user, lane);
    const admin = user.roles.includes("system_admin");
    const states = {
      worker: ["checking", "transfer", "correction"],
      warehouse: ["planning"],
      agent: ["shopping"],
      management: ["review"],
      chef: [],
    };
    const orders = await this.db.chefPurchase.findMany({
      where: {
        chefId: { not: null },
        ...(lane === "agent"
          ? { recipe: { branch: { status: "active" } }, ...(admin ? {} : { agentId: user.id }) }
          : { recipe: { branch: branchWhere(user) } }),
        ...(lane === "chef" ? {} : { state: { in: states[lane] } }),
      },
      include: {
        chef: { select: { username: true } },
        recipe: {
          select: {
            name: true,
            branch: { select: named },
            revision: true,
            version: true,
            tasting: true,
            photos: true,
            notes: true,
            servings: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });
    const assigned = orders.map(o => ({
      ...o,
      lines: (o.lines as unknown as Part[]).filter(p => lane !== "agent" || (p.buy > 0 && !p.result)),
    }));
    const preview = await this.previewLinks(assigned.map(o => o.lines));
    const photos =
      lane === "management"
        ? await this.db.chefPhoto.findMany({
            where: { id: { in: orders.flatMap(o => o.recipe.photos as string[]) } },
          })
        : [];
    const planning = lane === "warehouse";
    const [units, categories, suppliers, agents] = await Promise.all([
      planning || lane === "worker"
        ? this.db.unit.findMany({ where: { status: "active" }, select: named, orderBy: { nameAr: "asc" } })
        : [],
      planning
        ? this.db.category.findMany({
            where: { status: "active", deletedAt: null },
            select: named,
            orderBy: { nameAr: "asc" },
          })
        : [],
      planning || lane === "agent"
        ? this.db.supplier.findMany({
            where: {
              status: "active",
              deletedAt: null,
              ...(planning
                ? {}
                : {
                    id: {
                      in: assigned.flatMap(o => o.lines.flatMap(p => (p.supplierId ? [p.supplierId] : []))),
                    },
                  }),
            },
            select: { id: true, supplierName: true },
            orderBy: { supplierName: "asc" },
          })
        : [],
      planning ? this.db.user.findMany({ where: activeAgent, select: { id: true, username: true } }) : [],
    ]);
    const rows = await Promise.all(
      assigned.map(async o => {
        const lines = await this.lines(o.lines, preview);
        const { photos: ids, ...recipe } = o.recipe;
        const images = await Promise.all(
          photos
            .filter(p => p.branchId === recipe.branch.id && (ids as string[]).includes(p.id))
            .map(p => preview(p.objectKey))
        );
        const canReceive = admin || o.chefId === user.id;
        if (lane === "agent")
          return {
            number: o.number,
            id: o.id,
            state: o.state,
            recipeId: o.recipeId,
            recipe: {
              name: recipe.name,
              branch: recipe.branch,
              version: recipe.version,
              revision: recipe.revision,
            },
            lines: lines.map(l => {
              const { buy, buyUnit, supplierId } = o.lines.find(p => p.id === l.id)!;
              return { id: l.id, market: l.market, image: l.image, buy, buyUnit, supplierId };
            }),
          };
        return { ...o, lines, recipe: { ...recipe, images }, canReceive };
      })
    );
    return {
      rows,
      units,
      categories,
      suppliers: suppliers.map(s => ({ id: s.id, nameAr: s.supplierName })),
      agents: agents.map(a => ({ id: a.id, nameAr: a.username })),
    };
  }

  @Post("meals/:id/advance")
  @Permissions()
  async advanceMeal(@Req() req: AuthenticatedRequest, @Param("id") raw: string, @Body() input: unknown) {
    const id = uuid.parse(raw),
      user = req.restaurantAccess;
    const revision = z.object({ revision: version }).parse(input).revision;
    const cmd = operation.parse(input);
    const copies: Copy[] = [];
    requireLane(user, routing[cmd.action][0]);
    const load = async (tx: Tx) => {
      const order = await tx.chefPurchase.findUnique({
        where: { id },
        include: { recipe: { include: { branch: { select: { ...named, nameUr: true, code: true } } } } },
      });
      if (!order) throw new ForbiddenException();
      validateActor(user, order, cmd.action);
      const { recipe: v } = order;
      if (cmd.action !== "shop") await allowed(tx, req, v.branchId);
      else if (!(await tx.branch.count({ where: { id: v.branchId, status: "active" } })))
        throw new ForbiddenException();
      if (v.state !== order.state || v.revision !== revision) conflict();
      return order;
    };
    try {
      if (cmd.action === "approve") {
        const o = await load(this.db);
        await prepareCards(this.db, this.storage, o.recipe.branchId, o.lines as unknown as Part[], copies);
      }
      return await this.db.$transaction(async tx => {
        const order = await load(tx),
          v = order.recipe;
        const next = await advance(tx, order, cmd, user.id);
        const final = ["approved", "revise", "rejected"].includes(next.state);
        await bump(tx, v, { state: next.state, decidedAt: final ? new Date() : null });
        const items = cmd.action === "approve" ? await activateCards(tx, v.branchId, next.lines, copies) : [];
        if (!(await tx.chefPurchase.updateMany({ where: { id, state: order.state }, data: next })).count)
          conflict();
        await audit(tx, user.id, id, "meal." + cmd.action, {
          branchId: v.branchId,
          recipeId: v.id,
          revision,
          command: cmd,
          state: next.state,
          flow: next.workflow,
          items,
        });
        await this.notify.meal(tx, v.branch, order.number, next.state, order.chefId!, next.agentId);
        return { state: next.state, revision: revision + 1, items };
      }, options);
    } finally {
      for (const copy of copies) {
        const used = await this.db.item.count({ where: { id: copy.id } }).catch(() => 1);
        if (!used) await this.storage.removeItemImage(copy.key).catch(() => undefined);
      }
    }
  }

  @Get("warehouse")
  @Permissions("warehouse.process", "purchase.prepare")
  warehouse(@Req() req: AuthenticatedRequest) {
    return this.orders(req);
  }
  @Get("purchases")
  @Permissions("chef.manage")
  purchases(@Req() req: AuthenticatedRequest) {
    return this.orders(req);
  }
  private async orders(req: AuthenticatedRequest) {
    const orders = await this.db.chefPurchase.findMany({
      where: { chefId: null, recipe: { branch: branchWhere(req.restaurantAccess) } },
      orderBy: { createdAt: "desc" },
      include: { recipe: { select: { name: true, version: true, branch: { select: named } } } },
    });
    const preview = await this.previewLinks(orders.map(o => o.lines));
    return Promise.all(orders.map(async o => ({ ...o, lines: await this.lines(o.lines, preview) })));
  }
  @Post("warehouse/:id/status")
  @Permissions("warehouse.process", "purchase.prepare")
  move(@Req() req: AuthenticatedRequest, @Param("id") raw: string, @Body() input: unknown) {
    const id = uuid.parse(raw),
      { state } = z.object({ state: z.enum(["buying", "purchased"]) }).parse(input);
    return this.db.$transaction(async tx => {
      const order = await tx.chefPurchase.findUnique({
        where: { id },
        include: { recipe: { select: { branchId: true } } },
      });
      check(order);
      const branch = await allowed(tx, req, order.recipe.branchId);
      if (
        !(
          await tx.chefPurchase.updateMany({
            where: { id, state: state === "buying" ? "sent" : "buying" },
            data: { state },
          })
        ).count
      )
        conflict();
      await this.notify.chefOrder(tx, branch, order.number, state);
      await audit(tx, req.restaurantAccess.id, id, "chef." + state, { branchId: branch.id });
      return { id, state };
    }, options);
  }
}
