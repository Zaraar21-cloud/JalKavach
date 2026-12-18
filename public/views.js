import { clock, depthFigure, h, icon, mount } from "./dom.js";

const $ = (id) => document.getElementById(id);
const LEVELS = ["none", "ankle", "knee", "waist", "chest", "roof"];
const DEPTH = ["Dry", "Ankle", "Knee", "Waist", "Chest", "Roof"];
const NEED = { rescue: "Rescue", medical: "Medical", evacuation: "Evacuate", supplies: "Supplies", info: "Info", all_clear: "All clear" };
const CHANNEL = { call: "Call", sms: "SMS", whatsapp: "WhatsApp", app: "App", social: "Social", field: "Field" };
const SOURCE = { live: "Gemini live", cache: "Gemini saved", rule: "Rule", fallback: "Not read" };
const RELATION = { copy: "Copy", independent: "Backs it up", update: "Update", contradiction: "Disagrees" };
const RELATION_ICON = { copy: "copy", update: "update", contradiction: "contradiction", independent: "check" };
const LANG = { Telugu: "te", Hindi: "hi", English: "en", Urdu: "ur" };
const FACTOR = { direct: ["eye", "First-hand"], location: ["pin", "Place"], time: ["clock", "Time"], detail: ["list", "Detail"], support: ["people", "Backed up"] };
const TABS = [["plan", "Plan"], ["reports", "Reports"], ["add", "Add"], ["crew", "Crew"], ["log", "Log"]];
const SKIP = ["Too far", "Need proof", "Other help sent"];
const WIDE = 900;

const ui = { tab: null, incident: null, card: null, skip: false, why: false, filter: "all", pop: null, drafts: {}, busy: new Set(), open: new Set(), closed: 0, layers: { need: true, water: true, roads: true, crew: true } };
let S, A, map, mapReady = false, toastTimer, lastFocus, dockHeight = 0;

// Lookups
const inc = (id) => S.incidents.find((i) => i.id === id);
const place = (id) => S.places.find((p) => p.id === id);
const unit = (id) => S.resources.find((r) => r.id === id);
const report = (id) => S.feed.find((f) => f.raw.id === id);
const spot = (i) => place(i?.place_id)?.name ?? "Unknown place";
const at = (i) => { const p = place(i.place_id); return [p.lng, p.lat]; };
const level = (w) => (w ? LEVELS.indexOf(w) : null);
const depth = (w) => DEPTH[level(w)] ?? "Depth unknown";
const isOver = (i) => ["closed", "confirmed"].includes(i.resolution);
const people = (i) => { const p = i.people.supported; return !p ? "?" : p.min === p.max ? String(p.max) : p.min + "–" + p.max; };
const isFree = (r) => r.status === "available" && r.available_from <= S.now;
const canReach = (r, i) => r.kind === "boat" || (level(i.water_level) ?? 0) < 3;
const needsReview = () => S.feed.filter((f) => f.link?.decision === "review" && inc(f.link.review_incident_id));
const path = (...parts) => "/api/" + parts.map(encodeURIComponent).join("/");

export function notify(text, tone = "") {
  const box = $("toast");
  box.textContent = text;
  box.className = "toast is-on " + tone;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (box.className = "toast"), 2800);
}
const FAIL = { 400: "Check what you typed.", 409: "Things just changed. Look again.", 429: "No test reports left. Start over to get more." };
async function act(key, url, body, done) {
  if (ui.busy.has(key)) return false;
  ui.busy.add(key);
  draw();
  try {
    await A.post(url, body);
    if (done) notify(done, "is-good");
    navigator.vibrate?.(12);
    return true;
  } catch (error) {
    notify(FAIL[error.status] ?? "That did not go through. Try again.", "is-bad");
    return false;
  } finally {
    ui.busy.delete(key);
    draw();
  }
}

// Controls
const button = (kind, label, name, onclick, extra = {}) => {
  const busy = extra.busy && ui.busy.has(extra.busy);
  return h("button", { type: "button", class: "btn btn-" + kind + (busy ? " is-busy" : ""), onclick, disabled: busy || extra.disabled, "aria-busy": busy ? "true" : null, "data-k": extra.k }, name && icon(name, extra.size ?? 22), h("span", {}, label));
};
const round = (name, aria, onclick, extra = {}) => h("button", { type: "button", class: "round " + (extra.class ?? ""), "aria-label": aria, title: aria, onclick, "data-k": extra.k, "aria-expanded": extra.expanded }, icon(name, 20));
const fact = (art, text, aria) => h("span", { class: "fact", role: "img", "aria-label": aria }, art, h("span", {}, text));
const tag = (text, name, tone = "") => h("span", { class: "chip " + tone }, name && icon(name, 14), text);
const sourceTag = (x) => h("span", { class: "source source-" + x }, SOURCE[x] ?? x);
const field = (k, props) => h(props.rows ? "textarea" : "input", { ...props, "data-k": k, value: ui.drafts[k] ?? "", oninput: (e) => (ui.drafts[k] = e.target.value) });
const words = (text, language) => h("p", { class: "words", lang: LANG[language] }, text);
const quiet = (...kids) => h("p", { class: "quiet" }, kids);
const empty = (name, text) => h("p", { class: "empty" }, icon(name, 34), text);

