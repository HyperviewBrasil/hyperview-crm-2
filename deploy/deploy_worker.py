#!/usr/bin/env python3
"""Deploy do Worker hyperview-crm (HyperCRM 2.0).

1. Roda deploy/build.py para gerar deploy/worker.js atualizado.
2. Lê deploy/infra.json (D1 hyperview-crm + KV hyperview-crm-assets, criados
   por outro agente) e deploy/admin_token.txt (gera um token hex e salva com
   modo 600 se não existir).
3. PUT do script via CLI Cloudflare como ES MODULE (multipart: metadata +
   worker.js). O binding D1 EXIGE formato module — o PUT simples
   (service-worker) é rejeitado no PATCH de settings (erro 100329).
   Os bindings (D1, KV, ADMIN_TOKEN plain_text) já vão no metadata do PUT,
   então NÃO há PATCH de settings.
4. POST subdomain para habilitar o workers.dev.

NÃO executa o deploy sozinho: o coordenador roda este script depois que
infra + frontend estiverem prontos. Segredos AUTENTIQUE_API_KEY e
ASAAS_API_KEY NÃO são configurados aqui — o coordenador os cria depois
(POST /workers/scripts/<nome>/secrets ou painel Cloudflare).

IMPORTANTE (08/12/2026): o PUT do script SUBSTITUI todos os bindings do
Worker. As primeiras versões deste script enviavam só DB, CRM_KV e
ADMIN_TOKEN no metadata — e cada redeploy APAGAVA as variáveis
ASAAS_API_KEY e AUTENTIQUE_API_KEY que o usuário tinha cadastrado no
painel, quebrando o sync do Asaas ("Asaas não configurado"). Por isso o
deploy agora busca os bindings atuais (GET .../settings) e os preserva no
metadata do PUT; se essa leitura falhar, o deploy é abortado em vez de
apagar variáveis às cegas. Bindings secret_text (sem valor legível na API)
vão no metadata só com nome+tipo, para a API manter o valor existente, e
são conferidos após o deploy.

Uso: python3 deploy/deploy_worker.py
"""
import json
import os
import re
import secrets
import stat
import subprocess
import sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEPLOY = os.path.join(BASE, "deploy")

ACCOUNT_ID_DEFAULT = "5b78000e3fe10955fc11f191528ad19f"
WORKER_NAME_DEFAULT = "hyperview-crm"
COMPATIBILITY_DATE = "2026-12-07"
HEX32 = re.compile(r"^([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$")  # hex 32 ou UUID


def run_cf(code):
    args = json.dumps({"account_id": ACCOUNT_ID, "code": code})
    r = subprocess.run(
        ["/opt/hatch/bin/cloudflare", "execute", "--arguments-json", args],
        capture_output=True, text=True, timeout=600,
    )
    return r.stdout + r.stderr


def api_success(out):
    """Parse do envelope JSON do CLI (texto interno é JSON escapado)."""
    try:
        env = json.loads(out)
        inner = json.loads(env["content"][0]["text"])
        return inner.get("success") is True
    except Exception:
        return '"success": true' in out or '"success":true' in out


def collect_strings(obj, needles):
    """Varre infra.json recursivamente: {chave: valor} onde a chave contém
    um dos needles e o valor é string. O formato exato do infra.json é do
    agente de infra, então a busca é tolerante a nomes/aninhamento."""
    found = {}

    def walk(o):
        if isinstance(o, dict):
            for k, v in o.items():
                lk = str(k).lower()
                if isinstance(v, str) and any(n in lk for n in needles):
                    found[k] = v
                walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)

    walk(obj)
    return found


def pick_id(cands, preferred_keys, label):
    for k in preferred_keys:
        if k in cands and HEX32.match(cands[k]):
            return cands[k]
    for k, v in cands.items():
        if HEX32.match(v):
            return v
    print(f"ERRO: não achei id de {label} em deploy/infra.json "
          f"(chaves vistas: {sorted(cands)}). Esperava um id hexadecimal de 32 chars ou UUID.",
          file=sys.stderr)
    sys.exit(1)


def load_infra():
    path = os.path.join(DEPLOY, "infra.json")
    if not os.path.exists(path):
        print("ERRO: deploy/infra.json não existe ainda — a infra (D1 + KV) "
              "precisa ser criada primeiro pelo agente de infra.", file=sys.stderr)
        sys.exit(1)
    with open(path, encoding="utf-8") as fh:
        infra = json.load(fh)
    global ACCOUNT_ID
    ACCOUNT_ID = infra.get("account_id") or ACCOUNT_ID_DEFAULT
    name = (infra.get("worker_name") or infra.get("name")
            or infra.get("worker") or WORKER_NAME_DEFAULT)
    d1 = pick_id(collect_strings(infra, ["d1", "database"]),
                 ["d1_database_id", "database_id", "d1_id", "d1", "id"], "D1")
    kv = pick_id(collect_strings(infra, ["kv", "namespace"]),
                 ["kv_namespace_id", "namespace_id", "kv_id", "kv", "id"], "KV")
    return name, d1, kv


def load_or_create_admin_token():
    path = os.path.join(DEPLOY, "admin_token.txt")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as fh:
            token = fh.read().strip()
        if token:
            return token
    token = secrets.token_hex(32)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(token + "\n")
    os.chmod(path, 0o600)
    print("admin_token.txt gerado (modo 600). Guarde-o: é o token de /admin/* e /upload.")
    return token


