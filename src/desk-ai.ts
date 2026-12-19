// Gemini's place in the control room. It reads reports in any language, finds repeats and
// disagreements, and suggests who to reach first. It never assigns anything: the
// administrator sends every crew. Without a key the same steps run on plain rules, and say so.
import { ItemCache } from "./ai/cache.ts";
import type { AiGateway } from "./ai/gateway.ts";
import { haversineKm } from "./geo.ts";
import type { Via } from "./intake.ts";
import { CONFIG } from "./config.ts";
import { bandOf, deriveIncident, scoreReport, urgencyOf } from "./pipeline/evidence.ts";
import { explainPlan } from "./pipeline/explain.ts";
import { linkReports } from "./pipeline/link.ts";
import { active, buildPlan, ruleQuestion, verifyCandidates } from "./pipeline/plan.ts";
import { understandBatch } from "./pipeline/understand.ts";
import type { AiSource, EvidenceFactor, Incident, IncidentRef, NeedType, ParsedReport, Place, Question, RawReport, ReportPair, Resource, WaterLevel } from "./types.ts";

type Spot = { lat: number; lng: number };
export type DeskCase = {
  id: string; owner: string; place: string; details: string; point?: Spot & { accuracy?: number }; people: number; picked: number;
  depth?: string; created: number; raisedAt?: number; closed?: string; same?: string; via?: Via | "voice"; approx?: boolean; atLeast?: boolean;
};
type Placed = DeskCase & { point: Spot };
const placed = (c: DeskCase): c is Placed => !!c.point;
export type DeskUnit = { id: string; name: string; kind: "boat" | "team"; capacity: number; point: Spot; paused: boolean; stops: { caseId: string; seats: number }[]; aboard: { caseId: string; seats: number }[] };
export type DeskRelief = { id: string; name: string; point: Spot; capacity?: number; sheltered?: number };
export type DeskInput = { cases: DeskCase[]; units: DeskUnit[]; relief: DeskRelief[]; localities: { id: string; name: string; lat: number; lng: number; aliases: string[] }[]; now: number };

export type Reading = {
  source: AiSource; language: string; summary: string; band: Incident["band"] | null; urgency: number; proof: number; reliability?: number; tier: Incident["evidence_tier"] | null;
  factors: EvidenceFactor[]; need: NeedType; vulnerable: boolean; forwarded: boolean; reports: number; sources: number; same: string | null; maybe: string[]; flags: string[];
  ask?: string; // what to ask someone who did not say where they are
};
export type Suggestion = { id: string; caseId: string; unitId: string; seats: number; km: number; reliefId: string | null; reason: string; source: AiSource; band: Incident["band"] };
export type Check = { id: string; caseId: string; question: string; english: string; source: AiSource; about: Question["about"] };
export type Brief = { at: number; gemini: { on: boolean; down: boolean; calls: number; model: string | null }; cases: Record<string, Reading>; order: string[]; suggestions: Suggestion[]; checks: Check[]; waiting: { caseId: string; reason: string }[] };

const REACH_KM = 6, BESIDE_KM = 0.15;
const CHANNEL = { telegram: "app", whatsapp: "whatsapp", sms: "sms", bluesky: "social", voice: "call", call: "call" } as const;
const sum = (list: { seats: number }[]) => list.reduce((n, s) => n + s.seats, 0);
export const freeSeats = (u: DeskUnit) => u.capacity - sum(u.stops) - sum(u.aboard);

