// Officer console presentation and Leaflet map rendering (owned by Sriram).
// Contract: exports render(state, actions) for public/app.js.
// All dynamic text uses textContent / DOM APIs only.

const MAP_CENTER = [17.378, 78.503];
const MAP_ZOOM = 14;
const OSM_TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const OSM_ATTRIBUTION = "© OpenStreetMap contributors";

const ui = {
  bindingsReady: false,
  actions: null,
  state: null,
  selectedReportId: null,
  selectedIncidentId: null,
  activeTab: "evidence",
  bannerText: "",
  bannerTimer: null,
  unplacedChoice: new Map(),
  rejectNotes: new Map(),
  replyDrafts: new Map(),
  reviewChoice: new Map(),
  inFlight: new Set(),
  actionFeedback: new Map(),
  assignDraft: { resource_id: "", incident_id: "", note: "" },
  map: null,
  incidentLayer: null,
  resourceLayer: null,
  fallbackMode: false,
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function fmtTime(minutes) {
  if (typeof minutes !== "number" || !Number.isFinite(minutes)) return "—";
  const safe = Math.max(0, Math.round(minutes));
  const hh = String(Math.floor(safe / 60)).padStart(2, "0");
  const mm = String(safe % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

function incidentColor(inc) {
  if (inc.resolution === "confirmed" || inc.resolution === "closed") return "#8a8a8a";
  if (inc.band === "critical") return "#d64545";
  if (inc.band === "high") return "#e08a1e";
  return "#c9b037";
}

function incidentRadius(inc) {
  const maxPeople = inc.people && inc.people.supported ? inc.people.supported.max : 4;
  return 8 + Math.min(maxPeople ?? 4, 20);
}

function incidentOpacity(inc) {
  const best = typeof inc.evidence_best === "number" ? inc.evidence_best : 0;
  return Math.max(0.25, Math.min(0.85, 0.25 + 0.6 * (best / 100)));
}

function scoreClass(score) {
  if (typeof score !== "number") return "is-pending";
  if (score >= 60) return "is-strong";
  if (score >= 35) return "is-moderate";
  return "is-weak";
}

function sourceTagClass(source) {
  if (source === "live") return "tag-live";
  if (source === "cache") return "tag-cache";
  if (source === "fallback") return "tag-fallback";
  return "tag-rule";
}

function countFallbackReports(feed) {
  let count = 0;
  for (const item of feed || []) {
    if (
      (item.parsed && (item.parsed.ai_source === "fallback" || item.parsed.status === "failed")) ||
      (item.link && item.link.source === "fallback")
    ) {
      count += 1;
    }
  }
  return count;
}

function placeById(state, id) {
  return (state.places || []).find((p) => p.id === id) || null;
}

function resourceById(state, id) {
  return (state.resources || []).find((r) => r.id === id) || null;
}

function incidentById(state, id) {
  return (state.incidents || []).find((i) => i.id === id) || null;
}

function reportById(state, id) {
  return (state.feed || []).find((f) => f.raw && f.raw.id === id) || null;
}

function incidentStatusMeta(inc) {
  if (!inc) return { label: "Unknown", cls: "tag-rule" };
  if (inc.resolution === "closed") return { label: "Closed", cls: "tag-status-closed" };
  if (inc.resolution === "confirmed") return { label: "Confirmed — awaiting close", cls: "tag-status-confirmed" };
  if (inc.resolution === "claimed") return { label: "Active — disputed all-clear", cls: "tag-disputed" };
  return { label: "Active", cls: "tag-status-active" };
}

function assignedResourcesForIncident(state, incidentId) {
  return (state.resources || []).filter(
    (r) => r.status === "dispatched" && r.incident_id === incidentId
  );
}

function findConfirmingReport(state, inc) {
  if (!inc) return null;
  // Prefer an answered verification question's reply linked to this incident.
  const answered = (state.questions || []).find(
    (q) => q.incident_id === inc.id && q.state === "answered" && q.reply_report_id
  );
  if (answered) {
    const replyItem = reportById(state, answered.reply_report_id);
    if (replyItem) return replyItem;
  }
  // Otherwise locate the newest linked all_clear report for this incident.
  let newest = null;
  for (const item of state.feed || []) {
    if (!item.parsed || item.parsed.need_type !== "all_clear") continue;
    const belongs =
      (inc.report_ids && inc.report_ids.includes(item.raw.id)) ||
      (item.link && item.link.incident_id === inc.id);
    if (!belongs) continue;
    if (!newest || item.raw.received_at >= newest.raw.received_at) {
      newest = item;
    }
  }
  return newest;
}

function latestAuditForTarget(state, targetId) {
  for (const entry of state.audit || []) {
    if (entry.target === targetId) return entry;
  }
  return null;
}

function showBanner(message, variant = "warn") {
  const banner = document.getElementById("action-banner");
  if (!banner) return;
  ui.bannerText = message || "";
  banner.classList.remove("is-ok", "is-conflict");
  if (!ui.bannerText) {
    banner.hidden = true;
    banner.textContent = "";
    return;
  }
  if (variant === "ok") banner.classList.add("is-ok");
  if (variant === "conflict") banner.classList.add("is-conflict");
  banner.textContent = ui.bannerText;
  banner.hidden = false;
  if (ui.bannerTimer) clearTimeout(ui.bannerTimer);
  ui.bannerTimer = setTimeout(() => {
    banner.hidden = true;
  }, variant === "conflict" ? 10000 : 6000);
}

async function runPost(path, body, successMsg, actionKey) {
  const actions = ui.actions;
  if (!actions || typeof actions.post !== "function") {
    showBanner("No backend action handler connected yet.");
    return { ok: false, error: "No backend handler connected." };
  }
  if (actionKey) {
    if (ui.inFlight.has(actionKey)) return { ok: false, error: "Request already in progress." };
    ui.inFlight.add(actionKey);
    ui.actionFeedback.set(actionKey, { kind: "pending", text: "Awaiting server confirmation…" });
    if (ui.state) render(ui.state, ui.actions);
  }
  try {
    const res = await actions.post(path, body);
    if (res && res.ok === false) {
      const isConflict = res.status === 409;
      const msg = isConflict
        ? `Stale or conflicting action (409): ${res.error || "Proposal superseded or resource no longer free. Refreshed state shown."}`
        : res.error || `Request rejected (${res.status || "error"}). State refreshed.`;
      showBanner(msg, isConflict ? "conflict" : "warn");
      if (actionKey) {
        ui.actionFeedback.set(actionKey, { kind: isConflict ? "conflict" : "error", text: msg });
      }
      return res;
    }
    if (actionKey) {
      ui.actionFeedback.set(actionKey, {
        kind: "ok",
        text: successMsg || "Confirmed by server. Waiting for refreshed state.",
      });
    }
    if (successMsg) showBanner(successMsg, "ok");
    return res || { ok: true };
  } catch (err) {
    const isConflict = Boolean(err && err.status === 409);
    const detail = err && err.message ? err.message : "";
    const msg = isConflict
      ? `Stale or conflicting action (409): ${detail || "Proposal superseded or resource no longer free. Refreshed state shown."}`
      : detail || "Action failed. Check connection and try again.";
    showBanner(msg, isConflict ? "conflict" : "warn");
    if (actionKey) {
      ui.actionFeedback.set(actionKey, { kind: isConflict ? "conflict" : "error", text: msg });
    }
    return { ok: false, status: err && err.status, error: msg };
  } finally {
    if (actionKey) {
      ui.inFlight.delete(actionKey);
      if (ui.state) render(ui.state, ui.actions);
    }
  }
}

function selectReport(reportId) {
  ui.selectedReportId = reportId;
  const item = ui.state ? reportById(ui.state, reportId) : null;
  if (item && item.link && item.link.incident_id) {
    ui.selectedIncidentId = item.link.incident_id;
  } else if (item && item.parsed && item.parsed.place_id && ui.state) {
    const matchingInc = (ui.state.incidents || []).find((inc) => inc.report_ids.includes(reportId));
    ui.selectedIncidentId = matchingInc ? matchingInc.id : null;
  }
  setActiveTab("evidence");
  if (ui.state) render(ui.state, ui.actions);
}

function selectIncident(incidentId) {
  ui.selectedIncidentId = incidentId;
  const inc = ui.state ? incidentById(ui.state, incidentId) : null;
  if (inc && inc.report_ids && inc.report_ids.length > 0) {
    if (!ui.selectedReportId || !inc.report_ids.includes(ui.selectedReportId)) {
      ui.selectedReportId = inc.report_ids[0];
    }
  }
  setActiveTab("evidence");
  if (ui.state) render(ui.state, ui.actions);
}

function setActiveTab(tabName) {
  ui.activeTab = tabName;
  const tabs = ["evidence", "changes", "resources", "audit"];
  for (const name of tabs) {
    const btn = document.getElementById(`tab-btn-${name}`);
    const panel = document.getElementById(`tab-${name}`);
    const active = name === tabName;
    if (btn) {
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    }
    if (panel) {
      panel.hidden = !active;
    }
  }
}

function initBindings() {
  if (ui.bindingsReady) return;
  ui.bindingsReady = true;

  const btnStart = document.getElementById("btn-start");
  const btnPause = document.getElementById("btn-pause");
  const btnReset = document.getElementById("btn-reset");
  const form = document.getElementById("new-report-form");

  if (btnStart) {
    btnStart.addEventListener("click", () => {
      const state = ui.state;
      const route = state && state.paused ? "/api/scenario/resume" : "/api/scenario/start";
      runPost(route, {});
    });
  }
  if (btnPause) {
    btnPause.addEventListener("click", () => {
      runPost("/api/scenario/pause", {});
    });
  }
  if (btnReset) {
    btnReset.addEventListener("click", () => {
      ui.selectedIncidentId = null;
      ui.selectedReportId = null;
      ui.unplacedChoice.clear();
      ui.rejectNotes.clear();
      ui.replyDrafts.clear();
      ui.reviewChoice.clear();
      ui.inFlight.clear();
      ui.actionFeedback.clear();
      runPost("/api/scenario/reset", {}, "Simulation reset.");
    });
  }

  if (form) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const textEl = document.getElementById("new-report-text");
      const channelEl = document.getElementById("new-report-channel");
      if (!textEl || !channelEl) return;
      const text = textEl.value.trim();
      if (!text) {
        showBanner("Enter a simulated report message before sending.");
        textEl.focus();
        return;
      }
      const channel = channelEl.value;
      const actions = ui.actions;
      if (!actions || typeof actions.post !== "function") {
        showBanner("No backend action handler connected yet.");
        return;
      }
      try {
        const res = await actions.post("/api/reports", { text, channel });
        if (res && res.ok === false) {
          showBanner(res.error || "Could not send report.");
          return;
        }
        textEl.value = "";
        showBanner("Simulated report queued.");
      } catch (err) {
        showBanner(err && err.message ? err.message : "Failed to send report.");
      }
    });
  }

  for (const btn of document.querySelectorAll(".tab-btn[data-tab]")) {
    btn.addEventListener("click", () => {
      setActiveTab(btn.getAttribute("data-tab") || "evidence");
    });
  }
}

