// route_worker.js — calcul d'itinéraire dans un Web Worker (la carte reste fluide pendant le calcul).
// Messages : {type:"init", base} puis {type:"plan", id, start:[lon,lat], goal:[lon,lat], smax, obstacles:[{lon,lat,r}]}
importScripts("astar_hr.js");
let planner = null, ready = null;

// Décodage d'une tuile Terrain-RGB -> Float32Array(256*256) d'altitudes (m), sans correction de couleur
async function decode(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error("absente");
  const bmp = await createImageBitmap(await r.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  const c = new OffscreenCanvas(256, 256), g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(bmp, 0, 0); bmp.close();
  const d = g.getImageData(0, 0, 256, 256).data, out = new Float32Array(65536);
  for (let i = 0, j = 0; i < 65536; i++, j += 4) out[i] = -10000 + (d[j] * 65536 + d[j + 1] * 256 + d[j + 2]) * 0.1;
  return out;
}

async function init(base) {
  const get = (u) => fetch(base + u).then(r => r.ok ? r.json() : null).catch(() => null);
  const meta = await get("data/relief_meta.json"), avail = new Set(), zones = {};
  if (meta) for (const [id, z] of Object.entries(meta.zones)) {
    const t = await get(`data/relief_tiles/${id}.json`); if (!t) continue;
    for (const k of Object.keys(t.tiles)) avail.add(k);
    zones[id] = { name: z.name, best: z.best };
  }
  planner = new MarsHR.Planner(new MarsHR.TileStore(base, avail, decode), zones);
  return { tiles: avail.size, zones: Object.keys(zones) };
}

onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === "init") { ready = init(m.base); postMessage({ type: "ready", info: await ready }); return; }
    if (m.type === "prefetch") {            // dès le clic de départ : on charge le relief grossier autour (calcul suivant plus rapide)
      await ready; const [lon, lat] = m.ll;
      for (const z of [13, 14]) { const r = 2500 / MarsHR.pixM(lat, z), X = MarsHR.lon2X(lon, z), Y = MarsHR.lat2Y(lat, z);
        await planner.store.fill(z, Math.floor(X - r), Math.floor(Y - r), Math.ceil(2 * r), Math.ceil(2 * r)); }
      return;
    }
    if (m.type === "plan") {
      await ready;
      const res = await planner.plan(m.start, m.goal, { smax: m.smax, profile: m.profile, obstacles: m.obstacles, ...(m.opts || {}) });
      postMessage({ type: "result", id: m.id, res });
    }
  } catch (err) { postMessage({ type: "result", id: m.id, res: { ok: false, error: String(err && err.message || err) } }); }
};
