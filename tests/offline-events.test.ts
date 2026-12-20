import { describe, expect, it, vi } from "vitest";
import { SessionEvents } from "../apps/api/src/session-events.service.js";

describe("Offline refresh notifications", () => {
  it("coalesces changes and limits empty hints to the intended screens", () => {
    vi.useFakeTimers();
    const events = new SessionEvents({} as never,{wasDisabled:()=>false} as never);
    const listen = (id:string,grant:string) => {
      const stream = events.open({id,userId:id} as never,[grant]);
      stream.read();
      return stream;
    };
    try {
      const branch = listen("branch","request.submit");
      const warehouse = listen("warehouse","warehouse.process");
      const other = listen("user","other");
      events.notifyChange("/api/v1/admin/users/:id");
      events.notifyChange("/api/v1/requisitions/:id/items");
      vi.advanceTimersByTime(1100);
      expect(branch.read()).toBeNull();
      expect(warehouse.read()).toBeNull();
      events.notifyChange("/api/v1/admin/item-setup/items/:id");
      events.notifyChange("/api/v1/admin/categories");
      const manager = listen("manager","request.review");
      events.notifyChange("/api/v1/requisitions/:requestId/submit");
      events.notifyChange("/api/v1/requisitions/:requestId/resubmit");
      events.notifyChange("/api/v1/manager/requests/:id/approve");
      vi.advanceTimersByTime(100);
      expect(manager.read().toString()).toBe("event: workflow-changed\ndata: {}\n\n");
      expect(branch.read()).toBeNull();
      vi.advanceTimersByTime(1000);
      expect(branch.read().toString()).toBe("event: catalog-changed\ndata: {}\n\n");
      expect(warehouse.read().toString()).toBe("event: workflow-changed\ndata: {}\n\n");
      expect(other.read()).toBeNull();
      events.notifyChange("/api/v1/requisitions/:requestId/cart-submit");
      vi.advanceTimersByTime(100);
      expect(manager.read().toString()).toContain("workflow-changed");
      expect(branch.read()).toBeNull();
    } finally {
      events.onModuleDestroy();
      vi.useRealTimers();
    }
  });
});
