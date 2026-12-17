import { afterEach, expect, test, vi } from "vitest";
import { watchAppUpdates } from "./app-updates";
import { CART_DRAINED, CART_PREFIX } from "./cart-storage";

const stops: Array<() => void> = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  localStorage.clear();
});

function setup(mode: "waiting" | "current" | "first" = "waiting") {
  const worker = Object.assign(new EventTarget(), { state: "installed", postMessage: vi.fn() });
  const original = mode === "first" ? null : {} as ServiceWorker;
  const reg = Object.assign(new EventTarget(), {
    active: original, update: vi.fn(),
    waiting: mode === "waiting" ? worker : null,
    installing: null as typeof worker | null,
  });
  const workers = Object.assign(new EventTarget(), {
    controller: original, register: vi.fn().mockResolvedValue(reg),
  });
  const reload = vi.fn();
  const start = () => {
    const stop = watchAppUpdates("119", workers as unknown as ServiceWorkerContainer, original, reload)!;
    stops.push(stop);
    return stop;
  };
  const activate = () => {
    workers.controller = worker as unknown as ServiceWorker;
    reg.waiting = null;
    workers.dispatchEvent(new Event("controllerchange"));
  };
  return { start, worker, workers, reg, reload, activate };
}

test("a waiting release activates once and reloads only after it controls this tab", async () => {
  const app = setup();
  app.start();
  await Promise.resolve();
  expect(app.workers.register).toHaveBeenCalledWith("/sw.js", { updateViaCache: "none" });
  expect(app.worker.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
  window.dispatchEvent(new Event("storage"));
  expect(app.worker.postMessage).toHaveBeenCalledOnce();
  expect(app.reload).not.toHaveBeenCalled();
  app.activate();
  app.activate();
  expect(app.reload).toHaveBeenCalledOnce();
});

test("an update found during startup waits for installation", async () => {
  const app = setup("current");
  app.start();
  await Promise.resolve();
  expect(app.reg.update).toHaveBeenCalledOnce();
  app.worker.state = "installing";
  app.reg.installing = app.worker;
  app.reg.dispatchEvent(new Event("updatefound"));
  expect(app.worker.postMessage).not.toHaveBeenCalled();
  app.reg.waiting = app.worker;
  app.reg.installing = null;
  app.worker.state = "installed";
  app.worker.dispatchEvent(new Event("statechange"));
  expect(app.worker.postMessage).toHaveBeenCalledOnce();
});

test("the first installation never forces a refresh", async () => {
  const app = setup("first");
  app.start();
  await Promise.resolve();
  app.activate();
  expect(app.reload).not.toHaveBeenCalled();
});

test.each(["pointerdown", "input", "submit", "keydown", "click"])("protects work after %s even if another tab updates", async type => {
  const app = setup();
  app.start();
  window.dispatchEvent(new Event(type));
  await Promise.resolve();
  app.activate();
  expect(app.worker.postMessage).not.toHaveBeenCalled();
  expect(app.reload).not.toHaveBeenCalled();
});

test("a save starting between skipWaiting and controllerchange prevents reload", async () => {
  const app = setup();
  app.start();
  await Promise.resolve();
  expect(app.worker.postMessage).toHaveBeenCalledOnce();
  window.dispatchEvent(new Event("submit"));
  app.activate();
  expect(app.reload).not.toHaveBeenCalled();
});

test("waits for all queues of the current user before activation and rechecks on reload", async () => {
  const app = setup();
  const key = CART_PREFIX + "119:branch";
  localStorage.setItem(key, "pending");
  localStorage.setItem(CART_PREFIX + "1190:other", "other account");
  app.start();
  await Promise.resolve();
  expect(app.worker.postMessage).not.toHaveBeenCalled();
  localStorage.removeItem(key);
  window.dispatchEvent(new Event(CART_DRAINED));
  expect(app.worker.postMessage).toHaveBeenCalledOnce();
  localStorage.setItem(key, "new");
  app.activate();
  expect(app.reload).not.toHaveBeenCalled();
  localStorage.removeItem(key);
  window.dispatchEvent(new Event("storage"));
  expect(app.reload).toHaveBeenCalledOnce();
});

test("retries on reconnect and does not refresh a background tab", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const app = setup();
  app.start();
  expect(app.workers.register).not.toHaveBeenCalled();
  online.mockReturnValue(true);
  window.dispatchEvent(new Event("online"));
  await Promise.resolve();
  expect(app.worker.postMessage).not.toHaveBeenCalled();
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(app.worker.postMessage).toHaveBeenCalledOnce();
});