def fetch_current_bindings(name):
    """Lê os bindings atuais do Worker (GET .../settings). Aborta o deploy
    se a leitura falhar: sem essa lista, o PUT apagaria variáveis do painel
    às cegas (incidente 08/12/2026 — ASAAS/AUTENTIQUE apagadas)."""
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
        return inner.get("result", {}).get("bindings") or []
    except SystemExit:
        raise
    except Exception as e:
        print("ERRO: não consegui ler os bindings atuais do Worker "
              f"({e}). Deploy abortado para não apagar variáveis do painel.",
              file=sys.stderr)
        sys.exit(1)


def main():
    global ACCOUNT_ID
    ACCOUNT_ID = ACCOUNT_ID_DEFAULT

    # 0. Build atualizado (falha aqui se worker_src.js / módulos estiverem ruins).
    r = subprocess.run([sys.executable, os.path.join(DEPLOY, "build.py")],
                       capture_output=True, text=True)
    print(r.stdout, end="")
    if r.returncode != 0:
        print(r.stderr, file=sys.stderr)
        return 1

    name, d1_id, kv_id = load_infra()
    admin_token = load_or_create_admin_token()
    with open(os.path.join(DEPLOY, "worker.js"), encoding="utf-8") as fh:
        worker_js = fh.read()
    print(f"Deploy: worker={name} account={ACCOUNT_ID} d1={d1_id} kv={kv_id}")
    print(f"worker.js: {len(worker_js.encode('utf-8'))} bytes")

    # 1. Upload do script como ES MODULE (multipart: metadata + worker.js).
    #    D1 exige formato module; bindings já vão no metadata (sem PATCH).
    #    O PUT substitui TODOS os bindings: preservar os que já existem no
    #    Worker (ex.: ASAAS_API_KEY e AUTENTIQUE_API_KEY cadastrados no
    #    painel), senão o redeploy os apaga (incidente 08/12/2026).
    managed = {"DB", "CRM_KV", "ADMIN_TOKEN"}
    current = fetch_current_bindings(name)
    preserved = []
    for b in current:
        if b.get("name") in managed:
            continue
        if b.get("type") == "secret_text":
            # Sem valor legível na API: envia só nome+tipo para a API manter
            # o valor existente; conferido após o deploy.
            preserved.append({"name": b["name"], "type": "secret_text"})
            print(f"  preservando secret (valor mantido pela API): {b['name']}")
        else:
            preserved.append(b)
            print(f"  preservando binding: {b.get('name')} ({b.get('type')})")
    metadata = {
        "main_module": "worker.js",
        "compatibility_date": COMPATIBILITY_DATE,
        "bindings": [
            {"name": "DB", "type": "d1", "database_id": d1_id},
            {"name": "CRM_KV", "type": "kv_namespace", "namespace_id": kv_id},
            {"name": "ADMIN_TOKEN", "type": "plain_text", "text": admin_token},
        ] + preserved,
    }
    # O código vai embutido no snippet como template literal (crases), não
    # como string JSON: aspas e quebras de linha não precisam ser escapadas
    # dentro de crases, o que economiza ~8 KiB de argv. O CLI tem teto de
    # 128 KiB por argumento; com string JSON o deploy estourou o teto
    # (E2BIG) quando o Worker passou de ~115 KiB. O código não contém
    # crases nem ${, mas escapa-se \ e ` e ${ por segurança.
    tpl = worker_js.replace("\\", "\\\\").replace("`", "\\`").replace("${", "\\${")
    code = (
        "async () => { const fd = new FormData(); "
        f"fd.append('metadata', {json.dumps(json.dumps(metadata))}); "
        f"fd.append('worker.js', new File([`{tpl}`], 'worker.js', {{type: 'application/javascript+module'}})); "
        "return cloudflare.request({method: \"PUT\", "
        f"path: \"/accounts/{ACCOUNT_ID}/workers/scripts/{name}\", body: fd}}); }}"
    )
    out = run_cf(code)
    print("upload module:", api_success(out), out[:400])
    if not api_success(out):
        print(out[:2000], file=sys.stderr)
        return 1

    # 2. Habilitar workers.dev (scripts via API nascem com ele desabilitado).
    code = (
        "async () => cloudflare.request({method: \"POST\", "
        f"path: \"/accounts/{ACCOUNT_ID}/workers/scripts/{name}/subdomain\", "
        "body: {enabled: true}, contentType: \"application/json\"})"
    )
    out = run_cf(code)
    print("subdomain:", api_success(out), out[:400])
    if not api_success(out):
        print(out[:2000], file=sys.stderr)
        return 1

    # 3. Conferir que os bindings preservados sobreviveram ao deploy.
    after = fetch_current_bindings(name)
    after_names = {b.get("name") for b in after}
    expected = {"DB", "CRM_KV", "ADMIN_TOKEN"} | {b.get("name") for b in preserved}
    missing = expected - after_names
    if missing:
        print(f"ERRO: bindings sumiram no deploy: {sorted(missing)} — recadastre-os no painel Cloudflare.",
              file=sys.stderr)
        return 1
    print(f"bindings verificadas: {sorted(after_names)}")

    print(f"PUBLIC URL: https://{name}.hyperviewbrasil.workers.dev/")
    print("Próximos passos (coordenador): configurar os secrets AUTENTIQUE_API_KEY "
          "e ASAAS_API_KEY e as senhas em settings (user_daniel_password / "
          "user_natan_password, sha256 hex) antes do primeiro login.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
