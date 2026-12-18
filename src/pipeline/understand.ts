import { z } from "zod";
import { memoItems } from "../ai/cache.ts";
import type { ItemCache } from "../ai/cache.ts";
import { AiUnavailableError } from "../ai/gateway.ts";
import type { AiGateway } from "../ai/gateway.ts";
import { CONFIG, cacheNs } from "../config.ts";
import { haversineKm, nearestPlace } from "../geo.ts";
import { NEED_TYPES, WATER_LEVELS } from "../types.ts";
import type { ParsedReport, Place, RawReport } from "../types.ts";

export const UNDERSTAND_SYSTEM = `You are the intake analyst in a city flood control room. You receive citizen reports sent during a flood, written or transcribed in Telugu, Hindi, English or a mix, often in Latin script. For each report, extract only what the report itself says. Never invent a place, a number of people or a water level.
1. \`place_id\` must be an id from the gazetteer, chosen only when the report names that place or one of its aliases. Otherwise use \`none\`. Put the reporter's own place words in \`location_text\`.
2. When \`place_id\` is \`none\`, write \`ask_back\`: one short question in the reporter's own language asking for their area and the nearest landmark. Otherwise leave it empty.
3. \`people_count\` is the number of people needing help when stated, otherwise -1.
4. \`water_level\` is one of none, ankle, knee, waist, chest, roof, mapped from the reporter's words, or \`unknown\`.
5. \`firsthand\` is true only when the reporter is at the scene or speaks about their own household. \`forwarded\` is true when the message is passed on from someone else, even if its wording is first-person.
6. \`checkable_detail\` is true when the report names a concrete need, group or condition that another source could confirm.
7. \`observed_minutes_ago\` is how long before sending the reporter saw this, when they say so, otherwise -1.
8. \`need_type\` is one of rescue, medical, evacuation, supplies, info, all_clear. Use \`all_clear\` when the report says danger has passed, and \`info\` when it asks for nothing or is not about the flood.
9. For an all-clear, \`all_clear_scope\` is \`whole_incident\` when it says everyone is safe, \`household\` when it speaks only for the reporter's own family, and \`unclear\` otherwise. For other reports use \`not_applicable\`.
10. \`vulnerable\` is true when the report mentions elderly people, children, disabled, pregnant or injured people.
11. \`english_summary\` is one plain English sentence of at most 25 words saying who needs what and where.
Return exactly one item for each report, with the same \`report_id\`.`;

export type UnderstandCtx = { gazetteer: Place[]; senderLastPlace: Map<string, string> };

/** Lowercase, punctuation to spaces, single spaces. Keeps Telugu and Hindi letters with their vowel signs. */
export function normalizeText(s: string): string {
  return s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
}

function answerSchema(gazetteer: Place[]) {
  return z.object({ items: z.array(z.object({
    report_id: z.string(), language: z.string(), english_summary: z.string(), need_type: z.enum(NEED_TYPES),
    people_count: z.int(), vulnerable: z.boolean(), water_level: z.enum([...WATER_LEVELS, "unknown"]),
    place_id: z.enum([...gazetteer.map((p) => p.id), "none"]), location_text: z.string(),
    firsthand: z.boolean(), forwarded: z.boolean(), checkable_detail: z.boolean(), observed_minutes_ago: z.int(),
    all_clear_scope: z.enum(["whole_incident", "household", "unclear", "not_applicable"]), ask_back: z.string(),
  })) });
}
type Item = z.infer<ReturnType<typeof answerSchema>>["items"][number];

