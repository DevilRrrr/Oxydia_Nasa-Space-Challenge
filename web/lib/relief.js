// relief.js — couches de relief par zone (ombrage, pentes, courbes de niveau) et altitude sous le curseur.
// Données produites par build_relief.sh : data/relief_meta.json, data/relief_tiles/<zone>.json,
// tiles3d/dem (Terrain-RGB absolu), tiles3d/hillshade_<zone>, tiles3d/slope_<zone>, data/contours/<zone>.geojson.
// Fonctionne hors ligne (aucune police ni ressource externe).
window.Relief = (() => {
  const get = (u) => fetch(u, { cache: "no-store" }).then(r => r.ok ? r.json() : null).catch(() => null);

  // Charge le résumé et l'index des tuiles d'altitude détaillées (clé "z/x/y" -> source)
  async function load() {
    const meta = await get("data/relief_meta.json");
    if (!meta || !meta.zones) return null;
    const index = new Map();
    let zmax = meta.global ? meta.global.maxzoom : 0;
    for (const [id, z] of Object.entries(meta.zones)) {
      if (!z.dem) continue;
      const t = await get(`data/relief_tiles/${id}.json`);
      if (!t) continue;
      for (const [k, i] of Object.entries(t.tiles)) index.set(k, { zone: id, label: t.sources[i] });
      zmax = Math.max(zmax, z.dem.maxzoom);
    }
    return { meta, index, zmax, loaded: new Set() };
  }

  // Sources et couches MapLibre ; vis = { hillshade: true, slope: false, contours: false }
  function style(R, vis = {}) {
    const sources = {}, layers = [], groups = { hillshade: [], slope: [], contours: [] };
    const v = (k) => ({ visibility: vis[k] ? "visible" : "none" });
    for (const [id, z] of Object.entries(R.meta.zones)) {
      for (const kind of ["hillshade", "slope"]) {
        const m = z[kind]; if (!m) continue;
        const sid = `${kind}_${id}`;
        sources[sid] = { type: "raster", tileSize: 256, tiles: [`${m.dir}/{z}/{x}/{y}.${m.ext}`],
                         minzoom: m.minzoom, maxzoom: m.maxzoom, bounds: m.bounds };
        layers.push({ id: sid, type: "raster", source: sid, layout: v(kind),
                      paint: { "raster-opacity": kind === "hillshade" ? 1 : 0.9, "raster-fade-duration": 0 } });
        groups[kind].push(sid);
      }
    }
    // courbes au-dessus des rasters
    for (const [id, z] of Object.entries(R.meta.zones)) {
      if (!z.contours) continue;
      const sid = `cont_${id}`;
      sources[sid] = { type: "geojson", data: { type: "FeatureCollection", features: [] } };
      const line = (major) => ({
        id: `${sid}_${major ? "maj" : "min"}`, type: "line", source: sid, minzoom: major ? 9 : 12,
        filter: ["==", ["get", "major"], major ? 1 : 0],
        layout: { ...v("contours"), "line-join": "round" },
        paint: { "line-color": major ? "#ffd28a" : "#f3e6c8", "line-opacity": major ? 0.9 : 0.55,
                 "line-width": major ? ["interpolate", ["linear"], ["zoom"], 9, 0.8, 16, 2.4]
                                     : ["interpolate", ["linear"], ["zoom"], 12, 0.3, 16, 1] } });
      layers.push(line(false), line(true));
      groups.contours.push(`${sid}_min`, `${sid}_maj`);
    }
    R.groups = groups;
    return { sources, layers };
  }

  // Affiche / masque un groupe ; les courbes ne sont téléchargées qu'à la première activation
  function show(map, R, kind, on) {
    if (!R || !R.groups) return;
    if (kind === "contours" && on) {
      for (const [id, z] of Object.entries(R.meta.zones)) {
        if (z.contours && !R.loaded.has(id) && map.getSource(`cont_${id}`)) {
          map.getSource(`cont_${id}`).setData(z.contours.file); R.loaded.add(id);
        }
      }
    }
    for (const lid of R.groups[kind]) if (map.getLayer(lid)) map.setLayoutProperty(lid, "visibility", on ? "visible" : "none");
  }

  // ---- Altitude sous le curseur : décodage du pixel de la tuile Terrain-RGB la plus fine
  const cache = new Map();
  function tileData(z, x, y) {
    const key = `${z}/${x}/${y}`;
    if (cache.has(key)) return cache.get(key);
    const p = new Promise((ok) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement("canvas"); c.width = c.height = 256;
        const g = c.getContext("2d", { willReadFrequently: true });
        g.drawImage(img, 0, 0); ok(g.getImageData(0, 0, 256, 256).data);
      };
      img.onerror = () => ok(null);
      img.src = `tiles3d/dem/${key}.png`;
    });
    cache.set(key, p);
    if (cache.size > 96) cache.delete(cache.keys().next().value);
    return p;
  }
  const EN = (s) => String(s).replace("relief grossier", "coarse terrain");     // libellés des données, affichés en anglais
  async function altitude(R, lng, lat) {
    if (!R || lat > 85.05 || lat < -85.05) return null;
    const gz = R.meta.global ? R.meta.global.maxzoom : 0;
    for (let z = R.zmax; z >= 0; z--) {
      const n = 2 ** z, r = lat * Math.PI / 180;
      const fx = (lng + 180) / 360 * n, fy = (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n;
      const x = Math.floor(fx), y = Math.floor(fy), info = R.index.get(`${z}/${x}/${y}`);
      if (!info && z > gz) continue;                        // pas de tuile détaillée à ce zoom
      const d = await tileData(z, x, y); if (!d) continue;
      const row = Math.min(255, Math.floor((fy - y) * 256)), col = Math.min(255, Math.floor((fx - x) * 256));
      const H = (rr, cc) => { const k = (Math.max(0, Math.min(255, rr)) * 256 + Math.max(0, Math.min(255, cc))) * 4;
                              return -10000 + (d[k] * 65536 + d[k + 1] * 256 + d[k + 2]) * 0.1; };
      const h = H(row, col);
      // Pente (méthode de Horn, voisinage 3x3 de la même tuile) ; taille du pixel en mètres martiens
      const px = 2 * Math.PI * 3396190 * Math.cos(r) / n / 256;
      const sx = (cc) => Math.max(0, Math.min(255, cc)), spanX = (sx(col + 1) - sx(col - 1)) || 1, spanY = (sx(row + 1) - sx(row - 1)) || 1;
      const dzdx = ((H(row - 1, col + 1) + 2 * H(row, col + 1) + H(row + 1, col + 1)) - (H(row - 1, col - 1) + 2 * H(row, col - 1) + H(row + 1, col - 1))) / (4 * spanX * px);
      const dzdy = ((H(row - 1, col - 1) + 2 * H(row - 1, col) + H(row - 1, col + 1)) - (H(row + 1, col - 1) + 2 * H(row + 1, col) + H(row + 1, col + 1))) / (4 * spanY * px);
      const slope = Math.atan(Math.hypot(dzdx, dzdy)) * 180 / Math.PI;          // degrés
      const down = (Math.atan2(-dzdx, -dzdy) * 180 / Math.PI + 360) % 360;      // cap de la descente (0 = nord, 90 = est)
      const zone = info ? R.meta.zones[info.zone] : null;
      const coarse = !info || (zone && zone.grossier);
      const label = info ? (zone && zone.grossier ? `coarse terrain, ${EN(info.label)}` : EN(info.label))
                         : `coarse terrain HRSC/MOLA ${R.meta.global ? R.meta.global.res_m : 200} m`;
      return { h, label, coarse, zone: info ? zone.name : null, slope, down, base_m: 2 * px };
    }
    return null;
  }
  const fmt = (h) => `${Math.round(h).toLocaleString("en-US")} m`;

  // Affichage throttlé dans un élément : « Altitude : -2 543 m (HiRISE 1 m) »
  function cursor(map, R, el) {
    if (!R || !el) return;
    let last = 0, pending = null, seq = 0;
    const run = async (ll) => {
      const my = ++seq, a = await altitude(R, ll.lng, ll.lat);
      if (my !== seq) return;
      el.style.display = a ? "block" : "none";
      if (a) {
        // mêmes seuils que la couche « Pentes » : jaune 15°, orange 20°, rouge 25°
        const col = a.slope >= 25 ? "#ff4d3d" : a.slope >= 20 ? "#ff9d2e" : a.slope >= 15 ? "#ffe04a" : "#8fd18f";
        const dir = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(a.down / 45) % 8];
        const pente = a.slope < 0.5 ? "flat" : `${a.slope.toFixed(a.slope < 10 ? 1 : 0)}° <span class="tag">downhill toward ${dir}</span>`;
        el.innerHTML = `Altitude: <b>${fmt(a.h)}</b> · Slope: <b style="color:${col}">${pente}</b> ` +
          `<span class="tag">(${a.label}, slope measured over ${a.base_m < 10 ? a.base_m.toFixed(1) : Math.round(a.base_m)} m)</span>`;
      }
    };
    map.on("mousemove", (e) => {
      pending = e.lngLat;
      const now = performance.now();
      if (now - last > 60) { last = now; run(pending); }
      else setTimeout(() => { if (pending === e.lngLat) { last = performance.now(); run(pending); } }, 70);
    });
  }

  const credits = (R) => R ? [...new Set(Object.values(R.meta.zones).flatMap(z => z.sources.map(s => s.credit)).filter(Boolean))].join(" · ") : "";
  return { load, style, show, altitude, cursor, credits, fmt };
})();
