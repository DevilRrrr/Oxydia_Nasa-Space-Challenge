// Mars Nav — application de bureau (Electron) : la carte de navigation martienne dans sa propre fenêtre,
// hors ligne, sans navigateur ni serveur à lancer.
//
// Les données (dossier « web » : tuiles, reliefs, pages) ne sont PAS dans l'application (30 Go) :
// elle les cherche, dans l'ordre : --data=<dossier>, variable MARS_DATA, dossier « web » à côté de
// l'exécutable, dossier « web » du répertoire courant, puis ../web (lancement depuis les sources).
// Un petit serveur de fichiers interne (127.0.0.1, port libre) sert ce dossier à la fenêtre.
// Si elles ne sont nulle part, l'application propose de les télécharger (donnees.js, donnees.json) :
// --data-url=<adresse des archives> et --data-dest=<dossier> remplacent l'adresse et la destination prévues.
const { app, BrowserWindow, Menu, dialog, shell } = require("electron");
const http = require("http"), fs = require("fs"), path = require("path");
const Donnees = require("./donnees");          // téléchargement de la carte au premier lancement

const arg = (n) => { const a = process.argv.find((x) => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : null; };
const SELFTEST = process.argv.includes("--selftest");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".geojson": "application/json; charset=utf-8", ".png": "image/png",
  ".webp": "image/webp", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".pbf": "application/x-protobuf", ".txt": "text/plain; charset=utf-8" };

// Réglages mémorisés (dossier choisi à la souris) et fichier « adresse.txt » posé à côté de l'application
const cfgFile = () => path.join(app.getPath("userData"), "config.json");
const readCfg = () => { try { return JSON.parse(fs.readFileSync(cfgFile(), "utf8")); } catch { return {}; } };
const writeCfg = (c) => { try { fs.mkdirSync(path.dirname(cfgFile()), { recursive: true }); fs.writeFileSync(cfgFile(), JSON.stringify(c)); } catch {} };
// dossier qui contient l'application (sur macOS : celui qui contient MarsNav.app)
const beside = () => { const exe = path.dirname(process.execPath); return process.platform === "darwin" ? path.join(exe, "..", "..", "..") : exe; };
const urlFile = () => { try { const u = fs.readFileSync(path.join(beside(), "adresse.txt"), "utf8").trim().split(/\s+/)[0]; return /^https?:\/\//.test(u) ? u : ""; } catch { return ""; } };
const hasMap = (p) => fs.existsSync(path.join(p, "index3d.html"));

async function chooseData(parent) {
  const r = await dialog.showOpenDialog(parent || undefined, { title: "Choose the Mars Nav “web” folder", buttonLabel: "Use this folder", properties: ["openDirectory"] });
  if (r.canceled || !r.filePaths[0]) return null;
  let p = r.filePaths[0];
  if (!hasMap(p) && hasMap(path.join(p, "web"))) p = path.join(p, "web");          // on a choisi le dossier parent
  if (!hasMap(p)) { dialog.showErrorBox("Mars Nav", "This folder does not contain the map (index3d.html not found).\n\nChoose the “web” folder obtained by extracting MarsNav-donnees-web.tar."); return null; }
  writeCfg(Object.assign(readCfg(), { data: p }));
  return p;
}

function findData() {
  const exe = path.dirname(process.execPath);
  // macOS : l'exécutable est dans MarsNav.app/Contents/MacOS -> on regarde aussi à côté de MarsNav.app
  const c = [arg("data"), process.env.MARS_DATA, readCfg().data, arg("data-dest"), Donnees.defaut(app), path.join(exe, "web"), path.join(exe, "..", "..", "..", "web"), path.join(exe, "..", "web"), path.join(process.cwd(), "web"),
             path.join(__dirname, "..", "web"), path.join(__dirname, "..", "..", "web"), path.join(__dirname, "..", "..", "..", "web")];
  return c.filter(Boolean).map((p) => path.resolve(p)).find((p) => fs.existsSync(path.join(p, "index3d.html"))) || null;
}

function serve(root) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let rel;
      try { rel = decodeURIComponent(new URL(req.url, "http://x").pathname); } catch { res.writeHead(400); return res.end(); }
      if (rel === "/") rel = "/index3d.html";
      const file = path.join(root, path.normalize(rel));
      if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }            // jamais hors du dossier de données
      fs.stat(file, (err, st) => {
        if (err || !st.isFile()) { res.writeHead(404); return res.end(); }
        const tile = /\.(png|webp|jpg)$/.test(file);
        res.writeHead(200, { "Content-Type": TYPES[path.extname(file).toLowerCase()] || "application/octet-stream",
          "Content-Length": st.size, "Cache-Control": tile ? "public, max-age=86400" : "no-cache" });
        if (req.method === "HEAD") return res.end();
        fs.createReadStream(file).pipe(res);
      });
    });
    srv.listen(0, "127.0.0.1", () => resolve(srv));
  });
}

