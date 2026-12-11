// route.js — itinéraire interactif (vues 2D et 3D) : clic départ, clic arrivée, A* haute résolution dans un Worker.
// Affiche le chemin choisi (plein) et la ligne droite (pointillés), avec longueur réelle, pente max, dénivelé, durée.
// Profils : Direct / Équilibré / Prudent (pénalité de pente) ; plafond dur 25° piéton, 15° rover.
// API pour les autres scripts : MarsRoute.setObstacles([{lon, lat, r}]) -> recalcul automatique.
window.MarsRoute = (() => {
  const base = new URL(".", location.href).href;
  const worker = new Worker("lib/route_worker.js");
  worker.postMessage({ type: "init", base });
  let map = null, start = null, goal = null, next = "start", obstacles = [], seq = 0, last = null, smax = 25, profile = "equilibre";
  const listeners = [];

  // ---- panneau
  const css = `#route{position:absolute;z-index:5;right:72px;top:12px;width:330px;padding:10px 12px;font:13px/1.4 system-ui,sans-serif}
  #route h4{margin:0 0 6px;font-size:13px;display:flex;justify-content:space-between;align-items:center}
  #route .btns{display:flex;gap:6px;margin:6px 0}#route button,#route select{font:inherit;background:rgba(255,255,255,.08);color:inherit;border:1px solid rgba(255,255,255,.18);border-radius:7px;padding:3px 8px;cursor:pointer}
  #route button.on{background:#ff7a1a;border-color:#ff7a1a;color:#111}#route .r{display:grid;grid-template-columns:auto 1fr 1fr;gap:1px 10px;margin-top:6px}#route .r .h{font-size:11px;opacity:.75}#route .bad{color:#ff6b5e}#route .sel{display:flex;gap:6px;margin:4px 0}#route .sel label{font-size:11px;opacity:.75;display:flex;flex-direction:column;gap:2px}
  #route .r b{font-variant-numeric:tabular-nums}#route .msg{margin-top:6px;color:#ffcf66}#route .tag{opacity:.65;font-size:11px}
  #route .ai{font-size:11px;padding:1px 6px;border-radius:9px;background:rgba(255,255,255,.1)}#route .ai.on{background:#2f8f4e}`;
  document.head.insertAdjacentHTML("beforeend", `<style>${css}</style>`);
  document.body.insertAdjacentHTML("beforeend", `<section id="route" class="glass">
    <h4>Route <span id="r_ai" class="ai" title="AI observation server">AI offline</span></h4>
    <div class="btns"><button id="r_s" class="on">Start</button><button id="r_g">Goal</button><button id="r_x">Clear</button></div>
    <div class="sel"><label>Profile<select id="r_prof" title="Slope penalty: Direct (slope/25°)², Balanced (slope/15°)², Cautious (slope/10°)³">
        <option value="direct">Direct</option><option value="equilibre" selected>Balanced</option><option value="prudent">Cautious</option></select></label>
      <label>Slope limit<select id="r_max" title="Maximum traversable slope (cells above it are forbidden)"><option value="25">≤ 25° on foot</option><option value="15">≤ 15° rover</option></select></label></div>
    <div id="r_out" class="tag">Click the start point on the map (sites with detailed terrain: Jezero, Gale, Mawrth, Oxia…).</div></section>`);
  const $ = (id) => document.getElementById(id);
  const fmtM = (m) => m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`;
  const fmtT = (s) => s >= 3600 ? `${Math.floor(s / 3600)} h ${String(Math.round(s % 3600 / 60)).padStart(2, "0")}` : `${Math.max(1, Math.round(s / 60))} min`;
  const setMode = (m) => { next = m; $("r_s").classList.toggle("on", m === "start"); $("r_g").classList.toggle("on", m === "goal"); };
  $("r_s").onclick = (e) => { e.stopPropagation(); setMode("start"); };
  $("r_g").onclick = (e) => { e.stopPropagation(); setMode("goal"); };
  $("r_x").onclick = (e) => { e.stopPropagation(); start = goal = last = null; draw(); setMode("start"); $("r_out").innerHTML = `<span class="tag">Click the start point on the map.</span>`; };
  $("r_max").onchange = (e) => { smax = +e.target.value; compute(); };
  $("r_prof").onchange = (e) => { profile = e.target.value; compute(); };
  $("route").addEventListener("click", (e) => e.stopPropagation());

  // ---- carte
  const empty = { type: "FeatureCollection", features: [] };
  function draw() {
    if (!map || !map.getSource("hr_route")) return;
    map.getSource("hr_route").setData(last && last.ok ? { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: last.coords } } : empty);
    map.getSource("hr_direct").setData(start && goal ? { type: "Feature", properties: { bad: !!(last && last.direct && (last.direct.max_slope_deg > smax || last.direct.obstacles_hit)) },
      geometry: { type: "LineString", coordinates: [start, goal] } } : empty);
    const f = [];
    if (start) f.push({ type: "Feature", properties: { kind: "depart" }, geometry: { type: "Point", coordinates: start } });
    if (goal) f.push({ type: "Feature", properties: { kind: "arrivee" }, geometry: { type: "Point", coordinates: goal } });
    map.getSource("hr_pts").setData({ type: "FeatureCollection", features: f });
  }
  function attach(m) {
    map = m;
    map.addSource("hr_route", { type: "geojson", data: empty });
    map.addSource("hr_pts", { type: "geojson", data: empty });
    map.addSource("hr_direct", { type: "geojson", data: empty });
    map.addLayer({ id: "hr_direct", type: "line", source: "hr_direct", paint: { "line-color": ["case", ["get", "bad"], "#ff6b5e", "#ffffff"],
      "line-width": 2.5, "line-opacity": 0.85, "line-dasharray": [2, 2] } });
    map.addLayer({ id: "hr_route_casing", type: "line", source: "hr_route", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#002b33", "line-width": 8, "line-opacity": 0.6 } });
    map.addLayer({ id: "hr_route", type: "line", source: "hr_route", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": "#00e5ff", "line-width": 4 } });
    map.addLayer({ id: "hr_pts", type: "circle", source: "hr_pts", paint: { "circle-radius": 8, "circle-color": ["match", ["get", "kind"], "depart", "#2e86ff", "#ffb347"],
      "circle-stroke-color": "#fff", "circle-stroke-width": 3, "circle-pitch-alignment": "map" } });
    map.on("click", (e) => {
      const p = [e.lngLat.lng, e.lngLat.lat];
      if (next === "start") { start = p; worker.postMessage({ type: "prefetch", ll: p }); if (!goal) setMode("goal"); } else { goal = p; setMode("start"); }
      last = null; draw(); compute();
    });
    draw();
  }
  (function wait() { if (window.map && window.map.addSource) { try { attach(window.map); return; } catch (e) { /* style pas encore prêt */ } } setTimeout(wait, 150); })();

  // ---- calcul
  let pending = null;
  function compute() {
    if (!start || !goal) { if (start) $("r_out").innerHTML = `<span class="tag">Click the goal.</span>`; return; }
    const id = ++seq;
    $("r_out").innerHTML = `<span class="tag">Computing…</span>`;
    worker.postMessage({ type: "plan", id, start, goal, smax, profile, obstacles });
  }
  worker.onmessage = (e) => {
    const m = e.data; if (m.type !== "result" || m.id !== seq) return;
    const r = m.res; last = r; draw();
    const D = r.direct, slopeCol = (v) => v > r.smax ? "#ff6b5e" : v >= 20 ? "#ff9d2e" : v >= 15 ? "#ffe04a" : "#8fd18f";
    const deg = (v) => `<b style="color:${slopeCol(v)}">${v.toFixed(1)}°</b>`;
    const dcol = D ? `${fmtM(D.length_m)}` : "—";
    const dnote = D ? (D.max_slope_deg > r.smax ? `<span class="bad">too steep (> ${r.smax}°)</span>` : D.obstacles_hit ? `<span class="bad">crosses ${D.obstacles_hit} boulder${D.obstacles_hit > 1 ? "s" : ""}</span>` : "traversable") : "";
    if (!r.ok) {
      $("r_out").innerHTML = `<div class="msg"><b>No safe path</b> under ${r.smax}°${r.obstacles ? " while avoiding boulders" : ""}: no slope is forced.</div>` +
        (D ? `<div class="r"><span></span><span class="h">Chosen</span><span class="h">Direct (dashed)</span>
          <span>Length</span><b>—</b><b>${dcol}</b><span>Max slope</span><b>—</b>${deg(D.max_slope_deg)}</div><div class="tag">${dnote} · computed in ${r.ms} ms</div>` : "");
      listeners.forEach(f => f(r)); return;
    }
    const detour = r.length_m - D.length_m;
    $("r_out").innerHTML = `<div class="r"><span></span><span class="h">Chosen (${({ "Équilibré": "Balanced", "Prudent": "Cautious" })[r.profile] || r.profile})</span><span class="h">Direct (dashed)</span>
      <span>Length</span><b>${fmtM(r.length_m)}</b><b>${dcol}</b>
      <span>Max slope</span>${deg(r.max_slope_deg)}${deg(D.max_slope_deg)}
      <span>Elevation</span><b>+${Math.round(r.up_m)} / −${Math.round(r.down_m)} m</b><b>+${Math.round(D.up_m)} / −${Math.round(D.down_m)} m</b>
      <span>Duration</span><b>≈ ${fmtT(r.duration_s)}</b><b>≈ ${fmtT(D.duration_s)}</b></div>
      <div class="tag" style="margin-top:4px">Direct: ${dnote}. Detour ${detour >= 0 ? "+" : "−"}${fmtM(Math.abs(detour))} (${D.length_m > 0 ? "×" + (r.length_m / D.length_m).toFixed(2) : ""}).</div>
      <div class="tag">Obstacles: ${r.obstacles} avoided (radius + ${r.margin_m} m)${r.ignored ? `, ${r.ignored} ignored (on start/goal)` : ""}</div>
      <div class="tag">Route midpoint: lon <b>${r.coords[r.coords.length >> 1][0].toFixed(5)}</b> lat <b>${r.coords[r.coords.length >> 1][1].toFixed(5)}</b></div>
      <div class="tag">Terrain ${r.cell_fine_m.toFixed(1)} m/px, corridor ±${Math.round(r.corridor_m)} m, coarse ${Math.round(r.cell_coarse_m)} m · computed in ${r.ms} ms</div>`;
    listeners.forEach(f => f(r));
  };

  return {
    setObstacles(list) { const key = JSON.stringify(list); if (key === JSON.stringify(obstacles)) return; obstacles = list;
      clearTimeout(pending); pending = setTimeout(compute, 150); },
    setAI(on) { const b = $("r_ai"); b.textContent = on ? "AI connected" : "AI offline"; b.classList.toggle("on", on); },
    plan(s, g, opts = {}) { start = s; goal = g; if (opts.smax) { smax = opts.smax; $("r_max").value = String(smax); } if (opts.profile) { profile = opts.profile; $("r_prof").value = profile; } compute(); },
    onResult(f) { listeners.push(f); },
    get state() { return { start, goal, obstacles, smax, profile, last }; },
  };
})();
