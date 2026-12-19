import { createLiveGateway } from "./ai/gateway.ts";
import { Channels } from "./channels.ts";
import { speaker } from "./speech.ts";
import { openLink } from "./tunnel.ts";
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
// Incoming messages have their own call budget, so a busy desk never delays reading one.
const voice = process.env.GEMINI_API_KEY ? { key: process.env.GEMINI_API_KEY.trim() } : null;
const reader = ai && createLiveGateway(Number(process.env.MESSAGE_CALLS_PER_MIN) || 20);
// Only expose the disposable rehearsal on a private physical LAN. The laptop
// retains the loopback desk even if a network adapter goes offline.
const lan = demo && Object.entries(networkInterfaces())
  .filter(([name]) => /^(wi-?fi|wlan|en\d|wlp|eth\d|ethernet)/i.test(name))
  .sort(([a], [b]) => Number(/^wi/i.test(b)) - Number(/^wi/i.test(a)))
  .flatMap(([, entries]) => entries ?? [])
  .find((entry) => entry.family === "IPv4" && !entry.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(entry.address));
const showcase: { phoneOrigin: string | null } = { phoneOrigin: lan ? "http://" + lan.address + ":" + port : null };
const app = operations(demo ? { file, showcase, ai, reader, voice } : { file, adminKey: process.env.JALKAVACH_ADMIN_KEY, localSetup, ai, reader, voice });
const channels = (app.locals.channels = new Channels(process.env, app.locals.intake, fetch, voice && speaker(voice.key), { demo, places: app.locals.places }));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void channels.stop().finally(() => process.exit(0)));
app.listen(port, host, () => {
  console.log("JalKavach listening on", host, port, ai ? "with Gemini" : "without a Gemini key, using rules");
  channels.start();
  // Phones only allow the microphone and GPS over https. This link shows the resident and crew pages:
  // the control room still opens on this computer only, and every record here is disposable.
  if (demo && process.argv.includes("--share")) openLink(port, {
    ready(url) { showcase.phoneOrigin = url; console.log("Phones can open", url); },
    down(why) {
      if (showcase.phoneOrigin?.startsWith("https:")) showcase.phoneOrigin = lan ? "http://" + lan.address + ":" + port : null;
      console.warn("No public link. " + why);
    },
  });
});
if (demo) console.log("Hyderabad demo · disposable data · http://127.0.0.1:" + port + "/admin");
if (lan) app.listen(port, lan.address, () => console.log("Demo phones on this LAN", showcase.phoneOrigin))
  .on("error", () => {
    if (!showcase.phoneOrigin?.startsWith("https:")) showcase.phoneOrigin = null;
    console.warn("Phone listener unavailable. The laptop demo is still available.");
  });
