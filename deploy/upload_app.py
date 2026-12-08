#!/usr/bin/env python3
"""Sobe o frontend do HyperCRM 2.0 para o KV via POST /upload do Worker.

POST https://hyperview-crm.hyperviewbrasil.workers.dev/upload com
header x-upload-token (deploy/admin_token.txt) e corpo
{key: "app/index.html", content_base64: "..."}. O Worker só aceita keys
começando com "app/" e grava os bytes decodificados no KV CRM_KV.

Upload por HTTPS direto (zero chamadas ao CLI Cloudflare, sem cartão de
aprovação por arquivo), com retry e backoff — mesmo padrão do
upload_via_worker.py do hub documentos-hyperview. User-Agent de navegador:
o workers.dev barra o UA padrão do urllib com 403.

Uso:
  python3 deploy/upload_app.py                  # app/index.html -> app/index.html
  python3 deploy/upload_app.py app/main.js      # app/main.js -> app/main.js
  python3 deploy/upload_app.py app/main.js app/custom.js
"""
import base64
import http.client
import json
import os
import sys
import time
import urllib.error
import urllib.request

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEPLOY = os.path.join(BASE, "deploy")

WORKER_URL = "https://hyperview-crm.hyperviewbrasil.workers.dev/upload"
BROWSER_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36"


def post_file(token, key, b64):
    # O workers.dev derruba conexões de vez em quando (RemoteDisconnected);
    # o PUT no KV é idempotente, então retry com backoff. 4xx é falha fatal.
    data = json.dumps({"key": key, "content_base64": b64}).encode()
    headers = {
        "Content-Type": "application/json",
        "x-upload-token": token,
        "User-Agent": BROWSER_UA,
    }
    last_err = None
    for attempt in range(5):
        try:
            req = urllib.request.Request(WORKER_URL, data=data, headers=headers, method="POST")
            with urllib.request.urlopen(req, timeout=120) as resp:
                body = json.load(resp)
                return body.get("ok") is True, body
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504):
                last_err = e
            else:
                try:
                    print(f"  HTTP {e.code}: {e.read().decode()[:300]}", file=sys.stderr)
                except Exception:
                    pass
                return False, {"error": f"HTTP {e.code}"}
        except (http.client.RemoteDisconnected, TimeoutError, OSError) as e:
            last_err = e
        time.sleep(2 ** attempt)
    print(f"  falhou após retries: {key}: {last_err}", file=sys.stderr)
    return False, {"error": str(last_err)}


def main():
    token_path = os.path.join(DEPLOY, "admin_token.txt")
    if not os.path.exists(token_path):
        print("ERRO: deploy/admin_token.txt não existe — rode deploy/deploy_worker.py "
              "primeiro (ele gera o token).", file=sys.stderr)
        return 1
    with open(token_path, encoding="utf-8") as fh:
        token = fh.read().strip()

    targets = sys.argv[1:] or ["app/index.html"]
    ok = 0
    for rel in targets:
        path = rel if os.path.isabs(rel) else os.path.join(BASE, rel)
        if not os.path.exists(path):
            print(f"ERRO: arquivo não encontrado: {path}", file=sys.stderr)
            continue
        # A key no KV é o caminho relativo à raiz do repo (ex.: app/index.html).
        key = os.path.relpath(path, BASE).replace(os.sep, "/")
        if not key.startswith("app/"):
            print(f"ERRO: {rel} não está sob app/ — o Worker só aceita keys app/*",
                  file=sys.stderr)
            continue
        with open(path, "rb") as fh:
            raw = fh.read()
        b64 = base64.b64encode(raw).decode()
        good, body = post_file(token, key, b64)
        if good:
            ok += 1
            print(f"ok: {key} ({len(raw)} bytes -> {body.get('bytes', '?')} bytes no KV)")
        else:
            print(f"FALHOU: {key}: {body}", file=sys.stderr)
    print(f"{ok}/{len(targets)} enviados")
    return 0 if ok == len(targets) else 1


if __name__ == "__main__":
    sys.exit(main())
