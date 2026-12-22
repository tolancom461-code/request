import { AsyncLocalStorage } from "node:async_hooks";

// One context per HTTP request. Only fixed metric names and durations leave the process.
type Phase = "access" | "transaction" | "pricing";
const timing = new AsyncLocalStorage<Map<Phase, number>>();

export function startTiming(next: () => void) {
  timing.run(new Map(), next);
}

export async function timed<T>(phase: Phase, work: () => Promise<T>): Promise<T> {
  const values = timing.getStore();
  if (!values) return work();
  const start = performance.now();
  try {
    return await work();
  } finally {
    values.set(phase, (values.get(phase) ?? 0) + (performance.now() - start));
  }
}

export function serverTiming(elapsed: number) {
  const fields = ["rom;dur=" + elapsed.toFixed(1)];
  for (const [name, duration] of timing.getStore() ?? []) fields.push(name + ";dur=" + duration.toFixed(1));
  return fields.join(", ");
}
