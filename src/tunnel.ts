// A free https address for a local port, from Cloudflare's quick tunnels. No account is needed.
// The address is random, changes every time it opens and stops working when the app closes.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const LINK_FILE = fileURLToPath(new URL("../tmp/cloudflared" + (process.platform === "win32" ? ".exe" : ""), import.meta.url));
const command = (port: number) => [existsSync(LINK_FILE) ? LINK_FILE : "cloudflared", "tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:" + port];

/** Keeps trying, so moving the laptop to another network brings the link back without a restart. */
export function openLink(port: number, on: { ready(url: string): void; down(why: string): void }, run = command(port), again = 12_000) {
  let child: ChildProcess, timer: NodeJS.Timeout | undefined, closing = false, told = "";
  const down = (why: string) => { if (why !== told) on.down((told = why)); };
  const open = () => {
    let address = "", registered = false, missing = false, log = "";
    child = spawn(run[0], run.slice(1), { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    child.on("error", () => { missing = true; down("Run npm run link once to install the free link"); });
    child.on("exit", () => {
      if (closing || missing) return;
      if (registered || !told) down("The public link closed. Trying again");
      timer = setTimeout(open, again);
      timer.unref();
    });
    child.stderr!.on("data", (chunk) => {
      log = (log + chunk).slice(-9000);
      address ||= log.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/)?.[0] ?? "";
      if (registered) return;
      if (address && log.includes("Registered tunnel connection")) {
        registered = true;
        told = "";
        on.ready(address);
      } else if (log.includes("critical failures")) down("This network blocks the free link. Use a phone hotspot");
    });
  };
  open();
  const close = () => { closing = true; clearTimeout(timer); child.kill(); };
  process.once("exit", close);
  return close;
}