function renderTopbar(state, actions) {
  const clock = document.getElementById("clock");
  if (clock) clock.textContent = fmtTime(state.now);

  const fixtureBanner = document.getElementById("fixture-banner");
  if (fixtureBanner) {
    fixtureBanner.hidden = !(actions && actions.isFixture);
  }

  const btnStart = document.getElementById("btn-start");
  const btnPause = document.getElementById("btn-pause");
  if (btnStart) {
    btnStart.textContent = state.paused ? "Resume" : "Start";
    btnStart.disabled = Boolean(state.running && !state.paused);
  }
  if (btnPause) {
    btnPause.disabled = Boolean(!state.running || state.paused);
  }

  const resFree = document.getElementById("resources-free");
  if (resFree) {
    const resources = state.resources || [];
    const freeBoats = resources.filter((r) => r.kind === "boat" && r.status === "available" && r.available_from <= state.now).length;
    const freeTeams = resources.filter((r) => r.kind === "team" && r.status === "available" && r.available_from <= state.now).length;
    resFree.textContent = `Free: ${freeBoats} boats, ${freeTeams} teams`;
  }

  const aiEl = document.getElementById("ai-status");
  if (aiEl) {
    const ai = state.ai || { live_calls: 0, cache_hits: 0, failures: 0, last_model: null, degraded: false, plan_as_of: 0 };
    const fallbackCount = countFallbackReports(state.feed);
    const modelLabel = ai.last_model || "none";
    let statusText = `Gemini: ${ai.live_calls ?? 0} live, ${ai.cache_hits ?? 0} cached, ${fallbackCount} fallback, model ${modelLabel}`;
    if (ai.degraded) {
      statusText += ` — AI degraded, plan as of ${fmtTime(ai.plan_as_of)}`;
    }
    aiEl.textContent = statusText;
    aiEl.classList.toggle("is-degraded", Boolean(ai.degraded));
  }

  const typedLeft = document.getElementById("typed-left");
  if (typedLeft) {
    typedLeft.textContent = typeof state.typed_left === "number" ? `${state.typed_left} typed left` : "Simulated input";
  }
}

function renderFeed(state) {
  const container = document.getElementById("feed");
  const countEl = document.getElementById("feed-count");
  if (!container) return;

  const feed = state.feed || [];
  if (countEl) countEl.textContent = `${feed.length} ${feed.length === 1 ? "report" : "reports"}`;

  if (feed.length === 0) {
    container.replaceChildren(el("p", "empty-state", "No reports yet. Press Start to begin the simulated flood timeline or send a report below."));
    return;
  }

  const frag = document.createDocumentFragment();
  for (const item of feed) {
    const raw = item.raw;
    const parsed = item.parsed;
    const link = item.link;
    const ev = item.evidence;

    const btn = el("button", "feed-item");
    btn.type = "button";
    btn.setAttribute("role", "listitem");
    if (ui.selectedReportId === raw.id) btn.classList.add("is-selected");
    btn.addEventListener("click", () => selectReport(raw.id));

    const top = el("div", "feed-item-top");
    const meta = el("div", "feed-meta");
    meta.appendChild(el("span", "channel-chip", raw.channel));
    meta.appendChild(el("span", "tabular", fmtTime(raw.received_at)));
    meta.appendChild(el("span", "", raw.id));
    top.appendChild(meta);

    const hasScore = ev && typeof ev.score === "number";
    const scoreText = hasScore ? `${ev.score} / 100` : "pending";
    const scoreEl = el("span", `score-badge ${scoreClass(hasScore ? ev.score : null)}`, scoreText);
    top.appendChild(scoreEl);
    btn.appendChild(top);

    btn.appendChild(el("p", "feed-original", raw.text));
    btn.appendChild(
      el(
        "p",
        "feed-summary",
        parsed && parsed.english_summary ? parsed.english_summary : "Awaiting structured analysis."
      )
    );

    const tags = el("div", "tag-row");
    if (parsed && parsed.ai_source) {
      tags.appendChild(el("span", `tag ${sourceTagClass(parsed.ai_source)}`, parsed.ai_source));
    } else {
      tags.appendChild(el("span", "tag tag-rule", "pending"));
    }
    if (parsed && parsed.status === "failed") {
      tags.appendChild(el("span", "tag tag-failed", "failed"));
    }
    if (item.late) {
      tags.appendChild(el("span", "tag tag-late", "late"));
    }
    if (link && link.decision === "review") {
      tags.appendChild(el("span", "tag tag-review", "review"));
    }
    if (parsed && parsed.need_type === "all_clear") {
      tags.appendChild(el("span", "tag tag-rule", "all-clear claim"));
    }
    const linkedInc = link && link.incident_id ? incidentById(state, link.incident_id) : null;
    if (linkedInc && linkedInc.resolution === "claimed") {
      tags.appendChild(el("span", "tag tag-disputed", "Active — disputed all-clear"));
    }
    btn.appendChild(tags);

    frag.appendChild(btn);
  }
  container.replaceChildren(frag);
}

function buildPopupContent(title, lines) {
  const wrap = el("div", "");
  wrap.appendChild(el("strong", "", title));
  for (const line of lines) {
    wrap.appendChild(el("div", "", line));
  }
  return wrap;
}

function renderMap(state) {
  const mapEl = document.getElementById("map");
  if (!mapEl) return;

  const L = window.L;
  if (!L) {
    ui.fallbackMode = true;
    const wrap = el("div", "map-fallback");
    wrap.appendChild(el("p", "map-fallback-title", "Leaflet map waiting for /vendor/leaflet assets"));
    wrap.appendChild(
      el(
        "p",
        "",
        `Map target: ${MAP_CENTER[0].toFixed(3)}°N, ${MAP_CENTER[1].toFixed(3)}°E (zoom ${MAP_ZOOM}) · OpenStreetMap dark filter active when Leaflet loads.`
      )
    );
    const list = el("div", "map-fallback-list");
    for (const inc of state.incidents || []) {
      const place = placeById(state, inc.place_id);
      const b = el(
        "button",
        "fallback-pin-btn",
        `${inc.id} · ${place ? place.name : inc.place_id} · ${inc.band} · ev ${inc.evidence_best}`
      );
      b.type = "button";
      b.addEventListener("click", () => selectIncident(inc.id));
      list.appendChild(b);
    }
    wrap.appendChild(list);
    mapEl.replaceChildren(wrap);
    return;
  }

  if (!ui.map) {
    mapEl.replaceChildren();
    ui.fallbackMode = false;
    ui.map = L.map(mapEl, { zoomControl: true }).setView(MAP_CENTER, MAP_ZOOM);
    L.tileLayer(OSM_TILE_URL, {
      attribution: OSM_ATTRIBUTION,
      maxZoom: 19,
    }).addTo(ui.map);
    ui.incidentLayer = L.layerGroup().addTo(ui.map);
    ui.resourceLayer = L.layerGroup().addTo(ui.map);
  }

  ui.incidentLayer.clearLayers();
  for (const inc of state.incidents || []) {
    const place = placeById(state, inc.place_id);
    if (!place) continue;
    const color = incidentColor(inc);
    const isSelected = ui.selectedIncidentId === inc.id;
    const circle = L.circleMarker([place.lat, place.lng], {
      radius: incidentRadius(inc),
      color: isSelected ? "#ffffff" : color,
      weight: isSelected ? 2.5 : 1.5,
      fillColor: color,
      fillOpacity: incidentOpacity(inc),
    });
    const peopleText = inc.people && inc.people.supported
      ? `${inc.people.supported.min}–${inc.people.supported.max} people`
      : "people unknown";
    circle.bindPopup(
      buildPopupContent(`${inc.id} · ${place.name}`, [
        `${inc.zone} · ${inc.need_type} · ${inc.water_level || "water unknown"}`,
        `${peopleText} · evidence ${inc.evidence_best} (${inc.evidence_tier})`,
        `Status: ${incidentStatusMeta(inc).label} · Reports: ${inc.report_ids.length}`,
      ])
    );
    circle.on("click", () => selectIncident(inc.id));
    circle.addTo(ui.incidentLayer);
  }

  ui.resourceLayer.clearLayers();
  for (const r of state.resources || []) {
    const safeId = String(r.id || "").replace(/[^a-zA-Z0-9-]/g, "").slice(0, 6).toUpperCase() || "RES";
    const badge = el(
      "span",
      `resource-marker-badge${r.status === "dispatched" ? " is-dispatched" : ""}`,
      safeId
    );
    const icon = L.divIcon({
      className: "",
      html: badge,
      iconSize: [34, 20],
      iconAnchor: [17, 10],
    });
    const marker = L.marker([r.lat, r.lng], { icon });
    marker.bindPopup(
      buildPopupContent(r.name, [
        `${r.kind} · cap ${r.capacity} · ${r.zone}`,
        r.status === "dispatched"
          ? `Locked — dispatched to ${r.incident_id}`
          : r.available_from > state.now
            ? `Available at ${fmtTime(r.available_from)}`
            : "Available now",
      ])
    );
    marker.addTo(ui.resourceLayer);
  }

  setTimeout(() => {
    if (ui.map) ui.map.invalidateSize(false);
  }, 0);
}

