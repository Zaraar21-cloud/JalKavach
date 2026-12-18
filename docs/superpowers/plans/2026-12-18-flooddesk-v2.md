# NeeruSignal v2 Implementation Plan

> **For agents** • Follow AGENTS.md for scope, ownership and handoffs. Use node team/read.mjs to retrieve a step. This repository already exists. Skip git init, stage only your files and preserve the separate UI ownership in START-HERE.md.

**Goal:** Build NeeruSignal, the flood duty officer's console from the merged framework: Gemini reads and reconciles conflicting reports, code scores evidence and plans fair coverage, and the officer approves every simulated action, for Epoch Zero statement 4.3.

**Architecture:** One Node.js service holds one in-memory simulation per visitor and serves a JSON API plus a static console. Each step runs Read and Locate (Gemini), Match (Gemini embeddings), Reconcile (Gemini), evidence scoring and planning (code), then Explain (Gemini). Proposals carry the incident revision, so an outdated approval is refused. A working end-to-end slice exists after Task 6, and later tasks add layers to it.

**Tech Stack:** Node.js 24 or later running TypeScript directly (no build step), Express 5, `@google/genai` 3.11, Zod 4, Leaflet 1.9, `node:test`. Hosted on Render's free plan.

**Spec:** `docs/superpowers/specs/2026-12-18-flooddesk-v2-design.md` ("spec 6.3" refers to it). The original framework PDF is an offline reference.

## Global Constraints

- Gemini API integration is mandatory. Every AI call goes through `src/ai/gateway.ts`. No other AI provider.
- `GEMINI_API_KEY` is read only on the server, from the environment. It is never committed and never sent to the browser. `.env` is in `.gitignore`.
- Simulated data only. Senders are codes such as `c-07`. Every officer action is labelled simulated.
- A resource changes status only inside `Engine.approve`, `Engine.assign`, or the release that follows an approved close. Nothing is dispatched, moved or released in the background.
- Every AI-derived item carries a source label: `live`, `cache`, `fallback` or `rule`.
- When unsure: do not merge, do not invent a location, do not close an incident. Show the doubt.
- Every threshold, weight and model id lives in `src/config.ts` with the values in spec sections 4 to 7.
- TypeScript uses erasable syntax only (no `enum`, no `namespace`, no constructor parameter properties). Relative imports end in `.ts`. Type-only imports use `import type`.
- No database, no login, no frontend framework, no build step. Browser code writes dynamic text with `textContent`, never `innerHTML`.
- Every `/api` route requires the `x-session-id` header.
- Tests run with `node --test` and make no network calls. Live Gemini is used only by `npm run smoke`, `npm run warm-cache` and `npm run eval`.
- Commit after every task. Feature freeze at 13:15 and both submissions by 13:40 on 19 December.

## Review Focus

Failure modes the spec implies that are most likely to hurt a person using NeeruSignal. Each has a test in the task that owns the code.

1. Reconcile returns a relation that points at a report outside the candidate incident, or gives no basis. The answer is discarded and the rule-based fallback is used. (Task 4)
2. The Gemini quota runs out mid-night. Reports are kept, uncertain merges wait for review, the last valid plan stays with its time, and labels show `fallback`. (Tasks 3, 4, 6, 10)
3. The officer approves a card that was superseded a second ago, double-clicks, or approves from two tabs. One request succeeds, the others get 409, and nothing else changes. (Task 8)
4. A visitor types empty, over-long, off-topic or markup text, or floods the box. They get 400s, no incident, literal text, and 429 after 15 messages. Other visitors are unaffected. (Task 6)
5. An all-clear covers one household, comes from a stranger, or is older than a newer plea. It never closes the incident by itself. (Tasks 5, 9)

## File Structure

| File | Responsibility |
|---|---|
| `src/types.ts` | Every shared type and constant list |
| `src/config.ts` | `CONFIG` and `cacheNs` |
| `src/geo.ts` | Distance, travel time, nearest place |
| `src/data.ts` | Loads and validates `data/*.json`; gauge lookup |
| `src/ai/gateway.ts` | The only code that talks to Gemini |
| `src/ai/cache.ts` | Per-item cache backed by `data/ai-cache.json` |
| `src/pipeline/understand.ts` | Read and Locate |
| `src/pipeline/link.ts` | Match and Reconcile |
| `src/pipeline/evidence.ts` | Groups, scores, claims, disputes, resolution, urgency |
| `src/pipeline/plan.ts` | Plans, waiting list, trade-off, question impact |
| `src/pipeline/explain.ts` | Gemini reasons and questions, with the number guard |
| `src/engine.ts` | One simulation: step loop, officer actions, audit |
| `src/sessions.ts` | One engine per visitor |
| `src/server.ts` | Express routes and static files |
| `src/eval.ts` | Pure measurement functions |
| `public/index.html`, `app.js`, `style.css` | The console |
| `data/*.json` | Gazetteer, scenario, resources, gauges, sample replies, eval set, warmed cache |
| `scripts/smoke-gemini.ts`, `warm-cache.ts`, `eval.ts` | Live Gemini runs |
| `tests/helpers/fixtures.ts`, `fakeAi.ts`, `app.ts` | Test builders, a fake gateway, engine and HTTP helpers |

---

### Task 1: Scaffold, shared types and simulated data

**Files:**
- Create: `package.json`, `tsconfig.json`, `.gitignore`, `.env.example`, `src/types.ts`, `src/config.ts`, `src/geo.ts`, `src/data.ts`, `data/gazetteer.json`, `data/scenario.json`, `data/resources.json`, `data/gauges.json`, `data/sample-replies.json`, `tests/helpers/fixtures.ts`
- Test: `tests/data.test.ts`, `tests/geo.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces, from `src/types.ts`:

```ts
export const WATER_LEVELS = ["none", "ankle", "knee", "waist", "chest", "roof"] as const; // index = step 0..5
export type WaterLevel = (typeof WATER_LEVELS)[number];
export const CHANNELS = ["call", "sms", "whatsapp", "app", "social", "field"] as const;
export type Channel = (typeof CHANNELS)[number];
export const NEED_TYPES = ["rescue", "medical", "evacuation", "supplies", "info", "all_clear"] as const;
export type NeedType = (typeof NEED_TYPES)[number];
export const RELATIONS = ["copy", "independent", "update", "contradiction", "unrelated"] as const;
export type Relation = (typeof RELATIONS)[number];
export type AiSource = "live" | "cache" | "fallback" | "rule";

export type Place = { id: string; name: string; zone: string; lat: number; lng: number; aliases: string[]; kind: "landmark" | "locality" };
export type Gauge = { zone: string; readings: { at: number; level: WaterLevel }[]; offline_from: number | null };
export type Media = { kind: "audio" | "image"; mime_type: string; data_base64: string };
export type RawReport = { id: string; channel: Channel; sender_id: string; text: string; media?: Media;
  gps?: { lat: number; lng: number }; sent_at: number; received_at: number; reply_to?: string }; // minutes after 00:00
export type ParsedReport = { report_id: string; status: "parsed" | "failed"; ai_source: AiSource; language: string;
  english_summary: string; need_type: NeedType; people_count: number | null; vulnerable: boolean;
  water_level: WaterLevel | null; firsthand: boolean; forwarded: boolean; checkable_detail: boolean;
  observed_at: number | null; all_clear_scope: "whole_incident" | "household" | "unclear" | null;
  place_id: string | null; location_text: string | null;
  location_source: "gps" | "text" | "linked_reply" | "officer" | "none"; linked_report_id: string | null;
  location_confidence: "exact" | "area" | "unknown";
  location_flags: ("ambiguous" | "gps_conflict" | "sender_elsewhere")[];
  suggested_place_id: string | null; ask_back: string | null };
export type ReportPair = { raw: RawReport; parsed: ParsedReport };
export type IncidentRef = { id: string; place_id: string; report_ids: string[]; last_at: number; closed: boolean };
export type Link = { report_id: string; decision: "linked" | "new" | "unplaced" | "noted" | "review";
  incident_id: string | null; relation: Relation | null; related_report_id: string | null; basis: string | null;
  similarity: number | null; source: AiSource; review_incident_id: string | null };
export type EvidenceFactor = { key: "direct" | "location" | "time" | "detail" | "support"; label: string; points: number; max: number };
export type Evidence = { score: number; factors: EvidenceFactor[] };
export type Dispute = { kind: "resolution" | "headcount" | "water_level"; supporting: string[]; conflicting: string[]; note: string };
export type Incident = { id: string; revision: number; place_id: string; zone: string; report_ids: string[];
  groups: string[][]; first_at: number; last_at: number; need_type: NeedType; vulnerable: boolean;
  water_level: WaterLevel | null; people: { supported: { min: number; max: number } | null; disputed: number[] };
  resolution: "none" | "claimed" | "confirmed" | "closed"; disputes: Dispute[]; late_report_ids: string[];
  evidence_best: number; evidence_tier: "strong" | "moderate" | "weak"; urgency: number;
  band: "critical" | "high" | "moderate"; outstanding: number; assigned: string[]; summary: string };
export type Resource = { id: string; kind: "boat" | "team"; name: string; capacity: number; lat: number; lng: number;
  zone: string; available_from: number; status: "available" | "dispatched"; incident_id: string | null };
export type Question = { id: string; incident_id: string; about: "resolution" | "headcount" | "existence";
  ask_report_id: string; language: string; text_local: string; text_en: string;
  state: "proposed" | "approved" | "answered"; reply_report_id: string | null;
  if_confirmed: string; if_resolved: string; changes_plan: boolean };
export type Proposal = { id: string; kind: "respond" | "verify" | "close"; incident_id: string; incident_revision: number;
  resource_id: string | null; eta_min: number | null; evidence_ids: string[]; reason: string;
  reason_source: AiSource; question_id: string | null }; // id: "respond:INC-1:b3@2", "verify:INC-1@2", "close:INC-1@2"
export type Waiting = { incident_id: string; reason: string };
export type Plan = { strategy: "zone_aware" | "rank_only" | "fcfs"; proposals: Proposal[]; waiting: Waiting[];
  coverage: { zones_needing: string[]; zones_reached: string[] } };
export type PlanChange = { at: number; cause: string; before: { id: string; text: string }[]; after: { id: string; text: string }[] };
export type AuditEntry = { at: number; wall_time: string;
  action: "approved" | "rejected" | "assigned" | "placed" | "linked" | "replied" | "closed" | "released";
  target: string; incident_revision: number | null; evidence_ids: string[]; note: string | null };
export type LoadedData = { gazetteer: Place[]; scenario: RawReport[]; resources: Resource[]; gauges: Gauge[];
  sampleReplies: { place_id: string; replies: string[] }[] };
