#!/usr/bin/env python3
"""Adiciona os eventos de cliente (CUSTOMER_*) às assinaturas de webhook do
Asaas (produção e sandbox) do HyperCRM 2.0, preservando os eventos atuais.

Uso: python3 deploy/update_asaas_webhook_events.py [--dry-run]

O PUT do Asaas é atualização parcial (campos omitidos são preservados —
ex.: o authToken do webhook NÃO é tocado). O script lê a lista atual via
GET e reenvia tudo + os 4 novos. Se algum evento novo for inválido, a API
rejeita o PUT e nada muda.
"""
import json
import sys
import urllib.error
import urllib.request

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

NEW_EVENTS = ["CUSTOMER_CREATED", "CUSTOMER_UPDATED", "CUSTOMER_DELETED", "CUSTOMER_RESTORED"]
TARGETS = [
    ("produção", "https://api.asaas.com/v3", "custom.asaas", "api.asaas.com",
     "b841d83b-27c0-49eb-ab44-4bde13c5a944"),
    ("sandbox", "https://api-sandbox.asaas.com/v3", "custom.asaas-sandbox", "api-sandbox.asaas.com",
     "c3c3cbcf-1547-4f86-b180-09b0e10d0c49"),
]


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused, verify the endpoint")


def req(base, surrogate, host, method, path, payload=None):
    url = base + path
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    r = urllib.request.Request(url, data=data,
                               headers={"Content-Type": "application/json", "User-Agent": "Muse"},
                               method=method)
    add_surrogate_to_request(r, surrogate, allowed_hosts=[host])
    opener = urllib.request.build_opener(urllib.request.ProxyHandler(), NoRedirect())
    try:
        with opener.open(r, timeout=30) as resp:
            return read_json_response(resp)
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        print(json.dumps({"error": f"HTTP {e.code}", "body": body}), file=sys.stderr)
        sys.exit(1)


def main():
    dry = "--dry-run" in sys.argv
    for label, base, surrogate, host, wid in TARGETS:
        cur = req(base, surrogate, host, "GET", f"/webhooks/{wid}")
        events = list(cur.get("events") or [])
        print(f"[{label}] {cur.get('name')} ({wid}): {len(events)} eventos; "
              f"CUSTOMER: {[e for e in events if 'CUSTOMER' in e]}")
        missing = [e for e in NEW_EVENTS if e not in events]
        if not missing:
            print(f"[{label}] já tem os 4 eventos de cliente — nada a fazer.")
            continue
        if dry:
            print(f"[{label}] DRY-RUN: PUT adicionaria {missing} (total {len(events) + len(missing)})")
            continue
        upd = req(base, surrogate, host, "PUT", f"/webhooks/{wid}",
                  {"events": events + missing})
        got = [e for e in (upd.get("events") or []) if "CUSTOMER" in e]
        print(f"[{label}] atualizado: {len(upd.get('events') or [])} eventos; CUSTOMER: {got}")
        if sorted(got) != sorted(NEW_EVENTS):
            print(f"[{label}] ERRO: eventos de cliente não confirmados após o PUT.",
                  file=sys.stderr)
            sys.exit(1)
    print("OK — assinaturas de webhook com eventos de cliente.")


if __name__ == "__main__":
    main()
