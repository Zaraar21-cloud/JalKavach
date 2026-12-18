// Plays the scripted night with live Gemini and saves every answer for the demo: npm run warm-cache
// It follows the two routes below, each with both sample replies.
import { copyFileSync, existsSync, renameSync } from "node:fs";
import { ItemCache } from "../src/ai/cache.ts";
import { createLiveGateway, type AiGateway } from "../src/ai/gateway.ts";
import { CONFIG } from "../src/config.ts";
import { loadData } from "../src/data.ts";
import type { LoadedData, Proposal, PublicState, Result } from "../src/types.ts";

const LANE = "moosarambagh-lane4";
type Simulation = { startScenario(): void; step(): Promise<void>; state(): PublicState;
  approve(id: string): Result; reply(questionId: string, text: string): unknown };

type Route = (p: Proposal, state: PublicState, replied: boolean) => boolean;

/** The route the presenter follows: one boat per place, and Boat 3 waits for the Lane 4 answer. */
const demo: Route = (p, state, replied) => {
  if (p.kind === "close") return true;
  const boat = (id: string | null) => state.resources.find(r => r.id === id)?.kind === "boat";
  const served = state.resources.some(r => r.kind === "boat" && r.incident_id === p.incident_id);
  const lastBoat = state.resources.filter(r => r.kind === "boat" && r.status === "available").length === 1 && state.now >= 28;
  return !(boat(p.resource_id) && (served || (lastBoat && !replied)));
};
/** Approve every response as it appears, as npm run eval does. */
const everything: Route = p => p.kind === "respond";

/** One night on a route, answering the Lane 4 question with `reply`. */
async function playNight(sim: Simulation, route: Route, reply: string, ai: AiGateway, save: () => void): Promise<void> {
  const failures = ai.stats().failures;
  let replied = false;
  sim.startScenario();
  for (let before = -1; ;) {
    await sim.step();
    save();
    let state = sim.state();
    if (ai.stats().failures > failures || state.feed.some(f => f.parsed?.status !== "parsed"))
      throw Error("Warm-up incomplete at minute " + state.now + ". Answers so far are kept, so run it again to resume.");
    const seen = new Set<string>();
    for (;;) {
      const next = state.plan.proposals.find(p => p.kind !== "verify" && route(p, state, replied));
      if (!next) break;
      if (seen.has(next.id) || !sim.approve(next.id).ok) throw Error("Could not approve " + next.id);
      seen.add(next.id);
      state = sim.state();
    }
    const question = replied ? undefined : state.questions.find(q => q.state === "proposed" && q.about === "resolution" &&
      state.incidents.find(i => i.id === q.incident_id)?.place_id === LANE);
    const ask = question && state.plan.proposals.find(p => p.question_id === question.id);
    if (question && ask) {
      if (!sim.approve(ask.id).ok) throw Error("Could not approve " + ask.id);
      sim.reply(question.id, reply);
      replied = true;
      continue; // the answer is read on the next step, even at the end of the night
    }
    if (state.now >= CONFIG.SCENARIO_END_MIN || state.now === before) break;
    before = state.now;
  }
  if (!replied) throw Error("The Lane 4 resolution question never appeared");
}

/** The finished cache replaces `file` only after every night succeeds. Until then it lives in `file`.partial. */
export async function warmCache(data: LoadedData, ai: AiGateway, file: string) {
  const replies = data.sampleReplies.find(s => s.place_id === LANE)?.replies ?? [];
  if (replies.length !== 2) throw Error("Expected two sample replies for Lane 4");
  const { Engine } = await import(new URL("../src/engine.ts", import.meta.url).href);
  const partial = file + ".partial";
  if (!existsSync(partial) && existsSync(file)) copyFileSync(file, partial);
  const cache = new ItemCache(partial, { write: true });
  for (const route of [demo, everything]) for (const reply of replies)
    await playNight(new Engine({ data: structuredClone(data), ai, cache }), route, reply, ai, () => cache.flush());
  renameSync(partial, file);
  return { ...ai.stats(), cache_hits: cache.hits };
}

if (import.meta.main) warmCache(loadData(), createLiveGateway(), CONFIG.CACHE_FILE)
  .then(stats => console.log("Cache ready", stats))
  .catch(error => { console.error(error.message); process.exitCode = 1; });
