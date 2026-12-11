// empaqueter.js — découpe le dossier « web » en archives .tar.gz de moins de 2 Go (limite d'un fichier de Release
// GitHub) et écrit le manifeste donnees.json que Mars Nav lit pour les télécharger au premier lancement.
//
//   node outils/empaqueter.js [--web=web] [--out=livraison/donnees] [--taille=1900000000]
//                             [--base=https://github.com/<compte>/<depot>/releases/download/<etiquette>/]
//                             [--version=AAAA-MM-JJ] [--filtre=EXPRESSION] [--prefixe=MarsNav-donnees]
//   node outils/empaqueter.js --verifier [--out=livraison/donnees]     relit chaque archive (SHA-256, contenu)
//
// Les fichiers sont pris dans l'ordre alphabétique et rangés à la suite ; on change d'archive quand la suivante
// dépasserait --taille (octets avant compression). Chaque archive s'extrait seule (tar -xzf).
// Ne sont jamais emballés : les sauvegardes (*.avant_*, *.orig*, *.fr) et conversation.txt.
"use strict";
process.env.UV_THREADPOOL_SIZE = "32";          // lectures en parallèle (voir « avance » plus bas)
const fs = require("fs"), path = require("path"), zlib = require("zlib"), crypto = require("crypto"), { once } = require("events");
const arg = (n, d) => { const a = process.argv.find((x) => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : d; };
const racine = path.join(__dirname, "..");
const web = path.resolve(arg("web", path.join(racine, "web"))), out = path.resolve(arg("out", path.join(racine, "livraison", "donnees")));
const EXCLU = /\.(avant_[^/]*|orig[^/]*|fr)$|(^|\/)conversation\.txt$/;
const Go = (n) => (n / 1e9).toFixed(2) + " Go";

function* parcourir(dir, rel) {
  const es = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of es) {
    const r = rel ? rel + "/" + e.name : e.name;
    if (e.isDirectory()) yield* parcourir(path.join(dir, e.name), r); else if (e.isFile()) yield r;
  }
}

// En-tête ustar (512 octets) ; nom de plus de 100 octets : coupé à un « / » entre préfixe et nom
function entete(nom, taille, mtime) {
  let name = nom, prefix = "";
  if (Buffer.byteLength(name) > 100) {
    let i = -1;
    for (let k = name.indexOf("/"); k !== -1; k = name.indexOf("/", k + 1))
      if (Buffer.byteLength(name.slice(0, k)) <= 155 && Buffer.byteLength(name.slice(k + 1)) <= 100) { i = k; break; }
    if (i === -1) throw new Error("nom trop long pour une archive tar : " + nom);
    prefix = name.slice(0, i); name = name.slice(i + 1);
  }
  const b = Buffer.alloc(512);
  b.write(name, 0, 100, "utf8"); b.write("0000644\0", 100); b.write("0000000\0", 108); b.write("0000000\0", 116);
  b.write(taille.toString(8).padStart(11, "0") + "\0", 124); b.write(mtime.toString(8).padStart(11, "0") + "\0", 136);
  b.write("        ", 148); b.write("0", 156); b.write("ustar\0", 257); b.write("00", 263); b.write(prefix, 345, 155, "utf8");
  let s = 0; for (let i = 0; i < 512; i++) s += b[i];
  b.write(s.toString(8).padStart(6, "0") + "\0 ", 148);
  return b;
}

function ouvrir(nom) {
  const gz = zlib.createGzip({ level: 1, chunkSize: 1 << 20 }), h = crypto.createHash("sha256"), w = fs.createWriteStream(path.join(out, nom));
  const p = { nom, gz, brut: 0, fichiers: 0, octets_extraits: 0, octets: 0 };
  gz.on("data", (c) => { h.update(c); p.octets += c.length; if (!w.write(c)) { gz.pause(); w.once("drain", () => gz.resume()); } });
  p.fini = new Promise((ok, ko) => { gz.on("end", () => w.end()); w.on("finish", () => { p.sha256 = h.digest("hex"); ok(); }); w.on("error", ko); gz.on("error", ko); });
  return p;
}

