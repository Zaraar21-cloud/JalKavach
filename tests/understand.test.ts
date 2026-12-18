import { test } from "node:test";
import assert from "node:assert/strict";
import { ItemCache } from "../src/ai/cache.ts";
import { CONFIG } from "../src/config.ts";
import { normalizeText, understandBatch, type UnderstandCtx } from "../src/pipeline/understand.ts";
import { FakeAi } from "./helpers/fakeAi.ts";
import { P1, P2, P3, PL, raw } from "./helpers/fixtures.ts";
import type { RawReport } from "../src/types.ts";

function ctx(): UnderstandCtx { return { gazetteer: [P1,P2,P3,PL], senderLastPlace: new Map() }; }
type Answer = {report_id:string; location_text?:string; [field:string]:unknown};
function items(...entries: Answer[]) {
  return {items: entries.map(x => ({language:"en", english_summary:"s", need_type:"rescue",
    people_count:-1, vulnerable:false, water_level:"unknown", place_id:"none", location_text:"",
    firsthand:false, forwarded:false, checkable_detail:false, observed_minutes_ago:-1,
    all_clear_scope:"not_applicable", ask_back:"", ...x}))};
}
async function one(item:Answer, opts:Partial<RawReport>={}, context=ctx()) {
  const report = raw({ id:item.report_id, text:item.location_text || "help", ...opts });
  return (await understandBatch([report],context,new FakeAi({onJson:()=>items(item)}),null))[0];
}
test("sentinels become null and observation time is worked out", async () => {
  const p = await one({ report_id: "a", observed_minutes_ago: 5 }, { id: "a", sent_at: 20 });
  assert.deepEqual([p.people_count, p.water_level, p.place_id, p.all_clear_scope, p.observed_at, p.status, p.ai_source],
    [null, null, null, null, 15, "parsed", "live"]);
});
test("a named landmark is exact, a locality is only an area", async () => {
  const a = await one({ report_id: "a", place_id: "P1", location_text: "near Lane 4 temple" });
  const b = await one({ report_id: "a", place_id: "PL", location_text: "Oldtown side" });
  assert.deepEqual([a.place_id, a.location_source, a.location_confidence], ["P1", "text", "exact"]);
  assert.deepEqual([b.place_id, b.location_confidence], ["PL", "area"]);
});
test("a place the reporter's words do not support is dropped", async () => {
  const p = await one({ report_id: "a", place_id: "P1", location_text: "somewhere in town", ask_back: "Ekkada?" });
  assert.deepEqual([p.place_id, p.location_source, p.location_confidence, p.ask_back], [null, "none", "unknown", "Ekkada?"]);
});
test("a shared alias is flagged ambiguous and downgraded", async () => {
  const p = await one({ report_id: "a", place_id: "P1", location_text: "near the bus stop" });
  assert.deepEqual([p.place_id, p.location_flags, p.location_confidence], ["P1", ["ambiguous"], "area"]);
});
test("gps wins and a far-off named place is flagged", async () => {
  const p = await one({ report_id: "a", place_id: "P3", location_text: "depot" }, { id: "a", gps: { lat: 17.3711, lng: 78.5 } });
  assert.deepEqual([p.place_id, p.location_source, p.location_confidence, p.location_flags], ["P2", "gps", "exact", ["gps_conflict"]]);
});
test("sender history is only a suggestion, and a sender reporting elsewhere is flagged", async () => {
  const c = ctx(); c.senderLastPlace.set("s-a", "P3");
  const u = await one({ report_id: "a" }, { id: "a" }, c);
  assert.deepEqual([u.place_id, u.suggested_place_id, u.ask_back], [null, "P3", CONFIG.ASK_BACK_FALLBACK]);
  const e = await one({ report_id: "a", place_id: "P1", location_text: "lane 4" }, { id: "a" }, c);
  assert.deepEqual([e.place_id, e.location_flags], ["P1", ["sender_elsewhere"]]);
});
test("a report the model skipped, or a model that is down, leaves failed reports and never throws", async () => {
  const ai = new FakeAi({ onJson: () => items({ report_id: "a", place_id: "P1", location_text: "lane 4" }) });
  const out = await understandBatch([raw({ id: "a" }), raw({ id: "b", text: "x".repeat(300) })], ctx(), ai, null);
  assert.deepEqual([out[1].report_id, out[1].status, out[1].ai_source, out[1].need_type, out[1].place_id],
    ["b", "failed", "fallback", "info", null]);
  assert.equal(out[1].english_summary.length, 200);
  const down = await understandBatch([raw({ id: "a" }), raw({ id: "b" })], ctx(), new FakeAi({ failJson: true }), null);
  assert.deepEqual(down.map((p) => p.status), ["failed", "failed"]);
});
test("ten reports make two calls, empty text is not sent, cached reports cost no call", async () => {
  const ai = new FakeAi({ onJson: (_t, input: any) => items(...input.reports.map((r: any) => ({ report_id: r.report_id }))) });
  const many = Array.from({ length: 10 }, (_, i) => raw({ id: "r" + i, text: "t" + i }));
  const cache = new ItemCache(null, { write: false });
  await understandBatch([...many, raw({ id: "empty", text: "  " })], ctx(), ai, cache);
  assert.deepEqual(ai.jsonCalls.map((c: any) => c.input.reports.length), [8, 2]);
  const again = await understandBatch(many.slice(0, 3), ctx(), ai, cache);
  assert.equal(ai.jsonCalls.length, 2);
  assert.deepEqual(again.map((p) => p.ai_source), ["cache", "cache", "cache"]);
});

