import type { Engine } from "./engine.ts";
import { CONFIG } from "./config.ts";

export class SessionStore {
  private entries = new Map<string, { engine: Engine; time: number }>();
  private make: () => Engine;
  private max: number;
  private now: () => number;
  private ttl: number;
  constructor(make: () => Engine, opts: { max?: number; ttlMs?: number; now?: () => number } = {}) {
    this.make = make;
    this.max = opts.max ?? CONFIG.MAX_SESSIONS;
    this.ttl = opts.ttlMs ?? CONFIG.SESSION_TTL_MS;
    this.now = opts.now ?? Date.now;
  }
  get size() {
    return this.entries.size;
  }
  get(id: string) {
    const time = this.now();
    for (const [key, x] of this.entries) if (time - x.time >= this.ttl) this.entries.delete(key);
    const engine = this.entries.get(id)?.engine ?? this.make();
    this.entries.delete(id);
    this.entries.set(id, { engine, time });
    if (this.size > this.max) this.entries.delete(this.entries.keys().next().value!);
    return engine;
  }
}
