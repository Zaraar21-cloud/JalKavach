import { render } from "./views.js";

const key = "neerusignal.session";
const session = localStorage.getItem(key) || crypto.randomUUID();
localStorage.setItem(key, session);
const headers = { "x-session-id": session };
let sequence = 0;
function message(text) {
  const el = document.getElementById("ai-status");
  if (el) el.textContent = text;
}
async function refresh() {
  const ticket = ++sequence;
  try {
    const response = await fetch("/api/state", { headers, cache: "no-store" });
    if (!response.ok) throw new Error("Unable to load simulation");
    const state = await response.json();
    if (ticket === sequence) render(state, actions);
  } catch (error) {
    if (ticket === sequence) message("Unable to refresh. Retrying…");
    console.error(error);
  }
}
const actions = {
  async post(path, body = {}) {
    if (!path.startsWith("/api/")) throw new Error("Expected /api/ path");
    ++sequence;
    const response = await fetch(path, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (response.ok || response.status === 409) await refresh();
    if (!response.ok) {
      message(result.error);
      throw Object.assign(new Error(result.error), { status: response.status });
    }
    return result;
  },
  async exportAudit() {
    const response = await fetch("/api/audit/export", { headers });
    if (!response.ok) throw new Error("Audit export failed");
    const url = URL.createObjectURL(await response.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = "neerusignal-audit.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
  refresh,
};
async function poll() {
  await refresh();
  setTimeout(poll, 1500);
}
void poll();
