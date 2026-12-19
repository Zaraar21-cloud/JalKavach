// The same classification drives the queue, counters, detail badges and map.
// Evidence strength is a separate attribute. A weak source still needs review.
export const categories = {
  critical: { label: "Critical", symbol: "siren", hint: "Immediate attention" },
  high: { label: "High", symbol: "priority", hint: "Urgent help needed" },
  moderate: { label: "Moderate", symbol: "watch", hint: "Assistance needed" },
  info: { label: "Info", symbol: "observation", hint: "Flood observations" },
};
const bands = Object.keys(categories);
const recentLimit = 10;
export const reportFilters = {
  ...categories,
  recent: { label: "Recent", symbol: "log", hint: "Latest " + recentLimit + " reports and reminders, newest first" },
};

// Every report is in exactly one half of each pair, so verified + unverified and
// located + unlocated both add up to the total. Verified means the administrator approved it.
export const rings = {
  total: { label: "Total", symbol: "reports", hint: "Every report received", has: () => true },
  verified: { label: "Verified", symbol: "check", hint: "Approved by the administrator", has: (c) => !!c.approved },
  unverified: { label: "Unverified", symbol: "ask", hint: "Waiting for approval", has: (c) => !c.approved },
  located: { label: "Location", symbol: "pin", hint: "Reports with a point on the map", has: (c) => !!c.point },
  unlocated: { label: "No location", symbol: "nopin", hint: "Reports that still need a point", has: (c) => !c.point },
};
export function ringCounts(cases) {
  return Object.fromEntries(Object.entries(rings).map(([key, { has }]) => [key, cases.filter(has).length]));
}
export function urgency(c, reading) {
  const reported = c.priority === "critical" ? "critical" : c.priority === "urgent" ? "high" : c.people ? "moderate" : "info";
  const suggested = bands.indexOf(reading?.band);
  return suggested >= 0 && suggested < bands.indexOf(reported) ? reading.band : reported;
}

const normalize = (text) => text.normalize("NFKC").toLowerCase();
export function emergencies(data, scope = "open", band = "", query = "", ring = "") {
  const counts = { critical: 0, high: 0, moderate: 0, info: 0 };
  const order = new Map((data.brief?.order ?? []).map((id, i) => [id, i]));
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
  const crews = new Map();
  if (terms.length) {
    for (const u of data.units)
      for (const s of [...u.stops, ...u.aboard]) crews.set(s.caseId, (crews.get(s.caseId) || "") + " " + u.name);
  }
  let open = 0, devices = 0;
  const matches = [];
  for (const c of data.cases) {
    const r = data.brief?.cases[c.id];
    const key = urgency(c, r);
    if (!c.closed) open++;
    if (c.device) devices++;
    if ((scope === "devices" && !c.device) || (scope === "closed" && !c.closed) || (scope === "open" && c.closed)) continue;
    if (ring && !rings[ring].has(c)) continue;
    counts[key]++;
    if (band && band !== "recent" && key !== band) continue;
    if (terms.length) {
      const text = normalize([c.place, c.details, "#" + c.id.slice(0, 6), c.priority, categories[key].label,
        crews.get(c.id), c.depth, c.closed, r?.summary, c.device ? "phone" : "", c.approved ? "approved" : "unverified", r?.tier === "weak" ? "weak evidence" : "", c.point ? "" : "no location"].join(" "));
      if (!terms.every((word) => text.includes(word))) continue;
    }
    matches.push({ c, rank: bands.indexOf(key), handled: !!c.people && c.picked + c.assigned >= c.people });
  }
  const recent = Math.min(recentLimit, Object.values(counts).reduce((sum, n) => sum + n, 0));
  if (band === "recent") {
    matches.sort((a, b) => (b.c.raisedAt ?? b.c.created) - (a.c.raisedAt ?? a.c.created));
    matches.splice(recentLimit);
  } else matches.sort((a, b) => Number(!!a.c.closed) - Number(!!b.c.closed) ||
    (a.c.closed ? (b.c.updated - a.c.updated || b.c.created - a.c.created) :
      a.rank - b.rank || Number(a.handled) - Number(b.handled) ||
      (order.get(a.c.id) ?? -1) - (order.get(b.c.id) ?? -1) || b.c.created - a.c.created));
  return { counts, recent, open, devices, total: data.cases.length, rows: matches.map(({ c }) => c) };
}