// ---- Observations de l'IA : même interface que le serveur Flask du patch de navigation (ai_api.py), mais intégrée
//      au logiciel : rien à installer. La carte (lib/obs.js) l'interroge sur http://localhost:5050.
//   GET/POST /api/astro · POST /api/observation · GET /api/observations?after=N · POST /api/observations/clear
//   --ai-host=0.0.0.0 pour accepter un autre appareil (le Raspberry Pi) ; --ai-port=N ; --no-ai pour ne pas le lancer.
const AI = { astro: { lon: null, lat: null, t: 0 }, obs: [], state: "stopped" };
function aiServer(host, port) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const send = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json", "Access-Control-Allow-Origin": req.headers.origin || "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Cache-Control": "no-store" });
        res.end(obj === undefined ? "" : JSON.stringify(obj)); };
      if (req.method === "OPTIONS") return send(204);
      let u; try { u = new URL(req.url, "http://x"); } catch { return send(400, { ok: false }); }
      let body = "";
      req.on("data", (c) => { body += c; if (body.length > 65536) req.destroy(); });
      req.on("end", () => {
        let d = {}; try { d = body ? JSON.parse(body) : {}; } catch { d = {}; }
        if (d === null || typeof d !== "object") d = {};
        const now = Date.now() / 1000, p = u.pathname;
        if (p === "/api/astro") {
          if (req.method === "POST") {
            const lon = Number(d.lon), lat = Number(d.lat);
            if (d.lon == null || d.lat == null || !Number.isFinite(lon) || !Number.isFinite(lat)) return send(400, { ok: false });
            AI.astro = { lon, lat, t: now };
          }
          return send(200, Object.assign({ ok: AI.astro.lon !== null }, AI.astro));
        }
        if (p === "/api/observation" && req.method === "POST") {
          const kind = ["bloc", "sable", "info"].includes(d.kind) ? d.kind : "info";
          let lon = d.lon, lat = d.lat;
          if (lon == null || lat == null) { lon = AI.astro.lon; lat = AI.astro.lat; }
          if (lon == null || !Number.isFinite(Number(lon)) || !Number.isFinite(Number(lat)))
            return send(409, { ok: false, error: "Position de l'astronaute inconnue : lance la carte." });
          const o = { id: AI.obs.length + 1, t: now, lon: Number(lon), lat: Number(lat), kind, mode: String(d.mode == null ? "proche" : d.mode).slice(0, 12),
                      pct: d.pct && typeof d.pct === "object" ? d.pct : {}, text: String(d.text == null ? "" : d.text).slice(0, 120) };
          AI.obs.push(o); return send(200, { ok: true, id: o.id });
        }
        if (p === "/api/observations" && req.method === "GET") {
          const after = parseInt(u.searchParams.get("after") || "0", 10) || 0;
          return send(200, { ok: true, items: AI.obs.filter((o) => o.id > after), last: AI.obs.length });
        }
        if (p === "/api/observations/clear" && req.method === "POST") { AI.obs.length = 0; return send(200, { ok: true }); }
        send(404, { ok: false });
      });
    });
    srv.on("error", (e) => { AI.state = e.code === "EADDRINUSE" ? `port ${port} already in use (is another observation server running?)` : String(e.message); resolve(null); });
    srv.listen(port, host, () => { AI.state = `running on ${host}:${port}`; resolve(srv); });
  });
}

let win, base;
const go = (page) => win && win.loadURL(`${base}/${page}`);

