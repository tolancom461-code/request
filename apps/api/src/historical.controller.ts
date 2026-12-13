import { BadRequestException, Controller, Get, Inject, Param, Post, Query, Req } from "@nestjs/common";
import { z } from "zod";
import { HistoricalService } from "./historical.service.js";
import { Permissions, type AuthenticatedRequest } from "./security.js";

const id = z.string().uuid();
const kind = z.enum(["purchase", "transfer"]);
const paging = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
const documentQuery = paging.extend({
  kind: kind.optional(),
  entityId: id.optional(),
  search: z.string().trim().max(200).optional(),
  from: z.string().date().optional(),
  to: z.string().date().optional(),
}).refine(value => !value.from || !value.to || value.from <= value.to, "Invalid date range.");
const entityQuery = paging.extend({
  kind: z.enum(["item", "supplier", "branch", "warehouse", "unit"]).optional(),
  search: z.string().trim().max(200).optional(),
});
const batchQuery = paging.extend({ status: z.enum(["pending", "imported", "duplicate", "conflict", "invalid"]).optional() });
const relationshipFilters = {
  kind: z.enum(["supplier", "branch"]).default("supplier"),
  from: z.string().date().optional(),
  to: z.string().date().optional(),
};
const relationshipQuery = paging.extend({ ...relationshipFilters, search: z.string().trim().max(200).optional() })
  .refine(value => !value.from || !value.to || value.from <= value.to, "Invalid date range.");
const relationshipLinesQuery = paging.extend({ ...relationshipFilters, relationshipId: z.string().regex(/^[a-f0-9]{64}$/) })
  .refine(value => !value.from || !value.to || value.from <= value.to, "Invalid date range.");
const catalogKind = z.enum(["item", "supplier", "branch"]);
const catalogRecordFields = { recordKind: catalogKind, recordId: z.string().regex(/^[a-f0-9]{64}$/) };
const catalogQuery = paging.extend({ kind: catalogKind, search: z.string().trim().max(200).optional(),
  from: z.string().date().optional(), to: z.string().date().optional() })
  .refine(value => !value.from || !value.to || value.from <= value.to, "Invalid date range.");
const catalogLinesQuery = paging.extend({ ...catalogRecordFields, kind: kind.optional(),
  search: z.string().trim().max(200).optional(), from: z.string().date().optional(), to: z.string().date().optional() })
  .refine(value => !value.from || !value.to || value.from <= value.to, "Invalid date range.");
const catalogRelationshipsQuery = paging.extend({ ...catalogRecordFields, ...relationshipFilters, search: z.string().trim().max(200).optional() })
  .refine(value => !value.from || !value.to || value.from <= value.to, "Invalid date range.");

@Controller("admin/history")
@Permissions("admin.manage")
export class HistoricalController {
  constructor(@Inject(HistoricalService) private readonly history: HistoricalService) {}

  @Get("summary") summary() { return this.history.summary(); }

  @Get("imports") imports(@Query() query: unknown) {
    return this.history.imports(paging.parse(query));
  }

  @Post("imports") async upload(@Req() request: AuthenticatedRequest) {
    if (!request.isMultipart()) throw new BadRequestException("Choose an Excel workbook and its data type.");
    let inputKind: unknown;
    let bytes: Buffer | undefined;
    let fileName = "";
    for await (const part of request.parts({ limits: { files: 1, fileSize: 25 * 1024 * 1024, fields: 1, parts: 2 } })) {
      if (part.type === "file") {
        if (part.fieldname !== "file" || bytes) throw new BadRequestException("Upload one Excel workbook.");
        fileName = part.filename;
        if (!fileName.toLowerCase().endsWith(".xlsx")) throw new BadRequestException("Choose an XLSX workbook.");
        bytes = await part.toBuffer();
        if (part.file.truncated) throw new BadRequestException("The workbook exceeds 25 MiB.");
      } else {
        if (part.fieldname !== "kind" || inputKind !== undefined) throw new BadRequestException("Unexpected upload field.");
        inputKind = part.value;
      }
    }
    if (!bytes?.length) throw new BadRequestException("Choose an Excel workbook.");
    return this.history.preview(request.restaurantSession.userId, kind.parse(inputKind), fileName, bytes);
  }

  @Get("imports/:id") batch(@Param("id") batchId: string, @Query() query: unknown) {
    return this.history.batch(id.parse(batchId), batchQuery.parse(query));
  }

  @Post("imports/:id/commit") commit(@Param("id") batchId: string, @Req() request: AuthenticatedRequest) {
    return this.history.commit(request.restaurantSession.userId, id.parse(batchId));
  }

  @Get("entities") entities(@Query() query: unknown) { return this.history.entities(entityQuery.parse(query)); }

  @Get("catalog") catalog(@Query() query: unknown) { return this.history.catalog(catalogQuery.parse(query)); }

  @Get("catalog/lines") catalogLines(@Query() query: unknown) { return this.history.catalogLines(catalogLinesQuery.parse(query)); }

  @Get("catalog/relationships") catalogRelationships(@Query() query: unknown) { return this.history.catalogRelationships(catalogRelationshipsQuery.parse(query)); }

  @Get("relationships") relationships(@Query() query: unknown) { return this.history.relationships(relationshipQuery.parse(query)); }

  @Get("relationships/lines") relationshipLines(@Query() query: unknown) { return this.history.relationshipLines(relationshipLinesQuery.parse(query)); }

  @Get("documents") documents(@Query() query: unknown) { return this.history.documents(documentQuery.parse(query)); }

  @Get("lines") lines(@Query() query: unknown) { return this.history.lines(documentQuery.parse(query)); }

  @Get("documents/:id") document(@Param("id") documentId: string) { return this.history.document(id.parse(documentId)); }
}
