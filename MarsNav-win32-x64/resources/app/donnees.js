// donnees.js — installation des données de carte (dossier « web ») au premier lancement de Mars Nav.
//
// Les données (15 Go, 2,2 millions de tuiles) ne tiennent ni dans l'installateur ni dans un dépôt Git : elles sont
// publiées en archives .tar.gz de moins de 2 Go (limite d'un fichier de Release GitHub), décrites par donnees.json :
//   { version, base: "https://…/releases/download/<étiquette>/", fichiers, octets, octets_extraits,
//     parts: [{ nom, octets, sha256, fichiers, octets_extraits }] }
// (fichier écrit par outils/empaqueter.js). Sans « base » ni « parts », rien n'est proposé : on garde l'ancien
// comportement (choisir le dossier « web » à la souris).
//
// Déroulement, archive par archive : téléchargement (avec reprise là où il s'était arrêté), contrôle SHA-256,
// extraction, suppression de l'archive. Tout se fait dans « <destination>.partial », renommé en « <destination> »
// à la fin : un dossier « web » qui existe est donc toujours complet. L'état est noté après chaque archive, si
// bien qu'une installation interrompue (fenêtre fermée, coupure) reprend au lancement suivant.
//
// Aucune dépendance : http/https, zlib et un lecteur tar d'une trentaine de lignes. Ce module ne charge pas
// Electron (on le lui passe), ce qui permet de le tester avec Node seul.
"use strict";
const fs = require("fs"), path = require("path"), http = require("http"), https = require("https"),
      zlib = require("zlib"), crypto = require("crypto");
const { pipeline } = require("stream/promises"), { Transform } = require("stream");

const manifeste = () => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, "donnees.json"), "utf8")); } catch { return null; } };
const disponible = (M, base) => !!(M && Array.isArray(M.parts) && M.parts.length && /^https?:\/\//.test(base || M.base || ""));
const Go = (n) => n >= 1e9 ? (n / 1e9).toFixed(1) + " GB" : Math.max(1, Math.round(n / 1e6)) + " MB";
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const somme = (a, f) => a.reduce((s, x) => s + f(x), 0);

// Dossier d'installation par défaut : hors du profil itinérant sous Windows (15 Go n'ont rien à y faire)
function defaut(app) {
  if (process.platform === "win32" && process.env.LOCALAPPDATA) return path.join(process.env.LOCALAPPDATA, "MarsNav", "web");
  return path.join(app.getPath("userData"), "web");
}

// Octets libres sur le disque de « dir » (qui peut ne pas encore exister) ; null si inconnu
function espaceLibre(dir) {
  let d = path.resolve(dir);
  while (!fs.existsSync(d)) { const p = path.dirname(d); if (p === d) return null; d = p; }
  try { const s = fs.statfsSync(d); return Number(s.bavail) * Number(s.bsize); } catch { return null; }
}
// Place à prévoir : fichiers extraits + la plus grosse archive + la perte par fichier (blocs de 4 Ko) + une marge
const espaceRequis = (M) => M.octets_extraits + Math.max(...M.parts.map((p) => p.octets)) + M.fichiers * 2048 + 5e8;

// ---- GET en suivant les redirections (une Release GitHub redirige vers son stockage)
function get(url, headers, signal, sauts = 6) {
  return new Promise((resolve, reject) => {
    const req = (url.startsWith("https:") ? https : http).get(url,
      { headers: Object.assign({ "User-Agent": "MarsNav", Accept: "application/octet-stream" }, headers), signal }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          if (!sauts) return reject(new Error("too many redirections"));
          return resolve(get(new URL(res.headers.location, url).href, headers, signal, sauts - 1));
        }
        resolve(res);
      });
    req.setTimeout(60000, () => req.destroy(new Error("no answer from the server for 60 s")));
    req.on("error", reject);
  });
}

