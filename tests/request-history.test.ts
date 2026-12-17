import { expect, it } from "vitest";
import { compareRequestEvents } from "../apps/api/src/request-history.js";
import { requestReason, supplierDisplayCode } from "../apps/web/src/request-display.js";

it("orders an automatic handoff after approval even with a lower ID at the same timestamp", () => {
  const occurredAt = new Date("2026-12-15T09:00:00Z");
  const events = [
    { id: "a", occurredAt, toStatus: "sent_to_warehouse" as const },
    { id: "z", occurredAt, toStatus: "approved" as const },
    { id: "b", occurredAt: new Date(occurredAt.getTime() - 1), toStatus: "returned" as const },
  ];
  expect(events.sort(compareRequestEvents).map(x => x.id)).toEqual(["b", "z", "a"]);
});

it("keeps manual comments and normal supplier references intact", () => {
  const event = { actorType: "user", toStatus: "sent_to_warehouse", reason: "manager_approval_auto_handoff" };
  expect(requestReason(event, () => "translated")).toBe(event.reason);
  expect(supplierDisplayCode("SUP-12345")).toBe("SUP-12345");
  expect(supplierDisplayCode("HIST-SUP-0123456789abcdefaabbccdd")).toBe("SUP-AABBCCDD");
});
