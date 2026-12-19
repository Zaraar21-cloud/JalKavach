// A free https address for a local port, from Cloudflare's quick tunnels. No account is needed.
// The address is random, changes on every start and stops working when the app closes.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const LINK_FILE = fileURLToPath(new URL("../tmp/cloudflared" + (process.platform === "win32" ? ".exe" : ""), import.meta.url));
export function openLink(port: number, on: { ready(url: string): void; down(why: string): void }) {
  const child = spawn(existsSync(LINK_FILE) ? LINK_FILE : "cloudflared", ["tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:" + port], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  let address = "", registered = false, closing = false, log = "";
  child.on("error", () => on.down("Run npm run link once to install the free link"));
  child.on("exit", () => { if (!closing) on.down("The public link closed. Restart the app"); });
  child.stderr.on("data", (chunk) => {
    log = (log + chunk).slice(-4000);
    address ||= log.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/)?.[0] ?? "";
    if (registered || !address || !log.includes("Registered tunnel connection")) return;
    registered = true;
    on.ready(address);
  });
  const close = () => { closing = true; child.kill(); };
  process.once("exit", close);
  return close;
}