function openPanel(tab) {
  if (tab && !ui.tab) lastFocus = document.activeElement;
  const was = ui.tab;
  ui.tab = tab;
  ui.pop = null;
  if (tab !== "incident") ui.incident = null;
  draw();
  if (!tab !== !was && innerWidth >= 1280) map?.home(false);
  if (tab && tab !== was) { $("panel-body").scrollTop = 0; $("panel-title").focus({ preventScroll: true }); }
  if (!tab && was && lastFocus?.isConnected) lastFocus.focus({ preventScroll: true });
}
function select(id, fly = true) {
  if (!id) return ui.tab === "incident" ? openPanel(null) : draw();
  ui.incident = id;
  openPanel("incident");
  if (fly && inc(id)) map?.go(at(inc(id)));
}
function review(id) {
  ui.card = id;
  ui.skip = ui.why = false;
  if (innerWidth < WIDE) openPanel(null); else draw();
}

// Top bar
function drawTop() {
  const over = S.now >= 44, playing = S.running && !S.paused && !over, ai = S.ai;
  $("clock").textContent = clock(S.now);
  $("night").style.transform = `scaleX(${Math.min(1, S.now / 44)})`;
  mount($("play"), playing + " " + over, () => icon(over ? "reset" : playing ? "pause" : "play", 22));
  $("play").setAttribute("aria-label", over ? "Run the night again" : playing ? "Pause" : "Play");
  $("play").disabled = ui.busy.has("play") || ui.busy.has("start");
  $("reset").hidden = over || (S.now === 0 && !S.feed.length);
  mount($("ai"), JSON.stringify([ai.degraded, ai.plan_as_of, ai.live_calls > 0]), () => [icon(ai.degraded ? "chipoff" : "chip", 16), h("span", {}, ai.degraded ? "Gemini down, plan from " + clock(ai.plan_as_of) : ai.live_calls ? "Gemini live" : "Gemini saved")]);
  $("ai").classList.toggle("is-bad", ai.degraded);
}

// Zones: how deep, at a glance
const zoneNodes = new Map();
function drawZones() {
  for (const g of S.gauges) {
    let z = zoneNodes.get(g.zone);
    if (!z) {
      const figure = depthFigure(null, 46), word = h("small");
      const node = h("button", { type: "button", class: "zone", onclick: () => map?.zone(g.zone) }, figure, h("span", {}, h("b", {}, g.zone), word));
      z = { figure, word, node };
      zoneNodes.set(g.zone, z);
      $("zones").append(h("li", {}, node));
    }
    const n = level(g.level), word = n == null ? "Gauge lost" : DEPTH[n];
    z.figure.setDepth(n);
    z.word.textContent = word;
    z.node.classList.toggle("is-deep", n >= 3);
    z.node.setAttribute("aria-label", `${g.zone}, ${n == null ? "gauge lost" : "water at " + word.toLowerCase()}. Show on map`);
  }
}

// The dock holds one decision at a time
const base = (id) => id?.replace(/@\d+$/, "");
function cards() {
  const replies = S.questions.filter((q) => q.state === "approved" && inc(q.incident_id)).map((q) => ({ id: "reply:" + q.id, kind: "reply", q, i: inc(q.incident_id) }));
  const rest = S.plan.proposals.filter((p) => inc(p.incident_id)).map((p) => ({ id: p.id, kind: p.kind, p, i: inc(p.incident_id), q: S.questions.find((q) => q.id === p.question_id), r: unit(p.resource_id) }));
  const order = (c) => (c.kind === "close" ? 0 : c.kind === "verify" && c.q?.about === "resolution" && c.q.changes_plan ? 1 : c.kind === "respond" ? 2 : 3);
  return [...replies, ...rest.sort((a, b) => order(a) - order(b))];
}
function current() {
  const list = cards();
  let n = list.findIndex((c) => base(c.id) === base(ui.card));
  if (n < 0) { n = 0; ui.skip = ui.why = false; }
  ui.card = list[n]?.id ?? null;
  return { list, n, card: list[n] };
}
function step(by) {
  const { list, n } = current();
  if (list.length > 1) review(list[(n + by + list.length) % list.length].id);
}
const facts = (i, eta) => h("div", { class: "facts" },
  fact(icon("people", 22), people(i), people(i) + " people"),
  fact(depthFigure(level(i.water_level), 30), depth(i.water_level), "Water: " + depth(i.water_level)),
  eta != null && fact(icon("clock", 21), eta + " min", "Arrives in " + eta + " minutes"),
  i.vulnerable && h("span", { class: "fact fact-care", role: "img", "aria-label": "Children, elderly or unwell people", title: "Children, elderly or unwell people" }, icon("care", 23), h("span", {}, "At risk")));