test("Telugu and Hindi marks survive normalization and alias checks", async () => {
  assert.equal(normalizeText("  డిపో,  डिपो! "), "డిపో डिपो");
  for (const alias of ["డిపో", "डिपो"]) {
    const c = ctx();
    c.gazetteer = [{...P3, aliases:[alias]}];
    const p = await one({report_id:"a", place_id:"P3", location_text:alias}, {text:alias+"!"}, c);
    assert.equal(p.place_id,"P3");
  }
});

test("an invented quote and a partial street number cannot ground a pin", async () => {
  for (const text of ["please help", "lane 40"]) {
    const p = await one({ report_id:"a", place_id:"P1", location_text:"lane 4" }, {text});
    assert.equal(p.place_id,null);
  }
});

test("cached facts bind to the current id, time and GPS even during an outage", async () => {
  const ai = new FakeAi({onJson:()=>items({report_id:"a", observed_minutes_ago:3})});
  const cache = new ItemCache(null,{write:false});
  await understandBatch([raw({id:"a", text:"help", sent_at:5})],ctx(),ai,cache);
  ai.failJson = true;
  const [miss,hit] = await understandBatch([raw({id:"b", text:"new"}),
    raw({id:"c",text:"help",sent_at:20,gps:P2})],ctx(),ai,cache);
  assert.equal(miss.status,"failed");
  assert.deepEqual([hit.report_id,hit.observed_at,hit.place_id,hit.ai_source],["c",17,"P2","cache"]);
});

test("the model is told the send time, and an answer is not reused for another send time", async () => {
  const ai = new FakeAi({onJson:(_t,input:any)=>items({report_id:input.reports[0].report_id, observed_minutes_ago:8})});
  const cache = new ItemCache(null,{write:false});
  const text = "At 12:05 am water entered";
  const [a] = await understandBatch([raw({id:"a",text,sent_at:13})],ctx(),ai,cache);
  const [b] = await understandBatch([raw({id:"b",text,sent_at:73})],ctx(),ai,cache);
  assert.deepEqual(ai.jsonCalls.map((c:any)=>c.input.reports[0].sent_at),["00:13","01:13"]);
  assert.deepEqual([a.observed_at,b.ai_source],[5,"live"]);
});

test("a shortened place phrase is kept when the original message names the place another way", async () => {
  const c = ctx();
  c.gazetteer = [{...P1, aliases:["lane 4","lane number 4"]}, P2];
  const p = await one({report_id:"a",place_id:"P1",location_text:"lane 4"},{text:"lane number 4 se bol raha hoon"},c);
  assert.deepEqual([p.place_id,p.location_confidence],["P1","exact"]);
});

test("a Telugu ending on a name still grounds the pin, but another lane does not", async () => {
  assert.equal((await one({report_id:"a",place_id:"P1",location_text:"Lane 4lo"})).place_id,"P1");
  for (const text of ["lane 4b","lane 45lo"])
    assert.equal((await one({report_id:"a",place_id:"P1",location_text:text})).place_id,null);
});

test("unexpected, duplicated and shuffled IDs never misattribute facts", async () => {
  const ai = new FakeAi({onJson:()=>items({report_id:"b",people_count:2},{report_id:"x"},
    {report_id:"a"},{report_id:"a"})});
  const [a,b] = await understandBatch([raw({id:"a"}),raw({id:"b"})],ctx(),ai,null);
  assert.equal(a.status,"failed");
  assert.deepEqual([b.report_id,b.people_count],["b",2]);
});
