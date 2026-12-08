#!/usr/bin/env python3
"""Deploy do receptor de webhook da Evolution API (t4_SP).

1. Cria o KV namespace `evolution-webhook-events` (se ainda não existir)
   e salva o id em deploy/evolution_kv_id.txt.
2. PUT do worker `evolution-webhook` como ES MODULE, com binding KV
   EVENTS -> namespace criado.
3. POST subdomain para garantir o workers.dev habilitado.
4. Verifica as settings após o deploy.

Uso: python3 deploy/deploy_evolution_webhook.py
"""
import json
import os
import subprocess
import sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEPLOY = os.path.join(BASE, "deploy")
ACCOUNT_ID = "5b78000e3fe10955fc11f191528ad19f"
WORKER_NAME = "evolution-webhook"
KV_TITLE = "evolution-webhook-events"
KV_ID_FILE = os.path.join(DEPLOY, "evolution_kv_id.txt")
COMPATIBILITY_DATE = "2026-12-07"


def run_cf(code):
    args = json.dumps({"account_id": ACCOUNT_ID, "code": code})
    r = subprocess.run(
        ["/opt/hatch/bin/cloudflare", "execute", "--arguments-json", args],
        capture_output=True, text=True, timeout=600,
    )
    return r.stdout + r.stderr


def parse_inner(out):
    env = json.loads(out)
    return json.loads(env["content"][0]["text"])


def api_success(out):
    try:
        return parse_inner(out).get("success") is True
    except Exception:
        return '"success": true' in out or '"success":true' in out


def create_kv():
    if os.path.exists(KV_ID_FILE):
        with open(KV_ID_FILE, encoding="utf-8") as fh:
            kv_id = fh.read().strip()
        if kv_id:
            print(f"KV existente (salvo): {kv_id}")
            return kv_id
    code = (
        "async () => cloudflare.request({method: \"POST\", "
        f"path: \"/accounts/{ACCOUNT_ID}/storage/kv/namespaces\", "
        f"body: {{title: {json.dumps(KV_TITLE)}}}, contentType: \"application/json\"}})"
    )
    out = run_cf(code)
    if not api_success(out):
        print("ERRO ao criar KV namespace:", out[:2000], file=sys.stderr)
        sys.exit(1)
    kv_id = parse_inner(out)["result"]["id"]
    with open(KV_ID_FILE, "w", encoding="utf-8") as fh:
        fh.write(kv_id + "\n")
    print(f"KV namespace criado: {KV_TITLE} = {kv_id}")
    return kv_id


def fetch_current_settings(name):
    code = (
        "async () => cloudflare.request({method: \"GET\", "
        f"path: \"/accounts/{ACCOUNT_ID}/workers/scripts/{name}/settings\"}})"
    )
    out = run_cf(code)
    try:
        inner = parse_inner(out)
        if inner.get("success") is not True:
            raise ValueError(inner.get("errors"))
        return inner.get("result", {}) or {}
    except SystemExit:
        raise
    except Exception as e:
        print(f"ERRO: não consegui ler as settings de {name} ({e}). "
              "Deploy abortado para não apagar variáveis do painel.",
              file=sys.stderr)
        sys.exit(1)


def put_script(name, worker_js, bindings):
    metadata = {
        "main_module": "worker.js",
        "compatibility_date": COMPATIBILITY_DATE,
        "bindings": bindings,
    }
    code = (
        "async () => { const fd = new FormData(); "
        f"fd.append('metadata', {json.dumps(json.dumps(metadata))}); "
        f"fd.append('worker.js', new File([{json.dumps(worker_js)}], 'worker.js', {{type: 'application/javascript+module'}})); "
        "return cloudflare.request({method: \"PUT\", "
        f"path: \"/accounts/{ACCOUNT_ID}/workers/scripts/{name}\", body: fd}}); }}"
    )
    out = run_cf(code)
    print(f"upload {name}:", api_success(out), out[:300])
    if not api_success(out):
        print(out[:2000], file=sys.stderr)
        return False
    code = (
        "async () => cloudflare.request({method: \"POST\", "
        f"path: \"/accounts/{ACCOUNT_ID}/workers/scripts/{name}/subdomain\", "
        "body: {enabled: true}, contentType: \"application/json\"})"
    )
    out = run_cf(code)
    print(f"subdomain {name}:", api_success(out), out[:300])
    return api_success(out)


def main():
    kv_id = create_kv()
    with open(os.path.join(BASE, "evolution-webhook.js"), encoding="utf-8") as fh:
        worker_js = fh.read()
    print(f"Deploy: worker={WORKER_NAME} ({len(worker_js.encode('utf-8'))} bytes) kv={kv_id}")
    settings = fetch_current_settings(WORKER_NAME)
    bindings = []
    for b in settings.get("bindings") or []:
        if b.get("name") == "EVENTS":
            continue
        bindings.append(b)
        print(f"  preservando binding: {b.get('name')} ({b.get('type')})")
    bindings.append({"name": "EVENTS", "type": "kv_namespace", "namespace_id": kv_id})
    if not put_script(WORKER_NAME, worker_js, bindings):
        return 1
    after = fetch_current_settings(WORKER_NAME)
    after_names = {b.get("name") for b in after.get("bindings") or []}
    if "EVENTS" not in after_names:
        print(f"ERRO: binding EVENTS ausente após deploy: {sorted(after_names)}",
              file=sys.stderr)
        return 1
    print(f"bindings verificadas {WORKER_NAME}: {sorted(after_names)}")
    print(f"PUBLIC URL: https://{WORKER_NAME}.hyperviewbrasil.workers.dev/")
    return 0


if __name__ == "__main__":
    sys.exit(main())
