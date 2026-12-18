import {test} from "node:test";
import assert from "node:assert/strict";
import { pair,link,P1,resource } from "./helpers/fixtures.ts";
import { timeOf,evidenceGroups,scoreReport,headcount,urgencyOf,bandOf,deriveIncident } from "../src/pipeline/evidence.ts";
import type { ParsedReport, RawReport, ReportPair, Relation, Link } from "../src/types.ts";

const need=(id:string,sender_id:string,sent_at:number,o:Partial<ParsedReport>={})=>
  pair({id,sender_id,sent_at},{firsthand:true,checkable_detail:true,water_level:"chest",...o});
const clear=(id:string,sender_id:string,sent_at:number,scope:ParsedReport["all_clear_scope"],o:Partial<RawReport>={})=>
  pair({id,sender_id,sent_at,...o},{need_type:"all_clear",all_clear_scope:scope});
const links=(...args:[string,Relation,string?][])=>new Map(args.map(([report_id,relation,target])=>
  [report_id,link({report_id,relation,related_report_id:target??null})]));
function derive(reports:ReportPair[],l:Map<string,Link>,o:Partial<Parameters<typeof deriveIncident>[3]>={}) {
  return deriveIncident({id:"INC-1",place_id:"P1",closed:false,report_ids:reports.map(r=>r.raw.id),
    last_at:Math.max(...reports.map(timeOf))},reports,l,{place:P1,dispatched:[],now:30,prev:null,...o});
}
const score=(p:ReportPair,all:ReportPair[],g:string[][])=>scoreReport(p,all,g).score;

