import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

/** JSON with object keys sorted, so equal keys hash the same whatever order they were built in. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v) => v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v);
}
const hash = (key: unknown) => createHash("sha256").update(stableJson(key)).digest("hex");

/** Per-item cache of model answers: namespace -> key hash -> value. */
export class ItemCache {
  hits = 0;
  #file: string | null;
  #write: boolean;
  #spaces = new Map<string, Map<string, unknown>>();

  constructor(file: string | null, opts: { write: boolean }) {
    this.#file = file;
    this.#write = opts.write;
    if (!file || !existsSync(file)) return;
    try {
      const data = JSON.parse(readFileSync(file, "utf8")) as Record<string, Record<string, unknown>>;
      for (const [ns, items] of Object.entries(data)) this.#spaces.set(ns, new Map(Object.entries(items)));
    } catch (error) {
      console.warn(`Ignoring unreadable AI cache ${file}: ${(error as Error).message}`);
    }
  }

  get<T>(ns: string, key: unknown): T | undefined {
    const value = this.#spaces.get(ns)?.get(hash(key));
    if (value !== undefined) this.hits++;
    return value as T | undefined;
  }

  set(ns: string, key: unknown, value: unknown): void {
    let space = this.#spaces.get(ns);
    if (!space) this.#spaces.set(ns, space = new Map());
    space.set(hash(key), value);
  }

  flush(): void {
    if (!this.#file || !this.#write) return;
    const data = Object.fromEntries([...this.#spaces].map(([ns, items]) => [ns, Object.fromEntries(items)]));
    const temp = this.#file + ".tmp"; // write then rename, so a crash cannot leave half a file
    writeFileSync(temp, stableJson(data) + "\n");
    renameSync(temp, this.#file);
  }
}

/**
 * Looks every item up and fetches only the missing ones in one call. Results line up with `items`.
 * `fetchMissing` must return one value per missing item; `undefined` means "no answer" and is not cached.
 */
export async function memoItems<I, O>(cache: ItemCache | null, ns: string, items: I[], keyOf: (item: I) => unknown,
  fetchMissing: (missing: I[]) => Promise<O[]>): Promise<{ value: O; source: "cache" | "live" }[]> {
  const out = new Array<{ value: O; source: "cache" | "live" }>(items.length);
  const missing: number[] = [];
  items.forEach((item, i) => {
    const value = cache?.get<O>(ns, keyOf(item));
    if (value === undefined) missing.push(i);
    else out[i] = { value, source: "cache" };
  });
  if (!missing.length) return out;
  const fetched = await fetchMissing(missing.map((i) => items[i]));
  if (fetched.length !== missing.length) throw new Error(`Expected ${missing.length} answers, got ${fetched.length}`);
  missing.forEach((i, n) => {
    const value = fetched[n];
    if (value !== undefined) cache?.set(ns, keyOf(items[i]), value);
    out[i] = { value, source: "live" };
  });
  return out;
}
