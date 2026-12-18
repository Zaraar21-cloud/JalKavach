// Shortest way along real streets, from the same OpenStreetMap extract the map draws.
// Used to move demo crews. It knows nothing about water depth, so it is never shown as a safe route.
import { readFileSync } from "node:fs";

export type Spot = { lat: number; lng: number };
const MX = Math.cos((17.38 * Math.PI) / 180) * 111320, MY = 110574;
export const metres = (a: Spot, b: Spot) => Math.hypot((a.lng - b.lng) * MX, (a.lat - b.lat) * MY);

export class Roads {
  private spots: Spot[] = [];
  private edges: { to: number; d: number }[][] = [];
  private grid = new Map<string, number[]>();

  constructor(file: string | URL = new URL("../public/geo/base.json", import.meta.url)) {
    const ids = new Map<string, number>();
    const node = ([lng, lat]: number[]) => {
      const key = lng + "," + lat;
      let n = ids.get(key);
      if (n === undefined) {
        ids.set(key, (n = this.spots.length));
        this.spots.push({ lat, lng });
        this.edges.push([]);
      }
      return n;
    };
    for (const f of JSON.parse(readFileSync(file, "utf8")).features) {
      if (!["major", "medium", "minor"].includes(f.properties.kind)) continue;
      for (const line of f.geometry.coordinates) for (let i = 1; i < line.length; i++) {
        const a = node(line[i - 1]), b = node(line[i]);
        // Larger roads are a little quicker, so crews prefer them when the choice is close.
        const d = metres(this.spots[a], this.spots[b]) * (f.properties.kind === "minor" ? 1.25 : 1);
        this.edges[a].push({ to: b, d });
        this.edges[b].push({ to: a, d });
      }
    }
    this.keepConnected();
    this.spots.forEach((p, n) => {
      if (!this.edges[n].length) return;
      const key = this.cell(p);
      this.grid.set(key, [...(this.grid.get(key) ?? []), n]);
    });
  }

  /** Drops small islands of street that join nothing, so every remaining pair has a way. */
  private keepConnected() {
    const group = new Int32Array(this.spots.length).fill(-1);
    let best = -1, size = 0;
    for (let s = 0; s < group.length; s++) {
      if (group[s] >= 0) continue;
      const queue = [s];
      group[s] = s;
      for (let i = 0; i < queue.length; i++) for (const { to } of this.edges[queue[i]]) if (group[to] < 0) { group[to] = s; queue.push(to); }
      if (queue.length > size) [best, size] = [s, queue.length];
    }
    for (let n = 0; n < group.length; n++) if (group[n] !== best) this.edges[n] = [];
  }
  private cell(p: Spot, dx = 0, dy = 0) {
    return Math.floor(p.lng * 200) + dx + "/" + (Math.floor(p.lat * 200) + dy);
  }
  private nearest(p: Spot): number {
    let best = -1, far = 900; // metres
    for (let x = -2; x <= 2; x++) for (let y = -2; y <= 2; y++) for (const n of this.grid.get(this.cell(p, x, y)) ?? []) {
      const d = metres(p, this.spots[n]);
      if (d < far) [best, far] = [n, d];
    }
    return best;
  }

  /** A* from a to b. Falls back to a straight line where there are no mapped streets. */
  path(a: Spot, b: Spot): Spot[] {
    const start = this.nearest(a), goal = this.nearest(b);
    if (start < 0 || goal < 0 || start === goal) return [a, b];
    const cost = new Map([[start, 0]]), from = new Map<number, number>(), done = new Set<number>();
    const heap: [number, number][] = [[0, start]];
    const push = (item: [number, number]) => {
      let i = heap.push(item) - 1;
      for (let up = (i - 1) >> 1; i > 0 && heap[up][0] > heap[i][0]; i = up, up = (i - 1) >> 1) [heap[i], heap[up]] = [heap[up], heap[i]];
    };
    const pop = () => {
      const top = heap[0], last = heap.pop()!;
      if (heap.length) {
        heap[0] = last;
        for (let i = 0; ; ) {
          const l = 2 * i + 1, r = l + 1;
          let m = i;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          [heap[i], heap[m]] = [heap[m], heap[i]];
          i = m;
        }
      }
      return top[1];
    };
    while (heap.length) {
      const n = pop();
      if (n === goal) break;
      if (done.has(n)) continue;
      done.add(n);
      for (const { to, d } of this.edges[n]) {
        const next = cost.get(n)! + d;
        if (next >= (cost.get(to) ?? Infinity)) continue;
        cost.set(to, next);
        from.set(to, n);
        push([next + metres(this.spots[to], this.spots[goal]), to]);
      }
    }
    if (!from.has(goal)) return [a, b];
    const way: Spot[] = [b];
    for (let n: number | undefined = goal; n !== undefined; n = from.get(n)) way.push(this.spots[n]);
    return [...way, a].reverse();
  }
}

/** The point `far` metres along a path, and the rest of the path from there. */
export function along(path: Spot[], far: number): { point: Spot; rest: Spot[] } {
  let left = far;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i], d = metres(a, b);
    if (d >= left && d > 0) {
      const t = left / d, point = { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
      return { point, rest: [point, ...path.slice(i)] };
    }
    left -= d;
  }
  const point = path.at(-1)!;
  return { point, rest: [point] };
}
