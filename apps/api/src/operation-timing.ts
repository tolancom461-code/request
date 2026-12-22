import { AsyncLocalStorage } from "node:async_hooks";
import type { Prisma, PrismaClient } from "@prisma/client";

// Per-request aggregates only. Never retain SQL, arguments, headers or route identifiers.
type Phase = "access" | "session" | "grants" | "transaction" | "tx_open" | "tx_close" | "pricing";
type Metrics = {
  phases: Map<Phase, number>;
  calls: number;
  active: number;
  busySince: number;
  busy: number;
  longest: number;
};
const timing = new AsyncLocalStorage<Metrics>();

export function startTiming<T>(next: () => T): T {
  return timing.run({ phases: new Map(), calls: 0, active: 0, busySince: 0, busy: 0, longest: 0 }, next);
}

function add(metrics: Metrics, phase: Phase, ms: number) {
  metrics.phases.set(phase, (metrics.phases.get(phase) ?? 0) + ms);
}

export async function timed<T>(phase: Phase, work: () => Promise<T>): Promise<T> {
  const values = timing.getStore();
  if (!values) return work();
  const start = performance.now();
  try {
    return await work();
  } finally {
    add(values, phase, performance.now() - start);
  }
}

// One Prisma operation can execute several statements. Count elapsed time only
// once when multiple operations wait in parallel, including on the same connection.
export function timedQuery<T>(work: () => Promise<T>): Promise<T> {
  const metrics = timing.getStore();
  if (!metrics) return work();
  return trackQuery(metrics, work);
}

async function trackQuery<T>(metrics: Metrics, work: () => Promise<T>) {
  const start = performance.now();
  if (!metrics.active++) metrics.busySince = start;
  metrics.calls++;
  try {
    return await work();
  } finally {
    const end = performance.now();
    metrics.longest = Math.max(metrics.longest, end - start);
    if (!--metrics.active) metrics.busy += end - metrics.busySince;
  }
}

// Opening includes pool wait and BEGIN. Closing includes commit or rollback.
// Keep each retry distinct from any application backoff in the outer transaction phase.
export async function measuredTransaction<T>(
  db: Pick<PrismaClient, "$transaction">,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
  options?: { maxWait?: number; timeout?: number; isolationLevel?: Prisma.TransactionIsolationLevel },
): Promise<T> {
  const metrics = timing.getStore();
  if (!metrics) return db.$transaction(work, options);
  const start = performance.now();
  let finished: number | undefined;
  try {
    return await db.$transaction(async tx => {
      add(metrics, "tx_open", performance.now() - start);
      try {
        return await work(tx);
      } finally {
        finished = performance.now();
      }
    }, options);
  } finally {
    if (finished !== undefined) add(metrics, "tx_close", performance.now() - finished);
  }
}

export function serverTiming(elapsed: number) {
  const fields = ["rom;dur=" + elapsed.toFixed(1)];
  const metrics = timing.getStore();
  if (!metrics) return fields[0];
  for (const [name, duration] of metrics.phases) fields.push(name + ";dur=" + duration.toFixed(1));
  if (metrics.calls) {
    fields.push(`db;dur=${metrics.busy.toFixed(1)};desc="${metrics.calls} calls"`);
    fields.push("db_max;dur=" + metrics.longest.toFixed(1));
  }
  return fields.join(", ");
}