/** Shows only what would differ between the two answers. */
function fork(q) {
  const split = (t) => t.split("; ").filter((x) => x.includes(" to "));
  const yes = split(q.if_confirmed), no = split(q.if_resolved);
  const move = (x) => { const [who, to] = x.split(/ to (.+)/); return h("span", { class: "move" }, icon(/boat/i.test(who) ? "boat" : "team", 18), h("b", {}, who), to); };
  const side = (title, name, list, other) => {
    const only = list.filter((x) => !other.includes(x)).slice(0, 2);
    return h("div", { class: "fork-side" }, h("strong", {}, icon(name, 17), title), only.length ? only.map(move) : h("span", { class: "move" }, "No one is sent"));
  };
  const label = { resolution: ["Still stuck", "All safe"], headcount: ["Confirmed", "All safe"], existence: ["It is real", "False alarm"] }[q.about];
  return h("div", { class: "fork" }, side(label[0], "rescue", yes, no), side(label[1], "all_clear", no, yes));
}
function skipForm(c) {
  const k = "skip:" + base(c.id);
  const send = async () => {
    if (!(await act(c.id, path("proposals", c.id, "reject"), { note: (ui.drafts[k] ?? "").trim() }, "Skipped"))) return;
    delete ui.drafts[k];
    ui.skip = false;
    draw();
  };
  return h("form", { class: "skip", onsubmit: (e) => { e.preventDefault(); void send(); } },
    h("div", { class: "row wrap" }, SKIP.map((t) => h("button", { type: "button", class: "pick", "aria-pressed": String(ui.drafts[k] === t), "data-k": "why" + t, onclick: () => { ui.drafts[k] = t; draw(); } }, t))),
    h("div", { class: "row" }, field(k, { class: "input", placeholder: "Reason", "aria-label": "Reason for skipping", maxlength: 200 }), button("ink", "Skip", null, send, { busy: c.id, k: "skip-go" }), round("close", "Cancel", () => { ui.skip = false; draw(); }, { class: "round-quiet", k: "skip-no" })));
}
function replyForm(c) {
  const samples = S.sample_replies.find((r) => r.place_id === c.i.place_id)?.replies ?? [], k = "reply:" + c.q.id, busy = ui.busy.has(k);
  const send = (text) => text.trim() && act(k, path("questions", c.q.id, "reply"), { text: text.trim() }, "Reply saved").then((ok) => ok && delete ui.drafts[k]);
  return h("div", { class: "reply" },
    samples.map((t, j) => h("button", { type: "button", class: "answer", onclick: () => send(t), disabled: busy, "data-k": "answer" + j }, icon(j ? "all_clear" : "rescue", 24), h("span", {}, h("b", {}, j ? "All safe" : "Still stuck"), h("small", { lang: "te-Latn" }, t)))),
    h("form", { class: "row", onsubmit: (e) => { e.preventDefault(); void send(ui.drafts[k] ?? ""); } }, field(k, { class: "input", placeholder: samples.length ? "Or type what they said" : "What did they say?", "aria-label": "Their reply", maxlength: 500 }), h("button", { class: "btn btn-ink btn-square", "aria-label": "Save reply", disabled: busy }, icon("send", 20))));
}
function dockCard({ list, n, card: c }) {
  const pager = list.length > 1 && h("div", { class: "pager" }, round("prev", "Previous decision", () => step(-1), { class: "round-quiet round-small", k: "prev" }), h("span", { "aria-label": `Decision ${n + 1} of ${list.length}` }, n + 1 + "/" + list.length), round("next", "Next decision", () => step(1), { class: "round-quiet round-small", k: "next" }));
  const title = (name) => h("button", { type: "button", class: "dock-title", onclick: () => select(c.i.id), "data-k": "title" }, icon(name, 26), h("span", {}, spot(c.i)));
  const no = round("close", "Skip this", () => { ui.skip = true; draw(); }, { class: "round-quiet", k: "no" });
  const approve = (label, name, done, size) => button("go", label, name, () => act(c.id, path("proposals", c.id, "approve"), {}, done), { busy: c.id, k: "go", size });
  const main = (...kids) => h("div", { class: "card-main" }, kids);
  if (c.kind === "reply") return h("div", { class: "card card-ask" }, main(title("call"), words(c.q.text_local, c.q.language)), pager,
    S.feed.some((f) => f.raw.reply_to === c.q.id) ? quiet("Reading the reply") : replyForm(c));
  if (c.kind === "verify") return h("div", { class: "card card-ask" }, main(title("ask"), words(c.q?.text_local ?? c.p.reason, c.q?.language), c.q && c.q.text_local !== c.q.text_en && quiet(c.q.text_en)), pager,
    c.q?.changes_plan && !ui.skip && fork(c.q), ui.skip ? skipForm(c) : h("div", { class: "card-act" }, no, approve("Ask them", "call", "Asking now")));
  if (c.kind === "close") return h("div", { class: "card" }, main(title("all_clear"), quiet("Everyone is safe. Close this and free the crew.")), pager,
    ui.skip ? skipForm(c) : h("div", { class: "card-act" }, no, approve("Close case", "check", "Case closed")));
  return h("div", { class: "card" }, main(title(c.i.need_type), facts(c.i, c.p.eta_min)), pager,
    c.i.evidence_tier === "weak" && h("p", { class: "doubt" }, icon("warning", 17), "Not verified yet"),
    ui.why && h("p", { class: "reason" }, c.p.reason, " ", sourceTag(c.p.reason_source)),
    ui.skip ? skipForm(c) : h("div", { class: "card-act" }, round("why", "Why this one?", () => { ui.why = !ui.why; draw(); }, { class: "round-quiet", k: "why", expanded: String(ui.why) }), no, approve("Send " + c.r.name, c.r.kind, c.r.name + " is on the way", 27)));
}
function idleCard(idle) {
  const card = (title, text, ...acts) => h("div", { class: "card card-idle" }, h("div", { class: "card-main" }, h("p", { class: "dock-title as-text" }, title), quiet(text)), h("div", { class: "card-act" }, acts));
  if (idle === "start") return card("Midnight on the Musi", "Reports come in. You decide who gets help first.", button("go", "Start", "play", () => act("start", "/api/scenario/start", {}), { busy: "start", k: "go" }));
  if (idle === "end") return card("Night over", S.audit.length + (S.audit.length === 1 ? " decision logged" : " decisions logged"), button("plain", "Log", "log", () => openPanel("log")), button("go", "Run it again", "reset", restart, { busy: "start", k: "go" }));
  if (idle === "paused") return card("Paused", "Press play to go on.");
  return card("Listening", "Nothing needs you right now.", h("span", { class: "listening", "aria-hidden": "true" }, h("i"), h("i"), h("i")));
}
function drawDock() {
  const now = current(), c = now.card, dock = $("dock");
  const idle = !c && (S.now === 0 && !S.running && !S.feed.length ? "start" : S.now >= 44 ? "end" : S.paused ? "paused" : "listen");
  const key = JSON.stringify(c ? [c.id, now.n, now.list.length, c.i, c.q, c.p, ui.skip, ui.why, [...ui.busy], ui.skip && SKIP.includes(ui.drafts["skip:" + base(c.id)]) && ui.drafts["skip:" + base(c.id)], c.q && S.feed.some((f) => f.raw.reply_to === c.q.id)] : [idle, S.audit.length, [...ui.busy]]);
  const id = base(c?.id) ?? idle, fresh = dock.dataset.card !== id;
  mount(dock, key, () => (c ? dockCard(now) : idleCard(idle)));
  if (fresh) { dock.dataset.card = id; dock.classList.remove("is-new"); void dock.offsetWidth; dock.classList.add("is-new"); }
  if (dock.offsetHeight !== dockHeight) { dockHeight = dock.offsetHeight; document.documentElement.style.setProperty("--dock", dockHeight + "px"); if (!ui.tab) map?.home(false); }
  return c;
}
function forget() {
  Object.assign(ui, { tab: null, incident: null, card: null, skip: false, why: false, drafts: {} });
  ui.open.clear();
  map?.home();
}
async function restart() {
  if (!(await act("start", "/api/scenario/reset", {}))) return;
  forget();
  await act("start", "/api/scenario/start", {});
}