// ---- Téléchargement d'une archive, en reprenant le fichier partiel s'il existe ; jusqu'à 6 essais sans progrès
async function telecharger(url, fichier, octets, suivi, signal) {
  for (let essai = 0; ; essai++) {
    let deja = 0; try { deja = fs.statSync(fichier).size; } catch {}
    if (deja > octets) { fs.rmSync(fichier, { force: true }); deja = 0; }
    suivi(deja);
    if (deja === octets) return;
    let n = deja;
    try {
      const res = await get(url, deja ? { Range: `bytes=${deja}-` } : {}, signal);
      if (res.statusCode === 200) n = deja = 0;                      // serveur sans reprise : on repart du début
      else if (res.statusCode !== 206) {
        res.resume();
        throw Object.assign(new Error(`the server answered ${res.statusCode} for ${path.basename(fichier)}`), { definitif: res.statusCode >= 400 && res.statusCode < 500 && res.statusCode !== 408 && res.statusCode !== 429 });
      }
      const compte = new Transform({ transform(c, _e, cb) { n += c.length; suivi(n); cb(null, c); } });
      await pipeline(res, compte, fs.createWriteStream(fichier, { flags: deja ? "a" : "w" }), { signal });
      if (n !== octets) throw new Error(`incomplete download of ${path.basename(fichier)} (${n} of ${octets} bytes)`);
    } catch (e) {
      if (signal && signal.aborted) throw e;
      if (n - deja > 1e6) essai = -1;                                // on a avancé : le compteur d'essais repart
      if (e.definitif || essai >= 5) throw e;
      await pause([2000, 5000, 10000, 20000, 30000][Math.max(0, essai)]);
    }
  }
}

async function sha256(fichier, signal) {
  const h = crypto.createHash("sha256");
  for await (const c of fs.createReadStream(fichier, { highWaterMark: 1 << 20 })) { if (signal && signal.aborted) throw new Error("aborted"); h.update(c); }
  return h.digest("hex");
}

// ---- Lecteur tar (format ustar écrit par outils/empaqueter.js ; noms longs GNU acceptés)
// lire(n) rend exactement n octets ; lire(n, true) rend null si le flux est fini proprement.
function lecteur(flux) {
  const it = flux[Symbol.asyncIterator](); let morceaux = [], len = 0;
  return async (n, debut) => {
    while (len < n) {
      const r = await it.next();
      if (r.done) { if (debut && len === 0) return null; throw new Error("truncated archive"); }
      morceaux.push(r.value); len += r.value.length;
    }
    const b = morceaux.length === 1 ? morceaux[0] : Buffer.concat(morceaux, len), reste = b.subarray(n);
    morceaux = reste.length ? [reste] : []; len = reste.length;
    return b.subarray(0, n);
  };
}
const texte = (b, o, n) => { let e = o; while (e < o + n && b[e]) e++; return b.toString("utf8", o, e); };
const octal = (b, o, n) => parseInt(texte(b, o, n).trim() || "0", 8);

