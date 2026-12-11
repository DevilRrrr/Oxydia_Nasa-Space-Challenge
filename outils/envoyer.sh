#!/usr/bin/env bash
# envoyer.sh — envoie l'installateur et les archives de données dans une Release GitHub (avec la commande gh).
#   bash outils/envoyer.sh <compte>/<depot> <etiquette>
# Peut être relancé : un fichier déjà présent dans la Release avec la bonne taille n'est pas renvoyé.
# La Release doit exister (brouillon ou non) :  gh release create <etiquette> -R <compte>/<depot> --draft ...
set -u
DEPOT="$1"; TAG="$2"
GH="${GH:-gh}"; command -v "$GH" >/dev/null 2>&1 || GH="/c/Program Files/GitHub CLI/gh.exe"
cd "$(dirname "$0")/../livraison" || exit 1
echecs=0
for f in MarsNav-Setup.exe donnees/MarsNav-donnees-*.tar.gz; do
  nom=$(basename "$f"); taille=$(stat -c %s "$f")
  deja=$("$GH" release view "$TAG" -R "$DEPOT" --json assets --jq ".assets[] | select(.name==\"$nom\") | .size" 2>/dev/null)
  if [ "$deja" = "$taille" ]; then echo "$(date +%H:%M:%S)  déjà en ligne : $nom"; continue; fi
  ok=0
  for essai in 1 2 3 4 5; do
    echo "$(date +%H:%M:%S)  envoi de $nom ($((taille / 1000000)) Mo), essai $essai"
    if "$GH" release upload "$TAG" "$f" -R "$DEPOT" --clobber; then ok=1; break; fi
    sleep $((essai * 20))
  done
  if [ $ok = 1 ]; then echo "$(date +%H:%M:%S)  envoyé : $nom"; else echo "$(date +%H:%M:%S)  ÉCHEC : $nom"; echecs=$((echecs + 1)); fi
done
echo "terminé, $echecs échec(s)"
exit $echecs