// Panels
function reportRow(f, full) {
  const p = f.parsed, id = f.raw.id, open = ui.open.has(id), i = f.link?.incident_id && inc(f.link.incident_id), score = f.evidence?.score, relation = full && f.link?.relation;
  return h("article", { class: "report" + (p?.status === "failed" ? " is-failed" : "") },
    h("div", { class: "report-top" }, h("span", { class: "channel" }, icon(f.raw.channel, 17)), h("span", { class: "quiet" }, CHANNEL[f.raw.channel] + " " + clock(f.raw.received_at)),
      f.late && tag("Late", "clock"), RELATION[relation] && tag(RELATION[relation], RELATION_ICON[relation], relation === "contradiction" ? "chip-warn" : ""), h("span", { class: "grow" }),
      score != null && h("button", { type: "button", class: "score", "aria-expanded": String(open), "aria-label": `Proof ${score} of 100. Show why`, "data-k": "score" + id, onclick: () => { open ? ui.open.delete(id) : ui.open.add(id); draw(); } }, h("i", { style: { "--v": score / 100 } }), score)),
    words(f.raw.text, p?.language),
    p?.status === "parsed" && p.language !== "English" && quiet(p.english_summary),
    open && f.evidence && h("div", { class: "factors" }, f.evidence.factors.map((x) => h("div", { class: "factor" + (x.points ? "" : " is-off") }, icon(FACTOR[x.key]?.[0] ?? "check", 17), h("span", {}, FACTOR[x.key]?.[1] ?? x.label), h("i", { style: { "--v": x.points / x.max } }), h("b", {}, x.points)))),
    h("div", { class: "report-foot" }, p ? sourceTag(p.ai_source) : h("span", { class: "quiet" }, "Reading"), p?.status === "failed" && h("span", { class: "quiet" }, "Kept as received"),
      !full && i && h("button", { type: "button", class: "link", "data-k": "go" + id, onclick: () => select(i.id) }, icon("pin", 15), spot(i))));
}
function placeForm(f) {
  const k = "place:" + f.raw.id, guess = f.parsed.suggested_place_id;
  ui.drafts[k] ??= guess ?? "";
  const option = (p) => h("option", { value: p.id }, p.name + (p.id === guess ? " (likely)" : ""));
  const pick = h("select", { class: "input", "aria-label": "Where is this?", "data-k": k, onchange: (e) => { ui.drafts[k] = e.target.value; draw(); } }, h("option", { value: "" }, "Where is this?"),
    [...new Set(S.places.map((p) => p.zone))].map((z) => h("optgroup", { label: z }, S.places.filter((p) => p.zone === z).map(option))));
  pick.value = ui.drafts[k];
  return h("div", { class: "fix" }, f.parsed.ask_back && quiet(icon("ask", 16), " " + f.parsed.ask_back),
    h("div", { class: "row" }, pick, button("ink", "Pin it", "pin", () => act(k, path("unplaced", f.raw.id, "place"), { place_id: ui.drafts[k] }, "Pinned"), { disabled: !ui.drafts[k], busy: k, size: 18, k: "pin" + f.raw.id })));
}
function reviewForm(f) {
  const k = "link:" + f.raw.id;
  return h("div", { class: "fix" }, h("p", {}, "Same case as ", h("b", {}, spot(inc(f.link.review_incident_id))), "?"), button("ink", "Join them", "merge", () => act(k, path("reports", f.raw.id, "link"), { incident_id: f.link.review_incident_id }, "Joined"), { busy: k, size: 18, k }));
}
function assignForm(k, options, body, name) {
  if (!options.some(([id]) => id === ui.drafts[k])) ui.drafts[k] = options[0][0];
  const pick = h("select", { class: "input", "aria-label": "Choose", "data-k": k, onchange: (e) => (ui.drafts[k] = e.target.value) }, options.map(([id, label]) => h("option", { value: id }, label)));
  pick.value = ui.drafts[k];
  const send = async () => {
    const who = name ?? unit(ui.drafts[k])?.name;
    if (!(await act(k, "/api/assign", { ...body(ui.drafts[k]), note: (ui.drafts[k + ":note"] ?? "").trim() }, who + " is on the way"))) return;
    delete ui.drafts[k + ":note"];
    ui.drafts.crew = null;
    draw();
  };
  return h("div", { class: "fix full" }, pick, h("div", { class: "row" }, field(k + ":note", { class: "input", placeholder: "Note", "aria-label": "Note", maxlength: 200 }), button("ink", "Send", "send", send, { busy: k, size: 18, k: "go" + k })));
}

