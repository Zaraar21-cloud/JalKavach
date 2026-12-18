import { h, icon } from "./dom.js";

const colors = ["#ffcf45", "#ff9326", "#f85729", "#bb1843"];
const labels = { count: ["1", "2", "3–4", "5+"], depth: ["Ankle", "Knee", "Waist", "Chest+"] };
const rank = (c, mode) =>
  mode === "depth" ? c.level : c.count >= 5 ? 4 : c.count >= 3 ? 3 : c.count === 2 ? 2 : 1;

// Project the already-aggregated cells, never the members of the reports feed.
// Both renderers use this canvas. Adjacent gradients overlap, and the highest
// category is painted last so adding two shallow reports cannot produce a deep one.
export function shade(ctx, cells, mode, project, zoom, width, height) {
  if (mode === "off") return;
  for (const cell of cells) {
    const n = rank(cell, mode);
    if (!n) continue;
    const [x, y] = project(cell);
    const radius = Math.max(14, (180 * 512 * 2 ** zoom) / (40075017 * Math.cos((cell.lat * Math.PI) / 180)));
    if (x < -radius || x > width + radius || y < -radius || y > height + radius) continue;
    const g = ctx.createRadialGradient(x, y, 0, x, y, radius);
    const color = colors[n - 1];
    g.addColorStop(0, color + "cf");
    g.addColorStop(0.35, color + "a6");
    g.addColorStop(0.69, color + "58");
    g.addColorStop(1, color + "00");
    ctx.fillStyle = g;
    ctx.fillRect(x - radius, y - radius, 2 * radius, 2 * radius);
  }
}

export function floodControls(api, map, notify) {
  const area = document.getElementById("area-info");
  const menu = h("details", { class: "layers-menu" });
  const summary = h("summary", {}, icon("heat", 21), "Flood map", icon("down", 16));
  const body = h("div", { class: "layers-body" });
  menu.append(summary, body);
  document.getElementById("layers").append(menu);
  let mode = "count",
    snapshot = null,
    error = false,
    sequence = 0,
    signature = "";
  function change(value) {
    mode = value;
    menu.open = false;
    summary.focus({ preventScroll: true });
    render();
  }
  function render() {
    const cells = (snapshot?.cells || [])
      .filter((c) => rank(c, mode) > 0)
      .sort((a, b) => rank(a, mode) - rank(b, mode));
    const visible = mode !== "off";
    const next = JSON.stringify([cells, mode, error, !!snapshot]);
    if (next === signature) return;
    signature = next;
    map.heat(cells, mode);
    summary.classList.toggle("layer-on", visible);
    body.replaceChildren(
      ...[
        h("strong", {}, "Open reports · last 6 hours"),
        ...[
          ["count", "Report density"],
          ["depth", "Reported water depth"],
          ["off", "Hide heatmap"],
        ].map(([value, label]) =>
          h(
            "button",
            { type: "button", "aria-pressed": String(value === mode), onclick: () => change(value) },
            label,
            value === mode && icon("check", 18),
          ),
        ),
        h(
          "small",
          {},
          mode === "depth"
            ? "Highest reported depth in each area. Reports without a depth are excluded."
            : "Each browser counts once per area. A busy area may have many reports at the same depth.",
        ),
        h("small", {}, "Areas are approximate, about 220 m across. No shading does not mean an area is safe."),
        cells.length && visible
          ? h(
              "button",
              {
                type: "button",
                class: "see-areas",
                onclick: () => {
                  menu.open = false;
                  map.fit(cells);
                },
              },
              icon("center", 17),
              "Show reported areas",
            )
          : null,
      ].filter(Boolean),
    );
    const text = error
      ? snapshot
        ? "Last update unavailable · older reports shown"
        : "Flood reports unavailable"
      : !snapshot
        ? "Loading flood reports…"
        : !cells.length
          ? mode === "depth"
            ? "No depths reported in 6h"
            : "No open reports in 6h"
          : null;
    area.replaceChildren();
    if (!visible) return;
    const key = h("button", {
      type: "button",
      class: "heat-key",
      "aria-label": "Heatmap legend and options",
      onclick: () => {
        menu.open = true;
        summary.focus({ preventScroll: true });
      },
    });
    if (text) key.append(icon("info", 16), text);
    else
      key.append(
        h("strong", {}, mode === "depth" ? "Depth · 6h" : "Reports · 6h"),
        ...labels[mode].map((label, i) => h("span", {}, h("i", { style: { background: colors[i] } }), label)),
      );
    area.append(key);
  }
  const refresh = async () => {
    const n = ++sequence;
    try {
      const result = await api.request("flood-map");
      if (n !== sequence) return;
      snapshot = result;
      error = false;
    } catch {
      if (n !== sequence) return;
      if (!error && snapshot) notify("Map updates paused. Showing the last available reports.");
      error = true;
    }
    render();
  };
  document.addEventListener("click", (e) => {
    if (!menu.contains(e.target) && !area.contains(e.target)) menu.open = false;
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && menu.open) {
      menu.open = false;
      summary.focus();
    }
  });
  render();
  void refresh();
  setInterval(() => {
    if (!document.hidden) void refresh();
  }, 10000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void refresh();
  });
  return refresh;
}
