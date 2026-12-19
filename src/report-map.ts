// Public cells expose regional activity only. Keep addresses, estimates of
// group size, contact details, times and exact coordinates inside the desk.
export const waterLevels = ["unknown", "ankle", "knee", "waist", "chest"] as const;
export const HOURS = 6;
type Observation = {
  owner: string;
  point?: { lat: number; lng: number };
  created: number;
  closed?: string;
  depth?: (typeof waterLevels)[number];
};

export function recent(report: Observation, now: number) {
  return !report.closed && report.created <= now && report.created > now - HOURS * 3600000;
}

export function reportMap(reports: Observation[], now = Date.now()) {
  const cells = new Map<string, { lat: number; lng: number; level: number; owners: Set<string> }>();
  // A fixed 0.002° grid is roughly 220 m across in Hyderabad. Boundaries
  // stay fixed while the map moves. Multiple reports from one browser count once.
  for (const r of reports) {
    if (!r.point || !recent(r, now)) continue;
    const x = Math.floor(r.point.lng * 500),
      y = Math.floor(r.point.lat * 500);
    const key = x + "/" + y;
    const cell = cells.get(key) ?? {
      lat: (y + 0.5) / 500,
      lng: (x + 0.5) / 500,
      level: 0,
      owners: new Set<string>(),
    };
    cell.owners.add(r.owner);
    cell.level = Math.max(cell.level, waterLevels.indexOf(r.depth ?? "unknown"));
    cells.set(key, cell);
  }
  return {
    hours: HOURS,
    cells: Array.from(cells.values(), ({ lat, lng, level, owners }) => ({
      lat,
      lng,
      level,
      count: owners.size,
    })),
  };
}