test("copies and repeat senders share an evidence group", () => {
  const post = ["r3", "f1", "f2", "f3", "f4"].map((id, i) => pair({ id, sender_id: "s" + i }, { forwarded: true }));
  const l = links(["f1", "copy", "r3"], ["f2", "copy", "r3"], ["f3", "copy", "f1"], ["f4", "copy", "r3"]);
  assert.deepEqual(evidenceGroups(post, l), [["r3", "f1", "f2", "f3", "f4"]]);
  const again = [need("a", "s1", 1), need("b", "s1", 5), need("c", "s2", 6)];
  assert.deepEqual(evidenceGroups(again, links(["b", "update", "a"], ["c", "independent", "a"])), [["a", "b"], ["c"]]);
});
test("the rubric: 60 alone, 85 with independent support, 100 with a stated time, 0 for a forwarded rumour", () => {
  const a = need("a", "s1", 1), b = need("b", "s2", 2);
  assert.equal(score(a, [a], [["a"]]), 60);
  assert.deepEqual(scoreReport(a, [a], [["a"]]).factors.map((f) => [f.key, f.points]),
    [["direct", 25], ["location", 20], ["time", 0], ["detail", 15], ["support", 0]]);
  assert.equal(score(a, [a, b], [["a"], ["b"]]), 85);
  const timed = need("t", "s1", 9, { observed_at: 5 });
  assert.equal(score(timed, [timed, b], [["t"], ["b"]]), 100);
  const rumour = pair({ id: "r" }, { firsthand: true, forwarded: true, checkable_detail: true, location_confidence: "area" });
  assert.equal(score(rumour, [rumour], [["r"]]), 0);
});
test("support needs a second group making the same kind of claim; sender history earns no location points", () => {
  const a = need("a", "s1", 1), c = clear("c", "s2", 9, "unclear");
  assert.equal(score(a, [a, c], [["a"], ["c"]]), 60);
  const inferred = need("i", "s3", 1, { location_source: "linked_reply" });
  assert.equal(score(inferred, [inferred], [["i"]]), 40);
});
test("headcounts: a supported range and a disputed claim, never a sum", () => {
  const r = [12, 13, 14, 150].map((n, i) => need("h" + i, "s" + i, i, { people_count: n }));
  const g = r.map((p) => [p.raw.id]);
  const s = new Map(r.map((p) => [p.raw.id, 60] as [string, number]));
  assert.deepEqual(headcount(r, g, s), { supported: { min: 12, max: 14 }, disputed: [150] });
  assert.deepEqual(headcount(r.slice(0, 1), g.slice(0, 1), s), { supported: { min: 12, max: 12 }, disputed: [] });
  assert.deepEqual(headcount([r[0], r[3]], [g[0], g[3]], new Map([["h0", 85], ["h3", 0]])), { supported: { min: 12, max: 12 }, disputed: [150] });
  assert.deepEqual(headcount([need("x", "s", 1)], [["x"]], new Map()), { supported: null, disputed: [] });
  const reply = pair({ id: "rep", sender_id: "s0", sent_at: 40, reply_to: "Q-1" }, { people_count: 9 });
  assert.deepEqual(headcount([...r, reply], [...g, ["rep"]], s), { supported: { min: 9, max: 9 }, disputed: [] });
});
test("urgency and bands follow the tables", () => {
  const base = { need_type: "rescue" as const, water_level: "chest" as const, people_max: 12, vulnerable: true, waited_min: 0 };
  assert.equal(urgencyOf(base), 84);
  assert.equal(urgencyOf({ ...base, waited_min: 23 }), 88);
  assert.equal(urgencyOf({ ...base, people_max: 500, water_level: "roof", waited_min: 99 }), 100);
  assert.equal(urgencyOf({ need_type: "medical", water_level: null, people_max: null, vulnerable: false, waited_min: 0 }), 44);
  assert.deepEqual([bandOf(70), bandOf(69), bandOf(45), bandOf(44)], ["critical", "high", "high", "moderate"]);
});
test("deriveIncident combines its reports", () => {
  const wa = need("w", "s1", 18), call = need("c", "s2", 20, { people_count: 12 });
  const { incident: inc, evidence } = derive([wa, call], links(["c", "independent", "w"]), { now: 20 });
  assert.deepEqual([inc.revision, inc.zone, inc.first_at, inc.last_at, inc.water_level, inc.people.supported, inc.resolution],
    [1, "Z1", 18, 20, "chest", { min: 12, max: 12 }, "none"]);
  assert.deepEqual([inc.urgency, inc.band, inc.evidence_best, inc.evidence_tier, inc.outstanding], [69, "high", 85, "strong", 12]);
  assert.equal(evidence.get("w")!.score, 85);
  assert.equal(inc.summary, wa.parsed.english_summary);
});
test("an all-clear is a claim: stranger and household stay claimed, the original reporter or a reply confirms", () => {
  const a = need("a", "s1", 18, { people_count: 12 }), b = need("b", "s2", 20);
  const l = links(["b", "independent", "a"], ["x", "contradiction", "a"]);
  const stranger = derive([a, b, clear("x", "s9", 30, "whole_incident")], l).incident;
  assert.deepEqual([stranger.resolution, stranger.disputes[0].kind, stranger.outstanding], ["claimed", "resolution", 12]);
  const household = derive([a, b, clear("x", "s9", 30, "household")], l).incident;
  assert.equal(household.resolution, "claimed");
  assert.match(household.disputes[0].note, /household/i);
  assert.deepEqual(derive([a, b, clear("x", "s1", 30, "whole_incident")], l).incident.resolution, "confirmed");
  assert.equal(derive([a, b, clear("x", "s1", 30, "unclear")], l).incident.resolution, "claimed");
  const replied = derive([a, b, clear("x", "s9", 30, "whole_incident", { reply_to: "Q-1" })], l).incident;
  assert.deepEqual([replied.resolution, replied.outstanding, replied.disputes.length], ["confirmed", 0, 0]);
  const stillThere = pair({ id: "rep", sender_id: "s1", sent_at: 31, reply_to: "Q-1" }, { people_count: 12 });
  const settled = derive([a, b, clear("x", "s9", 30, "unclear"), stillThere], l).incident;
  assert.deepEqual([settled.resolution, settled.disputes.length, settled.people.supported], ["none", 0, { min: 12, max: 12 }]);
});
test("a late report is flagged and cannot undo a newer all-clear; a newer plea reopens it", () => {
  const a = need("a", "s1", 18), late = pair({ id: "late", sender_id: "s5", sent_at: 5, received_at: 35 }, { water_level: "chest" });
  const l = links(["x", "contradiction", "a"], ["late", "independent", "a"], ["newer", "independent", "a"]);
  const inc = derive([a, clear("x", "s9", 30, "unclear"), late], l, { now: 36 }).incident;
  assert.deepEqual([inc.resolution, inc.late_report_ids, inc.first_at], ["claimed", ["late"], 5]);
  const reopened = derive([a, clear("x", "s9", 30, "unclear"), need("newer", "s6", 33)], l, { now: 36 }).incident;
  assert.deepEqual([reopened.resolution, reopened.disputes[0].kind], ["none", "resolution"]);
});
test("dispatched capacity lowers the outstanding need and stops the waiting bonus", () => {
  const a = need("a", "s1", 0, { people_count: 12 });
  const waiting = derive([a], links(), { now: 20 }).incident;
  const served = derive([a], links(), { now: 20, dispatched: [resource({ id: "b1", status: "dispatched", incident_id: "INC-1" })] }).incident;
  assert.deepEqual([waiting.urgency, waiting.outstanding, served.urgency, served.outstanding, served.assigned], [73, 12, 69, 4, ["b1"]]);
});
test("the revision rises only on a material change; water levels two steps apart are a dispute", () => {
  const a = need("a", "s1", 1), copy = pair({ id: "k", sender_id: "s7", sent_at: 2 }, { forwarded: true });
  const first = derive([a], links()).incident;
  const withCopy = derive([a, copy], links(["k", "copy", "a"]), { prev: first }).incident;
  const withWitness = derive([a, need("b", "s2", 3)], links(["b", "independent", "a"]), { prev: first }).incident;
  assert.deepEqual([first.revision, withCopy.revision, withWitness.revision], [1, 1, 2]);
  const low = need("l", "s4", 10, { water_level: "ankle" });
  assert.equal(derive([a, low], links(["l", "contradiction", "a"])).incident.disputes.some((d) => d.kind === "water_level"), true);
});

