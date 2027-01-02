import { I18nextProvider } from "react-i18next";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import i18n from "./i18n";
import { notifyApiAccess, notifySessionExpired } from "./session-events";
import { rememberWorkspace, revokeWorkspace, storedGrant } from "./workspace-store";
import { CART_PREFIX, CART_UPDATED } from "./cart-storage";
import { ACCESS_KEY, branchAccess } from "./branch-cache";
import { pageClient } from "./data-pages";

vi.mock("./components/admin", () => ({ AdministrationWorkspace: () => <div data-testid="admin-workspace">Admin workspace</div> }));
vi.mock("./components/items", () => ({ ItemsPage: () => <div data-testid="items-page">Items</div> }));
vi.mock("./components/requisition", () => ({ RequisitionPage: () => <div data-testid="requisition-page">Requisitions</div> }));
vi.mock("./components/operations/inbox", () => ({ InboxPage: () => <div data-testid="manager-page">Manager inbox</div> }));
vi.mock("./components/manager-approval", () => ({ ManagerApprovalPage: ({ path }: { path: string }) => <div data-testid="manager-page" data-path={path}>Manager review</div> }));
vi.mock("./components/operations/warehouse", () => ({ WarehousePage: () => <div data-testid="warehouse-page">Warehouse queue</div> }));
vi.mock("./components/reports-dashboard", () => ({ ReportsDashboardPage: ({ online }: { online: boolean }) => <div data-testid="reports-page" data-online={String(online)}>Reports dashboard</div> }));

const permissions = ["admin.manage", "branch.read", "request.submit", "request.review", "warehouse.process", "purchase.prepare", "reports.view", "reports.export"];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" }, status });
}

function setGrants(grants: string[], roles: string[] = []) {
  const normalFetch = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, init) => String(input).endsWith("/api/v1/auth/me")
    ? Promise.resolve(json({ user: { id: "u-dom", username: "dom-user", email: null, permissions: grants, roles } }))
    : normalFetch(input, init));
}

