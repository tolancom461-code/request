import { replay } from "./background-replay";
import { syncTag } from "./background-store";

const worker = globalThis as unknown as {
  addEventListener(type: "sync", handle: (event: {tag: string; waitUntil(task: Promise<void>): void}) => void): void;
  clients: { matchAll(options: {type: "window"; includeUncontrolled: boolean}): Promise<unknown[]> };
};
worker.addEventListener("sync", event => {
  if (event.tag !== syncTag) return;
  const hasWindows = async () =>
    (await worker.clients.matchAll({ type: "window", includeUncontrolled: true })).length > 0;
  event.waitUntil((async () => {
    // Browsers can fire immediately while the registering tab is closing.
    // Let the page finish its last IndexedDB transaction before checking again.
    if (await hasWindows()) await new Promise(resolve => setTimeout(resolve, 1200));
    await replay(hasWindows);
  })());
});
