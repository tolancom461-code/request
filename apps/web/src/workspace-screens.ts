import { resolveWorkspaceAccess } from "./workspace-access";

// Preload and React.lazy share the same in-flight import. Keep failures retryable.
function screen<T>(load: () => Promise<T>) {
  let pending: Promise<T> | undefined;
  return () => pending ??= load().catch(error => {
    pending = undefined;
    throw error;
  });
}

export const screens = {
  audit: screen(async () => ({ default: (await import("./components/audit")).AuditActivityWorkspace })),
  admin: screen(async () => ({ default: (await import("./components/admin")).AdministrationWorkspace })),
  photos: screen(() => import("./components/photo-workspace")),
  items: screen(async () => ({ default: (await import("./components/items")).ItemsPage })),
  requisitions: screen(async () => ({ default: (await import("./components/requisition")).RequisitionPage })),
  chef: screen(() => import("./components/chef/chef")),
  manager: screen(async () => ({ default: (await import("./components/operations/inbox")).InboxPage })),
  inspect: screen(async () => ({ default: (await import("./components/operations/inspection")).InspectionPage })),
  training: screen(() => import("./components/operations/training")),
  memory: screen(() => import("./components/operations/invoice-memory")),
  invoices: screen(async () => ({ default: (await import("./components/operations/invoices")).InvoicePage })),
  tasks: screen(async () => ({ default: (await import("./components/operations/assignments")).PurchasingPage })),
  warehouse: screen(async () => ({ default: (await import("./components/operations/warehouse")).WarehousePage })),
  managerDetail: screen(async () => ({ default: (await import("./components/manager-approval")).ManagerApprovalPage })),
  reports: screen(async () => ({ default: (await import("./components/reports-dashboard")).ReportsDashboardPage })),
};

// While the authenticated shell is loading, fetch only the authorized landing
// module. No component is mounted and no business data is requested here.
export function landingScreen(hash: string, permissions?: readonly string[], roles?: readonly string[]) {
  const { activeRoute, path } = resolveWorkspaceAccess(hash, permissions, roles);
  if (!activeRoute || activeRoute.view === "dashboard") return;
  if (activeRoute.view === "manager" && path !== activeRoute.path) return screens.managerDetail;
  return screens[activeRoute.view];
}
