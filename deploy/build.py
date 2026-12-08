#!/usr/bin/env python3
"""Monta deploy/worker.js para o HyperCRM 2.0.

Insere lib/pdf.js e lib/autentique.js nos marcadores de deploy/worker_src.js
(// __PDF_MODULE__ e // __AUTENTIQUE_MODULE__) e grava deploy/worker.js.

Se um módulo lib/ ainda não existir (outro agente o entrega em paralelo),
o marcador é substituído por um stub cujas funções lançam um erro claro em
runtime — o build não falha, mas o endpoint que depende do módulo responde
500 explicando que o módulo não foi incluído.

Os módulos lib/ devem ser scripts simples (sem import/export); linhas de
export são removidas com aviso, porque o worker final é um único arquivo
concatenado em sintaxe ES module.

Verificações: tamanho final < 120 KiB (alvo < 100 KiB, teto do argv do CLI
Cloudflare é 128 KiB) e `node --check` na sintaxe, se node existir.

Uso: python3 deploy/build.py
"""
import os
import re
import shutil
import subprocess
import sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEPLOY = os.path.join(BASE, "deploy")
LIB = os.path.join(BASE, "lib")

MAX_BYTES = 120 * 1024
TARGET_BYTES = 100 * 1024

PDF_STUB = """// STUB: lib/pdf.js ausente no build — gere o módulo e rode build.py novamente.
function generateContractPDF() { throw new Error("Módulo PDF não incluído no build — lib/pdf.js ausente no build."); }
function contractPreviewHtml() { throw new Error("Módulo PDF não incluído no build — lib/pdf.js ausente no build."); }"""

AUTENTIQUE_STUB = """// STUB: lib/autentique.js ausente no build — gere o módulo e rode build.py novamente.
async function autentiqueCreateDocument() { throw new Error("Módulo Autentique não incluído no build — lib/autentique.js ausente no build."); }
async function autentiqueGetStatus() { throw new Error("Módulo Autentique não incluído no build — lib/autentique.js ausente no build."); }"""


def strip_exports(src, name):
    """Remove sintaxe ESM de um módulo lib/ (o worker final é concatenado)."""
    out = []
    for line in src.splitlines():
        s = line.strip()
        if re.match(r"^export\s*\{[^}]*\}\s*;?\s*$", s):
            print(f"  aviso: removida linha de export em {name}: {s[:80]}")
            continue
        line = re.sub(r"^(\s*)export\s+default\s+", r"\1", line)
        line = re.sub(r"^(\s*)export\s+", r"\1", line)
        out.append(line)
    return "\n".join(out)


