import { createLiveGateway } from "./ai/gateway.ts";
import { operations } from "./operations.ts";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { networkInterfaces } from "node:os";

const hosted = !!process.env.RENDER || process.env.NODE_ENV === "production";
if (hosted && process.argv.includes("--demo")) throw Error("The phone demo is local only.");
const demo = !hosted && !process.argv.includes("--desk") &&
  (process.argv.includes("--demo") || (!process.env.JALKAVACH_ADMIN_KEY && !process.env.JALKAVACH_DB && !process.env.HOST));
const file = demo ? ":memory:" : process.env.JALKAVACH_DB || "var/jalkavach.sqlite";
if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
const port = Number(process.env.PORT || 3000);
const host = demo ? "127.0.0.1" : process.env.HOST || (hosted ? "0.0.0.0" : "127.0.0.1");
const localSetup = host === "127.0.0.1" && process.env.NODE_ENV !== "production";
if (!localSetup && !process.env.JALKAVACH_ADMIN_KEY)
  throw Error("Configure JALKAVACH_ADMIN_KEY before serving other devices.");
// Gemini helps inside the administrator page. Without a key the desk runs on rules.
const ai = process.env.GEMINI_API_KEY ? createLiveGateway() : null;
// Only expose the disposable rehearsal on a private physical LAN. The laptop
// retains the loopback desk even if a network adapter goes offline.
const lan = demo && Object.entries(networkInterfaces())
  .filter(([name]) => /^(wi-?fi|wlan|en\d|wlp|eth\d|ethernet)/i.test(name))
  .sort(([a], [b]) => Number(/^wi/i.test(b)) - Number(/^wi/i.test(a)))
  .flatMap(([, entries]) => entries ?? [])
  .find((entry) => entry.family === "IPv4" && !entry.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(entry.address));
const showcase = { phoneOrigin: lan ? "http://" + lan.address + ":" + port : null };
const app = operations(demo ? { file, showcase, ai } : { file, adminKey: process.env.JALKAVACH_ADMIN_KEY, localSetup, ai });
app.listen(port, host, () => console.log("JalKavach listening on", host, port, ai ? "with Gemini" : "without a Gemini key, using rules"));
if (demo) console.log("Hyderabad demo · disposable data · http://127.0.0.1:" + port + "/admin");
if (lan) app.listen(port, lan.address, () => console.log("Demo phones on this LAN", showcase.phoneOrigin))
  .on("error", () => {
    showcase.phoneOrigin = null;
    console.warn("Phone listener unavailable. The laptop demo is still available.");
  });