test("failed reports cannot supply evidence, close an incident or change its count", () => {
  const a = need("a", "s1", 1, { people_count: 12 });
  const bad = need("bad", "s2", 10, { status: "failed", people_count: 200 });
  const c = clear("c", "s1", 12, "whole_incident");
  c.parsed.status = "failed";
  const { incident, evidence } = derive([bad, c, a], links());
  assert.deepEqual([...evidence.keys()], ["a"]);
  assert.deepEqual([incident.groups, incident.outstanding, incident.resolution], [[["a"]], 12, "none"]);
});

test("a recorded callback settles a claim and disputed count, and closure clears outstanding need", () => {
  const reports = [need("a", "s1", 1, { people_count: 10 }), need("b", "s2", 2, { people_count: 100 }),
    clear("x", "s3", 4, "unclear")];
  const reply = need("callback", "s1", 6, { people_count: 9 });
  reply.raw.reply_to = "Q-1";
  const inc = derive([...reports, reply], links()).incident;
  assert.deepEqual([inc.disputes, inc.resolution, inc.outstanding], [[], "none", 9]);
  const allSafe = clear("safe", "s3", 8, "whole_incident", { reply_to: "Q-2" });
  const confirmed = derive([...reports, reply, allSafe], links()).incident;
  assert.deepEqual([confirmed.resolution, confirmed.outstanding], ["confirmed", 0]);
});

test("scenario forwards produce a single evidence group through matching and scoring", async () => {
  const { loadData } = await import("../src/data.ts");
  const { FakeAi } = await import("./helpers/fakeAi.ts");
  const { linkReports } = await import("../src/pipeline/link.ts");
  const { scenario, gazetteer } = loadData();
  const place = gazetteer.find(p => p.id === "amberpet")!;
  const fresh = scenario.filter(r => ["r003", "r012", "r013", "r014", "r015"].includes(r.id)).reverse()
    .map(raw => pair(raw, { place_id: place.id, location_confidence: "area", forwarded: true, english_summary: raw.text }));
  const ai = new FakeAi({ failJson: true });
  const matched = await linkReports({ fresh, refs: [], byId: new Map(fresh.map(p => [p.raw.id, p])),
    places: new Map([[place.id, place]]), vectors: new Map(), nextId: () => "INC-1" }, ai, null);
  assert.deepEqual(matched.map(l => l.relation), [null, "copy", "copy", "copy", "copy"]);
  assert.deepEqual(ai.embedCalls.map(batch => batch.length), [1]);
  assert.equal(ai.jsonCalls.length, 0);
  const inc = derive(fresh, new Map(matched.map(l => [l.report_id, l])), { place }).incident;
  assert.deepEqual(inc.groups, [["r003", "r012", "r013", "r014", "r015"]]);
  assert.equal(inc.evidence_best, 0);
});

test("a callback in the same minute as the all-clear settles it either way", () => {
  const a = need("a", "s1", 18, { people_count: 12 });
  const x = clear("x", "s9", 30, "whole_incident");
  const l = links(["x", "contradiction", "a"], ["rep", "update", "a"]);
  const still = pair({ id: "rep", sender_id: "s1", sent_at: 30, reply_to: "Q-1" }, { people_count: 12 });
  const stuck = derive([a, x, still], l).incident;
  assert.deepEqual([stuck.resolution, stuck.disputes.length, stuck.outstanding], ["none", 0, 12]);
  const safe = derive([a, x, clear("rep", "s1", 30, "whole_incident", { reply_to: "Q-1" })], l).incident;
  assert.deepEqual([safe.resolution, safe.outstanding], ["confirmed", 0]);
  const ordinary = pair({ id: "rep", sender_id: "s1", sent_at: 30 }, { people_count: 12 });
  assert.equal(derive([a, x, ordinary], l).incident.resolution, "claimed");
});