const target = (id) => { const m = id.match(/^(respond|verify|close):([^:@]+)(?::([^@]+))?/); return m && { kind: m[1], i: inc(m[2]), r: unit(m[3]) }; };
function describe(a) {
  const t = target(a.target), where = t?.i ? spot(t.i) : "the case";
  if (a.action === "approved") return t?.kind === "verify" ? ["ask", "Asked " + where] : [t?.r?.kind ?? "check", (t?.r?.name ?? "Help") + " to " + where];
  if (a.action === "rejected") return ["close", "Skipped " + (t?.r ? t.r.name + " to " : "") + where];
  if (a.action === "assigned") { const [r, i] = a.target.split(" to "); return [unit(r)?.kind ?? "check", (unit(r)?.name ?? r) + " to " + spot(inc(i)) + ", by hand"]; }
  if (a.action === "placed") return ["pin", "Pinned a report to " + (place(a.note)?.name ?? "the map")];
  if (a.action === "linked") return ["merge", "Joined two reports"];
  if (a.action === "replied") return ["call", "Saved a reply"];
  if (a.action === "closed") return ["all_clear", "Closed " + where];
  return [unit(a.target)?.kind ?? "check", (unit(a.target)?.name ?? a.target) + " is free again"];
}
function change(c) {
  const line = (x) => { const t = target(x.id); return !t?.i ? null : t.kind === "respond" ? (t.r?.name ?? "Help") + " to " + spot(t.i) : (t.kind === "verify" ? "Ask " : "Close ") + spot(t.i); };
  const before = c.before.map(line).filter(Boolean), after = c.after.map(line).filter(Boolean);
  const gone = before.filter((x) => !after.includes(x)), added = after.filter((x) => !before.includes(x));
  if (!gone.length && !added.length) return null;
  const cause = /^new report/.test(c.cause) ? "New report" : /^reply/.test(c.cause) ? "Reply came in" : /^officer/.test(c.cause) ? "Your decision" : "Time passed";
  return h("div", { class: "change" }, h("small", {}, clock(c.at) + " " + cause), gone.map((x) => h("p", { class: "gone" }, icon("close", 13), h("s", {}, x))), added.map((x) => h("p", { class: "added" }, icon("add", 13), x)));
}