function renderGauges(state) {
  const strip = document.getElementById("gauge-strip");
  if (!strip) return;
  const gauges = state.gauges || [];
  if (gauges.length === 0) {
    strip.replaceChildren(el("span", "meta-label", "No zone gauge readings yet."));
    return;
  }
  const frag = document.createDocumentFragment();
  frag.appendChild(el("span", "meta-label", "Gauges (context only):"));
  for (const g of gauges) {
    const item = el("span", "gauge-item");
    item.appendChild(el("span", "", g.zone));
    item.appendChild(
      el(
        "span",
        `gauge-level${g.level ? "" : " is-offline"}`,
        g.level ? g.level : "offline / unavailable"
      )
    );
    frag.appendChild(item);
  }
  strip.replaceChildren(frag);
}

function renderUnplaced(state) {
  const container = document.getElementById("unplaced");
  const countEl = document.getElementById("unplaced-count");
  if (!container) return;

  const list = state.unplaced || [];
  if (countEl) countEl.textContent = `${list.length} unplaced`;

  if (list.length === 0) {
    container.replaceChildren(el("p", "empty-state", "No reports waiting for a location."));
    return;
  }

  const places = state.places || [];
  const frag = document.createDocumentFragment();
  for (const item of list) {
    const raw = item.raw;
    const parsed = item.parsed;
    const card = el("div", "unplaced-item");

    card.appendChild(el("p", "unplaced-text", `${raw.id} (${raw.channel}, ${fmtTime(raw.received_at)}): ${raw.text}`));
    card.appendChild(
      el(
        "p",
        "unplaced-ask",
        `Ask-back: ${parsed && parsed.ask_back ? parsed.ask_back : "Please share your area and the nearest landmark."}`
      )
    );

    const actionsRow = el("div", "unplaced-actions");

    if (parsed && parsed.suggested_place_id) {
      const sugPlace = placeById(state, parsed.suggested_place_id);
      const sugBtn = el("button", "btn btn-sm", `Use suggestion (${sugPlace ? sugPlace.name : parsed.suggested_place_id})`);
      sugBtn.type = "button";
      sugBtn.addEventListener("click", () => {
        runPost(`/api/unplaced/${encodeURIComponent(raw.id)}/place`, { place_id: parsed.suggested_place_id }, `Placed ${raw.id}.`);
      });
      actionsRow.appendChild(sugBtn);
    }

    const select = el("select", "select-input");
    select.setAttribute("aria-label", `Choose place for ${raw.id}`);
    const emptyOpt = el("option", "", "Select place…");
    emptyOpt.value = "";
    select.appendChild(emptyOpt);
    for (const p of places) {
      const opt = el("option", "", `${p.name} (${p.zone})`);
      opt.value = p.id;
      select.appendChild(opt);
    }
    const saved = ui.unplacedChoice.get(raw.id) || (parsed && parsed.suggested_place_id) || "";
    select.value = saved;
    select.addEventListener("change", () => {
      ui.unplacedChoice.set(raw.id, select.value);
    });
    actionsRow.appendChild(select);

    const setBtn = el("button", "btn btn-primary btn-sm", "Set");
    setBtn.type = "button";
    setBtn.addEventListener("click", () => {
      const placeId = select.value;
      if (!placeId) {
        showBanner(`Select a known place for ${raw.id} first.`);
        return;
      }
      runPost(`/api/unplaced/${encodeURIComponent(raw.id)}/place`, { place_id: placeId }, `Location set for ${raw.id}.`);
    });
    actionsRow.appendChild(setBtn);

    card.appendChild(actionsRow);
    frag.appendChild(card);
  }
  container.replaceChildren(frag);
}

function appendFeedback(parent, key) {
  const fb = ui.actionFeedback.get(key);
  if (!fb) return;
  const cls =
    fb.kind === "conflict"
      ? "is-conflict"
      : fb.kind === "pending"
        ? "is-pending"
        : fb.kind === "ok"
          ? "is-ok"
          : "is-error";
  parent.appendChild(el("p", `proposal-feedback ${cls}`, fb.text));
}

function buildProposalCard(state, proposal) {
  const inc = incidentById(state, proposal.incident_id);
  const place = inc ? placeById(state, inc.place_id) : null;
  const res = proposal.resource_id ? resourceById(state, proposal.resource_id) : null;
  const question = proposal.question_id
    ? (state.questions || []).find((q) => q.id === proposal.question_id)
    : null;
  const statusMeta = incidentStatusMeta(inc);
  const isBusy = ui.inFlight.has(proposal.id);
  const auditEntry = latestAuditForTarget(state, proposal.id);

  const card = el("div", `decision-item kind-${proposal.kind}`);
  const head = el("div", "decision-head");

  let titleLabel = `${proposal.kind.toUpperCase()} · ${proposal.incident_id}`;
  if (proposal.kind === "respond" && res) {
    titleLabel = `Send ${res.name} → ${place ? place.name : proposal.incident_id}`;
  } else if (proposal.kind === "verify") {
    titleLabel = `Verify ${place ? place.name : proposal.incident_id}`;
  } else if (proposal.kind === "close") {
    titleLabel = `Close ${place ? place.name : proposal.incident_id}`;
  }

  const titleBtn = el("button", "decision-title", titleLabel);
  titleBtn.type = "button";
  titleBtn.addEventListener("click", () => selectIncident(proposal.incident_id));
  head.appendChild(titleBtn);

  head.appendChild(el("span", "meta-label tabular", `rev ${proposal.incident_revision}`));
  card.appendChild(head);

  const metaLine = [`id ${proposal.id}`];
  if (proposal.eta_min !== null && proposal.eta_min !== undefined) metaLine.push(`ETA ${proposal.eta_min} min`);
  if (proposal.evidence_ids && proposal.evidence_ids.length > 0) metaLine.push(`ev ${proposal.evidence_ids.join(", ")}`);
  card.appendChild(el("div", "meta-label tabular", metaLine.join(" · ")));

  card.appendChild(el("p", "decision-reason", proposal.reason));

  const tags = el("div", "tag-row");
  tags.appendChild(el("span", `tag ${sourceTagClass(proposal.reason_source)}`, `reason: ${proposal.reason_source}`));
  tags.appendChild(el("span", `tag ${statusMeta.cls}`, statusMeta.label));
  if (question && question.changes_plan) {
    tags.appendChild(el("span", "tag tag-plan-change", "changes the plan"));
  }
  if (auditEntry) {
    tags.appendChild(el("span", "tag tag-rule", `server: ${auditEntry.action}`));
  } else {
    tags.appendChild(el("span", "tag tag-rule", isBusy ? "pending server…" : "awaiting officer"));
  }
  card.appendChild(tags);

  if (proposal.kind === "close" && inc) {
    const closeBox = el("div", "close-summary");
    const confirmer = findConfirmingReport(state, inc);
    closeBox.appendChild(
      el(
        "div",
        "",
        confirmer
          ? `Confirmed by: ${confirmer.raw.sender_id} (${confirmer.raw.id}, ${confirmer.raw.channel}, ${fmtTime(confirmer.raw.received_at)})`
          : "Confirmed by: see incident audit trail"
      )
    );
    const units = assignedResourcesForIncident(state, inc.id);
    closeBox.appendChild(
      el(
        "div",
        "",
        units.length > 0
          ? `Releases: ${units.map((u) => u.name).join(", ")}`
          : "Releases: no units currently assigned"
      )
    );
    card.appendChild(closeBox);
  }

  if (question) {
    const qBox = el("div", "question-box");
    qBox.appendChild(el("p", "", `Question (${question.language}): ${question.text_local}`));
    qBox.appendChild(el("p", "meta-label", `English: ${question.text_en}`));
    qBox.appendChild(el("p", "meta-label", `If confirmed: ${question.if_confirmed}`));
    qBox.appendChild(el("p", "meta-label", `If resolved: ${question.if_resolved}`));
    card.appendChild(qBox);
  }

  const controls = el("div", "decision-controls");
  const approveBtn = el("button", "btn btn-approve btn-sm", isBusy ? "Approving…" : "Approve");
  approveBtn.type = "button";
  approveBtn.disabled = isBusy;
  approveBtn.addEventListener("click", () => {
    runPost(
      `/api/proposals/${encodeURIComponent(proposal.id)}/approve`,
      {},
      `Approval confirmed for ${proposal.id}.`,
      proposal.id
    );
  });
  controls.appendChild(approveBtn);

  const noteInput = el("input", "text-input");
  noteInput.type = "text";
  noteInput.placeholder = "Reject note (optional)";
  noteInput.disabled = isBusy;
  noteInput.value = ui.rejectNotes.get(proposal.id) || "";
  noteInput.addEventListener("input", () => ui.rejectNotes.set(proposal.id, noteInput.value));
  controls.appendChild(noteInput);

  const rejectBtn = el("button", "btn btn-reject btn-sm", isBusy ? "Rejecting…" : "Reject");
  rejectBtn.type = "button";
  rejectBtn.disabled = isBusy;
  rejectBtn.addEventListener("click", () => {
    const note = (ui.rejectNotes.get(proposal.id) || "").trim();
    runPost(
      `/api/proposals/${encodeURIComponent(proposal.id)}/reject`,
      { note },
      `Rejection logged for ${proposal.id}.`,
      proposal.id
    );
  });
  controls.appendChild(rejectBtn);

  card.appendChild(controls);
  appendFeedback(card, proposal.id);
  return card;
}

