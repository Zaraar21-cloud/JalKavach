import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { ItemCache } from "../src/ai/cache.ts";
import { createLiveGateway, type AiGateway } from "../src/ai/gateway.ts";
import { CONFIG } from "../src/config.ts";
import { loadData } from "../src/data.ts";
import { pairMetrics, planMetrics, SafetyTracker } from "../src/eval.ts";
import { linkReports } from "../src/pipeline/link.ts";
import { understandBatch } from "../src/pipeline/understand.ts";
import { CHANNELS, type Plan, type PublicState, type Result } from "../src/types.ts";

const row = z.object({
  id: z.string().min(1), sender_id: z.string().min(1), label: z.string().min(1),
  channel: z.enum(CHANNELS), text: z.string().min(1), sent_at: z.int(), received_at: z.int()
});

export function readEval() {
  const rows = z.array(row).length(20).parse(JSON.parse(readFileSync(new URL("../data/eval.json", import.meta.url), "utf8")));
  const scenario = loadData().scenario;
  if (new Set(rows.map(r => r.id)).size !== rows.length ||
      rows.some(r => scenario.some(s => s.id === r.id || s.text === r.text))) throw Error("Evaluation data overlaps or repeats IDs");
  return rows;
}

export async function measureMatching(rows: ReturnType<typeof readEval>, ai: AiGateway) {
  const { gazetteer } = loadData();
  const raw = rows.map(({ label, ...report }) => report);
  const failures = ai.stats().failures;
  const fresh = [];
  for (let n = 0; n < raw.length; n += CONFIG.UNDERSTAND_BATCH) {
    const batch = raw.slice(n, n + CONFIG.UNDERSTAND_BATCH);
    const parsed = await understandBatch(batch, { gazetteer, senderLastPlace: new Map() }, ai, null);
    if (parsed.some(p => p.status === "failed")) throw Error("Incomplete Gemini extraction");
    fresh.push(...batch.map((r, i) => ({ raw: r, parsed: parsed[i] })));
  }
  let seq = 0;
  const links = await linkReports({ fresh, refs: [], byId: new Map(fresh.map(p => [p.raw.id, p])),
    vectors: new Map(), places: new Map(gazetteer.map(p => [p.id, p])), nextId: () => "INC-" + ++seq }, ai, null);
  if (ai.stats().failures > failures) throw Error("Gemini unavailable during matching");
  const system = new Map<string, string>();
  for (const link of links) if (link.incident_id) system.set(link.report_id, link.incident_id);
  return pairMetrics(system, new Map(rows.map(r => [r.id, r.label])));
}

type Simulation = { startScenario(): void; step(): Promise<void>; state(): PublicState; approve(id: string): Result };
type Planner = (input: { incidents: PublicState["incidents"]; resources: PublicState["resources"];
  places: Map<string, PublicState["places"][number]>; now: number; excluded: Set<string>; strategy: Plan["strategy"] }) => Plan;

async function advance(sim: Simulation) {
  const before = sim.state().now;
  await sim.step();
  const state = sim.state();
  if (state.now <= before || state.ai.degraded || state.feed.some(f => f.parsed?.status !== "parsed" || !f.link))
    throw Error("Incomplete scenario processing at minute " + state.now);
  return state;
}

export async function replay(create: () => Simulation, buildPlan: Planner) {
  const baseline = create();
  baseline.startScenario();
  let snapshot = baseline.state();
  while (snapshot.now < 28) snapshot = await advance(baseline);
  if (snapshot.now !== 28 || !snapshot.incidents.length) throw Error("No minute 28 snapshot");
  function measure(strategy: Plan["strategy"]) {
    const { incidents, resources, places, now } = structuredClone(snapshot);
    return planMetrics(buildPlan({ incidents, resources, places: new Map(places.map(p => [p.id, p])),
      now, excluded: new Set(), strategy }), incidents);
  }
  const fcfs = measure("fcfs"), zone = measure("zone_aware");
  const sim = create(), safety = new SafetyTracker();
  sim.startScenario();
  safety.observe(sim.state());
  while (sim.state().now < CONFIG.SCENARIO_END_MIN) {
    let state = await advance(sim);
    safety.observe(state);
    const seen = new Set<string>();
    while (state.plan.proposals.length) {
      // An approval can invalidate the rest of the plan. Always read the latest proposal.
      const id = state.plan.proposals[0].id;
      if (seen.has(id) || !sim.approve(id).ok) throw Error("Replay could not approve " + id);
      seen.add(id);
      state = sim.state();
      safety.observe(state);
    }
  }
  return { fcfs, zone, safety: safety.result() };
}

export function table(match: ReturnType<typeof pairMetrics>, results: Awaited<ReturnType<typeof replay>>) {
  const { fcfs, zone, safety } = results;
  const ratio = (n: number, d: number) => d ? n + "/" + d : "N/A (0 eligible)";
  return [
    "| Evaluation | Measure | Observed / total |", "|---|---|---:|",
    "| Matching | False merges / predicted pairs | " + ratio(match.false_merges, match.merged_pairs) + " |",
    "| Matching | Missed duplicates / true pairs | " + ratio(match.missed_duplicates, match.gold_pairs) + " |",
    ...[fcfs, zone].flatMap((m, index) => {
      const name = index ? "Zone-aware" : "FCFS";
      return ["| " + name + " at 28 min | Urgent zones reached | " + ratio(m.urgent_zones_reached, m.urgent_zones) + " |",
        "| " + name + " at 28 min | Urgent cases waiting | " + ratio(m.urgent_waiting, m.urgent_cases) + " |"];
    }),
    "| Full replay | Double-assigned resources | " + ratio(safety.double_assignments, safety.resources) + " |",
    "| Full replay | Dispatches without approval audit | " + ratio(safety.unaudited_dispatches, safety.dispatches) + " |"
  ].join("\n");
}

async function main() {
  const ai = createLiveGateway();
  const engine = new URL("../src/engine.ts", import.meta.url);
  const planner = new URL("../src/pipeline/plan.ts", import.meta.url);
  const missing = [engine, planner].filter(path => !existsSync(path));
  if (missing.length) console.error("Replay requires the core branch:", missing.map(p => p.pathname.split("/").pop()).join(", "));
  const match = await measureMatching(readEval(), ai);
  if (missing.length) {
    console.log("Matching only", match);
    process.exitCode = 1;
    return;
  }
  const { Engine } = await import(engine.href);
  const { buildPlan } = await import(planner.href);
  // The scripted night replays the answers saved by npm run warm-cache, as the demo does. Only gaps call Gemini.
  const cache = new ItemCache(CONFIG.CACHE_FILE, { write: false });
  const results = await replay(() => new Engine({ data: loadData(), ai, cache }), buildPlan);
  if (ai.stats().failures) throw Error("Incomplete live evaluation");
  console.log(table(match, results));
  if (results.safety.double_assignments || results.safety.unaudited_dispatches) process.exitCode = 1;
}

if (import.meta.main) main().catch(error => {
  console.error("Evaluation incomplete:", error.message);
  process.exitCode = 1;
});
