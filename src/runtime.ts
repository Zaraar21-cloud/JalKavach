import { ItemCache } from "./ai/cache.ts";
import { AiUnavailableError, createLiveGateway, type AiGateway } from "./ai/gateway.ts";
import { CONFIG } from "./config.ts";
import { deriveIncident } from "./pipeline/evidence.ts";
import { explainPlan } from "./pipeline/explain.ts";
import { linkReports } from "./pipeline/link.ts";
import { understandBatch } from "./pipeline/understand.ts";
import type { LoadedData } from "./types.ts";

export const defaultPipeline = { understandBatch, linkReports, deriveIncident, explainPlan };
export type Pipeline = Omit<typeof defaultPipeline, "explainPlan"> & { explainPlan?: typeof explainPlan };
export type Dependencies = {
  data: LoadedData;
  ai: AiGateway;
  /** Opens one visitor's view of the gateway. Called again on reset. Defaults to `ai`. */
  openAi?: () => AiGateway;
  cache: ItemCache | null;
  pipeline?: Pipeline;
};

// No key or network required. Uncached explanation text is optional. The planner
// already provides a labelled rule reason. Missing inputs for decisions count as failures.
export function cacheOnlyGateway(): AiGateway {
  let failures = 0;
  function unavailable(task: string): never {
    if (task !== "explain") failures++;
    throw new AiUnavailableError("No cached answer for " + task);
  }
  return {
    generateJson: async req => unavailable(req.task),
    embed: async () => unavailable("embed"),
    stats: () => ({ live_calls: 0, failures, degraded: failures > 0, last_model: null }),
  };
}

// Visitors share one rate budget, but a failure in one session must not mark another session's plan stale.
export function sessionGateway(shared: AiGateway): AiGateway {
  const stats = { live_calls: 0, failures: 0, last_model: null as string | null, degraded: false };
  async function tracked<R>(work: Promise<R>): Promise<R> {
    try {
      const result = await work;
      stats.live_calls++;
      stats.degraded = false;
      stats.last_model = shared.stats().last_model;
      return result;
    } catch (error) {
      stats.failures++;
      stats.degraded = true;
      throw error;
    }
  }
  return {
    generateJson: req => tracked(shared.generateJson(req)),
    embed: async texts => texts.length ? tracked(shared.embed(texts)) : [],
    stats: () => ({ ...stats }),
  };
}

export function liveDependencies(data: LoadedData): Dependencies {
  const shared = process.env.GEMINI_API_KEY ? createLiveGateway() : null;
  return {
    data,
    ai: shared ?? cacheOnlyGateway(),
    openAi: () => shared ? sessionGateway(shared) : cacheOnlyGateway(),
    cache: new ItemCache(CONFIG.CACHE_FILE, { write: process.env.AI_CACHE_WRITE === "1" }),
  };
}
