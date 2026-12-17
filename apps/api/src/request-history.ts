import { RequestStatus } from "@prisma/client";

// Approval and automatic handoff share one transaction timestamp.
const workflow: RequestStatus[] = [
  "draft", "pending_approval", "returned", "rejected", "approved",
  "sent_to_warehouse", "preparing", "ready", "dispatched", "completed",
];

type Event = { id: string; occurredAt: Date; toStatus: RequestStatus };
export function compareRequestEvents(a: Event, b: Event) {
  return a.occurredAt.getTime() - b.occurredAt.getTime()
    || workflow.indexOf(a.toStatus) - workflow.indexOf(b.toStatus)
    || a.id.localeCompare(b.id);
}
