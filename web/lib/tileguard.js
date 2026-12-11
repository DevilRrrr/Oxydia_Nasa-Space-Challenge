// tileguard.js — ne demande au serveur que les tuiles d'images qui existent (data/tile_index.json,
// écrit par build_tile_index.py). Une tuile absente est refusée tout de suite, sans aller-retour réseau :
// MapLibre affiche alors la tuile parente, comme pour un 404, mais sans attendre.
window.TileGuard = (() => {
  const ABSENT = "tuile absente";
  async function load() {
    const j = await fetch("data/tile_index.json", { cache: "no-store" }).then(r => r.ok ? r.json() : null).catch(() => null);
    if (!j) return null;
    const idx = {};
    for (const [dir, v] of Object.entries(j)) idx[dir] = { mode: v.mode, z: v.z, keys: new Set(v.keys) };
    return idx;
  }
  function exists(e, z, x, y) {
    if (e.mode === "anc" && z > e.z) { const s = z - e.z; return e.keys.has(`${e.z}/${x >> s}/${y >> s}`); }
    return e.keys.has(`${z}/${x}/${y}`);
  }
  // Préfixe les sources raster connues de l'index avec le protocole filtrant
  function apply(idx, sources) {
    if (!idx || !window.maplibregl) return;
    maplibregl.addProtocol("marstile", async (params, ac) => {
      const url = params.url.replace("marstile://", "");
      const m = url.match(/^(.*)\/(\d+)\/(\d+)\/(\d+)\.\w+$/);
      const e = m && idx[m[1]];
      if (e && !exists(e, +m[2], +m[3], +m[4])) throw new Error(ABSENT);
      const r = await fetch(url, { signal: ac.signal });
      if (!r.ok) throw new Error(ABSENT);
      return { data: await r.arrayBuffer() };
    });
    for (const s of Object.values(sources)) {
      if (s.type !== "raster" || !s.tiles) continue;
      const dir = s.tiles[0].split("/{z}")[0];
      if (idx[dir]) s.tiles = s.tiles.map(u => "marstile://" + u);
    }
  }
  const quiet = (map) => map.on("error", (e) => { if (!(e && e.error && e.error.message === ABSENT)) console.error(e && e.error || e); });
  return { load, apply, quiet, ABSENT };
})();
