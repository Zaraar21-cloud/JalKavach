// Live checks against the real Gemini API (need GEMINI_API_KEY in .env):
//   npm run smoke                  one extraction and one embedding call
//   npm run smoke -- understand    the whole scripted night through Read and Locate
import { z } from "zod";
import { createLiveGateway } from "../src/ai/gateway.ts";
import { loadData } from "../src/data.ts";
import { understandBatch } from "../src/pipeline/understand.ts";
import { understandBatch } from "../src/pipeline/understand.ts";

const ai = createLiveGateway();

async function basic(): Promise<void> {
  const r002 = loadData().scenario.find((r) => r.id === "r002")!;
  const read = await ai.generateJson({ task: "understand",
    system: "Extract the report's language and the number of people who need help. Use -1 when no number is stated.",
    input: JSON.stringify({ report: r002.text }), schema: z.object({ language: z.string(), people: z.int() }) });
  console.log("extraction", read, "model", ai.stats().last_model);
  const [a, b] = await ai.embed(["A family is trapped on a roof in Lane 4.", "Lane 4: people stuck on the terrace need a boat."]);
  const dot = (x: number[], y: number[]) => x.reduce((sum, v, i) => sum + v * y[i], 0);
  console.log("embedding length", a.length, "cosine", (dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b))).toFixed(3));
  if (read.people !== 12) throw new Error(`expected 12 people, got ${read.people}`);
  if (a.length !== 768) throw new Error(`expected 768 dimensions, got ${a.length}`);
}

async function understand(): Promise<void> {
  const { gazetteer, scenario } = loadData();
  const parsed = await understandBatch(scenario, { gazetteer, senderLastPlace: new Map() }, ai, null);
  const expected = new Map<string, string | null>();
  function expectSite(place: string | null, ...ids: number[]) {
    for (const id of ids) expected.set("r" + String(id).padStart(3, "0"), place);
  }
  expectSite(null, 4, 24);
  expectSite("moosarambagh-lane4", 1, 2, 8, 9, 10);
  expectSite("moosarambagh-lane5", 18);
  expectSite("amberpet", 3, 12, 13, 14, 15);
  expectSite("shanti-home", 5, 6);
  expectSite("malakpet-depot", 7, 11);
  expectSite("sai-residency", 16, 17);
  expectSite("chaderghat-huts", 19, 20, 23);
  expectSite("amberpet-school", 21, 22);
  const unexpected: string[] = [];
  for (const p of parsed) {
    console.log(p.report_id, p.place_id, p.location_confidence, p.need_type, p.people_count,
      p.all_clear_scope, p.location_flags);
    if (p.status !== "parsed" || p.place_id !== expected.get(p.report_id)) unexpected.push(p.report_id);
  }
  if (unexpected.length) throw new Error("Review extraction or location for " + unexpected.join(", "));
}

/** The place each scripted report should get. r004 and r024 name none and must stay unplaced. */
const INTENDED: Record<string, string | null> = {
  r001: "moosarambagh-lane4", r002: "moosarambagh-lane4", r003: "amberpet", r004: null, r005: "shanti-home",
  r006: "shanti-home", r007: "malakpet-depot", r008: "moosarambagh-lane4", r009: "moosarambagh-lane4",
  r010: "moosarambagh-lane4", r011: "malakpet-depot", r012: "amberpet", r013: "amberpet", r014: "amberpet",
  r015: "amberpet", r016: "sai-residency", r017: "sai-residency", r018: "moosarambagh-lane5", r019: "chaderghat-huts",
  r020: "chaderghat-huts", r021: "amberpet-school", r022: "amberpet-school", r023: "chaderghat-huts", r024: null,
};

async function understand(): Promise<void> {
  const { scenario, gazetteer } = loadData();
  const parsed = await understandBatch(scenario, { gazetteer, senderLastPlace: new Map() }, ai, null);
  console.table(parsed.map((p) => ({ id: p.report_id, status: p.status, place: p.place_id, confidence: p.location_confidence,
    need: p.need_type, people: p.people_count, water: p.water_level, scope: p.all_clear_scope, seen: p.observed_at,
    flags: p.location_flags.join(" "), words: p.location_text })));
  const wrong = parsed.filter((p) => p.status === "failed" || p.place_id !== INTENDED[p.report_id]);
  if (wrong.length) throw new Error("unexpected place or failed: " + wrong.map((p) =>
    `${p.report_id} (${p.status}) got ${p.place_id}, wanted ${INTENDED[p.report_id]}`).join("; "));
}

try {
  const modes: Record<string, () => Promise<void>> = { basic, understand };
  const mode = process.argv[2] ?? "basic";
  if (mode === "basic") await basic();
  else if (mode === "understand") await understand();
  else throw new Error(`unknown mode ${mode}`);
  console.log("stats", ai.stats());
  console.log("SMOKE OK");
} catch (error) {
  console.error("SMOKE FAILED:", (error as Error).message);
  console.error("stats", ai.stats());
  process.exitCode = 1;
}
