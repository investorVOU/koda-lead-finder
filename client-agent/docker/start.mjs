import { spawn } from "node:child_process";
import { writeFile, mkdir } from "node:fs/promises";
import { randomBytes } from "node:crypto";

// tini reaps orphaned grandchildren; this small supervisor restarts each process independently.
const customArgs = process.argv.slice(2);
if (customArgs[0] === "node") customArgs.shift();
const bundled = process.env.BUNDLED_SEARXNG !== "false" && !customArgs.length;
const env = { ...process.env, SEARXNG_URL: bundled ? "http://127.0.0.1:8080" : process.env.SEARXNG_URL,
  INTERNAL_SEARCH_TOKEN: randomBytes(32).toString("hex"),
  SEARXNG_SETTINGS_PATH: "/tmp/kodarai-searxng/settings.yml", SEARXNG_SECRET: process.env.SEARXNG_SECRET_KEY || randomBytes(32).toString("hex"),
  GRANIAN_HOST: "127.0.0.1", GRANIAN_PORT: "8080", GRANIAN_INTERFACE: "wsgi", GRANIAN_WORKERS: "1",
  GRANIAN_BLOCKING_THREADS: process.env.SEARXNG_CONCURRENCY || "1", GRANIAN_BACKPRESSURE: process.env.SEARXNG_BACKPRESSURE || "2",
  GRANIAN_WORKERS_KILL_TIMEOUT: "20s", GRANIAN_WEBSOCKETS: "false", SEARXNG_DEBUG: "false",
};
function number(key, fallback, min, max) {
  const value = Number(process.env[key] ?? fallback);
  if (!Number.isFinite(value) || value < min || value > max) throw new Error(`Invalid ${key}`);
  return value;
}
if (bundled) {
  const timeout = number("SEARXNG_SEARCH_TIMEOUT", 8, 2, 30);
  const concurrency = number("SEARXNG_CONCURRENCY", 1, 1, 8);
  env.GRANIAN_BLOCKING_THREADS = String(concurrency);
  await mkdir("/tmp/kodarai-searxng", { recursive: true, mode: 0o700 });
  const engines = [{ name: "mwmbl", engine: "kodarai_mwmbl", shortcut: "mwm", categories: ["general"], disabled: false }];
  // Optional official API, never scraped search-result pages. Its backend bridge enforces existing API budgets.
  if (process.env.SEARXNG_PLACES_ENABLED === "true") engines.push({ name: "kodarai places", engine: "kodarai_places", shortcut: "kp", categories: ["general"], disabled: false });
  const settings = {
    use_default_settings: { engines: { keep_only: [] } },
    general: { debug: false, instance_name: "Private KodarAi Search", enable_metrics: false },
    server: { secret_key: env.SEARXNG_SECRET, bind_address: "127.0.0.1", port: 8080, limiter: false, public_instance: false, image_proxy: false },
    search: { formats: ["json"], autocomplete: "", safe_search: 1, default_lang: "en", max_page: 1 },
    outgoing: { request_timeout: timeout, max_request_timeout: timeout, pool_connections: concurrency * 2, pool_maxsize: concurrency * 2, enable_http2: false },
    engines,
  };
  // JSON is valid YAML. Owner secrets are written only to a mode-0600 ephemeral file.
  await writeFile(env.SEARXNG_SETTINGS_PATH, JSON.stringify(settings), { mode: 0o600 });
}
const components = new Map();
let stopping = false;
const timers = new Set();
function launch(name, command, args, cwd) {
  if (stopping) return;
  const old = components.get(name);
  const started = Date.now();
  // Provider request URLs, access tokens and full search queries never reach container logs.
  const child = spawn(command, args, { env, cwd, detached: true, stdio: name === "search" ? ["ignore", "ignore", "ignore"] : ["ignore", "inherit", "inherit"] });
  components.set(name, { child, failures: old?.failures ?? 0 });
  console.log(`${name} process started`);
  const restart = () => {
    if (stopping) return;
    const state = components.get(name);
    state.failures = Date.now() - started > 60000 ? 0 : state.failures + 1;
    const delay = Math.min(30000, 1000 * 2 ** Math.min(state.failures, 5));
    console.error(`${name} process stopped; restarting in ${delay}ms`);
    const timer = setTimeout(() => { timers.delete(timer); launch(name, command, args, cwd); }, delay);
    timers.add(timer);
  };
  child.once("error", () => { console.error(`${name} process could not start`); });
  child.once("close", (code) => {
    if (customArgs.length && !stopping) process.exit(code ?? 1);
    restart();
  });
}
if (bundled) launch("search", "/usr/local/searxng/.venv/bin/granian", ["--log-level", "error", "--no-access-log", "searx.webapp:app"], "/usr/local/searxng");
launch("agent", process.execPath, customArgs.length ? customArgs : ["dist/server/server.js"], "/app");
async function stop() {
  if (stopping) return;
  stopping = true;
  for (const timer of timers) clearTimeout(timer);
  const children = [...components.values()].map((x) => x.child);
  const exited = children.map((child) => new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once("exit", resolve);
    try { process.kill(-child.pid, "SIGTERM"); } catch { resolve(); }
  }));
  const timeout = setTimeout(() => {
    for (const child of children) try { process.kill(-child.pid, "SIGKILL"); } catch { /* already stopped */ }
  }, 27000);
  await Promise.all(exited);
  clearTimeout(timeout);
}
process.once("SIGTERM", () => void stop());
process.once("SIGINT", () => void stop());
