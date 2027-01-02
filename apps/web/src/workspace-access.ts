import { adminNavigation } from "./components/admin-navigation";

export const reportTabs = ["dashboard", "quantities", "requests", "branches", "items", "suppliers", "status-lifecycle", "approvals", "warehouse"] as const;
export type ReportTab = typeof reportTabs[number];
export const reportTabPath = (tab: ReportTab) => tab === "dashboard" ? "#/reports" : `#/reports/${tab}`;

type WorkspaceView = "training" | "memory" | "chef" | "tasks" | "invoices" | "dashboard" | "photos" | "requisitions" | "manager" | "inspect" | "warehouse" | "reports" | "items" | "audit" | "admin";
type WorkspaceRoute = {
  path: string;
  key: string;
  permissions: readonly string[];
  view: WorkspaceView;
  administration?: boolean;
  matches?: (path: string) => boolean;
};

const detailId = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const managerDetail = new RegExp(`^#/manager/requisitions/${detailId}/review$`, "i");
const warehouseDetail = new RegExp(`^#/warehouse/requests/${detailId}$`, "i");
const reportPaths = new Set(reportTabs.map(reportTabPath));

export const workspaceRoutes: readonly WorkspaceRoute[] = [
  { path: "#dashboard", key: "dashboard", permissions: ["reports.view"], view: "dashboard", matches: path => path === "#/dashboard" },
  { path: "#/requisitions", key: "requisitions", permissions: ["branch.read", "request.submit"], view: "requisitions" },
  { path: "#/manager/requisitions", key: "managerInbox", permissions: ["request.review"], view: "manager", matches: path => managerDetail.test(path) },
  { path:"#/chef/catalog",key:"chef_catalog",view:"chef",permissions:["chef.catalog"] },
  ...["recipes","trials","purchases","approved","metrics"].map((section):WorkspaceRoute=>({
    path:"#/chef/"+section,key:"chef_"+section,view:"chef",permissions:["chef.manage"]
  })),
  { path: "#/warehouse/inspection", key: "stockInspection", permissions: ["warehouse.inspect"], view: "inspect" },
  { path: "#/warehouse/requests", key: "warehouseQueue", permissions: ["warehouse.process", "purchase.prepare"], view: "warehouse", matches: path => warehouseDetail.test(path) },
  { path:"#/chef/warehouse",key:"chef_warehouse",view:"chef",permissions:["warehouse.process","purchase.prepare"] },
  { path: "#/warehouse/training", key:"trainingCenter", permissions:["purchase.assign"], view:"training" },
  { path: "#/warehouse/memory", key:"learningMemory", permissions:["purchase.assign"], view:"memory" },
  { path: "#/purchases/tasks", key: "myAssignments", permissions: ["purchase.tasks"], view: "tasks" },
  { path: "#/purchases/invoices", key: "invoiceWorkspace", permissions: ["invoice.workspace"], view: "invoices" },
  { path:"#/chef/worker",key:"chef_worker",view:"chef",permissions:["warehouse.inspect"] },
  { path:"#/chef/agent",key:"chef_agent",view:"chef",permissions:["purchase.tasks","purchase.confirm"] },
  { path:"#/chef/management",key:"chef_management",view:"chef",permissions:["meal.approve"] },
  { path: "#/reports", key: "reports", permissions: ["reports.view"], view: "reports", matches: path => reportPaths.has(path) },
  { path: "#/item-photos", key: "photoWorkspace", permissions: ["item.photos.manage"], view: "photos" },
  { path: "#/admin/items", key: "items", permissions: ["admin.manage"], view: "items", administration: true },
  { path: "#/admin/audit", key: "auditLog", permissions: ["admin.manage"], view: "audit", administration: true },
  { path: "#/admin/user-activity", key: "userActivity", permissions: ["admin.manage"], view: "audit", administration: true },
  ...adminNavigation.map((route): WorkspaceRoute => ({ ...route, permissions: ["admin.manage"], view: "admin", administration: true })),
];

export function resolveWorkspaceAccess(requestedPath: string, permissions: readonly string[] = [], roles: readonly string[] = []) {
  const has = (permission: string) => permissions.includes(permission) ||
    (permission === "chef.catalog" && permissions.includes("chef.manage"));
  const allowedRoutes = workspaceRoutes.filter(route => (!["training","memory"].includes(route.view) || roles.some(r => r === "system_admin" || r === "warehouse_manager")) && route.permissions.every(has));
  const requestedRoute = allowedRoutes.find(route => route.path === requestedPath || route.matches?.(requestedPath));
  return {
    allowedRoutes,
    activeRoute: requestedRoute ?? allowedRoutes[0],
    path: requestedRoute ? requestedPath : allowedRoutes[0]?.path,
  };
}
