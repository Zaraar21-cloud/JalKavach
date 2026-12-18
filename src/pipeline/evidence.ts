import { CONFIG } from "../config.ts";
import { WATER_LEVELS, type Dispute, type Evidence, type EvidenceFactor, type Incident,
  type IncidentRef, type Link, type NeedType, type Place, type ReportPair, type Resource, type WaterLevel } from "../types.ts";

export function timeOf(p: ReportPair): number {
  return p.parsed.observed_at ?? p.raw.sent_at;
}

const usable = (p: ReportPair) => p.parsed.status === "parsed";
const need = (p: ReportPair) => usable(p) && !["info", "all_clear"].includes(p.parsed.need_type);
const chronological = (a: ReportPair, b: ReportPair) =>
  timeOf(a) - timeOf(b) || a.raw.received_at - b.raw.received_at;

export function evidenceGroups(reports: ReportPair[], links: Map<string, Link>): string[][] {
  const ordered = reports.filter(usable).sort(chronological);
  const parent = new Map(ordered.map(p => [p.raw.id, p.raw.id]));
  function root(id: string): string {
    while (parent.get(id) !== id) {
      const next = parent.get(id)!;
      parent.set(id, parent.get(next)!);
      id = next;
    }
    return id;
  }
  // A copy can connect two otherwise separate chains of sender updates.
  const senders = new Map<string, string>();
  for (const { raw: { id, sender_id } } of ordered) {
    const prior = senders.get(sender_id);
    if (prior) parent.set(root(id), root(prior));
    senders.set(sender_id, id);
    const link = links.get(id);
    if (link?.relation === "copy" && link.related_report_id && parent.has(link.related_report_id))
      parent.set(root(id), root(link.related_report_id));
  }
  const groups = new Map<string, string[]>();
  for (const { raw: { id } } of ordered) {
    const key = root(id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(id);
  }
  return [...groups.values()];
}

export function scoreReport(p: ReportPair, incidentReports: ReportPair[], groups: string[][]): Evidence {
  const r = p.parsed;
  const claimants = new Set(incidentReports.filter(q => usable(q) && q.parsed.need_type !== "info" &&
    need(q) === need(p)).map(q => q.raw.id));
  const supported = r.need_type !== "info" && groups.filter(g => g.some(id => claimants.has(id))).length >= 2;
  function factor(key: EvidenceFactor["key"], label: string, earned: boolean): EvidenceFactor {
    const max = CONFIG.EVIDENCE[key];
    return { key, label, points: earned ? max : 0, max };
  }
  const factors = [
    factor("direct", "Direct observation", r.firsthand && !r.forwarded),
    factor("location", "Specific location", r.location_confidence === "exact" &&
      (r.location_source === "gps" || r.location_source === "text")),
    factor("time", "Time of observation", r.observed_at !== null),
    factor("detail", "Checkable detail", r.checkable_detail &&
      (r.people_count !== null || r.water_level !== null || r.vulnerable)),
    factor("support", "Independent support", supported)
  ];
  return { factors, score: factors.reduce((sum, f) => sum + f.points, 0) };
}

function countClaims(reports: ReportPair[], groups: string[][], scores: Map<string, number>) {
  const counts = reports.filter(p => need(p) && p.parsed.people_count !== null).sort(chronological);
  const claim = (p: ReportPair) => ({ id: p.raw.id, count: p.parsed.people_count!, score: scores.get(p.raw.id) ?? 0 });
  const reply = counts.findLast(p => !!p.raw.reply_to);
  if (reply) return [claim(reply)];
  const byId = new Map(counts.map(p => [p.raw.id, p]));
  return groups.flatMap(group => {
    const ranked = group.map(id => byId.get(id)).filter((p): p is ReportPair => !!p)
      .sort((a, b) => (scores.get(b.raw.id) ?? 0) - (scores.get(a.raw.id) ?? 0) || chronological(b, a));
    return ranked.length ? [claim(ranked[0])] : [];
  }).sort((a, b) => a.count - b.count);
}

function rangeOf(claims: ReturnType<typeof countClaims>): Incident["people"] {
  if (!claims.length) return { supported: null, disputed: [] };
  let start = 0, size = 0, bestScore = -1;
  for (let i = 0; i < claims.length; i++) {
    let score = -1;
    for (let j = i; j < claims.length && claims[j].count <= claims[i].count * CONFIG.HEADCOUNT_RATIO; j++) {
      score = Math.max(score, claims[j].score);
      const length = j - i + 1;
      if (length > size || (length === size && score > bestScore)) {
        start = i;
        size = length;
        bestScore = score;
      }
    }
  }
  return { supported: { min: claims[start].count, max: claims[start + size - 1].count },
    disputed: claims.filter((_, i) => i < start || i >= start + size).map(c => c.count) };
}

export function headcount(reports: ReportPair[], groups: string[][], scores: Map<string, number>): Incident["people"] {
  return rangeOf(countClaims(reports, groups, scores));
}

export function urgencyOf(i: { need_type: NeedType; water_level: WaterLevel | null; people_max: number | null;
  vulnerable: boolean; waited_min: number }): number {
  const wait = Math.min(CONFIG.WAIT_MAX, Math.floor(Math.max(0, i.waited_min) / CONFIG.WAIT_EVERY_MIN));
  return Math.min(100, CONFIG.NEED_POINTS[i.need_type] + CONFIG.WATER_POINTS[i.water_level ?? "unknown"] +
    Math.min(CONFIG.PEOPLE_MAX, i.people_max ?? CONFIG.DEFAULT_PEOPLE) + (i.vulnerable ? CONFIG.VULNERABLE : 0) + wait);
}

export function bandOf(urgency: number): Incident["band"] {
  return urgency >= CONFIG.BAND_CRITICAL ? "critical" : urgency >= CONFIG.BAND_HIGH ? "high" : "moderate";
}

function material(i: Incident): string {
  return JSON.stringify([i.need_type, i.water_level, i.people, i.resolution,
    i.disputes.map(d => d.kind).sort(), i.groups.length, i.place_id]);
}

function waterDispute(needs: ReportPair[]): Dispute | undefined {
  const readings = needs.filter(p => p.parsed.water_level !== null);
  const step = (p: ReportPair) => WATER_LEVELS.indexOf(p.parsed.water_level!);
  for (let i = readings.length - 1; i > 0; i--) {
    const latest = readings[i];
    for (let j = i - 1; j >= 0; j--) {
      const other = readings[j];
      if (timeOf(latest) - timeOf(other) > CONFIG.WATER_CONFLICT_MIN) break;
      if (Math.abs(step(latest) - step(other)) >= CONFIG.WATER_CONFLICT_STEPS)
        return { kind: "water_level", supporting: [latest.raw.id], conflicting: [other.raw.id],
          note: "Reports close in time describe different water levels." };
    }
  }
}

export function deriveIncident(ref: IncidentRef, reports: ReportPair[], links: Map<string, Link>,
  ctx: { place: Place; dispatched: Resource[]; now: number; prev: Incident | null }):
  { incident: Incident; evidence: Map<string, Evidence> } {
  const ordered = reports.filter(usable).sort(chronological);
  const needs = ordered.filter(need);
  const newest = needs.at(-1);
  const groups = evidenceGroups(ordered, links);
  const evidence = new Map(ordered.map(p => [p.raw.id, scoreReport(p, ordered, groups)]));
  const scores = new Map([...evidence].map(([id, e]) => [id, e.score]));
  const claims = countClaims(needs, groups, scores);
  const people = rangeOf(claims);
  const disputes: Dispute[] = [];
  const clears = ordered.filter(p => p.parsed.need_type === "all_clear");
  // A callback saying people still need help settles every all-clear before it, even one from the same
  // minute: the officer can ask and hear back before the simulated clock moves.
  const stillNeeded = ordered.findLastIndex(p => need(p) && !!p.raw.reply_to);
  const settledClear = (p: ReportPair) => ordered.indexOf(p) < stillNeeded;
  const active = clears.filter(p => (!newest || timeOf(p) >= timeOf(newest)) && !settledClear(p));
  const confirmed = active.some(p => p.parsed.all_clear_scope === "whole_incident" &&
    (p.raw.reply_to || needs.some(q => q.raw.sender_id === p.raw.sender_id)));
  const resolution = ref.closed ? "closed" : confirmed ? "confirmed" : active.length ? "claimed" : "none";
  const lastClear = clears.at(-1);
  if (lastClear && (resolution === "claimed" || (resolution === "none" && !settledClear(lastClear)))) {
    disputes.push({ kind: "resolution", supporting: needs.map(p => p.raw.id), conflicting: [lastClear.raw.id],
      note: resolution === "none" ? "A later report still requests help." :
        lastClear.parsed.all_clear_scope === "household" ? "Only one household reported safety." :
        "The all-clear needs confirmation from an original reporter or callback." });
  }
  if (people.disputed.length) {
    const disputed = new Set(people.disputed);
    disputes.push({ kind: "headcount", supporting: claims.filter(c => !disputed.has(c.count)).map(c => c.id),
      conflicting: claims.filter(c => disputed.has(c.count)).map(c => c.id), note: "Counts fall outside the supported range." });
  }
  const conflict = waterDispute(needs);
  if (conflict) disputes.push(conflict);

  const first_at = ordered.length ? timeOf(ordered[0]) : ref.last_at;
  const last_at = ordered.length ? timeOf(ordered.at(-1)!) : ref.last_at;
  const need_type = newest?.parsed.need_type ?? "info";
  const water_level = needs.findLast(p => p.parsed.water_level !== null)?.parsed.water_level ?? null;
  const vulnerable = needs.some(p => p.parsed.vulnerable);
  const units = ctx.dispatched.filter(r => r.incident_id === ref.id && r.status === "dispatched");
  const people_max = people.supported?.max ?? null;
  const urgency = urgencyOf({ need_type, water_level, vulnerable, people_max, waited_min: units.length ? 0 : ctx.now - first_at });
  const evidence_best = Math.max(0, ...needs.map(p => scores.get(p.raw.id)!));
  const incident: Incident = {
    id: ref.id, revision: ctx.prev?.revision ?? 1, place_id: ref.place_id, zone: ctx.place.zone,
    report_ids: ordered.map(p => p.raw.id), groups, first_at, last_at, need_type, vulnerable, water_level, people,
    resolution, disputes, late_report_ids: ordered.filter(p => p.raw.received_at - timeOf(p) >= CONFIG.LATE_MIN).map(p => p.raw.id),
    evidence_best, evidence_tier: evidence_best >= CONFIG.TIER_STRONG ? "strong" :
      evidence_best >= CONFIG.TIER_MODERATE ? "moderate" : "weak",
    urgency, band: bandOf(urgency), assigned: units.map(r => r.id),
    outstanding: !newest || confirmed || ref.closed ? 0 :
      Math.max(0, (people_max ?? CONFIG.DEFAULT_PEOPLE) - units.reduce((sum, r) => sum + r.capacity, 0)),
    summary: needs[0]?.parsed.english_summary ?? ""
  };
  if (ctx.prev && material(incident) !== material(ctx.prev)) incident.revision++;
  return { incident, evidence };
}