// Extrait « archive » (.tar.gz) dans « dest ». dest = null : lecture seule (contrôle). Rend { fichiers, octets }.
async function extraire(archive, dest, suivi, signal) {
  const src = fs.createReadStream(archive, { highWaterMark: 1 << 20 }), gz = zlib.createGunzip({ chunkSize: 1 << 20 });
  src.on("error", (e) => gz.destroy(e)); src.pipe(gz);
  const stop = () => gz.destroy(new Error("aborted"));
  if (signal) { if (signal.aborted) stop(); else signal.addEventListener("abort", stop, { once: true }); }

  const racine = dest && path.resolve(dest), dossiers = new Set(), enCours = new Set();
  let erreur = null, fichiers = 0, octets = 0, long = null;
  const chemin = (nom) => {                                          // jamais hors de « dest »
    const rel = nom.replace(/\\/g, "/");
    if (!rel || rel.startsWith("/") || /^[A-Za-z]:/.test(rel) || rel.split("/").includes("..")) throw new Error("unsafe path in archive: " + nom);
    return path.join(racine, rel);
  };
  const dossier = (d) => { if (!dossiers.has(d)) { fs.mkdirSync(d, { recursive: true }); dossiers.add(d); } };
  const ecrire = async (f, data) => {                                // jusqu'à 24 écritures à la fois
    dossier(path.dirname(f));
    while (enCours.size >= 24) await Promise.race(enCours);
    if (erreur) throw erreur;
    const p = fs.promises.writeFile(f, data).catch((e) => { erreur = erreur || e; }).finally(() => enCours.delete(p));
    enCours.add(p);
  };

  try {
    const lire = lecteur(gz);
    for (;;) {
      const h = await lire(512, true);
      if (!h) break;
      if (h[0] === 0) { while (await lire(512, true)) ; break; }     // blocs de fin : on vide le flux
      let s = 0; for (let i = 0; i < 512; i++) s += i >= 148 && i < 156 ? 32 : h[i];
      if (s !== octal(h, 148, 8)) throw new Error("corrupted archive (bad header checksum)");
      const taille = octal(h, 124, 12), type = String.fromCharCode(h[156] || 48), pre = texte(h, 345, 155);
      let nom = (pre ? pre + "/" : "") + texte(h, 0, 100);
      const corps = taille ? await lire(taille) : Buffer.alloc(0);
      if (taille % 512) await lire(512 - taille % 512);
      if (type === "L") { long = texte(corps, 0, corps.length); continue; }
      if (long) { nom = long; long = null; }
      if (type === "5") { if (racine) dossier(chemin(nom)); continue; }
      if (type !== "0") continue;                                     // liens, en-têtes étendus : ignorés
      if (racine) await ecrire(chemin(nom), corps);
      fichiers++; octets += taille;
      if (suivi) suivi(fichiers, octets);
    }
    await Promise.all(enCours);
    if (erreur) throw erreur;
    return { fichiers, octets };
  } finally {
    if (signal) signal.removeEventListener("abort", stop);
    src.destroy(); gz.destroy();
    await Promise.allSettled(enCours);
  }
}

