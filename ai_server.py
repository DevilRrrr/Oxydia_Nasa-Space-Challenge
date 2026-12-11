"""Serveur d'observations IA pour Mars Nav (hors ligne), port 5050 par defaut.
Reprend tel quel le Blueprint de ~/mars_app/ai_api.py (copie dans server/ai_api.py) et ajoute le CORS,
pour que la carte servie sur http://localhost:8765 puisse l'interroger.
  python3 ai_server.py [--port 5050]
Test : curl -X POST localhost:5050/api/observation -H 'Content-Type: application/json' \
            -d '{"kind":"bloc","lon":77.40,"lat":18.45}'
"""
import argparse, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "server"))
from flask import Flask, request
from ai_api import bp

app = Flask(__name__)
app.register_blueprint(bp)


@app.after_request
def cors(resp):
    resp.headers["Access-Control-Allow-Origin"] = request.headers.get("Origin", "*")
    resp.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type"
    resp.headers["Cache-Control"] = "no-store"
    return resp


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=5050)
    ap.add_argument("--host", default="0.0.0.0")
    a = ap.parse_args()
    app.run(host=a.host, port=a.port, threaded=True)
