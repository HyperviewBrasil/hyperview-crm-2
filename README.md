# HyperCRM 2.0 — CRM da Hyperview (Cloudflare Workers + D1 + KV)

Novo CRM da Hyperview (locação de equipamentos holográficos para eventos:
HyperTalk, HyperHost, HyperBox, HyperBag/Mochila, Painel holográfico),
reconstruído do zero na Cloudflare. **Não mexe no CRM atual nem no
Supabase** — a base começou vazia por decisão do dono, e os clientes vêm
da sincronização com o Asaas.

- **Ao vivo:** https://hyperview-crm.hyperviewbrasil.workers.dev/ e
  https://crm.expert360.com.br/
- **Manual completo do sistema (leia primeiro):** [`AGENTS.md`](AGENTS.md)
- **Como recriar a infraestrutura (D1 + KV + Workers):**
  [`deploy/INFRA-SETUP.md`](deploy/INFRA-SETUP.md)

## Estrutura

| Caminho | O quê |
|---|---|
| `app/index.html` | Frontend completo (SPA em JS puro, mobile-first) — sobe para o KV |
| `deploy/worker_src.js` | Código-fonte do Worker — **é aqui que se edita** |
| `deploy/worker.js` | Gerado por `build.py` — nunca edite à mão, nunca commite |
| `deploy/build.py` | Monta `worker.js` (worker_src + `lib/`), minifica com esbuild, verifica o teto de 120 KiB e roda `node --check` |
| `deploy/deploy_worker.py` | Publica o Worker (PUT script + PATCH settings + POST subdomain). **Preserva os bindings** |
| `deploy/upload_app.py` | Sobe `app/index.html` para o KV via `POST /upload` do Worker |
| `deploy/upload_tech_image.py` | Sobe o desenho técnico do HyperTalk (`app/desenho-tecnico-hypertalk.jpg`) para o KV |
| `deploy/schema.sql` | Schema do D1 (10 tabelas) + seed de settings |
| `deploy/smoke_test.js` | Testes contra o Worker local (D1/KV stubados) |
| `deploy/worker.test.mjs` | Testes unitários do Worker |
| `deploy/infra.json` | IDs da infra (account, D1, KV) — sem segredos |
| `deploy/INFRA-SETUP.md` | Guia completo de infra: como criar D1 e KV do zero |
| `lib/pdf.js` | Motor próprio de PDF (contrato + proposta, tema ABNT, sem dependências) |
| `lib/autentique.js` | Cliente GraphQL da Autentique (assinatura) |
| `webhooks/` | Receptores de webhook Asaas + Autentique (Workers separados) |

## Módulos

Dashboard, propostas (com PDF no template aprovado de 3 páginas, link
público `/p/:token`, menu Compartilhar e botão Aprovar na página pública),
contratos (editor com prévia do PDF, envio para assinatura na Autentique,
links de assinatura sem login), financeiro (sync Asaas), faturas e NFS-e
(com a regra fiscal de 2027), agenda, clientes (bidirecional com o Asaas),
acerto entre sócios (Daniel/Natan) e configurações. Detalhes em
`AGENTS.md` §5.

## Infraestrutura

| Recurso | Nome | ID |
|---|---|---|
| Conta Cloudflare | `hyperview` | `5b78000e3fe10955fc11f191528ad19f` |
| Worker | `hyperview-crm` | — |
| D1 | `hyperview-crm` | `bae49c55-b45d-4545-a431-44bfbb4b7819` |
| KV | `hyperview-crm-assets` | `d35e613566d441119c2fd7ed6d0daa83` |
| Receptor Asaas | `asaas-webhook` | KV `asaas-webhook-events` |
| Receptor Autentique | `autentique-webhook` | KV `autentique-webhook-events` |

Bindings do Worker: `DB` (D1), `CRM_KV` (KV), `ADMIN_TOKEN`,
`ASAAS_API_KEY`, `AUTENTIQUE_API_KEY`, `WEBHOOK_SECRET` (+ `SEB`
send_email, pendente — ver `AGENTS.md` §8). Como criar tudo do zero:
[`deploy/INFRA-SETUP.md`](deploy/INFRA-SETUP.md).