```

- `src/config.ts`: `export const CONFIG` with `STEP_MIN 2`, `STEP_REAL_MS 2000`, `SCENARIO_END_MIN 44`, `GPS_SNAP_KM 0.4`, `FAR_KM 1`, `MERGE_RADIUS_KM 0.4`, `MERGE_WINDOW_MIN 90`, `SIM_MERGE 0.82`, `SIM_DIFFERENT 0.62`, `COPY_JACCARD 0.8`, `LEXICAL_MERGE 0.5`, `RECONCILE_CONTEXT 4`, `LATE_MIN 10`, `LINKED_REPLY_MIN 30`, `WATER_CONFLICT_MIN 20`, `WATER_CONFLICT_STEPS 2`, `HEADCOUNT_RATIO 1.5`, `EVIDENCE { direct: 25, location: 20, time: 15, detail: 15, support: 25 }`, `TIER_STRONG 60`, `TIER_MODERATE 35`, `WATER_POINTS { none: 0, ankle: 5, knee: 12, waist: 22, chest: 32, roof: 40, unknown: 15 }`, `NEED_POINTS { rescue: 25, medical: 25, evacuation: 15, supplies: 5, info: 0, all_clear: 0 }`, `DEFAULT_PEOPLE 4`, `PEOPLE_MAX 20`, `VULNERABLE 15`, `WAIT_EVERY_MIN 5`, `WAIT_MAX 10`, `BAND_CRITICAL 70`, `BAND_HIGH 45`, `SPEED_KMH { boat: 8, team: 15 }`, `BOAT_WATER_STEP 3`, `UNDERSTAND_BATCH 8`, `MAX_TEXT 500`, `MAX_TYPED_PER_SESSION 15`, `MAX_SESSIONS 40`, `SESSION_TTL_MS 1800000`, `PROMPT_VERSION 1`, `ASK_BACK_FALLBACK "Please share your area and the nearest landmark."`, `MODELS` (from `GEMINI_MODELS`, default `gemini-4-hydrogen,gemini-3.5-flash-lite,gemini-3.1-flash-lite`), `EMBED_MODEL "gemini-embedding-001"`, `EMBED_DIMS 768`, `MAX_CALLS_PER_MIN` (env, default 8), `CACHE_FILE "data/ai-cache.json"`. Also `export function cacheNs(task: string): string` returning `` `${task}:v${CONFIG.PROMPT_VERSION}:${CONFIG.MODELS[0]}` ``.
- `src/geo.ts`: `haversineKm(a, b): number`, `etaMinutes(km: number, kind: "boat" | "team"): number`, `nearestPlace(p, places: Place[], maxKm: number): Place | null`.
- `src/data.ts`: `loadData(): LoadedData` (Zod-validated, throws on a bad file), `gaugeLevelAt(gauges: Gauge[], zone: string, now: number): WaterLevel | null`.
- `tests/helpers/fixtures.ts`: places `P1` (17.3700, 78.5000, zone `Z1`, landmark, name `"Lane 4"`, aliases `["lane 4", "bus stop"]`), `P2` (17.3710, 78.5000, `Z1`, landmark, `"Lane 5"`, `["lane 5"]`), `P3` (17.4000, 78.5000, `Z2`, landmark, `"Depot"`, `["depot", "bus stop"]`), `PL` (17.3800, 78.5200, `Z1`, locality, `"Oldtown"`, `["oldtown"]`). Builders `raw(o)`, `parsed(o)`, `pair(rawO, parsedO?)`, `link(o)`, `incident(o)`, `resource(o)`, each taking a partial with a required id. Defaults: raw → `call`, sender `"s-" + id`, text `"t"`, `sent_at 0`, `received_at = sent_at`. parsed → `parsed`, `ai_source "live"`, `en`, summary `"summary"`, need `rescue`, every optional claim null or false, place `P1`, `location_text "lane 4"`, `location_source "text"`, `location_confidence "exact"`, no flags. link → decision `linked`, incident `INC-1`, relation `independent`, source `live`, other fields null. incident → revision 1, place `P1`, zone `Z1`, need `rescue`, water `chest`, people `{ supported: { min: 8, max: 8 }, disputed: [] }`, resolution `none`, `evidence_best 60`, tier `strong`, urgency 80, band `critical`, outstanding 8, empty lists. resource → boat, capacity 8, at P1, zone `Z1`, `available_from 0`, `available`.

- [ ] **Step 1: Create the project.** Run `npm init -y`, `npm install @google/genai express zod leaflet`, `npm install -D typescript @types/node @types/express`. In `package.json` set `"type": "module"`, `"engines": { "node": ">=24" }` and scripts `"start": "node --env-file-if-exists=.env src/server.ts"`, `"test": "node --test \"tests/**/*.test.ts\""`, `"check": "tsc --noEmit"`, `"smoke": "node --env-file-if-exists=.env scripts/smoke-gemini.ts"`, `"warm-cache": "node --env-file-if-exists=.env scripts/warm-cache.ts"`, `"eval": "node --env-file-if-exists=.env scripts/eval.ts"`. `tsconfig.json` options: `target es2023`, `module nodenext`, `strict`, `noEmit`, `allowImportingTsExtensions`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `skipLibCheck`, `types ["node"]`; include `src`, `tests`, `scripts`. `.gitignore`: `node_modules`, `.env`. `.env.example`: `GEMINI_API_KEY=`, `GEMINI_MODELS=`, `MAX_CALLS_PER_MIN=8`, `AI_CACHE_WRITE=0`.

- [ ] **Step 2: Write the failing tests**

```ts
// tests/data.test.ts
test("scenario holds the 24 scripted reports", () => {
  const d = loadData();
  assert.equal(d.scenario.length, 24);
  assert.deepEqual(d.scenario.map((r) => r.id).sort(), Array.from({ length: 24 }, (_, i) => "r" + String(i + 1).padStart(3, "0")));
  assert.ok(d.scenario.every((r) => r.received_at >= r.sent_at));
  const at = (id: string) => { const r = d.scenario.find((x) => x.id === id)!; return [r.sent_at, r.received_at]; };
  assert.deepEqual([at("r001"), at("r002"), at("r009"), at("r010")], [[18, 18], [20, 20], [30, 30], [5, 35]]);
  const forwards = ["r003", "r012", "r013", "r014", "r015"].map((id) => d.scenario.find((r) => r.id === id)!);
  assert.equal(new Set(forwards.map((r) => r.sender_id)).size, 5);
  assert.ok(d.scenario.find((r) => r.id === "r005")!.gps && d.scenario.find((r) => r.id === "r020")!.gps);
});
test("gazetteer, resources, gauges and sample replies match the design", () => {
  const d = loadData();
  assert.ok(d.gazetteer.length >= 16);
  for (const id of ["moosarambagh-lane4", "moosarambagh-lane5", "sai-residency", "shanti-home", "chaderghat-huts",
    "malakpet-depot", "amberpet-school", "amberpet"]) assert.ok(d.gazetteer.some((p) => p.id === id), id);
  assert.equal(d.gazetteer.find((p) => p.id === "amberpet")!.kind, "locality");
  const landmarks = d.gazetteer.filter((p) => p.kind === "landmark");
  for (const loc of d.gazetteer.filter((p) => p.kind === "locality"))
    assert.ok(landmarks.every((l) => haversineKm(loc, l) >= 0.5), loc.id);
  assert.equal(d.resources.filter((r) => r.kind === "boat" && r.capacity === 8).length, 3);
  assert.equal(d.resources.filter((r) => r.kind === "team" && r.capacity === 15).length, 2);
  assert.deepEqual(d.resources.filter((r) => r.available_from > 0).map((r) => [r.id, r.available_from]), [["boat-3", 28]]);
  assert.equal(gaugeLevelAt(d.gauges, "Malakpet", 20), null);
  assert.equal(gaugeLevelAt(d.gauges, "Amberpet", 20), "ankle");
  assert.equal(d.sampleReplies.find((s) => s.place_id === "moosarambagh-lane4")!.replies.length, 2);
});
// tests/geo.test.ts
test("distance, travel time and nearest place", () => {
  const km = haversineKm({ lat: 17.37, lng: 78.5 }, { lat: 17.38, lng: 78.5 });
  assert.ok(km > 1.10 && km < 1.12);
  assert.deepEqual([etaMinutes(2, "boat"), etaMinutes(2, "team")], [15, 8]);
  assert.equal(nearestPlace({ lat: 17.3711, lng: 78.5 }, [P1, P2, P3], 0.4)?.id, "P2");
  assert.equal(nearestPlace({ lat: 17.5, lng: 78.5 }, [P1, P2, P3], 0.4), null);
});
```

- [ ] **Step 3: Run to see them fail.** Run: `npm test`. Expected: FAIL, modules not found.

- [ ] **Step 4: Write the code and data.** Data follows spec section 8 exactly: the 24 reports with the ids, times, channels, senders and wording in its table; resource ids `boat-1`, `boat-2`, `boat-3`, `team-1`, `team-2`; two sample replies for `moosarambagh-lane4`. Zone centres to start from: Chaderghat 17.376, 78.490; Malakpet 17.373, 78.500; Moosarambagh 17.370, 78.514; Amberpet 17.390, 78.516. Depot A at 17.378, 78.494; Depot B at 17.388, 78.512. `moosarambagh-lane5` is about 0.15 km from `moosarambagh-lane4`; `sai-residency` and every other landmark pair are at least 0.5 km apart. Give each place generous aliases, including the spellings used in the scenario texts ("lane number 4", "old age home", "bus depot"). Gauges: Chaderghat knee from 0, waist from 20; Malakpet waist from 0, offline from 10; Moosarambagh waist from 0, chest from 10, knee from 28; Amberpet ankle throughout.

- [ ] **Step 5: Run to see them pass.** Run: `npm test` then `npm run check`. Expected: PASS, no type errors.

- [ ] **Step 6: Commit.** `git commit -m "scaffold project, shared types and simulated flood night"`

---

### Task 2: Gemini gateway and cache

**Files:**
- Create: `src/ai/gateway.ts`, `src/ai/cache.ts`, `scripts/smoke-gemini.ts`, `tests/helpers/fakeAi.ts`
- Test: `tests/gateway.test.ts`, `tests/cache.test.ts`

**Interfaces:**
- Consumes: `CONFIG`.
- Produces:

```ts
// src/ai/gateway.ts
export type InputPart = { type: "text"; text: string } | { type: "audio" | "image"; data: string; mime_type: string };
export type AiStats = { live_calls: number; failures: number; last_model: string | null; degraded: boolean };
export class AiUnavailableError extends Error {}
export interface AiGateway {
  generateJson<T>(req: { task: "understand" | "reconcile" | "explain"; system: string; input: string | InputPart[]; schema: z.ZodType<T> }): Promise<T>;
  embed(texts: string[]): Promise<number[][]>; // one vector per text, same order
  stats(): AiStats;
}
export type GeminiSdk = {
  interactions: { create(args: Record<string, unknown>): Promise<{ output_text?: string | null }> };
  models: { embedContent(args: Record<string, unknown>): Promise<{ embeddings?: { values?: number[] }[] }> };
};
export function createGeminiGateway(opts: { sdk: GeminiSdk; models: string[]; embedModel: string; embedDims: number;
  maxCallsPerMinute: number; sleep?: (ms: number) => Promise<void>; now?: () => number }): AiGateway;
export function createLiveGateway(): AiGateway; // new GoogleGenAI({}), values from CONFIG

// src/ai/cache.ts
export class ItemCache {
  hits: number;
  constructor(file: string | null, opts: { write: boolean }); // null = memory only; loads the file when it exists
  get<T>(ns: string, key: unknown): T | undefined;             // key = sha256 of JSON with sorted object keys
  set(ns: string, key: unknown, value: unknown): void;
  flush(): void;                                                // writes only when opts.write is true
}
export async function memoItems<I, O>(cache: ItemCache | null, ns: string, items: I[], keyOf: (item: I) => unknown,
  fetchMissing: (missing: I[]) => Promise<O[]>): Promise<{ value: O; source: "cache" | "live" }[]>; // aligned with items

// tests/helpers/fakeAi.ts
export class FakeAi implements AiGateway {
  jsonCalls: { task: string; input: unknown }[]; embedCalls: string[][];
  constructor(opts?: { onJson?: (task: string, input: unknown) => unknown; vectorOf?: (text: string) => number[];
    failJson?: boolean; failEmbed?: boolean });
}
```

`FakeAi.generateJson` passes `JSON.parse(input)` to `onJson` when `input` is a string, validates the result with `schema`, and throws `AiUnavailableError` when `failJson` is set. The default `vectorOf` hashes each lowercase word into a 16-number count vector. `stats()` counts successes as `live_calls` and throws as `failures`, reports `last_model "fake"`, and sets `degraded` when the most recent call threw.

- [ ] **Step 1: Write the failing tests**

```ts
// tests/cache.test.ts
test("memoItems fetches only what is missing, keeps order and labels the source", async () => {
  const cache = new ItemCache(null, { write: false });
  const seen: string[][] = [];
  const fetch = async (xs: string[]) => { seen.push(xs); return xs.map((x) => x.toUpperCase()); };
  assert.deepEqual(await memoItems(cache, "ns", ["a", "b"], (x) => x, fetch),
    [{ value: "A", source: "live" }, { value: "B", source: "live" }]);
  assert.deepEqual((await memoItems(cache, "ns", ["b", "c"], (x) => x, fetch)).map((r) => r.source), ["cache", "live"]);
  assert.deepEqual(seen, [["a", "b"], ["c"]]);
  assert.equal(cache.hits, 1);
});
test("keys ignore object key order; namespaces are separate; a failed fetch stores nothing", async () => {
  const cache = new ItemCache(null, { write: false });
  cache.set("ns", { a: 1, b: 2 }, "v");
  assert.equal(cache.get("ns", { b: 2, a: 1 }), "v");
  assert.equal(cache.get("other", { a: 1, b: 2 }), undefined);
  await assert.rejects(memoItems(cache, "ns", ["x"], (x) => x, async () => { throw new Error("down"); }));
  assert.equal(cache.get("ns", "x"), undefined);
});

