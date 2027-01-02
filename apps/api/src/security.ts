import { timed } from "./operation-timing.js";
import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, SetMetadata, UnauthorizedException } from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { PrismaService } from "./prisma.service.js";
import { SessionService, type SessionRecord } from "./session.service.js";

export type UserAccess = {
  id: string;
  username: string;
  email: string | null;
  status: "active";
  roles: string[];
  permissions: string[];
  branchIds: string[];
};

// Bind cached pages and queued writes to the actor and their current grants.
export function workspaceScope(access: UserAccess) {
  return createHash("sha256").update(JSON.stringify([access.id, [...access.roles].sort(),
    [...access.permissions].sort(), [...access.branchIds].sort()])).digest("hex");
}

export type AuthenticatedRequest = FastifyRequest & {
  restaurantSession: SessionRecord;
  restaurantAccess: UserAccess;
};

const IS_PUBLIC = "isPublic";
const REQUIRED_PERMISSIONS = "requiredPermissions";
export const Public = () => SetMetadata(IS_PUBLIC, true);
export const Permissions = (...permissions: string[]) => SetMetadata(REQUIRED_PERMISSIONS, permissions);

const metadata = <T>(key: string, context: ExecutionContext): T | undefined =>
  Reflect.getMetadata(key, context.getHandler()) ?? Reflect.getMetadata(key, context.getClass());

export const excludedChefBranches = ["GRO12","JAN4"];

// Temporary, server-side restriction. An empty override restores the normal role.
const catalogOnlyChefs = new Set((process.env.ROM_CHEF_CATALOG_ONLY_USERS ?? "SAN1")
  .split(",").map(name => name.trim().toLowerCase()).filter(Boolean));

type AccessRow = Pick<UserAccess, "id" | "username" | "email"> & {
  roleCode: string | null;
  permissionCode: string | null;
  branchId: string | null;
  branchCode: string | null;
};

@Injectable()
export class AccessService {
  private readonly requestContext = new AsyncLocalStorage<{ access?: UserAccess }>();

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  runRequest(next: () => void) {
    this.requestContext.run({}, next);
  }

  async forUser(userId: string): Promise<UserAccess> {
    const context = this.requestContext.getStore();
    if (context?.access?.id === userId) return context.access;

    // Keep the scope rows separate from the grants to avoid multiplying roles by branches.
    const rows = await this.prisma.$queryRaw<AccessRow[]>`
      SELECT u.id, u.username, u.email, r.code AS roleCode, p.code AS permissionCode, NULL AS branchId, NULL AS branchCode
      FROM users u
      LEFT JOIN user_roles ur ON ur.user_id = u.id
      LEFT JOIN roles r ON r.id = ur.role_id
      LEFT JOIN role_permissions rp ON rp.role_id = r.id
      LEFT JOIN permissions p ON p.id = rp.permission_id
      WHERE u.id = ${userId} AND u.status = 'active' AND u.deleted_at IS NULL
      UNION ALL
      SELECT u.id, u.username, u.email, NULL, NULL, s.branch_id, b.code
      FROM users u
      JOIN user_branch_scopes s ON s.user_id = u.id
      JOIN branches b ON b.id = s.branch_id
      WHERE u.id = ${userId} AND u.status = 'active' AND u.deleted_at IS NULL`;
    const user = rows[0];
    if (!user) throw new UnauthorizedException("Authentication is required.");
    const roles = new Set<string>();
    const permissions = new Set<string>();
    const branchIds = new Set<string>();
    for (const row of rows) {
      if (row.roleCode) roles.add(row.roleCode);
      if (row.permissionCode) permissions.add(row.permissionCode);
      if (row.branchId) branchIds.add(row.branchId);
    }
    if (roles.has("branch_manager") && !roles.has("system_admin")) {
      for (const row of rows) if (row.branchId && row.branchCode && excludedChefBranches.includes(row.branchCode.toUpperCase()))
        branchIds.delete(row.branchId);
      if (catalogOnlyChefs.has(user.username.toLowerCase())) {
        permissions.delete("reports.view");
        permissions.delete("reports.export");
        // Only narrow an existing grant. Never grant catalog access by username alone.
        if (permissions.delete("chef.manage")) permissions.add("chef.catalog");
      }
    }
    // An assistant account stays photo-only even if legacy grants are accidentally combined.
    if (roles.has("restaurant_assistant")) {
      for (const permission of permissions) if (permission !== "item.photos.manage") permissions.delete(permission);
    }
    const access: UserAccess = {
      id: user.id, username: user.username, email: user.email, status: "active",
      roles: [...roles], permissions: [...permissions], branchIds: [...branchIds],
    };
    if (context) context.access = access;
    return access;
  }
}

@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(AccessService) private readonly access: AccessService,
  ) {}

  async canActivate(context: ExecutionContext) {
    if (metadata<boolean>(IS_PUBLIC, context)) return true;
    return timed("access", () => this.authorize(context));
  }

  private async authorize(context: ExecutionContext) {
    const http = context.switchToHttp();
    const request = http.getRequest<AuthenticatedRequest>();
    const id = this.sessions.requestSessionId(request);
    const session = await timed("session", () => this.sessions.get(id));
    if (!session) {
      if (id && this.sessions.wasDisabled(id)) {
        // EventSource cannot read the error body. Preserve the reason for its /me recheck.
        if (!request.headers.accept?.includes("text/event-stream")) this.sessions.clearCookie(http.getResponse<FastifyReply>());
        throw new UnauthorizedException({ code: "ACCOUNT_DISABLED", message: "Authentication is required." });
      }
      throw new UnauthorizedException("Authentication is required.");
    }

    if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
      this.sessions.assertCsrf(session, request.headers["x-csrf-token"] as string | undefined, request.headers.origin);
    }

    const access = await timed("grants", () => this.access.forUser(session.userId));
    const expectedScope = request.headers["x-rom-scope"];
    if (expectedScope !== undefined && expectedScope !== workspaceScope(access)) {
      throw new ForbiddenException({ code: "WORKSPACE_CHANGED", message: "Workspace access has changed." });
    }
    const required = metadata<string[]>(REQUIRED_PERMISSIONS, context);
    if (!required || !required.every(permission => access.permissions.includes(permission) ||
      (permission === "chef.catalog" && access.permissions.includes("chef.manage")))) {
      throw new ForbiddenException({ code: "PERMISSION_REQUIRED", message: "Required permission is missing." });
    }
    request.restaurantSession = session;
    request.restaurantAccess = access;
    this.sessions.setCookie(http.getResponse<FastifyReply>(), session);
    return true;
  }
}

export type BranchScope = { isSystemAdmin: boolean; branchIds: string[] };

@Injectable()
export class BranchScopeService {
  constructor(@Inject(AccessService) private readonly access: AccessService) {}

  async scopeFor(userId: string, branchId?: string): Promise<BranchScope> {
    const access = await this.access.forUser(userId);
    const scope = { isSystemAdmin: access.roles.includes("system_admin"), branchIds: access.branchIds };
    if (branchId && !scope.isSystemAdmin && !scope.branchIds.includes(branchId)) {
      throw new ForbiddenException("The user is not authorized for this branch.");
    }
    return scope;
  }

  async assertAllowed(userId: string, branchId: string) {
    await this.scopeFor(userId, branchId);
  }
}