function buildApprovedQuestionCard(state, q) {
  const inc = incidentById(state, q.incident_id);
  const place = inc ? placeById(state, inc.place_id) : null;
  const statusMeta = incidentStatusMeta(inc);
  const isBusy = ui.inFlight.has(q.id);
  const card = el("div", "decision-item kind-verify");

  const head = el("div", "decision-head");
  const titleBtn = el("button", "decision-title", `Awaiting reply · ${place ? place.name : q.incident_id}`);
  titleBtn.type = "button";
  titleBtn.addEventListener("click", () => selectIncident(q.incident_id));
  head.appendChild(titleBtn);
  head.appendChild(el("span", "tag tag-rule", q.state));
  card.appendChild(head);

  const tags = el("div", "tag-row");
  tags.appendChild(el("span", `tag ${statusMeta.cls}`, statusMeta.label));
  if (q.changes_plan) tags.appendChild(el("span", "tag tag-plan-change", "changes the plan"));
  card.appendChild(tags);

  const qBox = el("div", "question-box");
  qBox.appendChild(el("p", "", `Question (${q.language}): ${q.text_local}`));
  if (q.text_en) qBox.appendChild(el("p", "meta-label", `English: ${q.text_en}`));
  qBox.appendChild(el("p", "meta-label", `If confirmed: ${q.if_confirmed}`));
  qBox.appendChild(el("p", "meta-label", `If resolved: ${q.if_resolved}`));
  card.appendChild(qBox);

  const replyRow = el("div", "decision-controls");
  const input = el("input", "text-input");
  input.type = "text";
  input.disabled = isBusy;
  input.placeholder = "Record callback reply…";
  input.value = ui.replyDrafts.get(q.id) || "";
  input.addEventListener("input", () => ui.replyDrafts.set(q.id, input.value));
  replyRow.appendChild(input);

  const sendReply = el("button", "btn btn-primary btn-sm", isBusy ? "Saving…" : "Save reply");
  sendReply.type = "button";
  sendReply.disabled = isBusy;
  sendReply.addEventListener("click", async () => {
    const text = (ui.replyDrafts.get(q.id) || "").trim();
    if (!text) {
      showBanner("Enter the callback reply text first.");
      return;
    }
    const res = await runPost(
      `/api/questions/${encodeURIComponent(q.id)}/reply`,
      { text },
      `Reply recorded for ${q.id}.`,
      q.id
    );
    if (res && res.ok !== false) {
      ui.replyDrafts.delete(q.id);
    }
  });
  replyRow.appendChild(sendReply);
  card.appendChild(replyRow);

  const sampleEntry = inc
    ? (state.sample_replies || []).find((s) => s.place_id === inc.place_id)
    : null;
  if (sampleEntry && sampleEntry.replies && sampleEntry.replies.length > 0) {
    const samplesRow = el("div", "sample-replies");
    for (const sampleText of sampleEntry.replies) {
      const chip = el("button", "btn btn-quiet btn-sm", sampleText);
      chip.type = "button";
      chip.disabled = isBusy;
      chip.addEventListener("click", () => {
        ui.replyDrafts.set(q.id, sampleText);
        input.value = sampleText;
      });
      samplesRow.appendChild(chip);
    }
    card.appendChild(samplesRow);
  }

  appendFeedback(card, q.id);
  return card;
}

function buildAnsweredQuestionCard(state, q) {
  const inc = incidentById(state, q.incident_id);
  const place = inc ? placeById(state, inc.place_id) : null;
  const replyItem = q.reply_report_id ? reportById(state, q.reply_report_id) : null;
  const statusMeta = incidentStatusMeta(inc);

  const card = el("div", "decision-item kind-verify");
  const head = el("div", "decision-head");
  const titleBtn = el("button", "decision-title", `Answered · ${place ? place.name : q.incident_id}`);
  titleBtn.type = "button";
  titleBtn.addEventListener("click", () => selectIncident(q.incident_id));
  head.appendChild(titleBtn);
  head.appendChild(el("span", "tag tag-rule", "answered"));
  card.appendChild(head);

  const tags = el("div", "tag-row");
  tags.appendChild(el("span", `tag ${statusMeta.cls}`, statusMeta.label));
  if (inc) tags.appendChild(el("span", "tag tag-rule", `rev ${inc.revision}`));
  card.appendChild(tags);

  card.appendChild(el("p", "decision-reason", q.text_en || q.text_local));

  const replyBox = el("div", "question-reply-box");
  if (replyItem) {
    replyBox.appendChild(
      el("div", "", `Reply (${replyItem.raw.id}, ${fmtTime(replyItem.raw.received_at)}): ${replyItem.raw.text}`)
    );
    if (replyItem.parsed && replyItem.parsed.english_summary) {
      replyBox.appendChild(el("div", "meta-label", `Summary: ${replyItem.parsed.english_summary}`));
    }
  } else {
    replyBox.appendChild(el("div", "meta-label", `Reply report: ${q.reply_report_id || "recorded"}`));
  }
  card.appendChild(replyBox);
  return card;
}

function renderDecisions(state) {
  const container = document.getElementById("decisions");
  const covEl = document.getElementById("coverage-summary");
  if (!container) return;

  const plan = state.plan || { strategy: "zone_aware", proposals: [], waiting: [], coverage: { zones_needing: [], zones_reached: [] } };
  const cov = plan.coverage || { zones_needing: [], zones_reached: [] };
  if (covEl) {
    covEl.textContent = `Zones: ${cov.zones_reached.length}/${cov.zones_needing.length} reached`;
  }

  const frag = document.createDocumentFragment();

  if (state.tradeoff) {
    frag.appendChild(el("div", "tradeoff-box", state.tradeoff));
  }

  // Always show committed (locked) resources so replanning clearly reflects what cannot move.
  const locked = (state.resources || []).filter((r) => r.status === "dispatched");
  if (locked.length > 0) {
    const strip = el("div", "committed-strip");
    strip.appendChild(el("p", "committed-strip-title", `Committed resources (${locked.length} locked)`));
    for (const r of locked) {
      const inc = r.incident_id ? incidentById(state, r.incident_id) : null;
      const place = inc ? placeById(state, inc.place_id) : null;
      const row = el("div", "committed-row");
      const targetBtn = el(
        "button",
        "decision-title",
        `${r.name} → ${place ? place.name : r.incident_id || "assigned"}`
      );
      targetBtn.type = "button";
      if (r.incident_id) targetBtn.addEventListener("click", () => selectIncident(r.incident_id));
      row.appendChild(targetBtn);
      row.appendChild(el("span", "tag tag-locked", "locked"));
      strip.appendChild(row);
    }
    frag.appendChild(strip);
  }

  // Highlight latest proposal change with one-click jump to side-by-side comparison.
  if (state.changes && state.changes.length > 0) {
    const latest = state.changes[0];
    const teaser = el("div", "plan-change-teaser");
    const head = el("div", "plan-change-teaser-head");
    head.appendChild(el("strong", "", `Latest plan change (${fmtTime(latest.at)})`));
    const viewBtn = el("button", "link-btn", "Compare before/after");
    viewBtn.type = "button";
    viewBtn.addEventListener("click", () => setActiveTab("changes"));
    head.appendChild(viewBtn);
    teaser.appendChild(head);
    teaser.appendChild(el("div", "meta-label", latest.cause));
    frag.appendChild(teaser);
  }

  const verifyProposals = (plan.proposals || []).filter((p) => p.kind === "verify");
  const approvedQuestions = (state.questions || []).filter((q) => q.state === "approved");
  const answeredQuestions = (state.questions || []).filter((q) => q.state === "answered");
  const verifySection = el("div", "queue-section");
  verifySection.appendChild(
    el("h3", "", `Verify queue (${verifyProposals.length + approvedQuestions.length})`)
  );
  if (verifyProposals.length === 0 && approvedQuestions.length === 0 && answeredQuestions.length === 0) {
    verifySection.appendChild(el("p", "empty-state", "No verification questions open."));
  } else {
    for (const p of verifyProposals) verifySection.appendChild(buildProposalCard(state, p));
    for (const q of approvedQuestions) verifySection.appendChild(buildApprovedQuestionCard(state, q));
    for (const q of answeredQuestions) verifySection.appendChild(buildAnsweredQuestionCard(state, q));
  }
  frag.appendChild(verifySection);

  const respondProposals = (plan.proposals || []).filter((p) => p.kind !== "verify");
  const respondSection = el("div", "queue-section");
  respondSection.appendChild(el("h3", "", `Respond & close queue (${respondProposals.length})`));
  if (respondProposals.length === 0) {
    respondSection.appendChild(el("p", "empty-state", "No dispatch or close proposals pending."));
  } else {
    for (const p of respondProposals) respondSection.appendChild(buildProposalCard(state, p));
  }
  frag.appendChild(respondSection);

  const waiting = plan.waiting || [];
  const waitSection = el("div", "queue-section");
  waitSection.appendChild(el("h3", "", `Waiting incidents (${waiting.length})`));
  if (waiting.length === 0) {
    waitSection.appendChild(el("p", "empty-state", "No incidents currently waiting."));
  } else {
    for (const w of waiting) {
      const inc = incidentById(state, w.incident_id);
      const place = inc ? placeById(state, inc.place_id) : null;
      const statusMeta = incidentStatusMeta(inc);
      const box = el("div", "waiting-item");
      const head = el("div", "decision-head");
      const titleBtn = el("button", "decision-title", `${w.incident_id} · ${place ? place.name : "Unknown place"}`);
      titleBtn.type = "button";
      titleBtn.addEventListener("click", () => selectIncident(w.incident_id));
      head.appendChild(titleBtn);
      head.appendChild(el("span", `tag ${statusMeta.cls}`, statusMeta.label));
      box.appendChild(head);
      box.appendChild(el("div", "waiting-reason", w.reason));
      waitSection.appendChild(box);
    }
  }
  frag.appendChild(waitSection);

  container.replaceChildren(frag);
}

function addKv(dl, key, value) {
  dl.appendChild(el("dt", "", key));
  dl.appendChild(el("dd", "", value === null || value === undefined || value === "" ? "—" : String(value)));
}