// tests/gateway.test.ts
// sdk(script, { embed }) builds a GeminiSdk. interactions.create plays `script` in order: a string is returned as
// output_text, a number is thrown as an error with that `status`. Every args object is recorded in `calls`.
// models.embedContent returns embed(texts) as embeddings[].values.
// gw(s, opts) calls createGeminiGateway with sdk s, models ["m1"], embedModel "e", embedDims 768,
// maxCallsPerMinute 1000 and a no-op sleep, unless opts says otherwise.
const Out = z.object({ ok: z.boolean() });
const ask = (g: AiGateway) => g.generateJson({ task: "explain", system: "SYS", input: "IN", schema: Out });
test("generateJson sends the documented request and validates the answer", async () => {
  const s = sdk(['{"ok":true}']);
  const g = gw(s, { models: ["m1", "m2"] });
  assert.deepEqual(await ask(g), { ok: true });
  const a = s.calls[0];
  assert.deepEqual([a.model, a.system_instruction, a.store, a.input], ["m1", "SYS", false, "IN"]);
  assert.deepEqual(a.generation_config, { thinking_level: "low" });
  assert.deepEqual([a.response_format.type, a.response_format.mime_type], ["text", "application/json"]);
  assert.equal("$schema" in a.response_format.schema, false);
  assert.deepEqual(g.stats(), { live_calls: 1, failures: 0, last_model: "m1", degraded: false });
});
test("429 is retried with backoff, then the next model is tried", async () => {
  const sleeps: number[] = [];
  const s = sdk([429, 429, 429, '{"ok":true}']);
  const g = gw(s, { models: ["m1", "m2"], sleep: async (ms) => { sleeps.push(ms); } });
  await ask(g);
  assert.deepEqual(s.calls.map((c) => c.model), ["m1", "m1", "m1", "m2"]);
  assert.ok(sleeps[0] >= 1000 && sleeps[0] < 1300 && sleeps[1] >= 2000 && sleeps[1] < 2300);
  assert.equal(g.stats().last_model, "m2");
});
test("400 fails at once; bad JSON is retried once then fails; a success clears degraded", async () => {
  const s = sdk([400, '{"ok":true}']);
  const g = gw(s, { models: ["m1", "m2"] });
  await assert.rejects(ask(g), AiUnavailableError);
  assert.deepEqual([s.calls.length, g.stats().degraded, g.stats().failures], [1, true, 1]);
  await ask(g);
  assert.equal(g.stats().degraded, false);
  const s2 = sdk(["not json", '{"ok":"yes"}']);
  await assert.rejects(ask(gw(s2)), AiUnavailableError);
  assert.equal(s2.calls.length, 2);
});
test("embed returns one vector per text and rejects a short answer", async () => {
  const s = sdk([], { embed: (texts) => texts.map(() => [1, 0]) });
  assert.deepEqual(await gw(s).embed(["a", "b", "c"]), [[1, 0], [1, 0], [1, 0]]);
  assert.deepEqual(s.embedArgs[0].config, { taskType: "SEMANTIC_SIMILARITY", outputDimensionality: 768 });
  await assert.rejects(gw(sdk([], { embed: () => [[1, 0]] })).embed(["a", "b"]), AiUnavailableError);
});
test("the rate budget makes the next call wait", async () => {
  let t = 0; const sleeps: number[] = [];
  const g = gw(sdk(['{"ok":true}', '{"ok":true}', '{"ok":true}']),
    { maxCallsPerMinute: 2, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; } });
  for (let i = 0; i < 3; i++) await ask(g);
  assert.ok(sleeps.length >= 1 && t >= 60_000);
});
```

- [ ] **Step 2: Run to see them fail.** Run: `node --test tests/cache.test.ts tests/gateway.test.ts`. Expected: FAIL, modules not found.

- [ ] **Step 3: Implement both files.** Request shapes are those in spec 4.2. Rules the tests do not fully pin: `response_format.schema` is `z.toJSONSchema(schema)` with `$schema` removed. Retryable errors have `error.status` 408, 429, or 500 and above, or no numeric status: up to 3 attempts per model, sleeping 1000 ms then 2000 ms plus up to 250 ms of jitter, then the next model; `embed` has one model and the same 3 attempts. Unparseable JSON or a schema mismatch is retried once on the same model, then throws. The rate budget is a sliding 60-second window over all live requests; when it is full, sleep until the oldest request leaves it. `live_calls` counts successes; a thrown `AiUnavailableError` adds to `failures` and sets `degraded`.

- [ ] **Step 4: Run to see them pass.** Same command. Expected: PASS.

- [ ] **Step 5: Run the live capability check (needs a person).** Create a key in Google AI Studio and put it in `.env`. Write `scripts/smoke-gemini.ts` to call `createLiveGateway()` twice and print the results: `generateJson` with schema `{ language: string, people: integer }` on the text of r002, and `embed` on two short sentences (print the vector length and their cosine). Run: `npm run smoke`. Expected: `people` is 12, the vector length is 768, then `SMOKE OK`. If a call is rejected, fix the request shape from the error message before going on. Then open `aistudio.google.com/rate-limit`, note the requests-per-minute for the models in `CONFIG.MODELS`, and set `MAX_CALLS_PER_MIN` in `.env` to 80% of the lowest.

- [ ] **Step 6: Commit.** `git commit -m "add Gemini gateway with retry, fallback, rate budget and item cache"`

---

### Task 3: Read and Locate

**Files:**
- Create: `src/pipeline/understand.ts`
- Test: `tests/understand.test.ts`

**Interfaces:**
- Consumes: `AiGateway`, `ItemCache`, `memoItems`, `cacheNs`, `nearestPlace`, `haversineKm`, types, `CONFIG`.
- Produces:

```ts
export const UNDERSTAND_SYSTEM: string; // the Read and Locate instruction in spec 4.3, word for word
export type UnderstandCtx = { gazetteer: Place[]; senderLastPlace: Map<string, string> };
export function normalizeText(s: string): string; // lowercase, punctuation to spaces, single spaces, trimmed
export async function understandBatch(reports: RawReport[], ctx: UnderstandCtx, ai: AiGateway, cache: ItemCache | null): Promise<ParsedReport[]>;
```

Answer schema: `{ items: Item[] }`, `Item = { report_id: string, language: string, english_summary: string, need_type: enum NEED_TYPES, people_count: integer, vulnerable: boolean, water_level: enum [...WATER_LEVELS, "unknown"], place_id: enum [...gazetteer ids, "none"], location_text: string, firsthand: boolean, forwarded: boolean, checkable_detail: boolean, observed_minutes_ago: integer, all_clear_scope: enum ["whole_incident", "household", "unclear", "not_applicable"], ask_back: string }`. Input: `JSON.stringify({ gazetteer: [{ id, name, aliases }], reports: [{ report_id, channel, text }] })`.

- [ ] **Step 1: Write the failing tests.** `items(...)` builds full items from partials with defaults `language "en"`, `english_summary "s"`, `need_type "rescue"`, `people_count -1`, `vulnerable false`, `water_level "unknown"`, `place_id "none"`, `location_text ""`, `firsthand false`, `forwarded false`, `checkable_detail false`, `observed_minutes_ago -1`, `all_clear_scope "not_applicable"`, `ask_back ""`. `ctx()` returns `{ gazetteer: [P1, P2, P3, PL], senderLastPlace: new Map() }`. `one(item, rawO?, c?)` runs `understandBatch` on one report with a `FakeAi` returning that item and gives back the single result.

```ts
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
```

- [ ] **Step 2: Run to see them fail.** Run: `node --test tests/understand.test.ts`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement `understandBatch`.** Cache each model item with `memoItems` under `cacheNs("understand")`, keyed by `{ text, channel, places: gazetteer ids }`; a skipped report is not cached. Then locate, in this order:
  1. GPS: the nearest place within `GPS_SNAP_KM` gives source `gps`, confidence `exact`. Add `gps_conflict` when the model named a valid place more than `FAR_KM` away.
  2. Otherwise the model's `place_id`, kept only when `normalizeText(location_text)` contains the normalised name or an alias of that place. Confidence is `exact` for a landmark and `area` for a locality. When the matched alias also belongs to another place, add `ambiguous` and use `area`.
  3. Otherwise no place: source `none`, confidence `unknown`, `suggested_place_id` from `senderLastPlace`, and `ask_back` from the model or `CONFIG.ASK_BACK_FALLBACK`.

  Add `sender_elsewhere` when the sender's last place is more than `FAR_KM` from the chosen place. `observed_at` is `sent_at - observed_minutes_ago` when that value is 0 or more. A failed report has `status "failed"`, `ai_source "fallback"`, need `info`, no place, confidence `unknown`, and the raw text cut to 200 characters as its summary. Output order equals input order.

- [ ] **Step 4: Run to see them pass.** Same command. Expected: PASS.

- [ ] **Step 5: Check the scripted night against live Gemini.** Add an `understand` mode to the smoke script that runs `understandBatch` on the whole scenario and prints id, place, confidence, need, people, scope and flags. Run: `npm run smoke -- understand`. Expected: every report except r004 and r024 gets its intended place. Where one does not, add the reporter's wording to that place's aliases in `data/gazetteer.json` and rerun.

- [ ] **Step 6: Commit.** `git commit -m "add Gemini read and locate stage with code checks"`

---

### Task 4: Match and Reconcile

**Files:**
- Create: `src/pipeline/link.ts`
- Modify: `scripts/smoke-gemini.ts` (add a `similarity` mode)
- Test: `tests/link.test.ts`

**Interfaces:**
- Consumes: `AiGateway`, `ItemCache`, `memoItems`, `cacheNs`, `haversineKm`, `normalizeText`, types, `CONFIG`.
- Produces:

```ts
export const RECONCILE_SYSTEM: string; // the Reconcile instruction in spec 4.3, word for word
export function cosine(a: number[], b: number[]): number;
export function jaccard(a: string, b: string): number; // word sets of normalizeText
export async function linkReports(input: {
  fresh: ReportPair[];               // reports to link, any order
  refs: IncidentRef[];               // current incidents; not mutated
  byId: Map<string, ReportPair>;     // every known report, including fresh
  vectors: Map<string, number[]>;    // report id -> embedding; filled in for fresh reports
  places: Map<string, Place>;
  nextId: () => string;              // "INC-1", "INC-2", ...
}, ai: AiGateway, cache: ItemCache | null): Promise<Link[]>; // one per fresh report, in sent_at order
```

Reconcile answer schema: `{ relation: enum RELATIONS, related_report_id: string, basis: string }`. Input: `JSON.stringify({ new_report: { report_id, summary, text }, earlier: [{ report_id, summary, text, same_sender }] })`, where `earlier` holds up to `RECONCILE_CONTEXT` reports of the candidate incident, most similar first.

- [ ] **Step 1: Write the failing tests.** `vectorOf` maps summaries: `"A"` → `[1, 0]`, `"A95"` → `[0.95, 0.312]`, `"A70"` → `[0.7, 0.714]`, `"A30"` → `[0.3, 0.954]`. `setup()` gives one open incident `INC-1` at P1 holding `e1` (summary `"A"`, text `"three families on the terrace"`, sender `s-e1`, `sent_at 10`); `nextId` continues after it. `fake(rel, opts?)` is a `FakeAi` with that `vectorOf` whose reconcile answer is `{ relation: rel, related_report_id: "e1", basis: "same terrace" }`. `run(freshPairs, ai)` calls `linkReports` on `setup()`. `n(parsedO, rawO?)` is `pair({ id: "n", sent_at: 12, text: "people stuck upstairs", ...rawO }, parsedO)`.

```ts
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
```

`setupWith(summary)` is `setup()` with `e1`'s summary replaced, and `runOn(s, freshPairs, ai)` runs on a given setup.

- [ ] **Step 2: Run to see them fail.** Run: `node --test tests/link.test.ts`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement `linkReports` to spec 4.1 and 4.3.** Embed the summaries of fresh, placed, non-failed reports in one `ai.embed` call, cached per text under `cacheNs("embed")`. Work through fresh reports in `sent_at` order against a local copy of `refs`. For each report:
  1. Failed or no place → `unplaced`.
  2. Candidates are open incidents whose place is within `MERGE_RADIUS_KM` and whose `last_at` is within `MERGE_WINDOW_MIN`. An `all_clear` or `info` report takes the candidate at its own place if there is one, otherwise the one with the greatest `last_at`, regardless of similarity; with no candidate it is `noted`.
  3. Copy rule: `jaccard` of the raw texts at or above `COPY_JACCARD` with any report of a candidate → `linked`, relation `copy`, source `rule`.
  4. Similarity to a candidate is the highest cosine against its reports. When the embed call failed, use `jaccard` of the summaries, and treat a value at or above `LEXICAL_MERGE` as at or above `SIM_MERGE`. Below `SIM_DIFFERENT` for every candidate → `new`.
  5. Otherwise make one `generateJson` call (task `"reconcile"`) for the best candidate, cached under `cacheNs("reconcile")` by the input. Accept the answer only when `related_report_id` is in that incident and `basis` is not blank. `unrelated` → `new`; anything else → `linked` with that relation.
  6. Fallback when the answer is missing or rejected: for `all_clear`, relation `update` when the sender already has a need report in the incident, otherwise `contradiction`; for `info`, `update`; for others, at or above `SIM_MERGE` → `linked` with `update` for the same sender and `independent` otherwise; in the unclear band → `review`, a new incident of its own with `review_incident_id` set. Source is `fallback`.

- [ ] **Step 4: Run to see them pass.** Same command. Expected: PASS.

- [ ] **Step 5: Calibrate on real embeddings.** Add a `similarity` mode to the smoke script that understands r001, r002, r018, r004, r011, r005 and r006 and prints the cosine for every pair. Run: `npm run smoke -- similarity`. Expected: the pairs (r001, r002), (r005, r006) and (r004, r011) score highest. Set `SIM_DIFFERENT` to 0.03 below the lowest of those three, so each reaches Reconcile, and leave `SIM_MERGE` at 0.82 unless a non-matching pair exceeds it; if one does, set `SIM_MERGE` 0.03 above that pair.

- [ ] **Step 6: Commit.** `git commit -m "add embedding match and Gemini reconcile with rule fallback"`

---

### Task 5: Evidence, claims and urgency

**Files:**
- Create: `src/pipeline/evidence.ts`
- Test: `tests/evidence.test.ts`

**Interfaces:**
- Consumes: types, `CONFIG`.
- Produces:

```ts
export function timeOf(p: ReportPair): number; // observed_at ?? sent_at
export function evidenceGroups(reports: ReportPair[], links: Map<string, Link>): string[][];
export function scoreReport(p: ReportPair, incidentReports: ReportPair[], groups: string[][]): Evidence;
export function headcount(reports: ReportPair[], groups: string[][], scores: Map<string, number>): Incident["people"];
export function urgencyOf(i: { need_type: NeedType; water_level: WaterLevel | null; people_max: number | null; vulnerable: boolean; waited_min: number }): number;
export function bandOf(urgency: number): Incident["band"];
export function deriveIncident(ref: IncidentRef, reports: ReportPair[], links: Map<string, Link>,
  ctx: { place: Place; dispatched: Resource[]; now: number; prev: Incident | null }): { incident: Incident; evidence: Map<string, Evidence> };
