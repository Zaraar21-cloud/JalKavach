import { h, icon } from "./dom.js";
import { categories, urgency } from "./emergency-data.js";
import { VIA } from "./messages.js";

// The first successful desk snapshot is our baseline. Filters and map moves
// never change it. A report's priority or location can change without a new ID.
export function reportAlerts(open, operator = false) {
  const region = h("aside", { class: "report-alerts", "aria-label": operator ? "Pickup assignments" : "Incoming reports", "aria-live": "polite" });
  document.body.append(region);
  const queue = [];
  let seen = null, city, current, timer, snapshot;

  function reset() {
    clearTimeout(timer);
    region.replaceChildren();
    current = snapshot = seen = null;
    queue.length = 0;
  }

  function advance() {
    clearTimeout(timer);
    region.replaceChildren();
    current = null;
    showNext();
  }

  function showNext() {
    if (current) {
      current.count.textContent = queue.length ? "+" + queue.length + " more" : "";
      return;
    }
    if (!queue.length) return;
    const c = queue.shift();
    const reading = snapshot.brief?.cases?.[c.id];
    const band = urgency(c, reading);
    const { label, symbol } = categories[band];
    const source = VIA[c.via]?.[0] || (c.via === "call" ? "Call" : c.device ? "Phone" : c.demo ? "Simulated" : "Report");
    const count = h("span", { class: "alert-count" }, queue.length ? "+" + queue.length + " more" : "");
    const meta = [c.atLeast ? "Headcount unknown" : c.people ? c.people + (c.people === 1 ? " person" : " people") : "Flood report",
      c.depth && c.depth !== "unknown" && "Water: " + c.depth, "#" + c.id.slice(0, 6).toUpperCase()].filter(Boolean);
    const detail = (c.details || reading?.summary || "").trim();
    const card = h("div", { class: "report-alert band-" + band },
      h("div", { class: "alert-header" },
        h("span", { class: "alert-priority" }, icon(symbol, 16), label),
        h("span", {}, c.reminder ? "Raised again" : operator ? "New assignment" : "New report · " + source), count,
        h("button", { type: "button", class: "alert-dismiss", "aria-label": "Dismiss report notification", onclick: advance }, "×")),
      h("strong", { dir: "auto" }, c.point ? c.place || "Pinned location" : "Location needed"),
      h("span", { class: "alert-meta" }, meta.join(" · ")),
      detail && h("p", { dir: "auto" }, detail),
      h("button", { type: "button", class: "alert-open", onclick: () => { advance(); open(c.id); } },
        operator ? "View pickup" : "View report", icon("next", 15)));
    current = { id: c.id, count };
    const pause = () => clearTimeout(timer);
    function resume() {
      pause();
      if (!card.matches(":hover, :focus-within")) timer = setTimeout(advance, 9000);
    }
    card.addEventListener("mouseenter", pause);
    card.addEventListener("mouseleave", resume);
    card.addEventListener("focusin", pause);
    card.addEventListener("focusout", () => queueMicrotask(() => { if (card.isConnected) resume(); }));
    card.addEventListener("keydown", e => { if (e.key === "Escape") advance(); });
    region.append(card);
    resume();
  }

  function update(data) {
    if (city !== data.city?.id) reset();
    city = data.city?.id;
    snapshot = data;
    const cases = new Map(data.cases.map(c => [c.id, c]));
    // Aboard passengers remain visible to operators after pickup.
    if (operator) {
      const stops = new Set(data.units[0]?.stops.map(s => s.caseId));
      for (const id of cases.keys()) if (!stops.has(id)) cases.delete(id);
    }
    const added = [];
    if (seen) for (const c of cases.values()) {
      if (c.closed) continue;
      if (!seen.has(c.id)) added.push(c);
      else if ((c.raisedAt ?? 0) > seen.get(c.id)) added.push({ ...c, reminder: true });
    }
    seen = new Map([...cases.values()].map(c => [c.id, c.raisedAt ?? 0]));
    const changed = new Set(added.map(c => c.id));
    const pending = queue.filter(c => !changed.has(c.id) && cases.has(c.id) && !cases.get(c.id).closed)
      .map(c => ({ ...cases.get(c.id), reminder: c.reminder }));
    queue.splice(0, queue.length, ...pending, ...added);
    const bands = Object.keys(categories);
    const rank = c => bands.indexOf(urgency(c, data.brief?.cases?.[c.id]));
    queue.sort((a, b) => rank(a) - rank(b) || a.created - b.created);
    if (current && (changed.has(current.id) || !cases.has(current.id) || cases.get(current.id).closed)) advance();
    else showNext();
    return added.length > 0;
  }
  return { update, reset };
}