const clock = (min: number) =>
  `${String(Math.floor(min / 60) % 24).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

/** One model call per UNDERSTAND_BATCH reports. A failed call or a skipped report gives undefined. */
async function readReports(reports: RawReport[], gazetteer: Place[], ai: AiGateway): Promise<(Item | undefined)[]> {
  const schema = answerSchema(gazetteer);
  const places = gazetteer.map(({ id, name, aliases }) => ({ id, name, aliases }));
  const found = new Map<string, Item>();
  for (let i = 0; i < reports.length; i += CONFIG.UNDERSTAND_BATCH) {
    const batch = reports.slice(i, i + CONFIG.UNDERSTAND_BATCH);
    const input = JSON.stringify({ gazetteer: places, reports: batch.map((r) =>
      ({ report_id: r.id, channel: r.channel, sent_at: clock(r.sent_at), text: r.text })) });
    try {
      const { items } = await ai.generateJson({ task: "understand", system: UNDERSTAND_SYSTEM, input, schema });
      for (const item of items) if (!found.has(item.report_id)) found.set(item.report_id, item);
    } catch (error) {
      if (!(error instanceof AiUnavailableError)) throw error;
    }
  }
  return reports.map((r) => found.get(r.id));
}

/** The place's own names found in the reporter's words. "lane 4" matches "lane 4lo" but not "lane 45". */
function matchedNames(place: Place, words: string): string[] {
  const text = " " + words;
  return namesOf(place).filter((name) => {
    for (let at = text.indexOf(" " + name); at >= 0; at = text.indexOf(" " + name, at + 1)) {
      const next = text[at + 1 + name.length] ?? "";
      if (!(/\p{N}$/u.test(name) && /\p{N}/u.test(next))) return true;
    }
    return false;
  });
}
const namesOf = (place: Place) => [...new Set([place.name, ...place.aliases].map(normalizeText))].filter(Boolean);

type Location = Pick<ParsedReport, "place_id" | "location_source" | "location_confidence" | "location_flags"
  | "suggested_place_id" | "ask_back">;

function locate(raw: RawReport, item: Item, ctx: UnderstandCtx): Location {
  const flags: ParsedReport["location_flags"] = [];
  const byId = (id: string | undefined) => ctx.gazetteer.find((p) => p.id === id) ?? null;
  const last = byId(ctx.senderLastPlace.get(raw.sender_id));
  const claimed = byId(item.place_id);
  const names = claimed ? matchedNames(claimed, normalizeText(item.location_text)) : [];
  const named = names.length ? claimed : null; // the model's choice counts only when the words support it
  const placed = (place: Place, source: "gps" | "text", confidence: "exact" | "area"): Location => {
    if (last && haversineKm(last, place) > CONFIG.FAR_KM) flags.push("sender_elsewhere");
    return { place_id: place.id, location_source: source, location_confidence: confidence, location_flags: flags,
      suggested_place_id: null, ask_back: null };
  };

  const atGps = raw.gps ? nearestPlace(raw.gps, ctx.gazetteer, CONFIG.GPS_SNAP_KM) : null;
  if (raw.gps && atGps) {
    if (named && haversineKm(raw.gps, named) > CONFIG.FAR_KM) flags.push("gps_conflict");
    return placed(atGps, "gps", "exact");
  }
  if (named) {
    const shared = (name: string) => ctx.gazetteer.some((p) => p.id !== named.id && namesOf(p).includes(name));
    const ambiguous = names.every(shared);
    if (ambiguous) flags.push("ambiguous");
    return placed(named, "text", !ambiguous && named.kind === "landmark" ? "exact" : "area");
  }
  return { place_id: null, location_source: "none", location_confidence: "unknown", location_flags: flags,
    suggested_place_id: last?.id ?? null, ask_back: item.ask_back.trim() || CONFIG.ASK_BACK_FALLBACK };
}

function failedReport(raw: RawReport): ParsedReport {
  return { report_id: raw.id, status: "failed", ai_source: "fallback", language: "unknown",
    english_summary: raw.text.slice(0, 200), need_type: "info", people_count: null, vulnerable: false, water_level: null,
    firsthand: false, forwarded: false, checkable_detail: false, observed_at: null, all_clear_scope: null,
    place_id: null, location_text: null, location_source: "none", linked_report_id: null, location_confidence: "unknown",
    location_flags: [], suggested_place_id: null, ask_back: null };
}

function parsedReport(raw: RawReport, item: Item, source: "cache" | "live", ctx: UnderstandCtx): ParsedReport {
  const scope = item.all_clear_scope === "not_applicable" ? "unclear" : item.all_clear_scope;
  return { report_id: raw.id, status: "parsed", ai_source: source, language: item.language.trim() || "unknown",
    english_summary: item.english_summary.trim() || raw.text.slice(0, 200), need_type: item.need_type,
    people_count: item.people_count > 0 ? item.people_count : null, vulnerable: item.vulnerable,
    water_level: item.water_level === "unknown" ? null : item.water_level,
    firsthand: item.firsthand, forwarded: item.forwarded, checkable_detail: item.checkable_detail,
    observed_at: item.observed_minutes_ago >= 0 ? raw.sent_at - item.observed_minutes_ago : null,
    all_clear_scope: item.need_type === "all_clear" ? scope : null,
    location_text: item.location_text.trim() || null, linked_report_id: null, ...locate(raw, item, ctx) };
}

/** Read and Locate: one result per report, in input order. An AI outage gives failed reports, never an exception. */
export async function understandBatch(reports: RawReport[], ctx: UnderstandCtx, ai: AiGateway,
  cache: ItemCache | null): Promise<ParsedReport[]> {
  const places = ctx.gazetteer.map((p) => p.id);
  const readable = reports.filter((r) => r.text.trim());
  const answers = await memoItems(cache, cacheNs("understand"), readable,
    (r) => ({ text: r.text, channel: r.channel, sent_at: r.sent_at, places }),
    (missing) => readReports(missing, ctx.gazetteer, ai));
  const byReport = new Map(readable.map((r, i) => [r, answers[i]]));
  return reports.map((r) => {
    const answer = byReport.get(r);
    return answer?.value ? parsedReport(r, answer.value, answer.source, ctx) : failedReport(r);
  });
}
