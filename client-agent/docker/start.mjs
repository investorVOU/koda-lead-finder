import { spawn } from "node:child_process";
import { writeFile, mkdir, readFile, rename } from "node:fs/promises";
import { randomBytes } from "node:crypto";

// tini reaps orphaned grandchildren; this small supervisor restarts each process independently.
const customArgs = process.argv.slice(2);
if (customArgs[0] === "node") customArgs.shift();
const bundled = process.env.BUNDLED_SEARXNG !== "false" && !customArgs.length;
const env = {
  ...process.env,
  SEARXNG_URL: bundled ? "http://127.0.0.1:8080" : process.env.SEARXNG_URL,
  INTERNAL_SEARCH_TOKEN: randomBytes(32).toString("hex"),
  INTERNAL_SUPERVISOR_TOKEN: randomBytes(32).toString("hex"),
  AGENT_CONTAINER_BOOT_ID: randomBytes(16).toString("hex"),
  SEARXNG_SETTINGS_PATH: "/tmp/kodarai-searxng/settings.yml",
  SEARXNG_SECRET: process.env.SEARXNG_SECRET_KEY || randomBytes(32).toString("hex"),
  GRANIAN_HOST: "127.0.0.1",
  GRANIAN_PORT: "8080",
  GRANIAN_INTERFACE: "wsgi",
  GRANIAN_WORKERS: "1",
  GRANIAN_BLOCKING_THREADS: process.env.SEARXNG_CONCURRENCY || "1",
  GRANIAN_BACKPRESSURE: process.env.SEARXNG_BACKPRESSURE || "2",
  GRANIAN_WORKERS_KILL_TIMEOUT: "20s",
  GRANIAN_WEBSOCKETS: "false",
  SEARXNG_DEBUG: "false",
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
  const engines = [
    {
      name: "mwmbl",
      engine: "kodarai_mwmbl",
      shortcut: "mwm",
      categories: ["general"],
      disabled: false,
    },
  ];
  // Optional official API, never scraped search-result pages. Its backend bridge enforces existing API budgets.
  if (process.env.SEARXNG_PLACES_ENABLED === "true")
    engines.push({
      name: "kodarai places",
      engine: "kodarai_places",
      shortcut: "kp",
      categories: ["general"],
      disabled: false,
    });
  const settings = {
    use_default_settings: { engines: { keep_only: [] } },
    general: { debug: false, instance_name: "Private KodarAi Search", enable_metrics: false },
    server: {
      secret_key: env.SEARXNG_SECRET,
      bind_address: "127.0.0.1",
      port: 8080,
      limiter: false,
      public_instance: false,
      image_proxy: false,
    },
    search: {
      formats: ["json"],
      autocomplete: "",
      safe_search: 1,
      default_lang: "en",
      max_page: 1,
    },
    outgoing: {
      request_timeout: timeout,
      max_request_timeout: timeout,
      pool_connections: concurrency * 2,
      pool_maxsize: concurrency * 2,
      enable_http2: false,
    },
    engines,
  };
  // JSON is valid YAML. Owner secrets are written only to a mode-0600 ephemeral file.
  await writeFile(env.SEARXNG_SETTINGS_PATH, JSON.stringify(settings), { mode: 0o600 });
}
const components = new Map();
let stopping = false;
const timers = new Set();
let watchdogFailures = 0;
let writingStatus = false;
async function writeStatus() {
  if (writingStatus) return;
  writingStatus = true;
  try {
    const read = async (name) =>
      readFile(`/sys/fs/cgroup/${name}`, "utf8")
        .then((x) => x.trim())
        .catch(() => null);
    const [memory, peak, limit, events] = await Promise.all([
      read("memory.current"),
      read("memory.peak"),
      read("memory.max"),
      read("memory.events"),
    ]);
    const data = {
      at: new Date().toISOString(),
      boot: env.AGENT_CONTAINER_BOOT_ID,
      stopping,
      components: [...components.entries()].map(([name, x]) => ({
        name,
        pid: x.child.pid,
        state: x.state,
        restarts: x.restarts,
        startedAt: x.startedAt,
        lastExit: x.lastExit ?? null,
      })),
      memory: { current: memory, peak, limit, events },
      watchdogFailures,
    };
    await writeFile("/tmp/kodarai-runtime-status.next", JSON.stringify(data), { mode: 0o600 });
    await rename("/tmp/kodarai-runtime-status.next", "/tmp/kodarai-runtime-status.json");
  } catch {
    /* The database diagnostics remain available if the ephemeral status file is unavailable. */
  } finally {
    writingStatus = false;
  }
}
function launch(name, command, args, cwd) {
  if (stopping) return;
  const old = components.get(name);
  const started = Date.now();
  // Provider request URLs, access tokens and full search queries never reach container logs.
  const restarts = old ? old.restarts + 1 : 0;
  const child = spawn(command, args, {
    env: {
      ...env,
      AGENT_RESTART_COUNT: String(name === "agent" ? restarts : 0),
      AGENT_RESTART_REASON: old?.lastExit?.reason ?? "initial_start",
    },
    cwd,
    detached: true,
    stdio: name === "search" ? ["ignore", "ignore", "ignore"] : ["ignore", "inherit", "inherit"],
  });
  components.set(name, {
    child,
    failures: old?.failures ?? 0,
    restarts,
    startedAt: new Date().toISOString(),
    startedMs: started,
    state: "running",
    lastExit: old?.lastExit,
  });
  void writeStatus();
  console.log(`${name} process started`);
  const restart = () => {
    if (stopping) return;
    const state = components.get(name);
    state.failures = Date.now() - started > 60000 ? 0 : state.failures + 1;
    const delay = Math.min(30000, 1000 * 2 ** Math.min(state.failures, 5));
    console.error(`${name} process stopped; restarting in ${delay}ms`);
    const timer = setTimeout(() => {
      timers.delete(timer);
      launch(name, command, args, cwd);
    }, delay);
    timers.add(timer);
  };
  child.once("error", () => {
    console.error(`${name} process could not start`);
  });
  child.once("close", (code, signal) => {
    // A crashed Granian parent can leave a worker holding port 8080. Retire the entire old
    // process group before launching its replacement; tini then reaps exited descendants.
    if (!stopping)
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        /* no surviving descendants */
      }
    const state = components.get(name);
    state.state = "stopped";
    state.lastExit = {
      at: new Date().toISOString(),
      code,
      signal,
      expected: stopping,
      reason: state.watchdogRestart ? "worker_watchdog" : (signal ?? `exit_${code}`),
    };
    void writeStatus();
    if (customArgs.length && !stopping) process.exit(code ?? 1);
    restart();
  });
}
if (bundled)
  launch(
    "search",
    "/usr/local/searxng/.venv/bin/granian",
    ["--log-level", "error", "--no-access-log", "searx.webapp:app"],
    "/usr/local/searxng",
  );
