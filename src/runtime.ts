import { existsSync } from "node:fs";
import type {
  Evidence,
  Incident,
  IncidentRef,
  Link,
  LoadedData,
  ParsedReport,
  Place,
  Plan,
  PublicState,
  Question,
  RawReport,
  ReportPair,
  Resource,
} from "./types.ts";
import { CONFIG } from "./config.ts";

type Gateway = { stats(): Omit<PublicState["ai"], "cache_hits" | "plan_as_of"> };
type Cache = { hits: number } | null;
type Services = [ai: Gateway, cache: Cache];
export interface Pipeline {
  understandBatch(
    reports: RawReport[],
    ctx: { gazetteer: Place[]; senderLastPlace: Map<string, string> },
    ...services: Services
  ): Promise<ParsedReport[]>;
  linkReports(
    input: {
      fresh: ReportPair[];
      refs: IncidentRef[];
      byId: Map<string, ReportPair>;
      vectors: Map<string, number[]>;
      places: Map<string, Place>;
      nextId: () => string;
    },
    ...services: Services
  ): Promise<Link[]>;
  deriveIncident(
    ref: IncidentRef,
    reports: ReportPair[],
    links: Map<string, Link>,
    ctx: { place: Place; dispatched: Resource[]; now: number; prev: Incident | null },
  ): { incident: Incident; evidence: Map<string, Evidence> };
  explainPlan?(
    plan: Plan,
    questions: Question[],
    ctx: { incidents: Map<string, Incident>; resources: Map<string, Resource>; places: Map<string, Place> },
    ...services: Services
  ): Promise<{ plan: Plan; questions: Question[] }>;
}
export type Dependencies = { ai: Gateway; cache: Cache; data: LoadedData; pipeline?: Pipeline };

// Keep independent branches testable while the AI modules land. Never substitute test data in production.
export const moduleURL = (path: string) => new URL(path, import.meta.url);
export const coreModules = ["./pipeline/understand.ts", "./pipeline/link.ts", "./pipeline/evidence.ts"];
export async function loadPipeline(): Promise<Pipeline> {
  const parts = await Promise.all(coreModules.map((path) => import(moduleURL(path).href)));
  const explain = moduleURL("./pipeline/explain.ts");
  return {
    understandBatch: parts[0].understandBatch,
    linkReports: parts[1].linkReports,
    deriveIncident: parts[2].deriveIncident,
    explainPlan: existsSync(explain) ? (await import(explain.href)).explainPlan : undefined,
  };
}
export async function liveDependencies(data: LoadedData): Promise<Dependencies> {
  const missing = [...coreModules, "./ai/gateway.ts", "./ai/cache.ts"].filter(
    (p) => !existsSync(moduleURL(p)),
  );
  if (missing.length)
    throw Error("Merge the T2–5 modules before starting the live server: " + missing.join(", "));
  const { createLiveGateway } = await import(moduleURL("./ai/gateway.ts").href);
  const { ItemCache } = await import(moduleURL("./ai/cache.ts").href);
  return {
    data,
    ai: createLiveGateway(),
    cache: new ItemCache(CONFIG.CACHE_FILE, { write: process.env.AI_CACHE_WRITE === "1" }),
    pipeline: await loadPipeline(),
  };
}
