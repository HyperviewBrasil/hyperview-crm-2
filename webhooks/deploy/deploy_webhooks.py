#!/usr/bin/env python3
"""Deploy dos receptores de webhook (asaas-webhook, autentique-webhook) com
repasso em tempo real para o HyperCRM 2.0.

1. Gera (uma vez) o segredo compartilhado WEBHOOK_SECRET e salva em
   deploy/webhook_secret.txt (modo 600). O valor nunca é impresso.
2. PUT de cada receptor como ES MODULE, preservando os bindings atuais
   (KV EVENTS) lidos via GET .../settings — o PUT substitui todos os
   bindings, e mandar só o KV apagaria o segredo (mesmo incidente do CRM
   em 08/12/2026, quando redeploys apagaram ASAAS/AUTENTIQUE).
3. PATCH nas settings do hyperview-crm para incluir WEBHOOK_SECRET,
   preservando todos os bindings atuais (o deploy do CRM preserva
   variáveis não gerenciadas nos redeploys seguintes).
4. POST subdomain para garantir o workers.dev habilitado.

Uso: python3 deploy/deploy_webhooks.py
"""
import json
import os
import secrets
import subprocess
import sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEPLOY = os.path.join(BASE, "deploy")
ACCOUNT_ID = "5b78000e3fe10955fc11f191528ad19f"
CRM_WORKER = "hyperview-crm"
CRM_SERVICE_BINDING = {"name": "CRM", "type": "service", "service": CRM_WORKER}
COMPATIBILITY_DATE = "2026-12-07"
RECEIVERS = {
    "autentique-webhook": os.path.join(BASE, "autentique-webhook.js"),
    "asaas-webhook": os.path.join(BASE, "asaas-webhook.js"),
}


def run_cf(code):
    args = json.dumps({"account_id": ACCOUNT_ID, "code": code})
    r = subprocess.run(
        ["/opt/hatch/bin/cloudflare", "execute", "--arguments-json", args],
        capture_output=True, text=True, timeout=600,
    )
    return r.stdout + r.stderr


def api_success(out):
    try:
        env = json.loads(out)
        inner = json.loads(env["content"][0]["text"])
        return inner.get("success") is True
    except Exception:
        return '"success": true' in out or '"success":true' in out


def fetch_current_settings(name):
    """Lê settings atuais do Worker. Aborta se falhar: sem essa lista, o
    PUT/PATCH apagaria variáveis do painel às cegas."""
    code = (
        "async () => cloudflare.request({method: \"GET\", "
        f"path: \"/accounts/{ACCOUNT_ID}/workers/scripts/{name}/settings\"}})"
    )
    out = run_cf(code)
    try:
        env = json.loads(out)
        inner = json.loads(env["content"][0]["text"])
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


def preserved_bindings(settings):
    """Bindings atuais no formato do metadata, sem o segredo (que será
    recolocado com o valor novo). secret_text vai só com nome+tipo para a
    API manter o valor existente."""
    out = []
    for b in settings.get("bindings") or []:
        if b.get("name") == "WEBHOOK_SECRET":
            continue
        if b.get("type") == "secret_text":
            out.append({"name": b["name"], "type": "secret_text"})
            print(f"  preservando secret (valor mantido pela API): {b['name']}")
        else:
            out.append(b)
            print(f"  preservando binding: {b.get('name')} ({b.get('type')})")
    return out


def load_or_create_secret():
    path = os.path.join(DEPLOY, "webhook_secret.txt")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as fh:
            secret = fh.read().strip()
        if secret:
            return secret
    secret = secrets.token_hex(32)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(secret + "\n")
    os.chmod(path, 0o600)
    print("webhook_secret.txt gerado (modo 600). Não compartilhe o valor.")
    return secret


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


def patch_settings(name, bindings, compatibility_date):
    settings = {"bindings": bindings, "compatibility_date": compatibility_date}
    code = (
        "async () => { const fd = new FormData(); "
        f"fd.append('settings', {json.dumps(json.dumps(settings))}); "
        "return cloudflare.request({method: \"PATCH\", "
        f"path: \"/accounts/{ACCOUNT_ID}/workers/scripts/{name}/settings\", body: fd}}); }}"
    )
    out = run_cf(code)
    print(f"settings patch {name}:", api_success(out), out[:300])
    if not api_success(out):
        print(out[:2000], file=sys.stderr)
        return False
    return True


def main():
    secret = load_or_create_secret()
    secret_binding = {"name": "WEBHOOK_SECRET", "type": "plain_text", "text": secret}

    for name, path in RECEIVERS.items():
        with open(path, encoding="utf-8") as fh:
            worker_js = fh.read()
        print(f"Deploy: worker={name} ({len(worker_js.encode('utf-8'))} bytes)")
        settings = fetch_current_settings(name)
        bindings = preserved_bindings(settings) + [secret_binding]
        # Service binding para o CRM: fetch de um Worker para o workers.dev
        # de outro Worker da mesma conta devolve 404/1042 — o caminho
        # oficial para o repasse em tempo real é o service binding.
        if not any(b.get("name") == "CRM" for b in bindings):
            bindings.append(CRM_SERVICE_BINDING)
            print("  adicionando service binding: CRM -> hyperview-crm")
        if not put_script(name, worker_js, bindings):
            return 1
        after = fetch_current_settings(name)
        after_names = {b.get("name") for b in after.get("bindings") or []}
        if "WEBHOOK_SECRET" not in after_names or "EVENTS" not in after_names or "CRM" not in after_names:
            print(f"ERRO: bindings de {name} incompletas após deploy: {sorted(after_names)}",
                  file=sys.stderr)
            return 1
        print(f"bindings verificadas {name}: {sorted(after_names)}")
        print(f"PUBLIC URL: https://{name}.hyperviewbrasil.workers.dev/")

    # Segredo também no Worker do CRM (endpoint /api/webhooks/*).
    print(f"Adicionando WEBHOOK_SECRET ao Worker {CRM_WORKER}...")
    settings = fetch_current_settings(CRM_WORKER)
    bindings = preserved_bindings(settings) + [secret_binding]
    compat = settings.get("compatibility_date") or COMPATIBILITY_DATE
    if not patch_settings(CRM_WORKER, bindings, compat):
        return 1
    after = fetch_current_settings(CRM_WORKER)
    after_names = {b.get("name") for b in after.get("bindings") or []}
    if "WEBHOOK_SECRET" not in after_names:
        print("ERRO: WEBHOOK_SECRET não aparece nas settings do CRM após patch.",
              file=sys.stderr)
        return 1
    print(f"bindings verificadas {CRM_WORKER}: {sorted(after_names)}")
    print("OK — receptores repassando eventos ao CRM em tempo real.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