```

- [ ] **Step 1: Write the failing tests.** `need(id, sender, sent, o?)` is a first-hand report with a checkable detail: `pair({ id, sender_id: sender, sent_at: sent }, { firsthand: true, checkable_detail: true, water_level: "chest", ...o })`. `clear(id, sender, sent, scope, rawO?)` is `pair({ id, sender_id: sender, sent_at: sent, ...rawO }, { need_type: "all_clear", all_clear_scope: scope })`. `links(...)` builds the map from `[report_id, relation, related?]` triples. `derive(reports, linkMap, o?)` calls `deriveIncident` on a ref with id `INC-1` holding those reports, with `place: P1`, no dispatched resources, `now` 30 and `prev: null` unless `o` says otherwise. `score(p, all, groups)` returns `scoreReport(...).score`.

```ts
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
```

- [ ] **Step 2: Run to see them fail.** Run: `node --test tests/evidence.test.ts`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement `src/pipeline/evidence.ts` to spec 5 and 6.2.** Decisions the tests do not fully pin:
  - Groups: union reports that share a sender, and a report with relation `copy` to its `related_report_id`. Order groups and their members by `timeOf`, then arrival order.
  - "Need reports" are those whose need is not `all_clear` or `info`. A failed report gets no `Evidence` and is ignored by every claim.
  - `need_type` and `water_level` come from the most recent need report that states them; `vulnerable` is true when any need report says so; `summary` is the earliest need report's summary.
  - Resolution follows the table in spec 5.5, using only all-clears whose `timeOf` is at or after the newest need report. `closed` comes from `ref.closed`. `outstanding` is 0 when the resolution is `confirmed` or `closed`.
  - Reports are ordered by `timeOf`, then `received_at`, then arrival order. A resolution dispute exists when the resolution is `claimed`, and also when a newer need report that is not a callback reply has overtaken an all-clear. A need report given as a callback reply settles it. A headcount dispute exists when `people.disputed` is not empty.
  - `waited_min` is `now - first_at` while nothing is assigned, otherwise 0.
  - The revision is `prev.revision + 1` when this differs from `prev`: `JSON.stringify([need_type, water_level, people, resolution, dispute kinds sorted, groups.length, place_id])`. Otherwise it is `prev.revision`, or 1 with no `prev`.
  - Each factor is listed with its points and maximum, including factors worth 0, with plain labels such as "Direct observation" and "Independent support".

- [ ] **Step 4: Run to see them pass.** Same command. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -m "add evidence groups, report scores, claims, resolution and urgency"`

---

### Task 6: Walking skeleton: engine, sessions, API and first console

This task reaches the 11:00 gate: type a report, see Gemini's fields, see the incident on the map.

**Files:**
- Create: `src/engine.ts`, `src/sessions.ts`, `src/server.ts`, `public/index.html`, `public/app.js`, `public/style.css`, `tests/helpers/app.ts`
- Test: `tests/engine.test.ts`, `tests/api.test.ts`, `tests/static.test.ts`

**Interfaces:**
- Consumes: Tasks 1 to 5.
- Produces:

```ts
// src/engine.ts
export type FeedItem = { raw: Omit<RawReport, "media"> & { has_media: boolean }; parsed: ParsedReport | null;
  link: Link | null; evidence: Evidence | null; late: boolean };
export type PublicState = { simulated: true; now: number; running: boolean; paused: boolean; typed_left: number;
  feed: FeedItem[]; incidents: Incident[]; unplaced: FeedItem[]; resources: Resource[];
  plan: Plan; tradeoff: string | null; questions: Question[]; changes: PlanChange[]; audit: AuditEntry[];
  places: Place[]; gauges: { zone: string; level: WaterLevel | null }[];
  sample_replies: LoadedData["sampleReplies"];
  ai: AiStats & { cache_hits: number; plan_as_of: number } };
export type Result = { ok: true } | { ok: false; code: 404 | 409 | 429; error: string };
export class Engine {
  constructor(deps: { ai: AiGateway; cache: ItemCache | null; data: LoadedData });
  inject(input: { text: string; channel?: Channel; sender_id?: string; media?: Media }): RawReport | Result;
  // id "u001"..., sent_at = received_at = now, channel "sms" and sender "u-" + id unless given; 429 Result past the typed cap
  startScenario(): void; pause(): void; resume(): void; reset(): void;
  step(): Promise<void>;
  advance(wallMs: number): void;  // starts a step when none is in flight and STEP_REAL_MS has passed since the last start
  placeReport(reportId: string, placeId: string): Result;
  linkReport(reportId: string, incidentId: string): Result;
  state(): PublicState;
}
// src/sessions.ts
export class SessionStore {
  constructor(make: () => Engine, opts?: { max?: number; ttlMs?: number; now?: () => number });
  get(id: string): Engine;  // creates on first use, refreshes last-used, drops expired sessions and the least recently used past max
  readonly size: number;
}
// src/server.ts
export function createApp(store: SessionStore): express.Express;
```

