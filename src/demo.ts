// A showcase for judges: reports based on real Hyderabad floods arrive at random, and the demo
// crews carry out whatever the administrator approves. Everything it adds is marked as demo,
// shown as demo, and can be cleared without touching real records.
import type { CityFile } from "./city.ts";
import { along, metres, type Roads, type Spot } from "./roads.ts";

export const GAP_MS = { min: 25_000, max: 120_000 };
const SPEED = 42; // metres a second. Much faster than a real boat, so a rescue fits in a pitch.
const PAUSE = 3500; // how long boarding and landing take
const TICK = 1000;

export type DemoUnit = { id: string; point: Spot; stops: { caseId: string; seats: number }[]; aboard: { caseId: string; seats: number }[]; arrived: boolean };
/** What the demo may do. The service behind it applies the same rules as for a real crew. */
export type Stage = {
  units(): DemoUnit[];
  target(caseId: string): Spot | null;
  relief(unitId: string): Spot | null;
  move(unitId: string, point: Spot, way: Spot[]): void;
  arrive(unitId: string, caseId: string): void;
  board(unitId: string, caseId: string): void;
  land(unitId: string): void;
  report(report: CityFile["demo"]["reports"][number], ageMs: number): void;
};
type Leg = { goal: string; way: Spot[]; until: number };

export class Demo {
  #stage: Stage;
  #city: CityFile;
  #roads: () => Roads;
  #random: () => number;
  #legs = new Map<string, Leg>();
  #timers: NodeJS.Timeout[] = [];
  next = 0; // index of the next report
  nextAt: number | null = null;

  constructor(stage: Stage, city: CityFile, roads: () => Roads, random = Math.random) {
    this.#stage = stage;
    this.#city = city;
    this.#roads = roads;
    this.#random = random;
  }
  get running() {
    return this.#timers.length > 0;
  }
  start(now = Date.now()) {
    if (this.running) return;
    const { reports, opening } = this.#city.demo;
    // The first few are already waiting, so the desk never opens on an empty map.
    for (; this.next < opening; this.next++) this.#stage.report(reports[this.next], (opening - this.next) * 70_000);
    this.nextAt = now + this.gap();
    const tick = setInterval(() => this.tick(Date.now()), TICK);
    tick.unref();
    this.#timers = [tick];
  }
  stop() {
    for (const t of this.#timers) clearInterval(t);
    this.#timers = [];
    this.nextAt = null;
  }
  reset() {
    this.stop();
    this.#legs.clear();
    this.next = 0;
  }
  gap() {
    return Math.round(GAP_MS.min + this.#random() * (GAP_MS.max - GAP_MS.min));
  }

  releaseRoute(id: string) { this.#legs.delete(id); }
  tick(now: number, seconds = TICK / 1000) {
    const { reports } = this.#city.demo;
    if (this.nextAt !== null && now >= this.nextAt) {
      if (this.next < reports.length) this.#stage.report(reports[this.next++], 0);
      this.nextAt = this.next < reports.length ? now + this.gap() : null;
    }
    for (const u of this.#stage.units()) this.#drive(u, now, seconds);
  }

  /** Brings the next report in at once, so nobody waits for the timer during a pitch. */
  send(now = Date.now()) {
    const { reports } = this.#city.demo;
    if (!this.running || this.next >= reports.length) return false;
    this.#stage.report(reports[this.next++], 0);
    this.nextAt = this.next < reports.length ? now + this.gap() : null;
    return true;
  }

  #drive(u: DemoUnit, now: number, seconds: number) {
    // The goal names the point too, so a better location from the sender turns the boat at once.
    const stop = u.stops[0], at = stop && this.#stage.target(stop.caseId);
    const goal = stop ? "case:" + stop.caseId + (at ? "@" + at.lat + "," + at.lng : "") : u.aboard.length ? "relief" : "";
    if (!goal) return void this.#legs.delete(u.id);
    let leg = this.#legs.get(u.id);
    if (leg?.goal !== goal) {
      const to = stop ? at : this.#stage.relief(u.id);
      if (!to) return;
      leg = { goal, way: this.#roads().path(u.point, to), until: 0 };
      this.#legs.set(u.id, leg);
    }
    if (leg.until) {
      if (now < leg.until) return;
      this.#legs.delete(u.id);
      return stop ? this.#stage.board(u.id, stop.caseId) : this.#stage.land(u.id);
    }
    const { point, rest } = along(leg.way, SPEED * seconds);
    leg.way = rest;
    const there = rest.length < 2 || metres(point, rest.at(-1)!) < 4;
    this.#stage.move(u.id, there ? rest.at(-1)! : point, there ? [] : rest);
    if (!there) return;
    leg.until = now + PAUSE;
    if (stop && !u.arrived) this.#stage.arrive(u.id, stop.caseId);
  }
}