def strip_line_comments(src):
    """Remove comentários que ocupam uma linha inteira (`// ...` e blocos
    `/* ... */` iniciados no começo da linha) do worker final, e descarta
    a indentação no início de cada linha de código.

    Motivo: o Worker está perto do teto de 128 KiB do argv do CLI
    Cloudflare; comentários de linha inteira são ~9,6 KiB e a indentação
    ~7 KiB, e nenhum dos dois afeta o comportamento. Regras conservadoras,
    só para não quebrar nada:
      - só remove comentários `//` quando eles são a primeira coisa
        não-branca da linha (comentários no fim de uma linha de código
        ficam — um `//` pode aparecer dentro de um regex);
      - blocos `/* ... */` são removidos em qualquer posição: em JS
        válido, `/*` fora de string é sempre início de comentário (um
        regex não pode começar com `/*` sem escape); no meio da linha
        vira um espaço, para não colar os tokens vizinhos;
      - a indentação só é descartada em estado "code", isto é, fora de
        strings e de template literals (o rastreador de estado abaixo
        garante isso); espaço no meio da linha é preservado;
    Linhas removidas viram linhas vazias, para preservar os números de
    linha do fonte original.
    """
    out = []
    i, n = 0, len(src)
    line_start = True  # só espaços/tabs desde a última quebra de linha
    # Pilha de estados: cada item é ("code"|"tpl", depth) — "tpl" é um
    # template literal; dentro de ${...} volta-se a "code".
    stack = [("code", 0)]
    while i < n:
        ch = src[i]
        state = stack[-1][0]
        if state == "code":
            if ch == "\\":
                # Barra fora de string só aparece em regex (ex.: /\"/g) — copia
                # o par escapado para que a aspa não seja lida como string.
                out.append(ch); i += 1
                if i < n:
                    out.append(src[i]); i += 1
                line_start = False
            elif ch == "'":
                stack.append(("sq", 0)); out.append(ch); i += 1; line_start = False
            elif ch == '"':
                stack.append(("dq", 0)); out.append(ch); i += 1; line_start = False
            elif ch == "`":
                stack.append(("tpl", 0)); out.append(ch); i += 1; line_start = False
            elif ch == "{":
                stack[-1] = ("code", stack[-1][1] + 1); out.append(ch); i += 1; line_start = False
            elif ch == "}":
                if stack[-1][1] > 0:
                    stack[-1] = ("code", stack[-1][1] - 1); out.append(ch); i += 1; line_start = False
                elif len(stack) > 1:
                    stack.pop(); out.append(ch); i += 1; line_start = False
                else:
                    out.append(ch); i += 1; line_start = False
            elif ch == "\n":
                out.append(ch); i += 1; line_start = True
            elif ch in " \t\r":
                # Indentação no início da linha: descartada (só em "code";
                # dentro de string/template o estado não é "code"). Espaço
                # no meio da linha é preservado.
                if not line_start:
                    out.append(ch)
                i += 1
            elif line_start and ch == "/" and src[i:i + 2] == "//":
                # comentário de linha inteira: pula até a quebra de linha
                while i < n and src[i] != "\n":
                    i += 1
            elif line_start and ch == "/" and src[i:i + 2] == "/*":
                # bloco iniciado no começo da linha: pula até */, mantendo \n
                i += 2
                while i < n and src[i:i + 2] != "*/":
                    if src[i] == "\n":
                        out.append("\n")
                    i += 1
                i += 2  # consome */
            elif ch == "/" and src[i:i + 2] == "/*":
                # bloco no meio da linha: troca por um espaço (não cola tokens)
                out.append(" ")
                i += 2
                while i < n and src[i:i + 2] != "*/":
                    if src[i] == "\n":
                        out.append("\n")
                    i += 1
                i += 2  # consome */
                line_start = False
            else:
                out.append(ch); i += 1; line_start = False
        elif state in ("sq", "dq"):
            q = "'" if state == "sq" else '"'
            out.append(ch); i += 1
            if ch == "\\" and i < n:
                out.append(src[i]); i += 1
            elif ch == q:
                stack.pop()
            elif ch == "\n":
                line_start = True
            else:
                line_start = False
        else:  # template literal
            out.append(ch); i += 1
            if ch == "\\" and i < n:
                out.append(src[i]); i += 1
            elif ch == "`":
                stack.pop()
            elif ch == "$" and i < n and src[i] == "{":
                out.append(src[i]); i += 1
                stack.append(("code", 0))
            elif ch == "\n":
                line_start = True
            else:
                line_start = False
    return "".join(out)


def load_module(fname, stub):
    path = os.path.join(LIB, fname)
    if os.path.exists(path):
        with open(path, encoding="utf-8") as fh:
            src = fh.read()
        if re.search(r"^export\s", src, re.M):
            print(f"  aviso: {fname} continha 'export' — removido para concatenação")
            src = strip_exports(src, fname)
        print(f"  {fname}: incluído ({len(src.encode('utf-8'))} bytes)")
        return src
    print(f"  AVISO: {fname} ausente — usando stub (endpoints dependentes darão 500 claro)")
    return stub