const panels = {
  plan() {
    const list = cards(), c = S.plan.coverage, waiting = S.plan.waiting.filter((w) => inc(w.incident_id)), changes = S.changes.map(change).filter(Boolean);
    const text = (x) => ({ respond: x.r?.name, close: "Ready to close", reply: "Waiting for reply", verify: "Ask first" })[x.kind];
    return [
      c.zones_needing.length > 0 && h("div", { class: "cover", role: "img", "aria-label": `Help reaches ${c.zones_reached.length} of ${c.zones_needing.length} zones` }, c.zones_needing.map((z) => h("span", { class: c.zones_reached.includes(z) ? "is-reached" : "" }, icon(c.zones_reached.includes(z) ? "check" : "close", 13), z))),
      S.tradeoff && h("p", { class: "reason" }, S.tradeoff),
      h("h3", {}, "Next"),
      list.length ? h("ol", { class: "rows" }, list.map((x) => h("li", {}, h("button", { type: "button", class: "line" + (x.id === ui.card ? " is-on" : ""), "data-k": x.id, onclick: () => { review(x.id); map?.go(at(x.i)); } }, icon(x.kind === "respond" ? x.r.kind : x.kind === "close" ? "all_clear" : "ask", 22), h("span", { class: "grow" }, h("b", {}, spot(x.i)), h("small", {}, text(x))), x.p?.eta_min != null && h("span", { class: "quiet" }, x.p.eta_min + " min"))))) : quiet("Nothing to approve."),
      waiting.length > 0 && [h("h3", {}, "Waiting"), h("ul", { class: "rows" }, waiting.map((w) => h("li", {}, h("button", { type: "button", class: "line", "data-k": "wait" + w.incident_id, onclick: () => select(w.incident_id) }, icon("clock", 20), h("span", { class: "grow" }, h("b", {}, spot(inc(w.incident_id))), h("small", {}, w.reason))))))],
      changes.length > 0 && [h("h3", {}, "What changed"), changes],
    ];
  },
  reports() {
    const same = needsReview(), fix = [...new Set([...S.unplaced, ...same])], list = ui.filter === "fix" ? fix : S.feed;
    return [
      h("div", { class: "switch", role: "group", "aria-label": "Show" }, [["all", "All", S.feed.length], ["fix", "Needs you", fix.length]].map(([id, label, n]) => h("button", { type: "button", "aria-pressed": String(ui.filter === id), "data-k": "filter" + id, onclick: () => { ui.filter = id; draw(); } }, label, h("b", {}, n)))),
      list.length ? list.map((f) => h("div", { class: "report-wrap" }, reportRow(f), S.unplaced.includes(f) && placeForm(f), same.includes(f) && reviewForm(f))) : ui.filter === "fix" ? empty("check", "Every report has a place.") : empty("ear", "No reports yet."),
    ];
  },
  add() {
    const channel = (ui.drafts.channel ??= "whatsapp"), busy = ui.busy.has("new");
    const send = async (e) => {
      e.preventDefault();
      const text = (ui.drafts.new ?? "").trim();
      if (!text || !(await act("new", "/api/reports", { text, channel }, "Report sent"))) return;
      delete ui.drafts.new;
      ui.filter = "all";
      openPanel("reports");
    };
    return h("form", { class: "compose", onsubmit: send },
      h("div", { class: "channels", role: "radiogroup", "aria-label": "How it arrived" }, Object.keys(CHANNEL).map((c) => h("button", { type: "button", role: "radio", "aria-checked": String(c === channel), "data-k": "channel" + c, onclick: () => { ui.drafts.channel = c; draw(); } }, icon(c, 22), h("span", {}, CHANNEL[c])))),
      field("new", { class: "input", rows: 5, maxlength: 500, placeholder: "What did they say? Any language.", "aria-label": "Report text", required: true }),
      h("div", { class: "row" }, h("span", { class: "quiet grow" }, S.typed_left + " left"), h("button", { class: "btn btn-go" + (busy ? " is-busy" : ""), disabled: busy || S.typed_left < 1, "data-k": "send" }, icon("send", 20), h("span", {}, "Send report"))));
  },
  crew() {
    return S.resources.map((r) => {
      const i = r.incident_id && inc(r.incident_id), later = !i && r.available_from > S.now, k = "crew:" + r.id, open = ui.drafts.crew === r.id && isFree(r);
      const cases = S.incidents.filter((x) => !isOver(x) && x.outstanding > 0 && !["info", "all_clear"].includes(x.need_type) && canReach(r, x));
      return h("div", { class: "unit-row" + (i ? " is-out" : "") }, h("span", { class: "unit-icon" }, icon(r.kind, r.kind === "boat" ? 30 : 25)), h("div", { class: "grow" }, h("b", {}, r.name), h("small", {}, i ? spot(i) : later ? "Free at " + clock(r.available_from) : "Free in " + r.zone)),
        fact(icon("people", 17), r.capacity, "Carries " + r.capacity),
        i ? round("pin", "Show " + r.name, () => select(i.id), { class: "round-quiet", k }) : !later && round(open ? "close" : "next", open ? "Cancel" : "Send " + r.name + " by hand", () => { ui.drafts.crew = open ? null : r.id; draw(); }, { class: "round-quiet", k, expanded: String(open) }),
        open && (cases.length ? assignForm(k + ":to", cases.map((x) => [x.id, spot(x) + ", " + people(x)]), (id) => ({ resource_id: r.id, incident_id: id }), r.name) : h("p", { class: "quiet full" }, "No open case it can reach.")));
    });
  },
  log() {
    const save = () => A.exportAudit().then(() => notify("Log saved", "is-good"), () => notify("Could not save the log. Try again.", "is-bad"));
    if (!S.audit.length) return empty("log", "Your decisions show up here.");
    return [button("plain", "Save log", "export", save, { size: 20, k: "save" }), h("ol", { class: "timeline" }, S.audit.map((a) => { const [name, text] = describe(a); return h("li", {}, icon(name, 18), h("div", {}, h("b", {}, text), h("small", {}, clock(a.at), a.note && !["placed", "linked"].includes(a.action) ? "  “" + a.note + "”" : ""))); }))];
  },
  incident() {
    const i = inc(ui.incident);
    if (!i) return empty("pin", "This case is gone.");
    const crew = S.resources.filter((r) => r.incident_id === i.id), free = S.resources.filter((r) => isFree(r) && canReach(r, i)), k = "assign:" + i.id, over = isOver(i);
    const mine = cards().filter((c) => c.i.id === i.id && (innerWidth < WIDE || c.id !== ui.card)), reports = i.report_ids.map(report).filter(Boolean).sort((a, b) => b.raw.received_at - a.raw.received_at);
    const dispute = { resolution: "Reports disagree: safe or still stuck?", headcount: "Reports disagree on how many: " + [people(i), ...i.people.disputed].join(" or "), water_level: "Reports disagree on depth" };
    return [
      h("div", { class: "case" }, depthFigure(level(i.water_level), 96), h("div", { class: "case-count" }, h("strong", {}, people(i)), h("small", {}, "people")),
        h("div", { class: "proof", role: "img", "aria-label": `Proof ${i.evidence_best} of 100, ${i.evidence_tier}` }, h("strong", {}, i.evidence_best), h("small", {}, i.evidence_tier + " proof"), h("i", { style: { "--v": i.evidence_best / 100 } }))),
      h("div", { class: "row wrap" }, over ? tag("Safe", "all_clear") : i.evidence_tier === "weak" ? tag("Not verified", "warning", "chip-warn") : tag(i.band[0].toUpperCase() + i.band.slice(1), "warning", "chip-" + i.band), tag(NEED[i.need_type], i.need_type), tag(depth(i.water_level), "water"), i.vulnerable && tag("At risk", "care"), crew.map((r) => tag(r.name + " sent", r.kind, "chip-ink"))),
      i.disputes.map((d) => h("p", { class: "doubt" }, icon("contradiction", 18), dispute[d.kind])),
      mine.length > 0 && h("div", { class: "row wrap" }, mine.map((c) => button("plain", { respond: "Review " + c.r?.name, close: "Review closing", reply: "Add reply", verify: "Review question" }[c.kind], c.r?.kind ?? "ask", () => review(c.id), { size: 20, k: "review" + c.id }))),
      h("h3", {}, i.groups.length === 1 ? "1 source" : i.groups.length + " separate sources"),
      h("div", { class: "sources" }, i.groups.map((g) => h("div", { class: "source-group" }, g.slice(0, 6).map((id) => h("span", {}, icon(report(id)?.raw.channel ?? "sms", 16))), g.length > 1 && h("b", {}, g.length + " copies count once")))),
      !over && i.outstanding > 0 && free.length > 0 && h("details", { class: "more", open: ui.open.has(k), ontoggle: (e) => (e.target.open ? ui.open.add(k) : ui.open.delete(k)) }, h("summary", { "data-k": "more" + k }, icon("next", 16), "Send by hand"), assignForm(k, free.map((r) => [r.id, r.name + ", carries " + r.capacity]), (id) => ({ resource_id: id, incident_id: i.id }))),
      h("h3", {}, "Reports"), reports.map((f) => h("div", { class: "report-wrap" }, reportRow(f, true), f.link?.decision === "review" && inc(f.link.review_incident_id) && reviewForm(f))),
    ];
  },
};
// What each panel depends on. Anything else changing leaves it alone.
const slice = {
  plan: () => [S.plan, S.questions.map((q) => [q.id, q.state]), S.tradeoff, S.changes, ui.card],
  reports: () => [S.feed, S.unplaced.map((f) => [f.raw.id, ui.drafts["place:" + f.raw.id]]), S.incidents.map((i) => [i.id, i.place_id]), ui.filter, [...ui.open]],
  add: () => [S.typed_left, ui.drafts.channel],
  crew: () => [S.resources, S.resources.map(isFree), ui.drafts.crew, S.incidents.map((i) => [i.id, i.outstanding, i.resolution, i.water_level])],
  log: () => [S.audit],
  incident: () => [inc(ui.incident), S.resources, S.resources.map(isFree), cards().map((c) => c.id), ui.card, S.feed.filter((f) => [f.link?.incident_id, f.link?.review_incident_id].includes(ui.incident)), [...ui.open].filter((x) => !x.startsWith("assign"))],
};
function drawPanel() {
  const open = !!ui.tab, box = $("panel");
  document.body.classList.toggle("has-panel", open);
  box.classList.toggle("is-open", open);
  box.inert = !open;
  if (!open) return;
  $("panel-title").textContent = ui.tab === "incident" ? spot(inc(ui.incident)) : ui.tab === "add" ? "New report" : Object.fromEntries(TABS)[ui.tab];
  box.dataset.tab = ui.tab;
  mount($("panel-body"), ui.tab + ui.incident + JSON.stringify([slice[ui.tab](), [...ui.busy]]), panels[ui.tab]);
}
function drawNav() {
  const count = { plan: cards().length, reports: new Set([...S.unplaced, ...needsReview()]).size };
  mount($("nav"), JSON.stringify([ui.tab, count]), () => TABS.map(([id, label]) => h("button", { type: "button", class: "nav-" + id, "aria-pressed": String(ui.tab === id), "data-k": "nav" + id, onclick: () => openPanel(ui.tab === id ? null : id) },
    h("span", { class: "nav-icon" }, icon(id === "crew" ? "boat" : id, id === "crew" ? 28 : 24), count[id] > 0 && h("b", { class: id === "reports" ? "is-hot" : "" }, count[id])), h("span", {}, label))));
}