// Small multilingual word lists for the rules. Gemini replaces them when a key is set.
const has = (text: string, words: RegExp) => words.test(text);
const FORWARDED = /\b(forward(ed)?|fwd|as received|share (with|this|fast)|viral|breaking)\b/i;
const FRAGILE = /\b(child(ren)?|kids?|baby|infant|pregnan\w*|elderly|old (woman|man|parents|age)|grand(mother|father|parents)|cannot walk|carried|dialysis|insulin|oxygen|bach?ch[ae]|bachche|buzurg|pillalu)\b|बच्च|बुज़ुर्ग|गर्भवती|बीमार|డయాలసిస్|పిల్లల|ముసలి/i;
const MEDICAL = /\b(dialysis|insulin|oxygen|bleeding|heart|injured|unconscious|pregnan\w*)\b|डायलिसिस|డయాలసిస్/i;
const SAFE = /\b(everyone is safe|all safe|safe now|no need of|water has gone down|paani utar gaya|sab theek)\b|सब ठीक|అందరూ క్షేమం/i;
const script = (t: string) => (/[\u0C00-\u0C7F]/.test(t) ? "Telugu" : /[\u0900-\u097F]/.test(t) ? "Hindi" : /[\u0600-\u06FF]/.test(t) ? "Urdu" : "Not read");

function byRule(c: DeskCase, r: RawReport, place: string): ParsedReport {
  const t = r.text, forwarded = has(t, FORWARDED), safe = !c.people && has(t, SAFE);
  return {
    report_id: c.id, status: "parsed", ai_source: "rule", language: script(t), english_summary: t.slice(0, 220) || c.place,
    need_type: safe ? "all_clear" : !c.people ? "info" : has(t, MEDICAL) ? "medical" : "rescue",
    people_count: c.people || null, vulnerable: has(t, FRAGILE), water_level: (c.depth && c.depth !== "unknown" ? c.depth : null) as WaterLevel | null,
    firsthand: !forwarded, forwarded, checkable_detail: !forwarded && (c.people > 0 || !!c.depth), observed_at: forwarded ? null : r.sent_at, all_clear_scope: safe ? "unclear" : null,
    place_id: place, location_text: null, location_source: c.approx ? "text" : "gps", linked_report_id: null, location_confidence: c.approx ? "area" : "exact", location_flags: [], suggested_place_id: null, ask_back: null,
  };
}

// A reminder raises urgency once per incident. It is never a new evidence source.
function reminderPoints(c: DeskCase) {
  if (!c.raisedAt || c.closed || c.people <= c.picked) return 0;
  const minutes = (c.raisedAt - c.created) / 60000;
  return minutes >= 60 ? 10 : minutes >= 30 ? 5 : 0;
}

function withReminder(score: number, group: DeskCase[]) {
  const best = group.reduce((max, c) => Math.max(max, reminderPoints(c)), 0);
  return Math.min(100, score + (best ? best + 5 : 0));
}