def minify_whitespace(src):
    """Minifica com esbuild --minify (espaço + identificadores + sintaxe).

    O Worker cresceu com o PDF da proposta (lib/pdf.js) e passou de 120 KiB
    mesmo após a remoção de comentários — o teto real é o argv de 128 KiB do
    CLI Cloudflare no deploy. Antes usávamos só --minify-whitespace
    (identificadores intactos): ~127 KiB -> ~107 KiB em 08/12/2026. Em
    08/12/2026 o --minify completo foi validado: 122.593 -> 100.744 bytes
    (~21 KiB a menos) com o smoke test 85/85 PASS — não há acesso dinâmico
    por nome no código (sem eval/Function, sem dispatch por string; os
    bindings chegam por globalThis.X e o export default é preservado).
    Se o esbuild não estiver disponível (sem rede e sem cache do npx),
    devolve o fonte original e o build segue com o aviso — o gate de
    tamanho abaixo barra o deploy se estourar.
    """
    tmp_in = os.path.join(DEPLOY, "worker.stripped.js")
    tmp_out = os.path.join(DEPLOY, "worker.min.js")
    try:
        with open(tmp_in, "w", encoding="utf-8") as fh:
            fh.write(src)
        r = subprocess.run(["npx", "-y", "esbuild", "--minify",
                            tmp_in, "--outfile=" + tmp_out],
                           capture_output=True, text=True, timeout=120)
        if r.returncode != 0:
            print(f"  AVISO: esbuild falhou ({r.stderr.strip()[:200]}) — sem minificação")
            return src
        with open(tmp_out, encoding="utf-8") as fh:
            return fh.read()
    except Exception as e:  # noqa: BLE001 — minificação é opcional
        print(f"  AVISO: esbuild indisponível ({e}) — sem minificação")
        return src
    finally:
        for p in (tmp_in, tmp_out):
            try:
                os.remove(p)
            except OSError:
                pass


def main():
    src_path = os.path.join(DEPLOY, "worker_src.js")
    with open(src_path, encoding="utf-8") as fh:
        src = fh.read()
    if "// __PDF_MODULE__" not in src or "// __AUTENTIQUE_MODULE__" not in src:
        print("ERRO: marcadores // __PDF_MODULE__ / // __AUTENTIQUE_MODULE__ "
              "não encontrados em deploy/worker_src.js", file=sys.stderr)
        return 1

    print("Montando worker.js:")
    pdf = load_module("pdf.js", PDF_STUB)
    aut = load_module("autentique.js", AUTENTIQUE_STUB)
    out = src.replace("// __PDF_MODULE__", pdf).replace("// __AUTENTIQUE_MODULE__", aut)
    if "// __PDF_MODULE__" in out or "// __AUTENTIQUE_MODULE__" in out:
        print("ERRO: marcador não substituído", file=sys.stderr)
        return 1
    before = len(out.encode("utf-8"))
    out = strip_line_comments(out)
    stripped = before - len(out.encode("utf-8"))
    if stripped:
        print(f"  comentários de linha inteira removidos: {stripped} bytes")
    before_min = len(out.encode("utf-8"))
    out = minify_whitespace(out)
    min_saved = before_min - len(out.encode("utf-8"))
    if min_saved:
        print(f"  esbuild --minify: {min_saved} bytes")

    out_path = os.path.join(DEPLOY, "worker.js")
    with open(out_path, "w", encoding="utf-8") as fh:
        fh.write(out)
    size = len(out.encode("utf-8"))
    print(f"worker.js: {size} bytes ({size / 1024:.1f} KiB)")
    if size > MAX_BYTES:
        print(f"ERRO: acima do limite de {MAX_BYTES} bytes — reduza worker_src.js ou os módulos lib/",
              file=sys.stderr)
        return 1
    if size > TARGET_BYTES:
        print(f"AVISO: acima do alvo de {TARGET_BYTES / 1024:.0f} KiB — perto do teto de 128 KiB do argv do CLI")

    node = shutil.which("node")
    if node:
        # worker.js é ES module: node --check precisa da extensão .mjs.
        tmp_mjs = os.path.join(DEPLOY, "worker.check.mjs")
        shutil.copyfile(out_path, tmp_mjs)
        r = subprocess.run([node, "--check", tmp_mjs], capture_output=True, text=True)
        os.remove(tmp_mjs)
        if r.returncode == 0:
            print("node --check: OK")
        else:
            print("node --check: FALHOU", file=sys.stderr)
            print(r.stderr[:2000], file=sys.stderr)
            return 1
    else:
        print("AVISO: node não encontrado — sintaxe NÃO verificada")
    return 0


if __name__ == "__main__":
    sys.exit(main())
