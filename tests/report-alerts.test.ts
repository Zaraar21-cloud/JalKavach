import test from "node:test";
import assert from "node:assert/strict";
const { reportAlerts } = await import(new URL("../public/report-alerts.js", import.meta.url).href);

class ElementStub {
  children: (string | ElementStub)[] = [];
  className = "";
  events: Record<string, () => void> = {};
  append(...nodes: (string | ElementStub)[]) { this.children.push(...nodes); }
  replaceChildren() { this.children = []; }
  setAttribute() {}
  matches() { return false; }
  addEventListener(name: string, fn: () => void) { this.events[name] = fn; }
  get textContent(): string { return this.children.map(c => typeof c === "string" ? c : c.textContent).join(" "); }
  set textContent(value: string) { this.children = [value]; }
  find(cls: string): ElementStub | undefined {
    if (this.className === cls) return this;
    for (const c of this.children) if (c instanceof ElementStub) {
      const match = c.find(cls);
      if (match) return match;
    }
  }
}

function setup(t: import("node:test").TestContext, operator = false) {
  const body = new ElementStub();
  const dom = { body, createElement: () => new ElementStub(), createElementNS: () => new ElementStub() };
  Object.assign(globalThis, { document: dom });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const opened: string[] = [];
  const alerts = reportAlerts((id: string) => opened.push(id), operator);
  t.after(() => { alerts.reset(); Reflect.deleteProperty(globalThis, "document"); });
  return { body, alerts, opened };
}

const first = { id: "r001", place: "Lane 4", point: {}, people: 2, priority: "standard", created: 1 };
const second = { ...first, id: "r002", place: "Depot", created: 2, via: "sms", depth: "knee", details: "Help at the gate" };

test("no historical alerts, no duplicates after polling, and the action opens the right report", t => {
  const { alerts, body, opened } = setup(t);
  assert.equal(alerts.update({ cases: [first] }), false);
  assert.equal(body.textContent, "");
  assert.equal(alerts.update({ cases: [second, first] }), true);
  assert.match(body.textContent, /SMS.*Depot.*2 people.*knee.*Help at the gate/);
  assert.equal(alerts.update({ cases: [first, { ...second, approved: true }] }), false);
  body.find("alert-open")!.events.click();
  assert.deepEqual(opened, ["r002"]);
  assert.equal(body.textContent, "");
});

test("one poll queues every source in priority order, supporting missing pins and unknown counts", t => {
  const { alerts, body } = setup(t);
  alerts.update({ cases: [] });
  const call = { ...first, id: "r003", via: "call", point: null, atLeast: true };
  alerts.update({ cases: [first, second, call], brief: { cases: { r003: { band: "critical" } } } });
  assert.match(body.textContent, /Critical.*2 more.*Location needed.*Headcount unknown/);
  body.find("alert-dismiss")!.events.click();
  assert.match(body.textContent, /Lane 4/);
  t.mock.timers.tick(9000);
  assert.match(body.textContent, /Depot/);
  t.mock.timers.tick(9000);
  assert.equal(body.textContent, "");
});

test("mouse hover pauses expiry and closure, city changes and logout clear pending reports", t => {
  const { alerts, body } = setup(t);
  alerts.update({ cases: [] });
  alerts.update({ cases: [first, second] });
  body.find("report-alert band-moderate")!.events.mouseenter();
  t.mock.timers.tick(10000);
  assert.match(body.textContent, /Lane 4/);
  alerts.update({ cases: [{ ...first, closed: true }, second] });
  assert.match(body.textContent, /Depot/);
  alerts.update({ city: { id: "new" }, cases: [first] });
  assert.equal(body.textContent, "");
  alerts.update({ city: { id: "new" }, cases: [first, second] });
  alerts.reset();
  assert.equal(body.textContent, "");
  assert.equal(alerts.update({ cases: [first, second] }), false);
});

test("operator notifications follow assigned stops, ignoring aboard and withdrawn pickups", t => {
  const { body, opened, alerts } = setup(t, true);
  const refresh = (...ids: string[]) => alerts.update({ cases: [first, second],
    units: [{ stops: ids.map(caseId => ({ caseId })) }] });
  refresh();
  assert.equal(refresh(first.id), true);
  assert.match(body.textContent, /New assignment.*Lane 4.*View pickup/);
  assert.equal(refresh(first.id), false);
  refresh();
  assert.equal(body.textContent, "");
  refresh(second.id);
  body.find("alert-open")!.events.click();
  assert.deepEqual(opened, [second.id]);
});

test("ground directions respect waypoints, boats get a pin and invalid targets get no link", async () => {
  const { pickupLink } = await import(new URL("../public/pickup-link.js", import.meta.url).href);
  const pin = {lat: 17.4, lng: 78.5};
  const next = {lat: 17.3, lng: 78.6};
  assert.equal(new URL(pickupLink("team", pin, [next]).href).searchParams.get("destination"), "17.3,78.6");
  assert.equal(new URL(pickupLink("team", pin).href).searchParams.get("destination"), "17.4,78.5");
  const boat = new URL(pickupLink("boat", pin).href);
  assert.equal(boat.pathname, "/maps/search/");
  assert.equal(boat.searchParams.get("query"), "17.4,78.5");
  assert.equal(pickupLink("team", null), null);
  assert.equal(pickupLink("team", pin, [{lat: 100, lng: 1}]), null);
});

test("a reminder replaces the same popup once, even when the original is still visible", t => {
  const { alerts, body, opened } = setup(t);
  alerts.update({ cases: [] });
  alerts.update({ cases: [first] });
  const cases = [{ ...first, raisedAt: 400 }];
  assert.equal(alerts.update({ cases }), true);
  assert.match(body.textContent, /Raised again/);
  assert.equal(alerts.update({ cases }), false);
  body.find("alert-open")!.events.click();
  assert.deepEqual(opened, [first.id]);
  assert.equal(body.textContent, "");
});