// ---- Installation complète dans « dest ». suivi({ etape, part, parts, octets, total, fichiers, totalFichiers })
async function installer(dest, M, base, suivi, signal) {
  base = base.replace(/\/*$/, "/");
  const tmp = dest + ".partial", dl = path.join(tmp, "_download"), fEtat = path.join(tmp, "_state.json");
  if (fs.existsSync(dest) && fs.readdirSync(dest).length) throw Object.assign(new Error(`the destination folder already exists and is not empty:\n${dest}`), { definitif: true });
  fs.mkdirSync(dl, { recursive: true });
  let etat = null; try { etat = JSON.parse(fs.readFileSync(fEtat, "utf8")); } catch {}
  if (!etat || etat.version !== M.version || !Array.isArray(etat.faits)) etat = { version: M.version, faits: [] };
  const N = M.parts.length, total = somme(M.parts, (p) => p.octets), totalFichiers = somme(M.parts, (p) => p.fichiers);
  const faites = M.parts.filter((p) => etat.faits.includes(p.nom));
  let acquis = somme(faites, (p) => p.octets), acquisF = somme(faites, (p) => p.fichiers);
  const dire = (etape, part, octets, fichiers) => suivi && suivi({ etape, part, parts: N, octets, total, fichiers, totalFichiers });

  for (let i = 0; i < N; i++) {
    const p = M.parts[i]; if (etat.faits.includes(p.nom)) continue;
    const f = path.join(dl, p.nom);
    for (let tour = 0; ; tour++) {
      await telecharger(base + p.nom, f, p.octets, (n) => dire("download", i + 1, acquis + n, acquisF), signal);
      dire("verify", i + 1, acquis + p.octets, acquisF);
      if (await sha256(f, signal) === p.sha256) break;
      fs.rmSync(f, { force: true });                                 // archive abîmée : on la reprend une fois
      if (tour >= 1) throw new Error(`${p.nom} is corrupted (checksum mismatch)`);
    }
    const r = await extraire(f, tmp, (nf) => dire("extract", i + 1, acquis + p.octets, acquisF + nf), signal);
    if (r.fichiers !== p.fichiers || r.octets !== p.octets_extraits) throw new Error(`${p.nom}: unexpected content (${r.fichiers} files, ${r.octets} bytes)`);
    etat.faits.push(p.nom); fs.writeFileSync(fEtat, JSON.stringify(etat)); fs.rmSync(f, { force: true });
    acquis += p.octets; acquisF += p.fichiers;
  }
  dire("finish", N, total, totalFichiers);
  fs.rmSync(dl, { recursive: true, force: true }); fs.rmSync(fEtat, { force: true });
  try { fs.rmdirSync(dest); } catch {}                                // dossier vide éventuel
  for (let k = 0; ; k++) {                                            // un antivirus peut tenir le dossier un instant
    try { fs.renameSync(tmp, dest); break; } catch (e) { if (k >= 15) throw e; await pause(1000); }
  }
  return dest;
}

// ---- Fenêtre de progression
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Mars Nav</title><style>
html,body{height:100%;margin:0}
body{background:#140b08;color:#f3e6dc;font:14px/1.5 system-ui,"Segoe UI",sans-serif;display:flex;flex-direction:column;justify-content:center;padding:0 34px;box-sizing:border-box;user-select:none;cursor:default}
h1{font-size:19px;margin:0 0 4px;font-weight:600}
p{margin:0;color:#c9a993}
.bar{height:10px;border-radius:5px;background:#3a2218;margin:18px 0 10px;overflow:hidden}
.bar i{display:block;height:100%;width:0;background:#ff7a1a;border-radius:5px;transition:width .3s}
#l2{display:flex;justify-content:space-between;font-variant-numeric:tabular-nums}
#l3{margin-top:14px;font-size:12px;color:#9c806f}
</style></head><body>
<h1>Installing the map of Mars</h1><p id="l1">Preparing…</p>
<div class="bar"><i id="b"></i></div><div id="l2"><span id="g"></span><span id="d"></span></div>
<p id="l3"></p>
<script>function maj(s){for(const k of["l1","g","d","l3"])document.getElementById(k).textContent=s[k]||"";document.getElementById("b").style.width=s.pct+"%";}</script>
</body></html>`;
const duree = (s) => s >= 5400 ? `about ${Math.round(s / 3600)} h left` : s >= 90 ? `about ${Math.round(s / 60)} min left` : "about 1 min left";

// Propose puis fait l'installation. Rend { dir, fermer } (installé), { manuel: true } (l'utilisateur a déjà le
// dossier), { quitter: true }, ou null si aucun téléchargement n'est configuré.
//   opts.auto : sans question ni fenêtre (contrôle automatique) ; opts.base, opts.dest : remplacent le manifeste
async function assistant({ app, BrowserWindow, dialog }, opts = {}) {
  const M = manifeste(), base = opts.base || (M && M.base);
  if (!disponible(M, base)) return null;
  let dest = path.resolve(opts.dest || defaut(app));
  const besoin = espaceRequis(M);

  if (!opts.auto) for (;;) {
    const libre = espaceLibre(dest), reprise = fs.existsSync(path.join(dest + ".partial", "_state.json"));
    const b = dialog.showMessageBoxSync({ type: "question", title: "Mars Nav", noLink: true, defaultId: 0, cancelId: 3,
      buttons: [reprise ? "Resume the download" : "Download the map", "Change the folder…", "I already have the “web” folder…", "Quit"],
      message: "Mars Nav needs the map of Mars",
      detail: `The map data (images, terrain, pages) is not on this computer yet.\n\n` +
              `Download: ${Go(M.octets)}\nDisk space needed: ${Go(besoin)}` + (libre === null ? "" : ` (free: ${Go(libre)})`) + `\nFolder: ${dest}\n\n` +
              `The download can be interrupted: it resumes where it stopped. Once installed, Mars Nav works without Internet.` });
    if (b === 3) return { quitter: true };
    if (b === 2) return { manuel: true };
    if (b === 1) {
      const r = await dialog.showOpenDialog({ title: "Folder where the map will be installed", buttonLabel: "Install here", properties: ["openDirectory", "createDirectory"] });
      if (!r.canceled && r.filePaths[0]) dest = path.join(r.filePaths[0], "web");
      continue;
    }
    if (libre !== null && libre < besoin && !reprise) {
      dialog.showErrorBox("Mars Nav — not enough disk space", `${Go(besoin)} are needed, ${Go(libre)} are free on this disk.\n\nFree some space or choose another folder.`);
      continue;
    }
    break;
  }

  const ac = new AbortController(); let win = null, fini = false, minuteur = null;
  const s = { etape: "download", part: 1, parts: M.parts.length, octets: 0, total: M.octets, fichiers: 0, totalFichiers: M.fichiers };
  if (!opts.auto) {
    win = new BrowserWindow({ width: 640, height: 300, resizable: false, maximizable: false, fullscreenable: false, backgroundColor: "#140b08",
      title: "Mars Nav", webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
    win.setMenuBarVisibility(false);
    win.on("closed", () => { win = null; if (!fini) ac.abort(); });
    await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(PAGE));
    const hist = [];
    minuteur = setInterval(() => {
      if (!win) return;
      const t = Date.now(); hist.push([t, s.octets]); while (hist.length > 2 && t - hist[0][0] > 20000) hist.shift();
      const v = hist.length > 1 ? (s.octets - hist[0][1]) / ((t - hist[0][0]) / 1000) : 0;
      const frac = Math.min(1, 0.85 * s.octets / s.total + 0.15 * s.fichiers / s.totalFichiers), nb = (n) => n.toLocaleString("en-US");
      const o = { pct: (frac * 100).toFixed(1), g: `${Go(s.octets)} of ${Go(s.total)}`, l3: `Installing into ${dest} — closing this window pauses the installation.`,
        l1: `Part ${s.part} of ${s.parts} — ` + ({ download: "downloading…", verify: "checking the download…", extract: "unpacking…", finish: "finishing…" })[s.etape],
        d: s.etape === "download" ? (v > 1e4 ? `${(v / 1e6).toFixed(1)} MB/s — ${duree((s.total - s.octets) / v)}` : "")
                                  : `${nb(s.fichiers)} of ${nb(s.totalFichiers)} files` };
      win.setProgressBar(frac);
      win.webContents.executeJavaScript(`maj(${JSON.stringify(o)})`).catch(() => {});
    }, 400);
  }
  const fermer = () => { fini = true; if (minuteur) clearInterval(minuteur); if (win) { win.setProgressBar(-1); win.destroy(); } };

  for (;;) {
    try {
      await installer(dest, M, base, (x) => Object.assign(s, x), ac.signal);
      fini = true; if (minuteur) clearInterval(minuteur);
      return { dir: dest, fermer };
    } catch (e) {
      if (ac.signal.aborted) { fermer(); return { quitter: true }; }
      if (opts.auto) throw e;
      const b = dialog.showMessageBoxSync(win || undefined, { type: "warning", title: "Mars Nav", noLink: true, buttons: ["Try again", "Quit"], defaultId: 0, cancelId: 1,
        message: "The installation of the map was interrupted",
        detail: `${e && e.message || e}\n\nWhat is already downloaded is kept: the installation resumes where it stopped.` });
      if (b !== 0) { fermer(); return { quitter: true }; }
    }
  }
}

module.exports = { manifeste, disponible, defaut, espaceLibre, espaceRequis, telecharger, sha256, extraire, installer, assistant, Go };
