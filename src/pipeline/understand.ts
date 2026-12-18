import { z } from "zod";
import { CONFIG, cacheNs } from "../config.ts";
import { haversineKm, nearestPlace } from "../geo.ts";
import { NEED_TYPES, WATER_LEVELS, type ParsedReport, type Place, type RawReport } from "../types.ts";
import { memoItems, type ItemCache } from "../ai/cache.ts";
import { AiUnavailableError, type AiGateway } from "../ai/gateway.ts";

export const UNDERSTAND_SYSTEM = "You are the intake analyst in a city flood control room. You receive citizen reports sent during a flood, written or transcribed in Telugu, Hindi, English or a mix, often in Latin script. For each report, extract only what the report itself says. Never invent a place, a number of people or a water level.\n1. `place_id` must be an id from the gazetteer, chosen only when the report names that place or one of its aliases. Otherwise use `none`. Put the reporter's own place words in `location_text`.\n2. When `place_id` is `none`, write `ask_back`: one short question in the reporter's own language asking for their area and the nearest landmark. Otherwise leave it empty.\n3. `people_count` is the number of people needing help when stated, otherwise -1.\n4. `water_level` is one of none, ankle, knee, waist, chest, roof, mapped from the reporter's words, or `unknown`.\n5. `firsthand` is true only when the reporter is at the scene or speaks about their own household. `forwarded` is true when the message is passed on from someone else, even if its wording is first-person.\n6. `checkable_detail` is true when the report names a concrete need, group or condition that another source could confirm.\n7. `observed_minutes_ago` is how long before sending the reporter saw this, when they say so, otherwise -1.\n8. `need_type` is one of rescue, medical, evacuation, supplies, info, all_clear. Use `all_clear` when the report says danger has passed, and `info` when it asks for nothing or is not about the flood.\n9. For an all-clear, `all_clear_scope` is `whole_incident` when it says everyone is safe, `household` when it speaks only for the reporter's own family, and `unclear` otherwise. For other reports use `not_applicable`.\n10. `vulnerable` is true when the report mentions elderly people, children, disabled, pregnant or injured people.\n11. `english_summary` is one plain English sentence of at most 25 words saying who needs what and where.\nReturn exactly one item for each report, with the same `report_id`.";
export type UnderstandCtx = { gazetteer: Place[]; senderLastPlace: Map<string, string> };

export function normalizeText(s: string): string {
  return s.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
}

function buildSchema(ids: string[]) {
  return z.object({ items: z.array(z.object({
    report_id: z.string(), language: z.string(), english_summary: z.string(),
    need_type: z.enum(NEED_TYPES), people_count: z.int().min(-1), vulnerable: z.boolean(),
    water_level: z.enum([...WATER_LEVELS, "unknown"]), place_id: z.enum([...ids, "none"]),
    location_text: z.string(), firsthand: z.boolean(), forwarded: z.boolean(),
    checkable_detail: z.boolean(), observed_minutes_ago: z.int().min(-1),
    all_clear_scope: z.enum(["whole_incident", "household", "unclear", "not_applicable"]),
    ask_back: z.string()
  })) });
}
type Item = z.infer<ReturnType<typeof buildSchema>>["items"][number];

function failed(r: RawReport): ParsedReport {
  return { report_id: r.id, status: "failed", ai_source: "fallback", language: "unknown",
    english_summary: r.text.slice(0, 200), need_type: "info", people_count: null,
    vulnerable: false, water_level: null, firsthand: false, forwarded: false,
    checkable_detail: false, observed_at: null, all_clear_scope: null, place_id: null,
    location_text: null, location_source: "none", location_confidence: "unknown",
    location_flags: [], suggested_place_id: null, linked_report_id: null, ask_back: null };
}

const names = (p: Place) => [p.name, ...p.aliases].map(normalizeText).filter(Boolean);
function contains(text: string, phrase: string): boolean {
  return (" " + normalizeText(text) + " ").includes(" " + phrase + " ");
}