function renderEvidenceTab(state) {
  const container = document.getElementById("tab-evidence");
  if (!container) return;

  const feedItem = ui.selectedReportId ? reportById(state, ui.selectedReportId) : null;
  const incident =
    (ui.selectedIncidentId && incidentById(state, ui.selectedIncidentId)) ||
    (feedItem && feedItem.link && feedItem.link.incident_id && incidentById(state, feedItem.link.incident_id)) ||
    null;

  if (!feedItem && !incident) {
    container.replaceChildren(el("p", "empty-state", "Select a report in the feed, an incident circle on the map, or a proposal to inspect the evidence trace."));
    return;
  }

  const grid = el("div", "trace-grid");

  // 1. Raw message
  if (feedItem) {
    const raw = feedItem.raw;
    const block = el("div", "trace-block");
    block.appendChild(el("h4", "", `1. Raw message (${raw.id})`));
    block.appendChild(el("p", "feed-original", raw.text));
    const dl = el("dl", "kv-list");
    addKv(dl, "Channel", raw.channel);
    addKv(dl, "Sender", raw.sender_id);
    addKv(dl, "Sent / Received", `${fmtTime(raw.sent_at)} / ${fmtTime(raw.received_at)}`);
    if (raw.gps) addKv(dl, "GPS", `${raw.gps.lat.toFixed(4)}, ${raw.gps.lng.toFixed(4)}`);
    addKv(dl, "Late flag", feedItem.late ? "Yes (arrived 10+ min late)" : "No");
    block.appendChild(dl);
    grid.appendChild(block);
  }

  // 2. Extracted fields from Gemini
  if (feedItem) {
    const p = feedItem.parsed;
    const block = el("div", "trace-block");
    block.appendChild(el("h4", "", "2. Extracted fields"));
    if (!p) {
      block.appendChild(el("p", "empty-state", "Pending extraction."));
    } else {
      const dl = el("dl", "kv-list");
      addKv(dl, "Source / Status", `${p.ai_source} (${p.status})`);
      addKv(dl, "Language", p.language);
      addKv(dl, "Summary", p.english_summary);
      addKv(dl, "Need", p.need_type);
      addKv(dl, "People count", p.people_count === null ? "unknown" : p.people_count);
      addKv(dl, "Water level", p.water_level || "unknown");
      addKv(dl, "Firsthand / Forwarded", `${p.firsthand ? "yes" : "no"} / ${p.forwarded ? "yes" : "no"}`);
      addKv(dl, "Vulnerable", p.vulnerable ? "yes" : "no");
      addKv(dl, "Observed at", p.observed_at === null ? "not stated" : fmtTime(p.observed_at));
      if (p.all_clear_scope) addKv(dl, "All-clear scope", p.all_clear_scope);
      addKv(dl, "Location", `${p.location_text || "none"} → ${p.place_id || "unplaced"} (${p.location_confidence}, ${p.location_source})`);
      if (p.location_flags && p.location_flags.length > 0) {
        addKv(dl, "Location flags", p.location_flags.join(", "));
      }
      if (p.linked_report_id) addKv(dl, "Linked reply to", p.linked_report_id);
      block.appendChild(dl);
    }
    grid.appendChild(block);
  }

  // 3. Link & reconciliation basis
  if (feedItem) {
    const link = feedItem.link;
    const block = el("div", "trace-block");
    block.appendChild(el("h4", "", "3. Incident link"));
    if (!link) {
      block.appendChild(el("p", "empty-state", "Pending link reconciliation."));
    } else {
      const dl = el("dl", "kv-list");
      addKv(dl, "Decision", link.decision);
      addKv(dl, "Incident", link.incident_id || "none");
      addKv(dl, "Relation", link.relation || "—");
      addKv(dl, "Related report", link.related_report_id || "—");
      addKv(dl, "Quoted basis", link.basis || "—");
      addKv(dl, "Similarity", link.similarity === null ? "—" : link.similarity.toFixed(2));
      addKv(dl, "Source", link.source);
      block.appendChild(dl);

      if (link.decision === "review" && (state.incidents || []).length > 0) {
        const row = el("div", "decision-controls");
        const sel = el("select", "select-input");
        for (const incOpt of state.incidents) {
          const opt = el("option", "", `${incOpt.id} (${incOpt.place_id})`);
          opt.value = incOpt.id;
          sel.appendChild(opt);
        }
        sel.value = ui.reviewChoice.get(feedItem.raw.id) || link.review_incident_id || state.incidents[0].id;
        sel.addEventListener("change", () => ui.reviewChoice.set(feedItem.raw.id, sel.value));
        const linkBtn = el("button", "btn btn-sm", "Link to incident");
        linkBtn.type = "button";
        linkBtn.addEventListener("click", () => {
          runPost(`/api/reports/${encodeURIComponent(feedItem.raw.id)}/link`, { incident_id: sel.value });
        });
        row.appendChild(sel);
        row.appendChild(linkBtn);
        block.appendChild(row);
      }
    }
    grid.appendChild(block);
  }

  // 4. Evidence score + incident claims/disputes
  {
    const block = el("div", "trace-block");
    block.appendChild(el("h4", "", "4. Evidence score & claims"));
    if (feedItem && feedItem.evidence) {
      const ev = feedItem.evidence;
      block.appendChild(el("div", "score-badge", `Report score: ${ev.score} / 100`));
      const dl = el("dl", "kv-list");
      for (const f of ev.factors || []) {
        addKv(dl, f.label, `${f.points} / ${f.max}`);
      }
      block.appendChild(dl);
    }
    if (incident) {
      const place = placeById(state, incident.place_id);
      const gauge = (state.gauges || []).find((g) => g.zone === incident.zone);
      const dl = el("dl", "kv-list");
      addKv(dl, "Incident", `${incident.id} rev ${incident.revision} (${place ? place.name : incident.place_id})`);
      addKv(dl, "Evidence tier", `${incident.evidence_best} (${incident.evidence_tier})`);
      addKv(dl, "Evidence groups", `${incident.groups.length} group(s), ${incident.report_ids.length} report(s)`);
      addKv(dl, "Urgency / Band", `${incident.urgency} (${incident.band})`);
      addKv(
        dl,
        "People supported",
        incident.people && incident.people.supported
          ? `${incident.people.supported.min}–${incident.people.supported.max}`
          : "unknown"
      );
      if (incident.people && incident.people.disputed && incident.people.disputed.length > 0) {
        addKv(dl, "Disputed counts", incident.people.disputed.join(", "));
      }
      addKv(dl, "Status", incidentStatusMeta(incident).label);
      addKv(dl, "Zone gauge", gauge && gauge.level ? gauge.level : "offline / unavailable");
      block.appendChild(dl);

      for (const d of incident.disputes || []) {
        block.appendChild(el("p", "dispute-note", `${d.kind} dispute: ${d.note}`));
      }
    }
    grid.appendChild(block);
  }

  // 5. Proposal(s) affected
  if (incident) {
    const block = el("div", "trace-block");
    block.appendChild(el("h4", "", "5. Affected proposals"));
    const related = ((state.plan && state.plan.proposals) || []).filter((p) => p.incident_id === incident.id);
    const waiting = ((state.plan && state.plan.waiting) || []).filter((w) => w.incident_id === incident.id);
    if (related.length === 0 && waiting.length === 0) {
      block.appendChild(el("p", "empty-state", "No pending proposal for this incident."));
    } else {
      for (const p of related) {
        block.appendChild(el("p", "decision-reason", `${p.kind} (rev ${p.incident_revision}, ${p.reason_source}): ${p.reason}`));
      }
      for (const w of waiting) {
        block.appendChild(el("p", "decision-reason", `waiting: ${w.reason}`));
      }
    }
    grid.appendChild(block);
  }

  container.replaceChildren(grid);
}

function renderChangesTab(state) {
  const container = document.getElementById("tab-changes");
  if (!container) return;

  const changes = (state.changes || []).slice(0, 5);
  if (changes.length === 0) {
    container.replaceChildren(el("p", "empty-state", "No plan changes recorded yet."));
    return;
  }

  const wrap = el("div", "changes-grid");
  for (const ch of changes) {
    const row = el("div", "change-row");
    row.appendChild(el("strong", "", `${fmtTime(ch.at)} — ${ch.cause}`));
    const cols = el("div", "change-cols");
    const beforeCol = el("div", "");
    beforeCol.appendChild(el("div", "meta-label", "Before (old plan)"));
    if (ch.before.length === 0) {
      beforeCol.appendChild(el("div", "empty-state", "None"));
    } else {
      for (const b of ch.before) {
        const line = el("div", "change-entry");
        line.appendChild(el("span", "change-id-chip", b.id));
        line.appendChild(el("span", "", b.text));
        beforeCol.appendChild(line);
      }
    }
    const afterCol = el("div", "");
    afterCol.appendChild(el("div", "meta-label", "After (new plan)"));
    if (ch.after.length === 0) {
      afterCol.appendChild(el("div", "empty-state", "None"));
    } else {
      for (const a of ch.after) {
        const line = el("div", "change-entry");
        line.appendChild(el("span", "change-id-chip", a.id));
        line.appendChild(el("span", "", a.text));
        afterCol.appendChild(line);
      }
    }
    cols.appendChild(beforeCol);
    cols.appendChild(afterCol);
    row.appendChild(cols);
    wrap.appendChild(row);
  }
  container.replaceChildren(wrap);
}

function renderResourcesTab(state) {
  const container = document.getElementById("tab-resources");
  if (!container) return;

  const wrap = el("div", "");
  const table = el("table", "data-table");
  const thead = el("thead", "");
  const hrow = el("tr", "");
  for (const h of ["Resource", "Kind", "Zone", "Capacity", "Status", "Available from", "Incident"]) {
    hrow.appendChild(el("th", "", h));
  }
  thead.appendChild(hrow);
  table.appendChild(thead);

  const tbody = el("tbody", "");
  for (const r of state.resources || []) {
    const tr = el("tr", "");
    tr.appendChild(el("td", "", r.name));
    tr.appendChild(el("td", "", r.kind));
    tr.appendChild(el("td", "", r.zone));
    tr.appendChild(el("td", "tabular", r.capacity));
    const statusCell = el("td", "");
    if (r.status === "dispatched") {
      statusCell.appendChild(el("span", "tag tag-locked", "committed (locked)"));
    } else if (r.available_from > state.now) {
      statusCell.appendChild(el("span", "tag tag-rule", `available ${fmtTime(r.available_from)}`));
    } else {
      statusCell.appendChild(el("span", "tag tag-status-active", "available"));
    }
    tr.appendChild(statusCell);
    tr.appendChild(el("td", "tabular", fmtTime(r.available_from)));
    tr.appendChild(el("td", "", r.incident_id || "—"));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  wrap.appendChild(table);

  const allResources = state.resources || [];
  const freeResources = allResources.filter((r) => r.status === "available" && r.available_from <= state.now);
  const openIncidents = (state.incidents || []).filter((i) => i.resolution !== "closed" && i.resolution !== "confirmed");
  if (allResources.length > 0 && openIncidents.length > 0) {
    const assignKey = "manual-assign";
    const isBusy = ui.inFlight.has(assignKey);
    const form = el("form", "manual-assign-form");
    form.appendChild(el("span", "meta-label", "Manual assignment:"));
    const rSel = el("select", "select-input");
    rSel.setAttribute("aria-label", "Select resource for manual assignment");
    for (const r of allResources) {
      const locked = r.status === "dispatched";
      const notYet = r.available_from > state.now;
      const suffix = locked ? ` (locked → ${r.incident_id})` : notYet ? ` (free at ${fmtTime(r.available_from)})` : "";
      const o = el("option", "", `${r.name}${suffix}`);
      o.value = r.id;
      o.disabled = locked || notYet;
      rSel.appendChild(o);
    }
    const defaultRes = freeResources.find((r) => r.id === ui.assignDraft.resource_id) || freeResources[0] || allResources[0];
    rSel.value = defaultRes.id;
    rSel.addEventListener("change", () => (ui.assignDraft.resource_id = rSel.value));

    const iSel = el("select", "select-input");
    iSel.setAttribute("aria-label", "Select incident for manual assignment");
    for (const i of openIncidents) {
      const place = placeById(state, i.place_id);
      const o = el("option", "", `${i.id} (${place ? place.name : i.place_id})`);
      o.value = i.id;
      iSel.appendChild(o);
    }
    const defaultInc = openIncidents.find((i) => i.id === ui.assignDraft.incident_id) || openIncidents[0];
    iSel.value = defaultInc.id;
    iSel.addEventListener("change", () => (ui.assignDraft.incident_id = iSel.value));

    const note = el("input", "text-input");
    note.type = "text";
    note.disabled = isBusy;
    note.placeholder = "Reason for hand assignment";
    note.value = ui.assignDraft.note;
    note.addEventListener("input", () => (ui.assignDraft.note = note.value));

    const submit = el("button", "btn btn-sm", isBusy ? "Assigning…" : "Assign");
    submit.type = "submit";
    submit.disabled = isBusy || freeResources.length === 0;

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const res = await runPost(
        "/api/assign",
        {
          resource_id: rSel.value,
          incident_id: iSel.value,
          note: note.value.trim() || "Manual officer assignment",
        },
        `Assigned ${rSel.value} to ${iSel.value}.`,
        assignKey
      );
      if (res && res.ok !== false) {
        ui.assignDraft.note = "";
      }
    });

    form.appendChild(rSel);
    form.appendChild(iSel);
    form.appendChild(note);
    form.appendChild(submit);
    wrap.appendChild(form);
    appendFeedback(wrap, assignKey);
  }

  container.replaceChildren(wrap);
}

