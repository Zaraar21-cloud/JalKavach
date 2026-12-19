import { start } from "./views.js";
import { vessel } from "./vessel.js";

const role = document.body.dataset.role;
const showcase = document.body.dataset.showcase === "true";
const prefix = showcase ? "jal.showcase." : "jal.";
const sessionKey = prefix + "resident";
const key = prefix + role + ".access";
document.getElementById("launch-boat").append(vessel(61, 196));
if (role === "admin" || role === "operator")
  document.getElementById("launch-label").textContent = role === "admin" ? "Opening the control room…" : "Connecting to the crew desk…";
const random = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("");
let session = localStorage.getItem(sessionKey);
if (!/^[a-f0-9]{48}$/.test(session)) localStorage.setItem(sessionKey, (session = random()));
const api = {
  role,
  showcase,
  get token() {
    return sessionStorage.getItem(key);
  },
  set token(v) {
    if (v) sessionStorage.setItem(key, v);
    else sessionStorage.removeItem(key);
  },
  async request(path, body) {
    const headers = { "x-session-id": session };
    if (this.token && role !== "resident") headers.authorization = "Bearer " + this.token;
    if (body) headers["Content-Type"] = "application/json";
    let response;
    try {
      response = await fetch("/api/" + path, {
        method: body ? "POST" : "GET",
        headers,
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
        signal: AbortSignal.timeout(13000),
      });
    } catch {
      throw Error("Connection lost. Check the latest status before retrying.");
    }
    const result = await response.json();
    if (path === "mine") this.deskActive = response.headers.get("X-Desk-Active") === "yes";
    if (!response.ok)
      throw Object.assign(Error(result.error || "Please try again."), { status: response.status });
    return result;
  },
};
const ready = performance.now();
try {
  await start(api);
} catch (error) {
  console.error(error);
  const msg = document.createElement("p");
  msg.textContent = "The desk could not open. Reload to retry. In India, call 112 for emergency help.";
  document.querySelector("#content").append(msg);
}
const splash = document.querySelector("#splash");
setTimeout(
  () => {
    splash.classList.add("done");
    setTimeout(() => splash.remove(), 450);
  },
  matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : Math.max(0, (role === "resident" && !showcase ? 1050 : 2130) - (performance.now() - ready)),
);
