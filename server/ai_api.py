"""Lien IA <-> carte : observations de la camera epinglees sur la carte a la position simulee de l'astronaute.
POST /api/astro        {lon, lat}                       <- la carte (nav.js) envoie la position simulee
GET  /api/astro                                         <- l'interface camera (live.py) la lit
POST /api/observation  {kind, pct, mode, lon?, lat?}    <- live.py ; sans lon/lat, on prend la position simulee
GET  /api/observations?after=N                          <- la carte recupere les nouvelles observations
POST /api/observations/clear
kind : "bloc" ou "sable" (alerte : la carte propose un detour), sinon "info".
"""
import threading, time
from flask import Blueprint, jsonify, request

bp = Blueprint("ai", __name__)
_lock = threading.Lock()
_astro = {"lon": None, "lat": None, "t": 0.0}
_obs = []


@bp.route("/api/astro", methods=["GET", "POST"])
def astro():
    with _lock:
        if request.method == "POST":
            d = request.get_json(silent=True) or {}
            try: _astro.update(lon=float(d["lon"]), lat=float(d["lat"]), t=time.time())
            except (KeyError, TypeError, ValueError): return jsonify(ok=False), 400
        return jsonify(ok=_astro["lon"] is not None, **_astro)


@bp.route("/api/observation", methods=["POST"])
def add_observation():
    d = request.get_json(silent=True) or {}
    kind = d.get("kind", "info")
    if kind not in ("bloc", "sable", "info"): kind = "info"
    with _lock:
        lon, lat = d.get("lon"), d.get("lat")
        if lon is None or lat is None: lon, lat = _astro["lon"], _astro["lat"]
        if lon is None: return jsonify(ok=False, error="Position de l'astronaute inconnue : lance la carte."), 409
        o = {"id": len(_obs) + 1, "t": time.time(), "lon": float(lon), "lat": float(lat), "kind": kind,
             "mode": str(d.get("mode", "proche"))[:12], "pct": d.get("pct", {}), "text": str(d.get("text", ""))[:120]}
        _obs.append(o)
    return jsonify(ok=True, id=o["id"])


@bp.route("/api/observations")
def list_observations():
    after = request.args.get("after", 0, type=int)
    with _lock: return jsonify(ok=True, items=[o for o in _obs if o["id"] > after], last=len(_obs))


@bp.route("/api/observations/clear", methods=["POST"])
def clear():
    with _lock: _obs.clear()
    return jsonify(ok=True)
