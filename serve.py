"""Serveur statique de Mars Nav (hors ligne) : comme `python3 -m http.server`, mais avec une file d'attente
de connexions plus grande. Le serveur standard (file de 5) coupe des connexions quand la carte demande
des dizaines de tuiles à la fois (ERR_CONNECTION_RESET, trous dans l'image).
  python3 serve.py [--port 8765]   puis   http://localhost:8765/index3d.html
"""
import argparse, functools, http.server, os


class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 512
    daemon_threads = True


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):          # silencieux (des milliers de tuiles)
        pass


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--bind", default="127.0.0.1")
    a = ap.parse_args()
    web = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")
    httpd = Server((a.bind, a.port), functools.partial(Handler, directory=web))
    print(f"Mars Nav : http://localhost:{a.port}/index3d.html   (2D : /nav2d.html)   Ctrl+C pour arrêter")
    httpd.serve_forever()
