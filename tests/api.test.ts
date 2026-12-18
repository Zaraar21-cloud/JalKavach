import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "../src/config.ts";
import { api, listen, engine } from "./helpers/app.ts";
import { createApp } from "../src/server.ts";
import { SessionStore } from "../src/sessions.ts";
test("the API needs a session, validates input and isolates visitors", async () => {
  const url = await listen(createApp(new SessionStore(() => engine())));
  assert.equal((await fetch(url + "/api/state")).status, 400);
  assert.equal((await fetch(url + "/api/state", { headers: { "x-session-id": "bad id!" } })).status, 400);
  const a = api(url, "visitor-aaaa"),
    b = api(url, "visitor-bbbb");
  assert.equal((await a.post("/api/reports", { text: "" })).status, 400);
  assert.equal((await a.post("/api/reports", { text: "x".repeat(501) })).status, 400);
  assert.equal((await a.post("/api/reports", { text: "ok", channel: "fax" })).status, 400);
  assert.equal((await a.post("/api/reports", { text: "@P1 rescue 3 waist" })).status, 200);
  const [sa, sb] = [await (await a.get("/api/state")).json(), await (await b.get("/api/state")).json()];
  assert.deepEqual(
    [sa.typed_left, sb.typed_left],
    [CONFIG.MAX_TYPED_PER_SESSION - 1, CONFIG.MAX_TYPED_PER_SESSION],
  );
  assert.ok(!JSON.stringify(sa).includes("data_base64"));
  assert.deepEqual(await (await fetch(url + "/healthz")).json(), { ok: true });
});
test("sessions expire and the least recently used is dropped past the cap", () => {
  let t = 0;
  const store = new SessionStore(() => engine(), { max: 2, ttlMs: 1000, now: () => t });
  const first = store.get("aaaaaaaa");
  store.get("bbbbbbbb");
  t = 10;
  store.get("aaaaaaaa");
  store.get("cccccccc");
  assert.equal(store.size, 2);
  assert.equal(store.get("aaaaaaaa"), first);
  t = 5000;
  store.get("dddddddd");
  assert.equal(store.size, 1);
});
test("the API maps officer actions to status codes and exports the audit log", async () => {
  const a = api(await listen(createApp(new SessionStore(() => engine()))), "visitor-aaaa");
  await a.post("/api/reports", { text: "@P1 rescue 8 chest first detail #a" });
  let s: any;
  const end = Date.now() + 5000;
  do {
    await new Promise((r) => setTimeout(r, 20));
    s = await (await a.get("/api/state")).json();
  } while (s.plan.proposals.length === 0 && Date.now() < end);
  const id = encodeURIComponent(s.plan.proposals[0].id);
  assert.equal((await a.post(`/api/proposals/${id}/approve`, {})).status, 200);
  assert.equal((await a.post(`/api/proposals/${id}/approve`, {})).status, 409);
  assert.equal(
    (await a.post("/api/assign", { resource_id: "zz", incident_id: "INC-1", note: "" })).status,
    404,
  );
  const log = await (await a.get("/api/audit/export")).json();
  assert.equal(log[0].action, "approved");
  assert.match(log[0].wall_time, /^\d{4}-\d\d-\d\dT/);
});
test("invalid or oversized input never costs a report, and the HTTP quota is per visitor", async () => {
  const url = await listen(createApp(new SessionStore(() => engine())));
  const client = api(url, "test-visitor");
  const headers = { "Content-Type": "application/json", "x-session-id": "test-visitor" };
  const malformed = await fetch(url + "/api/reports", { headers, method: "POST", body: "{" });
  assert.equal(malformed.status, 400);
  assert.equal((await client.post("/api/reports", { text: "a".repeat(501) })).status, 400);
  assert.equal((await client.post("/api/reports", { text: "hello", reply_to: "Q-9" })).status, 400);
  for (let i = 0; i < CONFIG.MAX_TYPED_PER_SESSION; i++) {
    assert.equal((await client.post("/api/reports", { text: "info " + i })).status, 200);
  }
  assert.equal((await client.post("/api/reports", { text: "extra" })).status, 429);
  assert.equal((await api(url, "other-visitor").post("/api/reports", { text: "info" })).status, 200);
});
test("officer-only placement, rejection and manual assignment routes recheck availability", async () => {
  const store = new SessionStore(() => engine(undefined, { boats: 1 }));
  const id = "test-actions";
  const a = api(await listen(createApp(store)), id);
  const e = store.get(id);
  const report = await (await a.post("/api/reports", { text: "rescue 8 chest" })).json();
  await e.step();
  const place = "/api/unplaced/" + report.id + "/place";
  assert.equal((await a.post(place, { place_id: "unknown" })).status, 404);
  assert.equal((await a.post(place, { place_id: "P1" })).status, 200);
  assert.equal((await a.post(place, { place_id: "P2" })).status, 409);
  await e.step();
  const p = e.state().plan.proposals[0];
  const reject = "/api/proposals/" + encodeURIComponent(p.id) + "/reject";
  assert.equal((await a.post(reject, { note: "hazard" })).status, 200);
  assert.equal(e.state().plan.proposals.length, 0);
  const manual = { resource_id: p.resource_id, incident_id: p.incident_id, note: "new route" };
  assert.equal((await a.post("/api/assign", manual)).status, 200);
  assert.equal((await a.post("/api/assign", manual)).status, 409);
  assert.deepEqual(
    e.exportAudit().map((a) => a.action),
    ["assigned", "rejected", "placed"],
  );
});