async function empaqueter() {
  const taille = +arg("taille", 1900000000), prefixe = arg("prefixe", "MarsNav-donnees"), filtre = arg("filtre") ? new RegExp(arg("filtre")) : null;
  const version = arg("version", new Date().toISOString().slice(0, 10)), mtime = Math.floor(Date.now() / 1000);
  fs.mkdirSync(out, { recursive: true });
  for (const f of fs.readdirSync(out)) if (f.startsWith(prefixe + "-") || f === "donnees.json") fs.rmSync(path.join(out, f));
  const parts = [], exclus = [], horsTuiles = []; let cur = null, t0 = Date.now(), vus = 0;
  const fermer = async () => {
    cur.gz.end(Buffer.alloc(1024)); await cur.fini;
    parts.push({ nom: cur.nom, octets: cur.octets, sha256: cur.sha256, fichiers: cur.fichiers, octets_extraits: cur.octets_extraits });
    console.log(`  ${cur.nom} : ${cur.fichiers} fichiers, ${Go(cur.octets)}  (${Math.round((Date.now() - t0) / 1000)} s)`);
    cur = null;
  };
  // Lire 2,2 millions de petits fichiers un par un prend des heures (l'antivirus regarde chaque ouverture) :
  // on en lit 64 d'avance, en parallèle, et on les range dans l'ordre.
  const it = parcourir(web, ""), avance = [];
  const remplir = () => {
    while (avance.length < 64) {
      const r = it.next(); if (r.done) break;
      if (EXCLU.test(r.value)) { exclus.push(r.value); continue; }
      if (filtre && !filtre.test(r.value)) continue;
      avance.push({ rel: r.value, lu: fs.promises.readFile(path.join(web, r.value)) });
    }
  };
  for (remplir(); avance.length; remplir()) {
    const { rel, lu } = avance.shift();
    if (!rel.startsWith("tiles")) horsTuiles.push(rel);
    const data = await lu, bourrage = (512 - data.length % 512) % 512, cout = 512 + data.length + bourrage;
    if (cur && cur.fichiers && cur.brut + cout + 1024 > taille) await fermer();
    if (!cur) cur = ouvrir(`${prefixe}-${String(parts.length + 1).padStart(2, "0")}.tar.gz`);
    cur.brut += cout; cur.fichiers++; cur.octets_extraits += data.length;
    if (!cur.gz.write(Buffer.concat([entete(rel, data.length, mtime), data, Buffer.alloc(bourrage)], cout))) await once(cur.gz, "drain");
    if (++vus % 100000 === 0) console.log(`  … ${vus} fichiers (${Math.round((Date.now() - t0) / 1000)} s)`);
  }
  if (cur) await fermer();
  const M = { version, base: arg("base", ""), fichiers: parts.reduce((s, p) => s + p.fichiers, 0), octets: parts.reduce((s, p) => s + p.octets, 0),
              octets_extraits: parts.reduce((s, p) => s + p.octets_extraits, 0), parts };
  fs.writeFileSync(path.join(out, "donnees.json"), JSON.stringify(M, null, 1));
  fs.writeFileSync(path.join(out, "contenu-hors-tuiles.txt"), horsTuiles.join("\n") + "\n");
  console.log(`\n${parts.length} archives, ${M.fichiers} fichiers, ${Go(M.octets_extraits)} de données, ${Go(M.octets)} à télécharger -> ${out}`);
  console.log(`Fichiers hors tuiles emballés : ${horsTuiles.length} (liste : contenu-hors-tuiles.txt)`);
  console.log(`Exclus (${exclus.length}) :\n  ` + exclus.join("\n  "));
}

async function verifier() {
  const D = require(path.join(racine, "MarsNav-win32-x64", "resources", "app", "donnees.js"));
  const M = JSON.parse(fs.readFileSync(path.join(out, "donnees.json"), "utf8")); let ok = true;
  for (const p of M.parts) {
    const f = path.join(out, p.nom), taille = fs.statSync(f).size, sha = await D.sha256(f), r = await D.extraire(f, null);
    const bon = taille === p.octets && sha === p.sha256 && r.fichiers === p.fichiers && r.octets === p.octets_extraits && taille < 2147483648;
    ok = ok && bon;
    console.log(`${bon ? "OK    " : "ERREUR"} ${p.nom} : ${Go(taille)}, ${r.fichiers} fichiers, ${Go(r.octets)} extraits`);
  }
  console.log(ok ? `\nTout est conforme : ${M.parts.length} archives, ${M.fichiers} fichiers.` : "\nAu moins une archive ne correspond pas au manifeste.");
  process.exit(ok ? 0 : 1);
}

(process.argv.includes("--verifier") ? verifier() : empaqueter()).catch((e) => { console.error(e); process.exit(1); });