// Small popovers: AI status and map layers
const pops = {
  ai: () => [h("h3", {}, S.ai.degraded ? "Gemini is down" : "Gemini"), S.ai.degraded && h("p", {}, "Reports are kept. The plan is from " + clock(S.ai.plan_as_of) + "."),
    h("dl", {}, [["Live answers", S.ai.live_calls], ["Saved answers", S.ai.cache_hits], ["Failed", S.ai.failures], ["Plan from", clock(S.ai.plan_as_of)], ["Model", S.ai.last_model ?? "Saved run"]].map(([a, b]) => [h("dt", {}, a), h("dd", {}, b)]))],
  layers: () => [[["need", "People in need", "heat"], ["water", "Flood water", "water"], ["roads", ui.closed ? "Closed roads" : "No roads closed", "barrier"], ["crew", "Boats and teams", "boat"]].map(([id, label, name]) => h("button", { type: "button", role: "switch", class: "layer layer-" + id, "aria-checked": String(ui.layers[id]), "data-k": "layer" + id, onclick: () => { ui.layers[id] = !ui.layers[id]; map?.toggle(id, ui.layers[id]); draw(); } }, h("span", { class: "swatch" }, icon(name, 18)), h("span", { class: "grow" }, label), h("i"))), quiet("Road closures are simulated from water levels.")],
};
function drawPop() {
  const box = $("pop");
  box.hidden = !ui.pop;
  box.className = "pop pop-" + ui.pop;
  for (const id of ["ai", "layers"]) $(id).setAttribute("aria-expanded", String(ui.pop === id));
  if (ui.pop) mount(box, ui.pop + JSON.stringify([S.ai, ui.layers, ui.closed]), pops[ui.pop]);
  else box._signature = null;
}

