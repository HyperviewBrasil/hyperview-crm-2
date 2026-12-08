#!/usr/bin/env python3
"""Migração única D1 (HyperCRM 2.0): adiciona clients.deleted_at.

Uso: python3 deploy/d1_migrate_deleted_at.py
Idempotente: se a coluna já existir, o erro 'duplicate column name' é
tratado como sucesso. Executa via Cloudflare API (mesmo mecanismo do
deploy_worker.py: /opt/hatch/bin/cloudflare execute).
"""
import json
import os
import subprocess
import sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEPLOY = os.path.join(BASE, "deploy")
ACCOUNT_ID = "5b78000e3fe10955fc11f191528ad19f"
D1_ID = "bae49c55-b45d-4545-a431-44bfbb4b7819"

SQL = "ALTER TABLE clients ADD COLUMN deleted_at TEXT"


def run_cf(code):
    args = json.dumps({"account_id": ACCOUNT_ID, "code": code})
    r = subprocess.run(
        ["/opt/hatch/bin/cloudflare", "execute", "--arguments-json", args],
        capture_output=True, text=True, timeout=300,
    )
    return r.stdout + r.stderr


def main():
    code = (
        "async () => cloudflare.request({method: \"POST\", "
        f"path: \"/accounts/{ACCOUNT_ID}/d1/database/{D1_ID}/query\", "
        f"body: {{sql: {json.dumps(SQL)}}}, contentType: \"application/json\"}})"
    )
    out = run_cf(code)
    print(out[:2000])
    try:
        env = json.loads(out)
        inner = json.loads(env["content"][0]["text"])
    except Exception:
        print("ERRO: não consegui interpretar a resposta do CLI.", file=sys.stderr)
        return 1
    if inner.get("success") is True:
        print("OK — coluna deleted_at criada (ou já existia na forma esperada).")
        return 0
    errors = inner.get("errors") or []
    msg = json.dumps(errors)
    if "duplicate column" in msg.lower():
        print("OK — coluna deleted_at já existia.")
        return 0
    print("ERRO na migração:", msg, file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
