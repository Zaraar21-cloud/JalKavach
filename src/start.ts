import { operations } from "./operations.ts";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

const file = process.env.JALKAVACH_DB || "var/jalkavach.sqlite";
if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
const port = Number(process.env.PORT || 3000);
const host =
  process.env.HOST || (process.env.RENDER || process.env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1");
const localSetup = host === "127.0.0.1" && process.env.NODE_ENV !== "production";
if (!localSetup && !process.env.JALKAVACH_ADMIN_KEY)
  throw Error("Configure JALKAVACH_ADMIN_KEY before serving other devices.");
const app = operations({ file, adminKey: process.env.JALKAVACH_ADMIN_KEY, localSetup });
app.listen(port, host, () => console.log("JalKavach listening on", host, port));
