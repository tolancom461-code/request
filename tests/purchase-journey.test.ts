import { expect, it } from "vitest";
import { journeys } from "../apps/api/src/purchase-events.js";
function point(supplier: string, time: string, sequence: number, deviceId = "a") {
  return {
    agentId: "agent",
    agent: "A",
    supplierId: supplier,
    number: supplier,
    supplier,
    deviceId,
    sequence,
    status: "purchased",
    actedAt: new Date("2026-12-01T" + time + ":00Z"),
    receivedAt: new Date("2026-12-01T10:00:00Z"),
  };
}
it("reconstructs repeated stops by local action, independently of arrival order", () => {
  const [trip] = journeys([
    point("A", "09:00", 4),
    point("B", "08:35", 3),
    point("A", "08:00", 1),
    point("A", "08:20", 2),
  ]);
  expect(trip.suspect).toBe(false);
  expect(trip.visits.map(v => [v.supplier, v.count, v.gapSeconds])).toEqual([
    ["A", 2, 900],
    ["B", 1, 1500],
    ["A", 1, null],
  ]);
});
it("withholds intervals for a reversed clock, future time or multiple devices", () => {
  for (const last of [point("B", "07:00", 2), point("B", "10:20", 2), point("B", "08:30", 2, "b")]) {
    const [trip] = journeys([point("A", "08:00", 1), last]);
    expect(trip.suspect).toBe(true);
    expect(trip.visits.every(v => v.gapSeconds === null)).toBe(true);
  }
});