launch(
  "agent",
  process.execPath,
  customArgs.length ? customArgs : ["dist/server/server.js"],
  "/app",
);
const monitor = setInterval(() => {
  void writeStatus();
  if (stopping || customArgs.length) return;
  const agent = components.get("agent");
  if (
    !agent ||
    agent.state !== "running" ||
    agent.watchdogRestart ||
    Date.now() - agent.startedMs < 90000
  )
    return;
  void fetch(`http://127.0.0.1:${env.PORT || 4310}/internal/worker-health`, {
    headers: { "X-Supervisor-Token": env.INTERNAL_SUPERVISOR_TOKEN },
    signal: AbortSignal.timeout(5000),
  })
    .then(async (r) => {
      const data = await r.json();
      if (!r.ok || (data.configured && !data.worker?.running))
        throw new Error("Worker liveness failed");
      watchdogFailures = 0;
    })
    .catch(() => {
      if (++watchdogFailures < 3 || stopping) return;
      agent.watchdogRestart = true;
      console.error("Worker liveness watchdog restarting agent process");
      try {
        process.kill(-agent.child.pid, "SIGTERM");
      } catch {}
      const deadline = setTimeout(() => {
        if (agent.child.exitCode === null && agent.child.signalCode === null)
          try {
            process.kill(-agent.child.pid, "SIGKILL");
          } catch {}
      }, 27000);
      deadline.unref();
    });
}, 30000);
monitor.unref();
async function stop() {
  if (stopping) return;
  stopping = true;
  clearInterval(monitor);
  for (const timer of timers) clearTimeout(timer);
  const children = [...components.values()].map((x) => x.child);
  const exited = children.map(
    (child) =>
      new Promise((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) return resolve();
        child.once("exit", resolve);
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch {
          resolve();
        }
      }),
  );
  const timeout = setTimeout(() => {
    for (const child of children)
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        /* already stopped */
      }
  }, 27000);
  await Promise.all(exited);
  clearTimeout(timeout);
}
process.once("SIGTERM", () => void stop());
process.once("SIGINT", () => void stop());