function menu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: "Map", submenu: [
      { label: "3D view (terrain)", accelerator: "F1", click: () => go("index3d.html") },
      { label: "2D view (map)", accelerator: "F2", click: () => go("nav2d.html") },
      { type: "separator" },
      { label: "Reload", accelerator: "F5", click: () => win.webContents.reloadIgnoringCache() },
      { label: "Change data folder…", click: async () => { if (await chooseData(win)) { app.relaunch(); app.exit(0); } } },
      { label: "Quit", accelerator: "CmdOrCtrl+Q", role: "quit" } ] },
    { label: "View", submenu: [
      { label: "Full screen", accelerator: "F11", click: () => win.setFullScreen(!win.isFullScreen()) },
      { label: "Zoom interface in", accelerator: "CmdOrCtrl+=", role: "zoomIn" },
      { label: "Zoom interface out", accelerator: "CmdOrCtrl+-", role: "zoomOut" },
      { label: "Actual size", accelerator: "CmdOrCtrl+0", role: "resetZoom" },
      { type: "separator" },
      { label: "Developer tools", accelerator: "F12", click: () => win.webContents.toggleDevTools() } ] },
    { label: "Help", submenu: [
      { label: "Data folder", click: () => /^https?:/.test(app._marsData) ? shell.openExternal(app._marsData) : shell.openPath(app._marsData) },
      { label: "About", click: () => dialog.showMessageBox(win, { type: "info", title: "Mars Nav",
          message: `Mars Nav ${app.getVersion()}`,
          detail: "Offline Mars navigation map.\n\nImagery: Viking, THEMIS (NASA/JPL/ASU), CTX (NASA/JPL/MSSS, The Murray Lab) registered to the terrain.\n" +
                  "Terrain: HiRISE, CTX, HRSC/MOLA (NASA/JPL/UArizona, USGS, ESA/DLR/FU Berlin).\n\nData: " + app._marsData +
                  "\nAI observations: " + AI.state }) } ] },
  ]));
}

async function selftest() {
  // Contrôle automatique : la carte 3D se charge, le relief répond, puis capture d'écran et sortie.
  const out = arg("out") || path.join(process.cwd(), "selftest");
  const r = { ok: false };
  try {
    r.result = await win.webContents.executeJavaScript(`new Promise((res) => {
      const t0 = Date.now(), tick = () => {
        const m = document.querySelector("#map canvas"), R = window.Relief;
        if (m && R && document.getElementById("sitelist") && document.getElementById("sitelist").children.length) {
          R.load().then((RL) => R.altitude(RL, 77.4065, 18.4890)).then((a) => res({ canvas: [m.width, m.height],
            zones: document.querySelectorAll("#sitelist button").length, altitude: a && a.h, pente: a && a.slope, source: a && a.label,
            webgl: !!document.createElement("canvas").getContext("webgl2"), ms: Date.now() - t0 }));
        } else if (Date.now() - t0 > 60000) res({ erreur: "délai dépassé" }); else setTimeout(tick, 500);
      }; tick(); })`);
    await new Promise((s) => setTimeout(s, 8000));
    if (process.argv.includes("--selftest-nav")) r.nav = await win.webContents.executeJavaScript(`new Promise((res) => {
      if (!window.MarsRoute) return res({ erreur: "itinéraire absent (lib/route.js non chargé)" });
      const out = {}; let step = 0; const AIURL = window.MarsObs ? MarsObs.AI : "http://localhost:5050";
      const fin = () => { out.ia = (document.getElementById("r_ai") || {}).textContent; res(out); };
      MarsRoute.onResult((x) => {
        if (step === 0) { step = 1;
          out.itineraire = { ok: x.ok, calcul_ms: x.ms, longueur_m: x.length_m && Math.round(x.length_m), pente_max_deg: x.max_slope_deg, relief_m_px: x.cell_fine_m, erreur: x.error };
          if (!x.ok) return fin();
          const mid = x.coords[x.coords.length >> 1];
          fetch(AIURL + "/api/observation", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "bloc", lon: mid[0], lat: mid[1], text: "auto-test" }) })
            .then((q) => q.json()).then((j) => { out.bloc_envoye = j; }).catch((e) => { out.bloc_envoye = { erreur: String(e) }; fin(); });
        } else if (step === 1) { step = 2;
          out.recalcul = { ok: x.ok, calcul_ms: x.ms, longueur_m: x.length_m && Math.round(x.length_m), obstacles_evites: x.obstacles };
          setTimeout(fin, 600); }
      });
      MarsRoute.plan([77.40, 18.49], [77.43, 18.47]);
      setTimeout(() => { out.delai_depasse = true; fin(); }, 60000);
    })`);
    if (r.nav) await new Promise((s) => setTimeout(s, 1500));
    fs.writeFileSync(out + ".png", (await win.webContents.capturePage()).toPNG());
    r.ok = !!(r.result && r.result.zones > 0 && typeof r.result.altitude === "number");
  } catch (e) { r.erreur = String(e); }
  fs.writeFileSync(out + ".json", JSON.stringify(r, null, 1));
  app.exit(r.ok ? 0 : 1);
}

