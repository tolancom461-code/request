import { TRIAL_CART_PREFIX } from "./cart-storage";
import Dexie from "dexie";
import type { Queue } from "./components/cart-commands";

export const syncTag = "rom-pending-v1";
export const syncLock = "rom-replay-v1";
export type Binding = { actor: string; scope: string; branch?: string; cart: boolean; expires: number };
export type Replica = {
  id: string; actor: string; scope: string; branchId: string;
  source: string; remaining: Queue; progressed?: boolean; blocked?: boolean;
};

// The service worker cannot access localStorage. Keep its acknowledgements
// separate until a window can compare them with the precise original snapshot.
const db = new Dexie("rom-background");
db.version(1).stores({binding: "", carts: "id,actor"});
export const binding = db.table<Binding,string>("binding");
export const carts = db.table<Replica,string>("carts");

export function removeTrialReplicas() {
  return carts.where("id").startsWith(TRIAL_CART_PREFIX).delete();
}
