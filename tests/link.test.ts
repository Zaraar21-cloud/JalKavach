import {test} from "node:test";
import assert from "node:assert/strict";
import { pair,P1,P2,P3 } from "./helpers/fixtures.ts";
import { FakeAi } from "./helpers/fakeAi.ts";
import { linkReports, cosine, jaccard } from "../src/pipeline/link.ts";
import type { ParsedReport, RawReport, ReportPair, Relation } from "../src/types.ts";

function vectorOf(s:string) {
  return ({A:[1,0],A95:[.95,.312],A70:[.7,.714],A30:[.3,.954]} as Record<string,number[]>)[s] ?? [1,0];
}
function setupWith(summary:string) {
  const e=pair({id:"e1",text:"three families on the terrace",sent_at:10},{english_summary:summary});
  let seq=1;
  return {refs:[{id:"INC-1",place_id:"P1",report_ids:["e1"],last_at:10,closed:false}],
    places:new Map([P1,P2,P3].map(p=>[p.id,p])), byId:new Map([["e1",e]]),
    vectors:new Map([["e1",vectorOf(summary)]]), nextId:()=>"INC-"+(++seq)};
}
const setup=()=>setupWith("A");
const fake=(relation:Relation)=>new FakeAi({vectorOf,onJson:()=>({relation,related_report_id:"e1",basis:"same terrace"})});
const n=(o:Partial<ParsedReport>,r:Partial<RawReport>={})=>pair({id:"n",sent_at:12,text:"people stuck upstairs",...r},o);
function runOn(s:ReturnType<typeof setup>,fresh:ReportPair[],ai:FakeAi) {
  fresh.forEach(p=>s.byId.set(p.raw.id,p));
  return linkReports({...s,fresh},ai,null);
}
const run=(fresh:ReportPair[],ai:FakeAi)=>runOn(setup(),fresh,ai);

test("a similar report is reconciled by Gemini and joins the incident", async () => {
  const ai = fake("independent");
  const [l] = await run([n({ english_summary: "A95" })], ai);
  assert.deepEqual([l.decision, l.incident_id, l.relation, l.related_report_id, l.basis, l.source],
    ["linked", "INC-1", "independent", "e1", "same terrace", "live"]);
  assert.equal((ai.jsonCalls[0].input as any).earlier[0].report_id, "e1");
});
test("Gemini saying unrelated keeps a nearby event separate", async () => {
  const [l] = await run([n({ english_summary: "A95", place_id: "P2" })], fake("unrelated"));
  assert.deepEqual([l.decision, l.incident_id, l.relation], ["new", "INC-2", null]);
});
test("dissimilar, distant or old reports start a new incident without asking Gemini", async () => {
  const ai = fake("independent");
  const out = [await run([n({ english_summary: "A30" })], ai), await run([n({ english_summary: "A", place_id: "P3" })], ai),
    await run([n({ english_summary: "A" }, { sent_at: 210 })], ai)].map((r) => r[0].decision);
  assert.deepEqual(out, ["new", "new", "new"]);
  assert.equal(ai.jsonCalls.length, 0);
});
test("a near-identical message is a copy by rule, with no AI call", async () => {
  const ai = fake("independent");
  const [l] = await run([n({ english_summary: "A95" }, { text: "Fwd: three families on the terrace!!" })], ai);
  assert.deepEqual([l.decision, l.relation, l.related_report_id, l.source], ["linked", "copy", "e1", "rule"]);
  assert.equal(ai.jsonCalls.length, 0);
});
test("an untrustworthy or missing Gemini answer falls back to rules", async () => {
  const bad = new FakeAi({ vectorOf, onJson: () => ({ relation: "independent", related_report_id: "zzz", basis: "x" }) });
  const noBasis = new FakeAi({ vectorOf, onJson: () => ({ relation: "copy", related_report_id: "e1", basis: " " }) });
  const down = new FakeAi({ vectorOf, failJson: true });
  for (const ai of [bad, noBasis, down]) {
    const [l] = await run([n({ english_summary: "A95" })], ai);
    assert.deepEqual([l.decision, l.relation, l.source], ["linked", "independent", "fallback"]);
  }
  const [same] = await run([n({ english_summary: "A95" }, { sender_id: "s-e1" })], down);
  assert.equal(same.relation, "update");
});
test("an uncertain match with no Gemini answer waits for review as its own incident", async () => {
  const [l] = await run([n({ english_summary: "A70" })], new FakeAi({ vectorOf, failJson: true }));
  assert.deepEqual([l.decision, l.incident_id, l.review_incident_id, l.source], ["review", "INC-2", "INC-1", "fallback"]);
});
test("no place is unplaced; an all-clear joins the incident at its place or is only noted", async () => {
  const [u] = await run([n({ place_id: null, location_source: "none", location_confidence: "unknown" })], fake("independent"));
  const [c] = await run([n({ need_type: "all_clear", english_summary: "A30" })], fake("contradiction"));
  const [f] = await run([n({ need_type: "all_clear", english_summary: "A30" })], new FakeAi({ vectorOf, failJson: true }));
  const [x] = await run([n({ need_type: "all_clear", place_id: "P3" })], fake("update"));
  assert.deepEqual([u.decision, c.decision, c.relation, c.source, f.relation, f.source, x.decision, x.incident_id],
    ["unplaced", "linked", "contradiction", "live", "contradiction", "fallback", "noted", null]);
});
test("two similar new reports in one batch form one incident; closed incidents are skipped", async () => {
  const out = await run([pair({ id: "a", sent_at: 1, text: "ta" }, { english_summary: "A", place_id: "P3" }),
    pair({ id: "b", sent_at: 2, text: "tb" }, { english_summary: "A95", place_id: "P3" })], fake("independent"));
  assert.deepEqual(out.map((l) => [l.decision, l.incident_id]), [["new", "INC-2"], ["linked", "INC-2"]]);
  const s = setup(); s.refs[0].closed = true;
  assert.equal((await runOn(s, [n({ english_summary: "A95" })], fake("independent")))[0].decision, "new");
});
test("embeddings down: word overlap of the summaries stands in", async () => {
  const s = setupWith("family trapped on roof in lane 4");
  const ai = new FakeAi({ failEmbed: true, onJson: () => ({ relation: "independent", related_report_id: "e1", basis: "roof" }) });
  const [l] = await runOn(s, [n({ english_summary: "family trapped on roof lane 4" })], ai);
  assert.deepEqual([l.decision, l.relation], ["linked", "independent"]);
  assert.ok(l.similarity! > 0.8);
});

