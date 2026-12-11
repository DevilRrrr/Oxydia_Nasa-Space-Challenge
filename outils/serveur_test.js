// serveur_test.js — petit serveur de fichiers pour essayer le téléchargement des données sans GitHub.
//   node outils/serveur_test.js --dir=livraison/donnees [--port=8799] [--coupe=N]
// Gère la reprise (en-tête Range). --coupe=N : la première demande de chaque fichier est coupée après N octets,
// pour vérifier que Mars Nav reprend bien un téléchargement interrompu.
"use strict";
const http = require("http"), fs = require("fs"), path = require("path");
const arg = (n, d) => { const a = process.argv.find((x) => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : d; };
const dir = path.resolve(arg("dir", ".")), port = +arg("port", 8799), coupe = +arg("coupe", 0), vus = new Set();

http.createServer((req, res) => {
  const f = path.join(dir, path.basename(decodeURIComponent(new URL(req.url, "http://x").pathname)));
  let st; try { st = fs.statSync(f); } catch { res.writeHead(404); return res.end(); }
  const m = /^bytes=(\d+)-$/.exec(req.headers.range || ""), debut = m ? +m[1] : 0;
  if (debut >= st.size) { res.writeHead(416); return res.end(); }
  res.writeHead(m ? 206 : 200, { "Content-Length": st.size - debut, "Accept-Ranges": "bytes",
    ...(m ? { "Content-Range": `bytes ${debut}-${st.size - 1}/${st.size}` } : {}) });
  const premiere = !vus.has(f); vus.add(f);
  console.log(`${req.method} ${path.basename(f)} depuis ${debut}${coupe && premiere ? ` (coupé après ${coupe} octets)` : ""}`);
  if (coupe && premiere) {
    fs.createReadStream(f, { start: debut, end: Math.min(st.size, debut + coupe) - 1 }).on("end", () => setTimeout(() => res.destroy(), 50)).pipe(res, { end: false });
  } else fs.createReadStream(f, { start: debut }).pipe(res);
}).listen(port, "127.0.0.1", () => console.log(`serveur de test : http://127.0.0.1:${port}/  (${dir})`));
