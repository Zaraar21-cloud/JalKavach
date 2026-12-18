import type { Incident, Plan, PublicState } from "./types.ts";

export function pairMetrics(system: Map<string, string>, gold: Map<string, string>) {
  const ids = [...gold.keys()];
  const result = { merged_pairs: 0, false_merges: 0, gold_pairs: 0, missed_duplicates: 0 };
  for (const [index, a] of ids.entries()) {
    for (const b of ids.slice(index + 1)) {
      // Two unplaced reports are not a predicted match.
      const merged = system.has(a) && system.get(a) === system.get(b);
      const same = gold.get(a) === gold.get(b);
      if (merged) result.merged_pairs++;
      if (merged && !same) result.false_merges++;
      if (same) result.gold_pairs++;
      if (same && !merged) result.missed_duplicates++;
    }
  }
  return result;
}

export function planMetrics(plan: Plan, incidents: Incident[]) {
  const urgent = incidents.filter(i => i.band !== "moderate" && i.outstanding > 0 &&
    i.need_type !== "info" && i.need_type !== "all_clear" && (i.resolution === "none" || i.resolution === "claimed"));
  const responses = new Set(plan.proposals.filter(p => p.kind === "respond" && p.resource_id).map(p => p.incident_id));
  const waiting = new Set(plan.waiting.map(w => w.incident_id));
  const reached = urgent.filter(i => responses.has(i.id) || i.assigned.length);
  return {
    urgent_zones: new Set(urgent.map(i => i.zone)).size,
    urgent_zones_reached: new Set(reached.map(i => i.zone)).size,
    urgent_cases: urgent.length, urgent_waiting: urgent.filter(i => waiting.has(i.id)).length
  };
}

type Snapshot = Pick<PublicState, "resources" | "incidents" | "audit" | "now">;

// Observe every step and every individual approval, before a later release can hide a conflict.
export class SafetyTracker {
  private busy = new Map<string, string>();
  private resources = new Set<string>();
  private conflicts = new Set<string>();
  private dispatches = 0;
  private unaudited = 0;
  private auditLength = 0;

  observe(state: Snapshot) {
    // Engine prepends new entries. An old approval cannot authorize another dispatch.
    const entries = state.audit.slice(0, state.audit.length - this.auditLength);
    this.auditLength = state.audit.length;
    const current = new Map<string, string>();
    for (const r of state.resources) {
      this.resources.add(r.id);
      if (r.status !== "dispatched" || !r.incident_id) continue;
      const previous = this.busy.get(r.id);
      if ((previous && previous !== r.incident_id) || (current.has(r.id) && current.get(r.id) !== r.incident_id))
        this.conflicts.add(r.id);
      current.set(r.id, r.incident_id);
      if (previous === r.incident_id) continue;
      this.dispatches++;
      const proposal = "respond:" + r.incident_id + ":" + r.id + "@";
      if (!entries.some(e => e.at === state.now && e.action === "approved" && e.target.startsWith(proposal) &&
        e.target === proposal + e.incident_revision)) this.unaudited++;
    }
    const owners = new Map(current);
    for (const i of state.incidents) {
      for (const id of i.assigned) {
        if (owners.has(id) && owners.get(id) !== i.id) this.conflicts.add(id);
        owners.set(id, i.id);
      }
    }
    this.busy = current;
  }

  result() {
    return { resources: this.resources.size, double_assignments: this.conflicts.size,
      dispatches: this.dispatches, unaudited_dispatches: this.unaudited };
  }
}