test("cache reuses embeddings and validated answers without mutating refs", async () => {
  const { ItemCache } = await import("../src/ai/cache.ts");
  const cache = new ItemCache(null, { write: false });
  const s = setup(), original = structuredClone(s.refs);
  const fresh = [n({ english_summary: "A95" })];
  s.byId.set("n", fresh[0]);
  const invalid = new FakeAi({ vectorOf, onJson: () => ({ relation: "copy", related_report_id: "bad", basis: "x" }) });
  assert.equal((await linkReports({ ...s, fresh }, invalid, cache))[0].source, "fallback");
  const ai = fake("independent");
  assert.equal((await linkReports({ ...s, fresh }, ai, cache))[0].source, "live");
  assert.equal((await linkReports({ ...s, fresh }, ai, cache))[0].source, "cache");
  assert.equal(ai.embedCalls.length, 0);
  assert.equal(ai.jsonCalls.length, 1);
  assert.deepEqual(s.refs, original);
  assert.deepEqual(s.vectors.get("n"), vectorOf("A95"));
});

test("near-identical reports at different landmarks require review during an outage", async () => {
  const [l] = await run([n({ place_id: "P2" }, { text: "three families on the terrace" })],
    new FakeAi({ vectorOf, failJson: true }));
  assert.equal(l.decision, "review");
});

test("a different headcount remains a separate claim even if Gemini calls it a copy", async () => {
  const s = setup();
  const earlier = s.byId.get("e1")!;
  earlier.parsed.people_count = 12;
  earlier.raw.text = "12 people are stuck on the terrace of this building and need a boat urgently";
  const [l] = await runOn(s, [n({ people_count: 150 }, { text: earlier.raw.text.replace("12", "150") })], fake("copy"));
  assert.equal(l.relation, "independent");
  assert.equal(l.source, "fallback");
});

test("empty inputs do not count as matches", () => {
  assert.equal(cosine([0, 0], [1, 1]), 0);
  assert.equal(jaccard("", "?!"), 0);
  assert.equal(jaccard("నీరు! నీరు", "నీరు"), 1);
});