app.whenReady().then(async () => {
  // --url=http://hote:port (ou MARS_URL) : afficher la carte d'un serveur au lieu d'un dossier local
  const remote = (arg("url") || process.env.MARS_URL || urlFile() || "").replace(/\/+$/, "");
  let data = remote ? null : findData(), fermerAssistant = null, tel = null;
  if (!remote && !data && (!SELFTEST || arg("data-url"))) {
    // première utilisation : on propose de télécharger la carte ; elle s'installe et on s'en souvient
    try { tel = await Donnees.assistant({ app, BrowserWindow, dialog }, { auto: SELFTEST, base: arg("data-url"), dest: arg("data-dest") }); }
    catch (e) {
      if (!SELFTEST) throw e;
      fs.writeFileSync((arg("out") || path.join(process.cwd(), "selftest")) + ".json", JSON.stringify({ ok: false, erreur: "installation des données : " + String(e && e.message || e) }, null, 1));
      return app.exit(1);
    }
    if (tel && tel.quitter) return app.exit(0);
    if (tel && tel.dir) { data = tel.dir; fermerAssistant = tel.fermer; if (!SELFTEST) writeCfg(Object.assign(readCfg(), { data })); }
  }
  if (!remote && !data && !SELFTEST && tel && tel.manuel) data = await chooseData(null);
  else if (!remote && !data && !SELFTEST) {
    // pas de téléchargement prévu : on demande le dossier à la souris, et on s'en souvient
    const b = dialog.showMessageBoxSync({ type: "question", title: "Mars Nav", buttons: ["Choose the “web” folder…", "Quit"], defaultId: 0, cancelId: 1,
      message: "Where is the “web” folder (the map data)?",
      detail: "Mars Nav needs the “web” folder: tiles, terrain and map pages (about 20 GB).\nIt is obtained by extracting MarsNav-donnees-web.tar.\n\nTip: placed next to the application, it is found automatically." });
    if (b === 0) data = await chooseData(null);
  }
  if (!remote && !data) {
    if (!SELFTEST) dialog.showErrorBox("Mars Nav — data not found",
      "The “web” folder (map tiles and pages) was not found.\n\nPlace it next to the application, or run:\n  MarsNav --data=PATH/to/web\n(or set the MARS_DATA variable).\n\nTo display the map from a server:\n  MarsNav --url=http://localhost:8765");
    return app.exit(2);
  }
  app._marsData = remote || data;
  if (!process.argv.includes("--no-ai")) await aiServer(arg("ai-host") || "127.0.0.1", parseInt(arg("ai-port") || "5050", 10));
  if (remote) base = remote;
  else { const srv = await serve(data); base = `http://127.0.0.1:${srv.address().port}`; }
  win = new BrowserWindow({ width: 1600, height: 1000, minWidth: 900, minHeight: 600, backgroundColor: "#000000", title: "Mars Nav",
    show: !SELFTEST, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  if (fermerAssistant) fermerAssistant();          // la fenêtre de téléchargement laisse la place à la carte
  win.on("page-title-updated", (e) => e.preventDefault());
  // tout lien externe s'ouvre dans le navigateur du système, jamais dans la fenêtre de la carte
  win.webContents.setWindowOpenHandler(({ url }) => { if (!url.startsWith(base)) shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith(base)) e.preventDefault(); });
  menu();
  await go(arg("page") || "index3d.html");
  if (SELFTEST) selftest();
});
app.on("window-all-closed", () => app.quit());
