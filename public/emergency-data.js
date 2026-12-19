// The same classification drives the queue, counters, detail badges and map.
// Evidence strength is a separate attribute. A weak source still needs review.
export const categories = {
  critical: { label: "Critical", symbol: "siren", hint: "Immediate attention" },
  high: { label: "High", symbol: "priority", hint: "Urgent help needed" },
  moderate: { label: "Moderate", symbol: "watch", hint: "Assistance needed" },
  info: { label: "Info", symbol: "observation", hint: "Flood observations" },
};
const bands = Object.keys(categories);
export function urgency(c, reading) {
  const reported = c.priority === "critical" ? "critical" : c.priority === "urgent" ? "high" : c.people ? "moderate" : "info";
  const suggested = bands.indexOf(reading?.band);
  return suggested >= 0 && suggested < bands.indexOf(reported) ? reading.band : reported;
}

const normalize = (text) => text.normalize("NFKC").toLowerCase();
export function emergencies(data, scope = "open", band = "", query = "") {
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
    counts[key]++;
    if (band && key !== band) continue;
    if (terms.length) {
      const text = normalize([c.place, c.details, "#" + c.id.slice(0, 6), c.priority, categories[key].label,
        crews.get(c.id), c.depth, c.closed, r?.summary, c.device ? "phone" : "", r?.tier === "weak" ? "unverified" : ""].join(" "));
      if (!terms.every((word) => text.includes(word))) continue;
    }
    matches.push({ c, rank: bands.indexOf(key), handled: !!c.people && c.picked + c.assigned >= c.people });
  }
  matches.sort((a, b) => Number(!!a.c.closed) - Number(!!b.c.closed) ||
    (a.c.closed ? (b.c.updated - a.c.updated || b.c.created - a.c.created) :
      a.rank - b.rank || Number(a.handled) - Number(b.handled) ||
      (order.get(a.c.id) ?? -1) - (order.get(b.c.id) ?? -1) || b.c.created - a.c.created));
  return { counts, open, devices, total: data.cases.length, rows: matches.map(({ c }) => c) };
}
