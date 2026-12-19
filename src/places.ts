// Turns the place words in a message into a point. Gemini reads the words, but it never supplies
// coordinates: those only come from the sender's phone or from this list.
import { readFileSync } from "node:fs";
import type { CityFile } from "./city.ts";
import { haversineKm } from "./geo.ts";

export type Known = { name: string; lat: number; lng: number; radius: number };
type Row = [name: string, lat: number, lng: number, kind: string, ...others: string[]];
const RADIUS: Record<string, number> = { landmark: 250, locality: 400, neighbourhood: 500, village: 900, suburb: 1000, town: 1500 };
const SAME_KM = 1.5; // two entries this close are one place
const AREA_KM = 5; // "Sai Nagar, Uppal" means the Sai Nagar near Uppal

export const NO_PLACE = "Location not given"; // replaced once the report has a pin

const plain = (s: string) => s.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
/** One key for the many Latin spellings of an Indian name: Chaderghat, Chadarghat, Chaadar Ghaat. */
export function sound(s: string): string {
  const t = plain(s);
  if (!/^[a-z0-9 ]*$/.test(t)) return t.replaceAll(" ", "");
  return t.replace(/[^a-z0-9]/g, "").replace(/ee|ii/g, "i").replace(/oo|uu|ou/g, "u").replace(/aa/g, "a").replace(/ph/g, "f").replace(/([bcdgjkpt])h/g, "$1")
    .replace(/sh/g, "s").replace(/w/g, "v").replace(/z/g, "j").replace(/y$/, "i").replace(/(.)\1+/g, "$1").replace(/(?<=.)[aeu](?=.)/g, "a");
}
const EXTRA = /\b(near|opposite|opp|behind|beside|at|in|the|area|side|circle|cross ?roads?|x ?roads?|bridge|metro( station)?|railway station|bus (stand|stop|depot)|main road|road|lane|street|basti|hyderabad|telangana|no)\b|\d+/gi;
function distance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

export class Places {
  #index = new Map<string, Known[]>();
  #spoken: { words: string; known: Known }[] = [];
  #all: Known[] = [];
  /** The better known names, shown to Gemini so that it can settle on one spelling. */
  readonly names: string[];

  constructor(city: CityFile, rows?: Row[]) {
    const well: string[] = [];
    const add = (known: Known, names: string[], shown: boolean) => {
      if (shown) well.push(known.name);
      this.#all.push(known);
      for (const n of new Set(names)) {
        const key = sound(n), list = this.#index.get(key) ?? [];
        if (key.length < 3) continue;
        // Curated places come first and win over a nearby entry with the same name.
        if (!list.some((k) => haversineKm(k, known) < SAME_KM)) list.push(known);
        this.#index.set(key, list);
        this.#spoken.push({ words: " " + plain(n) + " ", known });
      }
    };
    for (const l of city.localities) add({ name: l.name, lat: l.lat, lng: l.lng, radius: RADIUS.locality }, [l.name, ...l.aliases], true);
    for (const p of city.places) add({ name: p.name, lat: p.lat, lng: p.lng, radius: RADIUS.landmark }, [p.name], true);
    for (const [name, lat, lng, kind, ...others] of rows ?? (JSON.parse(readFileSync(new URL("../data/places-" + city.id + ".json", import.meta.url), "utf8")) as Row[]))
      add({ name, lat, lng, radius: RADIUS[kind] ?? 800 }, [name, ...others], kind === "suburb" || kind === "town");
    this.names = [...new Set(well)];
    this.#spoken.sort((a, b) => b.words.length - a.words.length);
  }

  #matches(words: string): Known[] {
    for (const text of [words, words.replace(EXTRA, " ")]) {
      const key = sound(text);
      if (key.length < 3) continue;
      const exact = this.#index.get(key);
      if (exact) return exact;
      if (key.length < 6) continue;
      // One slip is a typing error. Two can be a different place, so those are asked about instead.
      const close: Known[] = [];
      for (const [other, list] of this.#index)
        if (other[0] === key[0] && other.at(-1) === key.at(-1) && distance(key, other, 1) <= 1) close.push(...list);
      if (close.length) return close;
    }
    return [];
  }
  /** One clear match, or nothing. Two places with one name are never guessed between. */
  find(words: string, area = ""): Known | null {
    const parts = words.split(/,| near | opposite | behind /i).map((p) => p.trim()).filter(Boolean);
    const around = area || parts.length > 1 ? this.#one(this.#matches(area || parts.at(-1)!)) : null;
    for (const part of new Set([words, ...parts])) {
      const list = this.#matches(part);
      const clear = this.#one(list);
      if (clear) return clear;
      const near = around ? list.filter((k) => haversineKm(k, around) <= AREA_KM) : [];
      if (near.length) return this.#one(near) ?? (around && { ...around, radius: 3000 });
    }
    return around;
  }
  #one(list: Known[]): Known | null {
    return list.length && list.every((k) => haversineKm(k, list[0]) < SAME_KM) ? list[0] : null;
  }
  /** Without Gemini: the longest known name that appears in the text, word for word. */
  mention(text: string): Known | null {
    const t = " " + plain(text) + " ";
    const hit = this.#spoken.find((s) => s.words.length > 6 && t.includes(s.words));
    return hit ? this.#one(this.#matches(hit.words)) : null;
  }
  /** A name people know for a shared pin. */
  beside(p: { lat: number; lng: number }): string {
    const best = this.#all.reduce((a, b) => (haversineKm(p, b) < haversineKm(p, a) ? b : a));
    return haversineKm(p, best) < 2 ? "Near " + best.name : "Shared location";
  }
}

/** Coordinates written out, or inside a full maps link. */
export function written(text: string): { lat: number; lng: number } | null {
  const m = text.match(/(?<![\d.])(\d{1,2}\.\d{3,})\s*(?:,|%2C|\s)\s*(\d{2,3}\.\d{3,})/i);
  return m ? { lat: +m[1], lng: +m[2] } : null;
}
