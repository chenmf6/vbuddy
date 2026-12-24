import { spawn } from "node:child_process";

const children = [];
function start(name, cmd, args) {
  const child = spawn(cmd, args, { stdio: "inherit", env: process.env });
  child.on("exit", (code) => {
    console.log(`[dev] ${name} exited with code ${code}`);
    if (running) shutdown(code ?? 0);
  });
  children.push(child);
  return child;
}

let running = true;
function shutdown(code = 0) {
  if (!running) return;
  running = false;
  for (const c of children) {
    if (!c.killed) c.kill("SIGTERM");
  }
  setTimeout(() => process.exit(code), 300);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

console.log("[dev] starting api + worker + web");
start("api", process.execPath, ["apps/server/dist/index.js"]);
start("worker", process.execPath, ["apps/worker/dist/index.js"]);
start("web", "pnpm", ["--filter", "@vbuddy/web", "dev"]);