function draw() {
  if (!S) return;
  drawTop();
  drawZones();
  const card = drawDock(), sending = card?.kind === "respond";
  drawPanel();
  drawNav();
  drawPop();
  if (mapReady) map.draw(S, { incident: ui.incident, unit: sending ? card.r.id : null, target: sending ? card.i.id : null });
}

function padding() {
  const top = $("dock").getBoundingClientRect().top;
  return innerWidth >= WIDE ? { top: 96, bottom: Math.max(130, innerHeight - top + 26), left: 220, right: ui.tab ? 500 : 120 } : { top: innerHeight < 520 ? 70 : 186, bottom: innerHeight < 520 ? 80 : Math.max(230, innerHeight - top + 14), left: 34, right: innerHeight < 520 ? 400 : 22 };
}
function gestures() {
  // Swipe between decisions, and pull the sheet down to close it.
  let from = null;
  $("dock").addEventListener("pointerdown", (e) => { from = e.pointerType === "touch" && !e.target.closest("input") ? [e.clientX, e.clientY] : null; });
  $("dock").addEventListener("pointerup", (e) => {
    if (!from) return;
    const dx = e.clientX - from[0];
    if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(e.clientY - from[1])) step(dx < 0 ? 1 : -1);
    from = null;
  });
  const panel = $("panel");
  let began = null;
  for (const grab of panel.querySelectorAll(".panel-grip, .panel-head")) {
    grab.addEventListener("pointerdown", (e) => {
      if (innerWidth >= WIDE || e.target.closest("button")) return;
      began = e.clientY;
      grab.setPointerCapture(e.pointerId);
      panel.style.transition = "none";
    });
    grab.addEventListener("pointermove", (e) => { if (began != null) panel.style.transform = `translateY(${Math.max(0, e.clientY - began)}px)`; });
    for (const end of ["pointerup", "pointercancel"]) grab.addEventListener(end, (e) => {
      if (began == null) return;
      const far = e.clientY - began;
      began = null;
      panel.style.transition = panel.style.transform = "";
      if (far > 90) openPanel(null);
    });
  }
}
async function boot() {
  for (const [id, name] of [["reset", "reset"], ["layers", "layers"], ["center", "center"], ["panel-close", "close"]]) $(id).append(icon(name, 21));
  $("panel-close").addEventListener("click", () => openPanel(null));
  $("center").addEventListener("click", () => map?.home());
  for (const id of ["ai", "layers"]) $(id).addEventListener("click", (e) => { e.stopPropagation(); ui.pop = ui.pop === id ? null : id; draw(); });
  document.addEventListener("click", (e) => { if (ui.pop && !e.composedPath().includes($("pop"))) { ui.pop = null; draw(); } });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (ui.pop) ui.pop = null;
    else if (ui.skip) ui.skip = false;
    else if (ui.tab) return openPanel(null);
    draw();
  });
  $("play").addEventListener("click", () => S.now >= 44 ? restart() : act("play", "/api/scenario/" + (!S.running ? "start" : S.paused ? "resume" : "pause"), {}));
  $("reset").addEventListener("click", async () => { if (await act("play", "/api/scenario/reset", {}, "Back to midnight")) { forget(); draw(); } });
  gestures();
  try {
    const { createMap } = await import("./map.js");
    map = await createMap($("map"), { select: (id) => select(id, false), note: notify, padding, closed: (n) => (ui.closed = n) });
    mapReady = true;
    map.home(false);
    document.body.classList.add("map-ready");
  } catch (error) {
    console.error(error);
    document.body.classList.add("map-failed");
    $("map").append(h("p", { class: "map-note" }, "The map cannot run in this browser. Everything else works."));
  }
  draw();
}

/** Called by app.js with every fresh state. */
export function render(state, actions) {
  const first = !S;
  S = state;
  A = actions;
  if (ui.incident && !inc(ui.incident)) select(null);
  if (first) void boot();
  draw();
}