/** One full pass over the open cases. `ai` may be the cache-only gateway, which keeps every rule working. */
export async function assess(input: DeskInput, ai: AiGateway, cache: ItemCache | null): Promise<Omit<Brief, "at" | "gemini">> {
  const { localities, units, relief } = input;
  const byCase = new Map(input.cases.filter(placed).map((c) => [c.id, c]));
  const closed = new Set(input.cases.filter((c) => c.closed).map((c) => c.id));
  // A case joined to another still counts as evidence while that rescue is open.
  const cases = [...byCase.values()].filter((c) => !c.closed || (c.same && !closed.has(c.same))).sort((a, b) => a.created - b.created);
  // Reports without a location are read and scored. They are never matched, planned or placed by guesswork.
  const lost = input.cases.filter((c) => !c.closed && !placed(c));
  const first = Math.min(input.now, ...[...cases, ...lost].map((c) => c.created)), minute = (t: number) => Math.max(0, Math.floor((t - first) / 60000));
  const now = minute(input.now);
  const near = (p: Spot) => localities.reduce((a, b) => (haversineKm(p, b) < haversineKm(p, a) ? b : a), localities[0]);
  const gazetteer: Place[] = localities.map((l) => ({ ...l, zone: l.name, kind: "locality" }));
  // Every report has its own pin, so each case is its own place and distances stay exact.
  const places = new Map<string, Place>(cases.map((c) => ["at:" + c.id, { id: "at:" + c.id, name: c.place, zone: near(c.point)?.name ?? "City", lat: c.point.lat, lng: c.point.lng, aliases: [], kind: "locality" }]));
  const rawOf = (c: DeskCase): RawReport => ({ id: c.id, channel: c.via ? CHANNEL[c.via] : "app", sender_id: c.owner, text: c.details || c.place, sent_at: minute(c.created), received_at: minute(c.created) });
  const raws = cases.map(rawOf), lostRaws = lost.map(rawOf);
  const read = await understandBatch([...raws, ...lostRaws], { gazetteer, senderLastPlace: new Map() }, ai, cache);

  const flags = new Map<string, string[]>();
  const pairs = cases.map((c, i): ReportPair => {
    const rule = byRule(c, raws[i], "at:" + c.id), g = read[i], notes: string[] = [];
    flags.set(c.id, notes);
    if (c.approx) notes.push((c.point.accuracy ?? 9999) < 300 ? "Near this landmark. The exact spot is not confirmed." : "Area only. The exact spot is not known yet.");
    if (c.atLeast) notes.push("The sender has not said how many people.");
    if (g.status !== "parsed") return { raw: raws[i], parsed: rule };
    if (!c.via && c.people && g.people_count && g.people_count !== c.people) notes.push("The message says " + g.people_count + " people, the form says " + c.people + ".");
    const named = gazetteer.find((p) => p.id === g.place_id), off = named && haversineKm(named, c.point);
    if (named && off! > 2) notes.push("The message names " + named.name + ", but the pin is " + off!.toFixed(1) + " km away.");
    const unread = g.need_type === "info" && c.people > 0;
    return { raw: raws[i], parsed: { ...rule, ai_source: g.ai_source, language: g.language, english_summary: g.english_summary || rule.english_summary, need_type: unread ? "rescue" : !c.people && !["info", "all_clear"].includes(g.need_type) && !g.people_count ? "info" : g.need_type,
      people_count: c.people || g.people_count, vulnerable: g.vulnerable || rule.vulnerable, water_level: rule.water_level ?? g.water_level, firsthand: g.firsthand, forwarded: g.forwarded, checkable_detail: g.checkable_detail,
      observed_at: g.observed_at ?? (g.firsthand ? raws[i].sent_at : null), all_clear_scope: g.all_clear_scope } };
  });
  const byId = new Map(pairs.map((p) => [p.raw.id, p]));

  let serial = 0;
  const links = await linkReports({ fresh: pairs, refs: [], byId, vectors: new Map(), places, nextId: () => "n" + ++serial }, ai, cache);
  const linkOf = new Map(links.map((l) => [l.report_id, l]));
  // Without Gemini's judgement, "everyone is safe" may only touch the case right beside it.
  const calls = pairs.filter((p) => !["info", "all_clear"].includes(p.parsed.need_type));
  for (const p of pairs) {
    const link = linkOf.get(p.raw.id)!;
    if (calls.includes(p) || !link.incident_id || link.source === "live" || link.source === "cache") continue;
    const here = byCase.get(p.raw.id)!.point;
    const [beside] = calls.map((q) => ({ q, km: haversineKm(byCase.get(q.raw.id)!.point, here) })).filter((x) => x.km <= BESIDE_KM).sort((a, b) => a.km - b.km);
    const to = beside && linkOf.get(beside.q.raw.id)!.incident_id;
    Object.assign(link, to ? { incident_id: to, related_report_id: beside.q.raw.id } : { incident_id: null, decision: "noted", relation: null, related_report_id: null });
  }
  // Two families in one neighbourhood share an area point. Only the administrator may call them one rescue.
  const alike = new Map<string, string>();
  for (const c of cases) {
    const link = linkOf.get(c.id)!;
    if (!c.approx || c.same || !link.incident_id || ["info", "all_clear"].includes(byId.get(c.id)!.parsed.need_type)) continue;
    const other = links.find((l) => l !== link && l.incident_id === link.incident_id);
    if (!other) continue;
    alike.set(c.id, link.related_report_id ?? other.report_id);
    Object.assign(link, { incident_id: "area:" + c.id, decision: "new", relation: null, related_report_id: null });
  }
  // What the administrator joined stays joined, along with anything already matched to it.
  for (const c of cases) {
    const mine = linkOf.get(c.id), target = c.same && linkOf.get(c.same)?.incident_id;
    if (!mine || !target || mine.incident_id === target) continue;
    const old = mine.incident_id;
    Object.assign(mine, { incident_id: target, decision: "linked", relation: "independent", related_report_id: c.same, source: "rule" });
    if (old) for (const l of linkOf.values()) if (l.incident_id === old) l.incident_id = target;
  }
  const refs = new Map<string, IncidentRef>();
  for (const p of pairs) {
    const id = linkOf.get(p.raw.id)?.incident_id;
    if (!id) continue;
    const ref = refs.get(id) ?? { id, place_id: p.parsed.place_id!, report_ids: [], last_at: 0, closed: false };
    ref.report_ids.push(p.raw.id);
    ref.last_at = Math.max(ref.last_at, p.raw.sent_at);
    refs.set(id, ref);
  }

  const need = (c: DeskCase) => (c.closed ? 0 : c.people - c.picked - units.reduce((n, u) => n + sum(u.stops.filter((s) => s.caseId === c.id)), 0));
  const incidents = new Map<string, Incident>(), primary = new Map<string, Placed>(), readings: Record<string, Reading> = {};
  for (const ref of refs.values()) {
    const group = ref.report_ids.map((id) => byCase.get(id)!), mine = new Set(ref.report_ids);
    const sent = units.flatMap((u) => u.stops.filter((s) => mine.has(s.caseId)).map((s): Resource => ({ id: u.id, kind: u.kind, name: u.name, capacity: s.seats, ...u.point, zone: "", available_from: 0, status: "dispatched", incident_id: ref.id })));
    const { incident, evidence } = deriveIncident(ref, ref.report_ids.map((id) => byId.get(id)!), linkOf, { place: places.get(ref.place_id)!, dispatched: sent, now, prev: null });
    const done = group.reduce((n, c) => n + c.picked, 0) + sum(sent.map((r) => ({ seats: r.capacity })));
    incident.outstanding = active(incident) ? Math.max(0, (incident.people.supported?.max ?? 4) - done) : 0;
    incident.urgency = withReminder(incident.urgency, group);
    incident.band = bandOf(incident.urgency);
    incidents.set(ref.id, incident);
    // The rescue is booked on one case, so a family reported twice does not take two boats.
    const open = group.filter((c) => !c.closed);
    const lead = open.filter((c) => c.people > 0).sort((a, b) => need(b) - need(a) || (evidence.get(b.id)?.score ?? 0) - (evidence.get(a.id)?.score ?? 0) || a.created - b.created)[0] ?? open[0];
    if (lead) primary.set(ref.id, lead);
    for (const c of group) {
      const { parsed } = byId.get(c.id)!;
      const notes = flags.get(c.id)!;
      if (c.id === lead?.id) for (const d of incident.disputes) notes.push({ resolution: "One report says everyone is safe.", headcount: "Reports disagree on how many: " + [incident.people.supported?.max, ...incident.people.disputed].join(" or ") + ".", water_level: "Reports disagree on the depth." }[d.kind]);
      readings[c.id] = { source: parsed.ai_source, language: parsed.language, summary: parsed.english_summary, band: active(incident) ? incident.band : null, urgency: incident.urgency, proof: evidence.get(c.id)?.score ?? 0, tier: incident.evidence_tier, factors: evidence.get(c.id)?.factors ?? [], need: parsed.need_type, vulnerable: parsed.vulnerable, forwarded: parsed.forwarded,
        reports: group.length, sources: incident.groups.length, same: lead && lead.id !== c.id ? lead.id : null, maybe: [], flags: notes };
    }
  }
  for (const p of pairs) readings[p.raw.id] ??= { source: p.parsed.ai_source, language: p.parsed.language, summary: p.parsed.english_summary, band: null, urgency: 0, proof: 0, tier: null, factors: [], need: p.parsed.need_type, vulnerable: false, forwarded: p.parsed.forwarded, reports: 1, sources: 1, same: null, maybe: [], flags: flags.get(p.raw.id)! };
  lost.forEach((c, i) => {
    const raw = lostRaws[i], g = read[cases.length + i], rule = byRule(c, raw, "");
    const known = g.status === "parsed" ? g : rule;
    const unread = c.people > 0 && ["info", "all_clear"].includes(known.need_type);
    const parsed: ParsedReport = { ...rule, ...known, need_type: unread ? "rescue" : c.people ? known.need_type : "info", people_count: c.people || null, vulnerable: known.vulnerable || rule.vulnerable,
      water_level: rule.water_level ?? known.water_level, place_id: null, location_source: "none", location_confidence: "unknown" };
    const { score, factors } = scoreReport({ raw, parsed }, [{ raw, parsed }], [[c.id]]);
    const urgency = c.people ? withReminder(urgencyOf({ need_type: parsed.need_type, water_level: parsed.water_level, people_max: c.people, vulnerable: parsed.vulnerable, waited_min: now - raw.sent_at }), [c]) : 0;
    const named = gazetteer.find((p) => p.id === g.place_id);
    readings[c.id] = { source: parsed.ai_source, language: parsed.language, summary: parsed.english_summary, band: c.people ? bandOf(urgency) : null, urgency, proof: score,
      tier: score >= CONFIG.TIER_STRONG ? "strong" : score >= CONFIG.TIER_MODERATE ? "moderate" : "weak", factors, need: parsed.need_type, vulnerable: parsed.vulnerable, forwarded: parsed.forwarded,
      reports: 1, sources: 1, same: null, maybe: [], flags: [named && "The message names " + named.name + ". Confirm it before setting the pin.", c.atLeast && "The sender has not said how many people."].filter((x) => !!x) as string[], ask: g.ask_back || CONFIG.ASK_BACK_FALLBACK };
  });
  // Two pins within shouting distance that nothing has matched yet: worth a look, never joined alone.
  const leads = [...primary.values()].filter((c) => c.people > 0);
  for (const a of leads) for (const b of leads) if (a.created > b.created && !a.approx && !b.approx && haversineKm(a.point, b.point) < 0.09 && !readings[a.id].forwarded && !readings[b.id].forwarded) readings[a.id].maybe.push(b.id);
  for (const [id, other] of alike) if (!readings[id].maybe.includes(other)) readings[id].maybe.push(other);

  const resources = units.filter((u) => !u.paused && freeSeats(u) > 0).map((u): Resource => ({ id: u.id, kind: u.kind, name: u.name, capacity: freeSeats(u), ...u.point, zone: near(u.point)?.name ?? "City", available_from: 0, status: "available", incident_id: null }));
  const plan = buildPlan({ incidents: [...incidents.values()], resources, places, now, excluded: new Set(), strategy: "zone_aware" });
  const stock = new Map(resources.map((r) => [r.id, r]));
  const explained = plan.proposals.length ? await explainPlan(plan, [], { incidents, resources: stock, places }, ai, cache).catch(() => ({ plan })) : { plan };
  const suggestions = explained.plan.proposals.flatMap((p): Suggestion[] => {
    const c = primary.get(p.incident_id), i = incidents.get(p.incident_id)!, u = units.find((x) => x.id === p.resource_id);
    const seats = u && c ? Math.min(freeSeats(u), need(c), Math.max(1, i.outstanding)) : 0;
    if (p.kind !== "respond" || !c || !u || seats < 1) return [];
    const km = haversineKm(u.point, c.point);
    if (km > REACH_KM) return []; // too far to help in time, so it stays on the waiting list
    const shelter = nearestRelief(relief, c.point, seats);
    const reason = p.reason_source === "rule" ? plainReason(i, readings[c.id], u, km) : p.reason;
    return [{ id: u.id + ":" + c.id, caseId: c.id, unitId: u.id, seats, km: +km.toFixed(1), reliefId: shelter?.id ?? null, reason, source: p.reason_source, band: i.band }];
  });
  const checks = verifyCandidates([...incidents.values()]).flatMap(({ incident_id, about }): Check[] => {
    const c = primary.get(incident_id), i = incidents.get(incident_id)!;
    const question = c && ruleQuestion(i, places.get("at:" + c.id)!, about);
    return question ? [{ id: "ask:" + c.id, caseId: c.id, question, english: question, source: "rule", about }] : [];
  });
  // A later first-person confirmation does not change independent evidence or verification.
  for (const c of input.cases) {
    const r = readings[c.id];
    if (r) r.reliability = Math.min(100, r.proof + reminderPoints(c));
  }
  const rank = { critical: 0, high: 1, moderate: 2 };
  const order = input.cases.filter((c) => !c.closed).sort((a, b) => {
    const x = readings[a.id], y = readings[b.id], level = (r?: Reading) => (!r?.band ? 5 : r.same ? 4 : r.tier === "weak" ? 3 : rank[r.band]);
    return level(x) - level(y) || (y?.urgency ?? 0) - (x?.urgency ?? 0) || a.created - b.created;
  }).map((c) => c.id);
  return { cases: readings, order, suggestions, checks, waiting: plan.waiting.flatMap((w) => (primary.has(w.incident_id) ? [{ caseId: primary.get(w.incident_id)!.id, reason: w.reason }] : [])) };
}