function renderAuditTab(state) {
  const container = document.getElementById("tab-audit");
  if (!container) return;

  const wrap = el("div", "");
  const toolbar = el("div", "toolbar-row");
  toolbar.appendChild(el("span", "meta-label", `${(state.audit || []).length} logged officer actions`));
  const exportBtn = el("button", "btn btn-sm", "Export JSON");
  exportBtn.type = "button";
  exportBtn.addEventListener("click", async () => {
    try {
      let data = state.audit || [];
      if (ui.actions && typeof ui.actions.exportAudit === "function") {
        data = await ui.actions.exportAudit();
        if (data === undefined) return;
      }
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `neerusignal-audit-${fmtTime(state.now).replace(":", "")}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      showBanner(err && err.message ? err.message : "Could not export audit log.");
    }
  });
  toolbar.appendChild(exportBtn);
  wrap.appendChild(toolbar);

  const entries = state.audit || [];
  if (entries.length === 0) {
    wrap.appendChild(el("p", "empty-state", "No officer actions logged yet."));
    container.replaceChildren(wrap);
    return;
  }

  const table = el("table", "data-table");
  const thead = el("thead", "");
  const hrow = el("tr", "");
  for (const h of ["Sim time", "Action", "Target", "Rev", "Evidence", "Note"]) {
    hrow.appendChild(el("th", "", h));
  }
  thead.appendChild(hrow);
  table.appendChild(thead);

  const tbody = el("tbody", "");
  for (const a of entries) {
    const tr = el("tr", "");
    tr.appendChild(el("td", "tabular", fmtTime(a.at)));
    tr.appendChild(el("td", "", a.action));
    tr.appendChild(el("td", "", a.target));
    tr.appendChild(el("td", "tabular", a.incident_revision === null ? "—" : a.incident_revision));
    tr.appendChild(el("td", "", (a.evidence_ids || []).join(", ") || "—"));
    tr.appendChild(el("td", "", a.note || "—"));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  wrap.appendChild(table);

  container.replaceChildren(wrap);
}

export function render(state, actions) {
  ui.state = state;
  ui.actions = actions || ui.actions;
  initBindings();

  if (!ui.selectedReportId && state.feed && state.feed.length > 0) {
    ui.selectedReportId = state.feed[0].raw.id;
    ui.selectedIncidentId = state.feed[0].link ? state.feed[0].link.incident_id : null;
  }

  renderTopbar(state, ui.actions);
  renderFeed(state);
  renderMap(state);
  renderGauges(state);
  renderUnplaced(state);
  renderDecisions(state);
  renderEvidenceTab(state);
  renderChangesTab(state);
  renderResourcesTab(state);
  renderAuditTab(state);
  const changesBtn = document.getElementById("tab-btn-changes");
  if (changesBtn) {
    const n = (state.changes || []).length;
    changesBtn.textContent = n > 0 ? `Proposal changes (${n})` : "Proposal changes";
  }
  const auditBtn = document.getElementById("tab-btn-audit");
  if (auditBtn) {
    const n = (state.audit || []).length;
    auditBtn.textContent = n > 0 ? `Audit log (${n})` : "Audit log";
  }
  setActiveTab(ui.activeTab);
}

// Simulated fixture state built from design spec §8 for standalone preview before backend integration.
// Zero live Gemini calls are claimed here; all parsed entries are explicitly marked "rule".
export const FIXTURE_STATE = {
  simulated: true,
  now: 30,
  running: true,
  paused: true,
  typed_left: 15,
  places: [
    { id: "moosarambagh-lane-4", name: "Moosarambagh Lane 4", zone: "Moosarambagh", lat: 17.3728, lng: 78.5082, aliases: ["lane 4"], kind: "landmark" },
    { id: "moosarambagh-lane-5", name: "Moosarambagh Lane 5", zone: "Moosarambagh", lat: 17.3736, lng: 78.5091, aliases: ["lane 5"], kind: "landmark" },
    { id: "sai-residency", name: "Sai Residency", zone: "Moosarambagh", lat: 17.3719, lng: 78.5065, aliases: ["sai residency"], kind: "landmark" },
    { id: "malakpet-depot", name: "Malakpet Bus Depot Back Lane", zone: "Malakpet", lat: 17.3749, lng: 78.4978, aliases: ["bus depot"], kind: "landmark" },
    { id: "chaderghat-huts", name: "Chaderghat Riverside Huts", zone: "Chaderghat", lat: 17.3792, lng: 78.4906, aliases: ["riverside huts"], kind: "landmark" },
    { id: "amberpet-school", name: "Amberpet Govt School Shelter", zone: "Amberpet", lat: 17.3915, lng: 78.5162, aliases: ["govt school"], kind: "landmark" },
    { id: "amberpet-locality", name: "Amberpet (locality)", zone: "Amberpet", lat: 17.395, lng: 78.522, aliases: ["amberpet"], kind: "locality" },
  ],
  gauges: [
    { zone: "Chaderghat", level: "waist" },
    { zone: "Malakpet", level: null },
    { zone: "Moosarambagh", level: "chest" },
    { zone: "Amberpet", level: "chest" },
  ],
  resources: [
    { id: "b1", kind: "boat", name: "Boat 1", capacity: 8, lat: 17.3788, lng: 78.4912, zone: "Chaderghat", available_from: 0, status: "dispatched", incident_id: "INC-CH1" },
    { id: "b2", kind: "boat", name: "Boat 2", capacity: 8, lat: 17.391, lng: 78.5155, zone: "Amberpet", available_from: 0, status: "dispatched", incident_id: "INC-AM1" },
    { id: "t1", kind: "team", name: "Team 1", capacity: 15, lat: 17.3795, lng: 78.4922, zone: "Chaderghat", available_from: 0, status: "available", incident_id: null },
    { id: "b3", kind: "boat", name: "Boat 3", capacity: 8, lat: 17.386, lng: 78.512, zone: "Amberpet", available_from: 28, status: "available", incident_id: null },
    { id: "t2", kind: "team", name: "Team 2", capacity: 15, lat: 17.3865, lng: 78.5128, zone: "Amberpet", available_from: 0, status: "available", incident_id: null },
  ],
  incidents: [
    {
      id: "INC-CH1",
      revision: 1,
      place_id: "chaderghat-huts",
      zone: "Chaderghat",
      report_ids: ["r019", "r020"],
      groups: [["r019"], ["r020"]],
      first_at: 2,
      last_at: 3,
      need_type: "rescue",
      vulnerable: false,
      water_level: "waist",
      people: { supported: { min: 10, max: 10 }, disputed: [] },
      resolution: "none",
      disputes: [],
      late_report_ids: [],
      evidence_best: 85,
      evidence_tier: "strong",
      urgency: 62,
      band: "high",
      outstanding: 2,
      assigned: ["b1"],
      summary: "Chaderghat riverside huts, 10 people in waist-deep water; Boat 1 committed.",
    },
    {
      id: "INC-AM1",
      revision: 1,
      place_id: "amberpet-school",
      zone: "Amberpet",
      report_ids: ["r021", "r022"],
      groups: [["r021"], ["r022"]],
      first_at: 4,
      last_at: 5,
      need_type: "rescue",
      vulnerable: true,
      water_level: "chest",
      people: { supported: { min: 15, max: 15 }, disputed: [] },
      resolution: "none",
      disputes: [],
      late_report_ids: [],
      evidence_best: 85,
      evidence_tier: "strong",
      urgency: 90,
      band: "critical",
      outstanding: 7,
      assigned: ["b2"],
      summary: "Amberpet govt school shelter, 15 people with children in chest-deep water; Boat 2 committed.",
    },
    {
      id: "INC-M4",
      revision: 3,
      place_id: "moosarambagh-lane-4",
      zone: "Moosarambagh",
      report_ids: ["r001", "r002", "r008", "r009"],
      groups: [["r001", "r008"], ["r002"], ["r009"]],
      first_at: 18,
      last_at: 30,
      need_type: "rescue",
      vulnerable: false,
      water_level: "chest",
      people: { supported: { min: 12, max: 12 }, disputed: [] },
      resolution: "claimed",
      disputes: [
        {
          kind: "resolution",
          supporting: ["r001", "r002"],
          conflicting: ["r009"],
          note: "All-clear from a different sender (c-41) cannot close this rescue without verification.",
        },
      ],
      late_report_ids: [],
      evidence_best: 85,
      evidence_tier: "strong",
      urgency: 82,
      band: "critical",
      outstanding: 12,
      assigned: [],
      summary: "12 people reported trapped on terrace at Moosarambagh Lane 4; unverified all-clear received.",
    },
    {
      id: "INC-M5",
      revision: 1,
      place_id: "moosarambagh-lane-5",
      zone: "Moosarambagh",
      report_ids: ["r018"],
      groups: [["r018"]],
      first_at: 21,
      last_at: 21,
      need_type: "rescue",
      vulnerable: false,
      water_level: "chest",
      people: { supported: { min: 3, max: 3 }, disputed: [] },
      resolution: "none",
      disputes: [],
      late_report_ids: [],
      evidence_best: 60,
      evidence_tier: "strong",
      urgency: 68,
      band: "high",
      outstanding: 3,
      assigned: [],
      summary: "3 people on the roof of the corner house, Moosarambagh Lane 5.",
    },
    {
      id: "INC-SR",
      revision: 2,
      place_id: "sai-residency",
      zone: "Moosarambagh",
      report_ids: ["r016", "r017"],
      groups: [["r016"], ["r017"]],
      first_at: 22,
      last_at: 26,
      need_type: "rescue",
      vulnerable: false,
      water_level: "waist",
      people: { supported: { min: 5, max: 5 }, disputed: [] },
      resolution: "claimed",
      disputes: [
        {
          kind: "resolution",
          supporting: ["r016"],
          conflicting: ["r017"],
          note: "Household-only all-clear from w-52 leaves Sai Residency ground-floor rescue active.",
        },
      ],
      late_report_ids: [],
      evidence_best: 60,
      evidence_tier: "strong",
      urgency: 59,
      band: "high",
      outstanding: 5,
      assigned: [],
      summary: "5 people trapped on ground floor of Sai Residency; household all-clear noted.",
    },
    {
      id: "INC-DP",
      revision: 2,
      place_id: "malakpet-depot",
      zone: "Malakpet",
      report_ids: ["r011"],
      groups: [["r011"]],
      first_at: 16,
      last_at: 16,
      need_type: "evacuation",
      vulnerable: true,
      water_level: "waist",
      people: { supported: { min: 8, max: 8 }, disputed: [] },
      resolution: "none",
      disputes: [],
      late_report_ids: [],
      evidence_best: 60,
      evidence_tier: "strong",
      urgency: 74,
      band: "critical",
      outstanding: 8,
      assigned: [],
      summary: "8 people including an elderly woman need evacuation behind Malakpet bus depot.",
    },
    {
      id: "INC-RUM",
      revision: 1,
      place_id: "amberpet-locality",
      zone: "Amberpet",
      report_ids: ["r003", "r012", "r013", "r014", "r015"],
      groups: [["r003", "r012", "r013", "r014", "r015"]],
      first_at: 6,
      last_at: 11,
      need_type: "rescue",
      vulnerable: false,
      water_level: "roof",
      people: { supported: null, disputed: [] },
      resolution: "none",
      disputes: [],
      late_report_ids: [],
      evidence_best: 0,
      evidence_tier: "weak",
      urgency: 52,
      band: "moderate",
      outstanding: 4,
      assigned: [],
      summary: "Unverified forwarded post claiming entire Amberpet under 10 feet of water.",
    },
  ],
  feed: [
    {
      raw: {
        id: "r009",
        channel: "call",
        sender_id: "c-41",
        text: "Moosarambagh lane 4, water has gone down now, the families came down, we are fine.",
        sent_at: 30,
        received_at: 30,
      },
      parsed: {
        report_id: "r009",
        status: "parsed",
        ai_source: "rule",
        language: "en",
        english_summary: "Unverified all-clear claim for Moosarambagh Lane 4 from a different caller.",
        need_type: "all_clear",
        people_count: null,
        vulnerable: false,
        water_level: "none",
        firsthand: true,
        forwarded: false,
        checkable_detail: true,
        observed_at: null,
        all_clear_scope: "whole_incident",
        place_id: "moosarambagh-lane-4",
        location_text: "Moosarambagh lane 4",
        location_source: "text",
        location_confidence: "exact",
        location_flags: [],
        suggested_place_id: null,
        ask_back: null,
      },
      link: {
        report_id: "r009",
        decision: "linked",
        incident_id: "INC-M4",
        relation: "contradiction",
        related_report_id: "r002",
        basis: "water has gone down now, the families came down, we are fine",
        similarity: 0.86,
        source: "rule",
        review_incident_id: null,
      },
      evidence: {
        score: 45,
        factors: [
          { key: "direct", label: "Direct observation", points: 25, max: 25 },
          { key: "location", label: "Specific location", points: 20, max: 20 },
          { key: "time", label: "Time of observation", points: 0, max: 15 },
          { key: "detail", label: "Checkable detail", points: 0, max: 15 },
          { key: "support", label: "Independent support", points: 0, max: 25 },
        ],
      },
      late: false,
    },
    {
      raw: {
        id: "r017",
        channel: "whatsapp",
        sender_id: "w-52",
        text: "Sai Residency second floor, my family is safe, we do not need help.",
        sent_at: 26,
        received_at: 26,
      },
      parsed: {
        report_id: "r017",
        status: "parsed",
        ai_source: "rule",
        language: "en",
        english_summary: "Household-level all-clear for second floor of Sai Residency.",
        need_type: "all_clear",
        people_count: null,
        vulnerable: false,
        water_level: null,
        firsthand: true,
        forwarded: false,
        checkable_detail: false,
        observed_at: null,
        all_clear_scope: "household",
        place_id: "sai-residency",
        location_text: "Sai Residency",
        location_source: "text",
        location_confidence: "exact",
        location_flags: [],
        suggested_place_id: null,
        ask_back: null,
      },
      link: {
        report_id: "r017",
        decision: "linked",
        incident_id: "INC-SR",
        relation: "contradiction",
        related_report_id: "r016",
        basis: "my family is safe, we do not need help",
        similarity: 0.78,
        source: "rule",
        review_incident_id: null,
      },
      evidence: {
        score: 45,
        factors: [
          { key: "direct", label: "Direct observation", points: 25, max: 25 },
          { key: "location", label: "Specific location", points: 20, max: 20 },
          { key: "time", label: "Time of observation", points: 0, max: 15 },
          { key: "detail", label: "Checkable detail", points: 0, max: 15 },
          { key: "support", label: "Independent support", points: 0, max: 25 },
        ],
      },
      late: false,
    },
    {
      raw: {
        id: "r018",
        channel: "call",
        sender_id: "c-23",
        text: "Moosarambagh lane 5, 3 people on the roof of the corner house, water chest high.",
        sent_at: 21,
        received_at: 21,
      },
      parsed: {
        report_id: "r018",
        status: "parsed",
        ai_source: "rule",
        language: "en",
        english_summary: "3 people on a roof at Moosarambagh Lane 5 with chest-high water.",
        need_type: "rescue",
        people_count: 3,
        vulnerable: false,
        water_level: "chest",
        firsthand: true,
        forwarded: false,
        checkable_detail: true,
        observed_at: null,
        all_clear_scope: null,
        place_id: "moosarambagh-lane-5",
        location_text: "Moosarambagh lane 5",
        location_source: "text",
        location_confidence: "exact",
        location_flags: [],
        suggested_place_id: null,
        ask_back: null,
      },
      link: {
        report_id: "r018",
        decision: "new",
        incident_id: "INC-M5",
        relation: "unrelated",
        related_report_id: "r002",
        basis: "lane 5 corner house — separate street from lane 4",
        similarity: 0.61,
        source: "rule",
        review_incident_id: null,
      },
      evidence: {
        score: 60,
        factors: [
          { key: "direct", label: "Direct observation", points: 25, max: 25 },
          { key: "location", label: "Specific location", points: 20, max: 20 },
          { key: "time", label: "Time of observation", points: 0, max: 15 },
          { key: "detail", label: "Checkable detail", points: 15, max: 15 },
          { key: "support", label: "Independent support", points: 0, max: 25 },
        ],
      },
      late: false,
    },
    {
      raw: {
        id: "r002",
        channel: "call",
        sender_id: "c-07",
        text: "Moosarambagh lane number 4 se bol raha hoon, chhat par 12 log phanse hain, paani seene tak hai, jaldi boat bhejo.",
        sent_at: 20,
        received_at: 20,
      },
      parsed: {
        report_id: "r002",
        status: "parsed",
        ai_source: "rule",
        language: "hi-Latn",
        english_summary: "12 people stranded on terrace at Moosarambagh Lane 4 with chest-high water.",
        need_type: "rescue",
        people_count: 12,
        vulnerable: false,
        water_level: "chest",
        firsthand: true,
        forwarded: false,
        checkable_detail: true,
        observed_at: null,
        all_clear_scope: null,
        place_id: "moosarambagh-lane-4",
        location_text: "Moosarambagh lane number 4",
        location_source: "text",
        location_confidence: "exact",
        location_flags: [],
        suggested_place_id: null,
        ask_back: null,
      },
      link: {
        report_id: "r002",
        decision: "linked",
        incident_id: "INC-M4",
        relation: "independent",
        related_report_id: "r001",
        basis: "chhat par 12 log phanse hain, paani seene tak hai",
        similarity: 0.89,
        source: "rule",
        review_incident_id: null,
      },
      evidence: {
        score: 85,
        factors: [
          { key: "direct", label: "Direct observation", points: 25, max: 25 },
          { key: "location", label: "Specific location", points: 20, max: 20 },
          { key: "time", label: "Time of observation", points: 0, max: 15 },
          { key: "detail", label: "Checkable detail", points: 15, max: 15 },
          { key: "support", label: "Independent support", points: 25, max: 25 },
        ],
      },
      late: false,
    },
    {
      raw: {
        id: "r001",
        channel: "whatsapp",
        sender_id: "w-11",
        text: "Moosarambagh lane 4 lo neellu intloki vachesayi. 3 families terrace meeda unnaru. Please boat pampandi.",
        sent_at: 18,
        received_at: 18,
      },
      parsed: {
        report_id: "r001",
        status: "parsed",
        ai_source: "rule",
        language: "te-Latn",
        english_summary: "3 families on terrace at Moosarambagh Lane 4 requesting a rescue boat.",
        need_type: "rescue",
        people_count: null,
        vulnerable: false,
        water_level: null,
        firsthand: true,
        forwarded: false,
        checkable_detail: true,
        observed_at: null,
        all_clear_scope: null,
        place_id: "moosarambagh-lane-4",
        location_text: "Moosarambagh lane 4",
        location_source: "text",
        location_confidence: "exact",
        location_flags: [],
        suggested_place_id: null,
        ask_back: null,
      },
      link: {
        report_id: "r001",
        decision: "new",
        incident_id: "INC-M4",
        relation: null,
        related_report_id: null,
        basis: null,
        similarity: null,
        source: "rule",
        review_incident_id: null,
      },
      evidence: {
        score: 70,
        factors: [
          { key: "direct", label: "Direct observation", points: 25, max: 25 },
          { key: "location", label: "Specific location", points: 20, max: 20 },
          { key: "time", label: "Time of observation", points: 0, max: 15 },
          { key: "detail", label: "Checkable detail", points: 0, max: 15 },
          { key: "support", label: "Independent support", points: 25, max: 25 },
        ],
      },
      late: false,
    },
    {
      raw: {
        id: "r004",
        channel: "sms",
        sender_id: "m-33",
        text: "Help. My grandmother cannot walk and water is at our door. 8 of us are stuck.",
        sent_at: 8,
        received_at: 8,
      },
      parsed: {
        report_id: "r004",
        status: "parsed",
        ai_source: "rule",
        language: "en",
        english_summary: "8 people including grandmother stuck with water at the door; location missing.",
        need_type: "rescue",
        people_count: 8,
        vulnerable: true,
        water_level: null,
        firsthand: true,
        forwarded: false,
        checkable_detail: true,
        observed_at: null,
        all_clear_scope: null,
        place_id: null,
        location_text: null,
        location_source: "none",
        location_confidence: "unknown",
        location_flags: [],
        suggested_place_id: "malakpet-depot",
        ask_back: "Please share your area and the nearest landmark.",
      },
      link: {
        report_id: "r004",
        decision: "unplaced",
        incident_id: null,
        relation: null,
        related_report_id: null,
        basis: null,
        similarity: null,
        source: "rule",
        review_incident_id: null,
      },
      evidence: null,
      late: false,
    },
    {
      raw: {
        id: "r003",
        channel: "social",
        sender_id: "s-90",
        text: "BREAKING!!! Entire Amberpet under 10 feet water, hundreds missing, share max!!!",
        sent_at: 6,
        received_at: 6,
      },
      parsed: {
        report_id: "r003",
        status: "parsed",
        ai_source: "rule",
        language: "en",
        english_summary: "Forwarded social post claiming Amberpet submerged; unverified.",
        need_type: "rescue",
        people_count: null,
        vulnerable: false,
        water_level: "roof",
        firsthand: false,
        forwarded: true,
        checkable_detail: false,
        observed_at: null,
        all_clear_scope: null,
        place_id: "amberpet-locality",
        location_text: "Amberpet",
        location_source: "text",
        location_confidence: "area",
        location_flags: [],
        suggested_place_id: null,
        ask_back: null,
      },
      link: {
        report_id: "r003",
        decision: "new",
        incident_id: "INC-RUM",
        relation: "copy",
        related_report_id: null,
        basis: "5 forwarded copies grouped as 1 evidence group",
        similarity: 0.99,
        source: "rule",
        review_incident_id: null,
      },
      evidence: {
        score: 0,
        factors: [
          { key: "direct", label: "Direct observation", points: 0, max: 25 },
          { key: "location", label: "Specific location", points: 0, max: 20 },
          { key: "time", label: "Time of observation", points: 0, max: 15 },
          { key: "detail", label: "Checkable detail", points: 0, max: 15 },
          { key: "support", label: "Independent support", points: 0, max: 25 },
        ],
      },
      late: false,
    },
  ],
  unplaced: [
    {
      raw: {
        id: "r004",
        channel: "sms",
        sender_id: "m-33",
        text: "Help. My grandmother cannot walk and water is at our door. 8 of us are stuck.",
        sent_at: 8,
        received_at: 8,
      },
      parsed: {
        report_id: "r004",
        status: "parsed",
        ai_source: "rule",
        language: "en",
        english_summary: "8 people including grandmother stuck with water at the door; location missing.",
        need_type: "rescue",
        people_count: 8,
        vulnerable: true,
        water_level: null,
        firsthand: true,
        forwarded: false,
        checkable_detail: true,
        observed_at: null,
        all_clear_scope: null,
        place_id: null,
        location_text: null,
        location_source: "none",
        location_confidence: "unknown",
        location_flags: [],
        suggested_place_id: "malakpet-depot",
        ask_back: "Please share your area and the nearest landmark.",
      },
      link: {
        report_id: "r004",
        decision: "unplaced",
        incident_id: null,
        relation: null,
        related_report_id: null,
        basis: null,
        similarity: null,
        source: "rule",
        review_incident_id: null,
      },
      evidence: null,
      late: false,
    },
  ],
  questions: [
    {
      id: "Q-INC-M4",
      incident_id: "INC-M4",
      about: "resolution",
      ask_report_id: "r002",
      language: "hi-Latn",
      text_local: "Kya Lane 4 ke 12 log abhi bhi chhat par hain ya sab safe neeche aa gaye hain?",
      text_en: "Are the 12 people at Lane 4 still on the terrace or has everyone come down safely?",
      state: "proposed",
      reply_report_id: null,
      if_confirmed: "Dispatch Boat 3 to Moosarambagh Lane 4 immediately.",
      if_resolved: "Close Lane 4 and keep Boat 3 available for Malakpet Depot.",
      changes_plan: true,
    },
  ],
  plan: {
    strategy: "zone_aware",
    proposals: [
      {
        id: "verify:INC-M4@3",
        kind: "verify",
        incident_id: "INC-M4",
        incident_revision: 3,
        resource_id: null,
        eta_min: null,
        evidence_ids: ["r001", "r002", "r009"],
        reason: "Unverified all-clear from a different sender conflicts with chest-high rescue reports. Confirm before committing Boat 3.",
        reason_source: "rule",
        question_id: "Q-INC-M4",
      },
      {
        id: "respond:INC-DP:b3@2",
        kind: "respond",
        incident_id: "INC-DP",
        incident_revision: 2,
        resource_id: "b3",
        eta_min: 14,
        evidence_ids: ["r011"],
        reason: "Malakpet currently has zero zone coverage and includes a vulnerable elderly resident.",
        reason_source: "rule",
        question_id: null,
      },
    ],
    waiting: [
      {
        incident_id: "INC-M5",
        reason: "No free boat left after covering critical zones; Team 1 cannot replace boat in chest-high water.",
      },
      {
        incident_id: "INC-SR",
        reason: "Household-only all-clear leaves Sai Residency active; awaiting next free boat.",
      },
    ],
    coverage: {
      zones_needing: ["Moosarambagh", "Malakpet"],
      zones_reached: ["Malakpet"],
    },
  },
  tradeoff: "Boat 3 is proposed for Malakpet Depot for zone coverage while Moosarambagh Lane 4's disputed all-clear is verified (fixture preview).",
  changes: [
    {
      at: 30,
      cause: "Unverified all-clear r009 arrived for Moosarambagh Lane 4",
      before: [{ id: "respond:INC-M4:b3@2", text: "Send Boat 3 → Moosarambagh Lane 4 (ETA 11 min)" }],
      after: [
        { id: "verify:INC-M4@3", text: "Verify Moosarambagh Lane 4 before closing" },
        { id: "respond:INC-DP:b3@2", text: "Send Boat 3 → Malakpet Bus Depot (ETA 14 min)" },
      ],
    },
  ],
  audit: [],
  sample_replies: [
    {
      place_id: "moosarambagh-lane-4",
      replies: [
        "Abhi bhi 12 log chhat par hain, boat nahi aayi.",
        "Sab log neeche aa gaye hain, 12 ke 12 safe hain.",
      ],
    },
  ],
  ai: {
    live_calls: 0,
    cache_hits: 0,
    failures: 0,
    last_model: "fixture-preview (no live Gemini)",
    degraded: false,
    plan_as_of: 30,
  },
};

// Standalone preview actions used only when ./app.js is absent.
export function createFixtureActions(onUpdate) {
  let local = structuredClone(FIXTURE_STATE);
  let seq = 1;

  return {
    isFixture: true,
    getState() {
      return local;
    },
    async exportAudit() {
      return local.audit;
    },
    async post(path, body) {
      if (path === "/api/reports") {
        const id = `u${String(seq++).padStart(3, "0")}`;
        const raw = {
          id,
          channel: (body && body.channel) || "sms",
          sender_id: `u-${id}`,
          text: String((body && body.text) || "").trim(),
          sent_at: local.now,
          received_at: local.now,
        };
        local.feed.unshift({ raw, parsed: null, link: null, evidence: null, late: false });
        local.typed_left = Math.max(0, local.typed_left - 1);
        onUpdate(local);
        return { ok: true };
      }
      if (path.startsWith("/api/unplaced/") && path.endsWith("/place")) {
        const reportId = decodeURIComponent(path.split("/")[3]);
        const placeId = body && body.place_id;
        local.unplaced = local.unplaced.filter((u) => u.raw.id !== reportId);
        const f = local.feed.find((x) => x.raw.id === reportId);
        if (f && f.parsed) {
          f.parsed.place_id = placeId;
          f.parsed.location_source = "officer";
          f.parsed.location_confidence = "exact";
        }
        local.audit.unshift({
          at: local.now,
          wall_time: new Date().toISOString(),
          action: "placed",
          target: reportId,
          incident_revision: null,
          evidence_ids: [reportId],
          note: `Fixture preview: placed at ${placeId}`,
        });
        onUpdate(local);
        return { ok: true };
      }
      if (path === "/api/scenario/pause") {
        local.paused = true;
        onUpdate(local);
        return { ok: true };
      }
      if (path === "/api/scenario/resume" || path === "/api/scenario/start") {
        local.running = true;
        local.paused = false;
        onUpdate(local);
        return { ok: true };
      }
      if (path === "/api/scenario/reset") {
        local = structuredClone(FIXTURE_STATE);
        seq = 1;
        onUpdate(local);
        return { ok: true };
      }
      return {
        ok: false,
        status: 503,
        error: "Fixture preview mode: backend API is required for approvals, replies, linking, and assignments.",
      };
    },
  };
}
