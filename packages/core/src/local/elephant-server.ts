/**
 * Serveur Elephant local pour Monolith, à lancer sur une machine Linux (ou WSL) avec une carte NVIDIA,
 * après l'installation du runtime officiel de Baseten. Il expose POST /v1/systemone au même format que
 * l'API Baseten (model, state, questions → answers), et GET /health.
 *
 * Le runtime officiel n'offre qu'une API Python (DecisionEngine) : ce script l'enveloppe. Non testé ici
 * faute de carte NVIDIA : le format de la réponse est ramené à des dictionnaires quel que soit le type.
 */
export const ELEPHANT_SERVER_FILE = 'monolith-elephant-server.py';

export const ELEPHANT_SERVER_PY = `#!/usr/bin/env python3
# Serveur Elephant local pour Monolith Harness : POST /v1/systemone (même format que l'API Baseten).
#
# Installation (Linux ou WSL, carte NVIDIA avec CUDA, environ 19 Go de poids) :
#   hf download baselabs/elephant-1 --local-dir elephant-1 && bash elephant-1/setup.sh
# Lancement :
#   python3 monolith-elephant-server.py --model ./elephant-1 --port 8765
# Puis dans Monolith : Réglages > Fonctions IA > Modèle de décision > Serveur Elephant local,
# adresse http://<machine>:8765 (127.0.0.1 si le serveur tourne sur le même poste ou dans WSL).
import argparse, json, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

parser = argparse.ArgumentParser(description='Serveur Elephant local pour Monolith')
parser.add_argument('--model', default='baselabs/elephant-1', help='dossier des poids ou dépôt Hugging Face')
parser.add_argument('--device', default='cuda:0')
parser.add_argument('--host', default='127.0.0.1', help='0.0.0.0 pour accepter les autres postes du réseau')
parser.add_argument('--port', type=int, default=8765)
args = parser.parse_args()

from qev.engine import DecisionEngine
from qev.schema import SystemOneRequest

print(f'Chargement de {args.model} sur {args.device}…', flush=True)
engine = DecisionEngine(args.model, device=args.device)
lock = threading.Lock()


def plain(value):
    """Réponse du moteur ramenée à des types JSON (objets pydantic, dataclasses, dictionnaires)."""
    if hasattr(value, 'model_dump'):
        return plain(value.model_dump())
    if hasattr(value, 'dict') and callable(value.dict):
        return plain(value.dict())
    if hasattr(value, '__dataclass_fields__'):
        return {k: plain(getattr(value, k)) for k in value.__dataclass_fields__}
    if isinstance(value, dict):
        return {str(k): plain(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [plain(v) for v in value]
    if hasattr(value, 'item'):
        return value.item()
    return value


class Handler(BaseHTTPRequestHandler):
    def reply(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('content-type', 'application/json; charset=utf-8')
        self.send_header('content-length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.rstrip('/') == '/health':
            return self.reply(200, {'ok': True, 'model': args.model})
        self.reply(404, {'error': 'not found'})

    def do_POST(self):
        if self.path.rstrip('/') != '/v1/systemone':
            return self.reply(404, {'error': 'not found'})
        try:
            length = int(self.headers.get('content-length') or 0)
            if length > 8 * 1024 * 1024:
                return self.reply(413, {'error': 'request too large'})
            request = json.loads(self.rfile.read(length) or b'{}')
            started = time.time()
            with lock:
                response, _ = engine.decide(SystemOneRequest(state=request.get('state'), questions=request.get('questions') or {}))
            answers = plain(getattr(response, 'answers', response))
            self.reply(200, {'model': 'elephant-1', 'answers': answers, 'usage': {'input_tokens': None, 'output_tokens': len(answers)}, 'latency_ms': round((time.time() - started) * 1000)})
        except Exception as error:
            self.reply(400, {'error': str(error)[:500]})

    def log_message(self, fmt, *values):
        sys.stderr.write('%s - %s\\n' % (self.address_string(), fmt % values))


print(f'Elephant prêt : http://{args.host}:{args.port}/v1/systemone', flush=True)
ThreadingHTTPServer((args.host, args.port), Handler).serve_forever()
`;