## Ordem de deploy

1. Infra pronta (`deploy/infra.json` com os IDs do D1 e do KV).
2. `python3 deploy/build.py` — gera `deploy/worker.js` (hoje 118,1 KiB,
   `node --check` OK).
3. `node deploy/smoke_test.js` — 143 testes, todos precisam passar.
4. `python3 deploy/deploy_worker.py` — publica o Worker.
5. `python3 deploy/upload_app.py` — sobe o frontend (só se
   `app/index.html` mudou).
6. Verifique ao vivo: `GET /api/health` → `{"ok":true}`. Atenção ao cache
   de 300 s do frontend — hard refresh ou `?v=<novo>`.

**Ordem importa:** Worker novo + frontend antigo = botão novo sem
endpoint ou endpoint novo sem botão. Publique os dois na mesma sessão.

## Autenticação

Bearer stateless: `token = base64url(user) + "." + sha256hex(user + ":" + passwordHash)`,
`passwordHash` em settings `user_<nome>_password`. Usuários: `daniel`, `natan`.
`POST /api/auth/login` e `GET /api/health` são públicas; `/admin/*` e
`POST /upload` usam `x-admin-token` / `x-upload-token` == `ADMIN_TOKEN`;
demais `/api/*` exigem Bearer. Senhas: `PUT /api/settings` com
`{"key":"user_daniel_password","value":"<senha>"}` (texto claro é
convertido para sha256 hex na gravação) — o mesmo para
`user_natan_password`.

## Endpoints (resumo)

Ver a lista completa em `AGENTS.md` §7 e no cabeçalho de
`deploy/worker_src.js`. Inclui: health, login, dashboard, CRUD de
clients/proposals/contracts (códigos `PROP-AAAA-NNNN` / `CONT-AAAA-NNNN` =
maior + 1), PDF de proposta e de contrato, preview do contrato, envio
para assinatura Autentique (`confirm=true` obrigatório; 503 claro sem
`AUTENTIQUE_API_KEY`), status e link de assinatura, PDF assinado,
invoices, payments, expenses, sync Asaas (503 sem `ASAAS_API_KEY`),
settlements (preview/criar/fechar/listar), fiscal-documents (faturas e
NFS-e), invoice-data do contrato, settings, admin counts, upload para o
KV — e as rotas públicas: `GET /p/:token` (página pública da proposta),
`GET /p/:token/pdf`, `POST /p/:token/approve` (só Enviado; Aprovado
idempotente; Rascunho/Arquivado → 409) e
`GET /public/desenho-tecnico-hypertalk.jpg`.

Não há endpoint de seed (removido — o sistema começa do zero via sync
Asaas). Imposto do Simples é por contrato (`tax_value`, campo editável) —
não há alíquota global; `tax_rate_suggestion` (default `"6"`) é só a
sugestão que o frontend usa para pré-preencher o campo.

## Testado

- `node deploy/smoke_test.js` — **143 testes, todos PASS** (08/12/2026):
  health, login 401/200, dashboard, CRUD de cliente/proposta/contrato,
  PDFs de proposta e contrato, webhooks (incl. eventos de cliente),
  reconciliação de exclusão/restauração, sync manual, envio de e-mail
  (503 sem SEB, 400/404/401, anexo PDF), arquivamento, link público
  (página espelhando o PDF, PDF sem auth, token inválido → 404,
  arquivada → 404, regenerate), menu Compartilhar e aprovar (Enviado →
  Aprovado + idempotente, Rascunho/Arquivada → 409).
- Verificado ao vivo (08/12/2026): Worker + frontend no ar, link público
  da PROP-2026-0001 (página, PDF e aprovação), desenho técnico no KV,
  assinatura via Autentique, webhooks repassando em segundos e sync de
  clientes (30 clientes = 30 vivos no Asaas).

## O que NÃO está neste repositório

`deploy/admin_token.txt`, `webhooks/deploy/webhook_secret.txt`,
`RELATORIO.md` (senhas iniciais), `deploy/worker.js` (gerado),
`__pycache__/`, `data/` e `deploy/_cancelled/` (seed cancelado — o CRM
começa vazio). Ver `.gitignore` e `AGENTS.md` §14.