export function nearestRelief(list: DeskRelief[], from: Spot, seats = 1): DeskRelief | undefined {
  const room = list.filter((r) => !r.capacity || r.capacity - (r.sheltered ?? 0) >= seats);
  return (room.length ? room : list).toSorted((a, b) => haversineKm(a.point, from) - haversineKm(b.point, from))[0];
}
function plainReason(i: Incident, r: Reading, u: DeskUnit, km: number): string {
  const facts = [i.people.supported ? i.people.supported.max + " people" : "", i.water_level ? i.water_level + "-deep water" : "", r.vulnerable ? "someone who needs extra care" : ""].filter(Boolean).join(", ");
  return (facts || "Open rescue") + ". " + u.name + " is " + km.toFixed(1) + " km away with " + freeSeats(u) + " free seat" + (freeSeats(u) === 1 ? "" : "s") + (r.sources > 1 ? ", and " + r.sources + " separate people reported it" : "") + ".";
}

/** Keeps one brief per city fresh: rules at once, then Gemini when it answers. */
export class Desk {
  #ai: AiGateway | null;
  #rules: AiGateway;
  #cache = new ItemCache(null, { write: false });
  #briefs = new Map<string, Brief>();
  #dirty = new Map<string, () => DeskInput>();
  #running = false;
  constructor(ai: AiGateway | null, rules: AiGateway) {
    this.#ai = ai;
    this.#rules = rules;
  }
  brief(city: string): Brief | null {
    return this.#briefs.get(city) ?? null;
  }
  /** Ask for a fresh look. Calls made while one is running collapse into a single next run. */
  touch(city: string, input: () => DeskInput): void {
    this.#dirty.set(city, input);
    if (!this.#running) void this.#run();
  }
  async #run() {
    this.#running = true;
    try {
      while (this.#dirty.size) {
        await new Promise<void>((done) => setImmediate(done));
        const [city, input] = [...this.#dirty][0];
        this.#dirty.delete(city);
        for (const gateway of this.#ai ? [this.#rules, this.#ai] : [this.#rules]) {
          const result = await assess(input(), gateway, this.#cache);
          const s = this.#ai?.stats();
          this.#briefs.set(city, { at: Date.now(), gemini: { on: !!s, down: !!s?.degraded, calls: s?.live_calls ?? 0, model: s?.last_model ?? null }, ...result });
        }
      }
    } catch (error) {
      console.error("Desk assistant failed:", (error as Error).message);
    } finally {
      this.#running = false;
    }
  }
}
