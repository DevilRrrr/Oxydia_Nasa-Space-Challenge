// ui.js — interface de navigation de Mars Nav, commune aux vues 2D et 3D (style : lib/ui.css).
// Icônes dessinées ici (SVG en ligne) : rien n'est chargé depuis l'extérieur, la carte reste hors ligne.
window.UI = (() => {
  const P = (d, extra = "") => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;
  const ICON = {
    layers: P('<path d="M12 3 3 8l9 5 9-5-9-5Z"/><path d="m3 12.5 9 5 9-5"/><path d="m3 17 9 5 9-5"/>'),
    mountain: P('<path d="m2.5 19 6.5-11 4 6.5 2.5-3.5 6 8Z"/><path d="m7.2 11.2 1.8 1.6 1.7-1.5"/>'),
    globe: P('<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.6 2.7 3.9 5.7 3.9 9s-1.3 6.3-3.9 9c-2.6-2.7-3.9-5.7-3.9-9S9.400 5.700 12 3Z"/>'),
    home: P('<path d="M4 11.200 12 4l8 7.200"/><path d="M6.500 9.800V20h11V9.800"/><path d="M10 20v-5.500h4V20"/>'),
    planet: P('<circle cx="12" cy="12" r="6.500"/><path d="M4.200 15.500c-1.600 1.700-2.300 3-1.800 3.600 1 1.100 6-1.200 11.200-5.100s8.700-8 7.800-9.100c-.5-.6-1.900-.300-3.900.600"/>'),
    pin: P('<path d="M12 21s-6.500-5.600-6.500-10.500a6.500 6.500 0 0 1 13 0C18.500 15.400 12 21 12 21Z"/><circle cx="12" cy="10.500" r="2.300"/>'),
    chevron: P('<path d="m6 9 6 6 6-6"/>', 'class="chev" width="16" height="16"'),
    arrow: P('<path d="M12 4v15"/><path d="m6.500 13.500 5.500 5.500 5.500-5.500"/>', 'id="t_arrow"'),
  };
  const $ = (id) => document.getElementById(id);
  const DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const fmtInt = (v) => Math.round(v).toLocaleString("en-US").replace(/[  ]/g, " ");
  const fmtLL = (ll) => `${Math.abs(ll.lat).toFixed(5)}°${ll.lat >= 0 ? "N" : "S"}  ${Math.abs(ll.lng).toFixed(5)}°${ll.lng >= 0 ? "E" : "W"}`;

  // Icônes : <i data-icon="layers"></i> ; panneaux repliables : data-toggle="#id" (classe « open » ou « closed »)
  function init() {
    document.querySelectorAll("[data-icon]").forEach((e) => { e.outerHTML = ICON[e.dataset.icon] || ""; });
    document.querySelectorAll("[data-toggle]").forEach((b) => b.addEventListener("click", (ev) => {
      const t = document.querySelector(b.dataset.toggle); if (!t) return;
      ev.stopPropagation();
      if (t.id === "sites") t.classList.toggle("closed");
      else { const on = t.classList.toggle("open"); b.classList.toggle("on", on); }
    }));
    // le volet des couches se referme quand on clique ailleurs ou avec Échap
    const lay = $("layers"), bl = $("blayers");
    const close = () => { if (lay && lay.classList.contains("open")) { lay.classList.remove("open"); bl && bl.classList.remove("on"); } };
    document.addEventListener("click", (e) => { if (lay && !lay.contains(e.target)) close(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
    if (window.innerWidth < 900 && $("sites")) $("sites").classList.add("closed");
    // légende des pentes, visible seulement quand la couche l'est
    const sl = $("lrslope"), lg = $("legend");
    if (sl && lg) { const u = () => lg.classList.toggle("on", sl.checked); sl.addEventListener("change", u); u(); }
    // ---- mode cinématique : touche C = plus aucune interface, carte en plein écran ; C ou Échap pour revenir
    const cine = (on) => {
      document.body.classList.toggle("cine", on);
      try { if (on && !document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
            if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {}); } catch {}
      if (window.map && window.map.resize) setTimeout(() => window.map.resize(), 150);
    };
    document.addEventListener("keydown", (e) => {
      if (e.ctrlKey || e.altKey || e.metaKey || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== "checkbox") return;
      const on = document.body.classList.contains("cine");
      if (e.key === "c" || e.key === "C") cine(!on); else if (e.key === "Escape" && on) cine(false);
    });
    document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement) document.body.classList.remove("cine"); });
    // destination choisie : surlignée
    const list = $("sitelist");
    if (list) list.addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return;
      list.querySelectorAll("button.sel").forEach((x) => x.classList.remove("sel")); b.classList.add("sel"); });
  }

  // Tableau de bord : altitude, pente, sens de la descente, source du relief, coordonnées.
  // Lecture sous le curseur ; sans souris (écran tactile) ou curseur immobile : au centre de l'écran (réticule).
  function telemetry(map, RL) {
    const box = $("telemetry"); if (!box || !RL || !window.Relief) { if (box) box.style.display = "none"; return; }
    let seq = 0, lastMouse = -1e9, lastRun = 0, timer = null;
    const cross = $("cross");
    const paint = (a, ll, mode) => {
      box.classList.toggle("nodata", !a);
      $("t_mode").textContent = mode === "curseur" ? "under the cursor" : "at screen center";
      if (cross) cross.classList.toggle("on", mode !== "curseur");
      if (mode !== "curseur" && $("coords")) $("coords").textContent = fmtLL(ll);
      if (!a) { $("t_alt").innerHTML = "—"; $("t_slope").innerHTML = "—"; $("t_dir").style.visibility = "hidden"; $("t_src").textContent = "no terrain data"; return; }
      $("t_alt").innerHTML = `${fmtInt(a.h)}<small>m</small>`;
      const s = a.slope, col = s >= 25 ? "var(--bad)" : s >= 20 ? "var(--high)" : s >= 15 ? "var(--warn)" : "var(--ok)";
      $("t_slope").innerHTML = s < 0.5 ? `0<small>°</small>` : `${s.toFixed(s < 10 ? 1 : 0)}<small>°</small>`;
      $("t_slope").style.color = col;
      $("t_dir").style.visibility = s < 0.5 ? "hidden" : "visible";
      $("t_arrow").style.transform = `rotate(${(a.down + 180 - map.getBearing() + 720) % 360}deg)`;      // la flèche pointe vers le bas de la pente
      $("t_dirtxt").textContent = DIRS[Math.round(a.down / 45) % 8];
      $("gauge").firstElementChild.style.left = `${Math.min(s, 40) / 40 * 100}%`;
      const src = $("t_src"); src.textContent = a.coarse ? "coarse terrain 200 m" : a.label; src.classList.toggle("warn", !!a.coarse);
      $("t_base").textContent = `slope over ${a.base_m < 10 ? a.base_m.toFixed(1) : fmtInt(a.base_m)} m` + (a.coarse ? " · indicative" : "");
    };
    const run = async (ll, mode) => { const my = ++seq; lastRun = performance.now();
      const a = await Relief.altitude(RL, ll.lng, ll.lat); if (my === seq) paint(a, ll, mode); };
    const ask = (ll, mode) => { const wait = 70 - (performance.now() - lastRun);
      clearTimeout(timer); if (wait <= 0) run(ll, mode); else timer = setTimeout(() => run(ll, mode), wait); };
    map.on("mousemove", (e) => { lastMouse = performance.now(); ask(e.lngLat, "curseur"); });
    const centre = () => ask(map.getCenter(), "centre");
    map.on("move", () => { if (performance.now() - lastMouse > 1200) centre(); });
    map.getCanvas().addEventListener("mouseleave", () => { lastMouse = -1e9; centre(); });
    map.on("touchstart", () => { lastMouse = -1e9; });
    map.once("idle", centre);
    credits(map);
  }

  // Échelle en vraies distances martiennes (la carte est K fois trop large)
  function scale(map, K) {
    const txt = $("scaletxt"), bar = $("scalebar"); if (!txt || !bar) return;
    const upd = () => {
      const c = map.getCenter(), mpp = 78271.51696 * Math.cos(c.lat * Math.PI / 180) / 2 ** map.getZoom() / K;
      const target = mpp * 120, p = 10 ** Math.floor(Math.log10(target));
      const nice = [1, 2, 5, 10].map((f) => f * p).filter((v) => v <= target).pop() || p;
      bar.style.width = `${nice / mpp}px`; txt.textContent = nice >= 1000 ? `${nice / 1000} km` : `${nice} m`;
    };
    map.on("move", upd); map.on("load", upd); upd();
  }
  // Crédits repliés derrière le bouton « i » dès le départ (ils s'ouvrent d'un clic)
  function credits(map) {
    const fold = () => { const e = map.getContainer().querySelector(".maplibregl-ctrl-attrib"); if (!e) return;
      e.classList.remove("maplibregl-compact-show"); e.removeAttribute("open"); };
    fold(); map.once("load", fold); setTimeout(fold, 600);
  }
  return { init, telemetry, scale, credits, ICON };
})();
