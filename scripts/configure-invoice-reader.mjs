// Project-local setup only. Never pass the key as a CLI argument.
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv } from "node:util";

const model = "deepseek-flash";
const root = fileURLToPath(new URL("../", import.meta.url));
const file = fileURLToPath(new URL("../.env", import.meta.url));

export function settingsFor(source, key) {
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const original = parseEnv(source);
  const settings = { ROM_INVOICE_MODEL: model, ROM_INVOICE_ATTEMPTS: "1" };
  if (key !== undefined) {
    if (!/^sk-[A-Za-z0-9_-]{12,256}$/.test(key)) throw Error("format");
    settings.DEEPSEEK_API_KEY = key;
  }
  let result = source;
  for (const [name, value] of Object.entries(settings)) {
    const line = new RegExp("^[\\t ]*(?:export[\\t ]+)?" + name + "[\\t ]*=[^\\r\\n]*", "gm");
    const count = result.match(line)?.length ?? 0;
    if (count > 1) throw Error("ambiguous");
    if (!count && result && !result.endsWith("\n")) result += eol;
    const entry = name + "=" + value;
    result = count ? result.replace(line, entry) : result + entry + eol;
  }
  const parsed = parseEnv(result);
  for (const [name, value] of Object.entries({ ...original, ...settings }))
    if (parsed[name] !== value) throw Error("invalid");
  return result;
}

export async function verify(key) {
  const response = await fetch("https://api.deepseek.com/models", {
    headers: { Authorization: "Bearer " + key },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) return false;
  const data = (await response.json()).data;
  return Array.isArray(data) && data.some(item => item.id === model);
}

async function promptKey() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error("tty");
  const mute = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  const rl = createInterface({ input: process.stdin, output: mute, terminal: true, historySize: 0 });
  try {
    console.log("Paste the DeepSeek API key (hidden) and press Enter. Ctrl+C cancels.");
    return (await rl.question("")).trim();
  } finally {
    rl.close();
  }
}

async function main() {
  if (process.argv.length !== 2) throw Error("arguments");
  if (!lstatSync(file).isFile()) throw Error("file");
  execFileSync("git", ["check-ignore", "--quiet", ".env"], { cwd: root, stdio: "ignore" });
  const source = readFileSync(file, "utf8");
  console.log(
    "ROM - DeepSeek / deepseek-flash. Verify via GET /models, then save in local .env. No invoice sent."
  );
  const key = await promptKey();
  const result = settingsFor(source, key);
  if (!(await verify(key))) {
    console.error("DeepSeek did not confirm access to deepseek-flash. File unchanged.");
    process.exitCode = 1;
    return;
  }
  if (readFileSync(file, "utf8") !== source) throw Error("changed");
  const temp = file + "." + randomUUID();
  try {
    writeFileSync(temp, result, { flag: "wx", mode: 0o600 });
    renameSync(temp, file);
  } finally {
    try {
      unlinkSync(temp);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  console.log("Model access verified. Local settings saved. Restart the local API to apply.");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(() => {
    console.error("Setup failed. Check terminal, key format, local .env and connectivity. No key is logged.");
    process.exitCode = 1;
  });
}
