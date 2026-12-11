# Mars Nav

Carte de navigation de Mars, hors ligne, en 3D et en 2D. Le logiciel affiche le relief réel de la planète
(données NASA et ESA), mesure l'altitude et la pente sous le curseur, et calcule un itinéraire à pied ou en rover
qui évite les pentes dangereuses et les obstacles signalés par une caméra.

## Installer (Windows 64 bits)

1. Télécharger `MarsNav-Setup.exe` depuis la page **Releases** de ce dépôt et le lancer.
   Windows peut afficher un avertissement « éditeur inconnu » : l'installateur n'est pas signé.
2. Au premier lancement, Mars Nav propose de télécharger la carte : environ 15 Go, 22 Go de place à prévoir.
   Le téléchargement peut être interrompu, il reprend où il s'était arrêté.
3. Ensuite, tout fonctionne sans Internet.

La carte s'installe dans `%LOCALAPPDATA%\MarsNav\web`. Un autre dossier peut être choisi au premier lancement.

## Utiliser

| Touche | Action |
|---|---|
| F1 | Vue 3D (relief) |
| F2 | Vue 2D (plan) |
| F5 | Recharger |
| F11 | Plein écran |

- **Destinations** : huit sites (Jezero, Gale, Melas Chasma, Deuteronilus Mensae, Mawrth Vallis, Oxia Planum,
  Eberswalde, Nili Fossae), avec la qualité du relief et de l'image de chacun.
- **Couches** : ombrage, pentes, courbes de niveau, pentes dangereuses (jaune 15 à 20°, orange 20 à 25°, rouge au-delà).
- **Itinéraire** : un clic pour le départ, un clic pour l'arrivée. Trois profils (direct, équilibré, prudent) et un
  plafond de pente de 25° à pied ou 15° en rover. Si aucun chemin ne passe sous le plafond, le logiciel le dit.
- **Observations de l'IA** : une interface sur le port 5050 reçoit les observations d'une caméra (`bloc`, `sable`,
  `info`). Un bloc devient un obstacle et l'itinéraire est recalculé.

## Contenu du dépôt

| Dossier ou fichier | Rôle |
|---|---|
| `MarsNav-win32-x64/resources/app/` | Sources de l'application Electron : `main.js` (fenêtre, menus, serveur interne, observations IA), `donnees.js` et `donnees.json` (téléchargement de la carte) |
| `web/` | Pages de la carte (`index3d.html`, `nav2d.html`), scripts (`lib/`) et métadonnées (`data/`) |
| `serve.py` | Sert `web/` sur le port 8765 pour ouvrir la carte dans un navigateur |
| `ai_server.py`, `server/ai_api.py` | La même interface d'observations en Flask, hors du logiciel |
| `outils/` | Fabrication d'une livraison : archives de données, installateur, serveur d'essai |

Les tuiles (`web/tiles2d/`, `web/tiles3d/`) et les binaires Electron ne sont pas dans le dépôt : ils sont dans la
Release. Les fichiers `*.fr` sont l'ancienne version française de l'interface, conservée telle quelle.
`mars-atlas.html`, `mars-map.zip` et `Projet_info` sont les premiers fichiers du projet, antérieurs à Mars Nav.

## Lancer depuis les sources

```
cd MarsNav-win32-x64/resources/app
npm install
npm start
```

Le logiciel cherche les données dans cet ordre : `--data=<dossier>`, la variable `MARS_DATA`, le dossier choisi
précédemment, le dossier d'installation par défaut, puis un dossier `web` à côté de l'exécutable ou du dépôt.
Sans les tuiles, il propose de les télécharger.

Autres options : `--url=http://hote:port` affiche la carte servie par un autre ordinateur, `--no-ai` désactive
l'interface d'observations, `--selftest --out=essai` fait un contrôle automatique (`essai.json`, `essai.png`).

## Récupérer la carte à la main

Les archives `MarsNav-donnees-NN.tar.gz` de la Release s'extraient l'une après l'autre dans un même dossier `web` :

```
mkdir web
tar -xzf MarsNav-donnees-01.tar.gz -C web
tar -xzf MarsNav-donnees-02.tar.gz -C web
...
```

Puis : `MarsNav --data=CHEMIN/vers/web`.

## Publier une nouvelle livraison

```
node outils/empaqueter.js --base=https://github.com/<compte>/<depot>/releases/download/<etiquette>/
node outils/empaqueter.js --verifier
copy livraison\donnees\donnees.json MarsNav-win32-x64\resources\app\donnees.json
"%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe" outils\MarsNav.iss
```

Puis créer la Release `<etiquette>` et y envoyer `livraison\MarsNav-Setup.exe` et les archives de
`livraison\donnees\` : `bash outils/envoyer.sh <compte>/<depot> <etiquette>` (peut être relancé après une coupure).
`donnees.json` contient la taille et l'empreinte SHA-256 de chaque archive : le logiciel refuse une archive qui ne
correspond pas.

Pour essayer le téléchargement sans GitHub :

```
node outils/serveur_test.js --dir=livraison/donnees --coupe=3000000
MarsNav --data-url=http://127.0.0.1:8799/ --data-dest=C:\essai\web
```

## Données et crédits

- Images : Viking, THEMIS (NASA/JPL/ASU), CTX (NASA/JPL/MSSS, The Murray Lab), recalées sur le relief.
- Relief : HiRISE et CTX (NASA/JPL/UArizona, USGS), HRSC/MOLA (ESA/DLR/FU Berlin, NASA).
- Cartographie : MapLibre GL JS et Leaflet, embarqués dans `web/lib/`.

La position de l'astronaute est simulée ; la carte et le relief sont des données réelles.