- [ ] **Step 1: Write the failing tests.** Helpers in `tests/helpers/app.ts`. `engine(ai?, opts?)` builds an `Engine` on fixture data: places P1, P2, P3, PL; boats `b1`, `b2` at P1 (`opts.boats` changes the count, `opts.resources` replaces them); a gauge for Z1; an empty scenario (`opts.scenario: true` loads four reports received at minutes 2, 4, 6, 8). The default `tagAi()` is a `FakeAi` that reads tags from the report text: `@P1` sets the place (and `location_text` to that place's name); a need word sets `need_type`; a bare number is the headcount; a water word is the level; `first`, `fwd`, `detail`, `vulnerable` set those flags; `whole`, `household`, `unclear` set the all-clear scope; `#key` picks the embedding, so texts sharing a key are similar and others are not. Its reconcile answer is `independent` on the first earlier report unless the new text holds `rel=<relation>`. Its explain answer is `{ items: [] }` unless `opts.explain` gives a reason to use for every proposal. `tagAi(opts)` also takes `failReconcile` (reconcile calls throw) and `greyKeys` (texts sharing a listed key are 0.70 similar instead of identical), and has a `fail` property that makes every call throw while it is true. `listen(app)` starts the app on port 0 and returns its URL; `api(url, sid)` returns `{ get(path), post(path, body) }` sending `x-session-id: sid`.

```ts
// tests/engine.test.ts
test("a typed report becomes a scored incident on the map", async () => {
  const e = engine(); e.inject({ text: "@P1 rescue 12 chest first detail #a" }); await e.step();
  const s = e.state();
  assert.deepEqual([s.incidents.length, s.incidents[0].place_id, s.feed[0].evidence!.score, s.feed[0].parsed!.ai_source], [1, "P1", 60, "live"]);
  assert.deepEqual([s.simulated, s.typed_left], [true, CONFIG.MAX_TYPED_PER_SESSION - 1]);
});
test("cross-language match: two reports, one incident; a nearby event stays separate", async () => {
  const e = engine();
  e.inject({ text: "@P1 rescue 12 chest first #a", sender_id: "w-11" });
  e.inject({ text: "@P1 bachao 12 chest first #a", sender_id: "c-07" });
  e.inject({ text: "@P2 rescue 3 chest first #a rel=unrelated", sender_id: "c-23" });
  await e.step();
  const s = e.state();
  assert.deepEqual(s.incidents.map((i) => i.report_ids.length).sort(), [1, 2]);
  assert.equal(s.incidents.find((i) => i.report_ids.length === 2)!.groups.length, 2);
});
test("missing location: no pin, then a linked reply places the case and shows the link", async () => {
  const e = engine();
  const first = e.inject({ text: "help water at door rescue", sender_id: "m-33" }) as RawReport; await e.step();
  assert.deepEqual([e.state().incidents.length, e.state().unplaced.length], [0, 1]);
  assert.ok(e.state().unplaced[0].parsed!.ask_back);
  const reply = e.inject({ text: "@P3 info", sender_id: "m-33" }) as RawReport; await e.step();
  const item = e.state().feed.find((f) => f.raw.id === first.id)!;
  assert.deepEqual([item.parsed!.place_id, item.parsed!.location_source, item.parsed!.linked_report_id], ["P3", "linked_reply", reply.id]);
  assert.deepEqual([e.state().unplaced.length, e.state().incidents[0].place_id], [0, "P3"]);
});
test("sender history alone never places a report; the officer can", async () => {
  const e = engine();
  e.inject({ text: "@P3 info", sender_id: "m-1" }); await e.step();
  const r = e.inject({ text: "help rescue", sender_id: "m-1" }) as RawReport;
  await e.step();
  assert.deepEqual([e.state().unplaced.length, e.state().unplaced[0].parsed!.suggested_place_id], [1, "P3"]);
  assert.deepEqual(e.placeReport(r.id, "P2"), { ok: true }); await e.step();
  assert.equal(e.state().incidents[0].place_id, "P2");
  assert.equal(e.state().audit[0].action, "placed");
  assert.equal((e.placeReport(r.id, "P2") as any).code, 409);
  assert.equal((e.placeReport("nope", "P2") as any).code, 404);
});
test("an uncertain merge waits for review and the officer can link it", async () => {
  const ai = tagAi({ failReconcile: true, greyKeys: ["#g"] }); // vectors for "#g" texts are 0.70 similar
  const e = engine(ai);
  e.inject({ text: "@P1 rescue 4 chest #g one" }); await e.step();
  const r = e.inject({ text: "@P1 rescue 4 chest #g two" }) as RawReport; await e.step();
  assert.equal(e.state().incidents.length, 2);
  assert.equal(e.state().feed.find((f) => f.raw.id === r.id)!.link!.decision, "review");
  assert.deepEqual(e.linkReport(r.id, "INC-1"), { ok: true }); await e.step();
  assert.deepEqual([e.state().incidents.length, e.state().incidents[0].report_ids.length, e.state().audit[0].action], [1, 2, "linked"]);
  assert.equal((e.linkReport(r.id, "INC-1") as any).code, 409);
});
test("Gemini down: reports are kept, labelled and the night runs on", async () => {
  const e = engine(new FakeAi({ failJson: true, failEmbed: true }));
  e.inject({ text: "@P1 rescue 12 chest" }); await e.step();
  const s = e.state();
  assert.deepEqual([s.feed[0].parsed!.status, s.feed[0].parsed!.ai_source, s.feed[0].evidence, s.incidents.length, s.ai.degraded],
    ["failed", "fallback", null, 0, true]);
});
test("off-topic text makes no incident; overlapping steps run once; a replay is identical; pause holds the clock", async () => {
  const e = engine(); e.inject({ text: "hello info" });
  await Promise.all([e.step(), e.step()]);
  assert.deepEqual([e.state().feed.length, e.state().incidents.length], [1, 0]);
  const run = async () => { const x = engine(undefined, { scenario: true }); x.startScenario();
    while (x.state().running) await x.step(); return x.state().incidents; };
  assert.deepEqual(await run(), await run());
  const p = engine(undefined, { scenario: true }); p.startScenario(); await p.step(); p.pause(); await p.step();
  assert.deepEqual([p.state().now, p.state().paused], [CONFIG.STEP_MIN, true]);
});
test("the typed cap is per session", () => {
  const e = engine();
  for (let i = 0; i < CONFIG.MAX_TYPED_PER_SESSION; i++) assert.ok("id" in e.inject({ text: "x" + i }));
  assert.equal((e.inject({ text: "one more" }) as any).code, 429);
});
// tests/api.test.ts
test("the API needs a session, validates input and isolates visitors", async () => {
  const url = await listen(createApp(new SessionStore(() => engine())));
  assert.equal((await fetch(url + "/api/state")).status, 400);
  assert.equal((await fetch(url + "/api/state", { headers: { "x-session-id": "bad id!" } })).status, 400);
  const a = api(url, "visitor-aaaa"), b = api(url, "visitor-bbbb");
  assert.equal((await a.post("/api/reports", { text: "" })).status, 400);
  assert.equal((await a.post("/api/reports", { text: "x".repeat(501) })).status, 400);
  assert.equal((await a.post("/api/reports", { text: "ok", channel: "fax" })).status, 400);
  assert.equal((await a.post("/api/reports", { text: "@P1 rescue 3 waist" })).status, 200);
  const [sa, sb] = [await (await a.get("/api/state")).json(), await (await b.get("/api/state")).json()];
  assert.deepEqual([sa.typed_left, sb.typed_left], [CONFIG.MAX_TYPED_PER_SESSION - 1, CONFIG.MAX_TYPED_PER_SESSION]);
  assert.ok(!JSON.stringify(sa).includes("data_base64"));
  assert.deepEqual(await (await fetch(url + "/healthz")).json(), { ok: true });
});
test("sessions expire and the least recently used is dropped past the cap", () => {
  let t = 0; const store = new SessionStore(() => engine(), { max: 2, ttlMs: 1000, now: () => t });
  const first = store.get("aaaaaaaa"); store.get("bbbbbbbb"); t = 10; store.get("aaaaaaaa"); store.get("cccccccc");
  assert.equal(store.size, 2);
  assert.equal(store.get("aaaaaaaa"), first);
  t = 5000; store.get("dddddddd");
  assert.equal(store.size, 1);
});
// tests/static.test.ts
test("the console and its assets are served, and app.js never uses innerHTML", async () => {
  const url = await listen(createApp(new SessionStore(() => engine())));
  const page = await fetch(url + "/");
  assert.equal(page.status, 200);
  assert.ok((await page.text()).includes('id="map"'));
  assert.equal((await (await fetch(url + "/app.js")).text()).includes("innerHTML"), false);
  assert.equal((await fetch(url + "/vendor/leaflet/leaflet.js")).status, 200);
});
```

- [ ] **Step 2: Run to see them fail.** Run: `node --test tests/engine.test.ts tests/api.test.ts tests/static.test.ts`. Expected: FAIL, modules not found.

- [ ] **Step 3: Implement `Engine`.** A step that starts while another is in flight returns at once. One step:
  1. If running and not paused, add `STEP_MIN` to `now`; stop running at `SCENARIO_END_MIN`.
  2. Take scenario reports with `received_at <= now` not yet taken, plus everything injected or re-queued.
  3. `understandBatch`. Record each placed report's sender in `senderLastPlace`.
  4. Linked replies: for each fresh placed report, an earlier unplaced report from the same sender, received within `LINKED_REPLY_MIN` before it, gets that place and its confidence, with `location_source "linked_reply"` and `linked_report_id` set, and joins this step's linking.
  5. `linkReports`, then apply: `new` and `review` add a ref; `linked` appends the report and raises `last_at`.
  6. `deriveIncident` for every ref with its previous incident and its dispatched resources. A failed step in any AI stage leaves the previous incidents and plan in place and `ai.plan_as_of` unchanged; a successful step sets `plan_as_of` to `now`.

  In this task `plan` is an empty zone-aware plan and `questions`, `changes` are empty. The feed is newest first. `unplaced` lists parsed reports with no place whose need is not `info`. `placeReport` returns 404 for an unknown report or place and 409 when the report already has a place; otherwise it sets the place with source `officer`, confidence `exact`, re-queues the report and writes an audit entry. `linkReport` returns 404 for unknown ids and 409 unless the report's link decision is `review`; otherwise it moves the report into the target incident with relation `independent` and source `rule`, removes its own incident when that is left empty, and writes an audit entry. Audit entries are newest first with `wall_time` as an ISO string.

- [ ] **Step 4: Implement `SessionStore` and `createApp`.** `createApp` uses `express.json({ limit: "6mb" })`, serves `public/` and Leaflet's `dist` folder at `/vendor/leaflet`, and answers 400 on any `/api` route whose `x-session-id` does not match `^[A-Za-z0-9-]{8,64}$`. `GET /api/state` calls `engine.advance(Date.now())` without awaiting it and returns the state. This task adds the scenario routes, `POST /api/reports` (text trimmed, 1 to `MAX_TEXT` characters, channel in `CHANNELS`, else 400), `POST /api/unplaced/:reportId/place`, `POST /api/reports/:id/link` and `GET /healthz`. A `Result` error maps to its code with `{ error }`. Run directly, the file builds one shared `createLiveGateway()` and one shared `ItemCache(CONFIG.CACHE_FILE, { write: process.env.AI_CACHE_WRITE === "1" })`, and listens on `process.env.PORT ?? 3000` on `0.0.0.0`.

- [ ] **Step 5: Build the first console.** Element ids: `clock`, `ai-status`, `btn-start`, `btn-pause`, `btn-reset`, `feed`, `map`, `decisions`, `unplaced`, `tab-evidence`, `new-report-text`, `new-report-channel`, `btn-send`. `app.js` keeps a random session id in `localStorage`, sends it on every request, polls `/api/state` every 1500 ms and redraws from that state. Map: centre 17.378, 78.503, zoom 14, OpenStreetMap tiles with "© OpenStreetMap contributors", and `filter: invert(1) hue-rotate(180deg) brightness(0.9)` on `.leaflet-tile-pane`. Incident circle: radius `8 + min(people.supported?.max ?? 4, 20)` pixels; colour `#d64545` critical, `#e08a1e` high, `#c9b037` moderate, `#8a8a8a` when confirmed or closed; fill opacity `0.25 + 0.6 × evidence_best ÷ 100`. Feed items show channel, time, original text, English summary, the score or "pending", and tags for late, review and the AI source. Clicking a feed item or circle fills `tab-evidence` with the trace in spec 4.5. The Needs location tray shows the ask-back question, a "Use suggestion" button when a suggested place exists, a place picker and a Set button. `ai-status` reads "Gemini: N live, M cached, model X", adds "AI degraded, plan as of 00:MM" when degraded, and the page shows "Simulation" beside the title.

- [ ] **Step 6: Run to see them pass, then check by hand.** Run: `npm test` and `npm run check`. Expected: PASS. Then `npm start`, open `http://localhost:3000` and press Start. Expected: the feed fills; r001 and r002 share one circle near Moosarambagh; r018 has its own; r003 and its four forwards share one incident with score 0; r004 sits in Needs location until r007 arrives; typing `<img src=x onerror=alert(1)>` shows that text and no alert; a typed Telugu message raises the live counter.

- [ ] **Step 7: Commit.** `git commit -m "add engine, visitor sessions, API and first console"`

---

### Task 7: Planner

**Files:**
- Create: `src/pipeline/plan.ts`
- Modify: `tests/helpers/fixtures.ts`
- Test: `tests/plan.test.ts`

**Interfaces:**
- Consumes: `Incident`, `Resource`, `Place`, `Plan`, `Proposal`; `haversineKm`, `etaMinutes`; `CONFIG`.
- Produces:

```ts
export type PlanInput = { incidents: Incident[]; resources: Resource[]; places: Map<string, Place>; now: number;
  excluded: Set<string>; strategy: Plan["strategy"] }; // excluded holds base keys such as "respond:INC-1:b3"
export function proposalId(kind: Proposal["kind"], inc: Incident, resourceId: string | null): string;
export function baseKey(id: string): string;        // the id without "@<revision>"
export function ruleReason(p: Proposal, inc: Incident, res: Resource | null, place: Place): string;
export function buildPlan(input: PlanInput): Plan;  // respond and close proposals, waiting list, coverage
export function tradeoff(zoneAware: Plan, rankOnly: Plan, incidents: Map<string, Incident>, places: Map<string, Place>): string | null;
```

- [ ] **Step 1: Write the failing tests.** `plan(incidents, resources, o?)` calls `buildPlan` with places P1, P2, P3, PL, `now` 30, nothing excluded and strategy `zone_aware` unless `o` says otherwise. `served(p)` is the sorted incident ids of its respond proposals. `boats(n)` is `n` free boats `b1..bn` at P1. The page 6 cases: `A`, `B`, `C` at P1, P2, PL (zone Z1) with urgency 92, 89, 87, and `D` at P3 (zone Z2) with urgency 85, all critical with outstanding 8. These, `places` (a Map of the four fixture places) and `byId(list)` are exported from `tests/helpers/fixtures.ts` for later tasks.

```ts
test("page 6: the zone-aware plan reaches both zones; rank only leaves one out", () => {
  const z = plan([A, B, C, D], boats(3)), r = plan([A, B, C, D], boats(3), { strategy: "rank_only" });
  assert.deepEqual([served(z), z.waiting.map((w) => w.incident_id), z.coverage.zones_reached.sort()], [["A", "B", "D"], ["C"], ["Z1", "Z2"]]);
  assert.deepEqual([served(r), r.waiting.map((w) => w.incident_id), r.coverage.zones_reached], [["A", "B", "C"], ["D"], ["Z1"]]);
  assert.equal(z.waiting[0].reason, "No suitable resource free");
  const line = tradeoff(z, r, byId([A, B, C, D]), places)!;
  assert.match(line, /2 of 2 zones/); assert.match(line, /Oldtown/);
  assert.equal(tradeoff(z, z, byId([A, B, C, D]), places), null);
});
test("page 6 exception: a lower band waits and the reason says so", () => {
  const lower = { ...D, urgency: 60, band: "high" as const };
  const z = plan([A, B, C, lower], boats(3));
  assert.deepEqual([served(z), z.waiting], [["A", "B", "C"], [{ incident_id: "D", reason: "Lower band than the cases served" }]]);
  assert.deepEqual([z.coverage.zones_needing.sort(), z.coverage.zones_reached], [["Z1", "Z2"], ["Z1"]]);
});
test("coverage first: one large incident cannot take every boat", () => {
  const X = incident({ id: "X", urgency: 90, people: { supported: { min: 20, max: 20 }, disputed: [] }, outstanding: 20 });
  const Y = incident({ id: "Y", place_id: "P3", zone: "Z2", urgency: 50, band: "high", outstanding: 6 });
  const z = plan([X, Y], boats(2));
  assert.deepEqual([served(z), z.waiting], [["X", "Y"], [{ incident_id: "X", reason: "12 people still without a seat" }]]);
  assert.deepEqual(plan([X], boats(2)).proposals.map((p) => p.incident_id), ["X", "X"]);
});
test("weak evidence is planned last and marked", () => {
  const W = incident({ id: "W", urgency: 90, evidence_best: 0, evidence_tier: "weak" });
  const S = incident({ id: "S", place_id: "P3", zone: "Z2", urgency: 50, band: "high" });
  const one = plan([W, S], boats(1));
  assert.deepEqual([served(one), one.waiting], [["S"], [{ incident_id: "W", reason: "Held until verified" }]]);
  const two = plan([W, S], boats(2));
  assert.deepEqual(two.proposals.map((p) => p.incident_id), ["S", "W"]);
  assert.match(two.proposals[1].reason, /unverified/i);
});
test("feasibility: suitable type, nearest first, availability time, locked assignments, exclusions", () => {
  const team = resource({ id: "t1", kind: "team", capacity: 15 });
  const shallow = incident({ id: "S", water_level: "knee" });
  assert.equal(plan([A], [team, ...boats(1)]).proposals[0].resource_id, "b1");
  assert.equal(plan([shallow], [team, ...boats(1)]).proposals[0].resource_id, "t1");
  assert.equal(plan([shallow], boats(1)).proposals[0].resource_id, "b1");
  const far = resource({ id: "far", lat: 17.4, lng: 78.5 });
  const near = plan([incident({ id: "N", place_id: "P2" })], [far, ...boats(1)]).proposals[0];
  assert.deepEqual([near.id, near.resource_id, near.eta_min, near.incident_revision], ["respond:N:b1@1", "b1", 1, 1]);
  const later = resource({ id: "b9", available_from: 40 });
  assert.deepEqual([plan([A], [later]).proposals.length, plan([A], [later], { now: 40 }).proposals.length], [0, 1]);
  const gone = resource({ id: "g", status: "dispatched", incident_id: "K" });
  assert.deepEqual(plan([incident({ id: "K", outstanding: 0, assigned: ["g"] }), A], [gone, ...boats(1)]).proposals.map((p) => p.incident_id), ["A"]);
  assert.equal(plan([A], boats(2), { excluded: new Set(["respond:A:b1"]) }).proposals[0].resource_id, "b2");
});
test("resolution: confirmed asks to close, closed and info are left alone, claimed is still planned", () => {
  const conf = plan([incident({ id: "C1", resolution: "confirmed", outstanding: 0 })], boats(1));
  assert.deepEqual(conf.proposals.map((p) => [p.id, p.kind, p.resource_id]), [["close:C1@1", "close", null]]);
  assert.deepEqual(plan([incident({ id: "C2", resolution: "closed", outstanding: 0 }), incident({ id: "I", need_type: "info" })], boats(1)).proposals, []);
  assert.deepEqual(served(plan([incident({ id: "C3", resolution: "claimed" })], boats(1))), ["C3"]);
});
test("first come first served ignores bands; no resource is ever proposed twice", () => {
  const early = { ...D, urgency: 50, band: "high" as const, first_at: 1 }, late = { ...A, first_at: 9 };
  assert.deepEqual(plan([late, early], boats(1), { strategy: "fcfs" }).proposals[0].incident_id, "D");
  const all = plan([A, B, C, D], boats(3)).proposals.map((p) => p.resource_id);
  assert.equal(new Set(all).size, all.length);
  assert.deepEqual([baseKey("respond:A:b1@7"), proposalId("verify", A, null)], ["respond:A:b1", "verify:A@1"]);
});
```

- [ ] **Step 2: Run to see them fail.** Run: `node --test tests/plan.test.ts`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement `buildPlan` to spec 6.1, 6.3 and 6.4.**

```text
eligible  = place known, need not info, resolution none or claimed, outstanding > 0
free      = status available and available_from <= now
suitable  = water step >= BOAT_WATER_STEP: boats only; otherwise teams first, then boats
zoneServed(z) = a resource is dispatched to an open incident in z, or proposed for z in this plan

pass 1 (first resource): strong and moderate incidents, band by band from critical down.
  within a band pick the next incident by:
    zone_aware: zone not yet served, then urgency desc, outstanding desc, eta asc, first_at asc
    rank_only:  urgency desc, outstanding desc, eta asc, first_at asc
  give it the nearest suitable free resource whose base key is not excluded; each incident gets at most one here
pass 2 (top-up): the same incidents with outstanding > 0, band by band, outstanding desc, then urgency desc
pass 3 (unverified): weak incidents in the critical and high bands, urgency desc, one resource each

fcfs: every eligible incident in first_at order, each filled before the next, with no bands, tiers or zones
```

Each respond proposal reduces that incident's outstanding by the resource's capacity. A `confirmed` incident gets one `close` proposal. Proposals carry `evidence_ids` (the incident's report ids), `reason` from `ruleReason`, `reason_source "rule"` and `question_id null`. Waiting reasons, exactly: `"Held until verified"` for a weak incident given nothing; `"Lower band than the cases served"` for an incident given nothing when every suitable resource went to a higher band; `"No suitable resource free"` for any other incident given nothing; `"<N> people still without a seat"` for an incident given something with need left. `zones_needing` lists zones holding an eligible strong or moderate incident in the critical or high band; `zones_reached` lists zones that are served. `ruleReason` writes one sentence from the facts, and for a pass 3 proposal it starts with "Unverified: verify first." `tradeoff` returns null when both plans serve the same incidents; otherwise one sentence in the form of spec 6.4, naming places.

- [ ] **Step 4: Run to see them pass.** Same command. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -m "add coverage-first planner with zone preference and trade-off"`

---

### Task 8: Officer actions and revision-checked approval

**Files:**
- Modify: `src/engine.ts`, `src/server.ts`, `public/index.html`, `public/app.js`, `public/style.css`
- Test: `tests/engine.test.ts`, `tests/api.test.ts`

**Interfaces:**
- Consumes: `buildPlan`, `tradeoff`, `baseKey` (Task 7).
- Produces, on `Engine`:

```ts
approve(id: string): Result;                                         // 409 when superseded, repeated, or the resource is not free
reject(id: string, note?: string): Result;
assign(resourceId: string, incidentId: string, note: string): Result; // hand assignment, feasibility rechecked
exportAudit(): AuditEntry[];
```

Routes: `POST /api/proposals/:id/approve`, `POST /api/proposals/:id/reject` (`{ note }`), `POST /api/assign` (`{ resource_id, incident_id, note }`), `GET /api/audit/export`.

- [ ] **Step 1: Write the failing tests**

```ts
test("nothing is dispatched without approval; approve dispatches once", async () => {
  const e = engine(); e.inject({ text: "@P1 rescue 8 chest first detail #a" }); await e.step();
  assert.ok(e.state().resources.every((r) => r.status === "available"));
  const p = e.state().plan.proposals[0];
  assert.deepEqual(e.approve(p.id), { ok: true });
  const s = e.state();
  assert.deepEqual([s.resources.filter((r) => r.status === "dispatched").length, s.incidents[0].assigned, s.incidents[0].outstanding], [1, [p.resource_id], 0]);
  assert.deepEqual([s.audit[0].action, s.audit[0].target, s.audit[0].incident_revision, s.audit[0].evidence_ids.length], ["approved", p.id, 1, 1]);
  assert.equal((e.approve(p.id) as any).code, 409);
  assert.equal((e.approve("respond:INC-9:b1@1") as any).code, 404);
});
test("stale approval: a superseded proposal is refused and changes nothing", async () => {
  const e = engine(); e.inject({ text: "@P1 rescue 8 chest first detail #a", sender_id: "s1" }); await e.step();
  const old = e.state().plan.proposals[0].id;
  e.inject({ text: "@P1 bachao 8 chest first detail #a", sender_id: "s2" }); await e.step(); // a new witness: revision 2
  const fresh = e.state().plan.proposals[0].id;
  assert.notEqual(old, fresh);
  assert.equal((e.approve(old) as any).code, 409);
  assert.ok(e.state().resources.every((r) => r.status === "available"));
  assert.deepEqual(e.approve(fresh), { ok: true });
});
test("a double click succeeds once", async () => {
  const e = engine(); e.inject({ text: "@P1 rescue 8 chest first detail #a" }); await e.step();
  const id = e.state().plan.proposals[0].id;
  const results = [e.approve(id), e.approve(id)];
  assert.deepEqual(results.map((r) => r.ok), [true, false]);
  assert.equal(e.state().resources.filter((r) => r.status === "dispatched").length, 1);
});
test("a rejected pairing stays away until the evidence changes", async () => {
  const e = engine(undefined, { boats: 1 }); e.inject({ text: "@P1 rescue 8 chest first detail #a", sender_id: "s1" }); await e.step();
  const id = e.state().plan.proposals[0].id;
  assert.deepEqual(e.reject(id, "road blocked"), { ok: true });
  await e.step();
  assert.deepEqual([e.state().plan.proposals.length, e.state().audit[0].note], [0, "road blocked"]);
  e.inject({ text: "@P1 bachao 8 chest first detail #a", sender_id: "s2" }); await e.step();
  assert.equal(e.state().plan.proposals.length, 1);
});
test("hand assignment is feasibility-checked and recorded", async () => {
  const team = resource({ id: "t1", kind: "team", capacity: 15 });
  const e = engine(undefined, { resources: [team, resource({ id: "b1" })] });
  e.inject({ text: "@P1 rescue 8 chest first detail #a" }); await e.step();
  assert.equal((e.assign("t1", "INC-1", "try team") as any).code, 409); // chest-deep water needs a boat
  assert.equal((e.assign("zz", "INC-1", "") as any).code, 404);
  assert.deepEqual(e.assign("b1", "INC-1", "officer choice"), { ok: true });
  assert.deepEqual([e.state().audit[0].action, e.state().audit[0].note], ["assigned", "officer choice"]);
  assert.equal((e.assign("b1", "INC-1", "again") as any).code, 409);
});
test("approved assignments stay locked and plan changes are recorded", async () => {
  const e = engine(undefined, { boats: 1 }); e.inject({ text: "@P3 rescue 8 waist first detail #y" }); await e.step();
  e.approve(e.state().plan.proposals[0].id);
  e.inject({ text: "@P1 rescue 20 roof first detail vulnerable #x" }); await e.step();
  const s = e.state();
  assert.equal(s.resources[0].incident_id, s.incidents.find((i) => i.place_id === "P3")!.id);
  assert.equal(s.plan.waiting[0].reason, "No suitable resource free");
  assert.ok(s.changes.length >= 1 && s.changes[0].before.length !== undefined);
  assert.equal(s.tradeoff, null);
});
test("the API maps officer actions to status codes and exports the audit log", async () => {
  const a = api(await listen(createApp(new SessionStore(() => engine()))), "visitor-aaaa");
  await a.post("/api/reports", { text: "@P1 rescue 8 chest first detail #a" });
  let s: any; do { await new Promise((r) => setTimeout(r, 20)); s = await (await a.get("/api/state")).json(); } while (s.plan.proposals.length === 0);
  const id = encodeURIComponent(s.plan.proposals[0].id);
  assert.equal((await a.post(`/api/proposals/${id}/approve`, {})).status, 200);
  assert.equal((await a.post(`/api/proposals/${id}/approve`, {})).status, 409);
  assert.equal((await a.post("/api/assign", { resource_id: "zz", incident_id: "INC-1", note: "" })).status, 404);
  const log = await (await a.get("/api/audit/export")).json();
  assert.equal(log[0].action, "approved");
  assert.match(log[0].wall_time, /^\d{4}-\d\d-\d\dT/);
});
```

- [ ] **Step 2: Run to see them fail.** Run: `node --test tests/engine.test.ts tests/api.test.ts`. Expected: FAIL on the new tests.

- [ ] **Step 3: Implement.** At the end of each step and after each officer action, the engine builds the `zone_aware` plan and the `rank_only` plan and stores `tradeoff`. `excluded` holds each rejected base key whose stored revision equals its incident's current revision. `approve`: a pending id is applied; an id whose base key matches a pending or already-approved proposal returns 409; a respond whose resource is not free returns 409; anything else returns 404. A respond approval marks the resource dispatched to the incident. `assign` returns 404 for unknown ids and 409 when the resource is not free, the incident is not eligible, or the resource is unsuitable. Every action writes an audit entry, re-derives the incidents and recomputes the plan at once. When the list of pending proposal ids differs before and after a recompute, push a `PlanChange` with the cause (`"new report r010"`, `"officer approved respond:INC-1:b1@1"`, and so on) and each side as `{ id, text }`, where text is "kind, place name, resource name: reason"; keep the newest five. The console gains the Respond queue (resource, place, travel time, reason with its source tag, Approve, Reject with a note), the waiting list with reasons, the trade-off line, a hand-assign row (resource picker, incident picker, note, Assign), and tabs for Proposal changes (before and after side by side), Resource status, and Audit log with an Export button that downloads `/api/audit/export`.

- [ ] **Step 4: Run to see them pass, then check by hand.** Run: `npm test` and `npm run check`. Expected: PASS. In the browser: approve a card and watch the resource marker change; the same card is gone on the next poll; Export downloads a JSON file.

- [ ] **Step 5: Commit.** `git commit -m "add officer actions with revision-checked approval, audit and plan changes"`

---

### Task 9: Verify loop: questions, replies and closing

**Files:**
- Modify: `src/pipeline/plan.ts`, `src/engine.ts`, `src/server.ts`, `public/app.js`
- Test: `tests/plan.test.ts`, `tests/engine.test.ts`

**Interfaces:**
- Consumes: `buildPlan`, `PlanInput`, `Question`.
- Produces:

```ts
// src/pipeline/plan.ts
export function verifyCandidates(incidents: Incident[]): { incident_id: string; about: Question["about"] }[];
export function questionImpact(input: PlanInput, incidentId: string): { if_confirmed: string; if_resolved: string; changes_plan: boolean };
export function ruleQuestion(inc: Incident, place: Place, about: Question["about"]): string; // English
// src/engine.ts
reply(questionId: string, text: string): Result; // 404 unknown, 409 unless the question is approved and unanswered
```

Route: `POST /api/questions/:id/reply` (`{ text }`, 1 to `MAX_TEXT` characters).

- [ ] **Step 1: Write the failing tests**

```ts
// tests/plan.test.ts
test("which incidents get a question, and about what", () => {
  const disputed = incident({ id: "R", resolution: "claimed", disputes: [{ kind: "resolution", supporting: [], conflicting: [], note: "" }] });
  const counts = incident({ id: "H", people: { supported: { min: 12, max: 14 }, disputed: [150] }, disputes: [{ kind: "headcount", supporting: [], conflicting: [], note: "" }] });
  const rumour = incident({ id: "W", evidence_best: 0, evidence_tier: "weak" });
  const quietRumour = incident({ id: "Q", evidence_best: 0, evidence_tier: "weak", urgency: 30, band: "moderate" });
  assert.deepEqual(verifyCandidates([disputed, counts, rumour, quietRumour, A]),
    [{ incident_id: "R", about: "resolution" }, { incident_id: "H", about: "headcount" }, { incident_id: "W", about: "existence" }]);
});
test("page 7: the answer about Lane 4 decides where the free boat goes", () => {
  const lane = incident({ id: "A", urgency: 84, resolution: "claimed", people: { supported: { min: 12, max: 12 }, disputed: [] }, outstanding: 12 });
  const depot = incident({ id: "B", place_id: "P3", zone: "Z2", urgency: 60, band: "high", water_level: "waist" });
  const input = { incidents: [lane, depot], resources: boats(1), places, now: 30, excluded: new Set<string>(), strategy: "zone_aware" as const };
  assert.deepEqual(buildPlan(input).proposals.map((p) => p.incident_id), ["A"]);
  const impact = questionImpact(input, "A");
  assert.equal(impact.changes_plan, true);
  assert.match(impact.if_confirmed, /Lane 4/); assert.match(impact.if_resolved, /Depot/);
  assert.equal(questionImpact({ ...input, resources: boats(3) }, "A").changes_plan, false);
  assert.match(ruleQuestion(lane, P1, "resolution"), /Lane 4.*how many people.*still need help/i);
});
// tests/engine.test.ts — page7() builds the situation: three boats, two early incidents ("@P2 rescue 8 chest first detail #e1"
// and "@PL rescue 8 chest first detail #e2") whose proposals are approved,
// then A ("@P1 rescue 12 chest first detail vulnerable #a", sender c-07) and B ("@P3 evacuation 8 waist first detail #b"),
// then a stranger's all-clear ("@P1 all_clear unclear #a rel=contradiction", sender c-41), each followed by a step.
// A_ID(s) and B_ID(s) return the ids of the incidents at P1 and P3.
test("page 7: the question is raised, ranked first and shows both outcomes", async () => {
  const e = await page7();
  const s = e.state(), q = s.questions[0];
  assert.deepEqual([q.incident_id, q.about, q.state, q.changes_plan, q.ask_report_id], [A_ID(s), "resolution", "proposed", true, s.incidents.find((i) => i.id === A_ID(s))!.report_ids[0]]);
  assert.ok(s.plan.proposals.some((p) => p.kind === "verify" && p.question_id === q.id));
  assert.equal(s.plan.proposals.find((p) => p.kind === "respond")!.incident_id, A_ID(s));
  assert.equal((e.reply(q.id, "all safe") as any).code, 409); // not approved yet
});
test("page 7: 'all safe' moves the boat to the depot, keeps committed boats locked, and asks to close", async () => {
  const e = await page7(); const before = e.state();
  const locked = before.resources.filter((r) => r.status === "dispatched").map((r) => [r.id, r.incident_id]);
  e.approve(before.plan.proposals.find((p) => p.kind === "verify")!.id);
  assert.deepEqual(e.reply(before.questions[0].id, "@P1 all_clear whole"), { ok: true });
  await e.step();
  const s = e.state(), a = s.incidents.find((i) => i.id === A_ID(s))!;
  assert.deepEqual([a.resolution, s.questions[0].state], ["confirmed", "answered"]);
  assert.equal(s.plan.proposals.find((p) => p.kind === "respond")!.incident_id, B_ID(s));
  assert.deepEqual(s.resources.filter((r) => r.status === "dispatched").map((r) => [r.id, r.incident_id]), locked);
  assert.match(s.changes[0].cause, /reply/i);
  const close = s.plan.proposals.find((p) => p.kind === "close")!;
  assert.deepEqual(e.approve(close.id), { ok: true });
  assert.deepEqual([e.state().incidents.find((i) => i.id === a.id)!.resolution, e.state().audit[0].action], ["closed", "closed"]);
});
test("page 7: 'still 12' keeps Lane 4 first and settles the dispute", async () => {
  const e = await page7(); const q = e.state().questions[0];
  e.approve(e.state().plan.proposals.find((p) => p.kind === "verify")!.id);
  e.reply(q.id, "@P1 rescue 12 chest first"); await e.step();
  const s = e.state(), a = s.incidents.find((i) => i.id === A_ID(s))!;
  assert.deepEqual([a.resolution, a.people.supported, a.disputes.filter((d) => d.kind === "resolution").length], ["none", { min: 12, max: 12 }, 0]);
  assert.equal(s.plan.proposals.find((p) => p.kind === "respond")!.incident_id, a.id);
});
test("an ambiguous reply keeps the case open and does not raise the same question again", async () => {
  const e = await page7(); const q = e.state().questions[0];
  e.approve(e.state().plan.proposals.find((p) => p.kind === "verify")!.id);
  e.reply(q.id, "@P1 all_clear unclear"); await e.step();
  const s = e.state();
  assert.equal(s.incidents.find((i) => i.id === A_ID(s))!.resolution, "claimed");
  assert.deepEqual(s.questions.map((x) => x.state), ["answered"]);
  assert.equal((e.reply(q.id, "again") as any).code, 409);
  assert.equal((e.reply("Q-99", "x") as any).code, 404);
});
test("closing an incident releases its units, each with an audit entry", async () => {
  const e = engine(undefined, { boats: 1 }); e.inject({ text: "@P1 rescue 8 chest first detail #a", sender_id: "s1" }); await e.step();
  e.approve(e.state().plan.proposals[0].id);
  e.inject({ text: "@P1 all_clear whole #a rel=update", sender_id: "s1" }); await e.step();
  e.approve(e.state().plan.proposals.find((p) => p.kind === "close")!.id);
  const s = e.state();
  assert.deepEqual([s.resources[0].status, s.resources[0].incident_id], ["available", null]);
  assert.deepEqual(s.audit.slice(0, 2).map((x) => x.action).sort(), ["closed", "released"]);
});
```

- [ ] **Step 2: Run to see them fail.** Run: `node --test tests/plan.test.ts tests/engine.test.ts`. Expected: FAIL on the new tests.

- [ ] **Step 3: Implement.**
  - `verifyCandidates` follows spec 6.5: one entry per eligible incident, in input order. When several subjects apply, it picks resolution, then headcount, then existence.
  - `questionImpact` runs `buildPlan` twice. "Confirmed" replaces the incident with a copy that has resolution `none` and tier `moderate` when it was weak. "Resolved" removes it. `changes_plan` is true when any *other* incident receives a different number of resources in the two outcomes. Each outcome string lists that outcome's respond pairs as "Boat 3 to Lane 4", joined with "; ", or "No resource assigned".
  - The engine keeps at most one open question per incident, and does not raise a question for the same incident, subject and revision again once it is answered. Questions are ordered by `changes_plan`, then urgency. Each has a `verify:<incident>@<revision>` proposal with `question_id`. Question text starts as `ruleQuestion` in English in both fields; Task 10 replaces it. `ask_report_id` is the incident's earliest need report, or its earliest report when it has none; `language` is that report's language.
  - Approving a verify proposal sets the question to `approved`. `reply` creates a report with channel `call`, the sender of `ask_report_id`, and `reply_to` set, counts against the typed cap, and writes a `replied` audit entry. The plan change it leads to has the cause `"reply to <question id>"`. On the next step that report is understood, then linked straight to the question's incident (`linked`, relation `update`, source `rule`) without matching, and the question becomes `answered` with `reply_report_id`.
  - Approving a close proposal sets `ref.closed`, releases each resource dispatched to that incident and writes `closed` and one `released` entry per resource.
  - Console: the Verify queue sits above Respond. Each card shows the question in the reporter's language and in English, both outcomes, a "changes the plan" tag, and Approve. An approved question shows a reply box and, when `sample_replies` has an entry for the incident's place, one button per sample reply. A close card shows who confirmed and which units it releases.

- [ ] **Step 4: Run to see them pass, then check by hand.** Run: `npm test`. Expected: PASS. In the browser, play to minute 30 approving the first two boat proposals as they appear, approve the Lane 4 question, and press each sample reply in separate runs. Expected: one keeps Boat 3 on Lane 4, the other moves it to the depot and shows the two plans side by side.

- [ ] **Step 5: Commit.** `git commit -m "add verify questions with plan impact, callback replies and closing"`

---

### Task 10: Explain with the number guard

**Files:**
- Create: `src/pipeline/explain.ts`
- Modify: `src/engine.ts`
- Test: `tests/explain.test.ts`, `tests/engine.test.ts`

**Interfaces:**
- Consumes: `AiGateway`, `ItemCache`, `memoItems`, `cacheNs`, `Plan`, `Question`, `Incident`, `Resource`, `Place`.
- Produces:

```ts
export const EXPLAIN_SYSTEM: string; // the Explain instruction in spec 4.3, word for word
export function unsupportedNumbers(text: string, factSheet: unknown): string[]; // digit runs in text that are absent from the fact sheet
export async function explainPlan(plan: Plan, questions: Question[], ctx: { incidents: Map<string, Incident>;
  resources: Map<string, Resource>; places: Map<string, Place> }, ai: AiGateway, cache: ItemCache | null): Promise<{ plan: Plan; questions: Question[] }>;
```

Answer schema: `{ items: [{ proposal_id: string, reason: string, question_local: string, question_en: string }] }`. Input: `JSON.stringify({ proposals: FactSheet[] })` with one fact sheet per proposal: `{ proposal_id, kind, place_name, zone, summary, need_type, people_supported, people_disputed, vulnerable, water_level, evidence_best, evidence_tier, disputes, resource_name, eta_min, outstanding_after, waiting, if_confirmed, if_resolved, language }`. `waiting` lists the place names in `plan.waiting`.

- [ ] **Step 1: Write the failing tests.** `sample()` returns a plan with respond proposal `respond:A:b1@1` (incident A at P1, 12 people, resource `b1` named `Boat 1`, travel time 6) and verify proposal `verify:A@1` tied to question `Q-1` (language `"hi"`), plus the matching `ctx`.

```ts
test("Gemini reasons and questions replace the rule text", async () => {
  const { plan, questions, ctx } = sample();
  const ai = new FakeAi({ onJson: () => ({ items: [
    { proposal_id: "respond:A:b1@1", reason: "12 people on a roof; Boat 1 is 6 minutes away.", question_local: "", question_en: "" },
    { proposal_id: "verify:A@1", reason: "The all-clear is unverified.", question_local: "Lane 4 mein abhi kitne log phanse hain?", question_en: "How many people are still stuck at Lane 4?" }] }) });
  const out = await explainPlan(plan, questions, ctx, ai, null);
  assert.deepEqual([out.plan.proposals[0].reason, out.plan.proposals[0].reason_source], ["12 people on a roof; Boat 1 is 6 minutes away.", "live"]);
  assert.deepEqual([out.questions[0].text_local, out.questions[0].text_en], ["Lane 4 mein abhi kitne log phanse hain?", "How many people are still stuck at Lane 4?"]);
  assert.equal((ai.jsonCalls[0].input as any).proposals[1].language, "hi");
});
test("a reason with a number that is not in the fact sheet is rejected", async () => {
  const { plan, questions, ctx } = sample();
  assert.deepEqual(unsupportedNumbers("150 people, 6 minutes", { people: 12, eta_min: 6 }), ["150"]);
  const ai = new FakeAi({ onJson: () => ({ items: [{ proposal_id: "respond:A:b1@1", reason: "150 people need this boat.", question_local: "", question_en: "" }] }) });
  const out = await explainPlan(plan, questions, ctx, ai, null);
  assert.deepEqual([out.plan.proposals[0].reason, out.plan.proposals[0].reason_source], [plan.proposals[0].reason, "rule"]);
});
test("Gemini down, a skipped item, or an empty or overlong reason keeps the rule text", async () => {
  const { plan, questions, ctx } = sample();
  assert.deepEqual(await explainPlan(plan, questions, ctx, new FakeAi({ failJson: true }), null), { plan, questions });
  const long = new FakeAi({ onJson: () => ({ items: [{ proposal_id: "verify:A@1", reason: "x".repeat(401), question_local: "", question_en: "" }] }) });
  const out = await explainPlan(plan, questions, ctx, long, null);
  assert.deepEqual(out.plan.proposals.map((p) => p.reason_source), ["rule", "rule"]);
  assert.equal(out.questions[0].text_en, questions[0].text_en);
});
test("unchanged facts cost no second call and are labelled cache; an empty plan costs none", async () => {
  const { plan, questions, ctx } = sample(); const cache = new ItemCache(null, { write: false });
  const ai = new FakeAi({ onJson: (_t, i: any) => ({ items: i.proposals.map((p: any) => ({ proposal_id: p.proposal_id, reason: "ok", question_local: "q", question_en: "q" })) }) });
  await explainPlan(plan, questions, ctx, ai, cache);
  const again = await explainPlan(plan, questions, ctx, ai, cache);
  await explainPlan({ ...plan, proposals: [] }, [], ctx, ai, cache);
  assert.equal(ai.jsonCalls.length, 1);
  assert.equal(again.plan.proposals[0].reason_source, "cache");
});
// tests/engine.test.ts
test("the engine shows Gemini reasons, and keeps the last valid plan with its time when Gemini fails", async () => {
  const ai = tagAi({ explain: "Gemini reason" }); const e = engine(ai);
  e.inject({ text: "@P1 rescue 8 chest first detail #a" }); await e.step();
  assert.deepEqual([e.state().plan.proposals[0].reason, e.state().plan.proposals[0].reason_source], ["Gemini reason", "live"]);
  const asOf = e.state().ai.plan_as_of;
  ai.fail = true; e.inject({ text: "@P3 rescue 8 chest first detail #b" }); await e.step();
  const s = e.state();
  assert.deepEqual([s.plan.proposals.length, s.ai.plan_as_of, s.ai.degraded, s.feed[0].parsed!.status], [1, asOf, true, "failed"]);
});
```

- [ ] **Step 2: Run to see them fail.** Run: `node --test tests/explain.test.ts tests/engine.test.ts`. Expected: FAIL on the new tests.

- [ ] **Step 3: Implement.** One `generateJson` call (task `"explain"`) for all uncached proposals, cached per fact sheet under `cacheNs("explain")`. Accept an item's `reason` only when it is 1 to 400 characters and `unsupportedNumbers` is empty; accept its question pair only when both parts are non-empty and the proposal is a verify. The number guard applies to the reason only. A rejected or missing item keeps the rule text and is not cached. The engine calls `explainPlan` at the end of each step; a recompute after an officer action keeps the explained text of any proposal whose id is unchanged.

- [ ] **Step 4: Run to see them pass.** Run: `npm test` and `npm run check`. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -m "add Gemini reasons and questions with an unsupported-number guard"`

---

### Task 11: Measured outcomes

**Files:**
- Create: `src/eval.ts`, `scripts/eval.ts`, `data/eval.json`
- Test: `tests/eval.test.ts`

**Interfaces:**
- Consumes: `understandBatch`, `linkReports`, `buildPlan`, `Engine`, `createLiveGateway`.
- Produces:

```ts
export function pairMetrics(system: Map<string, string>, gold: Map<string, string>):
  { merged_pairs: number; false_merges: number; gold_pairs: number; missed_duplicates: number }; // maps: report id -> incident id or label
export function planMetrics(plan: Plan, incidents: Incident[]):
  { urgent_zones: number; urgent_zones_reached: number; urgent_cases: number; urgent_waiting: number }; // urgent = critical or high band
```

- [ ] **Step 1: Write the failing tests**

```ts
test("pair metrics count false merges and missed duplicates with their denominators", () => {
  const gold = new Map([["a", "x"], ["b", "x"], ["c", "y"], ["d", "y"], ["e", "z"]]);
  const system = new Map([["a", "1"], ["b", "1"], ["c", "1"], ["d", "2"], ["e", "3"]]);
  assert.deepEqual(pairMetrics(system, gold), { merged_pairs: 3, false_merges: 2, gold_pairs: 2, missed_duplicates: 1 });
});
test("plan metrics count urgent zones reached and urgent cases waiting", () => {
  const z = buildPlan({ incidents: [A, B, C, D], resources: boats(3), places, now: 30, excluded: new Set(), strategy: "zone_aware" });
  const f = buildPlan({ incidents: [A, B, C, D], resources: boats(3), places, now: 30, excluded: new Set(), strategy: "fcfs" });
  assert.deepEqual(planMetrics(z, [A, B, C, D]), { urgent_zones: 2, urgent_zones_reached: 2, urgent_cases: 4, urgent_waiting: 1 });
  assert.equal(planMetrics(f, [A, B, C, D]).urgent_cases, 4);
});
```

- [ ] **Step 2: Run to see them fail.** Run: `node --test tests/eval.test.ts`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement and write the eval set.** `data/eval.json` holds 20 invented reports that are not in the scenario, each with a `label` naming its true event: six events with two to four reports each (mixed languages, one forwarded copy, one nearby-but-different pair) and four singletons. `scripts/eval.ts` (a) runs Read, Locate, Match and Reconcile on the eval set with live Gemini and prints `pairMetrics`; (b) replays the scripted night to minute 28 with no approvals and prints `planMetrics` for `fcfs` and `zone_aware`; (c) replays the whole night approving every proposal as it appears and prints the number of resources that were ever dispatched to two incidents at once and the number of dispatches with no matching audit entry. It prints the three results as one Markdown table with denominators.

- [ ] **Step 4: Run.** Run: `node --test tests/eval.test.ts`, then `npm run eval`. Expected: tests PASS; the script prints the table, with both safety counts at 0. Paste the table into the README unchanged, whatever the numbers are.

- [ ] **Step 5: Commit.** `git commit -m "add measured outcomes for matching, planning and safety"`

---

### Task 12: Warm the cache, deploy, README and submission

**Files:**
- Create: `scripts/warm-cache.ts`, `render.yaml`, `README.md`, `data/ai-cache.json` (generated)

- [ ] **Step 1: Warm the cache with live Gemini.** `scripts/warm-cache.ts` builds an `Engine` with `createLiveGateway()` and `new ItemCache(CONFIG.CACHE_FILE, { write: true })`, and plays the scripted night twice. In each run it approves every respond proposal as it appears and, when the Lane 4 question appears, approves it and records one of the two sample replies (the first in run one, the second in run two). It flushes the cache and prints the AI stats. Run: `npm run warm-cache`. Expected: it ends with `failures: 0`. Run it again. Expected: `live_calls: 0`.

- [ ] **Step 2: Write `render.yaml`.**

```yaml
services:
  - type: web
    name: neerusignal
    runtime: node
    plan: free
    buildCommand: npm ci
    startCommand: npm start
    healthCheckPath: /healthz
    envVars:
      - key: NODE_VERSION
        value: "24"
      - key: GEMINI_API_KEY
        sync: false
```

- [ ] **Step 3: Write `README.md`.** Sections, in order: what NeeruSignal does (three sentences, "simulated" stated); live link and video link; how Gemini is used (the five tasks and checks in spec 4.1, each with its file, and the models in spec 4.2); why scores and planning are plain code; measured outcomes (the table from Task 11); tech stack; run locally (`npm install`, copy `.env.example` to `.env` and add the key, `npm start`); tests (`npm test`); simulated data, sessions and the AI cache (say plainly that the scripted night and the two sample replies replay cached Gemini answers, that typed text calls Gemini live, and that state is in memory); team.

- [ ] **Step 4: Publish and deploy (needs a person).** Check `git status` shows no `.env`. Create a public GitHub repo and push. On Render, create a Blueprint from the repo and set `GEMINI_API_KEY`. Expected: `https://<name>.onrender.com/healthz` returns `{"ok":true}`.

- [ ] **Step 5: Test the live link from a phone on mobile data.** Expected: the page loads without login, Start plays, a typed report raises the live counter, and actions on the phone do not appear on the laptop's session.

- [ ] **Step 6: Record and submit (needs a person).** Record the video to the script in spec section 15 and upload it. Open the live link once so it is awake. Submit the Google Form and the MLH portal with the two drafts in spec section 15, the repo link, the live link and the video link. Expected: both confirmations received before 13:40.

- [ ] **Step 7: Commit.** `git commit -m "add warmed cache, deploy config and README" && git push`

---

### Task 13 (level-up): Voice notes and photos

Start only after Task 12's live link works. This is the first thing to cut.

**Files:**
- Modify: `src/pipeline/understand.ts`, `src/server.ts`, `public/index.html`, `public/app.js`
- Test: `tests/understand.test.ts`, `tests/api.test.ts`

**Interfaces:**
- Consumes: `Media` on `RawReport`, `InputPart`.
- Produces: `POST /api/reports` also accepts `media: { kind, mime_type, data_base64 }`; text may be empty when media is present.

- [ ] **Step 1: Write the failing tests**

```ts
test("a voice note goes to Gemini as an audio part, one call per media report", async () => {
  const ai = new FakeAi({ onJson: () => items({ report_id: "a", place_id: "P1", location_text: "lane 4" }) });
  const media = { kind: "audio" as const, mime_type: "audio/mp3", data_base64: "QUJD" };
  const [p] = await understandBatch([raw({ id: "a", text: "", media })], ctx(), ai, null);
  assert.equal(p.status, "parsed");
  assert.deepEqual((ai.jsonCalls[0].input as any[])[1], { type: "audio", data: "QUJD", mime_type: "audio/mp3" });
});
test("media is size-limited and never echoed in state", async () => {
  const a = api(await listen(createApp(new SessionStore(() => engine()))), "visitor-aaaa");
  const big = { kind: "audio", mime_type: "audio/mp3", data_base64: "A".repeat(5_000_001) };
  assert.equal((await a.post("/api/reports", { text: "", media: big })).status, 400);
  assert.equal((await a.post("/api/reports", { text: "", media: { ...big, data_base64: "QUJD" } })).status, 200);
  assert.equal(JSON.stringify(await (await a.get("/api/state")).json()).includes("QUJD"), false);
});
```

- [ ] **Step 2: Run to see them fail.** Run: `node --test tests/understand.test.ts tests/api.test.ts`. Expected: FAIL on the two new tests.

- [ ] **Step 3: Implement.** A report with media is sent alone, as two parts: a text part holding the usual JSON plus "The attached audio or image is the report itself. Transcribe or describe it, then extract the fields.", then the media part. Media reports are not cached. The API accepts `kind` of `audio` or `image` and up to 5,000,000 base64 characters. The console adds a file picker beside Add a report and marks media reports in the feed.

- [ ] **Step 4: Run to see them pass, then try one real clip.** Run: `npm test`. Expected: PASS. Record a 10-second voice note of a made-up report, send it through the console, and confirm the feed shows a sensible summary.

- [ ] **Step 5: Commit.** `git commit -m "accept voice notes and photos through Gemini multimodal input"`
