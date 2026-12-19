// npm run link: downloads Cloudflare's official cloudflared program into tmp/, once.
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { LINK_FILE } from "../src/tunnel.ts";

const arch = process.arch === "arm64" ? "arm64" : "amd64";
const name = { win32: "cloudflared-windows-amd64.exe", linux: "cloudflared-linux-" + arch }[process.platform as string];
if (existsSync(LINK_FILE)) console.log("Already installed: " + LINK_FILE);
else if (!name) console.log("On this system, install it with: brew install cloudflared");
else {
  const res = await fetch("https://github.com/cloudflare/cloudflared/releases/latest/download/" + name);
  if (!res.ok) throw Error("Download failed: " + res.status);
  mkdirSync(dirname(LINK_FILE), { recursive: true });
  writeFileSync(LINK_FILE, Buffer.from(await res.arrayBuffer()));
  chmodSync(LINK_FILE, 0o755);
  console.log("Installed: " + LINK_FILE);
}
