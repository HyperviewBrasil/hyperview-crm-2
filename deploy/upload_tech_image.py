#!/usr/bin/env python3
"""Sobe a imagem oficial do desenho técnico do HyperTalk para o KV do
HyperCRM 2.0 (chave app/desenho-tecnico-hypertalk.jpg), de onde o gerador
de PDF de propostas a busca em tempo de requisição (rota
GET /api/proposals/:id/pdf). Sem a imagem no KV, o anexo usa o desenho
vetorial de fallback — nunca quebra.

Usa o mesmo POST /upload do Worker que deploy/upload_app.py (zero chamadas
ao CLI Cloudflare, sem cartão de aprovação por arquivo). O Worker só aceita
keys começando com "app/".

Uso (rodar no chat principal, com o Worker já publicado):
  python3 deploy/upload_tech_image.py
"""
import base64
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from upload_app import post_file

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEPLOY = os.path.join(BASE, "deploy")
SRC = os.path.join(os.path.expanduser("~"),
                   "workspace/your_files/template-proposta-crm-2/.src/media/desenho-tecnico-hypertalk.jpg")
KEY = "app/desenho-tecnico-hypertalk.jpg"


def main():
    token_path = os.path.join(DEPLOY, "admin_token.txt")
    if not os.path.exists(token_path):
        print("ERRO: deploy/admin_token.txt não existe — rode deploy/deploy_worker.py "
              "primeiro (ele gera o token).", file=sys.stderr)
        return 1
    if not os.path.exists(SRC):
        print(f"ERRO: imagem não encontrada: {SRC}", file=sys.stderr)
        return 1
    with open(token_path, encoding="utf-8") as fh:
        token = fh.read().strip()
    with open(SRC, "rb") as fh:
        raw = fh.read()
    good, body = post_file(token, KEY, base64.b64encode(raw).decode())
    if good:
        print(f"ok: {KEY} ({len(raw)} bytes -> {body.get('bytes', '?')} bytes no KV)")
        return 0
    print(f"FALHOU: {KEY}: {body}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
