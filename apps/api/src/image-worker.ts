import { recordCatalog } from "./catalog-changes.js";
import { Injectable, Inject } from "@nestjs/common";
import type { ImageJob, Prisma } from "@prisma/client";
import { archiveLogo, imageHash, logoWebp } from "./image-archive.js";
import { InvoiceSource } from "./invoice-source.js";
import { PrismaService } from "./prisma.service.js";
import { StorageService } from "./storage.service.js";
import { readyKey, uploadKey } from "./item-images.js";

// A lease is reclaimed after a crash. The attempt number fences out slow former owners.
const leaseMs = 5 * 60_000;
export const retryMs = (attempt: number) => Math.min(3600, 30 * 2 ** Math.min(attempt - 1, 7)) * 1000;
type Tx = Prisma.TransactionClient;

@Injectable()
export class ImageWorker {
  private timer?: NodeJS.Timeout;
  private busy = false;
  private stopped = false;

  constructor(
    @Inject(PrismaService) private db: PrismaService,
    @Inject(StorageService) private storage: StorageService,
    @Inject(InvoiceSource) private invoices: InvoiceSource
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV !== "test") {
      this.timer = setInterval(() => void this.tick().catch(() =>
        console.warn("Image queue temporarily unavailable")), 10_000).unref();
    }
  }

  onModuleDestroy() {
    this.stopped = true;
    clearInterval(this.timer);
  }

  async tick() {
    if (this.busy || this.stopped) return;
    this.busy = true;
    try {
      const jobs = await this.db.imageJob.findMany({
        where: { runAt: { lte: new Date() } },
        orderBy: [{ runAt: "asc" }, { id: "asc" }], take: 20
      });
      // Keep memory bounded even for a batch of 40-megapixel uploads.
      for (const job of jobs) {
        if (this.stopped) break;
        const { id } = job;
        const attempts = job.attempts + 1;
        const claim = await this.db.imageJob.updateMany({
          where: { id, attempts: job.attempts, runAt: { lte: new Date() } },
          data: { attempts, runAt: new Date(Date.now() + leaseMs) }
        });
        if (!claim.count) continue;
        try {
          // No database transaction is held during object storage or image processing.
          const publish = await this.prepare(job);
          await this.db.$transaction(async tx => {
            const won = await tx.imageJob.deleteMany({where: {id, attempts}});
            if (won.count && publish) await publish(tx);
          });
        } catch {
          await this.db.imageJob.updateMany({
            where: { id, attempts }, data: { runAt: new Date(Date.now() + retryMs(attempts)) }
          });
          console.warn("Image processing deferred", {job: id, kind: job.kind, attempts});
        }
      }
    } finally {
      this.busy = false;
    }
  }

  private async prepare(job: ImageJob): Promise<undefined | ((tx: Tx) => Promise<unknown>)> {
    const { kind, source, ownerId: id } = job;
    if (kind === "invoice_archive") {
      const file = await this.db.invoiceFile.findUnique({where:{id}});
      if (!file || file.digest !== source || file.objectKey) return;
      await this.invoices.archive(file);
      return;
    }
    if (kind === "logo_archive") {
      const row = await this.db.branchPosSettings.findUnique({
        where:{branchId:id},select:{branchId:true,logoOriginal:true,logoDataUrl:true}
      });
      // Reordering categories changes revision but must not cancel the backup.
      if (!row?.logoOriginal || !row.logoDataUrl || imageHash(row.logoOriginal) !== source) return;
      await archiveLogo(this.storage.client(), process.env.S3_BUCKET!, row);
      return;
    }
    if (kind === "invoice") {
      const file = await this.db.invoiceFile.findUnique({ where: { id } });
      if (!file || file.digest !== source || !file.mime.startsWith("image/")) return;
      const preview = await this.invoices.makePreview(file);
      return tx => tx.invoicePreview.upsert({where:{fileId:id},create:{fileId:id,...preview},update:preview});
    }
    if (kind === "logo") {
      const branchId = id, revision = Number(source);
      const row = await this.db.branchPosSettings.findUnique({where:{branchId},select:{revision:true,logoDataUrl:true}});
      if (!row?.logoDataUrl || row.revision !== revision || row.logoDataUrl.startsWith("data:image/webp;")) return;
      const bytes = Buffer.from(row.logoDataUrl.split(",")[1]!, "base64");
      const webp = await logoWebp(bytes);
      const logoDataUrl = "data:image/webp;base64," + webp.toString("base64");
      return async tx => {
        const result = await tx.branchPosSettings.updateMany({where:{branchId,revision},data:{logoDataUrl}});
        if (result.count) await recordCatalog(tx, [], branchId);
      };
    }
    if (!uploadKey(source) || !source.startsWith("items/"+id+"/") || !["item","chef"].includes(kind))
      throw Error("Invalid image job");
    const current = kind === "item"
      ? await this.db.item.count({ where: {id,imageObjectKey:source} })
      : await this.db.chefPhoto.count({ where: {id,objectKey:source} });
    if (!current) return;
    const key = await this.storage.convertUpload(source);
    if (key !== readyKey(source)) throw Error("Unexpected output key");
    // An operator may have replaced or removed this photo while conversion was running.
    return async tx => {
      if (kind === "item") {
        const result = await tx.item.updateMany({where:{id,imageObjectKey:source},data:{imageObjectKey:key}});
        if (result.count) await recordCatalog(tx, [id]);
      } else await tx.chefPhoto.updateMany({where:{id,objectKey:source},data:{objectKey:key}});
    };
  }
}
