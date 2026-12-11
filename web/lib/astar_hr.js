// astar_hr.js — itinéraire A* haute résolution sur le relief réel de Mars Nav (hors ligne, sans serveur).
// Données : tuiles d'altitude Terrain-RGB tiles3d/dem/{z}/{x}/{y}.png (altitude = -10000 + (R*65536+G*256+B)*0.1 m),
// globales jusqu'au zoom 7, puis détaillées par zone (liste : data/relief_tiles/<zone>.json).
// Échelle : la carte place les lon/lat martiennes en Web Mercator « terrestre ». Ici TOUTES les distances sont
// calculées avec le rayon de Mars (3 396 190 m) : 1 pixel au zoom z = 2*pi*R_mars*cos(lat) / (256 * 2^z) mètres.
// (MapLibre, lui, compte en mètres terrestres : distance carte / K = distance martienne, K = 6378137/3396190 = 1,878.)
//
// Méthode multi-résolution (v2, « raisonne large ») :
//   1. A* grossier sur un grand rectangle autour du départ et de l'arrivée (marge = max(50 % de la distance, 1 km)) ;
//      la pente de chaque case grossière est la pente MAX des 4 sous-cases du zoom au-dessus (une falaise étroite
//      n'est pas lissée) et la pénalité de pente y est plus forte : la passe grossière choisit la bonne vallée ;
//   2. un seul A* fin (1,2 à 5 m) dans un couloir LARGE (300 à 500 m de part et d'autre du chemin grossier) ;
//   3. lissage « ficelle » puis mesures sur le relief fin ; mesure du chemin direct (ligne droite) pour comparaison.
// Coût d'un pas = distance 3D * (1 + (pente / pente_ref)^p), selon le profil (Direct / Équilibré / Prudent).
// Case interdite : pente > plafond (25° piéton, 15° rover), sans donnée, ou à moins de (rayon + marge) d'un obstacle.
// Aucun chemin sous le plafond -> « Aucun chemin sûr » (on ne force jamais une pente).
(function (root) {
  "use strict";
  const RM = 3396190, K = 6378137 / RM, D2R = Math.PI / 180, GMAX = 7;
  const W2 = (z) => 256 * 2 ** z;
  const lon2X = (lon, z) => (lon + 180) / 360 * W2(z);
  const lat2Y = (lat, z) => { const r = lat * D2R; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * W2(z); };
  const X2lon = (X, z) => X / W2(z) * 360 - 180;
  const Y2lat = (Y, z) => Math.atan(Math.sinh(Math.PI * (1 - 2 * Y / W2(z)))) / D2R;
  const pixM = (lat, z) => 2 * Math.PI * RM * Math.cos(lat * D2R) / W2(z);          // mètres martiens par pixel
  // distance martienne (grand cercle, rayon de Mars) entre deux [lon, lat]
  function marsDist(a, b) {
    const p1 = a[1] * D2R, p2 = b[1] * D2R, dp = p2 - p1, dl = (b[0] - a[0]) * D2R;
    const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return 2 * RM * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  // ---------------------------------------------------------------- tuiles d'altitude
  class TileStore {
    constructor(base, avail, decode, max = 400) { this.base = base; this.avail = avail; this.decode = decode; this.max = max; this.cache = new Map(); }
    has(z, x, y) { return z <= GMAX ? (x >= 0 && y >= 0 && x < 2 ** z && y < 2 ** z) : this.avail.has(`${z}/${x}/${y}`); }
    best(z, x, y) { for (let k = z; k >= 0; k--) { const s = z - k; if (this.has(k, x >> s, y >> s)) return k; } return -1; }
    async get(z, x, y) {
      const key = `${z}/${x}/${y}`;
      if (this.cache.has(key)) { const v = this.cache.get(key); this.cache.delete(key); this.cache.set(key, v); return v; }
      const p = this.decode(`${this.base}tiles3d/dem/${key}.png`).catch(() => null);
      this.cache.set(key, p);
      if (this.cache.size > this.max) this.cache.delete(this.cache.keys().next().value);
      return p;
    }
    peek(z, x, y) { return this.cache.get(`${z}/${x}/${y}`); }
    // Remplit une grille (zoom z, pixels globaux [X0, X0+W) x [Y0, Y0+H)) ; tuile absente -> tuile parente interpolée
    async fill(z, X0, Y0, W, H) {
      const elev = new Float32Array(W * H), jobs = [];
      const tx0 = Math.floor(X0 / 256), tx1 = Math.floor((X0 + W - 1) / 256), ty0 = Math.floor(Y0 / 256), ty1 = Math.floor((Y0 + H - 1) / 256);
      for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
        const zb = this.best(z, tx, ty), s = z - zb;
        jobs.push({ tx, ty, zb, s, data: zb < 0 ? null : this.get(zb, tx >> s, ty >> s) });
      }
      const res = await Promise.all(jobs.map(j => j.data));
      let coarseCells = 0;
      jobs.forEach((j, n) => {
        const d = res[n];
        const xa = Math.max(X0, j.tx * 256), xb = Math.min(X0 + W, j.tx * 256 + 256);
        const ya = Math.max(Y0, j.ty * 256), yb = Math.min(Y0 + H, j.ty * 256 + 256);
        if (!d) { for (let Y = ya; Y < yb; Y++) for (let X = xa; X < xb; X++) elev[(Y - Y0) * W + X - X0] = NaN; return; }
        if (j.s === 0) {
          for (let Y = ya; Y < yb; Y++) { const row = (Y - j.ty * 256) * 256 - j.tx * 256, o = (Y - Y0) * W - X0;
            for (let X = xa; X < xb; X++) elev[o + X] = d[row + X]; }
          return;
        }
        coarseCells += (xb - xa) * (yb - ya);
        const f = 2 ** j.s, ox = (j.tx >> j.s) * 256, oy = (j.ty >> j.s) * 256;      // origine de la tuile parente
        for (let Y = ya; Y < yb; Y++) {
          const v = Math.min(255, Math.max(0, (Y + 0.5) / f - 0.5 - oy)), v0 = Math.min(254, Math.floor(v)), fv = v - v0;
          for (let X = xa; X < xb; X++) {
            const u = Math.min(255, Math.max(0, (X + 0.5) / f - 0.5 - ox)), u0 = Math.min(254, Math.floor(u)), fu = u - u0, i = v0 * 256 + u0;
            elev[(Y - Y0) * W + X - X0] = (d[i] * (1 - fu) + d[i + 1] * fu) * (1 - fv) + (d[i + 256] * (1 - fu) + d[i + 257] * fu) * fv;
          }
        }
      });
      return { elev, coarseFrac: coarseCells / (W * H) };
    }
  }

  // ---------------------------------------------------------------- grille + A*
  // g = { W, H, cs (m), elev, slope, pen (multiplicateur de pente), block (1 = interdit) }
  const PROFILES = {                       // multiplicateur = 1 + (pente / ref)^p
    direct:    { label: "Direct",    ref: 25, p: 2 },
    equilibre: { label: "Équilibré", ref: 15, p: 2 },
    prudent:   { label: "Prudent",   ref: 10, p: 3 },
  };
  const mult = (s, P) => 1 + Math.pow(s / P.ref, P.p);
  function slopeOf(elev, W, H, cs) {
    const s = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      const ya = y > 0 ? y - 1 : y, yb = y < H - 1 ? y + 1 : y;
      for (let x = 0; x < W; x++) {
        const xa = x > 0 ? x - 1 : x, xb = x < W - 1 ? x + 1 : x;
        const gx = (elev[y * W + xb] - elev[y * W + xa]) / ((xb - xa) * cs), gy = (elev[yb * W + x] - elev[ya * W + x]) / ((yb - ya) * cs);
        s[y * W + x] = Math.atan(Math.sqrt(gx * gx + gy * gy)) / D2R;            // NaN si pas de donnée
      }
    }
    return s;
  }
  function penalty(slope, P) { const p = new Float32Array(slope.length); for (let i = 0; i < p.length; i++) p[i] = mult(slope[i], P); return p; }
  const NB = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  function astar(g, s, t) {
    const { W, H, cs, elev, pen, block } = g, N = W * H;
    const G = new Float64Array(N).fill(Infinity), from = new Int32Array(N).fill(-1), closed = new Uint8Array(N);
    let hi = new Int32Array(4096), hf = new Float64Array(4096), n = 0;
    const push = (i, f) => {
      if (n === hi.length) { const a = new Int32Array(n * 2); a.set(hi); hi = a; const b = new Float64Array(n * 2); b.set(hf); hf = b; }
      let k = n++; while (k > 0) { const p = (k - 1) >> 1; if (hf[p] <= f) break; hi[k] = hi[p]; hf[k] = hf[p]; k = p; } hi[k] = i; hf[k] = f; };
    const pop = () => { const top = hi[0], li = hi[--n], lf = hf[n]; let k = 0;
      for (;;) { let c = 2 * k + 1; if (c >= n) break; if (c + 1 < n && hf[c + 1] < hf[c]) c++; if (hf[c] >= lf) break; hi[k] = hi[c]; hf[k] = hf[c]; k = c; }
      hi[k] = li; hf[k] = lf; return top; };
    const tx = t % W, ty = (t / W) | 0;
    const h = (x, y) => { const dx = Math.abs(x - tx), dy = Math.abs(y - ty); return cs * (Math.max(dx, dy) + 0.41421356 * Math.min(dx, dy)); };
    const ok = (i) => !block[i] || i === s || i === t;
    G[s] = 0; push(s, h(s % W, (s / W) | 0)); let expanded = 0;
    while (n) {
      const i = pop(); if (closed[i]) continue; closed[i] = 1; expanded++;
      if (i === t) break;
      const x = i % W, y = (i / W) | 0, gi = G[i], ei = elev[i];
      for (let k = 0; k < 8; k++) {
        const nx = x + NB[k][0], ny = y + NB[k][1]; if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const j = ny * W + nx; if (closed[j] || !ok(j)) continue;
        const diag = k >= 4;
        if (diag && (!ok(y * W + nx) || !ok(ny * W + x))) continue;              // pas de coupe entre deux cases interdites
        const d = cs * (diag ? 1.41421356 : 1), dz = elev[j] - ei;
        const c = Math.sqrt(d * d + dz * dz) * (pen[j] || 1e9);
        if (gi + c < G[j]) { G[j] = gi + c; from[j] = i; push(j, gi + c + h(nx, ny)); }
      }
    }
    if (!closed[t]) return { ok: false, expanded };
    const path = []; for (let i = t; i !== -1; i = from[i]) path.push(i); path.reverse();
    return { ok: true, path, cost: G[t], expanded };
  }

  // Ligne de vue : toutes les cases traversées autorisées, pas plus raides que la limite donnée
  function los(g, a, b, lim) {
    const { W, block, slope } = g, ax = a % W, ay = (a / W) | 0, bx = b % W, by = (b / W) | 0;
    const n = Math.max(Math.abs(bx - ax), Math.abs(by - ay)) * 2;
    for (let k = 1; k < n; k++) {
      const i = Math.round(ay + (by - ay) * k / n) * W + Math.round(ax + (bx - ax) * k / n);
      if (block[i] || !(slope[i] <= lim)) return false;
    }
    return true;
  }
  // Lissage « ficelle » : supprime l'escalier de l'A* sans traverser de terrain plus raide que celui contourné
  function smooth(g, path) {
    if (path.length < 3) return path.slice();
    const out = [path[0]]; let i = 0;
    while (i < path.length - 1) {
      const lo = i + 1, hi = Math.min(path.length - 1, i + 400), pm = new Float32Array(hi - i + 1);
      for (let k = i, m = 0; k <= hi; k++) { m = Math.max(m, g.slope[path[k]] || 0); pm[k - i] = m; }
      const ok = (j) => los(g, path[i], path[j], pm[j - i] + 1);
      let best = lo, step = 1;
      while (lo + step <= hi && ok(lo + step)) { best = lo + step; step *= 2; }
      let a = best, b = Math.min(hi + 1, lo + step);
      while (b - a > 1) { const m = (a + b) >> 1; if (ok(m)) a = m; else b = m; }
      best = Math.max(best, a);
      out.push(path[best]); i = best;
    }
    return out;
  }

  // Bilan d'un profil échantillonné [{d (m, pas 2D), e (altitude), s (pente du terrain)}]
  function summarize(samples) {
    let l2 = 0, l3 = 0, smax = 0, up = 0, down = 0, tsec = 0, cL = 0, cDz = 0;
    const flush = () => { if (cL <= 0) return; const tan = cDz / cL;
      const v = Math.exp(-3.5 * Math.abs(tan + 0.05)) / Math.exp(-3.5 * 0.05);   // Tobler normalisé : plat = 1 m/s (3,6 km/h)
      tsec += cL / v; if (cDz > 0) up += cDz; else down -= cDz; cL = 0; cDz = 0; };
    for (let k = 0; k < samples.length; k++) {
      const p = samples[k]; if (p.s > smax) smax = p.s;
      if (k) { const dz = p.e - samples[k - 1].e; l2 += p.d; l3 += Math.sqrt(p.d * p.d + dz * dz); cL += p.d; cDz += dz; if (cL >= 10) flush(); }
    }
    flush();
    return { l2, l3, smax, up, down, tsec };
  }
  // Échantillonne une polyligne d'indices de grille (pas d'une demi-case)
  function measure(g, pts) {
    const { W, cs, elev, slope } = g, out = [];
    const E = (x, y) => { const x0 = Math.max(0, Math.min(g.W - 2, Math.floor(x))), y0 = Math.max(0, Math.min(g.H - 2, Math.floor(y))), fx = x - x0, fy = y - y0, i = y0 * W + x0;
      return (elev[i] * (1 - fx) + elev[i + 1] * fx) * (1 - fy) + (elev[i + W] * (1 - fx) + elev[i + W + 1] * fx) * fy; };
    for (let k = 1; k < pts.length; k++) {
      const ax = pts[k - 1] % W + 0.5, ay = ((pts[k - 1] / W) | 0) + 0.5, bx = pts[k] % W + 0.5, by = ((pts[k] / W) | 0) + 0.5;
      const L = Math.hypot(bx - ax, by - ay), n = Math.max(1, Math.ceil(L * 2));
      for (let j = (k > 1 ? 1 : 0); j <= n; j++) {
        const x = ax + (bx - ax) * j / n, y = ay + (by - ay) * j / n;
        out.push({ d: j ? L / n * cs : 0, e: E(x - 0.5, y - 0.5), s: slope[Math.min(g.H - 1, Math.floor(y)) * W + Math.min(W - 1, Math.floor(x))] });
      }
    }
    return summarize(out);
  }

  // ---------------------------------------------------------------- planificateur
  function makeGrid(z, X0, Y0, W, H, elev, slope, cs) { return { z, X0, Y0, W, H, cs, elev, slope, block: new Uint8Array(W * H) }; }
  // interdit : pente (slopeCap si fourni) > plafond, sans donnée, ou dans un obstacle (rayon effectif o.R, + demi-case)
  function applyBlocks(g, cap, obstacles) {
    const { W, H, cs, block, z, X0, Y0 } = g, sc = g.slopeCap || g.slope;
    for (let i = 0; i < W * H; i++) if (!(sc[i] <= cap)) block[i] = 1;
    for (const o of obstacles) {
      const cx = lon2X(o.lon, z) - X0 - 0.5, cy = lat2Y(o.lat, z) - Y0 - 0.5, rp = o.R / cs + 0.5;
      for (let y = Math.max(0, Math.floor(cy - rp)); y <= Math.min(H - 1, Math.ceil(cy + rp)); y++)
        for (let x = Math.max(0, Math.floor(cx - rp)); x <= Math.min(W - 1, Math.ceil(cx + rp)); x++)
          if ((x - cx) ** 2 + (y - cy) ** 2 <= rp * rp) block[y * W + x] = 1;
    }
  }

  class Planner {
    constructor(store, zones) { this.store = store; this.zones = zones; }
    finest(lon, lat) { for (let z = 16; z > GMAX; z--) if (this.store.has(z, Math.floor(lon2X(lon, z) / 256), Math.floor(lat2Y(lat, z) / 256))) return z; return GMAX; }

    // Ligne droite départ -> arrivée mesurée sur le relief fin (pour comparer avec le chemin choisi)
    async direct(start, goal, z, lat, obstacles) {
      const ax = lon2X(start[0], z), ay = lat2Y(start[1], z), bx = lon2X(goal[0], z), by = lat2Y(goal[1], z);
      const L = Math.hypot(bx - ax, by - ay), n = Math.max(2, Math.ceil(L)), cs = pixM(lat, z);
      // bandes de 5 px le long de la ligne, par morceaux de 200 px (évite une boîte immense en diagonale)
      const samples = [];
      for (let k0 = 0; k0 < n; k0 += 200) {
        const k1 = Math.min(n, k0 + 200), xs = [ax + (bx - ax) * k0 / n, ax + (bx - ax) * k1 / n], ys = [ay + (by - ay) * k0 / n, ay + (by - ay) * k1 / n];
        const X0 = Math.floor(Math.min(...xs)) - 3, Y0 = Math.floor(Math.min(...ys)) - 3, W = Math.ceil(Math.max(...xs)) + 3 - X0, H = Math.ceil(Math.max(...ys)) + 3 - Y0;
        const { elev } = await this.store.fill(z, X0, Y0, W, H), slope = slopeOf(elev, W, H, cs);
        for (let k = (k0 ? k0 + 1 : 0); k <= k1; k++) {
          const x = ax + (bx - ax) * k / n - X0, y = ay + (by - ay) * k / n - Y0, x0 = Math.min(W - 2, Math.floor(x - 0.5)), y0 = Math.min(H - 2, Math.floor(y - 0.5)), fx = x - 0.5 - x0, fy = y - 0.5 - y0, i = y0 * W + x0;
          samples.push({ d: k ? L / n * cs : 0, e: (elev[i] * (1 - fx) + elev[i + 1] * fx) * (1 - fy) + (elev[i + W] * (1 - fx) + elev[i + W + 1] * fx) * fy,
                         s: slope[Math.floor(y) * W + Math.floor(x)] });
        }
      }
      const m = summarize(samples);
      // obstacles traversés par la ligne droite
      let hits = 0;
      for (const o of obstacles) { let dmin = Infinity;
        for (let k = 0; k <= 100; k++) dmin = Math.min(dmin, marsDist([start[0] + (goal[0] - start[0]) * k / 100, start[1] + (goal[1] - start[1]) * k / 100], [o.lon, o.lat]));
        if (dmin <= o.R) hits++; }
      return { length_m: m.l3, length2d_m: m.l2, max_slope_deg: m.smax, up_m: m.up, down_m: m.down, duration_s: m.tsec, obstacles_hit: hits };
    }

    async plan(start, goal, o = {}) {
      const T0 = performance.now(), cap = o.smax ?? 25, P = PROFILES[o.profile] || PROFILES.equilibre;
      const Pc = { ref: P.ref * (o.coarseRefFactor ?? 0.75), p: P.p };            // pénalité plus forte au grossier
      const margin_m = o.margin ?? 20;
      const all = (o.obstacles || []).map(ob => ({ ...ob, R: ob.r + margin_m }));
      const obstacles = all.filter(ob => marsDist([ob.lon, ob.lat], start) > ob.R && marsDist([ob.lon, ob.lat], goal) > ob.R);
      const ignored = all.length - obstacles.length;
      const dist = marsDist(start, goal), lat = (start[1] + goal[1]) / 2;
      const zf0 = Math.min(o.maxZoom ?? 16, Math.min(this.finest(...start), this.finest(...goal)));
      const t = { };
      // ---- 1. grossier : grand rectangle, pente = max des 4 sous-cases du zoom au-dessus
      const margin = Math.max((o.boxFactor ?? 0.5) * dist, o.boxMin ?? 1000);
      const box = (z) => { const m = margin / pixM(lat, z);
        const xs = [lon2X(start[0], z), lon2X(goal[0], z)], ys = [lat2Y(start[1], z), lat2Y(goal[1], z)];
        const X0 = Math.floor(Math.min(...xs) - m), Y0 = Math.floor(Math.min(...ys) - m);
        return [X0, Y0, Math.ceil(Math.max(...xs) + m) - X0, Math.ceil(Math.max(...ys) + m) - Y0]; };
      const cmax = o.coarseMax ?? 400;
      let zc = Math.min(13, zf0 - 1);
      while (zc > 3) { const b = box(zc); if (b[2] <= cmax && b[3] <= cmax) break; zc--; }
      const [cX0, cY0, cW, cH] = box(zc);
      const sub = await this.store.fill(zc + 1, 2 * cX0, 2 * cY0, 2 * cW, 2 * cH);
      const sS = slopeOf(sub.elev, 2 * cW, 2 * cH, pixM(lat, zc + 1));
      const cE = new Float32Array(cW * cH), cS = new Float32Array(cW * cH), cM = new Float32Array(cW * cH);
      for (let y = 0; y < cH; y++) for (let x = 0; x < cW; x++) {
        const i = 2 * y * 2 * cW + 2 * x, a = [i, i + 1, i + 2 * cW, i + 2 * cW + 1];
        let e = 0, mx = 0, mean = 0; for (const k of a) { e += sub.elev[k]; mean += sS[k]; mx = Math.max(mx, sS[k]); if (sS[k] !== sS[k]) mx = NaN; }
        cE[y * cW + x] = e / 4; cS[y * cW + x] = mx; cM[y * cW + x] = mean / 4;
      }
      const C = makeGrid(zc, cX0, cY0, cW, cH, cE, cS, pixM(lat, zc));
      C.slopeCap = cM;                                  // plafond sur la pente moyenne (pas de faux blocage d'un passage étroit)
      C.pen = penalty(cS, Pc);                          // pénalité sur la pente max (une falaise ne se lisse pas)
      applyBlocks(C, cap, obstacles);
      const cell = (g, ll) => Math.floor(lat2Y(ll[1], g.z) - g.Y0) * g.W + Math.floor(lon2X(ll[0], g.z) - g.X0);
      t.tiles_coarse = performance.now() - T0;
      const rc = astar(C, cell(C, start), cell(C, goal));
      t.astar_coarse = performance.now() - T0 - t.tiles_coarse;
      const zfD = Math.min(zf0, 15);
      const fail = async (why) => ({ ok: false, safe: false, error: `Aucun chemin sûr sous ${cap}°${obstacles.length ? " en évitant les obstacles" : ""}.`, why,
        direct: await this.direct(start, goal, zfD, lat, obstacles), smax: cap, profile: P.label, ms: Math.round(performance.now() - T0) });
      if (!rc.ok) return fail("grossier");
      // ---- 2. fin : un seul A* dans un couloir large autour du chemin grossier
      const hw_m = o.corridor_m ?? Math.min(500, Math.max(300, 0.25 * dist));
      let zf = zf0, F = null, rf = null, pts, grid;
      const cpAt = (z) => { const f = 2 ** (z - zc), cp = rc.path.map(i => [(C.X0 + i % C.W + 0.5) * f, (C.Y0 + ((i / C.W) | 0) + 0.5) * f]);
        cp[0] = [lon2X(start[0], z), lat2Y(start[1], z)]; cp[cp.length - 1] = [lon2X(goal[0], z), lat2Y(goal[1], z)]; return cp; };
      const fbox = (z) => { const cp = cpAt(z), hw = hw_m / pixM(lat, z), xs = cp.map(p => p[0]), ys = cp.map(p => p[1]);
        const X0 = Math.floor(Math.min(...xs) - hw - 2), Y0 = Math.floor(Math.min(...ys) - hw - 2);
        return { cp, hw, X0, Y0, W: Math.ceil(Math.max(...xs) + hw + 2) - X0, H: Math.ceil(Math.max(...ys) + hw + 2) - Y0 }; };
      while (zf > zc) { const b = fbox(zf); if (b.W * b.H <= (o.fineBudget ?? 2.2e6)) break; zf--; }
      if (zf > zc) {
        const b = fbox(zf), cs = pixM(lat, zf);
        const ff = await this.store.fill(zf, b.X0, b.Y0, b.W, b.H);
        F = makeGrid(zf, b.X0, b.Y0, b.W, b.H, ff.elev, slopeOf(ff.elev, b.W, b.H, cs), cs);
        F.pen = penalty(F.slope, P);
        applyBlocks(F, cap, obstacles);
        const inC = new Uint8Array(b.W * b.H), stepP = Math.max(1, b.hw / 4), hw = b.hw;
        for (let k = 1; k < b.cp.length; k++) {
          const [ax, ay] = b.cp[k - 1], [bx, by] = b.cp[k], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / stepP));
          for (let j = (k > 1 ? 1 : 0); j <= n; j++) { const cx = ax + (bx - ax) * j / n - b.X0, cy = ay + (by - ay) * j / n - b.Y0;
            for (let y = Math.max(0, Math.floor(cy - hw)); y <= Math.min(b.H - 1, Math.ceil(cy + hw)); y++) {
              const dy = y + 0.5 - cy, dx = Math.sqrt(Math.max(0, hw * hw - dy * dy)), row = y * b.W;
              inC.fill(1, row + Math.max(0, Math.floor(cx - dx)), row + Math.min(b.W - 1, Math.ceil(cx + dx)) + 1); } }
        }
        for (let i = 0; i < inC.length; i++) if (!inC[i]) F.block[i] = 1;
        t.tiles_fine = performance.now() - T0 - t.tiles_coarse - t.astar_coarse;
        rf = astar(F, cell(F, start), cell(F, goal));
        t.astar_fine = performance.now() - T0 - t.tiles_coarse - t.astar_coarse - t.tiles_fine;
        if (!rf.ok) return fail("fin");
        grid = F; pts = smooth(F, rf.path); F.fallbackPct = Math.round(ff.coarseFrac * 100);
      } else { grid = C; pts = smooth(C, rc.path); zf = zc; }
      // ---- 3. mesures
      const m = measure(grid, pts);
      const coords = pts.map(i => [X2lon(grid.X0 + i % grid.W + 0.5, grid.z), Y2lat(grid.Y0 + ((i / grid.W) | 0) + 0.5, grid.z)]);
      coords[0] = start.slice(); coords[coords.length - 1] = goal.slice();
      const T3 = performance.now();
      const direct = await this.direct(start, goal, zfD, lat, obstacles);
      t.direct = performance.now() - T3;
      return {
        ok: true, safe: true, coords, length_m: m.l3, length2d_m: m.l2, direct_m: dist, max_slope_deg: m.smax,
        up_m: m.up, down_m: m.down, duration_s: m.tsec, smax: cap, profile: P.label, obstacles: obstacles.length, ignored, margin_m,
        direct, corridor_m: hw_m, box_m: margin,
        zoom_coarse: zc, zoom_fine: zf, cell_coarse_m: C.cs, cell_fine_m: pixM(lat, zf), coarse_cells: C.W * C.H, fine_cells: F ? F.W * F.H : 0,
        coarse_expanded: rc.expanded, fine_expanded: rf ? rf.expanded : 0, fine_fallback_pct: F ? F.fallbackPct : 0,
        ms: Math.round(performance.now() - T0), ms_route: Math.round(T3 - T0), ms_detail: Object.fromEntries(Object.entries(t).map(([k, v]) => [k, Math.round(v)])),
      };
    }
  }

  const api = { RM, K, PROFILES, lon2X, lat2Y, X2lon, Y2lat, pixM, marsDist, TileStore, Planner, astar, slopeOf, penalty, smooth, measure, summarize, applyBlocks };
  if (typeof module !== "undefined") module.exports = api; else root.MarsHR = api;
})(typeof self !== "undefined" ? self : globalThis);