// Cache only the language model's answer. GPS, sender history, report ID and time
// belong to this event, even when two incoming messages have identical wording.
function interpret(r: RawReport, item: Item, ctx: UnderstandCtx, source: "cache" | "live"): ParsedReport {
  const { gazetteer, senderLastPlace } = ctx;
  const named = gazetteer.find(p => p.id === item.place_id);
  const last = gazetteer.find(p => p.id === senderLastPlace.get(r.sender_id));
  const gps = r.gps && nearestPlace(r.gps, gazetteer, CONFIG.GPS_SNAP_KM);
  const out: ParsedReport = {
    ...failed(r), status: "parsed", ai_source: source, language: item.language,
    english_summary: item.english_summary, need_type: item.need_type, vulnerable: item.vulnerable,
    water_level: item.water_level === "unknown" ? null : item.water_level,
    people_count: item.people_count < 0 ? null : item.people_count,
    firsthand: item.firsthand && !item.forwarded, forwarded: item.forwarded,
    checkable_detail: item.checkable_detail, location_text: item.location_text.trim() || null,
    observed_at: item.observed_minutes_ago < 0 ? null : r.sent_at - item.observed_minutes_ago,
    all_clear_scope: item.need_type === "all_clear" && item.all_clear_scope !== "not_applicable"
      ? item.all_clear_scope : null
  };
  let place: Place | undefined;
  if (gps) {
    place = gps;
    out.location_source = "gps";
    out.location_confidence = "exact";
    if (named && haversineKm(r.gps!, named) > CONFIG.FAR_KM) out.location_flags.push("gps_conflict");
  } else if (named) {
    // Require the same alias in the extracted phrase and original message.
    const matches = names(named).filter(a => contains(item.location_text, a) && contains(r.text, a));
    if (matches.length) {
      place = named;
      const ambiguous = matches.every(a => gazetteer.some(p => p !== named && names(p).includes(a)));
      if (ambiguous) out.location_flags.push("ambiguous");
      out.location_source = "text";
      out.location_confidence = ambiguous || named.kind === "locality" ? "area" : "exact";
    }
  }
  if (place) {
    out.place_id = place.id;
    if (last && haversineKm(place, last) > CONFIG.FAR_KM) out.location_flags.push("sender_elsewhere");
  } else {
    out.suggested_place_id = last?.id ?? null;
    out.ask_back = item.ask_back.trim() || CONFIG.ASK_BACK_FALLBACK;
  }
  return out;
}

export async function understandBatch(reports: RawReport[], ctx: UnderstandCtx, ai: AiGateway,
  cache: ItemCache | null): Promise<ParsedReport[]> {
  const gazetteer = ctx.gazetteer.map(({ id, name, aliases }) => ({ id, name, aliases }));
  const places = gazetteer.map(p => p.id);
  const schema = buildSchema(places);
  const result = reports.map(failed);
  const rows = reports.map((r, index) => ({ r, index })).filter(({r}) => r.text.trim());
  for (let i = 0; i < rows.length; i += CONFIG.UNDERSTAND_BATCH) {
    const batch = rows.slice(i, i + CONFIG.UNDERSTAND_BATCH);
    const answers = await memoItems(cache, cacheNs("understand"), batch,
      ({r}) => ({ text: r.text, channel: r.channel, places }), async missing => {
        const inputs = missing.map(({r}) => ({ report_id: r.id, channel: r.channel, text: r.text }));
        try {
          const { items } = await ai.generateJson({ task: "understand", system: UNDERSTAND_SYSTEM,
            input: JSON.stringify({ gazetteer, reports: inputs }), schema });
          return missing.map(({r}) => {
            const matches = items.filter(x => x.report_id === r.id);
            return matches.length === 1 ? matches[0] : undefined;
          });
        } catch (err) {
          if (!(err instanceof AiUnavailableError)) throw err;
          return missing.map(() => undefined);
        }
      });
    answers.forEach(({value, source}, n) => {
      const {r, index} = batch[n];
      if (value) result[index] = interpret(r, value, ctx, source);
    });
  }
  return result;
}
