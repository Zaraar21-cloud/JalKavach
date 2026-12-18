// Keep the browser transport independently testable while the console is developed.
export function createClient(render, session, request = fetch, message = () => {}) {
  const headers = { "x-session-id": session };
  let sequence = 0;
  async function refresh() {
    const ticket = ++sequence;
    try {
      const response = await request("/api/state", { headers, cache: "no-store" });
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
      const response = await request(path, {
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
      const response = await request("/api/audit/export", { headers });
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
  return actions;
}

if (typeof window !== "undefined") {
  const { render } = await import("./views.js");
  const key = "neerusignal.session";
  let session = localStorage.getItem(key);
  if (!session || !/^[A-Za-z0-9-]{8,64}$/.test(session)) {
    session = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join("");
    localStorage.setItem(key, session);
  }
  const actions = createClient(render, session, fetch, (text) => {
    const el = document.getElementById("ai-status");
    if (el) el.textContent = text;
  });
  async function poll() {
    await actions.refresh();
    setTimeout(poll, 1500);
  }
  void poll();
}
