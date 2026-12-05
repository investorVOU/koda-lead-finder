import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { readFileSync, existsSync } from "node:fs";
import { parseEnv } from "node:util";
async function available(port: number, host = "localhost"): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, host, () => server.close(() => resolve(true)));
  });
}
const local = existsSync(".env") ? parseEnv(readFileSync(".env", "utf8")) : {};
const apiPort = Number(process.env.PORT ?? local.PORT ?? 4310);
if (!(await available(apiPort, "127.0.0.1")))
  throw new Error(
    `The client-agent API port ${apiPort} is already in use. Stop the existing dev instance before starting another.`,
  );
let uiPort = Number(process.env.DEV_UI_PORT ?? 5174);
while (!(await available(uiPort))) uiPort++;
const env = {
  ...process.env,
  DEV_UI_ORIGIN: `http://localhost:${uiPort}`,
  DEV_API_PORT: String(apiPort),
};
const children = [
  spawn(
    process.execPath,
    ["--import", "tsx", "--env-file-if-exists=.env", "--watch", "src/server.ts"],
    { stdio: "inherit", windowsHide: true, env },
  ),
  spawn(
    process.execPath,
    ["--import", "tsx", "--env-file-if-exists=.env", "--watch", "src/worker.ts"],
    { stdio: "inherit", windowsHide: true, env },
  ),
  spawn(
    process.execPath,
    [
      "node_modules/vite/bin/vite.js",
      "--host",
      "localhost",
      "--port",
      String(uiPort),
      "--strictPort",
    ],
    { stdio: "inherit", windowsHide: true, env },
  ),
];
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children)
    if (child.pid) {
      if (process.platform === "win32")
        spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
      else child.kill("SIGTERM");
    }
  process.exitCode = code;
}
for (const child of children) {
  child.on("error", () => stop(1));
  child.on("exit", (code) => {
    if (!stopping) stop(code ?? 1);
  });
}
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());
console.log(
  `Client agent: dashboard http://localhost:${uiPort}, API http://localhost:${apiPort}, durable worker started. Ctrl+C stops all three.`,
);
