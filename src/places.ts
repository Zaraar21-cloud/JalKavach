// Turns the place words in a message into a point. Gemini reads the words, but it never supplies
// coordinates: those only come from the sender's phone or from this list.
import { readFileSync } from "node:fs";
import type { CityFile } from "./city.ts";
import { haversineKm } from "./geo.ts";

export type Known = { name: string; lat: number; lng: number; radius: number; major?: boolean };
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
// Words that say what a place is, not which one.
const KINDS: [kind: string, test: RegExp][] = [
  ["study", /\b(college|university|institute|campus|polytechnic)\b/i], ["school", /\b(school|vidyalaya)\b/i], ["health", /\b(hospitals?|nursing home|health cent(re|er))\b/i], ["clinic", /\bclinic\b/i], ["rail", /\b(metro|railway|station|mmts|junction)\b/i],
  ["bus", /\b(bus|depot|stop|stand)\b/i], ["worship", /\b(temple|mandir|masjid|mosque|church|dargah|gurudwara|gudi|devalayam)\b/i], ["food", /\b(restaurant|hotel|cafe|bakery|biryani|kfc|mcdonald'?s|domino'?s)\b/i],
  ["stay", /\b(hotel|hostel|lodge|guest house)\b/i], ["fuel", /\b(petrol|fuel|pump|bunk|gas)\b/i], ["homes", /\b(apartments?|residency|towers?|colony|villas?|enclave|homes|heights|complex|building|nilayam)\b/i],
  ["shop", /\b(mall|mart|market|bazaar|supermarket|store|shop)\b/i], ["office", /\b(police|fire station|court|office)\b/i], ["sight", /\b(park|stadium|museum|fort|lake|cheruvu|theatre|cinema|hall|bridge|library|zoo|market)\b/i]];