describe("Phase 10 rendered shell harness", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.includes("/api/v1/auth/me")) return json({ user: { id: "u-dom", username: "dom-user", email: "dom@example.test", permissions } });
      if (path.includes("/api/v1/health/live")) return json({ status: "ok" });
      if (path.includes("/api/v1/notifications/count")) return json({ unreadCount: 0 });
      if (path.includes("/api/v1/notifications")) return json({ items: [], total: 0 });
      return json({ csrfToken: "csrf-dom" });
    }));
  });

  test("warns on an unconfirmed submission, permits returning, and preserves the queue on explicit sign-out", async () => {
    const { App } = await import("./App");
    const user = userEvent.setup();
    const key = CART_PREFIX + "u-dom:branch";
    const cart = JSON.stringify({ pending: [], submitKey: "saved-key" });
    const normalFetch = vi.mocked(fetch).getMockImplementation()!;
    const logout = vi.fn(() => json({success:true}));
    vi.mocked(fetch).mockImplementation(async (input, init) =>
      String(input).endsWith("/auth/logout") ? logout() : normalFetch(input, init));
    async function signOut() {
      await user.click(await screen.findByRole("button", { name: "Account" }));
      await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    }
    localStorage.setItem(key, cart);
    try {
      render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);
      await signOut();
      expect((await screen.findByRole("dialog")).textContent).toContain(i18n.t("exitSubmission"));
      await user.click(screen.getByRole("button", {name: "Return to app"}));
      expect(logout).not.toHaveBeenCalled();
      await signOut();
      act(() => { window.dispatchEvent(new Event("offline")); });
      expect(await screen.findByRole("button", {name: "Sync requests now"})).toHaveProperty("disabled", true);
      await user.click(screen.getByRole("button", {name: "Sign out anyway"}));
      await waitFor(() => expect(logout).toHaveBeenCalledOnce());
      expect(localStorage.getItem(key)).toBe(cart);
    } finally { localStorage.removeItem(key); }
  });

  test("updates the warning after a saved draft and ignores another account's pending cart", async () => {
    const { App } = await import("./App");
    const user = userEvent.setup();
    const key = CART_PREFIX + "u-dom:branch";
    const other = CART_PREFIX + "u-dom2:branch";
    localStorage.setItem(key, JSON.stringify({ pending: [{ kind: "edit" }] }));
    localStorage.setItem(other, JSON.stringify({ submitKey: "unrelated" }));
    try {
      render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);
      await user.click(await screen.findByRole("button", { name: "Account" }));
      await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
      expect((await screen.findByRole("dialog")).textContent).toContain(i18n.t("exitEdits"));
      act(() => { localStorage.removeItem(key); window.dispatchEvent(new Event(CART_UPDATED)); });
      expect(await screen.findByText(i18n.t("exitClear"))).toBeTruthy();
      expect(screen.queryByText(i18n.t("exitAnyway"))).toBeNull();
    } finally { localStorage.removeItem(key); localStorage.removeItem(other); }
  });

  test("keeps the prior account closed after offline sign out and a reload", async () => {
    const { App } = await import("./App");
    const user = userEvent.setup();
    const normalFetch = vi.mocked(fetch).getMockImplementation()!;
    let available = false;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith("/auth/csrf") && !available) throw new TypeError("offline");
      if (String(input).endsWith("/auth/logout")) return json({ success: true });
      return normalFetch(input, init);
    });
    const shell = <I18nextProvider i18n={i18n}><App /></I18nextProvider>;
    const first = render(shell);
    await user.click(await screen.findByRole("button", { name: "Account" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    await screen.findByRole("alert");
    first.unmount();
    render(shell);
    await screen.findByRole("alert");
    expect(screen.queryByRole("button", { name: "Account" })).toBeNull();
    available = true;
    act(() => { window.dispatchEvent(new Event("online")); });
    await screen.findByRole("button", { name: "Sign in" });
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith("/auth/me"))).toHaveLength(1);
    expect(localStorage.getItem("rom.signout.pending")).toBeNull();
  });

  test.each([
    { roles: ["branch_employee"], grants: ["branch.read", "request.submit"], sidebar: true },
    { roles: ["branch_employee", "system_admin"], grants: permissions, sidebar: false },
    { roles: ["custom"], grants: ["branch.read", "request.submit"], sidebar: false },
  ])("places desktop tools in the sidebar only for dedicated branch accounts ($roles)", async ({ roles, grants, sidebar }) => {
    const { App } = await import("./App");
    setGrants(grants, roles);
    window.location.hash = "#/requisitions";
    render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);
    await screen.findByTestId("requisition-page");
    expect(Boolean(screen.queryByRole("banner"))).toBe(!sidebar);
    const account = screen.getByRole("button", { name: "Account" });
    expect(Boolean(account.closest(".MuiDrawer-paper"))).toBe(sidebar);
    await userEvent.setup().click(account);
    expect(await screen.findByRole("menuitem", { name: "Sign out" })).toBeTruthy();
  });

  test.each([0, 401, 403])("only permits a manager to resume locally while unreachable (%i)", async status => {
    const { App } = await import("./App");
    rememberWorkspace({ id: "manager", username: "test", roles: ["manager"], permissions: ["request.review"], workspaceScope: "a".repeat(64) });
    vi.mocked(fetch).mockImplementation(async () => {
      if (status) return json({}, status);
      throw new TypeError("offline");
    });
    window.location.hash = "#/admin/items";
    render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);
    try {
      if (status) {
        await waitFor(() => expect(storedGrant()).toBeNull());
        expect(screen.queryByTestId("manager-page")).toBeNull();
      } else {
        await screen.findByTestId("manager-page");
        expect(screen.queryByTestId("items-page")).toBeNull();
        expect(window.location.hash).toBe("#/manager/requisitions");
      }
    } finally { revokeWorkspace(); }
  });

  test.each([0, 401, 403])("only resumes local branch work when authentication is unreachable (%i)", async status => {
    const { App } = await import("./App");
    localStorage.setItem(ACCESS_KEY, JSON.stringify({actor:"worker", username:"test", branchId:"test-branch", expires:Date.now()+60000}));
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (path, init) => {
      if (!String(path).endsWith("/auth/me")) return original(path, init);
      if (!status) throw new TypeError("offline");
      return json({}, status);
    });
    window.location.hash = "#/admin/items";
    render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);
    if (status) {
      await waitFor(() => expect(branchAccess()).toBeNull());
      expect(screen.queryByTestId("requisition-page")).toBeNull();
    } else {
      await screen.findByTestId("requisition-page");
      expect(screen.queryByTestId("items-page")).toBeNull();
      expect(window.location.hash).toBe("#/requisitions");
    }
    localStorage.removeItem(ACCESS_KEY);
  });

  test.each(["same","legacy","actor","branch","role","scope","revoked"])("revalidates an offline branch after reconnect (%s)", async scenario => {
    const { App } = await import("./App");
    const scope = "a".repeat(64);
    const grant = {actor:"worker", username:"test", branchId:"branch-a", expires:Date.now()+60000,
      workspaceScope:scenario==="legacy" ? undefined : scope};
    localStorage.setItem(ACCESS_KEY,JSON.stringify(grant));
    const normal = vi.mocked(fetch).getMockImplementation()!;
    let reconnected = false;
    let calls = 0;
    vi.mocked(fetch).mockImplementation(async (path,init)=>{
      if (!String(path).endsWith("/auth/me")) return normal(path,init);
      if (!reconnected) throw new TypeError("offline");
      calls++;
      if (scenario==="revoked") return json({},403);
      return json({user:{id:scenario==="actor"?"other":grant.actor, username:grant.username,
        workspaceScope:scenario==="scope" || calls>1 ? "b".repeat(64) : scope,
        posBranchId:scenario==="branch"?"branch-b":grant.branchId,
        roles:scenario==="role"?["branch_manager"]:["branch_employee"],permissions:["branch.read","request.submit"]}});
    });
    try {
      render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);
      const page = await screen.findByTestId("requisition-page");
      reconnected = true;
      await act(async()=>{window.dispatchEvent(new Event("online"));});
      expect(calls).toBe(1);
      if (scenario==="same" || scenario==="legacy") {
        expect(branchAccess()?.actor).toBe("worker");
        expect(screen.getByTestId("requisition-page")).toBe(page);
        await act(async()=>{window.dispatchEvent(new Event("online"));});
      }
      await waitFor(()=>expect(branchAccess()).toBeNull());
      expect(screen.queryByTestId("requisition-page")).toBeNull();
    } finally {localStorage.removeItem(ACCESS_KEY);}
  });

  test.each([401, 503, 200])("retries logout with a fresh token instead of reopening the dashboard after HTTP %i without confirmation", async status => {
    const { App } = await import("./App");
    const user = userEvent.setup();
    const normalFetch = vi.mocked(fetch).getMockImplementation()!;
    let tokens = 0;
    const posts: RequestInit[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith("/auth/csrf")) return json({ csrfToken: "test-" + ++tokens });
      if (String(input).endsWith("/auth/logout")) {
        posts.push(init!);
        return posts.length === 1 ? json({ message: "CSRF validation failed." }, status) : json({ success: true });
      }
      return normalFetch(input, init);
    });
    render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);
    await user.click(await screen.findByRole("button", { name: "Account" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    expect((await screen.findByRole("alert")).textContent).toContain(i18n.t("logoutRetryHint"));
    expect(screen.queryByRole("button", { name: "Account" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("button", { name: "Sign in" });
    expect(posts).toMatchObject(["test-1", "test-2"].map(token => ({ method: "POST", headers: { "x-csrf-token": token } })));
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith("/auth/me"))).toHaveLength(1);
  });

  test("already expired sessions go directly to login during logout", async () => {
    const { App } = await import("./App");
    const user = userEvent.setup();
    const normalFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => String(input).endsWith("/auth/csrf")
      ? json({ message: "Authentication is required." }, 401) : normalFetch(input, init));
    render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);
    await user.click(await screen.findByRole("button", { name: "Account" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    await screen.findByRole("button", { name: "Sign in" });
    expect(screen.queryByText(i18n.t("logoutFailed"))).toBeNull();
  });

  test("blocks empty login submission with a localized validation message", async () => {
    const { LoginScreen } = await import("./login-screen");
    const submit = vi.fn(async () => undefined);
    const user = userEvent.setup();
    render(<I18nextProvider i18n={i18n}><LoginScreen busy={false} error={null} onSubmit={submit} /></I18nextProvider>);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(submit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("Enter both your username and password");
    await act(async () => { await i18n.changeLanguage("ar"); });
    expect(screen.getByRole("alert").textContent).toContain(i18n.t("loginRequiredFields"));
  });

  test.each([
    [401, "invalidCredentials"], [429, "loginThrottled"], [503, "unavailable"], [0, "unavailable"],
  ] as const)("distinguishes login failure %i from bad credentials", async (status, key) => {
    const { App } = await import("./App");
    const user = userEvent.setup();
    vi.mocked(fetch).mockImplementation(async input => {
      if (String(input).endsWith("/auth/login")) {
        if (!status) throw new TypeError("Network error");
        return json({}, status);
      }
      return json({}, 401);
    });
    render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);
    await user.type(await screen.findByLabelText(/Username/), "qa-user");
    await user.type(screen.getByLabelText(/Password/), "test-pass");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect((await screen.findByRole("alert")).textContent).toContain(i18n.t(key));
  });

  test("submits the actual login form fields", async () => {
    const { LoginScreen } = await import("./login-screen");
    const submit = vi.fn(async () => undefined);
    const user = userEvent.setup();
    render(<I18nextProvider i18n={i18n}><LoginScreen busy={false} error={null} onSubmit={submit} /></I18nextProvider>);
    await user.type(screen.getByLabelText(/Username/), "employee1");
    await user.type(screen.getByLabelText(/Password/), "safe-test-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(submit).toHaveBeenCalledWith("employee1", "safe-test-password");
  });

  test("renders only authorized navigation and lazily reaches each protected workspace route", async () => {
    const { App } = await import("./App");
    const user = userEvent.setup();
    render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);

    const reports = await screen.findByRole("link", { name: "Reports" });
    expect(screen.getByRole("link", { name: "Manager review inbox" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Warehouse queue" })).toBeTruthy();

    await user.click(reports);
    await screen.findByTestId("reports-page");

    window.location.hash = "#/manager/requisitions";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await screen.findByTestId("manager-page");

    window.location.hash = "#/warehouse/requests";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await screen.findByTestId("warehouse-page");
  });

  test("does not render restricted workflow navigation for a reports-only user", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.includes("/api/v1/auth/me")) return json({ user: { id: "u-report", username: "report-user", email: "report@example.test", permissions: ["reports.view"] } });
      if (path.includes("/api/v1/health/live")) return json({ status: "ok" });
      if (path.includes("/api/v1/notifications/count")) return json({ unreadCount: 0 });
      return json({ items: [], total: 0 });
    }));
    const { App } = await import("./App");
    render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);
    await screen.findByRole("link", { name: "Reports" });
    await waitFor(() => expect(screen.queryByRole("link", { name: "Manager review inbox" })).toBeNull());
    expect(screen.queryByRole("link", { name: "Warehouse queue" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Branch requisitions" })).toBeNull();
  });

  test("the restricted chef sees only requests and restaurant items, including after deep links", async () => {
    window.location.hash = "#/chef/recipes";
    setGrants(["request.review","request.approve","chef.catalog","branch.read"], ["branch_manager"]);
    const { App } = await import("./App");
    render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);
    await screen.findByTestId("manager-page");
    const links = within(screen.getByRole("navigation", { name: "Navigation" })).getAllByRole("link");
    expect(links.map(link => link.getAttribute("href"))).toEqual(["#/manager/requisitions","#/chef/catalog"]);
    for (const hash of ["#/chef/trials","#/chef/metrics","#/chef/approved","#/chef/purchases","#/reports/items","#dashboard"]) {
      act(() => {
        window.location.hash = hash;
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      });
      await waitFor(() => expect(window.location.hash).toBe("#/manager/requisitions"));
    }
    expect(screen.queryByTestId("reports-page")).toBeNull();
  });

  test("redirects a denied deep link to the first allowed menu entry, including during navigation", async () => {
    window.location.hash = "#/reports/warehouse";
    setGrants(["request.review", "request.submit", "branch.read"]);
    const { App } = await import("./App");
    render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);
    await screen.findByTestId("requisition-page");
    expect(window.location.hash).toBe("#/requisitions");
    const links = within(screen.getByRole("navigation", { name: "Navigation" })).getAllByRole("link");
    expect(links.map(link => link.getAttribute("href"))).toEqual(["#/requisitions", "#/manager/requisitions"]);
    expect(screen.queryByTestId("reports-page")).toBeNull();

    act(() => {
      window.location.hash = "#/admin/items";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await waitFor(() => expect(window.location.hash).toBe("#/requisitions"));
    expect(screen.queryByTestId("items-page")).toBeNull();
  });

  test("retains a permitted detail link and uses grants returned by login without another session request", async () => {
    const path = "#/manager/requisitions/10000000-0000-4000-8000-000000000001/review";
    window.location.hash = path;
    const normalFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((input, init) => {
      if (String(input).endsWith("/api/v1/auth/me")) return Promise.resolve(json({}, 401));
      if (String(input).endsWith("/api/v1/auth/login")) {
        return Promise.resolve(json({ user: { id: "u-dom", username: "dom-user", email: null, permissions: ["request.review"] } }));
      }
      return normalFetch(input, init);
    });
    const { App } = await import("./App");
    const user = userEvent.setup();
    render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);
    await user.type(await screen.findByLabelText(/Username/), "dom-user");
    await user.type(screen.getByLabelText(/Password/), "safe-test-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect((await screen.findByTestId("manager-page")).getAttribute("data-path")).toBe(path);
    expect(window.location.hash).toBe(path);
    expect(vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith("/api/v1/auth/me"))).toHaveLength(1);
  });

  test("shows a no-access state without opening a protected page when no view is granted", async () => {
    window.location.hash = "#/admin/items";
    setGrants(["profile.read", "request.approve", "reports.export"]);
    const { App } = await import("./App");
    render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);
    await screen.findByText("Your account has no accessible pages");
    expect(within(screen.getByRole("navigation", { name: "Navigation" })).queryAllByRole("link")).toHaveLength(0);
    expect(screen.queryByTestId("items-page")).toBeNull();
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  });

  test("rechecks revoked page access in the background and ignores branch and action denials", async () => {
    window.location.hash = "#/reports/branches";
    setGrants(["reports.view", "request.submit", "branch.read"]);
    const { App } = await import("./App");
    render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);
    await screen.findByTestId("reports-page");
    setGrants(["request.submit", "branch.read"]);
    const sessionReads = () => vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith("/api/v1/auth/me")).length;
    const denied = { code: "PERMISSION_REQUIRED", message: "Required permission is missing." };
    act(() => {
      notifyApiAccess(403, { message: "The user is not authorized for this branch." });
      notifyApiAccess(403, denied, "POST");
    });
    expect(sessionReads()).toBe(1);
    expect(screen.getByTestId("reports-page")).toBeTruthy();
    act(() => {
      notifyApiAccess(403, denied);
      notifyApiAccess(403, denied);
    });
    await screen.findByTestId("requisition-page");
    expect(sessionReads()).toBe(2);
    expect(window.location.hash).toBe("#/requisitions");
    expect(screen.queryByRole("link", { name: "Reports" })).toBeNull();
  });

  test.each(["en", "ar"])("requests sign-in in %s after authentication expires while retaining the current route", async locale => {
    await i18n.changeLanguage(locale);
    window.location.hash = "#/admin/items";
    const { App } = await import("./App");
    render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);
    await screen.findByTestId("items-page");
    act(() => notifySessionExpired(401, { message: "Authentication is required." }));
    await screen.findByRole("button", { name: i18n.t("signIn") });
    expect(screen.getByRole("alert").textContent).toContain(i18n.t("sessionExpired"));
    expect(screen.queryByTestId("items-page")).toBeNull();
    expect(window.location.hash).toBe("#/admin/items");
  });

  test("immediately clears cached data and displays the administrative reason on a live event", async () => {
    let source!: MockEvents;
    class MockEvents extends EventTarget {
      close = vi.fn();
      constructor(readonly url: string) { super(); source = this; }
    }
    vi.stubGlobal("EventSource", MockEvents);
    try {
      await i18n.changeLanguage("ar");
      window.location.hash = "#/admin/items";
      const { App } = await import("./App");
      render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);
      await screen.findByTestId("items-page");
      pageClient.setQueryData(["master", "private-items"], [1, 2]);
      expect(source.url).toBe("/api/v1/auth/events");
      act(() => { source.dispatchEvent(new Event("account-disabled")); });
      expect((await screen.findByRole("alert")).textContent).toContain("تم إيقاف حسابك من قبل الإدارة");
      expect(screen.queryByTestId("items-page")).toBeNull();
      expect(pageClient.getQueryData(["master", "private-items"])).toBeUndefined();
      expect(pageClient.getQueryCache().getAll()).toHaveLength(0);
      expect(source.close).toHaveBeenCalled();
      act(() => notifySessionExpired(401, { message: "Authentication is required." }));
      expect(screen.getByRole("alert").textContent).toContain(i18n.t("accountDisabled"));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("rechecks a suspended session on reconnect and handles disabled accounts", async () => {
    window.location.hash = "#/admin/items";
    const { App } = await import("./App");
    render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);
    await screen.findByTestId("items-page");
    const normal = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((input, init) => String(input).endsWith("/auth/me")
      ? Promise.resolve(json({ code: "ACCOUNT_DISABLED" }, 401)) : normal(input, init));
    act(() => { window.dispatchEvent(new Event("online")); });
    expect((await screen.findByRole("alert")).textContent).toContain(i18n.t("accountDisabled"));
    expect(screen.queryByTestId("items-page")).toBeNull();
  });

  test("keeps the session for a CSRF error, missing permission, or server failure", async () => {
    window.location.hash = "#/admin/items";
    const { App } = await import("./App");
    render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);
    await screen.findByTestId("items-page");
    act(() => {
      notifySessionExpired(401, { message: "CSRF validation failed." });
      notifySessionExpired(403, { message: "Required permission is missing." });
      notifySessionExpired(500, { message: "An unexpected error occurred." });
    });
    expect(screen.getByTestId("items-page")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  });

  test("does not interrupt a workspace during connection checks, but blocks it on a confirmed outage", async () => {
    window.location.hash = "#/reports";
    const ticks: Array<() => void> = [];
    const realSetInterval = window.setInterval.bind(window);
    vi.spyOn(window, "setInterval").mockImplementation((callback, timeout) => {
      if (timeout === 30_000 && typeof callback === "function") ticks.push(callback as () => void);
      return realSetInterval(callback, timeout) as unknown as ReturnType<typeof window.setInterval>;
    });
    const normalFetch = vi.mocked(fetch).getMockImplementation()!;
    let settle: ((response: Response) => void) | undefined;
    vi.mocked(fetch).mockImplementation((input, init) => String(input).includes("/health/live")
      ? new Promise<Response>(resolve => { settle = resolve; }) : normalFetch(input, init));
    const { App } = await import("./App");
    render(<I18nextProvider i18n={i18n}><App /></I18nextProvider>);
    const workspace = await screen.findByTestId("reports-page");
    expect(workspace.getAttribute("data-online")).toBe("true");
    await waitFor(() => expect(settle).toBeTypeOf("function"));
    await act(async () => { settle!(json({ status: "ok" })); });
    act(() => { ticks.forEach(tick => tick()); });
    expect(workspace.getAttribute("data-online")).toBe("true");
    await act(async () => { settle!(json({}, 503)); });
    expect(workspace.getAttribute("data-online")).toBe("false");
    act(() => { ticks.forEach(tick => tick()); });
    expect(workspace.getAttribute("data-online")).toBe("false");
    await act(async () => { settle!(json({ status: "ok" })); });
    expect(workspace.getAttribute("data-online")).toBe("true");
  });
});
