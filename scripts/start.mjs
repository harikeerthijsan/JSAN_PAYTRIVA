// Production start: apply database migrations, then run the Next.js server.
//
// Railway stops the old container with SIGTERM on every deploy (and before the new one starts,
// because the service has a volume). `next start` exits with code 143 on SIGTERM, and through
// `npm start` with `&&` the shell itself is killed by the signal, so Railway reported each normal
// replacement as a crash and sent a "Deploy Crashed" email. This wrapper forwards the signal to the
// server and exits with code 0 when the stop was requested. The npm script starts it with `exec`
// so the shell npm uses is replaced by this process instead of being killed by the signal itself.
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";

const root = process.cwd();
const prismaCli = path.join(root, "node_modules", "prisma", "build", "index.js");
const nextCli = path.join(root, "node_modules", "next", "dist", "bin", "next");

const migrate = spawnSync(process.execPath, [prismaCli, "migrate", "deploy"], { stdio: "inherit" });
if (migrate.status !== 0) process.exit(migrate.status ?? 1);

const server = spawn(process.execPath, [nextCli, "start", ...process.argv.slice(2)], { stdio: "inherit" });
let stopping = false;

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    server.kill(signal);
    // If the server does not exit in time, leave anyway: this was a requested stop.
    setTimeout(() => process.exit(0), 10_000).unref();
  });
}

server.on("exit", (code) => process.exit(stopping ? 0 : (code ?? 1)));