const COMMON = new Set("the and of for in at on to a an near road street lane no number side area beside opposite behind front building block main cross circle x roads new old govt government general public private limited pvt ltd high junior senior degree primary upper model english medium boys girls mens womens ladies gents multi super speciality specialty speciality centre center science sciences technology engineering management studies arts commerce medical nursing sri shri sree smt dr st hyderabad telangana india deluxe residential society phase college school university institute campus hostel vidyalaya polytechnic hospital hospitals clinic nursing home homes health metro railway station mmts junction bus depot stop stand temple mandir masjid mosque church dargah gurudwara restaurant hotel cafe bakery biryani lodge guest house petrol fuel pump bunk gas filling apartment apartments residency tower towers colony villa villas enclave heights complex mall mart market bazaar supermarket store shop police court office park stadium museum fort lake cheruvu theatre cinema hall bridge library zoo".split(" "));
/** The words that tell one place from another, by sound. */
function tokens(name: string): string[] {
  const list = plain(name).split(" ").filter((w) => w.length > 1 && !/^\d+$/.test(w) && !COMMON.has(w)).map(sound).filter((t) => t.length > 1);
  return [...new Set(list)];
}
type Mark = { name: string; lat: number; lng: number; kind: string; names: string[][] };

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
  #byToken = new Map<string, Mark[]>();
  /** The better known names, shown to Gemini so that it can settle on one spelling. */
  readonly names: string[];

  constructor(city: CityFile, rows?: Row[], marks?: Row[]) {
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
      if (tokens(name).length || !/^[\x00-\x7F]*$/.test(name)) add({ name, lat, lng, radius: RADIUS[kind] ?? 800, ...(kind === "suburb" || kind === "town" ? { major: true } : {}) }, [name, ...others], kind === "suburb" || kind === "town"); // not an area called "School"
    for (const [name, lat, lng, kind, ...others] of marks ?? (JSON.parse(readFileSync(new URL("../data/landmarks-" + city.id + ".json", import.meta.url), "utf8")) as Row[])) {
      const names = [name, ...others].map(tokens).filter((t) => t.length);
      if (!names.length) continue;
      // A school is not a college, and people say which.
      const mark: Mark = { name, lat, lng, kind: kind === "study" && /\b(school|vidyalaya)\b/i.test(name) ? "school" : kind === "health" && /\bclinic\b/i.test(name) && !/hospital/i.test(name) ? "clinic" : kind, names };
      for (const t of new Set(names.flat())) this.#byToken.set(t, [...(this.#byToken.get(t) ?? []), mark]);
    }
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
  /**
   * The most exact spot the words clearly describe: a landmark, else the smallest area named, or nothing.
   * `area` holds the other places the sender named. Two places with one name are never guessed between.
   */
  find(words: string, area = ""): Known | null {
    const split = (t: string) => t.split(/[,;/]|\b(?:near(?:by)?|beside|opposite|behind|next to|close to|in front of|inside)\b/i).map((p) => p.trim()).filter(Boolean);
    const said = [...new Set([words.trim(), ...split(words)])].filter(Boolean), parts = [...new Set([...said, ...split(area)])];
    const lists = parts.map((p) => this.#matches(p)), clear = [...lists.map((l) => this.#one(l)), ...said.map((p) => this.#inside(p))].filter((k): k is Known => !!k);
    // The first area named leads. Another that is far from it belongs to some other place.
    const around = clear[0], close = clear.filter((k) => haversineKm(k, around) <= k.radius / 1000 + around.radius / 1000 + AREA_KM);
    for (const [i, p] of parts.entries()) {
      // "Malakpet" is the area, not its railway station. It takes "Malakpet station" to mean that.
      if (this.#index.has(sound(p)) && !KINDS.some(([, test]) => test.test(p))) continue;
      const mark = this.#landmark(p, close);
      if (mark) return mark;
    }
    if (around) {
      for (const list of lists) {
        const near = this.#one(list) ? [] : list.filter((k) => haversineKm(k, around) <= AREA_KM);
        if (near.length) return this.#one(near) ?? { ...around, radius: 3000 };
      }
      // "Sreenidhi road, Yamnampet, Ghatkesar": the smallest area is the closest one.
      return close.reduce((a, b) => (b.radius < a.radius ? b : a));
    }
    return null;
  }
  /** A college, hospital, station, shop or building, when the name fits and the area does not contradict it. */
  #landmark(words: string, areas: Known[]): Known | null {
    const asked = KINDS.filter(([, test]) => test.test(words)).map(([k]) => k), all = tokens(words);
    if (!all.length) return null;
    // Only names that share a word with the message are compared.
    const maybe = new Set(all.flatMap((t) => this.#byToken.get(t) ?? []));
    let best = Infinity, found: Mark[] = [];
    for (const m of maybe) {
      if (asked.length && !asked.includes(m.kind)) continue;
      for (const name of m.names) {
        const shared = name.filter((t) => all.includes(t)).length;
        if (shared !== name.length && shared !== all.length) continue;
        // One shared word is enough only with the kind of place ("Yashoda hospital") or for a known sight ("Charminar").
        // Then nothing may be left over either: "Ramesh house" is not the Ramesh Mohan Library.
        const loose = shared < 2 && !asked.length;
        if (loose && (!["sight", "rail", "bus"].includes(m.kind) || name.length !== all.length || all[0].length < 6)) continue; // "China" is not Chinna Cheruvu
        if (!asked.length && !name.some((t) => t.length >= 4 && all.includes(t))) continue;
        if (shared < 2 && !areas.length && name.length !== all.length) continue;
        const off = name.length + all.length - 2 * shared;
        if (off < best) [best, found] = [off, [m]];
        else if (off === best && !found.includes(m)) found.push(m);
      }
    }
    const near = (m: Mark) => Math.min(...areas.map((a) => haversineKm(a, m)));
    const inside = areas.length ? found.filter((m) => areas.some((a) => haversineKm(a, m) <= a.radius / 1000 + 2)).toSorted((a, b) => near(a) - near(b)) : found;
    if (!inside.length) return null;
    // Without an area, one word and a common kind of place could be any of several the map does not know.
    if (!areas.length && all.length < 2 && !["study", "health", "rail", "sight", "bus"].includes(inside[0].kind)) return null;
    const first = inside[0], other = inside.find((m) => haversineKm(m, first) > 0.6), wide = Math.max(...inside.map((m) => haversineKm(m, first)));
    // Several branches: the one inside the named area counts, if the next is clearly further away.
    const settled = !other || (areas.length > 0 && near(first) <= 1.2 && near(other) > near(first) + 0.8);
    if (!settled && wide > 1.6) return null;
    const exact = settled && (asked.length > 0 || all.length > 1 || !KINDS.some(([, test]) => test.test(first.name)));
    const known = ["study", "health", "rail", "sight", "bus", "homes"].includes(first.kind), area = areas[0]?.name;
    return { name: first.name + (!known && area && !first.name.includes(area) ? ", " + area : ""), lat: first.lat, lng: first.lng, radius: !exact ? 1000 : known ? RADIUS.landmark : 500 }; // temples and shops have namesakes the map misses
  }
  /** An area named inside a longer phrase, such as "Yashoda Hospital Malakpet". */
  #inside(phrase: string): Known | null {
    const t = " " + plain(phrase) + " ";
    const hit = this.#spoken.find((s) => s.words.length > 6 && s.words.length < t.length && t.includes(s.words));
    return hit ? this.#one(this.#matches(hit.words)) : null;
  }
  #one(list: Known[]): Known | null {
    if (!list.length) return null;
    if (list.every((k) => haversineKm(k, list[0]) < SAME_KM)) return list[0];
    // "Mehdipatnam" is the big one, not a lane with the same name. A name used all over the city stays open.
    const major = list.filter((k) => k.major);
    return major.length === 1 && list.length <= 3 ? major[0] : null;
  }
  /** Without Gemini: the longest known name that appears in the text, word for word. */
  mention(text: string): Known | null {
    const t = " " + plain(text) + " ";
    // Telugu and Hindi join endings to a name ("మలక్‌పేటలో"), and some phones drop the joiner inside it.
    const joined = sound(text), hit = this.#spoken.find((s) => s.words.length > 6 && (t.includes(s.words) || (/[^\x00-\x7F]/.test(s.words) && sound(s.words).length > 4 && joined.includes(sound(s.words)))));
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
