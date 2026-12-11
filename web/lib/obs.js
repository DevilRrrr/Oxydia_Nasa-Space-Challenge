// obs.js — observations de l'IA (caméra) épinglées sur la carte, et blocs transformés en obstacles d'itinéraire.
// Interroge toutes les 1,5 s le serveur ai_api.py : GET <ai>/api/observations?after=N
// (format : {ok, items:[{id, t, kind:"bloc"|"sable"|"info", lon, lat, mode, pct, text}], last}).
// Adresse du serveur : http://localhost:5050 par défaut, ou ?ai=http://adresse:port dans l'URL de la page.
// Cercles : rouge = bloc (obstacle de 40 m de rayon + 20 m de marge de sécurité, l'itinéraire le contourne), jaune = sable, vert = info.
// La carte envoie aussi la position de l'« astronaute » (centre de l'écran, réticule) : POST <ai>/api/astro,
// utilisée par live.py quand une observation arrive sans lon/lat.
(() => {
  const AI = (new URLSearchParams(location.search).get("ai") || "http://localhost:5050").replace(/\/$/, "");
  const RADIUS = 40, MARGIN = 20, COLORS = { bloc: "#ff3b30", sable: "#ffcf3a", info: "#3ddc84" };
  const LABEL = { bloc: "Boulder(s): obstacle", sable: "Sand", info: "Observation" };
  // mots envoyés en français par l'IA de terrain, affichés en anglais
  const EN = { sable: "sand", sol: "soil", roche: "rock", roches: "rocks", bloc: "boulder", blocs: "boulders", ciel: "sky", proche: "near", loin: "far", lointain: "far" };
  const en = (w) => EN[String(w).toLowerCase()] || w;
  const RM = 3396190, D = 180 / Math.PI;
  let map = null, after = 0, items = [], online = null;
  const empty = { type: "FeatureCollection", features: [] };

  // cercle de r mètres MARTIENS (pas terrestres) autour de [lon, lat]
  const circle = (lon, lat, r, n = 48) => {
    const dLat = r / RM * D, dLon = dLat / Math.cos(lat / D), ring = [];
    for (let k = 0; k <= n; k++) { const a = 2 * Math.PI * k / n; ring.push([lon + dLon * Math.cos(a), lat + dLat * Math.sin(a)]); }
    return ring;
  };
  function render() {
    if (!map) return;
    map.getSource("ai_obs").setData({ type: "FeatureCollection", features: items.map(o => ({ type: "Feature",
      properties: { id: o.id, kind: o.kind, t: o.t, text: o.text || "", mode: o.mode || "", pct: JSON.stringify(o.pct || {}) },
      geometry: { type: "Point", coordinates: [o.lon, o.lat] } })) });
    map.getSource("ai_zone").setData({ type: "FeatureCollection", features: items.filter(o => o.kind === "bloc").flatMap(o => [
      { type: "Feature", properties: { ring: "marge" }, geometry: { type: "Polygon", coordinates: [circle(o.lon, o.lat, RADIUS + MARGIN)] } },
      { type: "Feature", properties: { ring: "bloc" }, geometry: { type: "Polygon", coordinates: [circle(o.lon, o.lat, RADIUS)] } }]) });
    if (window.MarsRoute) MarsRoute.setObstacles(items.filter(o => o.kind === "bloc").map(o => ({ lon: o.lon, lat: o.lat, r: RADIUS })));
  }
  function attach(m) {
    map = m;
    map.addSource("ai_zone", { type: "geojson", data: empty });
    map.addSource("ai_obs", { type: "geojson", data: empty });
    map.addLayer({ id: "ai_zone_fill", type: "fill", source: "ai_zone", paint: { "fill-color": "#ff3b30", "fill-opacity": ["match", ["get", "ring"], "bloc", 0.25, 0.08] } });
    map.addLayer({ id: "ai_zone_line", type: "line", source: "ai_zone", paint: { "line-color": "#ff3b30", "line-width": 1.5, "line-dasharray": [2, 1] } });
    map.addLayer({ id: "ai_obs", type: "circle", source: "ai_obs", paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 4, 14, 8, 18, 12],
      "circle-color": ["match", ["get", "kind"], "bloc", COLORS.bloc, "sable", COLORS.sable, COLORS.info],
      "circle-stroke-color": "#fff", "circle-stroke-width": 2, "circle-pitch-alignment": "map" } });
    map.on("click", "ai_obs", (e) => {
      const p = e.features[0].properties, pct = JSON.parse(p.pct || "{}");
      const ps = Object.entries(pct).filter(x => x[1] >= 1).map(x => `${en(x[0])} ${x[1]}%`).join(", ");
      new maplibregl.Popup().setLngLat(e.lngLat).setHTML(`<b>${LABEL[p.kind] || p.kind}</b> · ${new Date(p.t * 1000).toLocaleTimeString("en-GB")}` +
        (p.mode ? ` (${en(p.mode)})` : "") + (ps ? `<br>${ps}` : "") + (p.text ? `<br>${p.text}` : "")).addTo(map);
    });
    render();
  }
  (function wait() { if (window.map && window.map.addSource) { try { attach(window.map); return; } catch (e) { /* style pas encore prêt */ } } setTimeout(wait, 150); })();

  const status = (on) => { if (on === online) return; online = on; if (window.MarsRoute) MarsRoute.setAI(on); };
  async function poll() {
    try {
      const r = await fetch(`${AI}/api/observations?after=${after}`, { cache: "no-store" });
      const res = await r.json(); status(true);
      if (!res.ok) return;
      if (res.last < after) { items = []; after = 0; render(); return; }        // serveur redémarré ou liste vidée
      if (res.items.length) {
        for (const o of res.items) { after = Math.max(after, o.id); if (Number.isFinite(o.lon) && Number.isFinite(o.lat)) items.push(o); }
        render();
      }
    } catch { status(false); }
  }
  setInterval(poll, 1500); poll();
  // position de l'astronaute simulée = centre de l'écran
  setInterval(() => { if (!map || online === false) return; const c = map.getCenter();
    fetch(`${AI}/api/astro`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lon: c.lng, lat: c.lat }) }).catch(() => {}); }, 1000);
  window.MarsObs = { get items() { return items; }, AI };
})();
