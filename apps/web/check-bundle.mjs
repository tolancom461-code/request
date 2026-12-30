// Run from the project root with node apps/web/check-bundle.mjs.
// Inspect the same Rollup graph and Workbox output produced by the normal Vite build.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "vite";

process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const result = await build({ logLevel: "warn" });
const output = (Array.isArray(result) ? result[0] : result).output;
const chunks = output.filter(file => file.type === "chunk");
const entry = chunks.find(c => c.isEntry);
assert(entry, "No application entry");
const byPath = new Map(chunks.map(c => [c.fileName,c]));
const routes = new Map(chunks.filter(c => c.isDynamicEntry).map(c => [c.name,c]));
function graph(...roots) {
  const seen = new Set();
  function add(c) {
    assert(c, "Missing module in production build");
    if (seen.has(c)) return;
    seen.add(c);
    for (const path of c.imports) add(byPath.get(path));
  }
  roots.forEach(add);
  return seen;
}
function sizes(files) {
  let bytes = 0, gzip = 0;
  for (const file of files) {
    bytes += Buffer.byteLength(file.code);
    gzip += gzipSync(file.code).length;
  }
  return {bytes,gzip};
}
const startup = graph(entry);
const shell = routes.get("application-shell");
const login = routes.get("login-screen");
assert(shell && login);
assert(!startup.has(login) && !startup.has(shell), "User screens leaked into boot");
assert(!graph(login).has(shell) && !graph(shell).has(login), "Login and workspace must load independently");
const summary = {
  entry:sizes([entry]), startup:sizes(startup), login:sizes(graph(entry,login)),
  shell:sizes(graph(entry,shell)), all:sizes(chunks),
};
const screens = ["requisition","chef","inbox","inspection","warehouse","assignments","invoices",
  "items","admin","reports-dashboard","audit","photo-workspace","manager-approval"];
for (const name of screens) {
  const route = routes.get(name);
  assert(route, "Missing lazy screen " + name);
  const loaded = graph(entry,shell,route);
  summary[name] = sizes(loaded);
  for (const other of screens) {
    if (other !== name) assert(!loaded.has(routes.get(other)), name + " imports " + other);
  }
}
console.table(summary);
assert(summary.entry.bytes < 500000, "Entry exceeds the original warning threshold");
assert(summary.startup.bytes < 800000, "Check eager imports at startup");
const worker = readFileSync("dist/sw.js","utf8");
const assets = output.filter(c=>/\.(js|css)$/.test(c.fileName));
for (const {fileName} of assets) assert(worker.includes(fileName),"Missing from offline precache: "+fileName);
console.log("Verified offline JS and CSS assets:",assets.length);
