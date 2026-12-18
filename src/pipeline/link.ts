import { z } from "zod";
import { CONFIG, cacheNs } from "../config.ts";
import { haversineKm } from "../geo.ts";
import { RELATIONS, type IncidentRef, type Link, type Place, type ReportPair } from "../types.ts";
import { normalizeText } from "./understand.ts";
import { memoItems, type ItemCache } from "../ai/cache.ts";
import { AiUnavailableError, type AiGateway } from "../ai/gateway.ts";

export const RECONCILE_SYSTEM = "You compare a new flood report with earlier reports that may describe the same event at the same spot. For each item choose one relation. copy: the same message forwarded or repeated, adding no new observation. independent: a different observer describing the same event. update: newer information about the same event, such as a changed water level, a new headcount or an all-clear. contradiction: it disagrees with the earlier reports about a fact of the same event. unrelated: a different household, building or event. Set `related_report_id` to the earlier report it relates to most. In `basis`, quote the words that justify your choice, at most 20 words. If you are not sure the event is the same, answer unrelated.";

const schema = z.object({ relation: z.enum(RELATIONS), related_report_id: z.string(), basis: z.string() });

export function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0;
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    aa += a[i] ** 2;
    bb += b[i] ** 2;
  }
  return aa && bb ? Math.min(1, Math.max(-1, dot / Math.sqrt(aa * bb))) : 0;
}

export function jaccard(a: string, b: string): number {
  const words = (s: string) => new Set(normalizeText(s).split(/\s+/).filter(Boolean));
  const x = words(a), y = words(b);
  const common = [...x].filter(w => y.has(w)).length;
  return common ? common / (x.size + y.size - common) : 0;
}

function differentCounts(a: ReportPair, b: ReportPair) {
  return a.parsed.people_count !== null && b.parsed.people_count !== null &&
    a.parsed.people_count !== b.parsed.people_count;
}

function describe(p: ReportPair) {
  return { report_id: p.raw.id, summary: p.parsed.english_summary, text: p.raw.text };
}

async function reconcile(p: ReportPair, context: ReportPair[], ai: AiGateway, cache: ItemCache | null) {
  const earlier = context.slice(0, CONFIG.RECONCILE_CONTEXT).map(q => ({
    ...describe(q), same_sender: q.raw.sender_id === p.raw.sender_id
  }));
  const input = JSON.stringify({ new_report: describe(p), earlier });
  const valid = (a: z.infer<typeof schema>) => {
    const index = earlier.findIndex(q => q.report_id === a.related_report_id);
    return a.basis.trim() && index >= 0 && (a.relation !== "copy" || !differentCounts(p, context[index]));
  };
  try {
    const [result] = await memoItems(cache, cacheNs("reconcile"), [input], x => x, async () => {
      const answer = await ai.generateJson({ task: "reconcile", system: RECONCILE_SYSTEM, input, schema });
      return [valid(answer) ? answer : undefined];
    });
    const checked = schema.safeParse(result.value);
    if (checked.success && valid(checked.data)) return { ...checked.data, source: result.source };
  } catch (error) {
    if (!(error instanceof AiUnavailableError)) throw error;
  }
}

type LinkInput = {
  fresh: ReportPair[]; refs: IncidentRef[]; byId: Map<string, ReportPair>;
  vectors: Map<string, number[]>; places: Map<string, Place>; nextId: () => string;
};

