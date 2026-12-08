"""Tiny local semantic-similarity service for the polish launcher.

Runs under the SlopTotal worker venv (torch + transformers) on 127.0.0.1:8092.
POST /similarity {"a": "...", "b": "..."} -> {"sim": 0.93}
GET  /health -> {"ok": true}
"""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import torch
from transformers import AutoModel, AutoTokenizer

_HERE = os.path.dirname(os.path.abspath(__file__))
# $SLOPTOTAL_SEMANTIC_MODEL (set by gpu_launcher), else <here>/models (portable
# bundle), else the sibling ../Ollama-shared/models of the dual-boot layout.
MODEL_DIR = os.environ.get("SLOPTOTAL_SEMANTIC_MODEL") or next(
    (
        d
        for d in (
            os.path.join(_HERE, "models", "multilingual-minilm"),
            os.path.join(_HERE, "..", "Ollama-shared", "models", "multilingual-minilm"),
        )
        if os.path.isdir(d)
    ),
    os.path.join(_HERE, "models", "multilingual-minilm"),
)
PORT = int(os.environ.get("SLOPTOTAL_SEMANTIC_PORT", "8092"))

_tok = AutoTokenizer.from_pretrained(MODEL_DIR, local_files_only=True)
_model = AutoModel.from_pretrained(MODEL_DIR, local_files_only=True).eval()


@torch.inference_mode()
def embed(texts):
    batch = _tok(texts, padding=True, truncation=True, max_length=384, return_tensors="pt")
    out = _model(**batch).last_hidden_state
    mask = batch["attention_mask"].unsqueeze(-1).to(out.dtype)
    emb = (out * mask).sum(1) / mask.sum(1).clamp(min=1e-6)
    emb = torch.nn.functional.normalize(emb, p=2, dim=1)
    return emb


class Handler(BaseHTTPRequestHandler):
    def _json(self, code, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.startswith("/health"):
            self._json(200, {"ok": True})
        else:
            self._json(404, {"error": "not found"})

    def do_POST(self):
        if not self.path.startswith("/similarity"):
            self._json(404, {"error": "not found"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            req = json.loads(self.rfile.read(length) or b"{}")
            a, b = str(req.get("a", "")), str(req.get("b", ""))
            if not a or not b:
                self._json(400, {"error": "a and b required"})
                return
            emb = embed([a, b])
            sim = float((emb[0] * emb[1]).sum().item())
            self._json(200, {"sim": sim})
        except Exception as exc:  # noqa: BLE001
            self._json(500, {"error": f"{type(exc).__name__}: {exc}"})

    def log_message(self, *args):  # silence stderr access log
        pass


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    server.daemon_threads = True
    print(f"semantic service on 127.0.0.1:{PORT}", flush=True)
    server.serve_forever()