export async function linkReports(input: LinkInput, ai: AiGateway, cache: ItemCache | null): Promise<Link[]> {
  const { byId, vectors, places, nextId } = input;
  const refs = input.refs.map(r => ({ ...r, report_ids: [...r.report_ids] }));
  const fresh = [...input.fresh].sort((a, b) => a.raw.sent_at - b.raw.sent_at);
  const placed = fresh.filter(p => p.parsed.status === "parsed" && places.has(p.parsed.place_id ?? ""));
  const texts = [...new Set(placed.map(p => p.parsed.english_summary))];
  try {
    const answers = await memoItems(cache, cacheNs("embed"), texts, x => x, missing => ai.embed(missing));
    const embeddings = new Map(texts.map((t, i) => [t, answers[i].value]));
    for (const p of placed) vectors.set(p.raw.id, embeddings.get(p.parsed.english_summary)!);
  } catch (error) {
    if (!(error instanceof AiUnavailableError)) throw error;
  }

  async function decide(p: ReportPair): Promise<Link> {
    const { raw, parsed } = p;
    const base: Link = { report_id: raw.id, decision: "unplaced", incident_id: null, relation: null,
      related_report_id: null, basis: null, similarity: null, source: "rule", review_incident_id: null };
    const place = places.get(parsed.place_id ?? "");
    if (!place || parsed.status === "failed") return base;
    const notice = parsed.need_type === "all_clear" || parsed.need_type === "info";
    const separate = (): Link => ({ ...base, decision: notice ? "noted" : "new", incident_id: notice ? null : nextId() });
    const candidates = refs.filter(ref => {
      const other = places.get(ref.place_id);
      return !ref.closed && other && Math.abs(raw.sent_at - ref.last_at) <= CONFIG.MERGE_WINDOW_MIN &&
        haversineKm(place, other) <= CONFIG.MERGE_RADIUS_KM;
    }).map(ref => {
      const ranked = ref.report_ids.map(id => byId.get(id)).filter((q): q is ReportPair =>
        q?.parsed.status === "parsed").map(q => {
        const a = vectors.get(raw.id), b = vectors.get(q.raw.id);
        const similarity = a && b ? cosine(a, b) : jaccard(parsed.english_summary, q.parsed.english_summary);
        const rank = a && b ? similarity : similarity >= CONFIG.LEXICAL_MERGE ? Math.max(CONFIG.SIM_MERGE, similarity) : 0;
        return { q, similarity, rank };
      }).sort((a, b) => b.rank - a.rank || b.similarity - a.similarity);
      return { ref, ranked, exact: Number(ref.place_id === place.id) };
    }).filter(c => c.ranked.length).sort((a, b) =>
      (notice ? b.exact - a.exact : b.ranked[0].rank - a.ranked[0].rank) || b.ref.last_at - a.ref.last_at);

    const distinctLandmark = (ref: IncidentRef) => place.kind === "landmark" && ref.place_id !== place.id &&
      places.get(ref.place_id)?.kind === "landmark";
    if (!notice) {
      for (const { ref, ranked } of candidates) {
        if (distinctLandmark(ref)) continue;
        const copy = ranked.find(({ q }) => !differentCounts(p, q) && jaccard(raw.text, q.raw.text) >= CONFIG.COPY_JACCARD);
        if (copy) return { ...base, decision: "linked", incident_id: ref.id, relation: "copy",
          related_report_id: copy.q.raw.id, similarity: copy.similarity, basis: "Repeated wording" };
      }
    }
    if (!candidates.length) return separate();
    const { ref, ranked } = candidates[0];
    const best = ranked[0];
    base.similarity = best.similarity;
    if (!notice && best.rank < CONFIG.SIM_DIFFERENT) return separate();
    const answer = await reconcile(p, ranked.map(r => r.q), ai, cache);
    if (answer?.relation === "unrelated") return { ...separate(), source: answer.source, basis: answer.basis };
    if (answer) return { ...base, decision: "linked", incident_id: ref.id, ...answer };

    base.source = "fallback";
    if (!notice && (best.rank < CONFIG.SIM_MERGE || distinctLandmark(ref))) {
      return { ...separate(), decision: "review", review_incident_id: ref.id };
    }
    const prior = ranked.find(({ q }) => q.raw.sender_id === raw.sender_id &&
      q.parsed.need_type !== "info" && q.parsed.need_type !== "all_clear");
    const relation = prior || parsed.need_type === "info" ? "update" : notice ? "contradiction" : "independent";
    return { ...base, decision: "linked", incident_id: ref.id, relation,
      related_report_id: (prior ?? best).q.raw.id, basis: "Rule fallback without a valid reconciliation" };
  }

  const links: Link[] = [];
  for (const p of fresh) {
    const link = await decide(p);
    links.push(link);
    if (!link.incident_id) continue;
    const ref = refs.find(r => r.id === link.incident_id);
    if (ref) {
      ref.report_ids.push(p.raw.id);
      ref.last_at = Math.max(ref.last_at, p.raw.sent_at);
    } else {
      refs.push({ id: link.incident_id, place_id: p.parsed.place_id!, report_ids: [p.raw.id],
        last_at: p.raw.sent_at, closed: false });
    }
  }
  return links;
}
